use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use sqlx::Row;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::crypto::{decrypt_fragment, encrypt_json, encrypt_text};
use crate::error::{AppError, AppResult};
use crate::models::Fragment;
use crate::state::AppState;

const CHANNELS: [&str; 2] = ["sandbox", "subscription"];

/// 公开回调：微信服务器验签 / 接收消息（不走 JWT 鉴权）
pub fn public_router() -> Router<AppState> {
    Router::new().route("/api/v1/webhooks/wechat/{channel}", get(verify_url).post(receive_msg))
}

/// 受保护的配置读写
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/settings/wechat", get(get_settings).put(save_settings))
        .route("/api/v1/settings/wechat/bind-code", post(create_bind_code))
        .route("/api/v1/settings/wechat/bindings/{id}", delete(delete_binding))
}

#[derive(Clone, Debug, Default)]
struct ChannelCfg {
    channel: String,
    enabled: bool,
    app_id: String,
    app_secret: String,
    token: String,
    allow_active_push: bool,
    bind_user_id: Option<Uuid>,
}

async fn load_cfg(state: &AppState, channel: &str) -> AppResult<Option<ChannelCfg>> {
    let row = sqlx::query(
        "SELECT channel, enabled, app_id, app_secret, token, allow_active_push, bind_user_id
         FROM wechat_mp_configs WHERE channel = $1",
    )
    .bind(channel)
    .fetch_optional(&state.pool)
    .await?;
    Ok(row.map(|r| {
        let channel: String = r.get("channel");
        let allow_active_push = r.get::<bool, _>("allow_active_push")
            && channel != "subscription";
        ChannelCfg {
            channel,
            enabled: r.get("enabled"),
            app_id: r.get("app_id"),
            app_secret: r.get("app_secret"),
            token: r.get("token"),
            allow_active_push,
            bind_user_id: r.get("bind_user_id"),
        }
    }))
}

// ---------- 签名与 XML 解析 ----------

fn sha1_hex(input: &str) -> String {
    let mut h = Sha1::new();
    h.update(input.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// 微信 SHA1 验签：token/timestamp/nonce 字典序排序后拼接取 SHA1
pub fn check_signature(token: &str, timestamp: &str, nonce: &str, signature: &str) -> bool {
    let mut parts = [token, timestamp, nonce];
    parts.sort();
    let joined = parts.concat();
    sha1_hex(&joined).eq_ignore_ascii_case(signature.trim())
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn xml_field(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    let mut raw = xml[start..end].trim();
    if let Some(inner) = raw.strip_prefix("<![CDATA[").and_then(|s| s.strip_suffix("]]>")) {
        raw = inner;
    }
    let val = if raw.contains("&") { xml_unescape(raw) } else { raw.to_string() };
    if val.trim().is_empty() {
        None
    } else {
        Some(val.trim().to_string())
    }
}

#[derive(Debug, Default, Clone)]
struct WxMessage {
    to_user: String,
    from_user: String,
    create_time: String,
    msg_type: String,
    content: String,
    msg_id: String,
    pic_url: String,
    recognition: String,
    event: String,
}

fn parse_wx_xml(xml: &str) -> WxMessage {
    WxMessage {
        to_user: xml_field(xml, "ToUserName").unwrap_or_default(),
        from_user: xml_field(xml, "FromUserName").unwrap_or_default(),
        create_time: xml_field(xml, "CreateTime").unwrap_or_default(),
        msg_type: xml_field(xml, "MsgType")
            .unwrap_or_default()
            .to_lowercase(),
        content: xml_field(xml, "Content").unwrap_or_default(),
        msg_id: xml_field(xml, "MsgId").unwrap_or_default(),
        pic_url: xml_field(xml, "PicUrl").unwrap_or_default(),
        recognition: xml_field(xml, "Recognition").unwrap_or_default(),
        event: xml_field(xml, "Event").unwrap_or_default().to_lowercase(),
    }
}

fn cdata(s: &str) -> String {
    s.replace("]]>", "]]]]><![CDATA[>")
}

fn passive_text_xml(to_user: &str, from_user: &str, content: &str) -> String {
    let ts = chrono::Utc::now().timestamp();
    format!(
        "<xml><ToUserName><![CDATA[{}]]></ToUserName><FromUserName><![CDATA[{}]]></FromUserName><CreateTime>{}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[{}]]></Content></xml>",
        cdata(to_user),
        cdata(from_user),
        ts,
        cdata(content)
    )
}

fn plain(status: StatusCode, body: impl Into<String>) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        body.into(),
    )
        .into_response()
}

fn xml_resp(body: String) -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/xml; charset=utf-8")],
        body,
    )
        .into_response()
}

fn percent_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

