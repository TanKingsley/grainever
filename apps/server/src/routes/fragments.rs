use axum::extract::{Path, Query, State};
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::models::{CreateFragment, Fragment, UpdateFragment};
use crate::state::{AppState, SyncEvent};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/fragments", get(list_fragments).post(create_fragment))
        .route("/api/v1/fragments/{id}", patch(update_fragment).delete(delete_fragment))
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
    pub limit: Option<i64>,
}

async fn list_fragments(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Query(params): Query<ListParams>,
) -> AppResult<Json<Vec<Fragment>>> {
    let limit = params.limit.unwrap_or(200).clamp(1, 1000);
    let rows = if let Some(since) = params.since {
        sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND updated_at > $2
             ORDER BY updated_at ASC LIMIT $3",
        )
        .bind(user_id)
        .bind(since)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?
    } else {
        sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL
             ORDER BY created_at DESC LIMIT $2",
        )
        .bind(user_id)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?
    };
    Ok(Json(rows))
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
    if !["voice", "text", "image", "link"].contains(&body.kind.as_str()) {
        return Err(AppError::BadRequest(format!("未知 kind: {}", body.kind)));
    }

    // 幂等：同一个 client_id 且内容一致直接返回已有记录；
    // 内容不同（离线期间两端都改过）则保留两条：新记录换一个 client_id 并打上冲突标记
    let mut effective_client_id = body.client_id.clone();
    let mut meta = body.meta.clone();
    if let Some(client_id) = &body.client_id {
        if let Some(existing) = sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments WHERE user_id = $1 AND client_id = $2",
        )
        .bind(user_id)
        .bind(client_id)
        .fetch_optional(&state.pool)
        .await?
        {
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

    // 先瞬时落库（status=processing），AI 理解放到后台异步执行，不阻塞用户
    let fragment = sqlx::query_as::<_, Fragment>(
        "INSERT INTO fragments
            (user_id, kind, status, raw_text, content, source, meta, is_private, client_id)
         VALUES ($1, $2, 'processing', $3, $4, $5, $6, $7, $8)
         RETURNING *",
    )
    .bind(user_id)
    .bind(&body.kind)
    .bind(&raw_text)
    .bind(&body.content)
    .bind(&body.source)
    .bind(&meta)
    .bind(is_private)
    .bind(&effective_client_id)
    .fetch_one(&state.pool)
    .await?;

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
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateFragment>,
) -> AppResult<Json<Fragment>> {
    // 乐观锁冲突检测：服务端版本比客户端基于的版本新 → 409 并带回最新记录
    if let Some(base) = body.base_updated_at {
        if let Some(cur) = sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments WHERE id = $1 AND user_id = $2",
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?
        {
            if cur.deleted_at.is_some() {
                return Err(AppError::NotFound);
            }
            if cur.updated_at > base {
                return Err(AppError::Conflict(
                    serde_json::to_value(&cur).unwrap_or(serde_json::Value::Null),
                ));
            }
        }
    }
    let updated = sqlx::query_as::<_, Fragment>(
        "UPDATE fragments SET
            cat       = COALESCE($1, cat),
            topic     = COALESCE($2, topic),
            tags      = COALESCE($3, tags),
            done      = COALESCE($4, done),
            due_label = COALESCE($5, due_label),
            is_private = COALESCE($6, is_private)
         WHERE id = $7 AND user_id = $8 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(body.cat)
    .bind(body.topic)
    .bind(body.tags)
    .bind(body.done)
    .bind(body.due_label)
    .bind(body.is_private)
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;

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
    Ok(Json(updated))
}

async fn delete_fragment(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Fragment>> {
    let deleted = sqlx::query_as::<_, Fragment>(
        "UPDATE fragments SET deleted_at = now()
         WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;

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
