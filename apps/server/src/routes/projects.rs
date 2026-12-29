use axum::extract::{Path, Query, State};
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;
use sqlx::Row;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// 与输入框行内指令冲突的保留词，项目名不允许使用
pub const RESERVED_PROJECT_NAMES: [&str; 12] = [
    "todo",
    "proj",
    "project",
    "know",
    "knowledge",
    "think",
    "idea",
    "private",
    "privacy",
    "priv",
    "secret",
    "p",
];

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/projects", get(list_projects).post(create_project))
        .route(
            "/api/v1/projects/{id}",
            patch(update_project).delete(delete_project),
        )
        .route("/api/v1/projects/{id}/summary", get(get_project_summary))
        .route(
            "/api/v1/projects/{id}/chat",
            get(list_project_chat).delete(clear_project_chat),
        )
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Project {
    pub id: Uuid,
    pub user_id: Uuid,
    pub name: String,
    pub aliases: Vec<String>,
    pub color: String,
    pub description: String,
    pub archived_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[sqlx(default)]
    pub fragment_count: i64,
}

fn validate_color(color: &str) -> String {
    let c = color.trim();
    if c.starts_with('#')
        && (c.len() == 4 || c.len() == 7)
        && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())
    {
        c.to_string()
    } else {
        "#2F6B5F".to_string()
    }
}

pub fn validate_project_name(name: &str) -> AppResult<String> {
    let t = name.trim();
    if t.is_empty() || t.chars().count() > 32 {
        return Err(AppError::BadRequest("项目名需为 1-32 个字符".into()));
    }
    if t.contains('/') || t.contains('\n') || t.contains('\r') {
        return Err(AppError::BadRequest("项目名不能包含斜杠或换行".into()));
    }
    if t.chars().any(|c| c.is_whitespace()) {
        return Err(AppError::BadRequest("项目名不能包含空格".into()));
    }
    if RESERVED_PROJECT_NAMES.contains(&t.to_lowercase().as_str()) {
        return Err(AppError::BadRequest(
            "项目名不能与系统指令冲突（如 todo / proj / think / private）".into(),
        ));
    }
    Ok(t.to_string())
}

fn normalize_aliases(aliases: &[String], name: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for a in aliases {
        let t = a.trim();
        if t.is_empty() || t.eq_ignore_ascii_case(name) {
            continue;
        }
        if !out.iter().any(|x| x.eq_ignore_ascii_case(t)) {
            out.push(t.chars().take(32).collect());
        }
        if out.len() >= 8 {
            break;
        }
    }
    out
}

#[derive(Deserialize)]
struct ListProjectsQuery {
    include_archived: Option<String>,
}

async fn list_projects(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Query(q): Query<ListProjectsQuery>,
) -> AppResult<Json<Vec<Project>>> {
    let include_archived = matches!(q.include_archived.as_deref(), Some("1") | Some("true"));
    let rows = if include_archived {
        sqlx::query_as::<_, Project>(
            "SELECT p.id, p.user_id, p.name, p.aliases, p.color, p.description,
                    p.archived_at, p.created_at, p.updated_at,
                    (SELECT COUNT(*) FROM fragments f
                     WHERE f.project_id = p.id AND f.deleted_at IS NULL AND f.is_private = FALSE) AS fragment_count
             FROM projects p
             WHERE p.user_id = $1
             ORDER BY (p.archived_at IS NOT NULL) ASC, p.created_at ASC",
        )
        .bind(user_id)
        .fetch_all(&state.pool)
        .await?
    } else {
        sqlx::query_as::<_, Project>(
            "SELECT p.id, p.user_id, p.name, p.aliases, p.color, p.description,
                    p.archived_at, p.created_at, p.updated_at,
                    (SELECT COUNT(*) FROM fragments f
                     WHERE f.project_id = p.id AND f.deleted_at IS NULL AND f.is_private = FALSE) AS fragment_count
             FROM projects p
             WHERE p.user_id = $1 AND p.archived_at IS NULL
             ORDER BY p.created_at ASC",
        )
        .bind(user_id)
        .fetch_all(&state.pool)
        .await?
    };
    Ok(Json(rows))
}

#[derive(Deserialize, Default)]
pub struct ProjectInput {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    aliases: Option<Vec<String>>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    archived: Option<bool>,
}

