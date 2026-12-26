use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::push::{self, load_settings_map, send_push, test_payload, ReportPush, CHANNELS};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/settings/push", get(get_push_settings).put(save_push_settings))
        .route("/api/v1/settings/push/test", post(test_push))
        .route("/api/v1/weekly/reports/{id}/push", post(push_weekly_report))
        .route("/api/v1/push/register", post(register_push_token))
        .route("/api/v1/push/unregister", post(unregister_push_token))
}

fn eff(map: &std::collections::HashMap<String, String>, key: &str) -> String {
    map.get(key).cloned().unwrap_or_default()
}

fn mask(s: &str) -> String {
    if s.is_empty() {
        "未设置".into()
    } else if s.chars().count() <= 8 {
        "••••••••".into()
    } else {
        let chars: Vec<char> = s.chars().collect();
        let head: String = chars[..3].iter().collect();
        let tail: String = chars[chars.len() - 3..].iter().collect();
        format!("{head}••••{tail}")
    }
}

fn settings_json(state: &AppState, map: &std::collections::HashMap<String, String>) -> serde_json::Value {
    let _ = state;
    let feishu_secret = eff(map, "push.feishu_secret");
    let dingtalk_secret = eff(map, "push.dingtalk_secret");
    let email_pass = eff(map, "push.email_pass");
    let daily_time = eff(map, "report.daily_time");
    let daily_time = if daily_time.is_empty() { "08:00".to_string() } else { daily_time };
    let weekly_day = eff(map, "report.weekly_day");
    let weekly_day = if weekly_day.is_empty() { "5".to_string() } else { weekly_day };
    let weekly_time = eff(map, "report.weekly_time");
    let weekly_time = if weekly_time.is_empty() { "17:00".to_string() } else { weekly_time };
    let review_time = eff(map, "review.time");
    let review_time = if review_time.is_empty() { "06:00".to_string() } else { review_time };
    let briefing_time = eff(map, "briefing.time");
    let briefing_time = if briefing_time.is_empty() { "07:00".to_string() } else { briefing_time };
    // 日报 / 周报推送时间独立配置，也独立于平台内生成时间
    let legacy_push_time = eff(map, "push.push_time");
    let push_daily_time = eff(map, "push.daily_time");
    let push_daily_time = if push_daily_time.is_empty() {
        if legacy_push_time.is_empty() { "08:30".to_string() } else { legacy_push_time.clone() }
    } else {
        push_daily_time
    };
    let push_weekly_time = eff(map, "push.weekly_time");
    let push_weekly_time = if push_weekly_time.is_empty() {
        if legacy_push_time.is_empty() { "17:30".to_string() } else { legacy_push_time }
    } else {
        push_weekly_time
    };
    serde_json::json!({
        "auto": eff(map, "push.auto") == "true",
        "daily_time": daily_time,
        "weekly_day": weekly_day,
        "weekly_time": weekly_time,
        "push_daily_time": push_daily_time,
        "push_weekly_time": push_weekly_time,
        "review_time": review_time,
        "briefing_time": briefing_time,
        "feishu": {
            "webhook": eff(map, "push.feishu_webhook"),
            "enabled": map.get("push.feishu_enabled").map(|v| v != "false").unwrap_or(true),
            "secret_set": !feishu_secret.is_empty(),
            "secret_masked": mask(&feishu_secret),
        },
        "dingtalk": {
            "webhook": eff(map, "push.dingtalk_webhook"),
            "enabled": map.get("push.dingtalk_enabled").map(|v| v != "false").unwrap_or(true),
            "secret_set": !dingtalk_secret.is_empty(),
            "secret_masked": mask(&dingtalk_secret),
        },
        "wecom": {
            "webhook": eff(map, "push.wecom_webhook"),
            "enabled": map.get("push.wecom_enabled").map(|v| v != "false").unwrap_or(true),
        },
        "email": {
            "enabled": map.get("push.email_enabled").map(|v| v != "false").unwrap_or(true),
            "host": eff(map, "push.email_host"),
            "port": eff(map, "push.email_port"),
            "user": eff(map, "push.email_user"),
            "pass_set": !email_pass.is_empty(),
            "pass_masked": mask(&email_pass),
            "from": eff(map, "push.email_from"),
            "to": eff(map, "push.email_to"),
        },
    })
}

