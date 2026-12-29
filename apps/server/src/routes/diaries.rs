use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, TimeZone, Timelike, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use crate::auth::{require_privacy, CurrentUser};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/diaries", get(list_diaries))
        .route(
            "/api/v1/diaries/{day}",
            get(get_diary).put(save_diary).delete(delete_diary),
        )
        .route("/api/v1/diaries/{day}/generate-draft", post(generate_draft))
        .route("/api/v1/diary-assist", post(diary_assist))
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct DiaryRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub day: NaiveDate,
    pub title: String,
    pub content: String,
    pub mood: String,
    pub tags: Vec<String>,
    pub is_private: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn parse_day(day: &str) -> AppResult<NaiveDate> {
    NaiveDate::parse_from_str(day.trim(), "%Y-%m-%d")
        .map_err(|_| AppError::BadRequest("日期格式应为 YYYY-MM-DD".into()))
}

fn decrypt_row(state: &AppState, row: &mut DiaryRow) {
    // 所有日记标题和正文都加密保存；decrypt_str 对历史明文记录会原样返回
    if !row.title.is_empty() {
        row.title = state.cipher.decrypt_str(&row.title);
    }
    if !row.content.is_empty() {
        row.content = state.cipher.decrypt_str(&row.content);
    }
}

fn local_day_bounds(day: NaiveDate) -> AppResult<(DateTime<Utc>, DateTime<Utc>)> {
    let start_local = Local
        .from_local_datetime(&day.and_hms_opt(0, 0, 0).unwrap())
        .single()
        .ok_or_else(|| AppError::BadRequest("无效日期".into()))?;
    let next = day + Duration::days(1);
    let end_local = Local
        .from_local_datetime(&next.and_hms_opt(0, 0, 0).unwrap())
        .single()
        .ok_or_else(|| AppError::BadRequest("无效日期".into()))?;
    Ok((start_local.with_timezone(&Utc), end_local.with_timezone(&Utc)))
}

#[derive(Deserialize)]
struct DiaryListQuery {
    from: Option<String>,
    to: Option<String>,
}

async fn list_diaries(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Query(q): Query<DiaryListQuery>,
) -> AppResult<Json<Vec<DiaryRow>>> {
    require_privacy(&state, user_id, &headers).await?;
    let today = Local::now().date_naive();
    let from = match q.from.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(s) => parse_day(s)?,
        None => today - Duration::days(60),
    };
    let to = match q.to.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(s) => parse_day(s)?,
        None => today + Duration::days(30),
    };
    let mut rows = sqlx::query_as::<_, DiaryRow>(
        "SELECT * FROM diaries
         WHERE user_id = $1 AND day >= $2 AND day <= $3
         ORDER BY day ASC",
    )
    .bind(user_id)
    .bind(from)
    .bind(to)
    .fetch_all(&state.pool)
    .await?;
    for r in &mut rows {
        decrypt_row(&state, r);
    }
    Ok(Json(rows))
}

async fn get_diary(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Path(day): Path<String>,
) -> AppResult<Json<Option<DiaryRow>>> {
    require_privacy(&state, user_id, &headers).await?;
    let day = parse_day(&day)?;
    let mut row = sqlx::query_as::<_, DiaryRow>(
        "SELECT * FROM diaries WHERE user_id = $1 AND day = $2",
    )
    .bind(user_id)
    .bind(day)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(r) = row.as_mut() {
        decrypt_row(&state, r);
    }
    Ok(Json(row))
}

#[derive(Deserialize, Default)]
struct DiaryInput {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    mood: Option<String>,
    #[serde(default)]
    tags: Option<Vec<String>>,
    #[serde(default)]
    is_private: Option<bool>,
}