pub async fn ensure_project_owned(
    state: &AppState,
    user_id: Uuid,
    project_id: Uuid,
) -> AppResult<()> {
    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(project_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_none() {
        return Err(AppError::BadRequest("项目不存在".into()));
    }
    Ok(())
}

/// 用于 `/项目名` 输入：按名称找已有项目，没有则自动创建
pub async fn resolve_or_create_by_name(
    state: &AppState,
    user_id: Uuid,
    raw_name: &str,
) -> AppResult<Uuid> {
    let name = validate_project_name(raw_name)?;
    if let Some((id, archived)) = sqlx::query_as::<_, (Uuid, Option<DateTime<Utc>>)>(
        "SELECT id, archived_at FROM projects
         WHERE user_id = $1 AND lower(name) = lower($2)
         LIMIT 1",
    )
    .bind(user_id)
    .bind(&name)
    .fetch_optional(&state.pool)
    .await?
    {
        if archived.is_some() {
            let _ = sqlx::query(
                "UPDATE projects SET archived_at = NULL, updated_at = now() WHERE id = $1",
            )
            .bind(id)
            .execute(&state.pool)
            .await;
        }
        return Ok(id);
    }
    let created = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO projects (user_id, name)
         VALUES ($1, $2)
         RETURNING id",
    )
    .bind(user_id)
    .bind(&name)
    .fetch_one(&state.pool)
    .await?;
    Ok(created)
}

async fn create_project(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<ProjectInput>,
) -> AppResult<Json<Project>> {
    let name = validate_project_name(body.name.as_deref().unwrap_or(""))?;
    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM projects WHERE user_id = $1 AND lower(name) = lower($2)",
    )
    .bind(user_id)
    .bind(&name)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_some() {
        return Err(AppError::BadRequest(format!("已存在同名项目「{name}」")));
    }
    let aliases = normalize_aliases(body.aliases.as_deref().unwrap_or(&[]), &name);
    let color = validate_color(body.color.as_deref().unwrap_or("#2F6B5F"));
    let description = body
        .description
        .as_deref()
        .unwrap_or("")
        .trim()
        .chars()
        .take(200)
        .collect::<String>();
    let project = sqlx::query_as::<_, Project>(
        "INSERT INTO projects (user_id, name, aliases, color, description)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *",
    )
    .bind(user_id)
    .bind(&name)
    .bind(&aliases)
    .bind(&color)
    .bind(&description)
    .fetch_one(&state.pool)
    .await?;
    crate::routes::sync::broadcast_reload(&state, user_id);
    Ok(Json(project))
}

async fn update_project(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<ProjectInput>,
) -> AppResult<Json<Project>> {
    let cur = sqlx::query_as::<_, Project>(
        "SELECT * FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;

    let name = match body.name {
        Some(n) => validate_project_name(&n)?,
        None => cur.name.clone(),
    };
    if !name.eq_ignore_ascii_case(&cur.name) {
        let dup: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM projects WHERE user_id = $1 AND lower(name) = lower($2) AND id <> $3",
        )
        .bind(user_id)
        .bind(&name)
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
        if dup.is_some() {
            return Err(AppError::BadRequest(format!("已存在同名项目「{name}」")));
        }
    }
    let aliases = match body.aliases {
        Some(a) => normalize_aliases(&a, &name),
        None => cur.aliases,
    };
    let color = match body.color {
        Some(c) => validate_color(&c),
        None => cur.color,
    };
    let description = match body.description {
        Some(d) => d.trim().chars().take(200).collect(),
        None => cur.description,
    };
    let archived_at = match body.archived {
        Some(true) => Some(Utc::now()),
        Some(false) => None,
        None => cur.archived_at,
    };
    let updated = sqlx::query_as::<_, Project>(
        "UPDATE projects SET
            name = $1, aliases = $2, color = $3, description = $4,
            archived_at = $5, updated_at = now()
         WHERE id = $6 AND user_id = $7
         RETURNING *",
    )
    .bind(&name)
    .bind(&aliases)
    .bind(&color)
    .bind(&description)
    .bind(archived_at)
    .bind(id)
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    crate::routes::sync::broadcast_reload(&state, user_id);
    Ok(Json(updated))
}

