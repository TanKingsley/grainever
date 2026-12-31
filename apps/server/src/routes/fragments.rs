use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use regex::Regex;
use std::sync::OnceLock;
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::{privacy_authorized, require_privacy, CurrentUser};
use crate::crypto::{decrypt_fragment, encrypt_json, encrypt_text};
use crate::error::{AppError, AppResult};
use crate::models::{CreateFragment, Fragment, UpdateFragment};
use crate::state::{AppState, SyncEvent};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/fragments", get(list_fragments).post(create_fragment))
        .route("/api/v1/fragments/retranscribe-voice", post(retranscribe_voice))
        .route("/api/v1/fragments/{id}", get(get_fragment).patch(update_fragment).delete(delete_fragment))
        .route(
            "/api/v1/fragments/{id}/dismiss-project-suggestion",
            post(dismiss_project_suggestion),
        )
        .route("/api/v1/search", get(search_fragments))
        .route("/api/v1/weekly", get(weekly_summary))
}

/// 把碎片变更推给 WebSocket 订阅者（其他在线设备实时更新）
pub(crate) fn broadcast_fragment(state: &AppState, user_id: Uuid, action: &str, fragment: &Fragment) {
    let payload = serde_json::json!({
        "type": "fragment",
        "action": action,
        "fragment": fragment,
    })
    .to_string();
    let _ = state.tx.send(SyncEvent { user_id, payload });
}

#[derive(Debug, Deserialize)]
pub struct ListParams {
    /// 增量同步：只返回 updated_at 晚于该时间（含软删除记录）的碎片
    pub since: Option<DateTime<Utc>>,
    /// 向前分页：只返回 created_at 早于该时间（不含私密，除非带隐私令牌）的碎片
    pub before: Option<DateTime<Utc>>,
    /// 按项目筛选：只返回归属于某个项目的碎片
    pub project_id: Option<Uuid>,
    /// 按 created_at 时间范围筛选（用于按月查看）
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub limit: Option<i64>,
}

async fn list_fragments(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Query(params): Query<ListParams>,
) -> AppResult<Json<Vec<Fragment>>> {
    let limit = params.limit.unwrap_or(200).clamp(1, 1000);
    let privacy_ok = privacy_authorized(&state, user_id, &headers).await;
    let mut rows = if let Some(since) = params.since {
        sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND updated_at > $2
               AND ($4 OR is_private = FALSE)
             ORDER BY updated_at ASC LIMIT $3",
        )
        .bind(user_id)
        .bind(since)
        .bind(limit)
        .bind(privacy_ok)
        .fetch_all(&state.pool)
        .await?
    } else if let Some(project_id) = params.project_id {
        sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL AND project_id = $2
               AND ($4 OR is_private = FALSE)
             ORDER BY created_at DESC LIMIT $3",
        )
        .bind(user_id)
        .bind(project_id)
        .bind(limit)
        .bind(privacy_ok)
        .fetch_all(&state.pool)
        .await?
    } else if params.from.is_some() || params.to.is_some() {
        sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL
               AND ($4 OR is_private = FALSE)
               AND ($2::timestamptz IS NULL OR created_at >= $2)
               AND ($3::timestamptz IS NULL OR created_at < $3)
             ORDER BY created_at DESC LIMIT $5",
        )
        .bind(user_id)
        .bind(params.from)
        .bind(params.to)
        .bind(privacy_ok)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?
    } else if let Some(before) = params.before {
        sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL AND created_at < $2
               AND ($4 OR is_private = FALSE)
             ORDER BY created_at DESC LIMIT $3",
        )
        .bind(user_id)
        .bind(before)
        .bind(limit)
        .bind(privacy_ok)
        .fetch_all(&state.pool)
        .await?
    } else {
        sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL
               AND ($3 OR is_private = FALSE)
             ORDER BY created_at DESC LIMIT $2",
        )
        .bind(user_id)
        .bind(limit)
        .bind(privacy_ok)
        .fetch_all(&state.pool)
        .await?
    };
    for f in &mut rows {
        decrypt_fragment(&state.cipher, f);
    }
    Ok(Json(rows))
}


