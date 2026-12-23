use std::collections::HashMap;

use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, TimeZone, Utc, Weekday};
use serde_json::{json, Value};
use sqlx::{FromRow, Row};
use uuid::Uuid;

use crate::state::AppState;

fn local_day_start_utc(date: NaiveDate) -> anyhow::Result<DateTime<Utc>> {
    let start_local = Local
        .from_local_datetime(&date.and_hms_opt(0, 0, 0).unwrap())
        .single()
        .ok_or_else(|| anyhow::anyhow!("无效的日期"))?;
    Ok(start_local.with_timezone(&Utc))
}

#[derive(FromRow)]
struct FragRow {
    id: Uuid,
    cat: Option<String>,
    topic: Option<String>,
    summary: Option<String>,
    content: String,
    due_at: Option<DateTime<Utc>>,
    done: bool,
    created_at: DateTime<Utc>,
}

#[derive(FromRow)]
struct EventRow {
    title: String,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
    all_day: bool,
    recurrence: String,
    recurrence_until: Option<NaiveDate>,
}

fn truncate_chars(s: &str, max: usize) -> String {
    let clean = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= max {
        clean
    } else {
        let mut out: String = clean.chars().take(max).collect();
        out.push('…');
        out
    }
}

fn event_occurs_on(ev: &EventRow, day: NaiveDate) -> bool {
    let start_local = ev.start_at.with_timezone(&Local);
    let start_day = start_local.date_naive();
    if day < start_day {
        return false;
    }
    if let Some(until) = ev.recurrence_until {
        if day > until {
            return false;
        }
    }
    if ev.recurrence.is_empty() {
        let end_day = (ev.end_at - Duration::seconds(1))
            .with_timezone(&Local)
            .date_naive();
        return start_day <= day && day <= end_day;
    }
    match ev.recurrence.as_str() {
        "daily" => true,
        "weekly" => start_day.weekday() == day.weekday(),
        "biweekly" => {
            let days = (day - start_day).num_days();
            days >= 0 && days % 14 == 0
        }
        "monthly" => {
            let next = if day.day() == start_day.day() {
                true
            } else {
                false
            };
            if next {
                true
            } else {
                // 月末截断：开始日期大于当月天数时，在当月最后一天重复
                let last = last_day_of_month(day);
                start_day.day() > last.day() && day.day() == last.day()
            }
        }
        _ => start_day == day,
    }
}

fn last_day_of_month(day: NaiveDate) -> NaiveDate {
    let (y, m) = (day.year(), day.month());
    let next_month = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1)
    }
    .unwrap_or(day);
    next_month - Duration::days(1)
}

fn event_on_day(ev: &EventRow, day: NaiveDate, today: NaiveDate) -> bool {
    if ev.recurrence.is_empty() {
        return event_occurs_on(ev, day);
    }
    // 对重复事件，检查 before today 的每个起始日与 day 是否同规则
    // 直接用简化规则判断 day 是否符合周期
    let start_day = ev.start_at.with_timezone(&Local).date_naive();
    if day < start_day {
        return false;
    }
    if let Some(until) = ev.recurrence_until {
        if day > until {
            return false;
        }
    }
    match ev.recurrence.as_str() {
        "daily" => true,
        "weekly" => start_day.weekday() == day.weekday(),
        "biweekly" => {
            let days = (day - start_day).num_days();
            days >= 0 && days % 14 == 0
        }
        "monthly" => {
            let last = last_day_of_month(day);
            day.day() == start_day.day()
                || (start_day.day() > last.day() && day.day() == last.day())
        }
        _ => {
            let _ = today;
            false
        }
    }
}

fn weekday_cn(d: Weekday) -> &'static str {
    match d {
        Weekday::Mon => "周一",
        Weekday::Tue => "周二",
        Weekday::Wed => "周三",
        Weekday::Thu => "周四",
        Weekday::Fri => "周五",
        Weekday::Sat => "周六",
        Weekday::Sun => "周日",
    }
}