#[derive(Deserialize)]
struct WxQuery {
    #[serde(default)]
    signature: Option<String>,
    #[serde(default)]
    timestamp: Option<String>,
    #[serde(default)]
    nonce: Option<String>,
    #[serde(default)]
    echostr: Option<String>,
}

struct VerifiedCfg {
    cfg: ChannelCfg,
    timestamp: String,
    nonce: String,
}

fn verify_query(cfg: Option<ChannelCfg>, q: &WxQuery) -> Result<VerifiedCfg, Response> {
    let Some(cfg) = cfg else {
        return Err(plain(StatusCode::NOT_FOUND, "unknown channel"));
    };
    if !cfg.enabled {
        return Err(plain(StatusCode::FORBIDDEN, "channel disabled"));
    }
    let signature = q.signature.as_deref().unwrap_or("");
    let timestamp = q.timestamp.clone().unwrap_or_default();
    let nonce = q.nonce.clone().unwrap_or_default();
    if signature.is_empty() || !check_signature(&cfg.token, &timestamp, &nonce, signature) {
        return Err(plain(StatusCode::FORBIDDEN, "invalid signature"));
    }
    Ok(VerifiedCfg {
        cfg,
        timestamp,
        nonce,
    })
}

/// GET：微信后台配置回调 URL 时验签并回显 echostr
async fn verify_url(
    Path(channel): Path<String>,
    Query(q): Query<WxQuery>,
    State(state): State<AppState>,
) -> Response {
    let cfg = match load_cfg(&state, &channel).await {
        Ok(c) => c,
        Err(e) => return plain(StatusCode::INTERNAL_SERVER_ERROR, format!("config error: {e}")),
    };
    match verify_query(cfg, &q) {
        Ok(_) => plain(StatusCode::OK, q.echostr.unwrap_or_default()),
        Err(resp) => resp,
    }
}

/// POST：接收用户发来的微信消息；同步快速回执，后台异步入库 + AI 加工
async fn receive_msg(
    Path(channel): Path<String>,
    Query(q): Query<WxQuery>,
    State(state): State<AppState>,
    body: String,
) -> Response {
    let cfg = match load_cfg(&state, &channel).await {
        Ok(c) => c,
        Err(e) => return plain(StatusCode::INTERNAL_SERVER_ERROR, format!("config error: {e}")),
    };
    let verified = match verify_query(cfg, &q) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let cfg = verified.cfg;
    let msg = parse_wx_xml(&body);
    tracing::info!(
        "[微信] 收到消息 channel={} type={} from={} msgid={}",
        cfg.channel,
        msg.msg_type,
        msg.from_user,
        msg.msg_id
    );

    if cfg.channel != "sandbox" && cfg.channel != "subscription" {
        return plain(StatusCode::NOT_FOUND, "unknown channel");
    }

    // 关注等事件：直接被动欢迎语
    if msg.msg_type == "event" {
        if msg.event == "subscribe" {
            return xml_resp(passive_text_xml(
                &msg.from_user,
                &msg.to_user,
                "欢迎使用拾穗。若尚未绑定，请先登录拾穗，在「设置 → 消息源」生成绑定码，再用本微信发送「绑定 绑定码」；绑定完成后直接发送文字、链接、图片即可存入你的碎片库。",
            ));
        }
        return plain(StatusCode::OK, "success");
    }

    if !["text", "image", "voice"].contains(&msg.msg_type.as_str()) {
        if cfg.allow_active_push {
            return plain(StatusCode::OK, "success");
        }
        return xml_resp(passive_text_xml(
            &msg.from_user,
            &msg.to_user,
            "暂不支持该消息类型，请发送文字、链接、图片或语音。",
        ));
    }

    // 绑定 / 解绑命令：同步处理，不进入碎片库
    if msg.msg_type == "text" {
        if let Some(cmd) = parse_text_command(&msg.content) {
            let reply = handle_text_command(&state, &cfg, &msg.from_user, cmd).await;
            tracing::info!(
                "[微信] 处理绑定命令 channel={} from={} reply={}",
                cfg.channel,
                mask_openid(&msg.from_user),
                reply
            );
            return xml_resp(passive_text_xml(&msg.from_user, &msg.to_user, &reply));
        }
    }

    // openid → 拾穗用户：优先查绑定表；通道还没有任何绑定时兼容旧配置归属账号
    let user_id = match resolve_sender_user(&state, &cfg, &msg.from_user).await {
        Ok(Some(uid)) => uid,
        Ok(None) => {
            tracing::info!(
                "[微信] 未绑定发送者 channel={} openid={}",
                cfg.channel,
                mask_openid(&msg.from_user)
            );
            let reply = "当前微信尚未绑定拾穗账号。请先登录拾穗，在「设置 → 消息源」生成绑定码，然后发送：绑定 绑定码";
            return xml_resp(passive_text_xml(&msg.from_user, &msg.to_user, reply));
        }
        Err(e) => {
            tracing::error!("[微信] 查询绑定关系失败 channel={}: {e}", cfg.channel);
            return plain(StatusCode::INTERNAL_SERVER_ERROR, "temporary error");
        }
    };

    // 立刻异步处理，避免超过微信 5 秒超时
    let bg_state = state.clone();
    let bg_cfg = cfg.clone();
    let bg_msg = msg.clone();
    tokio::spawn(async move {
        match ingest_message(&bg_state, &bg_cfg, user_id, &bg_msg).await {
            Ok((frag, created)) => {
                if !created {
                    tracing::info!("[微信] 重复消息已忽略 channel={} id={}", bg_cfg.channel, frag.id);
                    return;
                }
                let done = if bg_cfg.allow_active_push {
                    crate::processor::process_fragment_and_get(bg_state.clone(), frag.id, frag.user_id)
                        .await
                        .unwrap_or(frag)
                } else {
                    let st = bg_state.clone();
                    tokio::spawn(async move {
                        crate::processor::process_fragment(st.clone(), frag.id, frag.user_id).await;
                    });
                    return;
                };
                if bg_cfg.allow_active_push {
                    let reply = active_reply_text(&done);
                    if let Err(e) = send_custom_text(&bg_state, &bg_cfg, &bg_msg.from_user, &reply).await {
                        tracing::warn!("[微信] 主动推送失败 channel={}: {e}", bg_cfg.channel);
                    }
                }
            }
            Err(e) => tracing::warn!("[微信] 消息入库失败 channel={}: {e}", bg_cfg.channel),
        }
    });

    if cfg.allow_active_push {
        // 测试号：先返回 success，加工完成后走客服消息主动推送完整摘要
        plain(StatusCode::OK, "success")
    } else {
        // 个人订阅号：无主动推送权限，被动 XML 秒回确认
        xml_resp(passive_text_xml(
            &msg.from_user,
            &msg.to_user,
            "已收到，拾穗正在后台整理归类，稍后可在桌面端查看。",
        ))
    }
}

