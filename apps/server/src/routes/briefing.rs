use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Local, NaiveDate};
use serde::Deserialize;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/v1/briefing/daily", get(get_daily_briefing))
}

#[derive(Deserialize)]
struct BriefingQuery {
    date: Option<String>,
    refresh: Option<String>,
}

async fn get_daily_briefing(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Query(q): Query<BriefingQuery>,
) -> AppResult<Json<serde_json::Value>> {
    let day = match q.date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => NaiveDate::parse_from_str(s, "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest("date 格式应为 YYYY-MM-DD".into()))?,
        None => Local::now().date_naive(),
    };
    let refresh = matches!(q.refresh.as_deref(), Some("1") | Some("true"));
    let result = crate::briefing::get_or_generate(&state, user_id, day, refresh)
        .await
        .map_err(AppError::Internal)?;
    Ok(Json(result))
}
