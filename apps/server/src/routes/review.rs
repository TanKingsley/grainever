use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use std::collections::{HashMap, HashSet};

use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Utc, Weekday};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Row};
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/review/daily", get(daily_review))
        .route("/api/v1/review/{id}/feedback", post(review_feedback))
        .route("/api/v1/fragments/{id}/open", post(record_open))
}

#[derive(FromRow, Clone)]
struct Candidate {
    id: Uuid,
    cat: Option<String>,
    topic: Option<String>,
    summary: Option<String>,
    content: String,
    entities: Vec<String>,
    tags: Vec<String>,
    created_at: chrono::DateTime<Utc>,
    opened_count: i32,
    review_count: i32,
}

fn item_json(c: &Candidate, pos: i32, feedback: Option<&str>) -> serde_json::Value {
    json!({
        "id": c.id,
        "cat": c.cat,
        "topic": c.topic,
        "summary": c.summary,
        "content": c.content,
        "entities": c.entities,
        "tags": c.tags,
        "created_at": c.created_at,
        "position": pos,
        "feedback": feedback,
        "carried_over": c.review_count > 0,
    })
}

/// 简单稳定的伪随机权重（同一天同一用户结果固定）
fn tie_hash(user_id: Uuid, frag_id: Uuid, day: NaiveDate) -> u64 {
    let mut h = Sha256::new();
    h.update(user_id.as_bytes());
    h.update(frag_id.as_bytes());
    h.update(day.to_string().as_bytes());
    let out = h.finalize();
    u64::from_be_bytes([out[0], out[1], out[2], out[3], out[4], out[5], out[6], out[7]])
}

fn score(c: &Candidate) -> i64 {
    let mut s = 0i64;
    // 被 AI 提取了核心实体：更高价值
    if !c.entities.is_empty() {
        s += 30;
    }
    // 从未被点击过的内容优先重温
    if c.opened_count == 0 {
        s += 30;
    }
    // 知识比随想更值得回看
    if c.cat.as_deref() == Some("know") {
        s += 10;
    }
    // 沉淀越久越值得再见
    let age_days = (Utc::now() - c.created_at).num_days().max(0);
    s += (age_days / 14).min(3) * 8;
    // 已被重温过的降权，避免反复刷同一条
    s -= (c.review_count as i64) * 15;
    s
}

async fn fetch_items_for_day(
    state: &AppState,
    user_id: Uuid,
    day: NaiveDate,
) -> AppResult<Vec<serde_json::Value>> {
    let rows = sqlx::query(
        "SELECT dr.position, dr.feedback, dr.payload, f.id, f.cat::text AS cat, f.topic, f.summary, f.content,
                f.entities, f.tags, f.created_at, f.opened_count, f.review_count
         FROM daily_reviews dr
         JOIN fragments f ON f.id = dr.fragment_id
         WHERE dr.user_id = $1 AND dr.day = $2 AND f.deleted_at IS NULL AND f.is_private = FALSE
         ORDER BY dr.position ASC",
    )
    .bind(user_id)
    .bind(day)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let c = Candidate {
                id: r.get("id"),
                cat: r.get("cat"),
                topic: r.get("topic"),
                summary: r.get("summary"),
                content: r.get("content"),
                entities: r.get("entities"),
                tags: r.get("tags"),
                created_at: r.get("created_at"),
                opened_count: r.get("opened_count"),
                review_count: r.get("review_count"),
            };
            let mut j = item_json(
                &c,
                r.get("position"),
                r.get::<Option<String>, _>("feedback").as_deref(),
            );
            if let Some(obj) = j.as_object_mut() {
                obj.insert("review".into(), r.get("payload"));
            }
            j
        })
        .collect())
}

fn clamp_chars(s: &str, max: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max {
        t.to_string()
    } else {
        t.chars().take(max).collect::<String>() + "…"
    }
}