fn build_digest(frags: &[FragRow], events: &[EventRow], todos: &[FragRow], today: NaiveDate) -> Value {
    let fmt_local = |dt: DateTime<Utc>| dt.with_timezone(&Local).format("%m-%d %H:%M").to_string();
    let frag_lines: Vec<Value> = frags
        .iter()
        .filter(|f| f.cat.as_deref() != Some("todo"))
        .take(40)
        .map(|f| {
            let body = f
                .summary
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&f.content);
            json!({
                "date": f.created_at.with_timezone(&Local).format("%m-%d").to_string(),
                "cat": f.cat,
                "topic": f.topic,
                "text": truncate_chars(body, 120),
            })
        })
        .collect();
    let event_lines: Vec<Value> = events
        .iter()
        .filter(|e| {
            let start = e.start_at.with_timezone(&Local).date_naive();
            let in_recent = start >= today - Duration::days(3) && start <= today + Duration::days(1);
            in_recent || (!e.recurrence.is_empty() && event_on_day(e, today, today))
        })
        .take(30)
        .map(|e| {
            let st = e.start_at.with_timezone(&Local);
            json!({
                "date": st.format("%m-%d").to_string(),
                "title": truncate_chars(&e.title, 60),
                "all_day": e.all_day,
                "recurrence": e.recurrence,
                "time": if e.all_day { "全天".to_string() } else { st.format("%H:%M").to_string() },
            })
        })
        .collect();
    let todo_lines: Vec<Value> = todos
        .iter()
        .take(25)
        .map(|t| {
            json!({
                "text": truncate_chars(
                    t.summary.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&t.content),
                    80
                ),
                "due": t.due_at.map(fmt_local),
                "done": t.done,
                "overdue": !t.done && matches!(t.due_at, Some(d) if d.with_timezone(&Local).date_naive() < today),
            })
        })
        .collect();
    let recent_fragments = frags
        .iter()
        .filter(|f| f.cat.as_deref() != Some("todo"))
        .count();
    let today_events = events.iter().filter(|e| event_on_day(e, today, today)).count();
    let recent_events = events
        .iter()
        .filter(|e| {
            let st = e.start_at.with_timezone(&Local).date_naive();
            (st >= today - Duration::days(3) && st <= today) || event_on_day(e, today, today)
        })
        .count();
    let today_todos = todos
        .iter()
        .filter(|t| matches!(t.due_at, Some(d) if d.with_timezone(&Local).date_naive() == today))
        .count();
    let overdue_todos = todos
        .iter()
        .filter(|t| !t.done && matches!(t.due_at, Some(d) if d.with_timezone(&Local).date_naive() < today))
        .count();
    json!({
        "today": today.to_string(),
        "weekday": weekday_cn(today.weekday()),
        "stats": {
            "recent_fragments": recent_fragments,
            "recent_events": recent_events,
            "today_events": today_events,
            "today_todos": today_todos,
            "overdue_todos": overdue_todos,
        },
        "recent_fragments": frag_lines,
        "recent_events": event_lines,
        "todos": todo_lines,
    })
}

fn clean_text(v: &Value, max: usize) -> String {
    v.as_str().map(|s| truncate_chars(s.trim(), max)).unwrap_or_default()
}

fn normalize_llm_content(v: &Value, stats: &Value) -> Option<Value> {
    let overview = clean_text(&v["overview"], 160);
    let warm_message = clean_text(&v["warm_message"], 100);
    let mut followups: Vec<Value> = Vec::new();
    if let Some(arr) = v["followups"].as_array() {
        for item in arr {
            let q = clean_text(&item["question"], 120);
            if q.is_empty() {
                continue;
            }
            followups.push(json!({
                "question": q,
                "hint": clean_text(&item["hint"], 100),
                "topic": clean_text(&item["topic"], 24),
            }));
            if followups.len() >= 4 {
                break;
            }
        }
    }
    let mut tips: Vec<String> = Vec::new();
    if let Some(arr) = v["tips"].as_array() {
        for item in arr {
            let t = clean_text(item, 90);
            if !t.is_empty() && !tips.contains(&t) {
                tips.push(t);
            }
            if tips.len() >= 3 {
                break;
            }
        }
    }
    if overview.is_empty() {
        return None;
    }
    Some(json!({
        "generated_by": "llm",
        "overview": overview,
        "followups": followups,
        "tips": tips,
        "warm_message": warm_message,
        "stats": stats,
    }))
}

