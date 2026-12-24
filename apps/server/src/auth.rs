use axum::extract::{FromRequestParts, Request, State};
use axum::http::header::{HeaderMap, AUTHORIZATION};
use axum::http::request::Parts;
use axum::middleware::Next;
use axum::response::Response;
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    /// 用户 id
    pub sub: String,
    /// 设备 id（可选）
    pub dev: Option<Uuid>,
    pub iat: usize,
    pub exp: usize,
}

const TOKEN_TTL_SECS: usize = 30 * 24 * 3600;

pub fn issue_token(secret: &str, user_id: Uuid, device_id: Option<Uuid>) -> anyhow::Result<String> {
    let now = chrono::Utc::now().timestamp() as usize;
    let claims = Claims {
        sub: user_id.to_string(),
        dev: device_id,
        iat: now,
        exp: now + TOKEN_TTL_SECS,
    };
    let token = encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )?;
    Ok(token)
}

const PRIVACY_TOKEN_TTL_SECS: usize = 30 * 60;

#[derive(Debug, Serialize, Deserialize)]
pub struct PrivacyClaims {
    pub sub: String,
    pub purpose: String,
    pub iat: usize,
    pub exp: usize,
}

fn privacy_key(secret: &str, privacy_hash: &str) -> Vec<u8> {
    format!("{secret}:privacy:{privacy_hash}").into_bytes()
}

pub fn issue_privacy_token(
    secret: &str,
    user_id: Uuid,
    privacy_hash: &str,
) -> anyhow::Result<String> {
    let now = chrono::Utc::now().timestamp() as usize;
    let claims = PrivacyClaims {
        sub: user_id.to_string(),
        purpose: "privacy".into(),
        iat: now,
        exp: now + PRIVACY_TOKEN_TTL_SECS,
    };
    let key = privacy_key(secret, privacy_hash);
    let token = encode(&Header::default(), &claims, &EncodingKey::from_secret(&key))?;
    Ok(token)
}

pub fn decode_privacy_token(
    secret: &str,
    privacy_hash: &str,
    token: &str,
) -> Option<PrivacyClaims> {
    let key = privacy_key(secret, privacy_hash);
    decode::<PrivacyClaims>(
        token,
        &DecodingKey::from_secret(&key),
        &Validation::default(),
    )
    .ok()
    .map(|d| d.claims)
    .filter(|c| c.purpose == "privacy")
}

pub async fn privacy_hash_for(pool: &sqlx::PgPool, user_id: Uuid) -> Option<String> {
    sqlx::query_scalar::<_, String>(
        "SELECT value FROM user_settings WHERE user_id = $1 AND key = 'privacy_password_hash'",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
}

pub fn privacy_token_from_headers(headers: &HeaderMap) -> Option<String> {
    headers
        .get("x-privacy-token")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// 检查当前请求是否携带有效的隐私会话令牌
pub async fn privacy_authorized(
    state: &AppState,
    user_id: Uuid,
    headers: &HeaderMap,
) -> bool {
    let Some(token) = privacy_token_from_headers(headers) else {
        return false;
    };
    let Some(hash) = privacy_hash_for(&state.pool, user_id).await else {
        return false;
    };
    decode_privacy_token(&state.config.jwt_secret, &hash, &token)
        .map(|c| c.sub == user_id.to_string())
        .unwrap_or(false)
}

/// 需要隐私会话的接口统一校验；失败返回 403
pub async fn require_privacy(
    state: &AppState,
    user_id: Uuid,
    headers: &HeaderMap,
) -> Result<(), AppError> {
    if privacy_authorized(state, user_id, headers).await {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "隐私已锁定，请先验证隐私密码".into(),
        ))
    }
}

pub fn decode_token(secret: &str, token: &str) -> Option<Claims> {
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &Validation::default(),
    )
    .ok()
    .map(|d| d.claims)
}

/// 全局鉴权中间件：解析 Bearer token，把用户 id 放进请求扩展。
/// AUTH_REQUIRED=false（默认，开发期）时，没有 token 的请求回落到 DEV_USER_ID。
pub async fn auth_middleware(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    let token = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")).unwrap_or(s).trim().to_string())
        .filter(|s| !s.is_empty())
        // WebSocket 无法自定义请求头，允许通过 ?token= 传
        .or_else(|| {
            req.uri().query().and_then(|q| {
                q.split('&')
                    .find_map(|kv| kv.strip_prefix("token="))
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
            })
        });

    let from_token = token
        .as_deref()
        .and_then(|t| decode_token(&state.config.jwt_secret, t))
        .and_then(|c| c.sub.parse::<Uuid>().ok());

    let user_id = match from_token {
        Some(id) => id,
        None if !state.config.auth_required => state.config.dev_user_id,
        None => return Err(AppError::Unauthorized),
    };

    req.extensions_mut().insert(user_id);
    Ok(next.run(req).await)
}

/// 从请求扩展里取当前用户
pub struct CurrentUser(pub Uuid);

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, _state: &AppState) -> Result<Self, Self::Rejection> {
        parts
            .extensions
            .get::<Uuid>()
            .copied()
            .map(CurrentUser)
            .ok_or(AppError::Unauthorized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_roundtrip() {
        let user = Uuid::new_v4();
        let dev = Uuid::new_v4();
        let token = issue_token("secret", user, Some(dev)).unwrap();
        let claims = decode_token("secret", &token).unwrap();
        assert_eq!(claims.sub, user.to_string());
        assert_eq!(claims.dev, Some(dev));
        assert!(claims.exp > claims.iat);
    }

    #[test]
    fn wrong_secret_rejects_token() {
        let token = issue_token("secret-a", Uuid::new_v4(), None).unwrap();
        assert!(decode_token("secret-b", &token).is_none());
        assert!(decode_token("secret-a", "not-a-token").is_none());
    }
}