/// 从正文中提取 http/https 链接（不抓取、不解析页面，仅保留原链接用于单独展示）
fn extract_http_urls(text: &str) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < lower.len() {
        let rest = &lower[i..];
        let scheme_len = if rest.starts_with("https://") {
            8
        } else if rest.starts_with("http://") {
            7
        } else {
            0
        };
        if scheme_len > 0 {
            let prev_ok = lower[..i]
                .chars()
                .last()
                .map(|c| !c.is_ascii_alphanumeric())
                .unwrap_or(true);
            if prev_ok {
                let mut j = i + scheme_len;
                while j < text.len() {
                    let ch = text[j..].chars().next().unwrap();
                    if ch.is_ascii_whitespace()
                        || !ch.is_ascii()
                        || matches!(ch, '<' | '>' | '"' | '\'' | '`')
                    {
                        break;
                    }
                    j += ch.len_utf8();
                }
                let mut url = &text[i..j];
                while url.ends_with(|c: char| matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}')) {
                    url = &url[..url.len() - 1];
                }
                if url.len() > scheme_len && !out.iter().any(|u| u == url) {
                    out.push(url.to_string());
                }
                i = j;
                continue;
            }
        }
        i += text[i..].chars().next().unwrap().len_utf8();
    }
    out.truncate(10);
    out
}

fn link_preview_entry(url: &str) -> serde_json::Value {
    let domain = url
        .split("://")
        .nth(1)
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or("")
        .to_string();
    serde_json::json!({ "url": url, "domain": domain, "title": domain })
}

/// 给正文类碎片补充链接元数据（不触发网页抓取/解析）
pub fn attach_text_links(meta: &mut serde_json::Value, text: &str) {
    let urls = extract_http_urls(text);
    if urls.is_empty() {
        return;
    }
    if !meta.is_object() {
        *meta = serde_json::json!({});
    }
    let Some(obj) = meta.as_object_mut() else {
        return;
    };
    if !obj.contains_key("link") {
        obj.insert("link".into(), link_preview_entry(&urls[0]));
    }
    if !obj.contains_key("links") {
        let list: Vec<serde_json::Value> = urls.iter().map(|u| link_preview_entry(u)).collect();
        obj.insert("links".into(), serde_json::Value::Array(list));
    }
}

/// 判断赋值右侧的内容是否像真实凭证值，而不是占位符/代码表达式/文档示例
fn is_credential_value(value: &str, quoted: bool, tail: &str) -> bool {
    let v = value.trim().trim_matches(|c| c == '"' || c == '\'');
    if v.is_empty() {
        return false;
    }
    let lower = v.to_lowercase();
    if lower.starts_with("${")
        || lower.starts_with("{{")
        || v.starts_with('<')
        || v.starts_with('{')
        || v.starts_with('[')
        || v.contains('$')
    {
        return false;
    }
    let next = tail.trim_start();
    if next.starts_with('(') || next.starts_with('[') || next.starts_with('{') {
        return false;
    }
    const PLACEHOLDERS: &[&str] = &[
        "xxx", "xxxx", "****", "******", "your_password", "your_token", "your_api_key",
        "your_secret", "example", "placeholder", "todo", "null", "none", "true", "false",
        "undefined", "string", "number", "boolean", "object", "array", "config", "env",
        "getenv", "process.env", "os.getenv", "secret", "token", "password", "passwd",
        "passcode", "api_key", "apikey", "redacted", "hidden", "test", "demo",
    ];
    if PLACEHOLDERS.contains(&lower.as_str())
        || lower.contains("your_")
        || lower.ends_with("_here")
        || lower.contains("example")
        || lower.contains("placeholder")
        || lower.contains("getenv")
        || lower.contains("environ")
    {
        return false;
    }
    // 点号表达式：jwt.sign(...) / config.password / os.environ 等代码调用不是真实密钥；
    // JWT 和 sk- 前缀的 token 本身可以带点号，单独放行。
    if v.contains('.') && !v.starts_with("eyJ") && !lower.starts_with("sk-") {
        let has_digit = v.chars().any(|c| c.is_ascii_digit());
        if !has_digit
            || lower.starts_with("process.")
            || lower.starts_with("os.")
            || lower.starts_with("config.")
            || lower.starts_with("jwt.")
            || lower.starts_with("req.")
            || lower.starts_with("ctx.")
        {
            return false;
        }
    }
    if quoted {
        return v.chars().count() >= 6;
    }
    let len = v.chars().count();
    if len < 4 {
        return false;
    }
    if v.chars().all(|c| !c.is_ascii_alphanumeric())
        || v.chars().filter(|c| *c == '*').count() >= 3
    {
        return false;
    }
    let has_digit = v.chars().any(|c| c.is_ascii_digit());
    let has_symbol = v.chars().any(|c| !c.is_ascii_alphanumeric());
    has_digit || has_symbol || len >= 12
}