async fn get_push_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let map = load_settings_map(&state.pool, user_id)
        .await
        .map_err(AppError::Internal)?;
    Ok(Json(settings_json(&state, &map)))
}

#[derive(Deserialize, Default)]
struct FeishuIn {
    #[serde(default)]
    webhook: Option<String>,
    #[serde(default)]
    secret: Option<String>,
    #[serde(default)]
    enabled: Option<bool>,
}
#[derive(Deserialize, Default)]
struct DingTalkIn {
    #[serde(default)]
    webhook: Option<String>,
    #[serde(default)]
    secret: Option<String>,
    #[serde(default)]
    enabled: Option<bool>,
}
#[derive(Deserialize, Default)]
struct WecomIn {
    #[serde(default)]
    webhook: Option<String>,
    #[serde(default)]
    enabled: Option<bool>,
}
#[derive(Deserialize, Default)]
struct EmailIn {
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    port: Option<String>,
    #[serde(default)]
    user: Option<String>,
    #[serde(default)]
    pass: Option<String>,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
}

#[derive(Deserialize, Default)]
struct SavePushSettings {
    #[serde(default)]
    auto: Option<bool>,
    /// 1=周一 … 7=周日
    #[serde(default)]
    schedule_day: Option<String>,
    /// HH:MM 旧字段（兼容旧客户端）
    #[serde(default)]
    schedule_time: Option<String>,
    /// 日报生成时间 HH:MM（默认 08:00）
    #[serde(default)]
    daily_time: Option<String>,
    /// 周报生成星期（1=周一 … 7=周日，默认 5=周五）
    #[serde(default)]
    weekly_day: Option<String>,
    /// 周报生成时间 HH:MM（默认 17:00）
    #[serde(default)]
    weekly_time: Option<String>,
    /// 日报外部推送时间 HH:MM（默认 08:30）
    #[serde(default)]
    push_daily_time: Option<String>,
    /// 周报外部推送时间 HH:MM（默认 17:30）
    #[serde(default)]
    push_weekly_time: Option<String>,
    /// 每日「昨日重温」生成时间 HH:MM
    #[serde(default)]
    review_time: Option<String>,
    /// 每日「今日陪伴」生成时间 HH:MM（默认 07:00）
    #[serde(default)]
    briefing_time: Option<String>,
    #[serde(default)]
    feishu: FeishuIn,
    #[serde(default)]
    dingtalk: DingTalkIn,
    #[serde(default)]
    wecom: WecomIn,
    #[serde(default)]
    email: EmailIn,
}

async fn put_setting(state: &AppState, user_id: Uuid, key: &str, value: &str) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO user_settings (user_id, key, value, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
    )
    .bind(user_id)
    .bind(key)
    .bind(value)
    .execute(&state.pool)
    .await?;
    Ok(())
}