/// 校验并规范化模型输出的重温结构化结果，只保留候选列表中真实存在的 id
fn normalize_curation(v: &serde_json::Value, valid: &HashSet<Uuid>) -> Vec<(Uuid, serde_json::Value)> {
    let mut out: Vec<(Uuid, serde_json::Value)> = Vec::new();
    let mut seen: HashSet<Uuid> = HashSet::new();
    let Some(arr) = v.get("items").and_then(|x| x.as_array()) else {
        return out;
    };
    for item in arr {
        let Some(id) = item
            .get("id")
            .and_then(|x| x.as_str())
            .and_then(|s| Uuid::parse_str(s).ok())
        else {
            continue;
        };
        if !valid.contains(&id) || !seen.insert(id) {
            continue;
        }
        let title = clamp_chars(item.get("title").and_then(|x| x.as_str()).unwrap_or(""), 30);
        let summary = clamp_chars(item.get("summary").and_then(|x| x.as_str()).unwrap_or(""), 180);
        if title.is_empty() && summary.is_empty() {
            continue;
        }
        let points: Vec<String> = item
            .get("points")
            .and_then(|x| x.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|p| p.as_str())
                    .map(|p| clamp_chars(p.trim_start_matches(['-', '·', ' ']), 80))
                    .filter(|p| !p.is_empty())
                    .take(3)
                    .collect()
            })
            .unwrap_or_default();
        let reason = clamp_chars(item.get("reason").and_then(|x| x.as_str()).unwrap_or(""), 60);
        let questions: Vec<String> = item
            .get("questions")
            .and_then(|x| x.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|q| q.as_str())
                    .map(|q| clamp_chars(q.trim_start_matches(['-', '·', ' ']), 120))
                    .filter(|q| !q.is_empty())
                    .take(3)
                    .collect()
            })
            .unwrap_or_default();
        let importance = item
            .get("importance")
            .and_then(|x| x.as_i64())
            .unwrap_or(3)
            .clamp(1, 5);
        out.push((
            id,
            json!({
                "title": title,
                "summary": summary,
                "points": points,
                "reason": reason,
                "importance": importance,
                "questions": questions,
                "source": "llm",
            }),
        ));
        if out.len() >= 3 {
            break;
        }
    }
    out
}

fn rule_payload(c: &Candidate) -> serde_json::Value {
    let base = c
        .summary
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| c.content.clone());
    let title = c
        .topic
        .clone()
        .filter(|s| !s.trim().is_empty())
        .map(|t| clamp_chars(&format!("#{t}"), 24))
        .unwrap_or_else(|| clamp_chars(&base, 18));
    let points: Vec<String> = if !c.entities.is_empty() {
        c.entities.iter().take(3).map(|e| clamp_chars(e, 40)).collect()
    } else {
        c.tags.iter().take(3).map(|t| clamp_chars(t, 40)).collect()
    };
    let mut reasons: Vec<&str> = Vec::new();
    if !c.entities.is_empty() {
        reasons.push("含核心实体");
    }
    if c.opened_count == 0 {
        reasons.push("尚未回看");
    }
    if c.cat.as_deref() == Some("know") {
        reasons.push("知识沉淀");
    }
    let importance = 3 + (c.entities.is_empty() as i64 == 0) as i64 + (c.opened_count == 0) as i64;
    json!({
        "title": title,
        "summary": clamp_chars(&base, 90),
        "points": points,
        "reason": reasons.join(" · "),
        "importance": importance.clamp(1, 5),
        "questions": [
            "这条内容现在还能用在什么地方？",
            "如果重新整理一次，你会保留哪个要点？",
        ],
        "source": "rule",
    })
}