const BIND_CODE_LEN: usize = 8;
const BIND_CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, PartialEq, Eq)]
enum TextCommand {
    Bind(Option<String>),
    Unbind,
}

fn normalize_bind_code(raw: &str) -> Option<String> {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch == '-' || ch.is_whitespace() {
            continue;
        }
        if !ch.is_ascii() {
            return None;
        }
        let up = ch.to_ascii_uppercase();
        if !BIND_CODE_ALPHABET.contains(&(up as u8)) {
            return None;
        }
        out.push(up);
    }
    if out.len() == BIND_CODE_LEN {
        Some(out)
    } else {
        None
    }
}

fn parse_text_command(input: &str) -> Option<TextCommand> {
    let trimmed = input.trim();
    if trimmed == "解绑" || trimmed.eq_ignore_ascii_case("unbind") {
        return Some(TextCommand::Unbind);
    }
    if let Some(rest) = trimmed.strip_prefix("绑定") {
        return Some(TextCommand::Bind(normalize_bind_code(rest)));
    }
    if trimmed.eq_ignore_ascii_case("bind") {
        return Some(TextCommand::Bind(None));
    }
    if trimmed.len() > 4 && trimmed.get(..4).map(|s| s.eq_ignore_ascii_case("bind")).unwrap_or(false) {
        let rest = &trimmed[4..];
        let starts_sep = rest
            .chars()
            .next()
            .map(|c| c.is_whitespace() || c == '-' || c == ':')
            .unwrap_or(false);
        if starts_sep {
            return Some(TextCommand::Bind(normalize_bind_code(rest)));
        }
    }
    None
}

fn generate_bind_code() -> String {
    let raw = Uuid::new_v4();
    let mut code = String::with_capacity(BIND_CODE_LEN);
    for b in &raw.as_bytes()[..BIND_CODE_LEN] {
        code.push(BIND_CODE_ALPHABET[*b as usize % BIND_CODE_ALPHABET.len()] as char);
    }
    code
}

fn format_bind_code(code: &str) -> String {
    if code.len() == BIND_CODE_LEN {
        format!("{}-{}", &code[..4], &code[4..])
    } else {
        code.to_string()
    }
}

fn mask_openid(openid: &str) -> String {
    let chars: Vec<char> = openid.chars().collect();
    if chars.len() <= 8 {
        return "微信用户".to_string();
    }
    format!(
        "{}••••{}",
        chars[..4].iter().collect::<String>(),
        chars[chars.len() - 4..].iter().collect::<String>()
    )
}

