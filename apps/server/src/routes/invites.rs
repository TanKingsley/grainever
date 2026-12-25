use axum::extract::{Path, State};
use axum::routing::{delete, get};
use axum::{Json, Router};
use base64::Engine as _;
use chrono::{DateTime, Duration, Utc};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::Row;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

const INVITE_TTL_DAYS: i64 = 7;
const MAX_PENDING_INVITES: i64 = 10;
const MAX_INVITES_PER_HOUR: i64 = 20;

/// 公开路由：邀请链接校验
pub fn public_router() -> Router<AppState> {
    Router::new().route("/api/v1/auth/invite/{token}", get(validate_invite))
}

/// 受保护路由：邀请管理
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/invites", get(list_invites).post(create_invite))
        .route("/api/v1/invites/{id}", delete(revoke_invite))
}

pub fn hash_invite_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn new_invite_token() -> AppResult<String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| AppError::Internal(anyhow::anyhow!("生成邀请令牌失败")))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

pub fn normalize_invite_email(raw: &str) -> AppResult<String> {
    let email = raw.trim().to_lowercase();
    let mut parts = email.split('@');
    let local = parts.next().unwrap_or("");
    let domain = parts.next().unwrap_or("");
    let valid = email.len() >= 5
        && email.len() <= 254
        && !local.is_empty()
        && !domain.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !email.chars().any(char::is_whitespace);
    if !valid {
        return Err(AppError::BadRequest("请输入有效的邮箱地址".into()));
    }
    Ok(email)
}

fn mask_email(email: &str) -> String {
    let mut parts = email.split('@');
    let local = parts.next().unwrap_or("");
    let domain = parts.next().unwrap_or("");
    let first: String = local.chars().take(1).collect();
    format!("{first}***@{domain}")
}

#[derive(Deserialize)]
struct CreateInviteReq {
    email: String,
}

async fn create_invite(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<CreateInviteReq>,
) -> AppResult<Json<Value>> {
    let email = normalize_invite_email(&req.email)?;
    let user_exists = sqlx::query("SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1")
        .bind(&email)
        .fetch_optional(&state.pool)
        .await?
        .is_some();
    if user_exists {
        return Err(AppError::BadRequest("该邮箱已注册，可直接登录".into()));
    }
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM account_invites
         WHERE inviter_user_id = $1
           AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()",
    )
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    if pending >= MAX_PENDING_INVITES {
        return Err(AppError::BadRequest(format!(
            "待接受的邀请已达上限（{MAX_PENDING_INVITES} 个），请先撤销部分邀请"
        )));
    }
    let recent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM account_invites
         WHERE inviter_user_id = $1 AND created_at > now() - interval '1 hour'",
    )
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    if recent >= MAX_INVITES_PER_HOUR {
        return Err(AppError::BadRequest(
            "发送邀请过于频繁，请稍后再试".into(),
        ));
    }
    let duplicate: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM account_invites
         WHERE inviter_user_id = $1 AND lower(email) = $2
           AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
         LIMIT 1",
    )
    .bind(user_id)
    .bind(&email)
    .fetch_optional(&state.pool)
    .await?;
    if duplicate.is_some() {
        return Err(AppError::BadRequest(
            "已向该邮箱发送过待接受的邀请，可在列表中撤销后重新发送".into(),
        ));
    }

    let token = new_invite_token()?;
    let token_hash = hash_invite_token(&token);
    let expires_at = Utc::now() + Duration::days(INVITE_TTL_DAYS);
    let row = sqlx::query(
        "INSERT INTO account_invites (inviter_user_id, email, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING id, created_at",
    )
    .bind(user_id)
    .bind(&email)
    .bind(&token_hash)
    .bind(expires_at)
    .fetch_one(&state.pool)
    .await?;
    let invite_id: Uuid = row.get("id");
    let created_at: DateTime<Utc> = row.get("created_at");
    let invite_url = format!(
        "{}/invite/{}",
        state.config.public_base_url.trim_end_matches('/'),
        token
    );

    let inviter_name: String = sqlx::query_scalar(
        "SELECT COALESCE(NULLIF(display_name, ''), NULLIF(email, ''), NULLIF(username, ''), '拾穗用户')
         FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .unwrap_or_else(|| "拾穗用户".to_string());

    let mut email_sent = false;
    let mut email_error: Option<String> = None;
    if state.config.email_otp_ready() {
        match crate::notify::send_invite_email(
            &state.config,
            &email,
            &inviter_name,
            &invite_url,
            &expires_at.format("%Y-%m-%d %H:%M UTC").to_string(),
        )
        .await
        {
            Ok(()) => email_sent = true,
            Err(e) => {
                tracing::warn!("[邀请] 邮件发送失败 to={}: {e}", email);
                email_error = Some(e);
            }
        }
    } else {
        email_error = Some("服务端未配置 SMTP，可复制邀请链接手动发送".into());
    }
    tracing::info!(
        "[邀请] 已创建邀请 inviter={} invite={} to={} email_sent={}",
        user_id,
        invite_id,
        email,
        email_sent
    );
    Ok(Json(json!({
        "id": invite_id,
        "email": email,
        "invite_url": invite_url,
        "expires_at": expires_at,
        "created_at": created_at,
        "email_sent": email_sent,
        "email_error": email_error,
    })))
}