/// 指定本地日期对应的 UTC 起止范围（按服务器本地时区，与日报统计口径一致）
fn local_day_bounds_utc(day: NaiveDate) -> (chrono::DateTime<Utc>, chrono::DateTime<Utc>) {
    let start_naive = day.and_hms_opt(0, 0, 0).unwrap();
    let end_naive = (day + Duration::days(1)).and_hms_opt(0, 0, 0).unwrap();
    let to_utc = |n: chrono::NaiveDateTime| {
        Local
            .from_local_datetime(&n)
            .single()
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or_else(|| Utc.from_utc_datetime(&n))
    };
    (to_utc(start_naive), to_utc(end_naive))
}

/// 为指定日期挑选并缓存 1–3 条重温精选（同一天已有记录则直接返回）
/// 只从目标日期当天新增的「知识 / 随想」中挑选，不会混入今天或其他日期的碎片。
pub async fn pick_for_day(
    state: &AppState,
    user_id: Uuid,
    day: NaiveDate,
) -> AppResult<Vec<serde_json::Value>> {
    let existing = fetch_items_for_day(state, user_id, day).await?;
    if !existing.is_empty() {
        return Ok(existing);
    }

    // 周一生成时（目标日期是周日）改为回顾上一整周（周一至周日）；
    // 其他日期只取目标日期（昨天）本地自然日内创建的碎片。
    let weekly = day.weekday() == Weekday::Sun;
    let range_start = if weekly {
        day - Duration::days(6)
    } else {
        day
    };
    let range_end = day;
    let (day_start, _) = local_day_bounds_utc(range_start);
    let (_, day_end_exclusive) = local_day_bounds_utc(range_end);
    let day_end = day_end_exclusive;
    let period_kind = if weekly { "weekly" } else { "daily" };
    let period_label = if weekly {
        format!(
            "上周回顾（{} 至 {}，周一至周日）",
            range_start.format("%m.%d"),
            range_end.format("%m.%d")
        )
    } else {
        format!("昨日回顾（{}）", day.format("%m.%d"))
    };
    // 7 天内展示过的先排除；池子不够时再放宽
    let recent_cutoff = day - Duration::days(7);
    let candidates: Vec<Candidate> = sqlx::query_as(
        "SELECT id, cat::text AS cat, topic, summary, content, entities, tags, created_at,
                opened_count, review_count
         FROM fragments f
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND cat IN ('know', 'think')
           AND created_at >= $3 AND created_at < $4
           AND review_state = 'active'
           AND (next_review_at IS NULL OR next_review_at <= now())
           AND NOT EXISTS (
               SELECT 1 FROM daily_reviews dr
               WHERE dr.user_id = f.user_id AND dr.fragment_id = f.id AND dr.day >= $2
           )",
    )
    .bind(user_id)
    .bind(recent_cutoff)
    .bind(day_start)
    .bind(day_end)
    .fetch_all(&state.pool)
    .await?;

    let mut picked: Vec<Candidate> = candidates;
    if picked.len() < 3 {
        let more: Vec<Candidate> = sqlx::query_as(
            "SELECT id, cat::text AS cat, topic, summary, content, entities, tags, created_at,
                    opened_count, review_count
             FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
               AND cat IN ('know', 'think')
               AND created_at >= $2 AND created_at < $3
               AND review_state = 'active'
               AND (next_review_at IS NULL OR next_review_at <= now())",
        )
        .bind(user_id)
        .bind(day_start)
        .bind(day_end)
        .fetch_all(&state.pool)
        .await?;
        for c in more {
            if !picked.iter().any(|x| x.id == c.id) {
                picked.push(c);
            }
        }
    }

    picked.sort_by(|a, b| {
        let sa = score(a);
        let sb = score(b);
        sb.cmp(&sa)
            .then_with(|| tie_hash(user_id, b.id, day).cmp(&tie_hash(user_id, a.id, day)))
    });

    // 到期间隔重温：此前点过「留着 / 值得再想」的碎片到 next_review_at 后重新进入候选池。
    // 不再受 created_at 必须等于目标日期限制，否则 7 天延后永远不会触发。
    let due: Vec<Candidate> = sqlx::query_as(
        "SELECT id, cat::text AS cat, topic, summary, content, entities, tags, created_at,
                opened_count, review_count
         FROM fragments f
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND cat IN ('know', 'think')
           AND review_state = 'active'
           AND next_review_at IS NOT NULL AND next_review_at <= now()
           AND NOT EXISTS (
               SELECT 1 FROM daily_reviews dr
               WHERE dr.user_id = f.user_id AND dr.fragment_id = f.id AND dr.day >= $2
           )
         ORDER BY next_review_at ASC, review_count ASC, created_at ASC
         LIMIT 6",
    )
    .bind(user_id)
    .bind(recent_cutoff)
    .fetch_all(&state.pool)
    .await?;
    let due_ids: HashSet<Uuid> = due.iter().map(|c| c.id).collect();

    // 到期回顾优先占位，再补入目标日期的新增候选；总候选上限 12 条
    let mut combined: Vec<Candidate> = Vec::new();
    let mut seen_ids: HashSet<Uuid> = HashSet::new();
    for c in due {
        if seen_ids.insert(c.id) {
            combined.push(c);
        }
    }
    for c in picked {
        if combined.len() >= 12 {
            break;
        }
        if seen_ids.insert(c.id) {
            combined.push(c);
        }
    }
    let picked = combined;
    if picked.is_empty() {
        return Ok(Vec::new());
    }
    let by_id: HashMap<Uuid, Candidate> = picked.iter().cloned().map(|c| (c.id, c)).collect();
    let valid_ids: HashSet<Uuid> = by_id.keys().copied().collect();

    let mut selected: Vec<(Candidate, serde_json::Value)> = Vec::new();
    let llm_arc = state.llm_for(user_id).await;
    if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) {
        let feedback_rows = sqlx::query(
            "SELECT feedback, COUNT(*) AS cnt FROM daily_reviews
             WHERE user_id = $1 AND feedback IS NOT NULL AND day >= $2
             GROUP BY feedback",
        )
        .bind(user_id)
        .bind(day - Duration::days(14))
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
        let (mut mastered_cnt, mut later_cnt, mut worth_cnt) = (0i64, 0i64, 0i64);
        for r in feedback_rows {
            let action: String = r.get("feedback");
            let cnt: i64 = r.get("cnt");
            match action.as_str() {
                "mastered" => mastered_cnt += cnt,
                "later" => later_cnt += cnt,
                "worth" => worth_cnt += cnt,
                _ => {}
            }
        }
        let feedback_context = format!(
            "用户近 14 天重温反馈：已掌握 {} 条（已掌握内容直接从候选池排除，不要再推荐已掌握内容的重复观点），留着延后 {} 条，值得再想 {} 条。{}",
            mastered_cnt,
            later_cnt,
            worth_cnt,
            if later_cnt >= 2 {
                "用户多次选择稍后再看，尽量挑选更容易切入、价值更明确的内容。"
            } else {
                ""
            }
        );
        let candidates_json: Vec<serde_json::Value> = picked
            .iter()
            .map(|c| {
                let age_days = (Utc::now() - c.created_at).num_days().max(0);
                json!({
                    "id": c.id,
                    "cat": c.cat,
                    "topic": c.topic,
                    "summary": c.summary,
                    "content": clamp_chars(&c.content, 400),
                    "entities": c.entities,
                    "tags": c.tags,
                    "age_days": age_days,
                    "opened_count": c.opened_count,
                    "review_count": c.review_count,
                    "carried_over": due_ids.contains(&c.id),
                })
            })
            .collect();
        let payload = serde_json::to_string(&candidates_json).unwrap_or_default();
        match llm.curate_review(&period_label, &payload, &feedback_context).await {
            Ok(v) => {
                for (id, curated) in normalize_curation(&v, &valid_ids) {
                    if let Some(c) = by_id.get(&id) {
                        selected.push((c.clone(), curated));
                    }
                }
            }
            Err(e) => tracing::warn!("[重温] 模型策展失败，回退规则排序: {e}"),
        }
    }
    let source = if selected.is_empty() {
        "rule"
    } else {
        "llm"
    };
    if selected.is_empty() {
        for c in picked.iter().take(3) {
            selected.push((c.clone(), rule_payload(c)));
        }
    }

    let mut items = Vec::new();
    for (idx, (c, payload)) in selected.iter().enumerate() {
        let pos = idx as i32;
        sqlx::query(
            "INSERT INTO daily_reviews (user_id, day, fragment_id, position, payload, period_kind, range_start, range_end)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (user_id, day, fragment_id) DO UPDATE
             SET payload = EXCLUDED.payload, period_kind = EXCLUDED.period_kind,
                 range_start = EXCLUDED.range_start, range_end = EXCLUDED.range_end",
        )
        .bind(user_id)
        .bind(day)
        .bind(c.id)
        .bind(pos)
        .bind(payload)
        .bind(period_kind)
        .bind(range_start)
        .bind(range_end)
        .execute(&state.pool)
        .await?;
        let mut j = item_json(c, pos, None);
        if let Some(obj) = j.as_object_mut() {
            obj.insert("review".into(), payload.clone());
        }
        items.push(j);
    }
    tracing::info!(
        "[重温] 选出 {} 条 user={} day={} 周期={}({}~{}) 来源={}",
        items.len(),
        user_id,
        day,
        period_kind,
        range_start,
        range_end,
        source
    );
    Ok(items)
}