async fn resolve_sender_user(
    state: &AppState,
    cfg: &ChannelCfg,
    openid: &str,
) -> AppResult<Option<Uuid>> {
    let bound: Option<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM wechat_bindings WHERE channel = $1 AND openid = $2",
    )
    .bind(&cfg.channel)
    .bind(openid)
    .fetch_optional(&state.pool)
    .await?;
    if bound.is_some() {
        return Ok(bound);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM wechat_bindings WHERE channel = $1")
        .bind(&cfg.channel)
        .fetch_one(&state.pool)
        .await?;
    // 兼容升级前的单账号模式：还没有任何绑定时沿用配置归属账号
    if count == 0 {
        return Ok(cfg.bind_user_id);
    }
    Ok(None)
}

async fn bind_openid_to_user(
    state: &AppState,
    cfg: &ChannelCfg,
    openid: &str,
    code: &str,
) -> anyhow::Result<String> {
    let mut tx = state.pool.begin().await?;
    let target: Option<Uuid> = sqlx::query_scalar(
        "UPDATE wechat_bind_codes
         SET used_at = now()
         WHERE code = $1 AND channel = $2 AND used_at IS NULL AND expires_at > now()
         RETURNING user_id",
    )
    .bind(code)
    .bind(&cfg.channel)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(target_user) = target else {
        tx.rollback().await?;
        let row = sqlx::query(
            "SELECT channel, used_at, expires_at FROM wechat_bind_codes WHERE code = $1",
        )
        .bind(code)
        .fetch_optional(&state.pool)
        .await?;
        let Some(row) = row else {
            return Ok("绑定码无效，请在拾穗「设置 → 消息源」重新生成。".to_string());
        };
        let code_channel: String = row.get("channel");
        let used_at: Option<DateTime<Utc>> = row.get("used_at");
        let expires_at: DateTime<Utc> = row.get("expires_at");
        if used_at.is_some() {
            return Ok("该绑定码已经使用过，请重新生成。".to_string());
        }
        if expires_at <= Utc::now() {
            return Ok("绑定码已过期，请在拾穗「设置 → 消息源」重新生成。".to_string());
        }
        if code_channel != cfg.channel {
            let target_name = if code_channel == "sandbox" {
                "测试号"
            } else {
                "个人订阅号"
            };
            return Ok(format!(
                "该绑定码属于「{target_name}」通道，请用要绑定的微信发送到对应的公众号。"
            ));
        }
        return Ok("绑定码无效，请在拾穗「设置 → 消息源」重新生成。".to_string());
    };
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM wechat_bindings WHERE channel = $1 AND openid = $2",
    )
    .bind(&cfg.channel)
    .bind(openid)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(owner) = existing {
        if owner != target_user {
            // 回滚，让绑定码不被错误占用
            tx.rollback().await?;
            return Ok("当前微信已绑定其他拾穗账号。如需更换，请先发送「解绑」，再重新绑定。".to_string());
        }
        tx.commit().await?;
        return Ok("当前微信已经绑定该拾穗账号，无需重复绑定。".to_string());
    }
    sqlx::query("INSERT INTO wechat_bindings (channel, openid, user_id) VALUES ($1, $2, $3)")
        .bind(&cfg.channel)
        .bind(openid)
        .bind(target_user)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok("绑定成功！之后直接发送文字、链接或图片，就会存入你的拾穗碎片库。".to_string())
}

async fn unbind_openid(state: &AppState, cfg: &ChannelCfg, openid: &str) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM wechat_bindings WHERE channel = $1 AND openid = $2")
        .bind(&cfg.channel)
        .bind(openid)
        .execute(&state.pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

async fn handle_text_command(
    state: &AppState,
    cfg: &ChannelCfg,
    openid: &str,
    cmd: TextCommand,
) -> String {
    match cmd {
        TextCommand::Bind(None) => {
            "请发送：绑定 绑定码。绑定码可在拾穗「设置 → 消息源」中生成，10 分钟内有效。".to_string()
        }
        TextCommand::Bind(Some(code)) => match bind_openid_to_user(state, cfg, openid, &code).await {
            Ok(msg) => msg,
            Err(e) => {
                tracing::warn!("[微信] 绑定失败 channel={} err={e}", cfg.channel);
                "绑定失败，请稍后重试。".to_string()
            }
        },
        TextCommand::Unbind => match unbind_openid(state, cfg, openid).await {
            Ok(true) => "已解除当前微信与拾穗账号的绑定。".to_string(),
            Ok(false) => "当前微信尚未绑定拾穗账号。".to_string(),
            Err(e) => {
                tracing::warn!("[微信] 解绑失败 channel={} err={e}", cfg.channel);
                "解绑失败，请稍后重试。".to_string()
            }
        },
    }
}

fn single_url(s: &str) -> Option<String> {
    let t = s.trim();
    if (t.starts_with("http://") || t.starts_with("https://")) && !t.chars().any(char::is_whitespace) {
        Some(t.to_string())
    } else {
        None
    }
}

async fn store_remote_image(
    state: &AppState,
    user_id: Uuid,
    url: &str,
) -> anyhow::Result<(String, String)> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()?;
    let resp = client.get(url).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("下载微信图片失败: HTTP {}", resp.status());
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    let bytes = resp.bytes().await?;
    if bytes.is_empty() {
        anyhow::bail!("微信图片内容为空");
    }
    let ext = if ct.contains("png") {
        "png"
    } else if ct.contains("webp") {
        "webp"
    } else if ct.contains("gif") {
        "gif"
    } else {
        "jpg"
    };
    let storage = state
        .storage
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("对象存储未连接"))?;
    let key = format!("{}/uploads/wx-{}.{}", user_id, Uuid::new_v4(), ext);
    storage.put(&key, bytes.to_vec(), &ct).await?;
    let url = format!("/api/v1/files/{key}");
    Ok((key, url))
}

