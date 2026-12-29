use axum::extract::{Path, Query, State};
use axum::response::Html;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::models::Fragment;
use crate::state::AppState;
use crate::weekly;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/ask", post(ask))
        .route("/api/v1/eval/retrieval", post(eval_retrieval))
        .route("/api/v1/ai/status", get(ai_status))
        .route("/api/v1/embeddings/backfill", post(backfill_embeddings))
        .route("/api/v1/weekly/generate", post(generate_weekly))
        .route("/api/v1/weekly/reports", get(list_weekly_reports))
        .route("/api/v1/reports", get(list_reports))
        .route("/api/v1/reports/generate", post(generate_report))
}

/// 从自然语言问题里提取检索关键词：去掉常见问句虚词后按空白切分
fn extract_terms(q: &str) -> Vec<String> {
    let mut s = q.to_string();
    for w in [
        "上周", "上个月", "上星期", "这个月", "今天", "昨天", "最近", "之前", "前几天", "我说过",
        "说过", "关于", "什么", "哪些", "有哪些", "有没有", "那篇", "这个", "一下", "帮我", "找找",
        "找", "回忆", "记得", "的", "了", "吗", "呢", "？", "?", "，", ",", "。", "「", "」", "\"",
    ] {
        s = s.replace(w, " ");
    }
    let mut terms: Vec<String> = s
        .split_whitespace()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    if terms.is_empty() && !q.trim().is_empty() {
        terms.push(q.trim().to_string());
    }
    terms.sort_by_key(|t| std::cmp::Reverse(t.chars().count()));
    terms.dedup();
    terms.truncate(6);
    terms
}

async fn keyword_search(
    state: &AppState,
    user_id: Uuid,
    terms: &[String],
    limit: i64,
) -> AppResult<Vec<Fragment>> {
    if terms.is_empty() {
        return Ok(vec![]);
    }
    let mut rows: Vec<Fragment> = vec![];
    for term in terms {
        let hits = sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
               AND (content % $2 OR content ILIKE '%' || $2 || '%'
                    OR COALESCE(topic, '') ILIKE '%' || $2 || '%'
                    OR EXISTS (SELECT 1 FROM unnest(tags) tag WHERE tag ILIKE '%' || $2 || '%'))
             ORDER BY similarity(content, $2) DESC, created_at DESC
             LIMIT $3",
        )
        .bind(user_id)
        .bind(term)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?;
        for h in hits {
            if !rows.iter().any(|x| x.id == h.id) {
                rows.push(h);
            }
        }
    }
    rows.truncate(limit as usize);
    Ok(rows)
}

fn cosine(a: &[f64], b: &[f64]) -> f64 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut na = 0.0;
    let mut nb = 0.0;
    for i in 0..a.len() {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if na == 0.0 || nb == 0.0 {
        return 0.0;
    }
    dot / (na.sqrt() * nb.sqrt())
}

/// 语义召回：返回按相似度排序的碎片；未配置 embedding 模型时返回 None
async fn semantic_search(
    state: &AppState,
    user_id: Uuid,
    query: &str,
    limit: i64,
) -> AppResult<Option<Vec<Fragment>>> {
    let llm_arc = state.llm_for(user_id).await;
    let Some(llm) = llm_arc.as_deref().filter(|l| l.has_embed()) else {
        return Ok(None);
    };
    let qvec = match llm.embed(&[query.to_string()]).await {
        Ok(mut v) if !v.is_empty() => v.remove(0),
        Ok(_) => return Ok(None),
        Err(e) => {
            tracing::warn!("查询向量化失败: {e}");
            return Ok(None);
        }
    };
    let qv: Vec<f64> = qvec.iter().map(|x| *x as f64).collect();

    let rows = sqlx::query(
        "SELECT e.fragment_id, e.vec FROM embeddings e
         JOIN fragments f ON f.id = e.fragment_id
         WHERE f.user_id = $1 AND f.deleted_at IS NULL AND f.is_private = FALSE",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;

    let mut scored: Vec<(Uuid, f64)> = rows
        .into_iter()
        .filter_map(|r| {
            let id: Uuid = r.get("fragment_id");
            let vec: Vec<f64> = r.get("vec");
            let score = cosine(&qv, &vec);
            if score > 0.32 {
                Some((id, score))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(limit as usize);
    let ids: Vec<Uuid> = scored.iter().map(|(id, _)| *id).collect();
    if ids.is_empty() {
        return Ok(Some(vec![]));
    }
    let frags = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE user_id = $1 AND id = ANY($2) AND deleted_at IS NULL AND is_private = FALSE",
    )
    .bind(user_id)
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let ordered: Vec<Fragment> = ids
        .iter()
        .filter_map(|id| frags.iter().find(|f| f.id == *id).cloned())
        .collect();
    Ok(Some(ordered))
}

/// 倒数排名融合（RRF）：把关键词与语义两路候选按排名融合，并叠加轻微时效 / 精确主题标签加权
fn rrf_fuse(
    keyword: Vec<Fragment>,
    semantic: Vec<Fragment>,
    limit: usize,
    terms: &[String],
) -> Vec<Fragment> {
    use std::collections::HashMap;
    const K: f64 = 60.0;
    let mut scores: HashMap<Uuid, f64> = HashMap::new();
    let mut by_id: HashMap<Uuid, Fragment> = HashMap::new();
    for (rank, f) in keyword.into_iter().enumerate() {
        *scores.entry(f.id).or_insert(0.0) += 1.0 / (K + rank as f64 + 1.0);
        by_id.entry(f.id).or_insert(f);
    }
    for (rank, f) in semantic.into_iter().enumerate() {
        *scores.entry(f.id).or_insert(0.0) += 1.0 / (K + rank as f64 + 1.0);
        by_id.entry(f.id).or_insert(f);
    }
    let now = Utc::now();
    for (id, f) in &by_id {
        let Some(score) = scores.get_mut(id) else {
            continue;
        };
        let age_days = (now - f.created_at).num_seconds().max(0) as f64 / 86400.0;
        *score += 0.002 * (1.0 / (1.0 + age_days / 30.0));
        let topic_l = f.topic.as_deref().unwrap_or("").to_lowercase();
        let tags_l: Vec<String> = f.tags.iter().map(|t| t.to_lowercase()).collect();
        if terms.iter().any(|t| {
            let tl = t.to_lowercase();
            !tl.is_empty() && (topic_l.contains(&tl) || tags_l.iter().any(|tag| tag.contains(&tl)))
        }) {
            *score += 0.004;
        }
    }
    let mut items: Vec<(Uuid, f64)> = scores.into_iter().collect();
    items.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                let ta = by_id.get(&a.0).map(|f| f.created_at);
                let tb = by_id.get(&b.0).map(|f| f.created_at);
                tb.cmp(&ta)
            })
    });
    items.truncate(limit);
    items
        .into_iter()
        .filter_map(|(id, _)| by_id.remove(&id))
        .collect()
}

