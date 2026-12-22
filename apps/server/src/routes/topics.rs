use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::Row;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/topics/summaries", get(list_summaries))
        .route("/api/v1/topics/summarize", post(summarize_topic))
}

async fn list_summaries(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let rows = sqlx::query(
        "SELECT topic, summary, updated_at FROM topic_summaries WHERE user_id = $1 ORDER BY updated_at DESC",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    let list: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "topic": r.get::<String, _>("topic"),
                "summary": r.get::<String, _>("summary"),
                "updated_at": r.get::<DateTime<Utc>, _>("updated_at"),
            })
        })
        .collect();
    Ok(Json(serde_json::json!(list)))
}

#[derive(Deserialize)]
struct SummarizeReq {
    topic: String,
    #[serde(default)]
    focus: Option<String>,
}

/// 为某个主题生成（或刷新）AI 主题综述并缓存
async fn summarize_topic(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<SummarizeReq>,
) -> AppResult<Json<serde_json::Value>> {
    let topic = req.topic.trim().to_string();
    if topic.is_empty() {
        return Err(AppError::BadRequest("topic 不能为空".into()));
    }
    let llm_arc = state.llm_for(user_id).await;
    let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) else {
        return Err(AppError::BadRequest("未配置对话模型，无法生成主题综述".into()));
    };

    let rows = sqlx::query(
        "SELECT cat, summary, content, due_label, done, created_at FROM fragments
         WHERE user_id = $1 AND topic = $2 AND deleted_at IS NULL AND is_private = FALSE
         ORDER BY created_at ASC",
    )
    .bind(user_id)
    .bind(&topic)
    .fetch_all(&state.pool)
    .await?;
    if rows.is_empty() {
        return Err(AppError::BadRequest("该主题下没有碎片".into()));
    }
    let digest = rows
        .iter()
        .map(|r| {
            let cat: Option<crate::models::Category> = r.get("cat");
            let summary: Option<String> = r.get("summary");
            let content: String = r.get("content");
            let date: DateTime<Utc> = r.get("created_at");
            let text = summary
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| content.chars().take(120).collect());
            format!(
                "[{} · {}] {}",
                date.format("%Y-%m-%d"),
                cat.map(|c| c.label()).unwrap_or("未分类"),
                text
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    let summary = llm
        .summarize_topic(&topic, &digest, req.focus.as_deref())
        .await
        .map_err(AppError::Internal)?;
    if summary.trim().is_empty() {
        return Err(AppError::Internal(anyhow::anyhow!("模型返回空综述")));
    }

    let row = sqlx::query(
        "INSERT INTO topic_summaries (user_id, topic, summary, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id, topic)
         DO UPDATE SET summary = EXCLUDED.summary, updated_at = now()
         RETURNING updated_at",
    )
    .bind(user_id)
    .bind(&topic)
    .bind(summary.trim())
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(serde_json::json!({
        "topic": topic,
        "summary": summary.trim(),
        "updated_at": row.get::<DateTime<Utc>, _>("updated_at"),
        "fragments": rows.len(),
    })))
}