async fn delete_project(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let res = sqlx::query("DELETE FROM projects WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    crate::routes::sync::broadcast_reload(&state, user_id);
    Ok(Json(serde_json::json!({ "ok": true })))
}


#[derive(Deserialize)]
struct SummaryQuery {
    refresh: Option<String>,
}

#[derive(sqlx::FromRow)]
struct SummaryFragRow {
    content: String,
    summary: Option<String>,
    topic: Option<String>,
    tags: Vec<String>,
    cat: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    done: bool,
    due_at: Option<DateTime<Utc>>,
}

fn short_text(s: &str, max: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() <= max {
        t
    } else {
        let mut out: String = t.chars().take(max).collect();
        out.push('…');
        out
    }
}

fn clean_list(v: &Value, key: &str, max: usize) -> Vec<String> {
    v[key]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .map(|x| short_text(x.trim().trim_start_matches(['-', '·', ' ']), 60))
                .filter(|x| !x.is_empty())
                .take(max)
                .collect()
        })
        .unwrap_or_default()
}

fn normalize_summary(v: &Value) -> Option<Value> {
    let overview = v["overview"]
        .as_str()
        .map(|s| short_text(s.trim(), 160))
        .unwrap_or_default();
    if overview.is_empty() {
        return None;
    }
    Some(json!({
        "generated_by": "llm",
        "overview": overview,
        "progress": clean_list(v, "progress", 4),
        "open_questions": clean_list(v, "open_questions", 3),
        "next_steps": clean_list(v, "next_steps", 3),
    }))
}

fn rule_project_summary(
    project_name: &str,
    rows: &[SummaryFragRow],
) -> Value {
    let total = rows.len();
    let mut topic_counts: HashMap<String, usize> = HashMap::new();
    let mut tag_counts: HashMap<String, usize> = HashMap::new();
    for r in rows {
        if let Some(t) = r.topic.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            *topic_counts.entry(t.to_string()).or_insert(0) += 1;
        }
        for tag in &r.tags {
            if !tag.trim().is_empty() {
                *tag_counts.entry(tag.trim().to_string()).or_insert(0) += 1;
            }
        }
    }
    let mut topics: Vec<(String, usize)> = topic_counts.into_iter().collect();
    topics.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let mut tags: Vec<(String, usize)> = tag_counts.into_iter().collect();
    tags.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let top_topics: Vec<String> = topics.iter().take(3).map(|(t, _)| t.clone()).collect();
    let overview = if total == 0 {
        format!("项目「{project_name}」里还没有记录，先记下第一条想法吧。")
    } else if top_topics.is_empty() {
        format!("项目「{project_name}」目前沉淀了 {total} 条记录。")
    } else {
        format!(
            "项目「{project_name}」目前共 {total} 条记录，最近主要围绕「{}」展开。",
            top_topics.join("」「")
        )
    };

    let mut progress: Vec<String> = topics
        .iter()
        .take(4)
        .map(|(t, n)| format!("围绕「{t}」积累了 {n} 条记录"))
        .collect();
    if progress.is_empty() {
        for r in rows.iter().take(3) {
            let body = r
                .summary
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&r.content);
            let t = short_text(body, 40);
            if !t.is_empty() {
                progress.push(t);
            }
        }
    }

    let mut open_questions: Vec<String> = Vec::new();
    for r in rows.iter().take(20) {
        let body = r.summary.as_deref().unwrap_or(&r.content);
        if body.contains('?') || body.contains('？') || body.contains("待确认") || body.contains("未决") {
            let t = short_text(body, 46);
            if !t.is_empty() && !open_questions.contains(&t) {
                open_questions.push(t);
            }
            if open_questions.len() >= 3 {
                break;
            }
        }
    }

    let mut next_steps: Vec<String> = rows
        .iter()
        .filter(|r| r.cat.as_deref() == Some("todo") && !r.done)
        .take(3)
        .map(|r| {
            let body = r.summary.as_deref().unwrap_or(&r.content);
            format!("推进待办：{}", short_text(body, 34))
        })
        .collect();
    if next_steps.is_empty() {
        if let Some((t, _)) = topics.first() {
            next_steps.push(format!("继续补充「{t}」的结论或下一步想法"));
        } else if total == 0 {
            next_steps.push("先记一条关于这个项目的想法".to_string());
        }
    }

    json!({
        "generated_by": "rule",
        "overview": overview,
        "progress": progress,
        "open_questions": open_questions,
        "next_steps": next_steps,
    })
}