async fn save_push_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<SavePushSettings>,
) -> AppResult<Json<serde_json::Value>> {
    let mut map = load_settings_map(&state.pool, user_id)
        .await
        .map_err(AppError::Internal)?;
    let mut updates: Vec<(String, String)> = vec![];
    if let Some(auto) = body.auto {
        updates.push(("push.auto".into(), if auto { "true".into() } else { "false".into() }));
    }
    if let Some(day) = body.schedule_day.as_ref().map(|s| s.trim()).filter(|s| matches!(*s, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "0" | "daily")) {
        let normalized = if day == "0" || day == "daily" { "daily" } else { day };
        updates.push(("push.schedule_day".into(), normalized.to_string()));
    }
    if let Some(t) = body.schedule_time.as_ref().map(|s| s.trim()).filter(|s| {
        let mut parts = s.split(':');
        let h: Option<u32> = parts.next().and_then(|x| x.parse().ok());
        let m: Option<u32> = parts.next().and_then(|x| x.parse().ok());
        parts.next().is_none() && matches!(h, Some(0..=23)) && matches!(m, Some(0..=59))
    }) {
        updates.push(("push.schedule_time".into(), t.to_string()));
    }
    let valid_time = |s: &str| {
        let mut parts = s.split(':');
        let h: Option<u32> = parts.next().and_then(|x| x.parse().ok());
        let m: Option<u32> = parts.next().and_then(|x| x.parse().ok());
        parts.next().is_none() && matches!(h, Some(0..=23)) && matches!(m, Some(0..=59))
    };
    if let Some(t) = body.daily_time.as_ref().map(|s| s.trim()).filter(|s| valid_time(s)) {
        updates.push(("report.daily_time".into(), t.to_string()));
    }
    if let Some(d) = body.weekly_day.as_ref().map(|s| s.trim()).filter(|s| matches!(*s, "1" | "2" | "3" | "4" | "5" | "6" | "7")) {
        updates.push(("report.weekly_day".into(), d.to_string()));
    }
    if let Some(t) = body.weekly_time.as_ref().map(|s| s.trim()).filter(|s| valid_time(s)) {
        updates.push(("report.weekly_time".into(), t.to_string()));
    }
    if let Some(t) = body.push_daily_time.as_ref().map(|s| s.trim()).filter(|s| valid_time(s)) {
        updates.push(("push.daily_time".into(), t.to_string()));
    }
    if let Some(t) = body.push_weekly_time.as_ref().map(|s| s.trim()).filter(|s| valid_time(s)) {
        updates.push(("push.weekly_time".into(), t.to_string()));
    }
    if let Some(t) = body.review_time.as_ref().map(|s| s.trim()).filter(|s| {
        let mut parts = s.split(':');
        let h: Option<u32> = parts.next().and_then(|x| x.parse().ok());
        let m: Option<u32> = parts.next().and_then(|x| x.parse().ok());
        parts.next().is_none() && matches!(h, Some(0..=23)) && matches!(m, Some(0..=59))
    }) {
        updates.push(("review.time".into(), t.to_string()));
    }
    if let Some(t) = body.briefing_time.as_ref().map(|s| s.trim()).filter(|s| valid_time(s)) {
        updates.push(("briefing.time".into(), t.to_string()));
    }
    fn opt(updates: &mut Vec<(String, String)>, key: &str, val: &Option<String>) {
        if let Some(v) = val {
            updates.push((key.to_string(), v.trim().to_string()));
        }
    }
    if let Some(en) = body.feishu.enabled {
        updates.push(("push.feishu_enabled".into(), if en { "true".into() } else { "false".into() }));
    }
    opt(&mut updates, "push.feishu_webhook", &body.feishu.webhook);
    if let Some(s) = body.feishu.secret.as_ref().map(|x| x.trim()).filter(|x| !x.is_empty()) {
        updates.push(("push.feishu_secret".into(), s.to_string()));
    }
    if let Some(en) = body.dingtalk.enabled {
        updates.push(("push.dingtalk_enabled".into(), if en { "true".into() } else { "false".into() }));
    }
    opt(&mut updates, "push.dingtalk_webhook", &body.dingtalk.webhook);
    if let Some(s) = body.dingtalk.secret.as_ref().map(|x| x.trim()).filter(|x| !x.is_empty()) {
        updates.push(("push.dingtalk_secret".into(), s.to_string()));
    }
    if let Some(en) = body.wecom.enabled {
        updates.push(("push.wecom_enabled".into(), if en { "true".into() } else { "false".into() }));
    }
    opt(&mut updates, "push.wecom_webhook", &body.wecom.webhook);
    if let Some(en) = body.email.enabled {
        updates.push(("push.email_enabled".into(), if en { "true".into() } else { "false".into() }));
    }
    opt(&mut updates, "push.email_host", &body.email.host);
    opt(&mut updates, "push.email_port", &body.email.port);
    opt(&mut updates, "push.email_user", &body.email.user);
    if let Some(s) = body.email.pass.as_ref().map(|x| x.trim()).filter(|x| !x.is_empty()) {
        updates.push(("push.email_pass".into(), s.to_string()));
    }
    opt(&mut updates, "push.email_from", &body.email.from);
    opt(&mut updates, "push.email_to", &body.email.to);

    for (k, v) in updates {
        put_setting(&state, user_id, &k, &v).await?;
        map.insert(k, v);
    }
    Ok(Json(settings_json(&state, &map)))
}

