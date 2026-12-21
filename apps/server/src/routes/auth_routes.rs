use axum::extract::State;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use base64::Engine as _;
use chrono::{Duration, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use uuid::Uuid;

use crate::auth::{issue_token, CurrentUser};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// 公开路由：获取验证码、校验登录
pub fn public_router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/auth/request-otp", post(request_otp))
        .route("/api/v1/auth/verify", post(verify_otp))
        .route("/api/v1/auth/password", post(login_password))
}

/// 需要登录态的路由
pub fn me_router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/me", get(me).put(update_profile))
        .route("/api/v1/me/password", put(change_password))
        .route("/api/v1/privacy/lock", get(get_privacy_lock).put(set_privacy_lock))
        .route("/api/v1/privacy/lock/verify", post(verify_privacy_lock))
}

// ---------- 密码哈希（PBKDF2-HMAC-SHA256，格式 pbkdf2_sha256$iterations$salt$hash） ----------
type HmacSha256 = Hmac<Sha256>;
const PBKDF2_ITERS: u32 = 60_000;

fn b64(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(data)
}

fn unb64(s: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD.decode(s).ok()
}

fn pbkdf2_sha256(password: &str, salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(password.as_bytes()).expect("hmac accepts any key length");
    mac.update(salt);
    mac.update(&1u32.to_be_bytes());
    let mut u: [u8; 32] = mac.finalize().into_bytes().into();
    let mut out = u;
    for _ in 1..iterations {
        let mut mac = HmacSha256::new_from_slice(password.as_bytes()).expect("hmac accepts any key length");
        mac.update(&u);
        u = mac.finalize().into_bytes().into();
        for (o, x) in out.iter_mut().zip(u.iter()) {
            *o ^= *x;
        }
    }
    out
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn hash_password(password: &str) -> String {
    let salt = Uuid::new_v4();
    let salt = &salt.as_bytes()[..16];
    let hash = pbkdf2_sha256(password, salt, PBKDF2_ITERS);
    format!(
        "pbkdf2_sha256${}${}${}",
        PBKDF2_ITERS,
        b64(salt),
        b64(&hash)
    )
}

pub fn verify_password(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 4 || parts[0] != "pbkdf2_sha256" {
        return false;
    }
    let Ok(iters) = parts[1].parse::<u32>() else { return false };
    if iters == 0 || iters > 2_000_000 {
        return false;
    }
    let Some(salt) = unb64(parts[2]) else { return false };
    let Some(expected) = unb64(parts[3]) else { return false };
    let actual = pbkdf2_sha256(password, &salt, iters);
    ct_eq(&actual, &expected)
}

fn normalize_target(target: &str) -> String {
    target.trim().to_lowercase()
}

fn hash_code(target: &str, code: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(target.as_bytes());
    hasher.update(b":");
    hasher.update(code.as_bytes());
    let out = hasher.finalize();
    out.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Deserialize)]
struct RequestOtp {
    target: String,
}

#[derive(Serialize)]
struct RequestOtpResp {
    ok: bool,
    /// 仅开发模式（AUTH_DEV_MODE=true）返回，方便本地测试
    #[serde(skip_serializing_if = "Option::is_none")]
    dev_code: Option<String>,
}

async fn request_otp(
    State(state): State<AppState>,
    Json(req): Json<RequestOtp>,
) -> AppResult<Json<RequestOtpResp>> {
    let target = normalize_target(&req.target);
    let looks_email = target.contains('@') && target.len() >= 5;
    let digits: String = target.chars().filter(|c| c.is_ascii_digit()).collect();
    let looks_phone = digits.len() >= 7 && digits.len() == target.trim_start_matches('+').len();
    if !looks_email && !looks_phone {
        return Err(AppError::BadRequest("请输入有效的邮箱或手机号".into()));
    }

    let u = Uuid::new_v4();
    let code = format!("{:06}", (u.as_u128() % 1_000_000) as u32);
    let code_hash = hash_code(&target, &code);
    let expires_at = Utc::now() + Duration::minutes(10);

    // 同一目标旧的未使用验证码作废
    sqlx::query("UPDATE otp_codes SET consumed_at = now() WHERE target = $1 AND consumed_at IS NULL")
        .bind(&target)
        .execute(&state.pool)
        .await?;

    sqlx::query("INSERT INTO otp_codes (target, code_hash, expires_at) VALUES ($1, $2, $3)")
        .bind(&target)
        .bind(&code_hash)
        .bind(expires_at)
        .execute(&state.pool)
        .await?;

    if state.config.auth_dev_mode {
        tracing::info!("[开发模式] 给 {target} 的验证码：{code}");
        Ok(Json(RequestOtpResp {
            ok: true,
            dev_code: Some(code),
        }))
    } else {
        // TODO: 接入短信 / 邮件服务商
        tracing::warn!("未接入短信/邮件服务商，验证码仅在关闭 AUTH_DEV_MODE 前需先对接发送渠道");
        Ok(Json(RequestOtpResp {
            ok: true,
            dev_code: None,
        }))
    }
}