/// 混合检索：关键词 + 语义各自召回，再经 RRF 融合排序
async fn search_hybrid(
    state: &AppState,
    user_id: Uuid,
    terms: &[String],
    query: &str,
    limit: i64,
) -> AppResult<(Vec<Fragment>, bool)> {
    let limit_usize = limit.clamp(1, 50) as usize;
    let keyword = keyword_search(state, user_id, terms, (limit * 2).max(limit)).await?;
    let semantic_opt = semantic_search(state, user_id, query, 20).await?;
    let semantic_used = semantic_opt.is_some();
    let semantic = semantic_opt.unwrap_or_default();
    let fused = rrf_fuse(keyword, semantic, limit_usize, terms);
    Ok((fused, semantic_used))
}

#[derive(Deserialize)]
struct AskReq {
    q: String,
    limit: Option<i64>,
    #[serde(default)]
    project_id: Option<Uuid>,
}

#[derive(Serialize)]
struct AskResp {
    answer: String,
    answer_source: String,
    semantic: bool,
    terms: Vec<String>,
    hits: Vec<Fragment>,
    memories_used: usize,
    projects: Vec<serde_json::Value>,
    events: Vec<serde_json::Value>,
}

async fn ask(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<AskReq>,
) -> AppResult<Json<AskResp>> {
    let started = std::time::Instant::now();
    let q = req.q.trim().to_string();
    if q.is_empty() {
        return Err(AppError::BadRequest("q 不能为空".into()));
    }
    if let Some(project_id) = req.project_id {
        return ask_project(&state, user_id, project_id, &q).await;
    }
    let limit = req.limit.unwrap_or(20).clamp(1, 50);
    let terms = extract_terms(&q);

    let (hits, semantic) =
        search_hybrid(&state, user_id, &terms, &q, limit).await?;

    let memories: Vec<String> = sqlx::query_scalar(
        "SELECT content FROM memories WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 12",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let memories_used = memories.len();

    let mut answer_source = "template".to_string();
    let mut answer = String::new();
    let llm_arc = state.llm_for(user_id).await;
    if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) {
        let snippets: Vec<String> = hits
            .iter()
            .take(8)
            .map(|f| {
                let s = &f.content;
                s.chars().take(180).collect::<String>()
            })
            .collect();
        if !snippets.is_empty() || !memories.is_empty() {
            match llm.answer(&q, &snippets, &memories).await {
                Ok(a) if !a.trim().is_empty() => {
                    answer = a;
                    answer_source = "llm".into();
                }
                Ok(_) => {}
                Err(e) => tracing::warn!("检索问答 LLM 失败，使用模板回答: {e}"),
            }
        }
    }

    if answer.is_empty() {
        if hits.is_empty() {
            answer = format!("没有找到与「{q}」相关的碎片。换个说法试试，或先去捕捉一条。");
        } else {
            let cats: Vec<String> = {
                let mut seen = Vec::new();
                for h in &hits {
                    if let Some(c) = h.cat {
                        let l = c.label().to_string();
                        if !seen.contains(&l) {
                            seen.push(l);
                        }
                    }
                }
                seen
            };
            answer = format!(
                "找到 {} 条与「{}」相关的碎片{}，条数来源：{}。命中的原文都在下方，AI 只做归纳、不改写你的话。",
                hits.len(),
                q,
                if cats.is_empty() { String::new() } else { format!("，涉及 {}", cats.join("、")) },
                if semantic { "关键词 + 语义" } else { "关键词" }
            );
        }
    }

    let projects = search_projects(&state, user_id, &q).await;
    let events = search_events(&state, user_id, &q).await;
    tracing::info!(
        "[问答] q=「{}」 关键词={:?} 命中={} 项目={} 日程={} 语义={} 记忆={} 回答来源={} 耗时={}ms",
        q,
        terms,
        hits.len(),
        projects.len(),
        events.len(),
        semantic,
        memories_used,
        answer_source,
        started.elapsed().as_millis()
    );
    Ok(Json(AskResp {
        answer,
        answer_source,
        semantic,
        terms,
        hits,
        memories_used,
        projects,
        events,
    }))
}

