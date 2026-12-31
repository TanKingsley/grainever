use axum::extract::{Path, Query, State};
use axum::response::Html;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Row};
use std::sync::{Mutex, OnceLock};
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
        .route("/api/v1/embeddings/status", get(embeddings_status))
        .route("/api/v1/weekly/generate", post(generate_weekly))
        .route("/api/v1/weekly/reports", get(list_weekly_reports))
        .route("/api/v1/reports", get(list_reports))
        .route("/api/v1/reports/generate", post(generate_report))
}

/// 从自然语言问题里提取检索关键词：去掉常见问句虚词后按空白切分
pub(crate) fn extract_terms(q: &str) -> Vec<String> {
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
    project_id: Option<Uuid>,
) -> AppResult<Vec<Fragment>> {
    if terms.is_empty() {
        return Ok(vec![]);
    }
    let mut rows: Vec<Fragment> = vec![];
    for term in terms {
        let hits = sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
               AND ($4::uuid IS NULL OR project_id = $4)
               AND (content % $2 OR content ILIKE '%' || $2 || '%'
                    OR COALESCE(topic, '') ILIKE '%' || $2 || '%'
                    OR COALESCE(summary, '') ILIKE '%' || $2 || '%'
                    OR COALESCE(raw_text, '') ILIKE '%' || $2 || '%'
                    OR EXISTS (SELECT 1 FROM unnest(tags) tag WHERE tag ILIKE '%' || $2 || '%')
                    OR EXISTS (SELECT 1 FROM unnest(entities) ent WHERE ent ILIKE '%' || $2 || '%'))
             ORDER BY similarity(content, $2) DESC, created_at DESC
             LIMIT $3",
        )
        .bind(user_id)
        .bind(term)
        .bind(limit)
        .bind(project_id)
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

struct SemanticResult {
    configured: bool,
    has_vectors: bool,
    items: Vec<Fragment>,
}

const PG_VECTOR_MAX_DIM: i32 = 16000;
const PG_HNSW_MAX_DIM: i32 = 2000;

fn pg_cache() -> &'static Mutex<std::collections::HashMap<i32, bool>> {
    static CACHE: OnceLock<Mutex<std::collections::HashMap<i32, bool>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn vec_table_name(dim: i32) -> anyhow::Result<String> {
    if !(1..=PG_VECTOR_MAX_DIM).contains(&dim) {
        anyhow::bail!("不支持的向量维度: {dim}");
    }
    Ok(format!("fragment_vec_{dim}"))
}

fn vector_literal(vec: &[f64]) -> String {
    let mut out = String::with_capacity(vec.len() * 10 + 2);
    out.push('[');
    for (i, x) in vec.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let v = if x.is_finite() { *x } else { 0.0 };
        out.push_str(&format!("{:.7}", v));
    }
    out.push(']');
    out
}

async fn pgvector_ensure_table(pool: &PgPool, dim: i32) -> anyhow::Result<String> {
    let table = vec_table_name(dim)?;
    let create_table = format!(
        "CREATE TABLE IF NOT EXISTS {table} (
            fragment_id UUID PRIMARY KEY REFERENCES embeddings(fragment_id) ON DELETE CASCADE,
            model       TEXT NOT NULL,
            embedding   vector({dim}) NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        )"
    );
    sqlx::query(&create_table).execute(pool).await?;
    if dim <= PG_HNSW_MAX_DIM {
        let create_index = format!(
            "CREATE INDEX IF NOT EXISTS idx_{table}_hnsw ON {table} USING hnsw (embedding vector_cosine_ops)"
        );
        sqlx::query(&create_index).execute(pool).await?;
    }
    Ok(table)
}

async fn pgvector_ensure_dim_table(pool: &PgPool, dim: i32) -> Option<String> {
    let table = vec_table_name(dim).ok()?;
    if let Some(ready) = pg_cache().lock().ok().and_then(|c| c.get(&dim).copied()) {
        return if ready { Some(table) } else { None };
    }
    let result = async {
        let available: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM pg_available_extensions WHERE name = 'vector')",
        )
        .fetch_one(pool)
        .await?;
        if !available {
            return Ok::<bool, anyhow::Error>(false);
        }
        sqlx::query("CREATE EXTENSION IF NOT EXISTS vector")
            .execute(pool)
            .await?;
        pgvector_ensure_table(pool, dim).await?;
        Ok(true)
    }
    .await;
    let ready = match result {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("pgvector 表准备失败（dim={dim}），回退数组向量检索: {e}");
            false
        }
    };
    if let Ok(mut cache) = pg_cache().lock() {
        cache.insert(dim, ready);
    }
    if ready {
        Some(table)
    } else {
        None
    }
}

async fn pgvector_write(
    pool: &PgPool,
    dim: i32,
    fragment_id: Uuid,
    model: &str,
    vec: &[f64],
) -> anyhow::Result<()> {
    let Some(table) = pgvector_ensure_dim_table(pool, dim).await else {
        return Ok(());
    };
    let sql = format!(
        "INSERT INTO {table} (fragment_id, model, embedding, created_at)
         VALUES ($1, $2, $3::text::vector, now())
         ON CONFLICT (fragment_id) DO UPDATE
         SET model = EXCLUDED.model, embedding = EXCLUDED.embedding, created_at = now()"
    );
    let literal = vector_literal(vec);
    sqlx::query(&sql)
        .bind(fragment_id)
        .bind(model)
        .bind(&literal)
        .execute(pool)
        .await?;
    Ok(())
}

async fn pgvector_sync_dim(pool: &PgPool, dim: i32, table: &str) -> anyhow::Result<u64> {
    let emb_count: i64 = sqlx::query_scalar("SELECT count(*) FROM embeddings WHERE dim = $1")
        .bind(dim)
        .fetch_one(pool)
        .await?;
    let vec_count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
        .fetch_one(pool)
        .await?;
    if emb_count == vec_count {
        return Ok(0);
    }
    let sql = format!(
        "INSERT INTO {table} AS t (fragment_id, model, embedding, created_at)
         SELECT e.fragment_id, e.model,
                ('[' || btrim(e.vec::text, '{{}}') || ']')::vector,
                e.created_at
         FROM embeddings e
         WHERE e.dim = $1
         ON CONFLICT (fragment_id) DO UPDATE
         SET model = EXCLUDED.model, embedding = EXCLUDED.embedding, created_at = EXCLUDED.created_at
         WHERE t.model IS DISTINCT FROM EXCLUDED.model
            OR t.created_at IS DISTINCT FROM EXCLUDED.created_at"
    );
    let res = sqlx::query(&sql).bind(dim).execute(pool).await?;
    Ok(res.rows_affected())
}

