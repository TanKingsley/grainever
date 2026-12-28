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
        .route("/api/v1/auth/register", post(register_password))
        .route("/api/v1/auth/password/reset/request", post(request_password_reset))
        .route("/api/v1/auth/password/reset/confirm", post(confirm_password_reset))
        .route("/api/v1/auth/status", get(auth_status))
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

async fn auth_status(State(state): State<AppState>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "auth_required": state.config.auth_required,
        "email_otp_enabled": state.config.email_otp_ready(),
        "sms_otp_enabled": false,
        "dev_mode": state.config.auth_dev_mode,
    }))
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
    let looks_email = validate_account_target(&target)?;

    // 频率限制：同一目标 60 秒内只允许发送一次
    let recent: Option<chrono::DateTime<Utc>> = sqlx::query_scalar(
        "SELECT created_at FROM otp_codes WHERE target = $1 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(t) = recent {
        if Utc::now() - t < Duration::seconds(60) {
            return Err(AppError::BadRequest("发送过于频繁，请 60 秒后再试".into()));
        }
    }

    if !state.config.auth_dev_mode {
        if !looks_email {
            return Err(AppError::BadRequest(
                "暂未接入短信验证码，请使用邮箱验证码或密码登录".into(),
            ));
        }
        if !state.config.email_otp_ready() {
            return Err(AppError::BadRequest(
                "服务端尚未配置邮件发送（SMTP），请使用密码登录/注册".into(),
            ));
        }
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

    let otp_id: Uuid = sqlx::query(
        "INSERT INTO otp_codes (target, code_hash, expires_at, purpose) VALUES ($1, $2, $3, 'login') RETURNING id",
    )
    .bind(&target)
    .bind(&code_hash)
    .bind(expires_at)
    .fetch_one(&state.pool)
    .await?
    .get("id");

    if state.config.auth_dev_mode {
        tracing::info!("[开发模式] 给 {target} 的验证码：{code}");
        return Ok(Json(RequestOtpResp {
            ok: true,
            dev_code: Some(code),
        }));
    }

    if looks_email {
        if let Err(e) = crate::notify::send_otp_code(&state.config, &target, &code, "login").await {
            let _ = sqlx::query("DELETE FROM otp_codes WHERE id = $1")
                .bind(otp_id)
                .execute(&state.pool)
                .await;
            tracing::warn!("[验证码] 发送邮件失败 to={}: {}", target, e);
            return Err(AppError::BadRequest(
                "验证码邮件发送失败，请稍后重试或使用密码登录".into(),
            ));
        }
        tracing::info!("[验证码] 已发送邮箱验证码 to={}", target);
        Ok(Json(RequestOtpResp {
            ok: true,
            dev_code: None,
        }))
    } else {
        Err(AppError::BadRequest(
            "暂未接入短信验证码，请使用邮箱验证码或密码登录".into(),
        ))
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
        "SELECT id, code_hash, expires_at, attempts FROM otp_codes
         WHERE target = $1 AND purpose = 'login' AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::BadRequest("请先获取验证码".into()))?;

    let otp_id: Uuid = row.get("id");
    let expires_at: chrono::DateTime<Utc> = row.get("expires_at");
    if expires_at < Utc::now() {
        let _ = sqlx::query("UPDATE otp_codes SET consumed_at = now() WHERE id = $1")
            .bind(otp_id)
            .execute(&state.pool)
            .await;
        return Err(AppError::BadRequest("验证码已过期，请重新获取".into()));
    }
    let stored_hash: String = row.get("code_hash");
    if stored_hash != hash_code(&target, &code) {
        let next: i32 = row.get::<i32, _>("attempts") + 1;
        if next >= 10 {
            sqlx::query("UPDATE otp_codes SET attempts = $1, consumed_at = now() WHERE id = $2")
                .bind(next)
                .bind(otp_id)
                .execute(&state.pool)
                .await?;
            return Err(AppError::BadRequest(
                "验证码错误次数过多，请重新获取验证码".into(),
            ));
        }
        sqlx::query("UPDATE otp_codes SET attempts = $1 WHERE id = $2")
            .bind(next)
            .bind(otp_id)
            .execute(&state.pool)
            .await?;
        return Err(AppError::BadRequest("验证码不正确".into()));
    }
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
    let platform = if ["macos", "windows", "linux", "ios", "android", "web"].contains(&platform.as_str()) {
        platform
    } else {
        "macos".into()
    };
    let device_name = device_name.unwrap_or_else(|| "拾穗桌面端".into());
    let mut device_id: Uuid = if let Some(did) = device_id {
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
    // 客户端没有带 device_id，或旧 device_id 已不存在时：按「用户+设备名+平台」复用已有设备，避免重复登记
    if device_id.is_nil() {
        if let Some(row) = sqlx::query(
            "UPDATE devices SET last_seen_at = now()
             WHERE id = (
                 SELECT id FROM devices
                 WHERE user_id = $1 AND name = $2 AND platform = $3
                 ORDER BY last_seen_at DESC LIMIT 1
             )
             RETURNING id",
        )
        .bind(user_id)
        .bind(&device_name)
        .bind(&platform)
        .fetch_optional(&state.pool)
        .await?
        {
            device_id = row.get("id");
        }
    }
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

async fn record_login_failure(pool: &sqlx::PgPool, target: &str) -> AppResult<bool> {
    let row = sqlx::query(
        "INSERT INTO login_attempts (target, failed_count, updated_at) VALUES ($1, 1, now())
         ON CONFLICT (target) DO UPDATE
         SET failed_count = login_attempts.failed_count + 1, updated_at = now()
         RETURNING failed_count",
    )
    .bind(target)
    .fetch_one(pool)
    .await?;
    let count: i32 = row.get("failed_count");
    if count >= 10 {
        sqlx::query(
            "UPDATE login_attempts
             SET failed_count = 0, locked_until = now() + interval '15 minutes', updated_at = now()
             WHERE target = $1",
        )
        .bind(target)
        .execute(pool)
        .await?;
        Ok(true)
    } else {
        Ok(false)
    }
}

async fn clear_login_failures(pool: &sqlx::PgPool, target: &str) {
    let _ = sqlx::query("DELETE FROM login_attempts WHERE target = $1")
        .bind(target)
        .execute(pool)
        .await;
}

async fn login_password(
    State(state): State<AppState>,
    Json(req): Json<PasswordLoginReq>,
) -> AppResult<Json<VerifyResp>> {
    let target = normalize_target(&req.target);
    if target.is_empty() || req.password.is_empty() {
        return Err(AppError::BadRequest("请输入账号和密码".into()));
    }
    if let Some(row) = sqlx::query("SELECT locked_until FROM login_attempts WHERE target = $1")
        .bind(&target)
        .fetch_optional(&state.pool)
        .await?
    {
        if let Some(until) = row.get::<Option<chrono::DateTime<Utc>>, _>("locked_until") {
            if until > Utc::now() {
                return Err(AppError::BadRequest(
                    "登录失败次数过多，请 15 分钟后再试".into(),
                ));
            }
        }
    }
    let row = sqlx::query(
        "SELECT id, password_hash FROM users
         WHERE email = $1 OR phone = $1 OR lower(username) = $1
         LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?;
    let Some(row) = row else {
        let locked = record_login_failure(&state.pool, &target).await.unwrap_or(false);
        if locked {
            return Err(AppError::BadRequest(
                "登录失败次数过多，已临时锁定 15 分钟".into(),
            ));
        }
        return Err(AppError::BadRequest("账号或密码不正确".into()));
    };
    let user_id: Uuid = row.get("id");
    let stored: Option<String> = row.get("password_hash");
    let Some(stored) = stored else {
        let locked = record_login_failure(&state.pool, &target).await.unwrap_or(false);
        if locked {
            return Err(AppError::BadRequest(
                "登录失败次数过多，已临时锁定 15 分钟".into(),
            ));
        }
        return Err(AppError::BadRequest("账号或密码不正确".into()));
    };
    let password = req.password.clone();
    let ok = tokio::task::spawn_blocking(move || verify_password(&password, &stored))
        .await
        .unwrap_or(false);
    if !ok {
        let locked = record_login_failure(&state.pool, &target).await.unwrap_or(false);
        if locked {
            return Err(AppError::BadRequest(
                "登录失败次数过多，已临时锁定 15 分钟".into(),
            ));
        }
        return Err(AppError::BadRequest("账号或密码不正确".into()));
    }
    clear_login_failures(&state.pool, &target).await;
    finish_login(
        &state,
        user_id,
        req.device_name,
        req.platform,
        req.device_id,
    )
    .await
}

#[derive(Deserialize)]
struct PasswordRegisterReq {
    target: String,
    password: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    device_name: Option<String>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    device_id: Option<Uuid>,
    #[serde(default)]
    invite_token: Option<String>,
}

fn validate_account_target(target: &str) -> AppResult<bool> {
    // 返回 true 表示邮箱，false 表示手机号
    let looks_email = target.contains('@') && target.len() >= 5 && !target.starts_with('@') && !target.ends_with('@');
    let digits: String = target.chars().filter(|c| c.is_ascii_digit()).collect();
    let looks_phone = digits.len() >= 7 && digits.len() == target.trim_start_matches('+').len();
    if !looks_email && !looks_phone {
        return Err(AppError::BadRequest("请输入有效的邮箱或手机号".into()));
    }
    Ok(looks_email)
}

async fn register_password(
    State(state): State<AppState>,
    Json(req): Json<PasswordRegisterReq>,
) -> AppResult<Json<VerifyResp>> {
    let PasswordRegisterReq {
        target,
        password: pw,
        display_name,
        device_name,
        platform,
        device_id,
        invite_token,
    } = req;
    let target = normalize_target(&target);
    let is_email = validate_account_target(&target)?;
    if !is_email {
        return Err(AppError::BadRequest(
            "注册仅支持邮箱地址，请输入邮箱".into(),
        ));
    }
    let len = pw.chars().count();
    if len < 6 {
        return Err(AppError::BadRequest("密码至少 6 位".into()));
    }
    if len > 128 {
        return Err(AppError::BadRequest("密码不能超过 128 位".into()));
    }
    let display_name = display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(32).collect::<String>())
        .unwrap_or_else(|| target.split('@').next().unwrap_or("拾穗用户").to_string());

    let invite_token = invite_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if let Some(token) = invite_token {
        let token_hash = crate::routes::invites::hash_invite_token(&token);
        let inv = sqlx::query(
            "SELECT id, email, expires_at, used_at, revoked_at
             FROM account_invites WHERE token_hash = $1 LIMIT 1",
        )
        .bind(&token_hash)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::BadRequest("邀请链接无效".into()))?;
        let inv_email: String = inv.get("email");
        let expires_at: chrono::DateTime<Utc> = inv.get("expires_at");
        let used_at: Option<chrono::DateTime<Utc>> = inv.get("used_at");
        let revoked_at: Option<chrono::DateTime<Utc>> = inv.get("revoked_at");
        if used_at.is_some() {
            return Err(AppError::BadRequest("该邀请已被使用，请直接登录".into()));
        }
        if revoked_at.is_some() {
            return Err(AppError::BadRequest("该邀请已被撤销".into()));
        }
        if expires_at <= Utc::now() {
            return Err(AppError::BadRequest(
                "该邀请已过期，请向邀请人索取新的邀请链接".into(),
            ));
        }
        if inv_email.to_lowercase() != target {
            return Err(AppError::BadRequest(
                "该邀请链接仅限指定邮箱注册".into(),
            ));
        }
        let existing = sqlx::query("SELECT id FROM users WHERE email = $1 LIMIT 1")
            .bind(&target)
            .fetch_optional(&state.pool)
            .await?;
        if existing.is_some() {
            return Err(AppError::BadRequest("该邮箱已注册，请直接登录".into()));
        }
        let hash = tokio::task::spawn_blocking(move || hash_password(&pw))
            .await
            .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
        let mut tx = state.pool.begin().await?;
        let locked = sqlx::query(
            "SELECT id, email, expires_at, used_at, revoked_at
             FROM account_invites WHERE token_hash = $1 FOR UPDATE",
        )
        .bind(&token_hash)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::BadRequest("邀请链接无效".into()))?;
        let locked_id: Uuid = locked.get("id");
        let locked_email: String = locked.get("email");
        let locked_expires: chrono::DateTime<Utc> = locked.get("expires_at");
        if locked.get::<Option<chrono::DateTime<Utc>>, _>("used_at").is_some() {
            return Err(AppError::BadRequest("该邀请已被使用，请直接登录".into()));
        }
        if locked.get::<Option<chrono::DateTime<Utc>>, _>("revoked_at").is_some() {
            return Err(AppError::BadRequest("该邀请已被撤销".into()));
        }
        if locked_expires <= Utc::now() {
            return Err(AppError::BadRequest("该邀请已过期".into()));
        }
        if locked_email.to_lowercase() != target {
            return Err(AppError::BadRequest("该邀请链接仅限指定邮箱注册".into()));
        }
        let inserted = sqlx::query(
            "INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3)
             ON CONFLICT (email) DO NOTHING RETURNING id",
        )
        .bind(&target)
        .bind(&display_name)
        .bind(&hash)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = inserted else {
            return Err(AppError::BadRequest("该邮箱已注册，请直接登录".into()));
        };
        let user_id: Uuid = row.get("id");
        let upd = sqlx::query(
            "UPDATE account_invites
             SET used_at = now(), used_by_user_id = $1
             WHERE id = $2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()",
        )
        .bind(user_id)
        .bind(locked_id)
        .execute(&mut *tx)
        .await?;
        if upd.rows_affected() == 0 {
            tx.rollback().await?;
            return Err(AppError::BadRequest("邀请已失效".into()));
        }
        tx.commit().await?;
        tracing::info!(
            "[账户] 新用户通过邀请注册成功 user={} invite={}",
            user_id,
            locked_id
        );
        return finish_login(&state, user_id, device_name, platform, device_id).await;
    }

    // 兼容旧的白名单注册方式（管理员脚本/历史数据）
    let allowed = sqlx::query_scalar::<_, String>(
        "SELECT target FROM registration_allowlist WHERE lower(target) = $1 LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?;
    if allowed.is_none() {
        return Err(AppError::Forbidden(
            "当前仅支持通过邀请链接注册，请向已有用户索取邀请".into(),
        ));
    }
    let existing = sqlx::query("SELECT id FROM users WHERE email = $1 OR phone = $1 LIMIT 1")
        .bind(&target)
        .fetch_optional(&state.pool)
        .await?;
    if existing.is_some() {
        return Err(AppError::BadRequest("该账号已注册，请直接登录".into()));
    }
    let hash = tokio::task::spawn_blocking(move || hash_password(&pw))
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    let inserted = sqlx::query(
        "INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING RETURNING id",
    )
    .bind(&target)
    .bind(&display_name)
    .bind(&hash)
    .fetch_optional(&state.pool)
    .await?;
    let Some(row) = inserted else {
        return Err(AppError::BadRequest("该账号已注册，请直接登录".into()));
    };
    let user_id: Uuid = row.get("id");
    tracing::info!("[账户] 新用户注册成功 user={}", user_id);
    finish_login(&state, user_id, device_name, platform, device_id).await
}

#[derive(Deserialize)]
struct ResetPasswordRequestReq {
    target: String,
}

#[derive(Deserialize)]
struct ResetPasswordConfirmReq {
    target: String,
    code: String,
    new_password: String,
}

/// 忘记密码：向已注册邮箱发送重置密码验证码
async fn request_password_reset(
    State(state): State<AppState>,
    Json(req): Json<ResetPasswordRequestReq>,
) -> AppResult<Json<RequestOtpResp>> {
    let target = normalize_target(&req.target);
    let looks_email = validate_account_target(&target)?;
    if !looks_email {
        return Err(AppError::BadRequest("找回密码仅支持邮箱地址".into()));
    }
    if !state.config.auth_dev_mode && !state.config.email_otp_ready() {
        return Err(AppError::BadRequest(
            "服务端尚未配置邮件发送（SMTP），暂无法通过邮箱找回密码".into(),
        ));
    }
    let user_exists = sqlx::query("SELECT id FROM users WHERE email = $1 LIMIT 1")
        .bind(&target)
        .fetch_optional(&state.pool)
        .await?
        .is_some();
    if !user_exists {
        return Err(AppError::BadRequest("该邮箱尚未注册".into()));
    }

    // 频率限制：同目标 60 秒内只发送一次
    let recent: Option<chrono::DateTime<Utc>> = sqlx::query_scalar(
        "SELECT created_at FROM otp_codes WHERE target = $1 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(t) = recent {
        if Utc::now() - t < Duration::seconds(60) {
            return Err(AppError::BadRequest("发送过于频繁，请 60 秒后再试".into()));
        }
    }

    let u = Uuid::new_v4();
    let code = format!("{:06}", (u.as_u128() % 1_000_000) as u32);
    let code_hash = hash_code(&target, &code);
    let expires_at = Utc::now() + Duration::minutes(10);
    sqlx::query(
        "UPDATE otp_codes SET consumed_at = now()
         WHERE target = $1 AND purpose = 'reset' AND consumed_at IS NULL",
    )
    .bind(&target)
    .execute(&state.pool)
    .await?;
    let otp_id: Uuid = sqlx::query(
        "INSERT INTO otp_codes (target, code_hash, expires_at, purpose)
         VALUES ($1, $2, $3, 'reset') RETURNING id",
    )
    .bind(&target)
    .bind(&code_hash)
    .bind(expires_at)
    .fetch_one(&state.pool)
    .await?
    .get("id");

    if state.config.auth_dev_mode {
        tracing::info!("[开发模式] 给 {target} 的重置密码验证码：{code}");
        return Ok(Json(RequestOtpResp {
            ok: true,
            dev_code: Some(code),
        }));
    }
    if let Err(e) = crate::notify::send_otp_code(&state.config, &target, &code, "reset").await {
        let _ = sqlx::query("DELETE FROM otp_codes WHERE id = $1")
            .bind(otp_id)
            .execute(&state.pool)
            .await;
        tracing::warn!("[验证码] 发送重置密码邮件失败 to={}: {}", target, e);
        return Err(AppError::BadRequest(
            "验证码邮件发送失败，请稍后重试".into(),
        ));
    }
    tracing::info!("[验证码] 已发送重置密码验证码 to={}", target);
    Ok(Json(RequestOtpResp {
        ok: true,
        dev_code: None,
    }))
}

/// 忘记密码：校验邮箱验证码并设置新密码
async fn confirm_password_reset(
    State(state): State<AppState>,
    Json(req): Json<ResetPasswordConfirmReq>,
) -> AppResult<Json<serde_json::Value>> {
    let target = normalize_target(&req.target);
    let code = req.code.trim().to_string();
    if target.is_empty() || code.is_empty() {
        return Err(AppError::BadRequest("请输入邮箱和验证码".into()));
    }
    let len = req.new_password.chars().count();
    if len < 6 {
        return Err(AppError::BadRequest("新密码至少 6 位".into()));
    }
    if len > 128 {
        return Err(AppError::BadRequest("新密码不能超过 128 位".into()));
    }
    let row = sqlx::query(
        "SELECT id, code_hash, expires_at, attempts FROM otp_codes
         WHERE target = $1 AND purpose = 'reset' AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&target)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::BadRequest("请先获取邮箱验证码".into()))?;
    let otp_id: Uuid = row.get("id");
    let expires_at: chrono::DateTime<Utc> = row.get("expires_at");
    if expires_at < Utc::now() {
        let _ = sqlx::query("UPDATE otp_codes SET consumed_at = now() WHERE id = $1")
            .bind(otp_id)
            .execute(&state.pool)
            .await;
        return Err(AppError::BadRequest("验证码已过期，请重新获取".into()));
    }
    let stored_hash: String = row.get("code_hash");
    if stored_hash != hash_code(&target, &code) {
        let next: i32 = row.get::<i32, _>("attempts") + 1;
        if next >= 10 {
            sqlx::query("UPDATE otp_codes SET attempts = $1, consumed_at = now() WHERE id = $2")
                .bind(next)
                .bind(otp_id)
                .execute(&state.pool)
                .await?;
            return Err(AppError::BadRequest(
                "验证码错误次数过多，请重新获取验证码".into(),
            ));
        }
        sqlx::query("UPDATE otp_codes SET attempts = $1 WHERE id = $2")
            .bind(next)
            .bind(otp_id)
            .execute(&state.pool)
            .await?;
        return Err(AppError::BadRequest("验证码不正确".into()));
    }
    sqlx::query("UPDATE otp_codes SET consumed_at = now() WHERE id = $1")
        .bind(otp_id)
        .execute(&state.pool)
        .await?;

    let user = sqlx::query("SELECT id FROM users WHERE email = $1 LIMIT 1")
        .bind(&target)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::BadRequest("该邮箱尚未注册".into()))?;
    let user_id: Uuid = user.get("id");
    let new_pw = req.new_password;
    let hash = tokio::task::spawn_blocking(move || hash_password(&new_pw))
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(&hash)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    clear_login_failures(&state.pool, &target).await;
    tracing::info!("[账户] 用户通过邮箱验证码重置密码 user={}", user_id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn build_me(state: &AppState, user_id: Uuid) -> AppResult<Json<serde_json::Value>> {
    let user = sqlx::query(
        "SELECT id, email, phone, username, display_name, avatar_url, password_hash, created_at FROM users WHERE id = $1",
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
            "username": user.get::<Option<String>, _>("username"),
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
    let token = crate::auth::issue_privacy_token(&state.config.jwt_secret, user_id, &hash)
        .map_err(AppError::Internal)?;
    Ok(Json(serde_json::json!({ "ok": true, "privacy_token": token })))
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
    let stored_check = stored.clone();
    let ok = tokio::task::spawn_blocking(move || verify_password(&password, &stored_check))
        .await
        .unwrap_or(false);
    if !ok {
        return Err(AppError::BadRequest("隐私密码不正确".into()));
    }
    let token = crate::auth::issue_privacy_token(&state.config.jwt_secret, user_id, &stored)
        .map_err(AppError::Internal)?;
    Ok(Json(serde_json::json!({ "ok": true, "privacy_token": token })))
}

/// 部署后默认账号：不存在时自动创建（用户名 + 密码登录），并补绑默认邮箱
pub async fn ensure_default_account(
    pool: &sqlx::PgPool,
    username: &str,
    password: &str,
    email: &str,
) -> anyhow::Result<()> {
    let username = username.trim().to_lowercase();
    let email = email.trim().to_lowercase();
    if username.is_empty() || username.chars().count() < 3 {
        return Ok(());
    }

    if let Some(row) = sqlx::query("SELECT id, email FROM users WHERE lower(username) = $1 LIMIT 1")
        .bind(&username)
        .fetch_optional(pool)
        .await?
    {
        // 已存在：不覆盖用户名/密码/已有邮箱；仅当账号还没有邮箱时补绑默认邮箱
        if !email.is_empty() {
            let current_email: Option<String> = row.get("email");
            if current_email.as_deref().unwrap_or("").trim().is_empty() {
                let user_id: Uuid = row.get("id");
                let used_by_other: Option<Uuid> = sqlx::query_scalar(
                    "SELECT id FROM users WHERE lower(email) = $1 AND id <> $2 LIMIT 1",
                )
                .bind(&email)
                .bind(user_id)
                .fetch_optional(pool)
                .await?;
                if used_by_other.is_none() {
                    sqlx::query("UPDATE users SET email = $1 WHERE id = $2 AND email IS NULL")
                        .bind(&email)
                        .bind(user_id)
                        .execute(pool)
                        .await?;
                    tracing::info!("[账户] 已为默认账号 {} 绑定邮箱 {}", username, email);
                } else {
                    tracing::warn!(
                        "[账户] 默认账号 {} 绑定邮箱 {} 失败：该邮箱已被其他账号使用",
                        username,
                        email
                    );
                }
            }
        }
        return Ok(());
    }

    if password.chars().count() < 6 {
        tracing::warn!(
            "[账户] 未配置默认账号密码（DEFAULT_ACCOUNT_PASSWORD 至少 6 位），跳过自动创建默认账号 {}",
            username
        );
        return Ok(());
    }

    let email_in_use = if email.is_empty() {
        false
    } else {
        sqlx::query("SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1")
            .bind(&email)
            .fetch_optional(pool)
            .await?
            .is_some()
    };
    let email_to_use = if email_in_use {
        tracing::warn!("[账户] 默认邮箱 {} 已被其他账号使用，默认账号将不绑定邮箱", email);
        None
    } else if email.is_empty() {
        None
    } else {
        Some(email.clone())
    };

    let pw = password.to_string();
    let hash = tokio::task::spawn_blocking(move || hash_password(&pw))
        .await
        .map_err(|e| anyhow::anyhow!(e))?;
    let inserted = sqlx::query(
        "INSERT INTO users (username, display_name, email, password_hash) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING RETURNING id",
    )
    .bind(&username)
    .bind(&username)
    .bind(&email_to_use)
    .bind(&hash)
    .fetch_optional(pool)
    .await?;
    if inserted.is_some() {
        tracing::info!(
            "[账户] 已创建默认账号 {}（邮箱 {}，请登录后尽快修改默认密码）",
            username,
            email_to_use.as_deref().unwrap_or("未绑定")
        );
    }
    Ok(())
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