#[derive(Deserialize)]
struct EvalSearchReq {
    q: String,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
}

/// 检索评测接口：同一问题按 keyword / vector / hybrid 三种方式返回排序结果，供离线评测脚本计算指标
async fn eval_retrieval(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<EvalSearchReq>,
) -> AppResult<Json<serde_json::Value>> {
    let q = req.q.trim().to_string();
    if q.is_empty() {
        return Err(AppError::BadRequest("q 不能为空".into()));
    }
    let mode = req.mode.as_deref().unwrap_or("hybrid").trim().to_lowercase();
    let limit = req.limit.unwrap_or(10).clamp(1, 50);
    let terms = extract_terms(&q);
    let started = std::time::Instant::now();
    let hits: Vec<Fragment> = match mode.as_str() {
        "keyword" => keyword_search(&state, user_id, &terms, limit).await?,
        "vector" => semantic_search(&state, user_id, &q, limit)
            .await?
            .ok_or_else(|| AppError::BadRequest("未配置 Embedding 模型".into()))?,
        "hybrid" => search_hybrid(&state, user_id, &terms, &q, limit).await?.0,
        _ => {
            return Err(AppError::BadRequest(
                "mode 需要 keyword / vector / hybrid".into(),
            ))
        }
    };
    Ok(Json(serde_json::json!({
        "mode": mode,
        "q": q,
        "terms": terms,
        "latency_ms": started.elapsed().as_millis(),
        "hits": hits.into_iter().map(|f| serde_json::json!({
            "id": f.id,
            "cat": f.cat,
            "topic": f.topic,
            "summary": f.summary,
            "content": f.content.chars().take(160).collect::<String>(),
            "created_at": f.created_at,
        })).collect::<Vec<_>>(),
    })))
}

async fn search_projects(
    state: &AppState,
    user_id: Uuid,
    q: &str,
) -> Vec<serde_json::Value> {
    let pattern = format!("%{}%", q.trim());
    let rows = sqlx::query(
        "SELECT p.id, p.name, p.color, p.description, p.aliases,
                (SELECT count(*) FROM fragments f
                 WHERE f.project_id = p.id AND f.user_id = p.user_id
                   AND f.deleted_at IS NULL AND f.is_private = FALSE) AS fragment_count
         FROM projects p
         WHERE p.user_id = $1 AND p.archived_at IS NULL
           AND (p.name ILIKE $2 OR p.description ILIKE $2
                OR EXISTS (SELECT 1 FROM unnest(p.aliases) a WHERE a ILIKE $2))
         ORDER BY p.updated_at DESC
         LIMIT 8",
    )
    .bind(user_id)
    .bind(&pattern)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    rows.into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "name": r.get::<String, _>("name"),
                "color": r.get::<String, _>("color"),
                "description": r.get::<String, _>("description"),
                "aliases": r.get::<Vec<String>, _>("aliases"),
                "fragment_count": r.get::<i64, _>("fragment_count"),
            })
        })
        .collect()
}

async fn search_events(
    state: &AppState,
    user_id: Uuid,
    q: &str,
) -> Vec<serde_json::Value> {
    let pattern = format!("%{}%", q.trim());
    let rows = sqlx::query(
        "SELECT id, calendar_id, title, description, location, start_at, end_at, all_day
         FROM calendar_events
         WHERE user_id = $1
           AND (title ILIKE $2 OR description ILIKE $2 OR location ILIKE $2)
         ORDER BY start_at DESC
         LIMIT 8",
    )
    .bind(user_id)
    .bind(&pattern)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    rows.into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "calendar_id": r.get::<Uuid, _>("calendar_id"),
                "title": r.get::<String, _>("title"),
                "description": r.get::<String, _>("description"),
                "location": r.get::<String, _>("location"),
                "start_at": r.get::<DateTime<Utc>, _>("start_at"),
                "end_at": r.get::<DateTime<Utc>, _>("end_at"),
                "all_day": r.get::<bool, _>("all_day"),
            })
        })
        .collect()
}