/// 启动时初始化 pgvector（若数据库镜像带扩展）：建表/索引并把已有数组向量同步过去。
/// 未安装 pgvector 时直接返回，调用方继续使用原有数组向量 + Rust 余弦方案。
pub async fn init_pgvector(pool: &PgPool) {
    let available: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM pg_available_extensions WHERE name = 'vector')",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(false);
    if !available {
        tracing::info!("[向量] pgvector 扩展未安装，继续使用数组向量余弦检索");
        return;
    }
    if let Err(e) = sqlx::query("CREATE EXTENSION IF NOT EXISTS vector")
        .execute(pool)
        .await
    {
        tracing::warn!("[向量] 创建 pgvector 扩展失败，继续使用数组向量余弦检索: {e}");
        return;
    }
    let dims: Vec<i32> = sqlx::query_scalar(
        "SELECT DISTINCT dim FROM embeddings WHERE dim > 0 AND dim <= $1 ORDER BY dim",
    )
    .bind(PG_VECTOR_MAX_DIM)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    let mut synced_total = 0u64;
    for dim in &dims {
        match pgvector_ensure_table(pool, *dim).await {
            Ok(table) => {
                if let Ok(mut cache) = pg_cache().lock() {
                    cache.insert(*dim, true);
                }
                match pgvector_sync_dim(pool, *dim, &table).await {
                    Ok(n) => synced_total += n,
                    Err(e) => tracing::warn!("[向量] 同步 dim={dim} 到 pgvector 失败: {e}"),
                }
            }
            Err(e) => tracing::warn!("[向量] 创建 pgvector 表 dim={dim} 失败: {e}"),
        }
    }
    tracing::info!(
        "[向量] pgvector 就绪：维度 {:?}，本次同步 {} 条历史向量",
        dims,
        synced_total
    );
}