async fn get_project_summary(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<SummaryQuery>,
) -> AppResult<Json<Value>> {
    let proj = sqlx::query_as::<_, (String, Vec<String>, String, Option<Value>, Option<DateTime<Utc>>)>(
        "SELECT name, aliases, description, summary, summary_updated_at
         FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let (name, aliases, description, stored_summary, stored_at) = proj;
    let refresh = matches!(q.refresh.as_deref(), Some("1") | Some("true"));
    let rows = sqlx::query_as::<_, SummaryFragRow>(
        "SELECT content, summary, topic, tags, cat::text AS cat,
                created_at, updated_at, done, due_at
         FROM fragments
         WHERE user_id = $1 AND project_id = $2
           AND deleted_at IS NULL AND is_private = FALSE
         ORDER BY created_at DESC
         LIMIT 120",
    )
    .bind(user_id)
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    let latest_updated = rows.iter().map(|r| r.updated_at).max();

    let stale = match (latest_updated, stored_at) {
        (Some(latest), Some(generated)) => latest > generated,
        (Some(_), None) => true,
        _ => false,
    };

    if !refresh {
        if let (Some(summary), Some(generated_at)) = (stored_summary.clone(), stored_at) {
            return Ok(Json(json!({
                "project_id": id,
                "summary": summary,
                "generated_at": generated_at,
                "stale": stale,
            })));
        }
    }

    let digest = json!({
        "project": {
            "name": name,
            "aliases": aliases,
            "description": description,
        },
        "stats": { "fragments": rows.len() },
        "fragments": rows.iter().take(80).map(|r| json!({
            "date": r.created_at.format("%m-%d").to_string(),
            "cat": r.cat,
            "topic": r.topic,
            "tags": r.tags,
            "text": short_text(r.summary.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&r.content), 140),
            "done": r.done,
            "due": r.due_at.map(|d| d.to_string()),
        })).collect::<Vec<_>>(),
    });
    let digest_text = serde_json::to_string(&digest).unwrap_or_default();

    let mut summary: Option<Value> = None;
    if !rows.is_empty() {
        if let Some(llm) = state
            .llm_for(user_id)
            .await
            .as_deref()
            .filter(|l| l.has_chat())
        {
            match llm.summarize_project(&name, &digest_text).await {
                Ok(v) => {
                    summary = normalize_summary(&v);
                    if summary.is_none() {
                        tracing::warn!("项目摘要模型返回为空，降级为规则版 project={id}");
                    }
                }
                Err(e) => tracing::warn!("项目摘要模型生成失败，降级为规则版 project={id}: {e}"),
            }
        }
    }
    let final_summary = summary.unwrap_or_else(|| rule_project_summary(&name, &rows));

    let generated_at: DateTime<Utc> = sqlx::query_scalar(
        "UPDATE projects SET summary = $1, summary_updated_at = now(), updated_at = updated_at
         WHERE id = $2 AND user_id = $3
         RETURNING summary_updated_at",
    )
    .bind(&final_summary)
    .bind(id)
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "project_id": id,
        "summary": final_summary,
        "generated_at": generated_at,
        "stale": false,
    })))
}


async fn list_project_chat(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    let rows = sqlx::query(
        "SELECT id, role, content, sources, answer_source, created_at
         FROM project_chat_messages
         WHERE user_id = $1 AND project_id = $2
         ORDER BY created_at ASC
         LIMIT 200",
    )
    .bind(user_id)
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    let list: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<Uuid, _>("id"),
                "role": r.get::<String, _>("role"),
                "content": r.get::<String, _>("content"),
                "sources": r.get::<serde_json::Value, _>("sources"),
                "answer_source": r.get::<Option<String>, _>("answer_source"),
                "created_at": r.get::<DateTime<Utc>, _>("created_at"),
            })
        })
        .collect();
    Ok(Json(serde_json::Value::Array(list)))
}

async fn clear_project_chat(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    sqlx::query("DELETE FROM project_chat_messages WHERE user_id = $1 AND project_id = $2")
        .bind(user_id)
        .bind(id)
        .execute(&state.pool)
        .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}