async fn ingest_message(
    state: &AppState,
    cfg: &ChannelCfg,
    user_id: Uuid,
    msg: &WxMessage,
) -> anyhow::Result<(Fragment, bool)> {
    let msg_key = if !msg.msg_id.trim().is_empty() {
        msg.msg_id.trim().to_string()
    } else {
        format!(
            "{}:{}:{}",
            msg.from_user,
            msg.create_time,
            msg.content.chars().take(24).collect::<String>()
        )
    };
    let client_id = format!("wx:{}:{}", cfg.channel, msg_key);
    if let Some(mut existing) = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE user_id = $1 AND client_id = $2",
    )
    .bind(user_id)
    .bind(&client_id)
    .fetch_optional(&state.pool)
    .await?
    {
        decrypt_fragment(&state.cipher, &mut existing);
        return Ok((existing, false));
    }

    let mut kind = "text".to_string();
    let mut content = String::new();
    let mut raw_text = String::new();
    let mut meta = json!({
        "wechat_channel": cfg.channel,
        "wechat_msg_type": msg.msg_type,
        "wechat_from": msg.from_user,
    });

    match msg.msg_type.as_str() {
        "text" => {
            let text = msg.content.trim().to_string();
            if text.is_empty() {
                anyhow::bail!("微信文本消息为空");
            }
            if let Some(url) = single_url(&text) {
                kind = "link".into();
                content = url.clone();
                raw_text = url.clone();
                let domain = url.split("://").nth(1).and_then(|s| s.split('/').next()).unwrap_or("");
                meta["link"] = json!({"url": url, "domain": domain, "title": domain});
                meta["src"] = json!("网页链接");
            } else {
                content = text.clone();
                raw_text = text;
                meta["src"] = json!("微信");
            }
        }
        "image" => {
            kind = "image".into();
            match if msg.pic_url.is_empty() {
                Err(anyhow::anyhow!("缺少 PicUrl"))
            } else {
                store_remote_image(state, user_id, &msg.pic_url).await
            } {
                Ok((key, file_url)) => {
                    content = "（正在理解图片：微信图片）".into();
                    raw_text = "微信图片".into();
                    meta["img"] = json!(file_url);
                    meta["ocrKey"] = json!(key);
                    meta["name"] = json!("微信图片");
                    meta["src"] = json!("微信图片");
                }
                Err(e) => {
                    tracing::warn!("[微信] 图片下载失败 channel={} err={e}", cfg.channel);
                    kind = "text".into();
                    content = "（收到一条微信图片，但下载失败）".into();
                    raw_text = content.clone();
                    meta["src"] = json!("微信图片");
                }
            }
        }
        "voice" => {
            let recog = msg.recognition.trim().to_string();
            if recog.is_empty() {
                content = "（收到一条微信语音，未开启语音识别）".into();
                raw_text = content.clone();
            } else {
                content = recog.clone();
                raw_text = recog;
            }
            meta["src"] = json!("微信语音");
        }
        other => anyhow::bail!("暂不支持的微信消息类型: {other}"),
    }

    let keyword_hit = if kind == "link" {
        None
    } else {
        crate::routes::fragments::detect_sensitive_keyword(&format!("{} {}", content, raw_text))
    };
    let is_private = keyword_hit.is_some();
    if let Some(kw) = keyword_hit {
        meta["private_rule"] = json!(format!("rule:{kw}"));
        meta["private_auto"] = json!(true);
        tracing::info!("[隐私] 微信消息命中敏感内容规则，自动设为私密 rule={kw}");
    }

    let stored_raw = if is_private { encrypt_text(&state.cipher, &raw_text) } else { raw_text.clone() };
    let stored_content = if is_private { encrypt_text(&state.cipher, &content) } else { content.clone() };
    let stored_meta = if is_private { encrypt_json(&state.cipher, &meta) } else { meta.clone() };
    let inserted = sqlx::query_as::<_, Fragment>(
        "INSERT INTO fragments
            (user_id, kind, status, raw_text, content, source, meta, is_private, client_id)
         VALUES ($1, $2, 'processing', $3, $4, '微信', $5, $6, $7)
         ON CONFLICT (user_id, client_id) DO NOTHING
         RETURNING *",
    )
    .bind(user_id)
    .bind(&kind)
    .bind(&stored_raw)
    .bind(&stored_content)
    .bind(&stored_meta)
    .bind(is_private)
    .bind(&client_id)
    .fetch_optional(&state.pool)
    .await?;

    if let Some(mut f) = inserted {
        decrypt_fragment(&state.cipher, &mut f);
        tracing::info!(
            "[微信] 已入库 channel={} fragment={} kind={} user={} private={}",
            cfg.channel,
            f.id,
            f.kind,
            user_id,
            is_private
        );
        return Ok((f, true));
    }
    // 并发重试：已被另一请求插入
    let mut existing = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE user_id = $1 AND client_id = $2",
    )
    .bind(user_id)
    .bind(&client_id)
    .fetch_one(&state.pool)
    .await?;
    decrypt_fragment(&state.cipher, &mut existing);
    Ok((existing, false))
}