async fn pgvector_search(
    pool: &PgPool,
    user_id: Uuid,
    model: &str,
    qv: &[f64],
    limit: i64,
    project_id: Option<Uuid>,
) -> AppResult<Option<(bool, Vec<(Uuid, f64)>)>> {
    let dim = qv.len() as i32;
    let Some(table) = pgvector_ensure_dim_table(pool, dim).await else {
        return Ok(None);
    };
    let literal = vector_literal(qv);
    let sql = format!(
        "SELECT e.fragment_id, (1 - (e.embedding <=> $2::text::vector))::double precision AS score
         FROM {table} e
         JOIN fragments f ON f.id = e.fragment_id
         WHERE f.user_id = $1 AND f.deleted_at IS NULL AND f.is_private = FALSE
           AND ($4::uuid IS NULL OR f.project_id = $4)
           AND e.model = $3
         ORDER BY e.embedding <=> $2::text::vector
         LIMIT $5"
    );
    let fetch_limit = (limit * 2).clamp(20, 100);
    let rows = match sqlx::query(&sql)
        .bind(user_id)
        .bind(&literal)
        .bind(model)
        .bind(project_id)
        .bind(fetch_limit)
        .fetch_all(pool)
        .await
    {
        Ok(rows) => rows,
        Err(e) => {
            tracing::warn!("pgvector 查询失败，回退数组向量检索: {e}");
            return Ok(None);
        }
    };
    let has_vectors = !rows.is_empty();
    if !has_vectors {
        return Ok(Some((false, vec![])));
    }
    let mut scored: Vec<(Uuid, f64)> = rows
        .into_iter()
        .filter_map(|r| {
            let id: Uuid = r.get("fragment_id");
            let score: f64 = r.get::<f64, _>("score");
            if score > 0.32 {
                Some((id, score))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(limit as usize);
    Ok(Some((true, scored)))
}

/// 语义召回：只使用当前 embedding 模型且维度一致的向量；未配置模型时返回 configured=false
async fn semantic_search(
    state: &AppState,
    user_id: Uuid,
    query: &str,
    limit: i64,
    project_id: Option<Uuid>,
) -> AppResult<SemanticResult> {
    let llm_arc = state.llm_for(user_id).await;
    let Some(llm) = llm_arc.as_deref().filter(|l| l.has_embed()) else {
        return Ok(SemanticResult {
            configured: false,
            has_vectors: false,
            items: vec![],
        });
    };
    let qvec = match llm.embed(&[query.to_string()]).await {
        Ok(mut v) if !v.is_empty() => v.remove(0),
        Ok(_) => {
            return Ok(SemanticResult {
                configured: true,
                has_vectors: false,
                items: vec![],
            })
        }
        Err(e) => {
            tracing::warn!("查询向量化失败: {e}");
            return Ok(SemanticResult {
                configured: true,
                has_vectors: false,
                items: vec![],
            });
        }
    };
    let qv: Vec<f64> = qvec.iter().map(|x| *x as f64).collect();
    let model = llm.embed_model_name().to_string();

    let pg_result = pgvector_search(&state.pool, user_id, &model, &qv, limit, project_id).await?;
    let (has_vectors, scored): (bool, Vec<(Uuid, f64)>) = match pg_result {
        Some((true, pg_scored)) => (true, pg_scored),
        _ => {
            // 未安装 pgvector / 该维度表未就绪 / 缺少向量：回退到数组向量内存计算
            let rows = sqlx::query(
                "SELECT e.fragment_id, e.vec FROM embeddings e
                 JOIN fragments f ON f.id = e.fragment_id
                 WHERE f.user_id = $1 AND f.deleted_at IS NULL AND f.is_private = FALSE
                   AND ($4::uuid IS NULL OR f.project_id = $4)
                   AND e.model = $2 AND e.dim = $3",
            )
            .bind(user_id)
            .bind(&model)
            .bind(qv.len() as i32)
            .bind(project_id)
            .fetch_all(&state.pool)
            .await?;
            let hv = !rows.is_empty();
            let mut sc: Vec<(Uuid, f64)> = rows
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
            sc.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
            sc.truncate(limit as usize);
            (hv, sc)
        }
    };
    let ids: Vec<Uuid> = scored.iter().map(|(id, _)| *id).collect();
    if ids.is_empty() {
        return Ok(SemanticResult {
            configured: true,
            has_vectors,
            items: vec![],
        });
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
    Ok(SemanticResult {
        configured: true,
        has_vectors,
        items: ordered,
    })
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

fn rerank_doc(f: &Fragment) -> String {
    let mut s = String::new();
    if let Some(t) = f.topic.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        s.push_str(t);
        s.push('\n');
    }
    if let Some(sm) = f.summary.as_deref().map(str::trim).filter(|sm| !sm.is_empty()) {
        if sm != f.content.trim() {
            s.push_str(sm);
            s.push('\n');
        }
    }
    s.push_str(&f.content);
    s.chars().take(500).collect()
}

async fn rerank_fragments(
    llm: &crate::ai::llm::LlmClient,
    query: &str,
    fragments: Vec<Fragment>,
) -> (Vec<Fragment>, bool) {
    if fragments.len() <= 1 {
        return (fragments, false);
    }
    let docs: Vec<String> = fragments.iter().map(rerank_doc).collect();
    match llm.rerank(query, &docs).await {
        Ok(scores) if scores.len() == fragments.len() => {
            let mut scored: Vec<(f32, usize, Fragment)> = scores
                .into_iter()
                .enumerate()
                .map(|(i, score)| (score, i, fragments[i].clone()))
                .collect();
            scored.sort_by(|a, b| {
                b.0.partial_cmp(&a.0)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.1.cmp(&b.1))
            });
            (scored.into_iter().map(|(_, _, f)| f).collect(), true)
        }
        Ok(_) => {
            tracing::warn!("Rerank 返回数量不匹配，保留原排序");
            (fragments, false)
        }
        Err(e) => {
            tracing::warn!("Rerank 调用失败，保留原排序: {e}");
            (fragments, false)
        }
    }
}

/// 混合检索内部实现：关键词 + 语义召回 → RRF → 可选 rerank 精排
/// use_rerank=false 时只返回召回候选，供调用方自行合并/重排（项目问答）
async fn search_hybrid_inner(
    state: &AppState,
    user_id: Uuid,
    terms: &[String],
    query: &str,
    limit: i64,
    project_id: Option<Uuid>,
    use_rerank: bool,
) -> AppResult<(Vec<Fragment>, bool, String)> {
    let limit_usize = limit.clamp(1, 50) as usize;
    let candidate_limit = (limit_usize * 2).max(20).min(50);
    let keyword = keyword_search(state, user_id, terms, candidate_limit as i64, project_id).await?;
    let semantic = semantic_search(
        state,
        user_id,
        query,
        (candidate_limit as i64).min(30),
        project_id,
    )
    .await?;
    let semantic_used = semantic.has_vectors;
    let mut mode = if !semantic.configured {
        "keyword_no_embedding".to_string()
    } else if !semantic.has_vectors {
        "keyword_no_vectors".to_string()
    } else {
        "hybrid".to_string()
    };
    let mut fused = rrf_fuse(keyword, semantic.items, candidate_limit, terms);
    if use_rerank {
        if let Some(llm) = state.llm_for(user_id).await.filter(|l| l.has_rerank()) {
            let (reranked, applied) = rerank_fragments(&llm, query, fused).await;
            fused = reranked;
            if applied {
                mode = if mode == "hybrid" {
                    "hybrid_rerank".to_string()
                } else if mode == "keyword" {
                    "keyword_rerank".to_string()
                } else {
                    format!("{mode}_rerank")
                };
            }
        }
    }
    fused.truncate(limit_usize);
    Ok((fused, semantic_used, mode))
}

/// 全局混合检索：关键词 + 语义召回 → RRF → 可选 rerank
/// 返回 (结果, 是否实际使用了语义向量, 检索模式)
pub(crate) async fn search_hybrid(
    state: &AppState,
    user_id: Uuid,
    terms: &[String],
    query: &str,
    limit: i64,
) -> AppResult<(Vec<Fragment>, bool, String)> {
    search_hybrid_inner(state, user_id, terms, query, limit, None, true).await
}

/// 项目内混合召回（不在这里 rerank，返回更多候选交给项目问答统一重排）
async fn search_project_recall(
    state: &AppState,
    user_id: Uuid,
    project_id: Uuid,
    terms: &[String],
    query: &str,
    limit: i64,
) -> AppResult<(Vec<Fragment>, bool, String)> {
    search_hybrid_inner(state, user_id, terms, query, limit, Some(project_id), false).await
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
    #[serde(default)]
    search_mode: String,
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

    let (hits, semantic, search_mode) =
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
        "[问答] q=「{}」 关键词={:?} 命中={} 项目={} 日程={} 语义={} 模式={} 记忆={} 回答来源={} 耗时={}ms",
        q,
        terms,
        hits.len(),
        projects.len(),
        events.len(),
        semantic,
        search_mode,
        memories_used,
        answer_source,
        started.elapsed().as_millis()
    );
    Ok(Json(AskResp {
        answer,
        answer_source,
        semantic,
        search_mode,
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
        "keyword" => keyword_search(&state, user_id, &terms, limit, None).await?,
        "vector" => {
            let sem = semantic_search(&state, user_id, &q, limit, None).await?;
            if !sem.configured {
                return Err(AppError::BadRequest("未配置 Embedding 模型".into()));
            }
            sem.items
        }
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
    let project_hits = sqlx::query_as::<_, Fragment>(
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

    let llm_arc = state.llm_for(user_id).await;
    let has_retrieval = llm_arc
        .as_deref()
        .map(|l| l.has_embed() || l.has_rerank())
        .unwrap_or(false);
    let mut search_mode = "keyword".to_string();
    let mut terms: Vec<String> = vec![];
    let mut semantic = false;
    // 项目内 RAG：有 embedding / rerank 时先在项目范围内召回并精排，再取 topN 作为上下文；
    // 未配置自建模型时保持原行为（按时间倒序取最近 50 条）。
    let selected_hits: Vec<Fragment> = if has_retrieval
        && !project_hits.is_empty()
        && !q.trim().is_empty()
    {
        terms = extract_terms(q);
        let (recall, semantic_used, mode) = search_project_recall(
            &state,
            user_id,
            project_id,
            &terms,
            q,
            15,
        )
        .await?;
        search_mode = mode;
        semantic = semantic_used;
        let mut candidates: Vec<Fragment> = Vec::new();
        for f in recall
            .into_iter()
            .chain(project_hits.iter().take(30).cloned())
        {
            if !candidates.iter().any(|c| c.id == f.id) {
                candidates.push(f);
            }
            if candidates.len() >= 40 {
                break;
            }
        }
        if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_rerank()) {
            let (reranked, applied) = rerank_fragments(llm, q, candidates).await;
            candidates = reranked;
            if applied {
                search_mode = if semantic_used {
                    "hybrid_rerank".into()
                } else {
                    "keyword_rerank".into()
                };
            }
        }
        candidates.truncate(8);
        candidates
    } else {
        project_hits.iter().take(50).cloned().collect()
    };

    // 构建项目问答上下文：保留正文完整命令/步骤（单条最多 1600 字），
    // 并按总预算逐条加入，避免在句子中间直接截断导致模型误判“记录不完整”。
    const MAX_CONTEXT_CHARS: usize = 12000;
    const PER_FRAGMENT_CHARS: usize = 1600;
    let mut context_lines: Vec<String> = Vec::new();
    let mut context_chars = 0usize;
    for (i, f) in selected_hits.iter().take(50).enumerate() {
        let content_trim = f.content.trim();
        let summary_trim = f
            .summary
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let raw_body = if !content_trim.is_empty() {
            match summary_trim {
                Some(sm) if !content_trim.contains(sm) => format!("{sm}\n{content_trim}"),
                _ => content_trim.to_string(),
            }
        } else {
            summary_trim.unwrap_or("").to_string()
        };
        let raw_len = raw_body.chars().count();
        let mut text: String = raw_body.chars().take(PER_FRAGMENT_CHARS).collect();
        if raw_len > PER_FRAGMENT_CHARS {
            text.push_str("\n（本片段较长，以上为前 1600 字）");
        }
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
        let line = format!(
            "[{}] {} {} {}",
            i + 1,
            f.created_at.format("%m-%d"),
            meta.join(" "),
            text
        );
        let line_chars = line.chars().count();
        if !context_lines.is_empty() && context_chars + line_chars > MAX_CONTEXT_CHARS {
            break;
        }
        context_chars += line_chars + 1;
        context_lines.push(line);
    }
    let context = context_lines.join("\n");

    let mut answer_source = "template".to_string();
    let mut answer = String::new();
    if !selected_hits.is_empty() {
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
        if project_hits.is_empty() {
            answer = format!("项目「{project_name}」里还没有可用的非私密碎片，先记一条再问我吧。");
        } else {
            let mut topics: Vec<(String, usize)> = Vec::new();
            for f in &project_hits {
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
                project_hits.len(),
                if top.is_empty() { String::new() } else { format!("，主要涉及{}", top.join("、")) }
            );
        }
    }
    tracing::info!(
        "[项目问答] project={project_name} q=「{q}」全部碎片={} 选入={} 模式={} 来源={}",
        project_hits.len(),
        selected_hits.len(),
        search_mode,
        answer_source
    );
    let source_snapshot: Vec<serde_json::Value> = selected_hits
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
        semantic,
        search_mode,
        terms,
        hits: selected_hits.into_iter().take(8).collect(),
        memories_used: 0,
        projects: vec![],
        events: vec![],
    }))
}

/// 统计某用户可向量化碎片（普通、未删除）与当前模型向量的覆盖情况
/// 返回 (eligible_total, embedded_current, stale_other_model)
async fn embedding_counts(
    pool: &sqlx::PgPool,
    user_id: Uuid,
    model: Option<&str>,
) -> anyhow::Result<(i64, i64, i64)> {
    let total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;
    let Some(model) = model else {
        return Ok((total, 0, 0));
    };
    let row = sqlx::query(
        "SELECT
           count(*) FILTER (WHERE e.model = $2) AS embedded,
           count(*) FILTER (WHERE e.model IS NOT NULL AND e.model <> $2) AS stale
         FROM fragments f
         LEFT JOIN embeddings e ON e.fragment_id = f.id
         WHERE f.user_id = $1 AND f.deleted_at IS NULL AND f.is_private = FALSE",
    )
    .bind(user_id)
    .bind(model)
    .fetch_one(pool)
    .await?;
    Ok((total, row.get::<i64, _>("embedded"), row.get::<i64, _>("stale")))
}

async fn ai_status(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> Json<serde_json::Value> {
    let llm = state.llm_for(user_id).await;
    let llm = llm.as_deref();
    let embed_on = llm.map(|l| l.has_embed()).unwrap_or(false);
    let model = if embed_on { llm.map(|l| l.embed_model_name()) } else { None };
    let (total, vectors, stale) = embedding_counts(&state.pool, user_id, model)
        .await
        .unwrap_or((0, 0, 0));
    Json(serde_json::json!({
        "llm": llm.map(|l| l.has_chat()).unwrap_or(false),
        "embedding": embed_on,
        "embedding_model": model,
        "embedding_total": total,
        "embedding_vectors": vectors,
        "embedding_stale": stale,
        "embedding_ready": embed_on && vectors > 0,
        "rerank": llm.map(|l| l.has_rerank()).unwrap_or(false),
        "asr": llm.map(|l| l.has_asr()).unwrap_or(false),
        "vision": llm.map(|l| l.has_vision()).unwrap_or(false),
        "storage": state.storage.is_some(),
    }))
}

async fn embeddings_status(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    let llm = state.llm_for(user_id).await;
    let llm = llm.as_deref().filter(|l| l.has_embed());
    let model = llm.map(|l| l.embed_model_name().to_string());
    let (total, embedded, stale) = embedding_counts(&state.pool, user_id, model.as_deref())
        .await
        .map_err(AppError::Internal)?;
    let pending = (total - embedded).max(0);
    let pgvector: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'vector')",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap_or(false);
    Ok(Json(serde_json::json!({
        "configured": llm.is_some(),
        "model": model,
        "total": total,
        "embedded": embedded,
        "stale": stale,
        "pending": pending,
        "backend": if pgvector { "pgvector" } else { "array" },
    })))
}

fn fragment_embed_text(fragment: &Fragment) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if let Some(topic) = fragment.topic.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(topic);
    }
    if let Some(summary) = fragment.summary.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(summary);
    }
    let content = fragment.content.trim();
    if !content.is_empty() {
        parts.push(content);
    }
    let entities = fragment.entities.join(" ");
    if !entities.trim().is_empty() {
        parts.push(entities.as_str());
    }
    let tags = fragment.tags.join(" ");
    if !tags.trim().is_empty() {
        parts.push(tags.as_str());
    }
    parts.join("\n")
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
    let text = fragment_embed_text(fragment);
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
    if let Err(e) =
        pgvector_write(&state.pool, vec.len() as i32, fragment.id, &model, &vec).await
    {
        tracing::warn!("写入 pgvector 失败（数组向量已保存）: {e}");
    }
    Ok(())
}

