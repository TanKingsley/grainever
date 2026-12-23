use axum::extract::{Path, Query, State};
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Months, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::{AppState, SyncEvent};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/calendars", get(list_calendars).post(create_calendar))
        .route(
            "/api/v1/calendars/{id}",
            patch(update_calendar).delete(delete_calendar),
        )
        .route("/api/v1/events", get(list_events).post(create_event))
        .route(
            "/api/v1/events/{id}",
            patch(update_event).delete(delete_event),
        )
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Calendar {
    id: Uuid,
    user_id: Uuid,
    name: String,
    color: String,
    sort_order: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct CalendarEvent {
    id: Uuid,
    user_id: Uuid,
    calendar_id: Uuid,
    title: String,
    description: String,
    location: String,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
    all_day: bool,
    recurrence: String,
    recurrence_until: Option<NaiveDate>,
    reminder_minutes: i32,
    source_fragment_id: Option<Uuid>,
    color: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct EventOccurrence {
    id: Uuid,
    calendar_id: Uuid,
    title: String,
    description: String,
    location: String,
    /// 本次 occurrence 的实际开始 / 结束时间
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
    /// 重复事件的基准开始 / 结束时间
    base_start_at: DateTime<Utc>,
    base_end_at: DateTime<Utc>,
    all_day: bool,
    recurrence: String,
    recurrence_until: Option<NaiveDate>,
    reminder_minutes: i32,
    source_fragment_id: Option<Uuid>,
    color: Option<String>,
    is_recurring: bool,
    occurrence_start: DateTime<Utc>,
    occurrence_end: DateTime<Utc>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

fn occurrence_of(ev: &CalendarEvent, start: DateTime<Utc>, end: DateTime<Utc>, recurring: bool) -> EventOccurrence {
    EventOccurrence {
        id: ev.id,
        calendar_id: ev.calendar_id,
        title: ev.title.clone(),
        description: ev.description.clone(),
        location: ev.location.clone(),
        start_at: start,
        end_at: end,
        base_start_at: ev.start_at,
        base_end_at: ev.end_at,
        all_day: ev.all_day,
        recurrence: ev.recurrence.clone(),
        recurrence_until: ev.recurrence_until,
        reminder_minutes: ev.reminder_minutes,
        source_fragment_id: ev.source_fragment_id,
        color: ev.color.clone(),
        is_recurring: recurring,
        occurrence_start: start,
        occurrence_end: end,
        created_at: ev.created_at,
        updated_at: ev.updated_at,
    }
}

fn next_occurrence_start(cur: DateTime<Utc>, recurrence: &str) -> Option<DateTime<Utc>> {
    match recurrence {
        "daily" => cur.checked_add_signed(Duration::days(1)),
        "weekly" => cur.checked_add_signed(Duration::days(7)),
        "biweekly" => cur.checked_add_signed(Duration::days(14)),
        "monthly" => cur.checked_add_months(Months::new(1)),
        _ => None,
    }
}

fn expand_event(ev: &CalendarEvent, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<EventOccurrence> {
    let mut out = Vec::new();
    if ev.recurrence.is_empty() {
        if ev.start_at < to && ev.end_at > from {
            out.push(occurrence_of(ev, ev.start_at, ev.end_at, false));
        }
        return out;
    }
    let duration = ev.end_at - ev.start_at;
    let duration = if duration.num_seconds() < 0 { Duration::zero() } else { duration };
    let mut cur = ev.start_at;
    for _ in 0..4000 {
        if cur >= to {
            break;
        }
        if let Some(until) = ev.recurrence_until {
            if cur.date_naive() > until {
                break;
            }
        }
        let end = cur + duration;
        if cur < to && end > from {
            out.push(occurrence_of(ev, cur, end, true));
        }
        match next_occurrence_start(cur, &ev.recurrence) {
            Some(next) if next > cur => cur = next,
            _ => break,
        }
    }
    out
}

fn broadcast_calendar(state: &AppState, user_id: Uuid, action: &str, id: Option<Uuid>) {
    let payload = json!({
        "type": "calendar_event",
        "action": action,
        "id": id,
    })
    .to_string();
    let _ = state.tx.send(SyncEvent { user_id, payload });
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

async fn ensure_default_calendar(state: &AppState, user_id: Uuid) -> AppResult<Vec<Calendar>> {
    let mut rows = sqlx::query_as::<_, Calendar>(
        "SELECT * FROM calendars WHERE user_id = $1 ORDER BY sort_order ASC, created_at ASC",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    if rows.is_empty() {
        let created = sqlx::query_as::<_, Calendar>(
            "INSERT INTO calendars (user_id, name, color, sort_order)
             VALUES ($1, '默认日历', '#2F6B5F', 0) RETURNING *",
        )
        .bind(user_id)
        .fetch_one(&state.pool)
        .await?;
        rows.push(created);
    }
    Ok(rows)
}

async fn list_calendars(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<Vec<Calendar>>> {
    Ok(Json(ensure_default_calendar(&state, user_id).await?))
}

#[derive(Deserialize)]
struct CalendarInput {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    sort_order: Option<i32>,
}

async fn create_calendar(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<CalendarInput>,
) -> AppResult<Json<Calendar>> {
    let name = body.name.unwrap_or_else(|| "新日历".into()).trim().to_string();
    if name.is_empty() || name.chars().count() > 32 {
        return Err(AppError::BadRequest("日历名称需为 1-32 个字符".into()));
    }
    let color = validate_color(body.color.as_deref().unwrap_or("#2F6B5F"));
    let next_order: i32 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM calendars WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    let order = body.sort_order.unwrap_or(next_order);
    let cal = sqlx::query_as::<_, Calendar>(
        "INSERT INTO calendars (user_id, name, color, sort_order)
         VALUES ($1, $2, $3, $4) RETURNING *",
    )
    .bind(user_id)
    .bind(&name)
    .bind(&color)
    .bind(order)
    .fetch_one(&state.pool)
    .await?;
    broadcast_calendar(&state, user_id, "reload", None);
    Ok(Json(cal))
}

async fn update_calendar(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<CalendarInput>,
) -> AppResult<Json<Calendar>> {
    let cur = sqlx::query_as::<_, Calendar>(
        "SELECT * FROM calendars WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let name = match body.name {
        Some(n) => {
            let t = n.trim().to_string();
            if t.is_empty() || t.chars().count() > 32 {
                return Err(AppError::BadRequest("日历名称需为 1-32 个字符".into()));
            }
            t
        }
        None => cur.name,
    };
    let color = match body.color {
        Some(c) => validate_color(&c),
        None => cur.color,
    };
    let order = body.sort_order.unwrap_or(cur.sort_order);
    let updated = sqlx::query_as::<_, Calendar>(
        "UPDATE calendars SET name = $1, color = $2, sort_order = $3, updated_at = now()
         WHERE id = $4 AND user_id = $5 RETURNING *",
    )
    .bind(&name)
    .bind(&color)
    .bind(order)
    .bind(id)
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    broadcast_calendar(&state, user_id, "reload", None);
    Ok(Json(updated))
}

async fn delete_calendar(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM calendars WHERE user_id = $1")
        .bind(user_id)
        .fetch_one(&state.pool)
        .await?;
    if count <= 1 {
        return Err(AppError::BadRequest("至少需要保留一个日历".into()));
    }
    let res = sqlx::query("DELETE FROM calendars WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    broadcast_calendar(&state, user_id, "reload", None);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct EventListQuery {
    from: String,
    to: String,
}

async fn list_events(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Query(q): Query<EventListQuery>,
) -> AppResult<Json<Vec<EventOccurrence>>> {
    let from = DateTime::parse_from_rfc3339(&q.from)
        .map_err(|_| AppError::BadRequest("from 时间格式无效".into()))?
        .with_timezone(&Utc);
    let to = DateTime::parse_from_rfc3339(&q.to)
        .map_err(|_| AppError::BadRequest("to 时间格式无效".into()))?
        .with_timezone(&Utc);
    if to <= from {
        return Err(AppError::BadRequest("to 必须晚于 from".into()));
    }
    if (to - from) > Duration::days(400) {
        return Err(AppError::BadRequest("查询范围不能超过 400 天".into()));
    }
    let rows = sqlx::query_as::<_, CalendarEvent>(
        "SELECT * FROM calendar_events
         WHERE user_id = $1 AND start_at < $2
         ORDER BY start_at ASC",
    )
    .bind(user_id)
    .bind(to)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for ev in &rows {
        out.extend(expand_event(ev, from, to));
    }
    out.sort_by(|a, b| a.start_at.cmp(&b.start_at).then_with(|| a.title.cmp(&b.title)));
    Ok(Json(out))
}

#[derive(Deserialize)]
struct EventInput {
    #[serde(default)]
    calendar_id: Option<Uuid>,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    location: String,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
    #[serde(default)]
    all_day: bool,
    #[serde(default)]
    recurrence: String,
    #[serde(default)]
    recurrence_until: Option<NaiveDate>,
    #[serde(default)]
    reminder_minutes: Option<i32>,
    #[serde(default)]
    source_fragment_id: Option<Uuid>,
    #[serde(default)]
    color: Option<String>,
}

fn normalize_event_color(color: Option<&str>) -> Option<String> {
    color
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(validate_color)
}

fn validate_event_fields(
    title: &str,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
    recurrence: &str,
    reminder: i32,
) -> AppResult<(String, String, i32)> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::BadRequest("日程标题不能为空".into()));
    }
    if title.chars().count() > 200 {
        return Err(AppError::BadRequest("日程标题不能超过 200 字符".into()));
    }
    if end_at < start_at {
        return Err(AppError::BadRequest("结束时间不能早于开始时间".into()));
    }
    let recurrence = recurrence.trim().to_lowercase();
    if !["", "daily", "weekly", "biweekly", "monthly"].contains(&recurrence.as_str()) {
        return Err(AppError::BadRequest("不支持的重复规则".into()));
    }
    Ok((title, recurrence, reminder.clamp(0, 10080)))
}

async fn ensure_calendar_owned(state: &AppState, user_id: Uuid, calendar_id: Uuid) -> AppResult<()> {
    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM calendars WHERE id = $1 AND user_id = $2",
    )
    .bind(calendar_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_none() {
        return Err(AppError::BadRequest("日历不存在".into()));
    }
    Ok(())
}

async fn create_event(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<EventInput>,
) -> AppResult<Json<CalendarEvent>> {
    let calendar_id = if let Some(cid) = body.calendar_id {
        ensure_calendar_owned(&state, user_id, cid).await?;
        cid
    } else {
        let cals = ensure_default_calendar(&state, user_id).await?;
        cals[0].id
    };
    let reminder = body.reminder_minutes.unwrap_or(5);
    let (title, recurrence, reminder) = validate_event_fields(
        &body.title,
        body.start_at,
        body.end_at,
        &body.recurrence,
        reminder,
    )?;
    let color = normalize_event_color(body.color.as_deref());
    let ev = sqlx::query_as::<_, CalendarEvent>(
        "INSERT INTO calendar_events
            (user_id, calendar_id, title, description, location, start_at, end_at, all_day,
             recurrence, recurrence_until, reminder_minutes, source_fragment_id, color)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *",
    )
    .bind(user_id)
    .bind(calendar_id)
    .bind(&title)
    .bind(body.description.trim())
    .bind(body.location.trim())
    .bind(body.start_at)
    .bind(body.end_at)
    .bind(body.all_day)
    .bind(&recurrence)
    .bind(body.recurrence_until)
    .bind(reminder)
    .bind(body.source_fragment_id)
    .bind(color)
    .fetch_one(&state.pool)
    .await?;
    broadcast_calendar(&state, user_id, "upsert", Some(ev.id));
    Ok(Json(ev))
}

async fn update_event(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<EventInput>,
) -> AppResult<Json<CalendarEvent>> {
    let cur = sqlx::query_as::<_, CalendarEvent>(
        "SELECT * FROM calendar_events WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let calendar_id = body.calendar_id.unwrap_or(cur.calendar_id);
    ensure_calendar_owned(&state, user_id, calendar_id).await?;
    let reminder = body.reminder_minutes.unwrap_or(cur.reminder_minutes);
    let (title, recurrence, reminder) = validate_event_fields(
        &body.title,
        body.start_at,
        body.end_at,
        &body.recurrence,
        reminder,
    )?;
    let color = normalize_event_color(body.color.as_deref());
    let ev = sqlx::query_as::<_, CalendarEvent>(
        "UPDATE calendar_events SET
            calendar_id = $1,
            title = $2,
            description = $3,
            location = $4,
            start_at = $5,
            end_at = $6,
            all_day = $7,
            recurrence = $8,
            recurrence_until = $9,
            reminder_minutes = $10,
            source_fragment_id = COALESCE($11, source_fragment_id),
            color = $12,
            updated_at = now()
         WHERE id = $13 AND user_id = $14
         RETURNING *",
    )
    .bind(calendar_id)
    .bind(&title)
    .bind(body.description.trim())
    .bind(body.location.trim())
    .bind(body.start_at)
    .bind(body.end_at)
    .bind(body.all_day)
    .bind(&recurrence)
    .bind(body.recurrence_until)
    .bind(reminder)
    .bind(body.source_fragment_id)
    .bind(color)
    .bind(id)
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    broadcast_calendar(&state, user_id, "upsert", Some(ev.id));
    Ok(Json(ev))
}

async fn delete_event(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let res = sqlx::query("DELETE FROM calendar_events WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    broadcast_calendar(&state, user_id, "delete", Some(id));
    Ok(Json(json!({ "ok": true })))
}