#[derive(Deserialize)]
struct VerifyOtp {
    target: String,
    code: String,
    #[serde(default)]
    device_name: Option<String>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    device_id: Option<Uuid>,
}

#[derive(Serialize)]
struct VerifyResp {
    token: String,
    user_id: Uuid,
    device_id: Uuid,
}

async fn verify_otp(
    State(state): State<AppState>,
    Json(req): Json<VerifyOtp>,
) -> AppResult<Json<VerifyResp>> {
    let target = normalize_target(&req.target);
    let code = req.code.trim().to_string();
    if code.is_empty() {
        return Err(AppError::BadRequest("验证码不能为空".into()));
    }

    let row = sqlx::query(
        "SELECT id, code_hash, expires_at FROM otp_codes
         WHERE target = $1 AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::BadRequest("请先获取验证码".into()))?;

    let expires_at: chrono::DateTime<Utc> = row.get("expires_at");
    if expires_at < Utc::now() {
        return Err(AppError::BadRequest("验证码已过期，请重新获取".into()));
    }
    let stored_hash: String = row.get("code_hash");
    if stored_hash != hash_code(&target, &code) {
        return Err(AppError::BadRequest("验证码不正确".into()));
    }
    let otp_id: Uuid = row.get("id");
    sqlx::query("UPDATE otp_codes SET consumed_at = now() WHERE id = $1")
        .bind(otp_id)
        .execute(&state.pool)
        .await?;

    // 找或建用户
    let user_id: Uuid = if let Some(existing) =
        sqlx::query("SELECT id FROM users WHERE email = $1 OR phone = $1 LIMIT 1")
            .bind(&target)
            .fetch_optional(&state.pool)
            .await?
    {
        existing.get("id")
    } else {
        let display = target
            .split('@')
            .next()
            .unwrap_or(&target)
            .to_string();
        let row = if target.contains('@') {
            sqlx::query("INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id")
                .bind(&target)
                .bind(&display)
        } else {
            sqlx::query("INSERT INTO users (phone, display_name) VALUES ($1, $2) RETURNING id")
                .bind(&target)
                .bind(&display)
        }
        .fetch_one(&state.pool)
        .await?;
        row.get("id")
    };

    finish_login(
        &state,
        user_id,
        req.device_name,
        req.platform,
        req.device_id,
    )
    .await
}

async fn finish_login(
    state: &AppState,
    user_id: Uuid,
    device_name: Option<String>,
    platform: Option<String>,
    device_id: Option<Uuid>,
) -> AppResult<Json<VerifyResp>> {
    // 登记 / 更新设备
    let platform = platform.unwrap_or_else(|| "macos".into());
    let platform = if ["macos", "windows", "ios", "android", "web"].contains(&platform.as_str()) {
        platform
    } else {
        "macos".into()
    };
    let device_name = device_name.unwrap_or_else(|| "拾穗桌面端".into());
    let device_id: Uuid = if let Some(did) = device_id {
        sqlx::query(
            "UPDATE devices SET last_seen_at = now(), name = $1, platform = $2
             WHERE id = $3 AND user_id = $4 RETURNING id",
        )
        .bind(&device_name)
        .bind(&platform)
        .bind(did)
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?
        .map(|r| r.get("id"))
        .unwrap_or(Uuid::nil())
    } else {
        Uuid::nil()
    };
    let device_id = if device_id.is_nil() {
        let row = sqlx::query(
            "INSERT INTO devices (user_id, name, platform) VALUES ($1, $2, $3) RETURNING id",
        )
        .bind(user_id)
        .bind(&device_name)
        .bind(&platform)
        .fetch_one(&state.pool)
        .await?;
        row.get("id")
    } else {
        device_id
    };

    let token = issue_token(&state.config.jwt_secret, user_id, Some(device_id))
        .map_err(AppError::Internal)?;
    Ok(Json(VerifyResp {
        token,
        user_id,
        device_id,
    }))
}

