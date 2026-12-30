use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use sqlx::{PgPool, Row};

use crate::ai::llm::LlmClient;
use crate::auth::CurrentUser;
use crate::config::{apply_provider_map, normalize_base, Config, ProviderCfg};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/settings/ai", get(get_ai_settings).put(save_ai_settings))
        .route("/api/v1/settings/ai/test", post(test_ai_settings))
        .route("/api/v1/settings/diary", get(get_diary_settings).put(save_diary_settings))
}

/// 四类能力各自独立配置：对话 / Embedding / ASR / 视觉
const CAPS: [&str; 4] = ["chat", "embed", "asr", "vision"];

fn k(cap: &str, field: &str) -> String {
    format!("{cap}.{field}")
}

/// 读取某个用户保存在 user_settings 里的 AI 配置（去掉 ai. 前缀）
async fn load_user_ai_map(pool: &PgPool, user_id: uuid::Uuid) -> anyhow::Result<HashMap<String, String>> {
    let rows = sqlx::query(
        "SELECT key, value FROM user_settings WHERE user_id = $1 AND key LIKE 'ai.%'",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let mut map = HashMap::new();
    for r in rows {
        let key: String = r.get("key");
        let value: String = r.get("value");
        if let Some(stripped) = key.strip_prefix("ai.") {
            map.insert(stripped.to_string(), value);
        }
    }
    Ok(map)
}

fn provider_mut<'a>(cfg: &'a mut Config, cap: &str) -> &'a mut ProviderCfg {
    match cap {
        "chat" => &mut cfg.ai_chat,
        "embed" => &mut cfg.ai_embed,
        "asr" => &mut cfg.ai_asr,
        _ => &mut cfg.ai_vision,
    }
}

fn provider_ref<'a>(cfg: &'a Config, cap: &str) -> &'a ProviderCfg {
    match cap {
        "chat" => &cfg.ai_chat,
        "embed" => &cfg.ai_embed,
        "asr" => &cfg.ai_asr,
        _ => &cfg.ai_vision,
    }
}

/// 把数据库里保存的设置叠加到环境变量配置上（空字符串也覆盖，表示用户主动清空了该项）
pub fn apply_map(cfg: &mut Config, map: &HashMap<String, String>) {
    apply_provider_map(cfg, map);
}

/// 计算某个用户生效的 AI 配置：
/// - 本地/单用户模式（AUTH_REQUIRED=false）以环境变量配置为默认，再叠加用户配置
/// - 公网多用户模式（AUTH_REQUIRED=true）只使用该用户自己的配置，不共享服务端环境变量 Key
fn effective_cfg(state: &AppState, map: &HashMap<String, String>) -> Config {
    let mut cfg = state.config.clone();
    if state.config.auth_required {
        cfg.ai_chat = ProviderCfg::default();
        cfg.ai_embed = ProviderCfg::default();
        cfg.ai_asr = ProviderCfg::default();
        cfg.ai_vision = ProviderCfg::default();
    }
    if let Some(platform_embed) = cfg.platform_embed_provider() {
        cfg.ai_embed = platform_embed;
    }
    apply_map(&mut cfg, map);
    cfg
}

fn mask_key(key: &str) -> String {
    if key.is_empty() {
        "未设置".to_string()
    } else if key.chars().count() <= 8 {
        "••••••••".to_string()
    } else {
        let chars: Vec<char> = key.chars().collect();
        let head: String = chars[..4].iter().collect();
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("{head}••••{tail}")
    }
}

fn settings_json(cfg: &Config) -> serde_json::Value {
    let mut providers = serde_json::Map::new();
    for cap in CAPS {
        let p = provider_ref(cfg, cap);
        providers.insert(
            cap.to_string(),
            serde_json::json!({
                "base": p.base,
                "api_key_masked": mask_key(&p.key),
                "api_key_set": !p.key.is_empty(),
                "model": p.model,
            }),
        );
    }

    let llm = LlmClient::from_config(cfg);
    let llm = llm.as_ref();
    serde_json::json!({
        "providers": providers,
        "active": {
            "llm": llm.map(|l| l.has_chat()).unwrap_or(false),
            "embedding": llm.map(|l| l.has_embed()).unwrap_or(false),
            "asr": llm.map(|l| l.has_asr()).unwrap_or(false),
            "vision": llm.map(|l| l.has_vision()).unwrap_or(false),
        },
    })
}

async fn get_ai_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let map = load_user_ai_map(&state.pool, user_id)
        .await
        .map_err(AppError::Internal)?;
    let cfg = effective_cfg(&state, &map);
    Ok(Json(settings_json(&cfg)))
}