async fn list_invites(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<Value>> {
    let rows = sqlx::query(
        "SELECT id, email, expires_at, used_at, revoked_at, created_at
         FROM account_invites
         WHERE inviter_user_id = $1
         ORDER BY created_at DESC LIMIT 50",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    let now = Utc::now();
    let mut items = Vec::new();
    let mut pending_count = 0i64;
    for r in rows {
        let used_at: Option<DateTime<Utc>> = r.get("used_at");
        let revoked_at: Option<DateTime<Utc>> = r.get("revoked_at");
        let expires_at: DateTime<Utc> = r.get("expires_at");
        let status = if used_at.is_some() {
            "accepted"
        } else if revoked_at.is_some() {
            "revoked"
        } else if expires_at <= now {
            "expired"
        } else {
            pending_count += 1;
            "pending"
        };
        items.push(json!({
            "id": r.get::<Uuid, _>("id"),
            "email": r.get::<String, _>("email"),
            "status": status,
            "created_at": r.get::<DateTime<Utc>, _>("created_at"),
            "expires_at": expires_at,
            "accepted_at": used_at,
            "revoked_at": revoked_at,
        }));
    }
    Ok(Json(json!({
        "items": items,
        "pending_count": pending_count,
        "max_pending": MAX_PENDING_INVITES,
    })))
}

async fn revoke_invite(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let res = sqlx::query(
        "UPDATE account_invites
         SET revoked_at = now()
         WHERE id = $1 AND inviter_user_id = $2
           AND used_at IS NULL AND revoked_at IS NULL",
    )
    .bind(id)
    .bind(user_id)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::BadRequest("邀请不存在或已失效".into()));
    }
    tracing::info!("[邀请] 已撤销邀请 inviter={} invite={}", user_id, id);
    Ok(Json(json!({ "ok": true })))
}

/// GET /api/v1/auth/invite/{token} — 公开校验邀请链接（不暴露完整邮箱）
async fn validate_invite(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<Json<Value>> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Ok(Json(json!({ "valid": false, "reason": "邀请链接无效" })));
    }
    let token_hash = hash_invite_token(&token);
    let row = sqlx::query(
        "SELECT i.email, i.expires_at, i.used_at, i.revoked_at,
                COALESCE(NULLIF(u.display_name, ''), NULLIF(u.email, ''), NULLIF(u.username, ''), '拾穗用户') AS inviter_name
         FROM account_invites i
         JOIN users u ON u.id = i.inviter_user_id
         WHERE i.token_hash = $1",
    )
    .bind(&token_hash)
    .fetch_optional(&state.pool)
    .await?;
    let Some(row) = row else {
        return Ok(Json(json!({ "valid": false, "reason": "邀请链接无效" })));
    };
    let used_at: Option<DateTime<Utc>> = row.get("used_at");
    let revoked_at: Option<DateTime<Utc>> = row.get("revoked_at");
    let expires_at: DateTime<Utc> = row.get("expires_at");
    let email: String = row.get("email");
    let inviter_name: String = row.get("inviter_name");
    let reason = if used_at.is_some() {
        Some("该邀请已被使用")
    } else if revoked_at.is_some() {
        Some("该邀请已被撤销")
    } else if expires_at <= Utc::now() {
        Some("该邀请已过期")
    } else {
        None
    };
    Ok(Json(json!({
        "valid": reason.is_none(),
        "reason": reason,
        "email_masked": mask_email(&email),
        "inviter_name": inviter_name,
        "expires_at": expires_at,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_masks_invite_email() {
        assert_eq!(normalize_invite_email(" User@Example.COM ").unwrap(), "user@example.com");
        assert!(normalize_invite_email("not-an-email").is_err());
        assert!(normalize_invite_email("a@b").is_err());
        assert_eq!(mask_email("alice@example.com"), "a***@example.com");
    }

    #[test]
    fn invite_token_is_random_and_hashes_stably() {
        let a = new_invite_token().unwrap();
        let b = new_invite_token().unwrap();
        assert_ne!(a, b);
        assert!(a.len() >= 40);
        assert_eq!(hash_invite_token(&a), hash_invite_token(&a));
        assert_ne!(hash_invite_token(&a), hash_invite_token(&b));
    }
}
