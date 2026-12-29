use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::Row;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/topics/summaries", get(list_summaries))
        .route("/api/v1/topics/summarize", post(summarize_topic))
        .route("/api/v1/topics/merge", post(merge_topics))
        .route("/api/v1/topics/merge-suggestions", post(merge_suggestions))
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

    crate::routes::sync::broadcast_reload(&state, user_id);
    Ok(Json(serde_json::json!({
        "topic": topic,
        "summary": summary.trim(),
        "updated_at": row.get::<DateTime<Utc>, _>("updated_at"),
        "fragments": rows.len(),
    })))
}

/// 将后续 AI 打标产生的主题别名归一化为已有规范主题
pub async fn canonical_topic(state: &AppState, user_id: Uuid, topic: &str) -> String {
    let trimmed = topic.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let alias = trimmed.to_lowercase();
    sqlx::query_scalar::<_, String>(
        "SELECT canonical FROM topic_aliases WHERE user_id = $1 AND alias = $2",
    )
    .bind(user_id)
    .bind(&alias)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| trimmed.to_string())
}

/// AI 主题聚类建议：返回当前主题里明显同义/可合并的主题对
async fn merge_suggestions(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let llm_arc = state.llm_for(user_id).await;
    let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) else {
        return Err(AppError::BadRequest("未配置对话模型，无法生成主题合并建议".into()));
    };
    let rows = sqlx::query(
        "SELECT topic, count(*)::bigint AS n FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND topic IS NOT NULL AND btrim(topic) <> ''
         GROUP BY topic
         ORDER BY n DESC, topic ASC
         LIMIT 80",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    let topics: Vec<(String, i64)> = rows
        .iter()
        .map(|r| (r.get::<String, _>("topic"), r.get::<i64, _>("n")))
        .collect();
    if topics.len() < 2 {
        return Ok(Json(serde_json::json!({ "merges": [] })));
    }
    let merges = llm
        .suggest_topic_merges(&topics)
        .await
        .map_err(AppError::Internal)?;
    let list: Vec<serde_json::Value> = merges
        .into_iter()
        .map(|(source, target, reason)| {
            serde_json::json!({ "source": source, "target": target, "reason": reason })
        })
        .collect();
    Ok(Json(serde_json::json!({ "merges": list })))
}

#[derive(Deserialize)]
struct MergeTopicsReq {
    source: String,
    target: String,
}

/// 合并同义/重复主题：把 source 下的碎片全部改归到 target，并记录别名与清理旧综述缓存
async fn merge_topics(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<MergeTopicsReq>,
) -> AppResult<Json<serde_json::Value>> {
    let source = req.source.trim().trim_start_matches('#').trim().to_string();
    let target = req.target.trim().trim_start_matches('#').trim().to_string();
    if source.is_empty() || target.is_empty() {
        return Err(AppError::BadRequest("源主题和目标主题不能为空".into()));
    }
    let mut tx = state.pool.begin().await?;
    // 如果目标本身已经是某个主题的别名，规范到它的最终主题
    let resolved_target: Option<String> = sqlx::query_scalar(
        "SELECT canonical FROM topic_aliases WHERE user_id = $1 AND alias = $2",
    )
    .bind(user_id)
    .bind(target.to_lowercase())
    .fetch_optional(&mut *tx)
    .await?;
    let target = resolved_target.unwrap_or(target);
    if source.eq_ignore_ascii_case(&target) {
        return Err(AppError::BadRequest("不能合并到同一个主题".into()));
    }
    let moved = sqlx::query(
        "UPDATE fragments SET topic = $1, updated_at = now()
         WHERE user_id = $2 AND topic = $3",
    )
    .bind(&target)
    .bind(user_id)
    .bind(&source)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if moved == 0 {
        return Err(AppError::BadRequest("源主题下没有可合并的碎片".into()));
    }
    sqlx::query("DELETE FROM topic_summaries WHERE user_id = $1 AND (topic = $2 OR topic = $3)")
        .bind(user_id)
        .bind(&source)
        .bind(&target)
        .execute(&mut *tx)
        .await?;
    let alias = source.to_lowercase();
    sqlx::query(
        "INSERT INTO topic_aliases (user_id, alias, canonical) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, alias) DO UPDATE SET canonical = EXCLUDED.canonical",
    )
    .bind(user_id)
    .bind(&alias)
    .bind(&target)
    .execute(&mut *tx)
    .await?;
    // 旧别名若曾指向 source，一并改指向 target
    sqlx::query(
        "UPDATE topic_aliases SET canonical = $1
         WHERE user_id = $2 AND lower(canonical) = lower($3)",
    )
    .bind(&target)
    .bind(user_id)
    .bind(&source)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    tracing::info!(
        "[主题] 合并 user={} source={} target={} moved={}",
        user_id,
        source,
        target,
        moved
    );
    crate::routes::sync::broadcast_reload(&state, user_id);
    Ok(Json(serde_json::json!({
        "ok": true,
        "source": source,
        "target": target,
        "moved": moved,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_topic_input_trims_hash() {
        let source = " #Rust 学习 ".trim().trim_start_matches('#').trim();
        assert_eq!(source, "Rust 学习");
    }
}