/// 定时任务调用：为指定用户生成某日的重温精选，返回条数
pub async fn generate_for_day(
    state: &AppState,
    user_id: Uuid,
    day: NaiveDate,
) -> anyhow::Result<usize> {
    let items = pick_for_day(state, user_id, day)
        .await
        .map_err(|e| anyhow::anyhow!(e.to_string()))?;
    Ok(items.len())
}

/// 读取昨天已生成的「昨日重温」（由定时任务生成，不在打开页面时即时选品）；
/// 如果昨天还没生成或昨天没有可重温内容，返回空，不拿更早的旧重温冒充“昨日”。
async fn daily_review(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let target_day = Local::now().date_naive() - Duration::days(1);
    let exists: Option<NaiveDate> = sqlx::query_scalar(
        "SELECT day FROM daily_reviews WHERE user_id = $1 AND day = $2 LIMIT 1",
    )
    .bind(user_id)
    .bind(target_day)
    .fetch_optional(&state.pool)
    .await?;
    let Some(day) = exists else {
        return Ok(Json(json!({
            "day": null,
            "period_kind": "daily",
            "range_start": null,
            "range_end": null,
            "items": []
        })));
    };
    let meta = sqlx::query(
        "SELECT period_kind, range_start, range_end FROM daily_reviews
         WHERE user_id = $1 AND day = $2 ORDER BY position ASC LIMIT 1",
    )
    .bind(user_id)
    .bind(day)
    .fetch_optional(&state.pool)
    .await?;
    let (period_kind, range_start, range_end): (String, Option<NaiveDate>, Option<NaiveDate>) =
        match meta {
            Some(r) => (
                r.get::<String, _>("period_kind"),
                r.get::<Option<NaiveDate>, _>("range_start"),
                r.get::<Option<NaiveDate>, _>("range_end"),
            ),
            None => ("daily".into(), None, None),
        };
    let items = fetch_items_for_day(&state, user_id, day).await?;
    Ok(Json(json!({
        "day": day.to_string(),
        "period_kind": period_kind,
        "range_start": range_start.map(|d| d.to_string()),
        "range_end": range_end.map(|d| d.to_string()),
        "items": items
    })))
}