fn topic_counts(frags: &[FragRow]) -> Vec<(String, usize)> {
    let mut map: HashMap<String, usize> = HashMap::new();
    for f in frags.iter().filter(|f| f.cat.as_deref() != Some("todo")) {
        if let Some(t) = f.topic.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            *map.entry(t.to_string()).or_insert(0) += 1;
        }
    }
    let mut out: Vec<(String, usize)> = map.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

fn push_followup(followups: &mut Vec<Value>, q: String, hint: String, topic: String) {
    if followups.len() >= 4 {
        return;
    }
    let q = q.trim().to_string();
    if q.is_empty() {
        return;
    }
    if followups.iter().any(|x| x["question"].as_str() == Some(q.as_str())) {
        return;
    }
    if !hint.is_empty()
        && followups.iter().any(|x| x["hint"].as_str() == Some(hint.as_str()))
    {
        return;
    }
    followups.push(json!({ "question": q, "hint": hint, "topic": topic }));
}

fn rule_content(frags: &[FragRow], events: &[EventRow], todos: &[FragRow], today: NaiveDate) -> Value {
    let digest = build_digest(frags, events, todos, today);
    let stats = &digest["stats"];
    let recent_fragments = stats["recent_fragments"].as_u64().unwrap_or(0);
    let recent_events = stats["recent_events"].as_u64().unwrap_or(0);
    let today_events = stats["today_events"].as_u64().unwrap_or(0);
    let today_todos = stats["today_todos"].as_u64().unwrap_or(0);
    let overdue_todos = stats["overdue_todos"].as_u64().unwrap_or(0);

    let topics = topic_counts(frags);
    let topic_names: Vec<String> = topics.iter().take(3).map(|(t, _)| t.clone()).collect();

    let overview = if recent_fragments > 0 {
        let mut s = format!("最近 3 天你记录了 {recent_fragments} 条内容");
        if !topic_names.is_empty() {
            s.push_str(&format!(
                "，主要围绕「{}」",
                topic_names.join("」「")
            ));
        }
        if recent_events > 0 {
            s.push_str(&format!("，日程上有 {recent_events} 项安排"));
        }
        s.push('。');
        s
    } else if recent_events > 0 {
        format!("最近 3 天有 {recent_events} 项日程安排，时间线上还没有新的记录。")
    } else {
        "最近几天还没有新的记录，日历也暂时空着。".to_string()
    };

    let mut followups: Vec<Value> = Vec::new();
    let mut used_topics: Vec<String> = Vec::new();

    // 1) 最近一条非待办记录
    let mut latest_hint = String::new();
    if let Some(f) = frags
        .iter()
        .find(|f| f.cat.as_deref() != Some("todo") && !f.content.trim().is_empty())
    {
        let topic = f.topic.clone().unwrap_or_default();
        let body = f
            .summary
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&f.content);
        let hint = truncate_chars(body, 42);
        let question = if !topic.is_empty() {
            format!("关于「{topic}」，要不要补充一个具体的例子或还没想清楚的问题？")
        } else {
            "回看最近记录的这件事，有没有哪一点值得继续展开？".to_string()
        };
        latest_hint = hint.clone();
        if !topic.is_empty() {
            used_topics.push(topic.clone());
        }
        push_followup(&mut followups, question, hint, topic);
    }

    // 2) 其他出现过的主题，各追问一条
    let topic_templates = [
        "「{topic}」相关的知识点，要不要试着用自己的话总结一下？",
        "最近关于「{topic}」的记录里，哪一点最值得继续深入？",
        "如果要把「{topic}」讲给别人听，你会先讲哪一部分？",
    ];
    for (idx, (topic, _)) in topics.iter().enumerate() {
        if followups.len() >= 4 || used_topics.iter().any(|t| t == topic) {
            continue;
        }
        let hint = frags
            .iter()
            .find(|f| {
                f.cat.as_deref() != Some("todo")
                    && f.topic.as_deref() == Some(topic.as_str())
                    && !f.content.trim().is_empty()
            })
            .map(|f| {
                let body = f
                    .summary
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&f.content);
                truncate_chars(body, 42)
            })
            .unwrap_or_default();
        let tpl = topic_templates[idx % topic_templates.len()].replace("{topic}", topic);
        used_topics.push(topic.clone());
        push_followup(&mut followups, tpl, hint, topic.clone());
    }

    // 3) 如果条目还不够，从其他最近的碎片内容继续追问
    for f in frags
        .iter()
        .filter(|f| f.cat.as_deref() != Some("todo") && !f.content.trim().is_empty())
    {
        if followups.len() >= 4 {
            break;
        }
        let body = f
            .summary
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&f.content);
        let hint = truncate_chars(body, 42);
        if hint.is_empty() || hint == latest_hint {
            continue;
        }
        let topic = f.topic.clone().unwrap_or_default();
        let q = if !topic.is_empty() && !used_topics.iter().any(|t| t == &topic) {
            used_topics.push(topic.clone());
            format!("最近记下的「{hint}」，关于「{topic}」还有什么想补充的？")
        } else {
            format!("回看「{hint}」，这部分现在有什么新的想法或疑问？")
        };
        push_followup(&mut followups, q, hint, topic);
    }

    // 4) 结合今天的日程
    if followups.len() < 4 {
        if let Some(ev) = events.iter().find(|e| event_on_day(e, today, today)) {
            push_followup(
                &mut followups,
                format!(
                    "今天有「{}」，开始前最想推进的一件事是什么？",
                    truncate_chars(&ev.title, 30)
                ),
                String::new(),
                String::new(),
            );
        }
    }

    // 5) 保证至少 2 条温和的引导
    if followups.len() < 2 {
        push_followup(
            &mut followups,
            "今天有什么想记下来的一件小事？".to_string(),
            "哪怕只有一句话，也值得留给之后的自己".to_string(),
            String::new(),
        );
    }
    if followups.len() < 2 {
        push_followup(
            &mut followups,
            "最近有没有什么还没想完、想留到之后再看的念头？".to_string(),
            "可以先把问题记下来，不用急着有答案".to_string(),
            String::new(),
        );
    }
    followups.truncate(4);

    let mut tips: Vec<String> = Vec::new();
    if today_events > 0 {
        tips.push(format!("今天有 {today_events} 项日程安排，记得给自己留一点缓冲。"));
    }
    if today_todos > 0 {
        tips.push(format!("今天有 {today_todos} 条待办，完成一件就记一件。"));
    }
    if overdue_todos > 0 {
        tips.push(format!("有 {overdue_todos} 条待办已过期，可以挑一件最容易的开始。"));
    }
    if tips.is_empty() {
        tips.push("今天没有固定安排，可以从整理一条最近的想法开始。".to_string());
    }
    tips.truncate(3);

    let warm_message = if recent_fragments + recent_events >= 8 {
        "前几天节奏不慢，今天也记得给自己留一点喘息的空间。🌿".to_string()
    } else if recent_fragments == 0 && recent_events == 0 {
        "慢慢来，记录本身就是一种整理。🌱".to_string()
    } else {
        "你正在一点点积累自己的线索，今天按自己的节奏来就好。☀️".to_string()
    };

    json!({
        "generated_by": "rule",
        "overview": overview,
        "followups": followups,
        "tips": tips,
        "warm_message": warm_message,
        "stats": stats,
    })
}