fn active_reply_text(f: &Fragment) -> String {
    if f.is_private {
        return "已收录为私密内容，未调用 AI 处理。".to_string();
    }
    let cat = f.cat.map(|c| c.label()).unwrap_or("未分类");
    let summary = f
        .summary
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| f.content.chars().take(120).collect());
    let summary: String = summary.chars().take(180).collect();
    let tags = if f.tags.is_empty() {
        "无".to_string()
    } else {
        f.tags.iter().map(|t| format!("#{t}")).collect::<Vec<_>>().join(" ")
    };
    format!("已收录【{cat}】\n摘要：{summary}\n标签：{tags}")
}

async fn send_custom_text(
    state: &AppState,
    cfg: &ChannelCfg,
    to_user: &str,
    text: &str,
) -> anyhow::Result<()> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?;
    let base = state.config.wechat_api_base.trim_end_matches('/');
    let token_url = format!(
        "{}/cgi-bin/token?grant_type=client_credential&appid={}&secret={}",
        base,
        percent_encode(&cfg.app_id),
        percent_encode(&cfg.app_secret)
    );
    let tv: Value = client.get(&token_url).send().await?.json().await?;
    let Some(token) = tv.get("access_token").and_then(|v| v.as_str()) else {
        anyhow::bail!("获取微信 access_token 失败: {tv}");
    };
    let send_url = format!("{}/cgi-bin/message/custom/send?access_token={}", base, percent_encode(token));
    let body = json!({
        "touser": to_user,
        "msgtype": "text",
        "text": { "content": text }
    });
    let v: Value = client.post(&send_url).json(&body).send().await?.json().await?;
    let errcode = v.get("errcode").and_then(|x| x.as_i64()).unwrap_or(-1);
    if errcode != 0 {
        anyhow::bail!("微信客服消息发送失败: {v}");
    }
    tracing::info!("[微信] 已主动推送加工结果 channel={} to={}", cfg.channel, to_user);
    Ok(())
}

// ---------- 设置页读写 ----------

fn mask_secret(s: &str) -> String {
    if s.is_empty() {
        "未设置".into()
    } else if s.chars().count() <= 8 {
        "••••••••".into()
    } else {
        let chars: Vec<char> = s.chars().collect();
        format!(
            "{}••••{}",
            chars[..3].iter().collect::<String>(),
            chars[chars.len() - 3..].iter().collect::<String>()
        )
    }
}

async fn channel_view(state: &AppState, user_id: Uuid, cfg: &ChannelCfg) -> AppResult<Value> {
    let rows = sqlx::query(
        "SELECT id, openid, created_at FROM wechat_bindings
         WHERE channel = $1 AND user_id = $2 ORDER BY created_at DESC",
    )
    .bind(&cfg.channel)
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    let bindings: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let openid: String = r.get("openid");
            let created_at: DateTime<Utc> = r.get("created_at");
            json!({
                "id": r.get::<Uuid, _>("id"),
                "openid_masked": mask_openid(&openid),
                "created_at": created_at,
            })
        })
        .collect();
    let global_bindings: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM wechat_bindings WHERE channel = $1")
            .bind(&cfg.channel)
            .fetch_one(&state.pool)
            .await?;
    let is_owner = cfg.bind_user_id.map(|id| id == user_id).unwrap_or(true);
    Ok(json!({
        "enabled": cfg.enabled,
        "is_owner": is_owner,
        "app_id": cfg.app_id,
        "app_secret_set": !cfg.app_secret.is_empty(),
        "app_secret_masked": mask_secret(&cfg.app_secret),
        "token": if is_owner { cfg.token.clone() } else { String::new() },
        "allow_active_push": cfg.allow_active_push,
        "bind_user_id": cfg.bind_user_id,
        "bindings": bindings,
        "routing_mode": if global_bindings == 0 { "legacy" } else { "bindings" },
        "callback_url": format!("{}/api/v1/webhooks/wechat/{}", state.config.public_base_url, cfg.channel),
    }))
}

