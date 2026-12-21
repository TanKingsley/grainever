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
fn broadcast_fragment(state: &AppState, user_id: Uuid, action: &str, fragment: &Fragment) {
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

    // 用原文做 AI 理解（配置了 LLM 走模型，否则规则版兜底）
    let raw_text = if body.raw_text.trim().is_empty() {
        body.content.clone()
    } else {
        body.raw_text.clone()
    };
    let c = state.ai.understand(&raw_text, &body.kind).await;

    let fragment = sqlx::query_as::<_, Fragment>(
        "INSERT INTO fragments
            (user_id, kind, status, raw_text, content, summary, entities, cat, topic, tags, due_label, source, meta, client_id)
         VALUES ($1, $2, 'done', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *",
    )
    .bind(user_id)
    .bind(&body.kind)
    .bind(&raw_text)
    .bind(&body.content)
    .bind(&c.summary)
    .bind(&c.entities)
    .bind(c.cat)
    .bind(&c.topic)
    .bind(&c.tags)
    .bind(&c.due_label)
    .bind(&body.source)
    .bind(&meta)
    .bind(&effective_client_id)
    .fetch_one(&state.pool)
    .await?;

    tracing::info!(
        "[碎片] 新建 user={} kind={} source={} 归属={} 主题={} 摘要=「{}」",
        user_id,
        fragment.kind,
        fragment.source,
        fragment.cat.map(|c| c.label()).unwrap_or("未分类"),
        fragment.topic.as_deref().unwrap_or("-"),
        fragment.summary.as_deref().unwrap_or("").chars().take(30).collect::<String>()
    );
    broadcast_fragment(&state, user_id, "upsert", &fragment);

    // 异步计算语义向量（未配置 embedding 模型时直接跳过）
    if state.llm().map(|l| l.has_embed()).unwrap_or(false) {
        let st = state.clone();
        let frag = fragment.clone();
        tokio::spawn(async move {
            if let Err(e) = crate::routes::ask::ensure_embedding(&st, &frag).await {
                tracing::warn!("碎片向量化失败: {e}");
            }
        });
    }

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
            cat   = COALESCE($1, cat),
            topic = COALESCE($2, topic),
            tags  = COALESCE($3, tags),
            done  = COALESCE($4, done)
         WHERE id = $5 AND user_id = $6 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(body.cat)
    .bind(body.topic)
    .bind(body.tags)
    .bind(body.done)
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;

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
         WHERE user_id = $1 AND deleted_at IS NULL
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
         WHERE user_id = $1 AND deleted_at IS NULL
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