async fn gather(state: &AppState, user_id: Uuid, today: NaiveDate) -> anyhow::Result<(Vec<FragRow>, Vec<EventRow>, Vec<FragRow>)> {
    let start3 = local_day_start_utc(today - Duration::days(3))?;
    let end_today = local_day_start_utc(today + Duration::days(1))?;
    let start_3d_date = today - Duration::days(3);

    let frags = sqlx::query_as::<_, FragRow>(
        "SELECT id, cat::text AS cat, topic, summary, content, due_at, done, created_at
         FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND created_at >= $2 AND created_at < $3
         ORDER BY created_at DESC
         LIMIT 80",
    )
    .bind(user_id)
    .bind(start3)
    .bind(end_today)
    .fetch_all(&state.pool)
    .await?;

    let todos = sqlx::query_as::<_, FragRow>(
        "SELECT id, cat::text AS cat, topic, summary, content, due_at, done, created_at
         FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND cat = 'todo' AND due_at IS NOT NULL
           AND due_at < $2
           AND (done = FALSE OR due_at >= $3)
         ORDER BY due_at ASC
         LIMIT 40",
    )
    .bind(user_id)
    .bind(end_today)
    .bind(start3)
    .fetch_all(&state.pool)
    .await?;

    let events = sqlx::query_as::<_, EventRow>(
        "SELECT title, start_at, end_at, all_day, recurrence, recurrence_until
         FROM calendar_events
         WHERE user_id = $1 AND start_at < $2
           AND (end_at > $3 OR (recurrence <> '' AND (recurrence_until IS NULL OR recurrence_until >= $4)))
         ORDER BY start_at DESC
         LIMIT 60",
    )
    .bind(user_id)
    .bind(end_today)
    .bind(start3)
    .bind(start_3d_date)
    .fetch_all(&state.pool)
    .await?;

    Ok((frags, events, todos))
}

