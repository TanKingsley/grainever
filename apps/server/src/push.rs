use std::collections::HashMap;

use base64::Engine as _;
use hmac::{Hmac, Mac};
use lettre::message::{header::ContentType, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::Row;
use uuid::Uuid;

use crate::state::AppState;

type HmacSha256 = Hmac<Sha256>;

pub const CHANNELS: [&str; 4] = ["feishu", "dingtalk", "wecom", "email"];

pub async fn load_settings_map(
    pool: &sqlx::PgPool,
    user_id: Uuid,
) -> anyhow::Result<HashMap<String, String>> {
    // 调度器与报告计划同时读取 push / report / review / briefing 相关配置和运行标记
    let rows = sqlx::query(
        "SELECT key, value FROM user_settings
         WHERE user_id = $1
           AND (key LIKE 'push.%' OR key LIKE 'report.%'
                OR key LIKE 'review.%' OR key LIKE 'briefing.%')",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let mut map = HashMap::new();
    for r in rows {
        let k: String = r.get("key");
        let v: String = r.get("value");
        map.insert(k, v);
    }
    Ok(map)
}

pub struct ReportPush {
    pub title: String,
    pub text: String,
    pub html: String,
    pub url: String,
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

fn hmac_sha256_b64(key: &str, msg: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(key.as_bytes()).expect("hmac key");
    mac.update(msg.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
}

async fn send_feishu(client: &reqwest::Client, map: &HashMap<String, String>, p: &ReportPush) -> Result<String, String> {
    let webhook = map.get("push.feishu_webhook").map(|s| s.trim()).unwrap_or("");
    if webhook.is_empty() {
        return Err("未配置飞书机器人 Webhook".into());
    }
    let mut body = json!({
        "msg_type": "interactive",
        "card": {
            "header": {"title": {"tag": "plain_text", "content": p.title}, "template": "green"},
            "elements": [
                {"tag": "div", "text": {"tag": "lark_md", "content": p.text}},
                {"tag": "action", "actions": [{
                    "tag": "button",
                    "text": {"tag": "plain_text", "content": "查看完整报告"},
                    "url": p.url,
                    "type": "primary"
                }]}
            ]
        }
    });
    let secret = map.get("push.feishu_secret").map(|s| s.trim()).unwrap_or("");
    if !secret.is_empty() {
        let ts = chrono::Utc::now().timestamp();
        let sign = hmac_sha256_b64(&format!("{ts}\n{secret}"), "");
        body["timestamp"] = json!(ts.to_string());
        body["sign"] = json!(sign);
    }
    let resp = client.post(webhook).json(&body).send().await.map_err(|e| format!("请求飞书失败: {e}"))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if status.is_success() && (v.get("code").and_then(|c| c.as_i64()).unwrap_or(0) == 0) {
        Ok("已发送到飞书".into())
    } else {
        Err(format!("飞书返回错误: {v}"))
    }
}

async fn send_dingtalk(client: &reqwest::Client, map: &HashMap<String, String>, p: &ReportPush) -> Result<String, String> {
    let webhook = map.get("push.dingtalk_webhook").map(|s| s.trim()).unwrap_or("");
    if webhook.is_empty() {
        return Err("未配置钉钉机器人 Webhook".into());
    }
    let mut url = webhook.to_string();
    let secret = map.get("push.dingtalk_secret").map(|s| s.trim()).unwrap_or("");
    if !secret.is_empty() {
        let ts = chrono::Utc::now().timestamp_millis();
        let sign = hmac_sha256_b64(secret, &format!("{ts}\n{secret}"));
        let sep = if url.contains('?') { '&' } else { '?' };
        url = format!("{url}{sep}timestamp={ts}&sign={}", percent_encode(&sign));
    }
    let body = json!({
        "msgtype": "markdown",
        "markdown": {
            "title": p.title,
            "text": format!("### {}\n\n{}\n\n[查看完整报告]({})", p.title, p.text, p.url)
        }
    });
    let resp = client.post(&url).json(&body).send().await.map_err(|e| format!("请求钉钉失败: {e}"))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if status.is_success() && v.get("errcode").and_then(|c| c.as_i64()).unwrap_or(0) == 0 {
        Ok("已发送到钉钉".into())
    } else {
        Err(format!("钉钉返回错误: {v}"))
    }
}

async fn send_wecom(client: &reqwest::Client, map: &HashMap<String, String>, p: &ReportPush) -> Result<String, String> {
    let webhook = map.get("push.wecom_webhook").map(|s| s.trim()).unwrap_or("");
    if webhook.is_empty() {
        return Err("未配置企业微信机器人 Webhook".into());
    }
    let body = json!({
        "msgtype": "markdown",
        "markdown": {
            "content": format!("### {}\n{}\n\n[查看完整报告]({})", p.title, p.text, p.url)
        }
    });
    let resp = client.post(webhook).json(&body).send().await.map_err(|e| format!("请求企业微信失败: {e}"))?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if status.is_success() && v.get("errcode").and_then(|c| c.as_i64()).unwrap_or(0) == 0 {
        Ok("已发送到企业微信".into())
    } else {
        Err(format!("企业微信返回错误: {v}"))
    }
}

async fn send_email(map: &HashMap<String, String>, p: &ReportPush) -> Result<String, String> {
    let g = |k: &str| map.get(k).map(|s| s.trim().to_string()).unwrap_or_default();
    let host = g("push.email_host");
    let port: u16 = g("push.email_port").parse().unwrap_or(465);
    let user = g("push.email_user");
    let pass = g("push.email_pass");
    let from = {
        let f = g("push.email_from");
        if f.is_empty() { user.clone() } else { f }
    };
    let to_raw = g("push.email_to");
    if host.is_empty() || from.is_empty() || to_raw.is_empty() {
        let mut missing = Vec::new();
        if host.is_empty() {
            missing.push("SMTP 主机");
        }
        if from.is_empty() {
            missing.push("发件人（或账号）");
        }
        if to_raw.is_empty() {
            missing.push("收件人");
        }
        return Err(format!(
            "未配置完整的邮件推送，缺少：{}。请在「设置 → 推送源 → 邮箱」填写并保存（收件人不能为空）",
            missing.join("、")
        ));
    }
    let mut builder = Message::builder().from(from.parse().map_err(|e| format!("发件人地址无效: {e}"))?)
        .subject(p.title.clone());
    for addr in to_raw.split(|c| c == ',' || c == ';' || c == ' ').filter(|s| !s.trim().is_empty()) {
        builder = builder.to(addr.trim().parse().map_err(|e| format!("收件人地址无效: {e}"))?);
    }
    let html_doc = format!(
        "<!doctype html><html><body style=\"margin:0;background:#F3F4F0;padding:24px;\"><div style=\"max-width:820px;margin:0 auto;\">{}</div><p style=\"text-align:center;font-size:12px;color:#96A29A\">在浏览器查看：<a href=\"{}\">{}</a></p></body></html>",
        p.html, p.url, p.url
    );
    let email = builder
        .multipart(
            MultiPart::mixed()
                .singlepart(SinglePart::builder().header(ContentType::TEXT_PLAIN).body(format!("{}\n\n查看完整报告：{}", p.text, p.url)))
                .singlepart(SinglePart::builder().header(ContentType::TEXT_HTML).body(html_doc)),
        )
        .map_err(|e| format!("构造邮件失败: {e}"))?;

    let mut transport = if port == 465 {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&host).map_err(|e| format!("SMTP 连接失败: {e}"))?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&host).map_err(|e| format!("SMTP 连接失败: {e}"))?
    }
    .port(port);
    if !user.is_empty() {
        transport = transport.credentials(Credentials::new(user, pass));
    }
    let mailer = transport.build();
    mailer.send(email).await.map_err(|e| format!("发送邮件失败: {e}"))?;
    tracing::info!(
        "[推送] 邮件已提交 SMTP host={} port={} from={} to={}",
        host,
        port,
        from,
        to_raw
    );
    Ok(format!(
        "邮件已提交 SMTP 服务器（收件人：{}）；如未收到请检查垃圾邮件、全部邮件或发件箱退信",
        to_raw
    ))
}

fn truncate_chars(s: &str, max: usize) -> String {
    let mut out: String = s.chars().take(max).collect();
    if s.chars().count() > max {
        out.push('…');
    }
    out
}

/// 发送 Expo Push 到用户已注册的移动端设备，自动清理 Expo 返回的无效令牌
pub async fn send_expo_push(
    state: &AppState,
    user_id: Uuid,
    payload: &ReportPush,
) -> Result<String, String> {
    let tokens: Vec<String> = sqlx::query_scalar("SELECT token FROM push_tokens WHERE user_id = $1")
        .bind(user_id)
        .fetch_all(&state.pool)
        .await
        .map_err(|e| format!("读取移动端推送令牌失败: {e}"))?;
    if tokens.is_empty() {
        return Err("未注册移动端设备".into());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("http client: {e}"))?;
    let body_text = truncate_chars(payload.text.trim(), 180);
    let mut ok = 0usize;
    let mut errors: Vec<String> = Vec::new();
    for chunk in tokens.chunks(100) {
        let msgs: Vec<Value> = chunk
            .iter()
            .map(|token| {
                json!({
                    "to": token,
                    "title": payload.title,
                    "body": body_text,
                    "sound": "default",
                    "channelId": "grainever",
                    "data": { "url": payload.url }
                })
            })
            .collect();
        let resp = client
            .post("https://exp.host/--/api/v2/push/send")
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .json(&msgs)
            .send()
            .await
            .map_err(|e| format!("请求 Expo 推送失败: {e}"))?;
        let status = resp.status();
        let v: Value = resp.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            errors.push(format!("Expo 推送返回 {}: {v}", status));
            continue;
        }
        if let Some(tickets) = v.get("data").and_then(|d| d.as_array()) {
            for (i, ticket) in tickets.iter().enumerate() {
                let ticket_status = ticket.get("status").and_then(|s| s.as_str()).unwrap_or("");
                if ticket_status == "ok" {
                    ok += 1;
                    continue;
                }
                let msg = ticket
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("Expo ticket error");
                let details_error = ticket
                    .get("details")
                    .and_then(|d| d.get("error"))
                    .and_then(|e| e.as_str())
                    .unwrap_or("");
                errors.push(msg.to_string());
                if details_error == "DeviceNotRegistered" {
                    if let Some(token) = chunk.get(i) {
                        let _ = sqlx::query("DELETE FROM push_tokens WHERE token = $1")
                            .bind(token)
                            .execute(&state.pool)
                            .await;
                    }
                }
            }
        } else {
            // 兼容某些响应未带 data 数组的情况
            ok += chunk.len();
        }
    }
    if ok > 0 {
        Ok(format!("已推送到 {ok} 台移动设备"))
    } else {
        Err(errors
            .into_iter()
            .next()
            .unwrap_or_else(|| "Expo 推送失败".into()))
    }
}

pub async fn has_mobile_push_tokens(state: &AppState, user_id: Uuid) -> bool {
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM push_tokens WHERE user_id = $1")
        .bind(user_id)
        .fetch_one(&state.pool)
        .await
        .unwrap_or(0);
    count > 0
}

pub async fn send_push(
    _state: &AppState,
    channel: &str,
    map: &HashMap<String, String>,
    payload: &ReportPush,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("http client: {e}"))?;
    let result = match channel {
        "feishu" => send_feishu(&client, map, payload).await,
        "dingtalk" => send_dingtalk(&client, map, payload).await,
        "wecom" => send_wecom(&client, map, payload).await,
        "email" => send_email(map, payload).await,
        other => Err(format!("未知推送通道: {other}")),
    };
    match &result {
        Ok(detail) => tracing::info!("[推送] channel={channel} 标题=「{}」成功: {detail}", payload.title),
        Err(e) => tracing::warn!("[推送] channel={channel} 标题=「{}」失败: {e}", payload.title),
    }
    result
}