fn is_placeholder_value(v: &str) -> bool {
    let lower = v.trim().trim_matches(|c| c == '"' || c == '\'').to_lowercase();
    lower.is_empty()
        || lower.contains('*')
        || matches!(
            lower.as_str(),
            "xxx" | "xxxx" | "example" | "placeholder" | "todo" | "null" | "none" | "true" | "false" | "undefined" | "string" | "number" | "redacted" | "hidden"
        )
        || lower.contains("your_")
        || lower.contains("example")
        || lower.contains("placeholder")
}

fn luhn_valid(digits: &str) -> bool {
    let mut sum = 0u32;
    let mut alt = false;
    for ch in digits.chars().rev() {
        let Some(mut n) = ch.to_digit(10) else { return false };
        if alt {
            n *= 2;
            if n > 9 {
                n -= 9;
            }
        }
        sum += n;
        alt = !alt;
    }
    sum % 10 == 0
}

fn has_bank_card_number(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if !chars[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let mut digits = String::new();
        let mut j = i;
        while j < chars.len() {
            let c = chars[j];
            if c.is_ascii_digit() {
                digits.push(c);
                j += 1;
            } else if (c == ' ' || c == '-')
                && j + 1 < chars.len()
                && chars[j + 1].is_ascii_digit()
                && digits.len() < 19
            {
                j += 1;
            } else {
                break;
            }
        }
        let len = digits.len();
        if (16..=19).contains(&len) && luhn_valid(&digits) {
            return true;
        }
        i = j.max(i + 1);
    }
    false
}