async fn ask_project(
    state: &AppState,
    user_id: Uuid,
    project_id: Uuid,
    q: &str,
) -> AppResult<Json<AskResp>> {
    let project_name: Option<String> = sqlx::query_scalar(
        "SELECT name FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(project_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some(project_name) = project_name else {
        return Err(AppError::NotFound);
    };
    let hits = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments
         WHERE user_id = $1 AND project_id = $2
           AND deleted_at IS NULL AND is_private = FALSE
         ORDER BY created_at DESC
         LIMIT 80",
    )
    .bind(user_id)
    .bind(project_id)
    .fetch_all(&state.pool)
    .await?;

    let context = hits
        .iter()
        .enumerate()
        .take(50)
        .map(|(i, f)| {
            let body = f
                .summary
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&f.content);
            let text: String = body.chars().take(260).collect();
            let mut meta = Vec::new();
            if let Some(t) = f.topic.as_deref().filter(|s| !s.trim().is_empty()) {
                meta.push(format!("#{t}"));
            }
            if f.cat == Some(crate::models::Category::Todo) {
                meta.push(if f.done { "待办·已完成".to_string() } else { "待办·未完成".to_string() });
            }
            if !f.tags.is_empty() {
                meta.push(f.tags.join(" "));
            }
            format!(
                "[{}] {} {} {}",
                i + 1,
                f.created_at.format("%m-%d"),
                meta.join(" "),
                text
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    let mut answer_source = "template".to_string();
    let mut answer = String::new();
    if !hits.is_empty() {
        let llm_arc = state.llm_for(user_id).await;
        if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) {
            match llm.answer_project(&project_name, q, &context).await {
                Ok(a) if !a.trim().is_empty() => {
                    answer = a;
                    answer_source = "llm".into();
                }
                Ok(_) => {}
                Err(e) => tracing::warn!("项目问答 LLM 失败，使用模板回答: {e}"),
            }
        }
    }
    if answer.is_empty() {
        if hits.is_empty() {
            answer = format!("项目「{project_name}」里还没有可用的非私密碎片，先记一条再问我吧。");
        } else {
            let mut topics: Vec<(String, usize)> = Vec::new();
            for f in &hits {
                if let Some(t) = f.topic.as_deref().filter(|s| !s.trim().is_empty()) {
                    if let Some(entry) = topics.iter_mut().find(|(x, _)| x == t) {
                        entry.1 += 1;
                    } else {
                        topics.push((t.to_string(), 1));
                    }
                }
            }
            topics.sort_by(|a, b| b.1.cmp(&a.1));
            let top: Vec<String> = topics.iter().take(3).map(|(t, _)| format!("「{t}」")).collect();
            answer = format!(
                "项目「{project_name}」目前有 {} 条非私密碎片{}。可以在项目设置里配置对话模型后，直接向项目提问来做总结和梳理。",
                hits.len(),
                if top.is_empty() { String::new() } else { format!("，主要涉及{}", top.join("、")) }
            );
        }
    }
    tracing::info!(
        "[项目问答] project={project_name} q=「{q}」碎片={} 来源={}",
        hits.len(),
        answer_source
    );
    let source_snapshot: Vec<serde_json::Value> = hits
        .iter()
        .take(8)
        .map(|f| {
            serde_json::json!({
                "id": f.id,
                "content": f.content,
                "summary": f.summary,
                "topic": f.topic,
                "cat": f.cat,
                "created_at": f.created_at,
            })
        })
        .collect();
    let _ = sqlx::query(
        "INSERT INTO project_chat_messages (user_id, project_id, role, content)
         VALUES ($1, $2, 'user', $3)",
    )
    .bind(user_id)
    .bind(project_id)
    .bind(q)
    .execute(&state.pool)
    .await;
    let _ = sqlx::query(
        "INSERT INTO project_chat_messages (user_id, project_id, role, content, sources, answer_source)
         VALUES ($1, $2, 'assistant', $3, $4, $5)",
    )
    .bind(user_id)
    .bind(project_id)
    .bind(&answer)
    .bind(serde_json::Value::Array(source_snapshot))
    .bind(&answer_source)
    .execute(&state.pool)
    .await;
    Ok(Json(AskResp {
        answer,
        answer_source,
        semantic: false,
        terms: vec![],
        hits: hits.into_iter().take(8).collect(),
        memories_used: 0,
        projects: vec![],
        events: vec![],
    }))
}

