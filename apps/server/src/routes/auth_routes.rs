use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Duration, Utc};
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
}

/// 需要登录态的路由
pub fn me_router() -> Router<AppState> {
    Router::new().route("/api/v1/me", get(me))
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

    // 登记 / 更新设备
    let platform = req.platform.unwrap_or_else(|| "macos".into());
    let platform = if ["macos", "windows", "ios", "android", "web"].contains(&platform.as_str()) {
        platform
    } else {
        "macos".into()
    };
    let device_name = req.device_name.unwrap_or_else(|| "拾穗桌面端".into());
    let device_id: Uuid = if let Some(did) = req.device_id {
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
        .unwrap_or_else(Uuid::nil)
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

async fn me(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let user = sqlx::query("SELECT id, email, phone, display_name, created_at FROM users WHERE id = $1")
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
        },
        "devices": devices.into_iter().map(|d| serde_json::json!({
            "id": d.get::<Uuid, _>("id"),
            "name": d.get::<String, _>("name"),
            "platform": d.get::<String, _>("platform"),
            "last_seen_at": d.get::<chrono::DateTime<Utc>, _>("last_seen_at"),
        })).collect::<Vec<_>>(),
        "auth_required": state.config.auth_required,
    })))
}