/// 本地敏感内容检测（不调用模型）：
/// 不再对“token / 密码 / 密钥 / 收入”等关键词单独命中，而是要求出现真实值：
/// 1) 凭证赋值（password=值 / token: 值 / 密码是...）+ 非占位符的值；
/// 2) 高置信凭证格式（私钥块、JWT、sk-/ghp_/AKIA 等、Bearer 长 token）；
/// 3) 具体 PII / 金额 / 医疗信息模式（手机号、身份证、银行卡、证件/住址+值等）。
/// 这样“签一个 token 传给你”“密码学”“收入分配”“tokenizer”等技术讨论不会误判为私密。
pub fn detect_sensitive_keyword(text: &str) -> Option<&'static str> {
    static CRED_ASSIGN_RE: OnceLock<Regex> = OnceLock::new();
    static PRIVATE_KEY_RE: OnceLock<Regex> = OnceLock::new();
    static KNOWN_TOKEN_RE: OnceLock<Regex> = OnceLock::new();
    static VERIFY_CODE_RE: OnceLock<Regex> = OnceLock::new();
    static ID_CARD_RE: OnceLock<Regex> = OnceLock::new();
    static PHONE_RE: OnceLock<Regex> = OnceLock::new();
    static PII_LABEL_RE: OnceLock<Regex> = OnceLock::new();
    static FIN_MED_RE: OnceLock<Regex> = OnceLock::new();
    static AMOUNT_RE: OnceLock<Regex> = OnceLock::new();

    let cred_re = CRED_ASSIGN_RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:支付密码|密码|口令|password|passwd|pwd|passcode|client_secret|api[_-]?secret|app[_-]?secret|secret[_-]?key|secret|私钥|密钥|access[_-]?key[_-]?secret|secret[_-]?access[_-]?key|access[_-]?key[_-]?id|access[_-]?key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|session[_-]?token|token)\s*(?:[:=：]|是|为)\s*(?:"([^"\n]{4,})"|'([^'\n]{4,})'|([A-Za-z0-9_\-+/=.@#$%^&*!]{4,}))"#)
            .expect("cred assign regex")
    });
    for caps in cred_re.captures_iter(text) {
        let Some(whole) = caps.get(0) else { continue };
        let (value, quoted) = if let Some(m) = caps.get(1) {
            (m.as_str(), true)
        } else if let Some(m) = caps.get(2) {
            (m.as_str(), true)
        } else if let Some(m) = caps.get(3) {
            (m.as_str(), false)
        } else {
            continue;
        };
        let tail = &text[whole.end()..];
        if is_credential_value(value, quoted, tail) {
            return Some("凭证赋值");
        }
    }

    let private_key_re = PRIVATE_KEY_RE.get_or_init(|| {
        Regex::new(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----").expect("private key regex")
    });
    if private_key_re.is_match(text) {
        return Some("私钥");
    }

    let known_token_re = KNOWN_TOKEN_RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{30,}|Bearer\s+[A-Za-z0-9._~+/-]{20,}={0,2})"#)
            .expect("known token regex")
    });
    if known_token_re.is_match(text) {
        return Some("高置信凭证格式");
    }

    let verify_code_re = VERIFY_CODE_RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:验证码|校验码|动态码|短信码|otp)\s*(?:[:=：]|是|为)?\s*(\d{4,8})(?:\D|$)"#)
            .expect("verify code regex")
    });
    for caps in verify_code_re.captures_iter(text) {
        let Some(m) = caps.get(1) else { continue };
        let Some(whole) = caps.get(0) else { continue };
        let tail = &text[whole.end()..];
        if tail.trim_start().starts_with(['秒', '分', '小', '天', '毫', 's', 'm']) {
            continue;
        }
        if !matches!(m.as_str(), "123456" | "000000") {
            return Some("验证码");
        }
    }

    let id_card_re = ID_CARD_RE.get_or_init(|| {
        Regex::new(r"(?:^|[^0-9Xx])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?:$|[^0-9Xx])")
            .expect("id card regex")
    });
    if id_card_re.is_match(text) {
        return Some("身份证号");
    }

    let phone_re = PHONE_RE.get_or_init(|| {
        Regex::new(r"(?:^|\D)(1[3-9]\d{9})(?:\D|$)").expect("phone regex")
    });
    for caps in phone_re.captures_iter(text) {
        if let Some(m) = caps.get(1) {
            if !matches!(
                m.as_str(),
                "13800138000" | "13800000000" | "13900000000" | "18888888888"
            ) {
                return Some("手机号");
            }
        }
    }

    let pii_label_re = PII_LABEL_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:身份证号码|身份证号|身份证|护照号码|护照号|护照|驾驶证号|驾驶证|证件号|银行卡号|银行卡|卡号|手机号码|手机号|联系电话|家庭住址|住址|发票号码|发票号|公积金账号|社保卡号|护照号|id_card|id_number|passport|bank_card|phone_number)\s*(?:[:：=]|是|为)\s*([^\s，。；;,!?！？]{4,})")
            .expect("pii label regex")
    });
    for caps in pii_label_re.captures_iter(text) {
        if let Some(m) = caps.get(1) {
            if !is_placeholder_value(m.as_str()) {
                return Some("敏感信息字段");
            }
        }
    }

    let fin_med_re = FIN_MED_RE.get_or_init(|| {
        Regex::new(r"(?:病历|诊断|处方|用药|过敏史|体检报告|化验单|支付宝账号|微信支付账号|收款码|公积金账号|社保账号)\s*(?:[:：=]|是|为)\s*([^\s，。；;,!?！？]{2,})")
            .expect("fin med label regex")
    });
    for caps in fin_med_re.captures_iter(text) {
        if let Some(m) = caps.get(1) {
            if !is_placeholder_value(m.as_str()) {
                return Some("敏感信息字段");
            }
        }
    }

    let amount_re = AMOUNT_RE.get_or_init(|| {
        Regex::new(r"(?:工资|薪资|月薪|年薪|收入|余额|转账金额|转账)\s*(?:[:：=]|是|为)\s*[¥￥$]?\s*(\d[\d,.]{2,})|(?:工资|薪资|月薪|年薪|收入|余额)\s+[¥￥$]?\d[\d,.]*\s*(?:元|块|万|k|K)")
            .expect("amount regex")
    });
    if amount_re.is_match(text) {
        return Some("金额信息");
    }

    if has_bank_card_number(text) {
        return Some("银行卡号");
    }

    None
}