#[derive(Deserialize)]
struct TestPushReq {
    channel: String,
}

async fn test_push(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<TestPushReq>,
) -> AppResult<Json<serde_json::Value>> {
    if !CHANNELS.contains(&req.channel.as_str()) {
        return Err(AppError::BadRequest("未知推送通道".into()));
    }
    let map = load_settings_map(&state.pool, user_id)
        .await
        .map_err(AppError::Internal)?;
    let payload = test_payload(&state);
    match send_push(&state, &req.channel, &map, &payload).await {
        Ok(detail) => Ok(Json(serde_json::json!({ "ok": true, "detail": detail }))),
        Err(e) => Ok(Json(serde_json::json!({ "ok": false, "detail": e }))),
    }
}

#[derive(Deserialize, Default)]
struct PushWeeklyReq {
    #[serde(default)]
    channels: Option<Vec<String>>,
}

async fn push_weekly_report(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
    body: Option<Json<PushWeeklyReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let channels = body.and_then(|Json(b)| b.channels);
    let results = push::push_report(&state, user_id, id, channels)
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let list: Vec<serde_json::Value> = results
        .into_iter()
        .map(|(ch, ok, detail)| serde_json::json!({ "channel": ch, "ok": ok, "detail": detail }))
        .collect();
    Ok(Json(serde_json::json!({ "results": list })))
}

// 让未使用告警消失：保留类型引用以备扩展
#[allow(dead_code)]
pub fn _payload_type(_: ReportPush, _: fn(&AppState) -> ReportPush) {}


#[derive(Deserialize, Default)]
struct PushTokenIn {
    #[serde(default)]
    token: String,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    device_name: Option<String>,
}

async fn register_push_token(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<PushTokenIn>,
) -> AppResult<Json<serde_json::Value>> {
    let token = body.token.trim();
    let valid = (token.starts_with("ExpoPushToken[") || token.starts_with("ExponentPushToken["))
        && token.ends_with(']')
        && token.chars().count() <= 300;
    if !valid {
        return Err(AppError::BadRequest("无效的 Expo 推送令牌".into()));
    }
    let platform = body
        .platform
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| ["android", "ios"].contains(&s))
        .unwrap_or("android");
    let device_name = body
        .device_name
        .as_deref()
        .map(|s| s.trim().chars().take(100).collect::<String>())
        .filter(|s| !s.is_empty());
    sqlx::query(
        "INSERT INTO push_tokens (user_id, token, platform, device_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (token) DO UPDATE SET
            user_id = EXCLUDED.user_id,
            platform = EXCLUDED.platform,
            device_name = COALESCE(EXCLUDED.device_name, push_tokens.device_name),
            updated_at = now()",
    )
    .bind(user_id)
    .bind(token)
    .bind(platform)
    .bind(device_name)
    .execute(&state.pool)
    .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn unregister_push_token(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<PushTokenIn>,
) -> AppResult<Json<serde_json::Value>> {
    let token = body.token.trim();
    if !token.is_empty() {
        sqlx::query("DELETE FROM push_tokens WHERE user_id = $1 AND token = $2")
            .bind(user_id)
            .bind(token)
            .execute(&state.pool)
            .await?;
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}