async fn ai_status(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> Json<serde_json::Value> {
    let llm = state.llm_for(user_id).await;
    let llm = llm.as_deref();
    Json(serde_json::json!({
        "llm": llm.map(|l| l.has_chat()).unwrap_or(false),
        "embedding": llm.map(|l| l.has_embed()).unwrap_or(false),
        "asr": llm.map(|l| l.has_asr()).unwrap_or(false),
        "vision": llm.map(|l| l.has_vision()).unwrap_or(false),
        "storage": state.storage.is_some(),
    }))
}

/// 给一条碎片生成并保存向量（新建碎片后异步调用；失败只记录日志）
pub async fn ensure_embedding(state: &AppState, fragment: &Fragment) -> anyhow::Result<()> {
    if fragment.is_private {
        return Ok(());
    }
    let llm_arc = state.llm_for(fragment.user_id).await;
    let Some(llm) = llm_arc.as_deref().filter(|l| l.has_embed()) else {
        return Ok(());
    };
    let text = format!(
        "{} {} {}",
        fragment.topic.clone().unwrap_or_default(),
        fragment.content,
        fragment.tags.join(" ")
    );
    let vecs = llm.embed(&[text]).await?;
    let Some(v) = vecs.into_iter().next() else {
        return Ok(());
    };
    let vec: Vec<f64> = v.iter().map(|x| *x as f64).collect();
    let model = llm.embed_model_name().to_string();
    sqlx::query(
        "INSERT INTO embeddings (fragment_id, model, dim, vec) VALUES ($1, $2, $3, $4)
         ON CONFLICT (fragment_id) DO UPDATE SET model = EXCLUDED.model, dim = EXCLUDED.dim, vec = EXCLUDED.vec, created_at = now()",
    )
    .bind(fragment.id)
    .bind(&model)
    .bind(vec.len() as i32)
    .bind(&vec)
    .execute(&state.pool)
    .await?;
    Ok(())
}

async fn backfill_embeddings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let llm = state
        .llm_for(user_id)
        .await
        .filter(|l| l.has_embed())
        .ok_or_else(|| AppError::BadRequest("未配置 embedding 模型，请先在设置中配置".into()))?;

    let rows = sqlx::query_as::<_, Fragment>(
        "SELECT f.* FROM fragments f
         LEFT JOIN embeddings e ON e.fragment_id = f.id
         WHERE f.user_id = $1 AND f.deleted_at IS NULL AND f.is_private = FALSE AND e.fragment_id IS NULL
         ORDER BY f.created_at DESC LIMIT 500",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;

    let total = rows.len();
    let mut done = 0usize;
    for chunk in rows.chunks(16) {
        let texts: Vec<String> = chunk
            .iter()
            .map(|f| {
                format!(
                    "{} {} {}",
                    f.topic.clone().unwrap_or_default(),
                    f.content,
                    f.tags.join(" ")
                )
            })
            .collect();
        match llm.embed(&texts).await {
            Ok(vecs) => {
                for (f, v) in chunk.iter().zip(vecs.into_iter()) {
                    let vec: Vec<f64> = v.iter().map(|x| *x as f64).collect();
                    let res = sqlx::query(
                        "INSERT INTO embeddings (fragment_id, model, dim, vec) VALUES ($1, $2, $3, $4)
                         ON CONFLICT (fragment_id) DO UPDATE SET model = EXCLUDED.model, dim = EXCLUDED.dim, vec = EXCLUDED.vec, created_at = now()",
                    )
                    .bind(f.id)
                    .bind(llm.embed_model_name())
                    .bind(vec.len() as i32)
                    .bind(&vec)
                    .execute(&state.pool)
                    .await;
                    if res.is_ok() {
                        done += 1;
                    }
                }
            }
            Err(e) => tracing::warn!("批量向量化失败: {e}"),
        }
    }
    Ok(Json(serde_json::json!({ "total": total, "embedded": done })))
}

#[derive(Deserialize, Default)]
struct GenerateWeeklyReq {
    /// 可选，格式 YYYY-MM-DD；默认取本周一
    week_start: Option<String>,
}

async fn generate_weekly(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    body: Option<Json<GenerateWeeklyReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let ws = match body.and_then(|Json(b)| b.week_start) {
        Some(s) => NaiveDate::parse_from_str(&s, "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest("week_start 需要 YYYY-MM-DD".into()))?,
        None => weekly::week_start_of(chrono::Local::now().date_naive()),
    };
    let summary = weekly::generate_for_week(&state, user_id, ws)
        .await
        .map_err(AppError::Internal)?;
    Ok(Json(serde_json::json!({ "week_start": ws.to_string(), "summary": summary })))
}

async fn list_weekly_reports(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let rows = sqlx::query(
        "SELECT id, period_type, week_start, week_end, summary, generated_at FROM weekly_reports
         WHERE user_id = $1 ORDER BY period_type, week_start DESC LIMIT 60",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    let list: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let week_start: NaiveDate = r.get("week_start");
            let week_end: NaiveDate = r.get("week_end");
            let generated_at: chrono::DateTime<Utc> = r.get("generated_at");
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "period_type": r.get::<String, _>("period_type"),
                "week_start": week_start.to_string(),
                "week_end": week_end.to_string(),
                "summary": r.get::<serde_json::Value, _>("summary"),
                "generated_at": generated_at,
            })
        })
        .collect();
    Ok(Json(serde_json::json!(list)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_question_filler_words() {
        let terms = extract_terms("上周我说过什么关于外呼的？");
        assert_eq!(terms, vec!["外呼".to_string()]);
    }

    #[test]
    fn keeps_meaningful_terms() {
        let terms = extract_terms("关于 ASR 降噪的文章");
        assert!(terms.contains(&"ASR".to_string()));
        assert!(terms.contains(&"降噪".to_string()));
        assert!(terms.contains(&"文章".to_string()));
    }

    fn test_frag(content: &str, topic: Option<&str>) -> Fragment {
        let now = Utc::now();
        Fragment {
            id: Uuid::new_v4(),
            user_id: Uuid::nil(),
            device_id: None,
            kind: "text".into(),
            status: "done".into(),
            raw_text: content.into(),
            content: content.into(),
            summary: None,
            entities: vec![],
            cat: None,
            topic: topic.map(str::to_string),
            tags: vec![],
            project_id: None,
            due_at: None,
            due_label: None,
            done: false,
            source: "test".into(),
            meta: serde_json::json!({}),
            is_private: false,
            client_id: None,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        }
    }

    #[test]
    fn rrf_fuses_and_dedupes_candidates() {
        let a = test_frag("关键词第一", None);
        let b = test_frag("两路都命中", Some("Rust"));
        let c = test_frag("语义命中", None);
        let aid = a.id;
        let bid = b.id;
        let cid = c.id;
        let out = rrf_fuse(vec![a, b.clone()], vec![b, c], 10, &["rust".into()]);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].id, bid);
        assert!(out.iter().any(|f| f.id == aid));
        assert!(out.iter().any(|f| f.id == cid));
        let limited = rrf_fuse(
            vec![test_frag("x", None), test_frag("y", None)],
            vec![],
            1,
            &[],
        );
        assert_eq!(limited.len(), 1);
    }

    #[test]
    fn cosine_similarity_basics() {
        assert!((cosine(&[1.0, 0.0], &[1.0, 0.0]) - 1.0).abs() < 1e-9);
        assert!(cosine(&[1.0, 0.0], &[0.0, 1.0]).abs() < 1e-9);
        assert_eq!(cosine(&[1.0], &[1.0, 2.0]), 0.0);
        assert_eq!(cosine(&[], &[]), 0.0);
    }
}


