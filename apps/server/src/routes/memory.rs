use axum::extract::{Path, State};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use sqlx::Row;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/memories", get(list_memories).post(create_memory))
        .route("/api/v1/memories/{id}", delete(delete_memory))
        .route("/api/v1/memories/extract", post(extract_memories))
}

async fn list_rows(state: &AppState, user_id: Uuid) -> AppResult<Vec<serde_json::Value>> {
    let rows = sqlx::query(
        "SELECT id, kind, content, updated_at FROM memories WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 50",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "kind": r.get::<String, _>("kind"),
                "content": r.get::<String, _>("content"),
                "updated_at": r.get::<chrono::DateTime<chrono::Utc>, _>("updated_at"),
            })
        })
        .collect())
}

async fn list_memories(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    Ok(Json(serde_json::json!(list_rows(&state, user_id).await?)))
}

#[derive(Deserialize)]
struct CreateMemory {
    #[serde(default = "default_kind")]
    kind: String,
    content: String,
}

fn default_kind() -> String {
    "fact".to_string()
}

fn clean_kind(k: &str) -> &'static str {
    match k {
        "preference" => "preference",
        "project" => "project",
        "convention" => "convention",
        _ => "fact",
    }
}

async fn upsert_memory(
    state: &AppState,
    user_id: Uuid,
    kind: &str,
    content: &str,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO memories (user_id, kind, content) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, content) DO UPDATE SET kind = EXCLUDED.kind, updated_at = now()",
    )
    .bind(user_id)
    .bind(clean_kind(kind))
    .bind(content)
    .execute(&state.pool)
    .await?;
    Ok(())
}

async fn create_memory(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<CreateMemory>,
) -> AppResult<Json<serde_json::Value>> {
    let content = body.content.trim();
    if content.is_empty() {
        return Err(AppError::BadRequest("content 不能为空".into()));
    }
    upsert_memory(&state, user_id, &body.kind, content).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn delete_memory(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let res = sqlx::query("DELETE FROM memories WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// 从最近的碎片 + 已有记忆中，用对话模型提取长期记忆
async fn extract_memories(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let llm_arc = state.llm_for(user_id).await;
    let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) else {
        return Err(AppError::BadRequest("未配置对话模型，无法提取长期记忆".into()));
    };
    let frags = sqlx::query(
        "SELECT topic, content FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
         ORDER BY created_at DESC LIMIT 80",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    if frags.is_empty() {
        return Ok(Json(serde_json::json!({ "extracted": 0, "memories": [] })));
    }
    let mut digest = String::from("最近的碎片：\n");
    for r in frags {
        let topic: Option<String> = r.get("topic");
        let content: String = r.get("content");
        let short: String = content.chars().take(80).collect();
        digest.push_str(&format!("[#{}] {}\n", topic.unwrap_or_default(), short));
    }
    let existing = list_rows(&state, user_id).await?;
    if !existing.is_empty() {
        digest.push_str("\n已有记忆：\n");
        for m in &existing {
            digest.push_str(&format!("- {}\n", m["content"].as_str().unwrap_or_default()));
        }
    }

    let items = llm.extract_memories(&digest).await.map_err(AppError::Internal)?;
    let mut extracted = 0usize;
    for (kind, content) in &items {
        if upsert_memory(&state, user_id, kind, content).await.is_ok() {
            extracted += 1;
        }
    }
    Ok(Json(serde_json::json!({
        "extracted": extracted,
        "memories": list_rows(&state, user_id).await?,
    })))
}
