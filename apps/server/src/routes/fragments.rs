use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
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

/// 高信号敏感词规则（本地检测，与前端保持一致；命中即自动按私密处理，不调用模型）
pub fn detect_sensitive_keyword(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    const WORDS: &[&str] = &[
        "密码", "口令", "password", "passcode", "验证码", "api key", "apikey", "api_key",
        "secret", "私钥", "密钥", "token", "access key",
        "银行卡", "卡号", "信用卡", "工资", "薪资", "收入", "余额", "转账", "支付宝",
        "微信支付", "收款码", "支付密码", "发票", "税务", "公积金", "社保",
        "身份证", "护照", "驾驶证", "证件号", "手机号", "住址",
        "病历", "诊断", "处方", "用药", "体检报告", "化验单", "过敏史", "医保",
    ];
    WORDS.iter().find(|w| lower.contains(&w.to_lowercase())).copied()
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
    // 支持顶层 is_private、meta.private，以及敏感词规则自动判定（安全优先）
    let keyword_hit = detect_sensitive_keyword(&format!("{} {}", body.content, body.raw_text));
    let is_private = body.is_private
        || meta
            .get("private")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        || keyword_hit.is_some();
    if let Some(kw) = keyword_hit {
        tracing::info!("[隐私] 命中敏感词规则，自动设为私密 user={} keyword={}", user_id, kw);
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

/// 关键词检索（trigram 模糊匹配）。语义混合检索见 /api/v1/ask。
async fn search_fragments(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Query(params): Query<SearchParams>,
) -> AppResult<Json<Vec<Fragment>>> {
    let q = params.q.trim();
    if q.is_empty() {
        return Ok(Json(vec![]));
    }
    let limit = params.limit.unwrap_or(30).clamp(1, 100);
    let rows = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND (content % $2 OR content ILIKE '%' || $2 || '%'
                OR COALESCE(topic, '') ILIKE '%' || $2 || '%'
                OR EXISTS (SELECT 1 FROM unnest(tags) tag WHERE tag ILIKE '%' || $2 || '%'))
         ORDER BY similarity(content, $2) DESC, created_at DESC
         LIMIT $3",
    )
    .bind(user_id)
    .bind(q)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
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