#[derive(Deserialize)]
struct ReportsQuery {
    #[serde(rename = "type")]
    kind: Option<String>,
}

/// 报告列表：?type=daily 或 ?type=weekly（不传则返回全部）
async fn list_reports(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Query(q): Query<ReportsQuery>,
) -> AppResult<Json<serde_json::Value>> {
    let rows = match q.kind.as_deref() {
        Some(t) if t == "daily" || t == "weekly" => {
            sqlx::query(
                "SELECT id, period_type, week_start, week_end, summary, generated_at FROM weekly_reports
                 WHERE user_id = $1 AND period_type = $2 ORDER BY week_start DESC LIMIT 60",
            )
            .bind(user_id)
            .bind(t)
            .fetch_all(&state.pool)
            .await?
        }
        _ => {
            sqlx::query(
                "SELECT id, period_type, week_start, week_end, summary, generated_at FROM weekly_reports
                 WHERE user_id = $1 ORDER BY period_type, week_start DESC LIMIT 60",
            )
            .bind(user_id)
            .fetch_all(&state.pool)
            .await?
        }
    };
    let list: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|r| {
            let week_start: NaiveDate = r.get("week_start");
            let week_end: NaiveDate = r.get("week_end");
            let generated_at: chrono::DateTime<Utc> = r.get("generated_at");
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "period_type": r.get::<String, _>("period_type"),
                "week_start": week_start.to_string(),
                "week_end": week_end.to_string(),
                "summary": r.get::<serde_json::Value, _>("summary"),
                "generated_at": generated_at,
            })
        })
        .collect();
    Ok(Json(serde_json::json!(list)))
}

#[derive(Deserialize, Default)]
struct GenerateReportReq {
    #[serde(rename = "type", default = "default_report_type")]
    kind: String,
    /// 可选 YYYY-MM-DD：weekly 取该日期所在周，daily 取该日期；默认今天
    date: Option<String>,
}

fn default_report_type() -> String {
    "weekly".to_string()
}