fn sanitize_llm_payload(v: &Value, stats: &Value) -> Option<Value> {
    normalize_llm_content(v, stats)
}

/// 生成某个用户某一天的「今日陪伴」内容，写入/覆盖 daily_briefings
pub async fn generate_for_day(
    state: &AppState,
    user_id: Uuid,
    day: NaiveDate,
    force_llm_fallback: bool,
) -> anyhow::Result<Value> {
    let (frags, events, todos) = gather(state, user_id, day).await?;
    let digest = build_digest(&frags, &events, &todos, day);
    let stats = digest["stats"].clone();

    let mut content: Option<Value> = None;
    if !force_llm_fallback {
        if let Some(llm) = state.llm_for(user_id).await.as_deref().filter(|l| l.has_chat()) {
            let digest_text = serde_json::to_string(&digest).unwrap_or_default();
            match llm.generate_daily_briefing(&digest_text).await {
                Ok(v) => {
                    content = sanitize_llm_payload(&v, &stats);
                    if content.is_none() {
                        tracing::warn!("今日陪伴模型返回内容为空，降级为规则版 user={user_id}");
                    }
                }
                Err(e) => {
                    tracing::warn!("今日陪伴模型生成失败，降级为规则版 user={user_id}: {e}");
                }
            }
        }
    }
    let rule = rule_content(&frags, &events, &todos, day);
    let final_content = match content {
        Some(mut c) => {
            let mut merged = c["followups"].as_array().cloned().unwrap_or_default();
            if merged.len() < 2 {
                if let Some(proposals) = rule["followups"].as_array() {
                    for p in proposals {
                        if merged.len() >= 2 {
                            break;
                        }
                        let q = p["question"].as_str().unwrap_or("");
                        if !q.is_empty()
                            && !merged.iter().any(|x| x["question"].as_str() == Some(q))
                        {
                            merged.push(p.clone());
                        }
                    }
                }
            }
            merged.truncate(4);
            c["followups"] = json!(merged);
            c
        }
        None => rule,
    };

    let row = sqlx::query(
        "INSERT INTO daily_briefings (user_id, day, content, created_at, updated_at)
         VALUES ($1, $2, $3, now(), now())
         ON CONFLICT (user_id, day)
         DO UPDATE SET content = EXCLUDED.content, updated_at = now()
         RETURNING day, content, updated_at",
    )
    .bind(user_id)
    .bind(day)
    .bind(final_content)
    .fetch_one(&state.pool)
    .await?;

    let day_val: NaiveDate = row.get("day");
    let content_val: Value = row.get("content");
    let updated_at: DateTime<Utc> = row.get("updated_at");
    Ok(json!({
        "day": day_val.to_string(),
        "content": content_val,
        "generated_at": updated_at,
    }))
}

pub async fn get_or_generate(
    state: &AppState,
    user_id: Uuid,
    day: NaiveDate,
    refresh: bool,
) -> anyhow::Result<Value> {
    if !refresh {
        if let Some(row) = sqlx::query(
            "SELECT day, content, updated_at FROM daily_briefings WHERE user_id = $1 AND day = $2",
        )
        .bind(user_id)
        .bind(day)
        .fetch_optional(&state.pool)
        .await?
        {
            let day_val: NaiveDate = row.get("day");
            let content_val: Value = row.get("content");
            let updated_at: DateTime<Utc> = row.get("updated_at");
            return Ok(json!({
                "day": day_val.to_string(),
                "content": content_val,
                "generated_at": updated_at,
            }));
        }
    }
    generate_for_day(state, user_id, day, false).await
}