#[derive(Deserialize, Default)]
struct ProviderInput {
    #[serde(default)]
    base: Option<String>,
    /// 留空 / 不传表示不修改已保存的 key
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

#[derive(Deserialize, Default)]
struct SaveAiSettings {
    #[serde(default)]
    chat: ProviderInput,
    #[serde(default)]
    embed: ProviderInput,
    #[serde(default)]
    asr: ProviderInput,
    #[serde(default)]
    vision: ProviderInput,
}

async fn upsert_setting(
    pool: &PgPool,
    user_id: uuid::Uuid,
    key: &str,
    value: &str,
) -> AppResult<()> {
    let storage_key = format!("ai.{key}");
    sqlx::query(
        "INSERT INTO user_settings (user_id, key, value, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
    )
    .bind(user_id)
    .bind(&storage_key)
    .bind(value)
    .execute(pool)
    .await?;
    Ok(())
}

async fn save_ai_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<SaveAiSettings>,
) -> AppResult<Json<serde_json::Value>> {
    let mut map = load_user_ai_map(&state.pool, user_id)
        .await
        .map_err(AppError::Internal)?;

    let inputs: [(&str, &ProviderInput); 4] = [
        ("chat", &body.chat),
        ("embed", &body.embed),
        ("asr", &body.asr),
        ("vision", &body.vision),
    ];
    for (cap, input) in inputs {
        if let Some(base) = &input.base {
            let v = normalize_base(base);
            upsert_setting(&state.pool, user_id, &k(cap, "base"), &v).await?;
            map.insert(k(cap, "base"), v);
        }
        if let Some(model) = &input.model {
            let v = model.trim().to_string();
            upsert_setting(&state.pool, user_id, &k(cap, "model"), &v).await?;
            map.insert(k(cap, "model"), v);
        }
        if let Some(secret) = input.api_key.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            upsert_setting(&state.pool, user_id, &k(cap, "key"), secret).await?;
            map.insert(k(cap, "key"), secret.to_string());
        }
    }

    // 热更新当前用户的 AI 客户端（同一账号其他设备下次请求即读取新配置）
    let cfg = effective_cfg(&state, &map);
    let client = LlmClient::from_config(&cfg).map(Arc::new);
    let configured = client.is_some();
    state.set_llm_for(user_id, client);

    tracing::info!(
        "用户 AI 配置已更新 user={}（{}）",
        user_id,
        if configured { "已启用" } else { "未配置任何能力，已停用" }
    );
    Ok(Json(settings_json(&cfg)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::test_config;

    #[test]
    fn mask_key_hides_middle() {
        assert_eq!(mask_key(""), "未设置");
        assert_eq!(mask_key("short"), "••••••••");
        assert_eq!(mask_key("sk-abcdefgh1234"), "sk-a••••1234");
    }

    #[test]
    fn apply_map_overrides_each_provider_independently() {
        let mut cfg = test_config();
        let mut map = HashMap::new();
        map.insert(k("chat", "base"), "https://chat.example/v1/".to_string());
        map.insert(k("chat", "key"), "chat-key".to_string());
        map.insert(k("chat", "model"), "chat-model".to_string());
        map.insert(k("embed", "base"), "https://embed.example/v1".to_string());
        map.insert(k("embed", "key"), "embed-key".to_string());
        map.insert(k("embed", "model"), "embed-model".to_string());
        map.insert(k("vision", "model"), "".to_string());

        apply_map(&mut cfg, &map);

        assert_eq!(cfg.ai_chat.base, "https://chat.example/v1");
        assert_eq!(cfg.ai_chat.key, "chat-key");
        assert_eq!(cfg.ai_embed.base, "https://embed.example/v1");
        assert_eq!(cfg.ai_embed.key, "embed-key");
        assert!(cfg.ai_asr.base.is_empty());
        assert_eq!(cfg.ai_vision.model, "");
    }
}

fn apply_inputs(cfg: &mut Config, inputs: &[(&str, &ProviderInput)]) {
    for (cap, input) in inputs {
        let p = provider_mut(cfg, cap);
        if let Some(base) = &input.base {
            p.base = normalize_base(base);
        }
        if let Some(model) = &input.model {
            p.model = model.trim().to_string();
        }
        if let Some(key) = input.api_key.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            p.key = key.to_string();
        }
    }
}

#[derive(Deserialize, Default)]
struct TestAiSettings {
    #[serde(default)]
    chat: ProviderInput,
    #[serde(default)]
    embed: ProviderInput,
    #[serde(default)]
    asr: ProviderInput,
    #[serde(default)]
    vision: ProviderInput,
    /// 只测试指定能力；不传则测试所有已配置完整的能力
    #[serde(default)]
    targets: Option<Vec<String>>,
}

fn test_wav() -> Vec<u8> {
    let sample_rate: u32 = 16000;
    let n = (sample_rate * 400 / 1000) as usize;
    let mut pcm = Vec::with_capacity(n * 2);
    for i in 0..n {
        let t = i as f32 / sample_rate as f32;
        let s = ((t * 440.0 * 2.0 * std::f32::consts::PI).sin() * 0.2 * 32767.0) as i16;
        pcm.extend_from_slice(&s.to_le_bytes());
    }
    let data_len = pcm.len() as u32;
    let mut w = Vec::new();
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&(36 + data_len).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes());
    w.extend_from_slice(&sample_rate.to_le_bytes());
    w.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    w.extend_from_slice(&2u16.to_le_bytes());
    w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data");
    w.extend_from_slice(&data_len.to_le_bytes());
    w.extend_from_slice(&pcm);
    w
}

fn tiny_png() -> Vec<u8> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
        .unwrap_or_default()
}