#[derive(Deserialize, Default)]
struct BackfillReq {
    /// 单次最多处理条数，默认 100，最大 500
    limit: Option<i64>,
}

/// 补全/重建历史碎片向量：处理缺少向量或向量来自旧模型的碎片。
/// 客户端可循环调用，根据 remaining 显示进度。
async fn backfill_embeddings(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    body: Option<Json<BackfillReq>>,
) -> AppResult<Json<serde_json::Value>> {
    let llm = state
        .llm_for(user_id)
        .await
        .filter(|l| l.has_embed())
        .ok_or_else(|| AppError::BadRequest("未配置 embedding 模型，请先在设置中配置".into()))?;
    let model = llm.embed_model_name().to_string();
    let limit = body
        .and_then(|Json(b)| b.limit)
        .unwrap_or(100)
        .clamp(1, 500);

    let rows = sqlx::query_as::<_, Fragment>(
        "SELECT f.* FROM fragments f
         LEFT JOIN embeddings e ON e.fragment_id = f.id
         WHERE f.user_id = $1 AND f.deleted_at IS NULL AND f.is_private = FALSE
           AND (e.fragment_id IS NULL OR e.model <> $2)
         ORDER BY f.created_at DESC LIMIT $3",
    )
    .bind(user_id)
    .bind(&model)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;

    let total = rows.len();
    let mut done = 0usize;
    let mut failed = 0usize;
    for chunk in rows.chunks(16) {
        let texts: Vec<String> = chunk.iter().map(fragment_embed_text).collect();
        match llm.embed(&texts).await {
            Ok(vecs) => {
                let mut saved = 0usize;
                let mut db_failed = 0usize;
                for (f, v) in chunk.iter().zip(vecs.into_iter()) {
                    let vec: Vec<f64> = v.iter().map(|x| *x as f64).collect();
                    let res = sqlx::query(
                        "INSERT INTO embeddings (fragment_id, model, dim, vec) VALUES ($1, $2, $3, $4)
                         ON CONFLICT (fragment_id) DO UPDATE SET model = EXCLUDED.model, dim = EXCLUDED.dim, vec = EXCLUDED.vec, created_at = now()",
                    )
                    .bind(f.id)
                    .bind(&model)
                    .bind(vec.len() as i32)
                    .bind(&vec)
                    .execute(&state.pool)
                    .await;
                    if res.is_ok() {
                        saved += 1;
                        done += 1;
                        if let Err(e) = pgvector_write(
                            &state.pool,
                            vec.len() as i32,
                            f.id,
                            &model,
                            &vec,
                        )
                        .await
                        {
                            tracing::warn!("写入 pgvector 失败（数组向量已保存）: {e}");
                        }
                    } else {
                        db_failed += 1;
                        failed += 1;
                    }
                }
                let missing = chunk.len().saturating_sub(saved + db_failed);
                failed += missing;
            }
            Err(e) => {
                tracing::warn!("批量向量化失败: {e}");
                failed += chunk.len();
            }
        }
    }
    let (eligible, embedded_now, stale) = embedding_counts(&state.pool, user_id, Some(&model))
        .await
        .unwrap_or((0, 0, 0));
    let remaining = (eligible - embedded_now).max(0);
    let pending_before = (remaining + done as i64).max(0);
    tracing::info!(
        "[向量] 用户={} 模型={} 本批={} 成功={} 失败={} 剩余={} 旧模型={} 待处理前={}",
        user_id,
        model,
        total,
        done,
        failed,
        remaining,
        stale,
        pending_before
    );
    Ok(Json(serde_json::json!({
        "total": total,
        "embedded": done,
        "failed": failed,
        "remaining": remaining,
        "stale": stale,
        "model": model,
    })))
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

    #[test]
    fn vector_literal_formats_pgvector_text() {
        assert_eq!(
            vector_literal(&[1.0, -0.5, f64::NAN]),
            "[1.0000000,-0.5000000,0.0000000]"
        );
    }

    #[test]
    fn vec_table_name_validates_dimension() {
        assert_eq!(vec_table_name(1024).unwrap(), "fragment_vec_1024");
        assert!(vec_table_name(0).is_err());
        assert!(vec_table_name(20_000).is_err());
    }

    #[test]
    fn embed_text_includes_summary_entities_and_tags() {
        let mut f = test_frag("正文内容", Some("主题"));
        f.summary = Some("一句话摘要".into());
        f.entities = vec!["实体A".into()];
        f.tags = vec!["标签1".into()];
        let text = fragment_embed_text(&f);
        for part in ["主题", "一句话摘要", "正文内容", "实体A", "标签1"] {
            assert!(text.contains(part), "缺少 {part}: {text}");
        }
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
    fn cat_color(cat: &str) -> &'static str {
        match cat {
            "项目" => "#4C5E9C",
            "随想" => "#A8752C",
            "知识" => "#2F7A68",
            "待办" => "#BF5B3F",
            _ => "#8A918C",
        }
    }
    fn short_date(v: Option<&serde_json::Value>) -> String {
        let raw = v.and_then(|x| x.as_str()).unwrap_or("");
        let bytes = raw.as_bytes();
        if bytes.len() >= 10 && bytes[4] == b'-' && bytes[7] == b'-' {
            format!("{}.{}", &raw[5..7], &raw[8..10])
        } else {
            raw.chars().take(10).collect()
        }
    }
    let themes: Vec<(String, u64, String)> = summary
        .get("themes")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let topic = text_of(t.get("topic"));
                    if topic.is_empty() {
                        None
                    } else {
                        Some((
                            topic,
                            t.get("count").and_then(|c| c.as_u64()).unwrap_or(0),
                            text_of(t.get("cat")),
                        ))
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let comp_v = summary.get("composition").or_else(|| summary.get("by_category"));
    let comp_num = |key: &str| comp_v.and_then(|c| c.get(key)).and_then(|x| x.as_u64()).unwrap_or(0);
    let comp = (comp_num("proj"), comp_num("think"), comp_num("know"), comp_num("todo"));

    #[derive(Default)]
    struct PubBucket {
        label: String,
        count: u64,
        proj: u64,
        think: u64,
        know: u64,
        todo: u64,
    }
    let rhythm_buckets: Vec<PubBucket> = summary
        .get("rhythm")
        .and_then(|r| r.get("buckets"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|b| {
                    let n = |k: &str| b.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
                    PubBucket {
                        label: text_of(b.get("label")),
                        count: n("count"),
                        proj: n("proj"),
                        think: n("think"),
                        know: n("know"),
                        todo: n("todo"),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let rhythm_total: u64 = rhythm_buckets.iter().map(|b| b.count).sum();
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
    #[derive(Clone, Default)]
    struct PubHighlight {
        ref_no: u64,
        cat: String,
        topic: String,
        text: String,
        date: String,
    }
    let source_items: Vec<PubHighlight> = summary
        .get("sources")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| {
                    let n = s.get("ref").and_then(|x| x.as_u64())?;
                    let text = s
                        .get("summary")
                        .and_then(|x| x.as_str())
                        .or_else(|| s.get("topic").and_then(|x| x.as_str()))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if text.is_empty() {
                        return None;
                    }
                    Some(PubHighlight {
                        ref_no: n,
                        cat: text_of(s.get("cat")),
                        topic: text_of(s.get("topic")),
                        text,
                        date: short_date(s.get("created_at")),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let sources: Vec<(u64, String)> = source_items
        .iter()
        .map(|s| (s.ref_no, s.text.clone()))
        .collect();
    let mut highlights: Vec<PubHighlight> = summary
        .get("highlights")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|h| {
                    let text = text_of(h.get("text")).chars().take(140).collect::<String>();
                    if text.is_empty() {
                        return None;
                    }
                    Some(PubHighlight {
                        ref_no: h.get("ref").and_then(|x| x.as_u64()).unwrap_or(0),
                        cat: text_of(h.get("cat")),
                        topic: text_of(h.get("topic")),
                        text,
                        date: short_date(h.get("created_at")),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if highlights.is_empty() {
        highlights = source_items.iter().take(4).cloned().collect();
    }
    let stats = summary.get("stats");
    let stat_num = |key: &str| stats.and_then(|s| s.get(key)).and_then(|v| v.as_u64()).unwrap_or(0);
    let active_days = stat_num("active_days");
    let continuous_days = stat_num("continuous_days");
    let active_day = stats.and_then(|s| s.get("active_day")).filter(|v| v.is_object());
    let active_day_label = text_of(active_day.and_then(|v| v.get("label")));
    let active_day_date = text_of(active_day.and_then(|v| v.get("date")));
    let active_day_count = active_day.and_then(|v| v.get("count")).and_then(|v| v.as_u64()).unwrap_or(0);
    let peak_hour = stats.and_then(|s| s.get("peak_hour")).filter(|v| v.is_object());
    let peak_hour_label = text_of(peak_hour.and_then(|v| v.get("label")));
    let peak_hour_count = peak_hour.and_then(|v| v.get("count")).and_then(|v| v.as_u64()).unwrap_or(0);
    let top_tags: Vec<(String, u64)> = stats
        .and_then(|s| s.get("top_tags"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let tag = text_of(t.get("tag"));
                    if tag.is_empty() {
                        None
                    } else {
                        Some((tag, t.get("count").and_then(|c| c.as_u64()).unwrap_or(0)))
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    fn cover_svg(total: u64, comp: (u64, u64, u64, u64), theme_count: usize) -> String {
        let layers = [
            ("#4C5E9C", comp.0),
            ("#A8752C", comp.1),
            ("#2F7A68", comp.2),
            ("#BF5B3F", comp.3),
        ];
        let sum: u64 = layers.iter().map(|l| l.1).sum();
        let denom = sum.max(1) as f64;
        let mut acc = 0.0f64;
        let mut paths = String::new();
        for (i, (color, value)) in layers.iter().enumerate() {
            let frac = if sum > 0 { *value as f64 / denom } else { 0.25 };
            let h = (frac * 88.0).max(8.0);
            let y = 178.0 - acc - h;
            acc += h;
            let dir = if i % 2 == 0 { 1.0 } else { -1.0 };
            let wave = dir * (4.0 + ((i * 3) % 5) as f64);
            let d = format!(
                "M0 {:.1} C 72 {:.1}, 150 {:.1}, 320 {:.1} L 320 {:.1} C 220 {:.1}, 90 {:.1}, 0 {:.1} Z",
                y + 6.0,
                y - wave,
                y + wave,
                y + 4.0,
                y + h + 4.0,
                y + h - wave,
                y + h + wave,
                y + h
            );
            paths.push_str(&format!(
                "<path d=\"{}\" fill=\"{}\" opacity=\".86\" stroke=\"#1F2421\" stroke-width=\".8\"/>",
                d, color
            ));
        }
        let seed = (total + theme_count as u64 * 3) % 9;
        format!(
            r##"<svg class="mg-cover-art" viewBox="0 0 320 200" role="img" aria-label="本期沉积层插画"><defs><pattern id="mg-dots" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="1.2" cy="1.2" r=".65" fill="#1F2421" opacity=".09"/></pattern></defs><rect x="0" y="0" width="320" height="200" rx="4" fill="#EFE8D9"/><rect x="0" y="0" width="320" height="200" rx="4" fill="url(#mg-dots)"/><circle cx="252" cy="50" r="34" fill="#E7D6B8" stroke="#1F2421" stroke-width="1" opacity=".9"/><path d="M52 48 Q 135 8 226 43" fill="none" stroke="#1F2421" stroke-width="1" opacity=".35"/><g stroke="#1F2421" stroke-width="1" fill="none" opacity=".58"><line x1="42" y1="138" x2="42" y2="34"/><path d="M42 {} C 30 {}, 25 {}, 34 {}"/><path d="M42 {} C 56 {}, 60 {}, 50 {}"/><path d="M42 {} C 29 {}, 24 {}, 33 {}"/><path d="M42 {} C 57 {}, 61 {}, 52 {}"/></g>{}<line x1="0" y1="192" x2="320" y2="192" stroke="#1F2421" stroke-width="1"/><text x="12" y="187" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="8" letter-spacing="1.4" fill="#1F2421">DEPOSIT · {:02}</text><text x="308" y="187" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="8" letter-spacing="1.2" fill="#1F2421">THEMES {}</text></svg>"##,
            54 + seed, 48 + seed, 38 + seed, 31 + seed,
            66 + seed, 60 + seed, 49 + seed, 43 + seed,
            78 + seed, 72 + seed, 62 + seed, 56 + seed,
            92 + seed, 86 + seed, 74 + seed, 68 + seed,
            paths, total, theme_count
        )
    }

    let mut body_html = String::new();
    if !lead.is_empty() || !paragraphs.is_empty() {
        body_html.push_str("<section class=\"mg-hero\">");
        if total > 0 {
            body_html.push_str(&format!(
                "<aside class=\"mg-kpi\"><div class=\"mg-num\">{total:02}</div><div class=\"mg-kpi-label\">{}新增碎片</div>{}{}</aside>",
                if is_daily { "当日" } else { "本周" },
                if delta_label.is_empty() { String::new() } else { format!("<span class=\"mg-delta\">{}</span>", esc(&delta_label)) },
                cover_svg(total, comp, themes.len())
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
        let mut stat_cells: Vec<(String, String)> = Vec::new();
        if active_days > 0 {
            stat_cells.push((active_days.to_string(), "活跃天数".to_string()));
        }
        if continuous_days > 0 {
            stat_cells.push((continuous_days.to_string(), "最长连续沉积（天）".to_string()));
        }
        if !is_daily && !active_day_label.is_empty() {
            let mut label = format!("最活跃日");
            if !active_day_date.is_empty() {
                label.push_str(&format!(" · {}", active_day_date));
            }
            if active_day_count > 0 {
                label.push_str(&format!(" · {} 条", active_day_count));
            }
            stat_cells.push((active_day_label.clone(), label));
        }
        if !peak_hour_label.is_empty() {
            let label = if peak_hour_count > 0 {
                format!("最集中时段 · {} 条", peak_hour_count)
            } else {
                "最集中时段".to_string()
            };
            stat_cells.push((peak_hour_label.clone(), label));
        }
        if !stat_cells.is_empty() {
            body_html.push_str("<div class=\"mg-stats-strip\">");
            for (value, label) in &stat_cells {
                body_html.push_str(&format!(
                    "<div><b>{}</b><span>{}</span></div>",
                    esc(value),
                    esc(label)
                ));
            }
            body_html.push_str("</div>");
        }
        if !top_tags.is_empty() {
            body_html.push_str("<div class=\"mg-top-tags\"><span class=\"mg-tags-label\">高频标签</span>");
            for (tag, count) in &top_tags {
                body_html.push_str(&format!(
                    "<em>#{}{}</em>",
                    esc(tag),
                    if *count > 1 { format!(" ×{}", count) } else { String::new() }
                ));
            }
            body_html.push_str("</div>");
        }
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
        for (topic, count, _) in &themes {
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
    if !rhythm_buckets.is_empty() && rhythm_total > 0 {
        let max = rhythm_buckets.iter().map(|b| b.count).max().unwrap_or(1).max(1) as f64;
        body_html.push_str(&format!(
            "<section class=\"mg-section\"><div class=\"mg-kicker\"><span>{}</span><span>DEPOSIT RHYTHM</span></div><div class=\"rhythm-chart\">",
            if is_daily { "一天沉积节奏" } else { "一周沉积节奏" }
        ));
        for b in &rhythm_buckets {
            let h = if b.count > 0 { ((b.count as f64 / max) * 94.0).round().max(5.0) } else { 2.0 };
            let mut segs = String::new();
            if b.count > 0 {
                for (key, n, color) in [
                    ("proj", b.proj, "#4C5E9C"),
                    ("think", b.think, "#A8752C"),
                    ("know", b.know, "#2F7A68"),
                    ("todo", b.todo, "#BF5B3F"),
                ] {
                    if n > 0 {
                        segs.push_str(&format!(
                            "<span style=\"flex-grow:{};background:{}\" data-k=\"{}\"></span>",
                            n, color, key
                        ));
                    }
                }
            }
            body_html.push_str(&format!(
                "<div class=\"rhythm-col\" title=\"{} · {} 条\"><div class=\"rhythm-count\">{}</div><div class=\"rhythm-bar\" style=\"height:{}px;opacity:{}\">{}</div><div class=\"rhythm-label\">{}</div></div>",
                esc(&b.label),
                b.count,
                if b.count > 0 { b.count.to_string() } else { String::new() },
                h,
                if b.count > 0 { 1.0 } else { 0.35 },
                segs,
                esc(&b.label)
            ));
        }
        body_html.push_str("</div></section>");
    }
    if !themes.is_empty() {
        let visible: Vec<&(String, u64, String)> = themes.iter().take(10).collect();
        let max = visible.iter().map(|t| t.1).max().unwrap_or(1).max(1) as f64;
        body_html.push_str(
            "<section class=\"mg-section\"><div class=\"mg-kicker\"><span>主题书架</span><span>THEME SHELF</span></div><div class=\"mg-bookshelf\">",
        );
        for (i, (topic, count, cat)) in visible.iter().enumerate() {
            let c = (*count).max(1);
            let units: f64 = topic
                .chars()
                .map(|ch| {
                    let code = ch as u32;
                    let wide = (0x2e80..=0x9fff).contains(&code)
                        || (0xf900..=0xfaff).contains(&code)
                        || (0xff00..=0xffef).contains(&code);
                    if wide { 1.0 } else { 0.56 }
                })
                .sum();
            let font_size = if units > 10.0 { 9.0 } else { 10.5 };
            let text_px = (units * (font_size + 1.0)).ceil() as u64;
            let base_h = (62.0 + (c as f64 / max) * 42.0 + ((i * 7) % 9) as f64).round() as u64;
            let h = base_h.max(text_px + 34);
            let w = ((32.0 + (c as f64 / max) * 22.0).round() as u64)
                .max((font_size + 18.0).ceil() as u64);
            body_html.push_str(&format!(
                "<div class=\"shelf-book\" title=\"{} × {}\" style=\"height:{}px;width:{}px;background:{}\"><span class=\"shelf-book-title\" style=\"font-size:{}px\">{}</span><em>{}</em></div>",
                esc(topic),
                count,
                h,
                w,
                cat_color(cat),
                font_size,
                esc(topic),
                count
            ));
        }
        body_html.push_str("</div></section>");
    }
    if !highlights.is_empty() {
        body_html.push_str(
            "<section class=\"mg-section\"><div class=\"mg-kicker\"><span>本期高光</span><span>SELECTED FRAGMENTS</span></div><div class=\"mg-hl-grid\">",
        );
        for (i, h) in highlights.iter().enumerate() {
            let ref_no = if h.ref_no > 0 { h.ref_no } else { (i + 1) as u64 };
            let meta = if h.topic.is_empty() {
                if h.cat.is_empty() { "碎片".to_string() } else { h.cat.clone() }
            } else if h.cat.is_empty() {
                format!("#{}", h.topic)
            } else {
                format!("{} · #{}", h.cat, h.topic)
            };
            body_html.push_str(&format!(
                "<div class=\"hl-card\"><span class=\"hl-bar\" style=\"background:{}\"></span><div class=\"hl-meta\"><span>{}</span><em>REF {:02}</em></div><p class=\"hl-text\">「{}」</p><div class=\"hl-foot\"><span>{}</span></div></div>",
                cat_color(&h.cat),
                esc(&meta),
                ref_no,
                esc(&h.text),
                esc(&h.date)
            ));
        }
        body_html.push_str("</div></section>");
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
  .mg-stats-strip{{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-top:22px}}
  .mg-stats-strip>div{{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--line);border-radius:2px;background:rgba(255,253,247,.45)}}
  .mg-stats-strip b{{font-family:'Noto Serif SC','Songti SC',serif;font-size:18px;font-weight:600;line-height:1.25;color:var(--ink)}}
  .mg-stats-strip span{{font-family:'JetBrains Mono','SF Mono',monospace;font-size:9px;letter-spacing:.5px;color:var(--ink3)}}
  .mg-top-tags{{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px}}
  .mg-tags-label{{font-family:'JetBrains Mono','SF Mono',monospace;font-size:9px;letter-spacing:1px;text-transform:uppercase;color:var(--ink3)}}
  .mg-top-tags em{{padding:3px 8px;border:1px solid var(--line);border-radius:2px;font-family:'JetBrains Mono','SF Mono',monospace;font-size:10px;font-style:normal;color:var(--ink2);background:rgba(255,253,247,.5)}}
  .mg-cover-art{{display:block;width:100%;max-width:200px;height:auto;margin-top:16px;border:1px solid var(--line);border-radius:3px;box-shadow:0 6px 16px -12px rgba(31,36,33,.35)}}
  .mg-kicker{{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;font-family:'JetBrains Mono','SF Mono',monospace;font-size:9.5px;letter-spacing:1.5px;text-transform:uppercase;color:var(--ink3)}}
  .rhythm-chart{{display:flex;align-items:flex-end;gap:12px;height:140px;padding:6px 4px 0}}
  .rhythm-col{{flex:1;min-width:0;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:4px}}
  .rhythm-count{{height:13px;font-family:'JetBrains Mono',monospace;font-size:9px;color:var(--ink3)}}
  .rhythm-bar{{width:min(36px,72%);min-height:2px;display:flex;flex-direction:column-reverse;overflow:hidden;border-radius:2px 2px 0 0;background:rgba(31,36,33,.08)}}
  .rhythm-bar>span{{display:block;width:100%;flex-basis:0}}
  .rhythm-label{{font-family:'JetBrains Mono',monospace;font-size:9px;color:var(--ink3);white-space:nowrap}}
  .mg-bookshelf{{display:flex;align-items:flex-end;gap:7px;min-height:112px;padding:0 4px;overflow-x:auto;border-bottom:4px solid var(--ink);scrollbar-width:thin}}
  .shelf-book{{flex:0 0 auto;min-width:30px;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:7px 0 8px;border-radius:2px 2px 0 0;color:var(--paper);box-shadow:inset -4px 0 0 rgba(0,0,0,.16),0 2px 0 rgba(0,0,0,.12);font-family:'Noto Serif SC','Songti SC',serif}}
  .shelf-book-title{{writing-mode:vertical-rl;text-orientation:mixed;font-size:10.5px;line-height:1.25;letter-spacing:1px;white-space:nowrap}}
  .shelf-book em{{font-family:'JetBrains Mono',monospace;font-size:8.5px;font-style:normal;opacity:.84}}
  .mg-hl-grid{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}}
  .hl-card{{position:relative;display:flex;flex-direction:column;gap:8px;padding:14px 16px 12px 19px;border:1px solid var(--line);border-radius:2px;background:rgba(255,253,247,.55);overflow:hidden}}
  .hl-bar{{position:absolute;left:0;top:0;bottom:0;width:4px}}
  .hl-meta{{display:flex;justify-content:space-between;gap:8px;font-family:'JetBrains Mono',monospace;font-size:9px;letter-spacing:.4px;color:var(--ink3)}}
  .hl-meta em{{font-style:normal;flex-shrink:0}}
  .hl-text{{margin:0;font-family:'Noto Serif SC','Songti SC',serif;font-size:13.5px;line-height:1.75;color:var(--ink)}}
  .hl-foot{{display:flex;justify-content:space-between;gap:8px;font-family:'JetBrains Mono',monospace;font-size:9px;color:var(--ink3)}}
  .mono-foot{{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:28px;padding-top:12px;border-top:1px solid var(--line);font-family:'JetBrains Mono',monospace;font-size:9.5px;letter-spacing:1.2px;color:var(--ink3);text-transform:uppercase}}
  @media (max-width:720px){{.mg-hero{{grid-template-columns:1fr;gap:18px}}.mono-title-row{{align-items:flex-start}}.mono-right{{text-align:left}}.mg-hl-grid{{grid-template-columns:1fr}}.rhythm-chart{{gap:6px}}.rhythm-label{{font-size:8px}}}}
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