#[derive(Deserialize)]
struct PasswordLoginReq {
    target: String,
    password: String,
    #[serde(default)]
    device_name: Option<String>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    device_id: Option<Uuid>,
}

async fn login_password(
    State(state): State<AppState>,
    Json(req): Json<PasswordLoginReq>,
) -> AppResult<Json<VerifyResp>> {
    let target = normalize_target(&req.target);
    if target.is_empty() || req.password.is_empty() {
        return Err(AppError::BadRequest("请输入账号和密码".into()));
    }
    let row = sqlx::query(
        "SELECT id, password_hash FROM users WHERE email = $1 OR phone = $1 LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::BadRequest("账号或密码不正确".into()))?;
    let user_id: Uuid = row.get("id");
    let stored: Option<String> = row.get("password_hash");
    let Some(stored) = stored else {
        return Err(AppError::BadRequest(
            "该账号尚未设置密码，请先使用验证码登录并在账户中设置密码".into(),
        ));
    };
    let password = req.password.clone();
    let ok = tokio::task::spawn_blocking(move || verify_password(&password, &stored))
        .await
        .unwrap_or(false);
    if !ok {
        return Err(AppError::BadRequest("账号或密码不正确".into()));
    }
    finish_login(
        &state,
        user_id,
        req.device_name,
        req.platform,
        req.device_id,
    )
    .await
}

async fn build_me(state: &AppState, user_id: Uuid) -> AppResult<Json<serde_json::Value>> {
    let user = sqlx::query(
        "SELECT id, email, phone, display_name, avatar_url, password_hash, created_at FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let devices = sqlx::query(
        "SELECT id, name, platform, last_seen_at FROM devices WHERE user_id = $1 ORDER BY last_seen_at DESC",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(serde_json::json!({
        "user": {
            "id": user.get::<Uuid, _>("id"),
            "email": user.get::<Option<String>, _>("email"),
            "phone": user.get::<Option<String>, _>("phone"),
            "display_name": user.get::<Option<String>, _>("display_name"),
            "avatar_url": user.get::<Option<String>, _>("avatar_url"),
        },
        "has_password": user.get::<Option<String>, _>("password_hash").is_some(),
        "devices": devices.into_iter().map(|d| serde_json::json!({
            "id": d.get::<Uuid, _>("id"),
            "name": d.get::<String, _>("name"),
            "platform": d.get::<String, _>("platform"),
            "last_seen_at": d.get::<chrono::DateTime<Utc>, _>("last_seen_at"),
        })).collect::<Vec<_>>(),
        "auth_required": state.config.auth_required,
    })))
}

async fn me(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    build_me(&state, user_id).await
}

#[derive(Deserialize)]
struct UpdateProfileReq {
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
}

async fn update_profile(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<UpdateProfileReq>,
) -> AppResult<Json<serde_json::Value>> {
    if let Some(name) = req.display_name {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::BadRequest("昵称不能为空".into()));
        }
        if name.chars().count() > 32 {
            return Err(AppError::BadRequest("昵称不能超过 32 个字符".into()));
        }
        sqlx::query("UPDATE users SET display_name = $1 WHERE id = $2")
            .bind(name)
            .bind(user_id)
            .execute(&state.pool)
            .await?;
    }
    if let Some(avatar) = req.avatar_url {
        let avatar = avatar.trim();
        if avatar.chars().count() > 800 {
            return Err(AppError::BadRequest("头像地址过长".into()));
        }
        if !avatar.is_empty() {
            let own_prefix = format!("/api/v1/files/{user_id}/uploads/");
            if !avatar.starts_with(&own_prefix)
                && !avatar.starts_with("https://")
                && !avatar.starts_with("http://")
            {
                return Err(AppError::BadRequest("头像地址无效".into()));
            }
        }
        sqlx::query("UPDATE users SET avatar_url = NULLIF($1, '') WHERE id = $2")
            .bind(avatar)
            .bind(user_id)
            .execute(&state.pool)
            .await?;
    }
    build_me(&state, user_id).await
}