/// 按指定通道推送某份周报（不传通道则推所有已配置可用的通道）
pub async fn push_report(
    state: &AppState,
    user_id: Uuid,
    report_id: Uuid,
    channels: Option<Vec<String>>,
) -> anyhow::Result<Vec<(String, bool, String)>> {
    let row = sqlx::query(
        "SELECT week_start, week_end, summary FROM weekly_reports WHERE id = $1 AND user_id = $2",
    )
    .bind(report_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| anyhow::anyhow!("周报不存在"))?;
    let week_start: chrono::NaiveDate = row.get("week_start");
    let week_end: chrono::NaiveDate = row.get("week_end");
    let summary: Value = row.get("summary");
    let url = format!("{}/r/{}", state.config.public_base_url, report_id);
    let payload = ReportPush {
        title: format!(
            "拾穗 · 每周沉淀报告（{} ~ {}）",
            week_start.format("%m.%d"),
            week_end.format("%m.%d")
        ),
        text: summary["summary"].as_str().unwrap_or("本周报告已生成").to_string(),
        html: summary["html"].as_str().unwrap_or("").to_string(),
        url,
    };
    let map = load_settings_map(&state.pool, user_id).await?;
    let auto_enabled = map.get("push.auto").map(|s| s.as_str()) == Some("true");
    let want_mobile = match &channels {
        Some(c) if !c.is_empty() => c.iter().any(|x| x == "mobile"),
        _ => true,
    };
    let had_mobile_tokens = has_mobile_push_tokens(state, user_id).await;
    let targets: Vec<String> = match channels {
        Some(c) if !c.is_empty() => c.into_iter().filter(|c| c != "mobile").collect(),
        _ => {
            if !auto_enabled {
                Vec::new()
            } else {
                let enabled = |cap: &str| map.get(&format!("push.{cap}_enabled")).map(|v| v != "false").unwrap_or(true);
                let has = |key: &str| !map.get(key).map(|s| s.trim().is_empty()).unwrap_or(true);
                CHANNELS
                    .iter()
                    .filter(|ch| match **ch {
                        "feishu" => enabled("feishu") && has("push.feishu_webhook"),
                        "dingtalk" => enabled("dingtalk") && has("push.dingtalk_webhook"),
                        "wecom" => enabled("wecom") && has("push.wecom_webhook"),
                        "email" => enabled("email") && has("push.email_host"),
                        _ => false,
                    })
                    .map(|c| c.to_string())
                    .collect()
            }
        }
    };
    tracing::info![
        "[推送] 开始推送报告 report={} 目标通道={:?} 链接={}",
        report_id,
        targets,
        payload.url
    ];
    let mut results = Vec::new();
    for ch in targets {
        match send_push(state, &ch, &map, &payload).await {
            Ok(detail) => results.push((ch, true, detail)),
            Err(e) => results.push((ch, false, e)),
        }
    }
    if want_mobile && had_mobile_tokens {
        match send_expo_push(state, user_id, &payload).await {
            Ok(detail) => results.push(("mobile".into(), true, detail)),
            Err(e) => results.push(("mobile".into(), false, e)),
        }
    }
    Ok(results)
}