/// 统一报告生成入口：{type:"daily"|"weekly", date?: "YYYY-MM-DD"}
async fn generate_report(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(body): Json<GenerateReportReq>,
) -> AppResult<Json<serde_json::Value>> {
    let date = match body.date.as_deref() {
        Some(d) => NaiveDate::parse_from_str(d, "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest("date 需要 YYYY-MM-DD".into()))?,
        None => chrono::Local::now().date_naive(),
    };
    if body.kind == "daily" {
        let summary = weekly::generate_daily_for_date(&state, user_id, date)
            .await
            .map_err(AppError::Internal)?;
        Ok(Json(serde_json::json!({
            "period_type": "daily",
            "week_start": date.to_string(),
            "week_end": date.to_string(),
            "summary": summary,
        })))
    } else if body.kind == "weekly" {
        let ws = weekly::week_start_of(date);
        let summary = weekly::generate_for_week(&state, user_id, ws)
            .await
            .map_err(AppError::Internal)?;
        let we = ws + chrono::Duration::days(6);
        Ok(Json(serde_json::json!({
            "period_type": "weekly",
            "week_start": ws.to_string(),
            "week_end": we.to_string(),
            "summary": summary,
        })))
    } else {
        Err(AppError::BadRequest("type 需要 daily 或 weekly".into()))
    }
}

/// 公开分享页：GET /r/{id} 返回某份报告的完整 HTML（无需登录，uuid 不可枚举，供分享/推送使用）
pub async fn public_report(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<Html<String>> {
    let row = sqlx::query(
        "SELECT period_type, week_start, week_end, summary, generated_at FROM weekly_reports WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let summary: serde_json::Value = row.get("summary");
    let period_type: String = row.get("period_type");
    let is_daily = period_type == "daily";
    let week_start: NaiveDate = row.get("week_start");
    let week_end: NaiveDate = row.get("week_end");
    let generated_at: chrono::DateTime<Utc> = row.get("generated_at");
    let archive_no = if is_daily {
        format!("NO. {}", week_start.format("%Y-%m-%d"))
    } else {
        format!("NO. {}-W{:02}", week_start.format("%Y"), week_start.iso_week().week())
    };
    let period_text = if is_daily {
        week_start.format("%Y-%m-%d").to_string()
    } else {
        format!("{} — {}", week_start, week_end)
    };
    let report_title = if is_daily { "每日沉淀报告" } else { "每周沉淀报告" };

    fn esc(v: &str) -> String {
        v.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    }
    fn text_of(v: Option<&serde_json::Value>) -> String {
        v.and_then(|x| x.as_str()).unwrap_or("").trim().to_string()
    }

    let digest = summary.get("digest").filter(|d| d.is_object());
    let lead = text_of(digest.and_then(|d| d.get("lead")));
    let paragraphs: Vec<String> = digest
        .and_then(|d| d.get("paragraphs"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    let actions: Vec<String> = digest
        .and_then(|d| d.get("actions"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    let total = summary.get("total").and_then(|v| v.as_u64()).unwrap_or(0);
    let delta_label = text_of(summary.get("delta_label"));
    let themes: Vec<(String, u64)> = summary
        .get("themes")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let topic = text_of(t.get("topic"));
                    if topic.is_empty() { None } else { Some((topic, t.get("count").and_then(|c| c.as_u64()).unwrap_or(0))) }
                })
                .collect()
        })
        .unwrap_or_default();
    let todos: Vec<String> = summary
        .get("todos")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    if t.get("done").and_then(|x| x.as_bool()).unwrap_or(false) {
                        return None;
                    }
                    let content = text_of(t.get("content"));
                    if content.is_empty() { None } else { Some(content) }
                })
                .collect()
        })
        .unwrap_or_default();
    let forgot = summary
        .get("forgot")
        .and_then(|f| f.get("content"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let sources: Vec<(u64, String)> = summary
        .get("sources")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| {
                    let n = s.get("ref").and_then(|x| x.as_u64())?;
                    let title = s
                        .get("summary")
                        .and_then(|x| x.as_str())
                        .or_else(|| s.get("topic").and_then(|x| x.as_str()))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if title.is_empty() { None } else { Some((n, title)) }
                })
                .collect()
        })
        .unwrap_or_default();

    let mut body_html = String::new();
    if !lead.is_empty() || !paragraphs.is_empty() {
        body_html.push_str("<section class=\"mg-hero\">");
        if total > 0 {
            body_html.push_str(&format!(
                "<aside class=\"mg-kpi\"><div class=\"mg-num\">{total:02}</div><div class=\"mg-kpi-label\">{}新增碎片</div>{}</aside>",
                if is_daily { "当日" } else { "本周" },
                if delta_label.is_empty() { String::new() } else { format!("<span class=\"mg-delta\">{}</span>", esc(&delta_label)) }
            ));
        }
        body_html.push_str("<div class=\"mg-prose\">");
        if !lead.is_empty() {
            body_html.push_str(&format!("<p class=\"mg-lead\">{}</p>", esc(&lead)));
        }
        for para in &paragraphs {
            body_html.push_str(&format!("<p class=\"mg-para\">{}</p>", esc(para)));
        }
        body_html.push_str("</div></section>");
        if !actions.is_empty() {
            body_html.push_str("<section class=\"mg-section\"><h2>脉络与动作</h2><ul class=\"mg-actions\">");
            for a in &actions {
                body_html.push_str(&format!("<li>{}</li>", esc(a)));
            }
            body_html.push_str("</ul></section>");
        }
    } else {
        // 旧报告 / 规则模板回退到原始 HTML 模板
        let old = weekly::sanitize_report_html(summary["html"].as_str().unwrap_or(""));
        body_html.push_str(&format!("<section class=\"mg-legacy\">{old}</section>"));
    }

    if !themes.is_empty() {
        body_html.push_str("<section class=\"mg-section\"><h2>主题索引</h2><div class=\"mg-tags\">");
        for (topic, count) in &themes {
            body_html.push_str(&format!("<span>#{} <em>×{}</em></span>", esc(topic), count));
        }
        body_html.push_str("</div></section>");
    }
    if !todos.is_empty() {
        body_html.push_str("<section class=\"mg-section\"><h2>待办与下一步</h2><ul class=\"mg-todos\">");
        for t in &todos {
            body_html.push_str(&format!("<li>{}</li>", esc(t)));
        }
        body_html.push_str("</ul></section>");
    }
    if !forgot.is_empty() {
        body_html.push_str(&format!(
            "<section class=\"mg-section\"><h2>你可能忘了</h2><blockquote class=\"mg-forgot\">「{}」</blockquote></section>",
            esc(&forgot)
        ));
    }
    if !sources.is_empty() {
        body_html.push_str("<section class=\"mg-section mg-sources\"><h2>来源碎片</h2><ol>");
        for (n, title) in &sources {
            body_html.push_str(&format!("<li value=\"{}\">{}</li>", n, esc(title)));
        }
        body_html.push_str("</ol></section>");
    }
    if body_html.is_empty() {
        return Err(AppError::NotFound);
    }

    let page_title = format!("拾穗 · {}（{}）", report_title, period_text);
    let page = format!(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>{page_title}</title>
<style>
  :root{{--paper:#F6F2E9;--ink:#1F2421;--ink2:#55605A;--ink3:#8A918C;--line:rgba(31,36,33,.14);--seal:#A8382B;--pine:#33604F}}
  *{{box-sizing:border-box}}
  body{{margin:0;background:#F3EFE6;padding:28px 14px 46px;color:var(--ink);font-family:'Inter','PingFang SC',-apple-system,sans-serif;line-height:1.75}}
  .mono-wrap{{max-width:980px;margin:0 auto;background:var(--paper);border:1px solid var(--line);border-radius:4px;padding:44px clamp(20px,4vw,54px) 28px;box-shadow:0 24px 60px -28px rgba(31,36,33,.24);position:relative;overflow:hidden}}
  .mono-wrap::before{{content:'';position:absolute;inset:0;background-image:radial-gradient(rgba(31,36,33,.035) 1px,transparent 1px);background-size:18px 18px;pointer-events:none}}
  .mono-wrap>*{{position:relative}}
  .mono-kicker{{display:flex;justify-content:space-between;gap:12px;font-family:'JetBrains Mono','SF Mono',monospace;font-size:10px;letter-spacing:1.8px;text-transform:uppercase;color:var(--ink3)}}
  .mono-title-row{{display:flex;align-items:center;gap:16px;margin-top:10px;padding-bottom:18px;border-bottom:1.5px solid var(--ink)}}
  .mono-title{{flex:1;margin:0;font-family:'Noto Serif SC','Songti SC',Georgia,serif;font-size:clamp(26px,3.6vw,36px);font-weight:700;letter-spacing:2px}}
  .mono-right{{text-align:right;flex-shrink:0}}
  .mono-period{{display:block;font-family:'JetBrains Mono',monospace;font-size:11px;color:var(--ink2);margin-bottom:8px}}
  .mono-seal{{display:inline-flex;width:44px;height:44px;align-items:center;justify-content:center;border:2px solid var(--seal);border-radius:5px;color:var(--seal);font-family:'Songti SC',serif;font-size:13px;font-weight:700;letter-spacing:1px;transform:rotate(-4deg);opacity:.88}}
  .mg-hero{{display:grid;grid-template-columns:170px minmax(0,1fr);gap:38px;margin-top:28px;padding-bottom:24px;border-bottom:1px solid var(--line)}}
  .mg-kpi-label{{margin-top:10px;font-size:12px;letter-spacing:1px;color:var(--ink2)}}
  .mg-num{{font-family:'Noto Serif SC','Songti SC',Georgia,serif;font-size:clamp(52px,7vw,72px);line-height:.95;font-weight:500}}
  .mg-delta{{display:inline-block;margin-top:10px;padding:3px 7px;border:1px solid rgba(51,96,79,.25);border-radius:3px;font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--pine);background:rgba(51,96,79,.05)}}
  .mg-prose{{min-width:0}}
  .mg-lead{{margin:0 0 14px;font-family:'Noto Serif SC','Songti SC',Georgia,serif;font-size:clamp(18px,2.2vw,22px);line-height:1.7;font-weight:600}}
  .mg-para{{margin:0 0 12px;font-size:14px;color:var(--ink2);line-height:1.9}}
  .mg-section{{margin-top:24px;padding-top:18px;border-top:1px solid var(--line)}}
  .mg-section h2{{margin:0 0 12px;font-family:'JetBrains Mono',monospace;font-size:10px;letter-spacing:1.8px;text-transform:uppercase;color:var(--ink3);font-weight:600}}
  .mg-actions,.mg-todos{{margin:0;padding-left:20px;font-size:13.5px;color:var(--ink2);line-height:1.9}}
  .mg-tags{{display:flex;flex-wrap:wrap;gap:8px}}
  .mg-tags span{{padding:4px 9px;border:1px solid var(--line);border-radius:3px;font-family:'JetBrains Mono',monospace;font-size:11px;color:var(--ink2)}}
  .mg-tags em{{font-style:normal;color:var(--ink3);margin-left:4px}}
  .mg-forgot{{margin:0;padding:12px 16px;border-left:3px solid var(--seal);background:rgba(168,56,43,.05);font-family:'Songti SC',serif;font-size:14px;line-height:1.9}}
  .mg-sources ol{{margin:0;padding-left:22px;font-size:12px;color:var(--ink3);line-height:1.8}}
  .mono-foot{{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:28px;padding-top:12px;border-top:1px solid var(--line);font-family:'JetBrains Mono',monospace;font-size:9.5px;letter-spacing:1.2px;color:var(--ink3);text-transform:uppercase}}
  @media (max-width:720px){{.mg-hero{{grid-template-columns:1fr;gap:18px}}.mono-title-row{{align-items:flex-start}}.mono-right{{text-align:left}}}}
  @media print{{body{{background:#fff;padding:0}}.mono-wrap{{box-shadow:none;border:none;max-width:none;padding:0}}}}
</style></head><body>
<div class="mono-wrap">
  <header>
    <div class="mono-kicker"><span>拾穗 · 沉淀报告</span><span>{kind_en}</span></div>
    <div class="mono-title-row"><h1 class="mono-title">{report_title}</h1><div class="mono-right"><span class="mono-period">{period_text}</span><span class="mono-seal">拾穗</span></div></div>
  </header>
  {body}
  <footer class="mono-foot"><span>GRAINEVER ARCHIVE</span><span>{archive_no}</span><span>{generated} 生成</span></footer>
</div>
</body></html>"#,
        page_title = esc(&page_title),
        kind_en = if is_daily { "DAILY ARCHIVE" } else { "WEEKLY ARCHIVE" },
        report_title = esc(report_title),
        period_text = esc(&period_text),
        body = body_html,
        archive_no = esc(&archive_no),
        generated = generated_at.format("%Y-%m-%d %H:%M"),
    );
    Ok(Html(page))
}