#[derive(Deserialize)]
struct ChangePasswordReq {
    #[serde(default)]
    current_password: Option<String>,
    new_password: String,
}

async fn change_password(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<ChangePasswordReq>,
) -> AppResult<Json<serde_json::Value>> {
    let new_pw = req.new_password;
    let len = new_pw.chars().count();
    if len < 6 {
        return Err(AppError::BadRequest("新密码至少 6 位".into()));
    }
    if len > 128 {
        return Err(AppError::BadRequest("新密码不能超过 128 位".into()));
    }
    let row = sqlx::query("SELECT password_hash FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or(AppError::NotFound)?;
    let existing: Option<String> = row.get("password_hash");
    if let Some(stored) = existing {
        let current = req.current_password.unwrap_or_default();
        if current.is_empty() {
            return Err(AppError::BadRequest("请输入当前密码".into()));
        }
        let ok = tokio::task::spawn_blocking(move || verify_password(&current, &stored))
            .await
            .unwrap_or(false);
        if !ok {
            return Err(AppError::BadRequest("当前密码不正确".into()));
        }
    }
    let hash = tokio::task::spawn_blocking(move || hash_password(&new_pw))
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(&hash)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

const PRIVACY_HASH_KEY: &str = "privacy_password_hash";

async fn load_privacy_hash(state: &AppState, user_id: Uuid) -> AppResult<Option<String>> {
    let row = sqlx::query("SELECT value FROM user_settings WHERE user_id = $1 AND key = $2")
        .bind(user_id)
        .bind(PRIVACY_HASH_KEY)
        .fetch_optional(&state.pool)
        .await?;
    Ok(row.map(|r| r.get::<String, _>("value")))
}

async fn get_privacy_lock(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let configured = load_privacy_hash(&state, user_id).await?.is_some();
    Ok(Json(serde_json::json!({ "configured": configured })))
}

#[derive(Deserialize)]
struct SetPrivacyLockReq {
    #[serde(default)]
    current_password: Option<String>,
    new_password: String,
}

async fn set_privacy_lock(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<SetPrivacyLockReq>,
) -> AppResult<Json<serde_json::Value>> {
    let new_pw = req.new_password;
    let len = new_pw.chars().count();
    if len < 6 {
        return Err(AppError::BadRequest("隐私密码至少 6 位".into()));
    }
    if len > 128 {
        return Err(AppError::BadRequest("隐私密码不能超过 128 位".into()));
    }
    if let Some(stored) = load_privacy_hash(&state, user_id).await? {
        let current = req.current_password.unwrap_or_default();
        if current.is_empty() {
            return Err(AppError::BadRequest("请输入当前隐私密码".into()));
        }
        let ok = tokio::task::spawn_blocking(move || verify_password(&current, &stored))
            .await
            .unwrap_or(false);
        if !ok {
            return Err(AppError::BadRequest("当前隐私密码不正确".into()));
        }
    }
    let hash = tokio::task::spawn_blocking(move || hash_password(&new_pw))
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    sqlx::query(
        "INSERT INTO user_settings (user_id, key, value, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
    )
    .bind(user_id)
    .bind(PRIVACY_HASH_KEY)
    .bind(&hash)
    .execute(&state.pool)
    .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct VerifyPrivacyLockReq {
    password: String,
}

async fn verify_privacy_lock(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<VerifyPrivacyLockReq>,
) -> AppResult<Json<serde_json::Value>> {
    let stored = load_privacy_hash(&state, user_id)
        .await?
        .ok_or_else(|| AppError::BadRequest("尚未设置隐私密码".into()))?;
    let password = req.password;
    let ok = tokio::task::spawn_blocking(move || verify_password(&password, &stored))
        .await
        .unwrap_or(false);
    if !ok {
        return Err(AppError::BadRequest("隐私密码不正确".into()));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_hash_roundtrip() {
        let hash = hash_password("secret123");
        assert!(hash.starts_with("pbkdf2_sha256$"));
        assert!(verify_password("secret123", &hash));
        assert!(!verify_password("wrong-pass", &hash));
        assert!(!verify_password("secret123", "not-a-hash"));
    }
}