async fn create_fragment(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<CreateFragment>,
) -> AppResult<Json<Fragment>> {
    if body.content.trim().is_empty() {
        return Err(AppError::BadRequest("content 不能为空".into()));
    }
    if !["voice", "text", "image", "link", "file"].contains(&body.kind.as_str()) {
        return Err(AppError::BadRequest(format!("未知 kind: {}", body.kind)));
    }

    // 幂等：同一个 client_id 且内容一致直接返回已有记录；
    // 内容不同（离线期间两端都改过）则保留两条：新记录换一个 client_id 并打上冲突标记
    let mut effective_client_id = body.client_id.clone();
    let mut meta = body.meta.clone();
    if let Some(client_id) = &body.client_id {
        if let Some(mut existing) = sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments WHERE user_id = $1 AND client_id = $2",
        )
        .bind(user_id)
        .bind(client_id)
        .fetch_optional(&state.pool)
        .await?
        {
            decrypt_fragment(&state.cipher, &mut existing);
            if existing.content == body.content && existing.kind == body.kind && existing.deleted_at.is_none() {
                return Ok(Json(existing));
            }
            effective_client_id = Some(format!("{}-c-{}", client_id, &Uuid::new_v4().to_string()[..8]));
            meta = match meta {
                serde_json::Value::Object(mut m) => {
                    m.insert("_conflict".into(), serde_json::Value::Bool(true));
                    serde_json::Value::Object(m)
                }
                _ => serde_json::json!({ "_conflict": true }),
            };
        }
    }

    let raw_text = if body.raw_text.trim().is_empty() {
        body.content.clone()
    } else {
        body.raw_text.clone()
    };
    // 支持顶层 is_private、meta.private，以及敏感内容规则自动判定（安全优先）
    let explicit_private = body.is_private
        || meta
            .get("private")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
    let keyword_hit = detect_sensitive_keyword(&format!("{} {}", body.content, body.raw_text));
    let is_private = explicit_private || keyword_hit.is_some();
    if let Some(kw) = keyword_hit {
        tracing::info!("[隐私] 命中敏感内容规则，自动设为私密 user={} rule={}", user_id, kw);
        if let Some(obj) = meta.as_object_mut() {
            obj.insert(
                "private_rule".to_string(),
                serde_json::json!(format!("rule:{kw}")),
            );
            if !explicit_private {
                obj.insert("private_auto".to_string(), serde_json::json!(true));
            }
        }
    }

    // 混合正文中的链接：保留完整正文与链接，仅提取展示元数据，不自动抓取解析
    if !is_private && body.kind == "text" {
        attach_text_links(&mut meta, &format!("{} {}", body.content, raw_text));
    }

    // 私密内容在入库前对敏感字段做字段级加密；返回给客户端前解密
    let stored_raw = if is_private { encrypt_text(&state.cipher, &raw_text) } else { raw_text.clone() };
    let stored_content = if is_private {
        encrypt_text(&state.cipher, &body.content)
    } else {
        body.content.clone()
    };
    let stored_meta = if is_private {
        encrypt_json(&state.cipher, &meta)
    } else {
        meta.clone()
    };

    // 用户通过 meta.override 显式指定的归属/主题，在落库时就先写入，避免异步加工完成前被当作未分类
    let override_cat = meta
        .get("override")
        .and_then(|o| o.get("cat"))
        .and_then(|v| v.as_str())
        .and_then(|s| match s {
            "proj" => Some(crate::models::Category::Proj),
            "think" => Some(crate::models::Category::Think),
            "know" => Some(crate::models::Category::Know),
            "todo" => Some(crate::models::Category::Todo),
            _ => None,
        });
    let override_topic = meta
        .get("override")
        .and_then(|o| o.get("topic"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // 项目归属：支持直接传 project_id，或通过输入框 `/项目名` 写入 meta.override.project
    let mut project_id = body.project_id;
    if let Some(pid) = project_id {
        crate::routes::projects::ensure_project_owned(&state, user_id, pid).await?;
    }
    if let Some(pname) = meta
        .get("override")
        .and_then(|o| o.get("project"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        project_id = Some(
            crate::routes::projects::resolve_or_create_by_name(&state, user_id, pname).await?,
        );
    }
    // 已有项目优先：正文明确出现项目名/别名时直接归属
    if project_id.is_none() && !is_private && body.kind != "link" && body.kind != "file" {
        if let Some((pid, _)) =
            crate::processor::match_project_in_text(&state, user_id, &format!("{} {}", body.content, raw_text))
                .await
        {
            project_id = Some(pid);
        }
    }

    // 先瞬时落库（status=processing），AI 理解放到后台异步执行，不阻塞用户
    let mut fragment = sqlx::query_as::<_, Fragment>(
        "INSERT INTO fragments
            (user_id, kind, status, raw_text, content, source, meta, is_private, client_id, due_at, cat, topic, project_id)
         VALUES ($1, $2, 'processing', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *",
    )
    .bind(user_id)
    .bind(&body.kind)
    .bind(&stored_raw)
    .bind(&stored_content)
    .bind(&body.source)
    .bind(&stored_meta)
    .bind(is_private)
    .bind(&effective_client_id)
    .bind(body.due_at)
    .bind(override_cat)
    .bind(&override_topic)
    .bind(project_id)
    .fetch_one(&state.pool)
    .await?;
    decrypt_fragment(&state.cipher, &mut fragment);

    tracing::info!(
        "[碎片] 已保存(待加工) user={} kind={} source={} id={}",
        user_id,
        fragment.kind,
        fragment.source,
        fragment.id
    );
    broadcast_fragment(&state, user_id, "upsert", &fragment);

    // 后台异步加工：转写/OCR/链接总结 + AI 理解 + 向量化，完成后广播更新
    let st = state.clone();
    let frag_id = fragment.id;
    tokio::spawn(async move {
        crate::processor::process_fragment(st, frag_id, user_id).await;
    });

    Ok(Json(fragment))
}

async fn update_fragment(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateFragment>,
) -> AppResult<Json<Fragment>> {
    let mut cur = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    if cur.deleted_at.is_some() {
        return Err(AppError::NotFound);
    }
    decrypt_fragment(&state.cipher, &mut cur);
    if cur.is_private {
        require_privacy(&state, user_id, &headers).await?;
    }

    // 乐观锁冲突检测：服务端版本比客户端基于的版本新 → 409 并带回最新记录
    if let Some(base) = body.base_updated_at {
        if cur.updated_at > base {
            return Err(AppError::Conflict(
                serde_json::to_value(&cur).unwrap_or(serde_json::Value::Null),
            ));
        }
    }

    let new_is_private = body.is_private.unwrap_or(cur.is_private);
    let cat = body.cat.or(cur.cat);
    let topic = body.topic.clone().or_else(|| cur.topic.clone());
    let tags = body.tags.clone().unwrap_or_else(|| cur.tags.clone());
    let done = body.done.unwrap_or(cur.done);
    let due_label = body.due_label.clone().or_else(|| cur.due_label.clone());
    let due_at = match body.due_at {
        Some(v) => v,
        None => cur.due_at,
    };
    let project_id = match body.project_id {
        Some(v) => {
            if let Some(pid) = v {
                crate::routes::projects::ensure_project_owned(&state, user_id, pid).await?;
            }
            v
        }
        None => cur.project_id,
    };
    let mut new_meta = cur.meta.clone();
    if let Some(pid_opt) = &body.project_id {
        if let Some(obj) = new_meta.as_object_mut() {
            obj.remove("project_suggestion");
            if pid_opt.is_none() {
                obj.insert("project_manual_unassigned".into(), serde_json::json!(true));
            } else {
                obj.remove("project_manual_unassigned");
            }
        }
    }

    // 正文编辑：content / raw_text 更新后清空旧摘要，后台重新生成摘要与标签
    let mut new_content = cur.content.clone();
    let mut new_raw = cur.raw_text.clone();
    let editing_text = body.content.is_some() || body.raw_text.is_some();
    if editing_text {
        if let Some(c) = body.content.as_ref() {
            let t = c.trim();
            if t.is_empty() {
                return Err(AppError::BadRequest("内容不能为空".into()));
            }
            new_content = t.to_string();
            if body.raw_text.is_none() {
                new_raw = new_content.clone();
            }
        }
        if let Some(r) = body.raw_text.as_ref() {
            let t = r.trim();
            if t.is_empty() {
                if body.content.is_none() {
                    return Err(AppError::BadRequest("内容不能为空".into()));
                }
            } else {
                new_raw = t.to_string();
                if body.content.is_none() {
                    new_content = new_raw.clone();
                }
            }
        }
    }
    let text_changed = new_content != cur.content || new_raw != cur.raw_text;
    let new_summary = if text_changed {
        None
    } else {
        cur.summary.clone()
    };
    if text_changed && !new_is_private && cur.kind == "text" {
        if let Some(obj) = new_meta.as_object_mut() {
            obj.remove("link");
            obj.remove("links");
        }
        attach_text_links(&mut new_meta, &format!("{} {}", new_content, new_raw));
    }

    // 入库形态：私密切换为密文，取消私密切回明文
    let (stored_content, stored_raw, stored_summary, stored_meta) = if new_is_private {
        (
            encrypt_text(&state.cipher, &new_content),
            encrypt_text(&state.cipher, &new_raw),
            new_summary
                .as_ref()
                .map(|s| encrypt_text(&state.cipher, s)),
            encrypt_json(&state.cipher, &new_meta),
        )
    } else {
        (
            new_content.clone(),
            new_raw.clone(),
            new_summary.clone(),
            new_meta.clone(),
        )
    };

    let mut updated = sqlx::query_as::<_, Fragment>(
        "UPDATE fragments SET
            cat       = $1,
            topic     = $2,
            tags      = $3,
            done      = $4,
            due_label = $5,
            due_at    = $6,
            is_private = $7,
            content   = $8,
            raw_text  = $9,
            summary   = $10,
            meta      = $11,
            project_id = $12,
            updated_at = now()
         WHERE id = $13 AND user_id = $14 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(cat)
    .bind(topic)
    .bind(tags)
    .bind(done)
    .bind(due_label)
    .bind(due_at)
    .bind(new_is_private)
    .bind(stored_content)
    .bind(stored_raw)
    .bind(stored_summary)
    .bind(stored_meta)
    .bind(project_id)
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    decrypt_fragment(&state.cipher, &mut updated);

    // 事后开启私密：清理可能已经外泄到派生索引/缓存里的痕迹
    if body.is_private == Some(true) {
        let _ = sqlx::query("DELETE FROM embeddings WHERE fragment_id = $1")
            .bind(id)
            .execute(&state.pool)
            .await;
        let _ = sqlx::query("DELETE FROM topic_summaries WHERE user_id = $1")
            .bind(user_id)
            .execute(&state.pool)
            .await;
        let _ = sqlx::query(
            "DELETE FROM daily_reviews WHERE user_id = $1 AND fragment_id = $2",
        )
        .bind(user_id)
        .bind(id)
        .execute(&state.pool)
        .await;
        let _ = sqlx::query(
            "DELETE FROM weekly_reports WHERE user_id = $1 AND generated_at >= $2",
        )
        .bind(user_id)
        .bind(updated.created_at)
        .execute(&state.pool)
        .await;
        tracing::info!(
            "[隐私] 已设为私密并清理派生数据 fragment={} user={}",
            id,
            user_id
        );
    }

    broadcast_fragment(&state, user_id, "upsert", &updated);
    if text_changed {
        let st = state.clone();
        tokio::spawn(async move {
            crate::processor::refresh_after_edit(st, id, user_id).await;
        });
    }
    Ok(Json(updated))
}

async fn dismiss_project_suggestion(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Fragment>> {
    let mut frag = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    decrypt_fragment(&state.cipher, &mut frag);
    if let Some(obj) = frag.meta.as_object_mut() {
        obj.remove("project_suggestion");
    }
    let stored_meta = if frag.is_private {
        encrypt_json(&state.cipher, &frag.meta)
    } else {
        frag.meta.clone()
    };
    let mut updated = sqlx::query_as::<_, Fragment>(
        "UPDATE fragments SET meta = $2, updated_at = now()
         WHERE id = $1 AND user_id = $3 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(id)
    .bind(stored_meta)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    decrypt_fragment(&state.cipher, &mut updated);
    broadcast_fragment(&state, user_id, "upsert", &updated);
    Ok(Json(updated))
}

async fn delete_fragment(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Fragment>> {
    let private: Option<bool> = sqlx::query_scalar(
        "SELECT is_private FROM fragments WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some(is_private) = private else {
        return Err(AppError::NotFound);
    };
    if is_private {
        require_privacy(&state, user_id, &headers).await?;
    }
    let mut deleted = sqlx::query_as::<_, Fragment>(
        "UPDATE fragments SET deleted_at = now()
         WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    decrypt_fragment(&state.cipher, &mut deleted);

    tracing::info!("[碎片] 删除 id={} user={}", id, user_id);
    broadcast_fragment(&state, user_id, "delete", &deleted);
    Ok(Json(deleted))
}

#[derive(Debug, Deserialize)]
pub struct SearchParams {
    pub q: String,
    pub limit: Option<i64>,
}

/// 统一检索：关键词 + 语义混合（未配置/无向量时自动退化为关键词）
async fn search_fragments(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Query(params): Query<SearchParams>,
) -> AppResult<Json<Vec<Fragment>>> {
    let q = params.q.trim();
    if q.is_empty() {
        return Ok(Json(vec![]));
    }
    let limit = params.limit.unwrap_or(30).clamp(1, 50);
    let terms = crate::routes::ask::extract_terms(q);
    let (hits, _, _) = crate::routes::ask::search_hybrid(&state, user_id, &terms, q, limit).await?;
    Ok(Json(hits))
}

/// 本周沉淀概览（周报生成接口的雏形）
async fn weekly_summary(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let counts: Vec<(Option<crate::models::Category>, i64)> = sqlx::query_as(
        "SELECT cat, count(*) FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND created_at >= date_trunc('week', now())
         GROUP BY cat",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;

    let total: i64 = counts.iter().map(|(_, n)| *n).sum();
    let by_cat: serde_json::Map<String, serde_json::Value> = counts
        .into_iter()
        .map(|(c, n)| {
            let key = c.map(|c| c.label().to_string()).unwrap_or_else(|| "未分类".into());
            (key, serde_json::json!(n))
        })
        .collect();

    Ok(Json(serde_json::json!({
        "total": total,
        "by_category": by_cat,
        "generated_at": Utc::now(),
    })))
}


#[derive(Deserialize, Default)]
struct RetranscribeVoiceReq {
    /// 可选：只重新转写指定碎片；不传则批量处理历史占位语音
    id: Option<Uuid>,
}

/// 重新转写语音（单条或历史占位批量；仅普通碎片，不含私密；需要已配置 ASR）
async fn retranscribe_voice(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    body: Option<Json<RetranscribeVoiceReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let has_asr = state
        .llm_for(user_id)
        .await
        .as_deref()
        .map(|l| l.has_asr())
        .unwrap_or(false);
    if !has_asr {
        return Err(AppError::BadRequest(
            "请先配置并保存语音识别（ASR）模型后再重新转写".into(),
        ));
    }
    let single_id = body.and_then(|Json(b)| b.id);
    let ids: Vec<Uuid> = if let Some(id) = single_id {
        sqlx::query_scalar(
            "SELECT id FROM fragments
             WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND is_private = FALSE
               AND kind = 'voice' AND meta ? 'audioKey'",
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?
        .into_iter()
        .collect()
    } else {
        sqlx::query_scalar(
            "SELECT id FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE AND kind = 'voice'
               AND meta ? 'audioKey'
               AND (content LIKE '%待配置 ASR 转写%' OR content LIKE '%正在转写语音%' OR content LIKE '%语音已保存%')
             ORDER BY created_at DESC
             LIMIT 50",
        )
        .bind(user_id)
        .fetch_all(&state.pool)
        .await?
    };
    let mut queued = 0usize;
    for id in ids {
        let updated = sqlx::query(
            "UPDATE fragments
             SET status = 'processing', meta = COALESCE(meta, '{}'::jsonb) - 'transcribed'
             WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND is_private = FALSE",
        )
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
        if updated.rows_affected() > 0 {
            queued += 1;
            let st = state.clone();
            tokio::spawn(async move {
                crate::processor::process_fragment(st, id, user_id).await;
            });
        }
    }
    Ok(Json(serde_json::json!({ "queued": queued })))
}


async fn get_fragment(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Fragment>> {
    let mut frag = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    decrypt_fragment(&state.cipher, &mut frag);
    if frag.is_private {
        require_privacy(&state, user_id, &headers).await?;
    }
    Ok(Json(frag))
}


#[cfg(test)]
mod sensitive_tests {
    use super::detect_sensitive_keyword;

    #[test]
    fn technical_notes_are_not_private() {
        let samples = [
            "不支持联邦可用，但要处理增删改免登票据客户后端签一个 token 传给你，你验签嵌入型场景，最轻快，但要防重放",
            "token 刷新机制和验签流程说明",
            "密码学里加解密与签名算法的区别",
            "收入分配模型的技术方案",
            "tokenizer 分词器实现",
            "用 secret 做 HMAC 签名，密钥放 KMS",
            "token = jwt.sign(payload, secret)",
            "api_key = os.getenv(\"API_KEY\")",
            "password = config.password",
            "phone: string",
        ];
        for s in samples {
            assert_eq!(detect_sensitive_keyword(s), None, "不应误判: {s}");
        }
    }

    #[test]
    fn real_secrets_and_pii_are_detected() {
        let samples = [
            ("password=Abc12345!", "凭证赋值"),
            ("token: \"aB3dE5fG7hJ9kL2m\"", "凭证赋值"),
            ("密码是 Zx9@kLm2", "凭证赋值"),
            ("-----BEGIN RSA PRIVATE KEY-----", "私钥"),
            ("sk-1234567890abcdefghijklmn", "高置信凭证格式"),
            ("Bearer abcdefghijklmnopqrstuvwxyz123456", "高置信凭证格式"),
            ("验证码：482913", "验证码"),
            ("我的手机号是 13812345678", "手机号"),
            ("身份证号 110105199001011234", "身份证号"),
            ("银行卡号 4111111111111111", "银行卡号"),
            ("诊断：高血压", "敏感信息字段"),
            ("工资是 15000", "金额信息"),
        ];
        for (s, expected) in samples {
            assert_eq!(detect_sensitive_keyword(s), Some(expected), "应判定为私密: {s}");
        }
    }

    #[test]
    fn placeholders_are_not_detected() {
        let samples = [
            "password = \"your_password\"",
            "token: xxxx",
            "api_key = \"${API_KEY}\"",
            "密码是 ********",
            "token = jwt.sign(payload, secret)",
        ];
        for s in samples {
            assert_eq!(detect_sensitive_keyword(s), None, "占位符不应误判: {s}");
        }
    }
}