async fn save_diary(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Path(day): Path<String>,
    Json(body): Json<DiaryInput>,
) -> AppResult<Json<DiaryRow>> {
    require_privacy(&state, user_id, &headers).await?;
    let day = parse_day(&day)?;
    let mut existing = sqlx::query_as::<_, DiaryRow>(
        "SELECT * FROM diaries WHERE user_id = $1 AND day = $2",
    )
    .bind(user_id)
    .bind(day)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(r) = existing.as_mut() {
        decrypt_row(&state, r);
    }

    let title = body
        .title
        .or_else(|| existing.as_ref().map(|r| r.title.clone()))
        .unwrap_or_default()
        .trim()
        .chars()
        .take(100)
        .collect::<String>();
    let content = body
        .content
        .or_else(|| existing.as_ref().map(|r| r.content.clone()))
        .unwrap_or_default()
        .chars()
        .take(30000)
        .collect::<String>();
    let mood = body
        .mood
        .or_else(|| existing.as_ref().map(|r| r.mood.clone()))
        .unwrap_or_default()
        .trim()
        .chars()
        .take(16)
        .collect::<String>();
    let tags: Vec<String> = body
        .tags
        .or_else(|| existing.as_ref().map(|r| r.tags.clone()))
        .unwrap_or_default()
        .into_iter()
        .map(|t| t.trim().trim_start_matches('#').chars().take(24).collect::<String>())
        .filter(|t| !t.is_empty())
        .take(8)
        .collect();
    // 日记整体属于隐私内容：无论客户端是否传 is_private，都强制加密存储
    let _ = body.is_private;
    let is_private = true;
    let (stored_title, stored_content) = (
        state.cipher.encrypt_str(&title),
        state.cipher.encrypt_str(&content),
    );

    let mut row = sqlx::query_as::<_, DiaryRow>(
        "INSERT INTO diaries (user_id, day, title, content, mood, tags, is_private)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (user_id, day) DO UPDATE SET
            title = EXCLUDED.title,
            content = EXCLUDED.content,
            mood = EXCLUDED.mood,
            tags = EXCLUDED.tags,
            is_private = EXCLUDED.is_private,
            updated_at = now()
         RETURNING *",
    )
    .bind(user_id)
    .bind(day)
    .bind(&stored_title)
    .bind(&stored_content)
    .bind(&mood)
    .bind(&tags)
    .bind(is_private)
    .fetch_one(&state.pool)
    .await?;
    decrypt_row(&state, &mut row);
    crate::routes::sync::broadcast_reload(&state, user_id);
    Ok(Json(row))
}

async fn delete_diary(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Path(day): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    require_privacy(&state, user_id, &headers).await?;
    let day = parse_day(&day)?;
    let res = sqlx::query("DELETE FROM diaries WHERE user_id = $1 AND day = $2")
        .bind(user_id)
        .bind(day)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    crate::routes::sync::broadcast_reload(&state, user_id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn generate_draft(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Path(day): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    require_privacy(&state, user_id, &headers).await?;
    let day = parse_day(&day)?;
    let (start, end) = local_day_bounds(day)?;

    let frag_rows = sqlx::query(
        "SELECT content, summary, topic, tags, cat::text AS cat, created_at
         FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND created_at >= $2 AND created_at < $3
         ORDER BY created_at ASC
         LIMIT 80",
    )
    .bind(user_id)
    .bind(start)
    .bind(end)
    .fetch_all(&state.pool)
    .await?;
    let event_rows = sqlx::query(
        "SELECT title, start_at, end_at, all_day
         FROM calendar_events
         WHERE user_id = $1 AND start_at < $4 AND end_at > $2
         ORDER BY start_at ASC
         LIMIT 40",
    )
    .bind(user_id)
    .bind(start)
    .bind(end)
    .bind(end)
    .fetch_all(&state.pool)
    .await?;
    let due_todo_rows = sqlx::query(
        "SELECT content, summary, done
         FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND cat = 'todo' AND due_at >= $2 AND due_at < $3
         ORDER BY due_at ASC
         LIMIT 30",
    )
    .bind(user_id)
    .bind(start)
    .bind(end)
    .fetch_all(&state.pool)
    .await?;

    let mut lines: Vec<String> = Vec::new();
    for r in &frag_rows {
        let content: String = r.try_get("content").unwrap_or_default();
        let summary: Option<String> = r.try_get("summary").ok().flatten();
        let topic: Option<String> = r.try_get("topic").ok().flatten();
        let created: DateTime<Utc> = r.try_get("created_at").unwrap_or(start);
        let body = summary
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&content);
        let local = created.with_timezone(&Local);
        let mut line = format!(
            "- {} 碎片：{}",
            format!("{:02}:{:02}", local.hour(), local.minute()),
            body.chars().take(160).collect::<String>()
        );
        if let Some(t) = topic.filter(|s| !s.trim().is_empty()) {
            line.push_str(&format!("（主题：{}）", t));
        }
        lines.push(line);
    }
    for r in &event_rows {
        let title: String = r.try_get("title").unwrap_or_default();
        let all_day: bool = r.try_get("all_day").unwrap_or(false);
        let st: DateTime<Utc> = r.try_get("start_at").unwrap_or(start);
        let en: DateTime<Utc> = r.try_get("end_at").unwrap_or(start);
        let sl = st.with_timezone(&Local);
        let el = en.with_timezone(&Local);
        let line = if all_day {
            format!("- 全天日程：{title}")
        } else {
            format!(
                "- 日程 {}–{}：{title}",
                sl.format("%H:%M"),
                el.format("%H:%M")
            )
        };
        lines.push(line);
    }
    for r in &due_todo_rows {
        let content: String = r.try_get("content").unwrap_or_default();
        let summary: Option<String> = r.try_get("summary").ok().flatten();
        let done: bool = r.try_get("done").unwrap_or(false);
        let body = summary
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&content);
        lines.push(format!(
            "- 待办（{}）：{}",
            if done { "已完成" } else { "未完成" },
            body.chars().take(120).collect::<String>()
        ));
    }

    let day_label = format!("{}年{}月{}日", day.year(), day.month(), day.day());
    let context = lines.join("\n");
    let mut generated_by = "rule".to_string();
    let mut content = String::new();
    if !lines.is_empty() {
        if let Some(llm) = state
            .llm_for(user_id)
            .await
            .as_deref()
            .filter(|l| l.has_chat())
        {
            match llm.write_diary_draft(&day_label, &context).await {
                Ok(text) if !text.trim().is_empty() => {
                    content = text.trim().to_string();
                    generated_by = "llm".into();
                }
                Ok(_) => {}
                Err(e) => tracing::warn!("生成日记草稿失败，使用模板: {e}"),
            }
        }
    }
    if content.is_empty() {
        if lines.is_empty() {
            content = "今天没有留下太多记录，不过此刻愿意停下来写几句，本身也是一件值得记住的事。".to_string();
        } else {
            let frag_count = frag_rows.len();
            let event_count = event_rows.len();
            let mut parts: Vec<String> = Vec::new();
            parts.push(format!(
                "今天留下了 {frag_count} 条记录{}。",
                if event_count > 0 {
                    format!("，还有 {event_count} 项日程")
                } else {
                    String::new()
                }
            ));
            for l in lines.iter().take(6) {
                parts.push(l.trim_start_matches("- ").to_string());
            }
            content = parts.join("\n");
        }
    }
    Ok(Json(serde_json::json!({
        "day": day.to_string(),
        "content": content,
        "generated_by": generated_by,
        "context": {
            "fragments": frag_rows.len(),
            "events": event_rows.len(),
            "todos": due_todo_rows.len(),
        }
    })))
}