fn preview(s: &str, max: usize) -> String {
    let t = s.trim().replace('\n', " ");
    if t.chars().count() <= max {
        t
    } else {
        t.chars().take(max).collect::<String>() + "…"
    }
}

async fn test_capability(client: &LlmClient, cap: &str) -> serde_json::Value {
    let started = std::time::Instant::now();
    let skipped = || {
        serde_json::json!({ "ok": false, "skipped": true, "detail": "未配置完整（需要 Base、Key、模型三项）" })
    };
    let res: Result<String, anyhow::Error> = match cap {
        "chat" => {
            if !client.has_chat() {
                return skipped();
            }
            client
                .answer("这是一次连接测试，请只回复：连接成功", &["连接测试用的示例原文。".to_string()], &[])
                .await
                .map(|r| format!("模型回复：{}", preview(&r, 60)))
        }
        "embed" => {
            if !client.has_embed() {
                return skipped();
            }
            client
                .embed(&["连接测试".to_string()])
                .await
                .map(|v| format!("向量维度 {}", v.first().map(|x| x.len()).unwrap_or(0)))
        }
        "asr" => {
            if !client.has_asr() {
                return skipped();
            }
            client
                .transcribe(test_wav(), "test.wav", "audio/wav")
                .await
                .map(|t| {
                    if t.trim().is_empty() {
                        "接口可用（返回空文本）".to_string()
                    } else {
                        format!("转写结果：{}", preview(&t, 60))
                    }
                })
        }
        "vision" => {
            if !client.has_vision() {
                return skipped();
            }
            client
                .describe_image(&tiny_png(), "image/png")
                .await
                .map(|t| format!("模型回复：{}", preview(&t, 60)))
        }
        other => Err(anyhow::anyhow!("未知能力: {other}")),
    };

    match res {
        Ok(detail) => serde_json::json!({ "ok": true, "detail": detail, "ms": started.elapsed().as_millis() as u64 }),
        Err(e) => serde_json::json!({ "ok": false, "detail": preview(&e.to_string(), 200) }),
    }
}

/// 测试连接：用表单里当前填写的值（不保存）实际调用一次对应服务商的接口
async fn test_ai_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<TestAiSettings>,
) -> AppResult<Json<serde_json::Value>> {
    let map = load_user_ai_map(&state.pool, user_id)
        .await
        .map_err(AppError::Internal)?;
    let mut cfg = effective_cfg(&state, &map);
    apply_inputs(
        &mut cfg,
        &[
            ("chat", &body.chat),
            ("embed", &body.embed),
            ("asr", &body.asr),
            ("vision", &body.vision),
        ],
    );

    let Some(client) = LlmClient::from_config(&cfg) else {
        return Ok(Json(serde_json::json!({
            "results": {
                "chat": { "ok": false, "skipped": true, "detail": "未配置" },
                "embed": { "ok": false, "skipped": true, "detail": "未配置" },
                "asr": { "ok": false, "skipped": true, "detail": "未配置" },
                "vision": { "ok": false, "skipped": true, "detail": "未配置" },
            }
        })));
    };

    let targets: Vec<String> = match &body.targets {
        Some(t) if !t.is_empty() => t.clone(),
        _ => CAPS
            .iter()
            .filter(|cap| match **cap {
                "chat" => client.has_chat(),
                "embed" => client.has_embed(),
                "asr" => client.has_asr(),
                _ => client.has_vision(),
            })
            .map(|c| c.to_string())
            .collect(),
    };

    // 四类能力并行测试，互不阻塞
    let mut handles = vec![];
    for cap in targets {
        let client = client.clone();
        handles.push(tokio::spawn(async move {
            let r = test_capability(&client, &cap).await;
            (cap, r)
        }));
    }
    let mut results = serde_json::Map::new();
    for h in handles {
        if let Ok((cap, r)) = h.await {
            if r.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                tracing::warn!("AI 连接测试失败 cap={cap}: {r}");
            }
            results.insert(cap, r);
        }
    }
    Ok(Json(serde_json::json!({ "results": results })))
}


// ---------- 日记设置 ----------
async fn get_diary_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let val: Option<String> = sqlx::query_scalar(
        "SELECT value FROM user_settings WHERE user_id = $1 AND key = 'diary.calendar_entry'",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let calendar_entry = val.map(|v| v != "false").unwrap_or(true);
    Ok(Json(serde_json::json!({ "calendar_entry": calendar_entry })))
}

#[derive(Deserialize)]
struct DiarySettingsInput {
    #[serde(default)]
    calendar_entry: Option<bool>,
}

async fn save_diary_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<DiarySettingsInput>,
) -> AppResult<Json<serde_json::Value>> {
    if let Some(en) = body.calendar_entry {
        sqlx::query(
            "INSERT INTO user_settings (user_id, key, value, updated_at)
             VALUES ($1, 'diary.calendar_entry', $2, now())
             ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
        )
        .bind(user_id)
        .bind(if en { "true" } else { "false" })
        .execute(&state.pool)
        .await?;
    }
    get_diary_settings(State(state), CurrentUser(user_id)).await
}