#[derive(Deserialize)]
struct FeedbackReq {
    action: String,
}

async fn review_feedback(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
    Json(req): Json<FeedbackReq>,
) -> AppResult<Json<serde_json::Value>> {
    let action = req.action.as_str();
    let exists = sqlx::query(
        "SELECT 1 FROM fragments WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?
    .is_some();
    if !exists {
        return Err(AppError::NotFound);
    }
    match action {
        "later" => {
            sqlx::query(
                "UPDATE fragments
                 SET review_count = review_count + 1,
                     last_reviewed_at = now(),
                     next_review_at = now() + interval '7 days'
                 WHERE id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user_id)
            .execute(&state.pool)
            .await?;
        }
        "worth" => {
            // 「值得再想」：保留在间隔重温池，14 天后再次到期回看
            sqlx::query(
                "UPDATE fragments
                 SET review_count = review_count + 1,
                     last_reviewed_at = now(),
                     next_review_at = now() + interval '14 days'
                 WHERE id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user_id)
            .execute(&state.pool)
            .await?;
        }
        "mastered" => {
            sqlx::query(
                "UPDATE fragments
                 SET review_state = 'mastered',
                     review_count = review_count + 1,
                     last_reviewed_at = now(),
                     next_review_at = NULL
                 WHERE id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user_id)
            .execute(&state.pool)
            .await?;
        }
        _ => return Err(AppError::BadRequest("action 需要 later、worth 或 mastered".into())),
    }
    let day: Option<NaiveDate> = sqlx::query_scalar(
        "SELECT max(day) FROM daily_reviews WHERE user_id = $1 AND fragment_id = $2",
    )
    .bind(user_id)
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    if let Some(day) = day {
        let _ = sqlx::query(
            "UPDATE daily_reviews SET feedback = $1
             WHERE user_id = $2 AND fragment_id = $3 AND day = $4",
        )
        .bind(action)
        .bind(user_id)
        .bind(id)
        .bind(day)
        .execute(&state.pool)
        .await;
    }

    tracing::info!("[重温] feedback user={user_id} fragment={id} action={action}");
    Ok(Json(json!({ "ok": true, "action": action })))
}

/// 记录一次「打开/点击」行为（目前用于搜索命中点击，影响重温权重）
async fn record_open(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    sqlx::query(
        "UPDATE fragments
         SET opened_count = opened_count + 1, last_opened_at = now()
         WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(user_id)
    .execute(&state.pool)
    .await?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candy(cat: &str, entities: Vec<String>, opened: i32, days_old: i64) -> Candidate {
        Candidate {
            id: Uuid::new_v4(),
            cat: Some(cat.to_string()),
            topic: None,
            summary: None,
            content: "x".into(),
            entities,
            tags: vec![],
            created_at: Utc::now() - Duration::days(days_old),
            opened_count: opened,
            review_count: 0,
        }
    }

    #[test]
    fn normalize_curation_filters_unknown_ids() {
        let id = Uuid::new_v4();
        let valid: HashSet<Uuid> = [id].into_iter().collect();
        let v = json!({
            "items": [
                {"id": "00000000-0000-0000-0000-000000000000", "title": "bad", "summary": "x"},
                {"id": id, "title": "好标题", "summary": "好摘要", "points": ["a", "b", "c", "d"], "reason": "价值高", "importance": 9, "questions": ["q1", "q2"]},
                {"id": id, "title": "重复", "summary": "y"}
            ]
        });
        let out = normalize_curation(&v, &valid);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0, id);
        assert_eq!(out[0].1["title"], "好标题");
        assert_eq!(out[0].1["importance"], 5);
        assert_eq!(out[0].1["points"].as_array().unwrap().len(), 3);
        assert_eq!(out[0].1["source"], "llm");
        assert!(out[0].1["questions"].is_array());
    }

    #[test]
    fn entity_and_unopened_rank_higher() {
        let a = candy("know", vec!["项目A".into()], 0, 20);
        let b = candy("know", vec![], 5, 1);
        assert!(score(&a) > score(&b));
        let c = candy("think", vec![], 0, 20);
        assert!(score(&a) > score(&c));
    }
}
