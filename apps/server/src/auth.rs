use axum::extract::{FromRequestParts, Request, State};
use axum::http::header::AUTHORIZATION;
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