/// 周报生成后的自动推送（push.auto=true 时推所有已配置通道），返回成功通道数
pub async fn auto_push_if_enabled(
    state: &AppState,
    user_id: Uuid,
    period_type: &str,
    period_start: chrono::NaiveDate,
) -> anyhow::Result<usize> {
    let map = load_settings_map(&state.pool, user_id).await?;
    let has_mobile = has_mobile_push_tokens(state, user_id).await;
    if map.get("push.auto").map(|s| s.as_str()) != Some("true") && !has_mobile {
        return Ok(0);
    }
    let id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM weekly_reports WHERE user_id = $1 AND period_type = $2 AND week_start = $3",
    )
    .bind(user_id)
    .bind(period_type)
    .bind(period_start)
    .fetch_optional(&state.pool)
    .await?;
    let Some(rid) = id else { return Ok(0) };
    let results = push_report(state, user_id, rid, None).await?;
    let ok_count = results.iter().filter(|(_, ok, _)| *ok).count();
    for (ch, ok, detail) in &results {
        tracing::info!("自动推送周报 channel={ch} ok={ok}: {detail}");
    }
    Ok(ok_count)
}

pub fn test_payload(state: &AppState) -> ReportPush {
    ReportPush {
        title: "拾穗 · 推送测试".into(),
        text: "这是一条来自拾穗的测试消息：如果看到它，说明该推送通道配置成功。".into(),
        html: "<div style=\"font-family:sans-serif;color:#26332D\"><h2>拾穗 · 推送测试</h2><p>这是一条来自拾穗的测试消息：如果看到它，说明该推送通道配置成功。</p></div>".into(),
        url: state.config.public_base_url.clone(),
    }
}