async fn get_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<Value>> {
    let mut out = serde_json::Map::new();
    for ch in CHANNELS {
        let cfg = load_cfg(&state, ch).await?.unwrap_or_else(|| ChannelCfg {
            channel: ch.to_string(),
            allow_active_push: ch == "sandbox",
            ..Default::default()
        });
        let view = channel_view(&state, user_id, &cfg).await?;
        out.insert(ch.to_string(), view);
    }
    Ok(Json(Value::Object(out)))
}

fn ensure_channel(channel: &str) -> AppResult<&'static str> {
    match channel.trim() {
        "sandbox" => Ok("sandbox"),
        "subscription" => Ok("subscription"),
        _ => Err(AppError::BadRequest("未知的微信通道".into())),
    }
}

#[derive(Deserialize)]
struct BindCodeReq {
    channel: String,
}

async fn create_bind_code(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<BindCodeReq>,
) -> AppResult<Json<Value>> {
    let channel = ensure_channel(&req.channel)?;
    let cfg = load_cfg(&state, channel)
        .await?
        .ok_or_else(|| AppError::BadRequest("请先保存并启用该消息源".into()))?;
    if !cfg.enabled {
        return Err(AppError::BadRequest("请先启用并保存该消息源".into()));
    }
    let expires_at = Utc::now() + ChronoDuration::minutes(10);
    sqlx::query("DELETE FROM wechat_bind_codes WHERE expires_at < now() - interval '1 day'")
        .execute(&state.pool)
        .await?;
    sqlx::query(
        "DELETE FROM wechat_bind_codes
         WHERE user_id = $1 AND channel = $2 AND used_at IS NULL",
    )
    .bind(user_id)
    .bind(channel)
    .execute(&state.pool)
    .await?;
    let mut code = String::new();
    for _ in 0..8 {
        let candidate = generate_bind_code();
        let res = sqlx::query(
            "INSERT INTO wechat_bind_codes (code, channel, user_id, expires_at)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (code) DO NOTHING",
        )
        .bind(&candidate)
        .bind(channel)
        .bind(user_id)
        .bind(expires_at)
        .execute(&state.pool)
        .await?;
        if res.rows_affected() == 1 {
            code = candidate;
            break;
        }
    }
    if code.is_empty() {
        return Err(AppError::Internal(anyhow::anyhow!("生成微信绑定码失败")));
    }
    let display_code = format_bind_code(&code);
    Ok(Json(json!({
        "code": code,
        "display_code": display_code,
        "expires_at": expires_at,
        "instruction": format!("请用要绑定的微信给公众号发送：绑定 {display_code}"),
    })))
}