#[derive(Deserialize)]
struct DiaryAssistReq {
    action: String,
    #[serde(default)]
    day: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    content: Option<String>,
}

async fn diary_assist(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    headers: HeaderMap,
    Json(body): Json<DiaryAssistReq>,
) -> AppResult<Json<serde_json::Value>> {
    require_privacy(&state, user_id, &headers).await?;
    let action = body.action.trim();
    if !["title", "organize", "continue", "question"].contains(&action) {
        return Err(AppError::BadRequest("不支持的日记辅助操作".into()));
    }
    let title = body.title.unwrap_or_default().trim().to_string();
    let content = body.content.unwrap_or_default().trim().to_string();
    if content.is_empty() && title.is_empty() {
        return Err(AppError::BadRequest("先写一点内容再让我帮忙".into()));
    }
    let day = body
        .day
        .as_deref()
        .and_then(|d| parse_day(d).ok());
    let day_label = match day {
        Some(d) => format!("{}年{}月{}日", d.year(), d.month(), d.day()),
        None => format!("{}年{}月{}日", Local::now().year(), Local::now().month(), Local::now().day()),
    };
    let llm_arc = state.llm_for(user_id).await;
    if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) {
        match llm.diary_assist(action, &day_label, &title, &content).await {
            Ok(v) => {
                tracing::info!("[日记辅助] action={action} 完成");
                return Ok(Json(v));
            }
            Err(e) => tracing::warn!("[日记辅助] 模型调用失败，使用兜底: {e}"),
        }
    }
    // 无模型 / 调用失败时兜底
    let base = content
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or(&title)
        .trim()
        .chars()
        .take(12)
        .collect::<String>();
    let base = if base.is_empty() { "今天".to_string() } else { base };
    let out = match action {
        "title" => serde_json::json!({
            "options": [
                base.clone(),
                format!("{base} · 随记"),
                format!("{}月{}日的小记", Local::now().month(), Local::now().day()),
            ]
        }),
        "organize" => serde_json::json!({ "text": content }),
        "continue" => serde_json::json!({ "text": "写到这里，也想把此刻的心情再留一会儿。" }),
        _ => serde_json::json!({ "text": "今天最想记住的是哪一个瞬间？" }),
    };
    Ok(Json(out))
}