async fn delete_binding(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM wechat_bindings WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
struct ChannelIn {
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    app_id: Option<String>,
    #[serde(default)]
    app_secret: Option<String>,
    #[serde(default)]
    token: Option<String>,
    #[serde(default)]
    allow_active_push: Option<bool>,
}

#[derive(Deserialize)]
struct SaveWechatReq {
    #[serde(default)]
    sandbox: Option<ChannelIn>,
    #[serde(default)]
    subscription: Option<ChannelIn>,
}

async fn save_channel(
    state: &AppState,
    user_id: Uuid,
    channel: &str,
    inp: ChannelIn,
) -> AppResult<()> {
    let existing = load_cfg(state, channel).await?.unwrap_or_else(|| ChannelCfg {
        channel: channel.to_string(),
        allow_active_push: channel == "sandbox",
        ..Default::default()
    });
    if let Some(owner) = existing.bind_user_id {
        if owner != user_id {
            return Err(AppError::Forbidden("只有消息源配置人可以修改该通道".into()));
        }
    }
    let enabled = inp.enabled.unwrap_or(existing.enabled);
    let app_id = inp
        .app_id
        .map(|s| s.trim().to_string())
        .unwrap_or(existing.app_id);
    let app_secret = inp
        .app_secret
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(existing.app_secret);
    let token = inp
        .token
        .map(|s| s.trim().to_string())
        .unwrap_or(existing.token);
    let allow_active_push = inp.allow_active_push.unwrap_or(existing.allow_active_push);

    if channel == "subscription" && allow_active_push {
        return Err(AppError::BadRequest(
            "个人订阅号没有客服消息权限，不支持主动推送，请关闭「允许主动推送」".into(),
        ));
    }
    if enabled && token.is_empty() {
        return Err(AppError::BadRequest(format!("{channel}: 启用时需要填写 Token")));
    }
    if enabled && allow_active_push && (app_id.is_empty() || app_secret.is_empty()) {
        return Err(AppError::BadRequest(format!(
            "{channel}: 开启主动推送需要填写 AppID 与 AppSecret"
        )));
    }
    sqlx::query(
        "INSERT INTO wechat_mp_configs
            (channel, enabled, app_id, app_secret, token, allow_active_push, bind_user_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (channel) DO UPDATE SET
            enabled = EXCLUDED.enabled,
            app_id = EXCLUDED.app_id,
            app_secret = EXCLUDED.app_secret,
            token = EXCLUDED.token,
            allow_active_push = EXCLUDED.allow_active_push,
            bind_user_id = EXCLUDED.bind_user_id,
            updated_at = now()",
    )
    .bind(channel)
    .bind(enabled)
    .bind(&app_id)
    .bind(&app_secret)
    .bind(&token)
    .bind(allow_active_push)
    .bind(user_id)
    .execute(&state.pool)
    .await?;
    tracing::info!(
        "[微信] 保存消息源配置 channel={} enabled={} active_push={} user={}",
        channel,
        enabled,
        allow_active_push,
        user_id
    );
    Ok(())
}

async fn save_settings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<SaveWechatReq>,
) -> AppResult<Json<Value>> {
    if let Some(inp) = req.sandbox {
        save_channel(&state, user_id, "sandbox", inp).await?;
    }
    if let Some(inp) = req.subscription {
        save_channel(&state, user_id, "subscription", inp).await?;
    }
    get_settings(State(state), CurrentUser(user_id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_matches_wechat_spec() {
        assert!(check_signature(
            "token",
            "123456",
            "nonce",
            "c2346eeb6da94f9b91fb38a7d0e1f55139d9d45d"
        ));
        assert!(!check_signature("token", "123456", "nonce", "deadbeef"));
    }

    #[test]
    fn parses_cdata_xml_fields() {
        let xml = r#"<xml><ToUserName><![CDATA[gh_abc]]></ToUserName><FromUserName><![CDATA[oUser]]></FromUserName><CreateTime>1700000000</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[你好 &amp; 拾穗]]></Content><MsgId>123456789</MsgId></xml>"#;
        let m = parse_wx_xml(xml);
        assert_eq!(m.to_user, "gh_abc");
        assert_eq!(m.from_user, "oUser");
        assert_eq!(m.msg_type, "text");
        assert_eq!(m.content, "你好 & 拾穗");
        assert_eq!(m.msg_id, "123456789");
    }

    #[test]
    fn passive_reply_contains_receiver() {
        let xml = passive_text_xml("oUser", "gh_abc", "已收到");
        assert!(xml.contains("<ToUserName><![CDATA[oUser]]></ToUserName>"));
        assert!(xml.contains("<FromUserName><![CDATA[gh_abc]]></FromUserName>"));
        assert!(xml.contains("已收到"));
    }

    #[test]
    fn parses_bind_and_unbind_commands() {
        assert_eq!(
            parse_text_command("绑定 ABCD-EFGH"),
            Some(TextCommand::Bind(Some("ABCDEFGH".to_string())))
        );
        assert_eq!(
            parse_text_command("  bind abcdefgh "),
            Some(TextCommand::Bind(Some("ABCDEFGH".to_string())))
        );
        assert_eq!(
            parse_text_command("绑定"),
            Some(TextCommand::Bind(None))
        );
        assert_eq!(
            parse_text_command("绑定 ABCD-EFGI"),
            Some(TextCommand::Bind(None))
        );
        assert_eq!(parse_text_command("解绑"), Some(TextCommand::Unbind));
        assert!(parse_text_command("今天学习绑定流程").is_none());
    }

    #[test]
    fn bind_code_has_expected_shape() {
        let code = generate_bind_code();
        assert_eq!(code.len(), BIND_CODE_LEN);
        assert!(code.bytes().all(|b| BIND_CODE_ALPHABET.contains(&b)));
        let display = format_bind_code(&code);
        assert_eq!(display.len(), BIND_CODE_LEN + 1);
        assert_eq!(normalize_bind_code(&display), Some(code));
        assert_eq!(mask_openid("oX7k1234567890abcd9B2"), "oX7k••••d9B2");
    }
}
