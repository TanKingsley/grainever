use std::time::Instant;

use serde_json::{json, Value};
use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::ai::classify::classify;
use crate::ai::llm::{ProjectOptionInfo, ProjectPromptInfo};
use std::collections::HashMap;
use crate::crypto::{decrypt_fragment, encrypt_json, encrypt_text};
use crate::models::{Category, Fragment};
use crate::routes::ask::ensure_embedding;
use crate::routes::capture::fetch_and_summarize;
use crate::routes::fragments::broadcast_fragment;
use crate::state::AppState;

async fn load_project_prompt(
    state: &AppState,
    user_id: Uuid,
    project_id: Uuid,
) -> Option<ProjectPromptInfo> {
    let name: Option<String> = sqlx::query_scalar(
        "SELECT name FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(project_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await
    .ok()?;
    let name = name?;
    let (aliases, description): (Vec<String>, String) = sqlx::query_as(
        "SELECT aliases, description FROM projects WHERE id = $1 AND user_id = $2",
    )
    .bind(project_id)
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await
    .ok()??;
    let rows = sqlx::query_as::<_, (Option<String>, Vec<String>)>(
        "SELECT topic, tags FROM fragments
         WHERE user_id = $1 AND project_id = $2
           AND deleted_at IS NULL AND is_private = FALSE
         ORDER BY updated_at DESC
         LIMIT 120",
    )
    .bind(user_id)
    .bind(project_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let mut topic_counts: HashMap<String, usize> = HashMap::new();
    let mut tag_counts: HashMap<String, usize> = HashMap::new();
    for (topic, tags) in rows {
        if let Some(t) = topic.map(|x| x.trim().to_string()).filter(|x| !x.is_empty()) {
            *topic_counts.entry(t).or_insert(0) += 1;
        }
        for tag in tags {
            let t = tag.trim().to_string();
            if !t.is_empty() {
                *tag_counts.entry(t).or_insert(0) += 1;
            }
        }
    }
    let top = |map: HashMap<String, usize>, limit: usize| -> Vec<String> {
        let mut items: Vec<(String, usize)> = map.into_iter().collect();
        items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        items.into_iter().take(limit).map(|(s, _)| s).collect()
    };
    Some(ProjectPromptInfo {
        name,
        aliases,
        description,
        topics: top(topic_counts, 12),
        tags: top(tag_counts, 16),
    })
}

async fn load_project_options(state: &AppState, user_id: Uuid) -> Vec<ProjectOptionInfo> {
    let rows = sqlx::query_as::<_, (String, Vec<String>, String)>(
        "SELECT name, aliases, description FROM projects
         WHERE user_id = $1 AND archived_at IS NULL
         ORDER BY created_at ASC LIMIT 60",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    rows.into_iter()
        .map(|(name, aliases, description)| ProjectOptionInfo {
            name,
            aliases,
            description,
        })
        .collect()
}

async fn resolve_project_suggestion(
    state: &AppState,
    user_id: Uuid,
    suggested_name: &str,
) -> Option<(Uuid, String)> {
    let rows = sqlx::query_as::<_, (Uuid, String, Vec<String>)>(
        "SELECT id, name, aliases FROM projects
         WHERE user_id = $1 AND archived_at IS NULL",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .ok()?;
    let needle = suggested_name.trim();
    rows.into_iter().find_map(|(id, name, aliases)| {
        if name.eq_ignore_ascii_case(needle)
            || aliases.iter().any(|a| a.eq_ignore_ascii_case(needle))
        {
            Some((id, name))
        } else {
            None
        }
    })
}

type ProjectMatchOption = (Uuid, String, Vec<String>);

async fn load_project_match_options(state: &AppState, user_id: Uuid) -> Vec<ProjectMatchOption> {
    sqlx::query_as::<_, ProjectMatchOption>(
        "SELECT id, name, aliases FROM projects
         WHERE user_id = $1 AND archived_at IS NULL
         ORDER BY created_at ASC",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default()
}

fn project_candidate_match(haystack_lower: &str, candidate: &str) -> Option<usize> {
    let n = candidate.trim().to_lowercase();
    if n.is_empty() {
        return None;
    }
    let first_ascii = n
        .chars()
        .next()
        .map(|c| c.is_ascii_alphanumeric())
        .unwrap_or(false);
    let last_ascii = n
        .chars()
        .last()
        .map(|c| c.is_ascii_alphanumeric())
        .unwrap_or(false);
    for (idx, m) in haystack_lower.match_indices(&n) {
        let before = haystack_lower[..idx].chars().last();
        let after = haystack_lower[idx + m.len()..].chars().next();
        if first_ascii
            && before
                .map(|c| c.is_ascii_alphanumeric())
                .unwrap_or(false)
        {
            continue;
        }
        if last_ascii
            && after
                .map(|c| c.is_ascii_alphanumeric())
                .unwrap_or(false)
        {
            continue;
        }
        return Some(idx);
    }
    None
}

/// 在正文中按项目名/别名做确定性匹配（忽略大小写，拉丁词要求词边界外的开头/中文相邻可匹配）
fn match_project_text(
    options: &[ProjectMatchOption],
    text: &str,
) -> Option<(Uuid, String)> {
    let trimmed = text.trim();
    if trimmed.is_empty() || options.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let mut best: Option<(usize, usize, Uuid, String)> = None;
    for (id, name, aliases) in options {
        for cand in std::iter::once(name).chain(aliases.iter()) {
            let n = cand.trim().to_lowercase();
            let chars = n.chars().count();
            if chars < 2 || (n.is_ascii() && chars < 3) {
                continue;
            }
            let Some(idx) = project_candidate_match(&lower, &n) else {
                continue;
            };
            let score = if lower.starts_with(&n) {
                0
            } else {
                1 + idx
            };
            let better = match &best {
                None => true,
                Some((bs, bl, _, _)) => score < *bs || (score == *bs && chars > *bl),
            };
            if better {
                best = Some((score, chars, *id, name.clone()));
            }
        }
    }
    best.map(|(_, _, id, name)| (id, name))
}

/// 自动把正文中明确提到项目名/别名的碎片归入对应项目（返回匹配到的项目）
pub async fn match_project_in_text(
    state: &AppState,
    user_id: Uuid,
    text: &str,
) -> Option<(Uuid, String)> {
    let options = load_project_match_options(state, user_id).await;
    match_project_text(&options, text)
}

/// 启动时补归类历史未归属碎片（跳过用户手动取消项目归属的碎片）
pub async fn backfill_project_assignments(state: &AppState) -> anyhow::Result<u64> {
    let users: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT user_id FROM fragments
         WHERE deleted_at IS NULL AND project_id IS NULL AND is_private = FALSE",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut changed = 0u64;
    for uid in users {
        let options = load_project_match_options(state, uid).await;
        if options.is_empty() {
            continue;
        }
        let rows = sqlx::query_as::<_, Fragment>(
            "SELECT * FROM fragments
             WHERE user_id = $1 AND deleted_at IS NULL AND project_id IS NULL AND is_private = FALSE
               AND COALESCE(meta->>'project_manual_unassigned', '') <> 'true'
             ORDER BY created_at DESC
             LIMIT 1000",
        )
        .bind(uid)
        .fetch_all(&state.pool)
        .await?;
        for f in rows {
            let text = format!("{} {}", f.content, f.raw_text);
            let Some((pid, _)) = match_project_text(&options, &text) else {
                continue;
            };
            let affected = sqlx::query(
                "UPDATE fragments
                 SET project_id = $1,
                     meta = COALESCE(meta, '{}'::jsonb) - 'project_suggestion',
                     updated_at = now()
                 WHERE id = $2 AND user_id = $3 AND project_id IS NULL AND deleted_at IS NULL",
            )
            .bind(pid)
            .bind(f.id)
            .bind(uid)
            .execute(&state.pool)
            .await?
            .rows_affected();
            changed += affected;
        }
        if changed > 0 {
            tracing::info!("[项目] 历史碎片自动归类 user={uid} 累计={changed}");
        }
    }
    Ok(changed)
}

/// 异步加工一个碎片：语音转写 / 图片理解 / 链接抓取总结 → AI 理解归类 → 写回并广播 → 向量化
/// 由创建接口、启动恢复任务异步调用；不阻塞用户请求。
pub async fn process_fragment(state: AppState, id: Uuid, user_id: Uuid) {
    let _ = process_fragment_and_get(state, id, user_id).await;
}

/// 异步加工并返回完成后的碎片（供微信公众号主动推送等需要拿到结果的调用方使用）
pub async fn process_fragment_and_get(state: AppState, id: Uuid, user_id: Uuid) -> Option<Fragment> {
    match process_inner(&state, id, user_id).await {
        Ok(Some(done)) => {
            broadcast_fragment(&state, user_id, "upsert", &done);
            if !done.is_private
                && state.llm_for(user_id).await.map(|l| l.has_embed()).unwrap_or(false)
            {
                let st = state.clone();
                let frag = done.clone();
                tokio::spawn(async move {
                    if let Err(e) = ensure_embedding(&st, &frag).await {
                        tracing::warn!("[异步加工] 向量化失败 fragment={}: {e}", frag.id);
                    }
                });
            }
            Some(done)
        }
        Ok(None) => {
            tracing::info!("[异步加工] 记录已被删除或无需处理，跳过 fragment={id}");
            None
        }
        Err(e) => {
            tracing::error!("[异步加工] 失败 fragment={id}: {e}");
            let updated = sqlx::query_as::<_, Fragment>(
                "UPDATE fragments
                 SET status = 'failed',
                     meta = jsonb_set(COALESCE(meta, '{}'::jsonb), '{error}', to_jsonb($2::text))
                 WHERE id = $1 AND deleted_at IS NULL
                 RETURNING *",
            )
            .bind(id)
            .bind(e.to_string())
            .fetch_optional(&state.pool)
            .await;
            if let Ok(Some(mut f)) = updated {
                decrypt_fragment(&state.cipher, &mut f);
                broadcast_fragment(&state, user_id, "upsert", &f);
            }
            None
        }
    }
}

async fn process_inner(state: &AppState, id: Uuid, user_id: Uuid) -> anyhow::Result<Option<Fragment>> {
    let Some(mut frag) = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE id = $1 AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    else {
        return Ok(None);
    };
    decrypt_fragment(&state.cipher, &mut frag);
    if frag.status != "processing" {
        return Ok(None);
    }

    let started = Instant::now();
    let kind = frag.kind.clone();
    let mut content = frag.content.clone();
    let mut raw_text = frag.raw_text.clone();
    let mut meta: Value = if frag.meta.is_object() {
        frag.meta.clone()
    } else {
        json!({})
    };
    // 用户在输入框用 /todo、#主题 等前缀显式指定的覆盖值，优先于 AI 预测
    let override_cat = meta
        .get("override")
        .and_then(|o| o.get("cat"))
        .and_then(|v| v.as_str())
        .and_then(|s| match s {
            "proj" => Some(Category::Proj),
            "think" => Some(Category::Think),
            "know" => Some(Category::Know),
            "todo" => Some(Category::Todo),
            _ => None,
        });
    let override_topic = meta
        .get("override")
        .and_then(|o| o.get("topic"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let is_placeholder = |s: &str| s.trim().is_empty() || s.trim().starts_with('（') && s.contains("正在");
    let meta_str = |m: &Value, key: &str| m.get(key).and_then(|v| v.as_str()).map(|s| s.to_string());
    let set_meta = |m: &mut Value, key: &str, val: Value| {
        if let Some(obj) = m.as_object_mut() {
            obj.insert(key.to_string(), val);
        }
    };

    // 私密防火墙：打开 is_private 后不调用任何外部模型 / 网络抓取 / 向量化，
    // 仅做本地规则分类与摘要，内容安静留在时间线里。
    if frag.is_private {
        let is_placeholder = |s: &str| s.trim().is_empty() || (s.trim().starts_with('（') && s.contains("正在"));
        if is_placeholder(&content) {
            content = if !raw_text.trim().is_empty() {
                raw_text.clone()
            } else {
                match kind.as_str() {
                    "voice" => "（私密语音，未进行 AI 转写）".to_string(),
                    "image" => "（私密图片，未进行 AI 识别）".to_string(),
                    "link" => raw_text.clone(),
                    _ => "（私密内容）".to_string(),
                }
            };
            raw_text = content.clone();
        }
        if raw_text.trim().is_empty() {
            raw_text = content.clone();
        }
        let text_for_ai = if raw_text.trim().is_empty() { &content } else { &raw_text };
        let c = crate::ai::classify::classify(text_for_ai, &kind);
        let final_cat = override_cat.or(Some(c.cat));
        let final_topic = override_topic.unwrap_or_else(|| c.topic.clone());
        let stored_content = encrypt_text(&state.cipher, &content);
        let stored_raw = encrypt_text(&state.cipher, &raw_text);
        let stored_summary = encrypt_text(&state.cipher, &c.summary);
        let stored_meta = encrypt_json(&state.cipher, &meta);
        let updated = sqlx::query_as::<_, Fragment>(
            "UPDATE fragments SET
                status = 'done',
                content = $2,
                raw_text = $3,
                summary = $4,
                entities = $5,
                cat = $6,
                topic = $7,
                tags = $8,
                due_label = $9,
                meta = $10
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING *",
        )
        .bind(id)
        .bind(&stored_content)
        .bind(&stored_raw)
        .bind(&stored_summary)
        .bind(&c.entities)
        .bind(final_cat)
        .bind(&final_topic)
        .bind(&c.tags)
        .bind(&c.due_label)
        .bind(&stored_meta)
        .fetch_optional(&state.pool)
        .await?;
        let updated = apply_derived_due_at(
            state,
            updated,
            text_for_ai,
            c.due_label.as_deref(),
            frag.created_at,
        )
        .await;
        tracing::info!(
            "[异步加工] 私密内容已跳过 AI 处理 fragment={} kind={} 耗时={}ms",
            id,
            kind,
            started.elapsed().as_millis()
        );
        return Ok(updated);
    }

    match kind.as_str() {
        "voice" => {
            let dur = meta_str(&meta, "dur").unwrap_or_else(|| "0:00".into());
            let supplement = meta_str(&meta, "supplement").unwrap_or_default();
            let supplement = supplement.trim().to_string();
            let already_transcribed = meta
                .get("transcribed")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let mut transcribed = already_transcribed;
            if !already_transcribed {
            if let (Some(key), Some(storage)) = (meta_str(&meta, "audioKey"), state.storage.as_ref()) {
                match storage.get(&key).await {
                    Ok((bytes, ct)) => {
                        let llm_arc = state.llm_for(user_id).await;
                        if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_asr()) {
                            let mime = ct.split(';').next().unwrap_or(&ct).to_string();
                            let filename = key.rsplit('/').next().unwrap_or("voice.m4a").to_string();
                            match llm.transcribe(bytes, &filename, &mime).await {
                                Ok(text) if !text.trim().is_empty() => {
                                    let transcribed_text = text.trim().to_string();
                                    // 客户端可能已经先转写并放入正文/附言（旧版桌面宠物不会带 transcribed 标记），
                                    // 若附言里已包含转写文本就不再重复追加
                                    let already_in_supplement = !supplement.is_empty()
                                        && supplement.contains(&transcribed_text);
                                    raw_text = if supplement.is_empty() {
                                        transcribed_text.clone()
                                    } else if already_in_supplement {
                                        supplement.clone()
                                    } else {
                                        format!("{supplement}\n{transcribed_text}")
                                    };
                                    content = raw_text.clone();
                                    transcribed = true;
                                    set_meta(
                                        &mut meta,
                                        "src",
                                        json!(if supplement.is_empty() {
                                            format!("语音 {dur}")
                                        } else {
                                            format!("语音 {dur} · 附言")
                                        }),
                                    );
                                }
                                Ok(_) => {}
                                Err(e) => tracing::warn!("[异步加工] 语音转写失败 fragment={id}: {e}"),
                            }
                        }
                    }
                    Err(e) => tracing::warn!("[异步加工] 读取音频失败 fragment={id}: {e}"),
                }
            }
            }
            if !transcribed {
                if is_placeholder(&content) {
                    let placeholder = format!("（语音已保存 {dur}，待配置 ASR 转写）");
                    content = if supplement.is_empty() {
                        placeholder.clone()
                    } else {
                        format!("{supplement}\n{placeholder}")
                    };
                    raw_text = content.clone();
                }
                set_meta(&mut meta, "src", json!("语音"));
            } else if already_transcribed && !supplement.is_empty() {
                set_meta(&mut meta, "src", json!(format!("语音 {dur} · 附言")));
            }
            if let Some(obj) = meta.as_object_mut() {
                obj.remove("supplement");
            }
        }
        "image" => {
            let name = meta_str(&meta, "name").unwrap_or_else(|| "图片".into());
            let supplement = meta_str(&meta, "supplement").unwrap_or_default();
            let supplement = supplement.trim().to_string();
            let mut ocr_text = String::new();
            if let (Some(key), Some(storage)) = (meta_str(&meta, "ocrKey"), state.storage.as_ref()) {
                match storage.get(&key).await {
                    Ok((bytes, ct)) => {
                        let llm_arc = state.llm_for(user_id).await;
                        if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_vision()) {
                            let mime = ct.split(';').next().unwrap_or(&ct).to_string();
                            match llm.describe_image(&bytes, &mime).await {
                                Ok(text) if !text.trim().is_empty() => ocr_text = text.trim().to_string(),
                                Ok(_) => {}
                                Err(e) => tracing::warn!("[异步加工] 图片理解失败 fragment={id}: {e}"),
                            }
                        }
                    }
                    Err(e) => tracing::warn!("[异步加工] 读取图片失败 fragment={id}: {e}"),
                }
            }
            if ocr_text.is_empty() && supplement.is_empty() {
                content = format!("（图片已保存：{name}，待配置视觉模型理解）");
                raw_text = content.clone();
            } else {
                content = [supplement.as_str(), ocr_text.as_str()]
                    .iter()
                    .filter(|s| !s.is_empty())
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("\n");
                raw_text = if ocr_text.is_empty() {
                    content.clone()
                } else {
                    ocr_text.clone()
                };
            }
            let src = if !supplement.is_empty() {
                "图片 · 附图说明"
            } else if !ocr_text.is_empty() {
                "图片 OCR"
            } else {
                "图片"
            };
            set_meta(&mut meta, "src", json!(src));
            if let Some(obj) = meta.as_object_mut() {
                obj.remove("supplement");
            }
        }
        "link" => {
            let url = meta
                .get("link")
                .and_then(|l| {
                    l.get("url")
                        .and_then(|u| u.as_str())
                        .or_else(|| l.as_str())
                })
                .unwrap_or("")
                .to_string();
            let supplement = meta_str(&meta, "supplement").unwrap_or_default();
            let supplement = supplement.trim().to_string();
            if !url.is_empty() {
                match fetch_and_summarize(state, user_id, &url).await {
                    Ok(info) => {
                        let base = if info.summary.is_empty() {
                            info.title.clone()
                        } else if info.summary.starts_with(&info.title) {
                            info.summary.clone()
                        } else {
                            format!("{}：{}", info.title, info.summary)
                        };
                        content = if supplement.is_empty() {
                            base
                        } else {
                            format!("{base}\n补充：{supplement}")
                        };
                        raw_text = if info.excerpt.is_empty() {
                            content.clone()
                        } else {
                            info.excerpt.clone()
                        };
                        let src = if info.ai_summarized { "网页摘要" } else { "网页剪藏" };
                        set_meta(&mut meta, "link", serde_json::to_value(&info).unwrap_or(Value::Null));
                        set_meta(&mut meta, "src", json!(src));
                    }
                    Err(e) => {
                        tracing::warn!("[异步加工] 链接解析失败 fragment={id} url={url}: {e:?}");
                        content = if supplement.is_empty() {
                            format!("{url}\n（链接解析失败：{e}）")
                        } else {
                            format!("{supplement}\n{url}")
                        };
                        raw_text = url.clone();
                        set_meta(&mut meta, "src", json!("网页链接"));
                    }
                }
            }
            if let Some(obj) = meta.as_object_mut() {
                obj.remove("supplement");
            }
        }
        _ => {}
    }

    if content.trim().is_empty() {
        anyhow::bail!("内容为空，无法加工");
    }

    // AI 理解（配置了模型走 LLM，否则规则兜底）
    let text_for_ai = if raw_text.trim().is_empty() {
        content.clone()
    } else {
        raw_text.clone()
    };
    // 已有项目优先：正文明确提到项目名/别名时直接归属，再交给模型理解（提示词也带上项目名）
    let mut effective_project_id = frag.project_id;
    if effective_project_id.is_none() && !frag.is_private {
        let manual_unassigned = frag
            .meta
            .get("project_manual_unassigned")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if !manual_unassigned {
            if let Some((pid, _)) =
                match_project_in_text(state, user_id, &format!("{} {}", content, raw_text)).await
            {
                effective_project_id = Some(pid);
                tracing::info!(
                    "[项目] 规则匹配自动归属 fragment={} project_id={pid}",
                    frag.id
                );
            }
        }
    }
    let project_ctx = if let Some(pid) = effective_project_id {
        load_project_prompt(state, user_id, pid).await
    } else {
        None
    };
    let project_options = if effective_project_id.is_none() {
        load_project_options(state, user_id).await
    } else {
        Vec::new()
    };
    let mut suggestion: Option<(Uuid, String, String)> = None;
    let c = if let Some(llm) = state
        .llm_for(user_id)
        .await
        .as_deref()
        .filter(|l| l.has_chat())
    {
        match llm
            .understand_with_context(
                &text_for_ai,
                &kind,
                project_ctx.as_ref(),
                &project_options,
            )
            .await
        {
            Ok(out) => {
                let mut c = out.classification;
                if effective_project_id.is_none() {
                    if let Some(name) = out.suggested_project.as_deref() {
                        if let Some((pid, pname)) =
                            resolve_project_suggestion(state, user_id, name).await
                        {
                            effective_project_id = Some(pid);
                            tracing::info!(
                                "[项目] AI 自动归属 fragment={} project={}",
                                frag.id,
                                pname
                            );
                            let _ = &mut suggestion;
                        }
                    }
                }
                // `/项目名` 覆盖主题时，保留模型识别出的原主题到标签，避免信息丢失
                if let Some(ov_topic) = override_topic.as_deref() {
                    let old_topic = c.topic.trim().to_string();
                    if !old_topic.is_empty()
                        && !old_topic.eq_ignore_ascii_case(ov_topic)
                        && !c.tags.iter().any(|t| t.eq_ignore_ascii_case(&old_topic))
                    {
                        c.tags.push(old_topic);
                        c.tags.truncate(5);
                    }
                }
                c
            }
            Err(e) => {
                tracing::warn!("LLM 理解失败，降级为规则版: {e}");
                classify(&text_for_ai, &kind)
            }
        }
    } else {
        classify(&text_for_ai, &kind)
    };
    let final_cat = override_cat.or(Some(c.cat));
    let final_topic = if let Some(t) = override_topic {
        t
    } else if frag.is_private {
        c.topic.clone()
    } else {
        crate::routes::topics::canonical_topic(state, user_id, &c.topic).await
    };
    if effective_project_id.is_some() {
        if let Some(obj) = meta.as_object_mut() {
            obj.remove("project_suggestion");
        }
    } else if let Some((pid, pname, reason)) = suggestion {
        set_meta(
            &mut meta,
            "project_suggestion",
            json!({ "project_id": pid, "name": pname, "reason": reason }),
        );
    } else if let Some(obj) = meta.as_object_mut() {
        obj.remove("project_suggestion");
    }

    let updated = sqlx::query_as::<_, Fragment>(
        "UPDATE fragments SET
            status = 'done',
            content = $2,
            raw_text = $3,
            summary = $4,
            entities = $5,
            cat = $6,
            topic = $7,
            tags = $8,
            due_label = $9,
            meta = $10,
            project_id = COALESCE(project_id, $11)
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(id)
    .bind(&content)
    .bind(&raw_text)
    .bind(&c.summary)
    .bind(&c.entities)
    .bind(final_cat)
    .bind(&final_topic)
    .bind(&c.tags)
    .bind(&c.due_label)
    .bind(&meta)
    .bind(effective_project_id)
    .fetch_optional(&state.pool)
    .await?;
    let updated = apply_derived_due_at(
        state,
        updated,
        &text_for_ai,
        c.due_label.as_deref(),
        frag.created_at,
    )
    .await;

    if let Some(f) = &updated {
        tracing::info!(
            "[异步加工] 完成 fragment={} kind={} 归属={} 主题={} 摘要=「{}」 耗时={}ms",
            f.id,
            f.kind,
            f.cat.map(|x| x.label()).unwrap_or("未分类"),
            f.topic.as_deref().unwrap_or("-"),
            f.summary.as_deref().unwrap_or("").chars().take(30).collect::<String>(),
            started.elapsed().as_millis()
        );
    }
    Ok(updated)
}

/// 编辑正文后的后台刷新：重新生成摘要 / 标签（保留用户手动设置的归属与主题），并更新向量
pub async fn refresh_after_edit(state: AppState, id: Uuid, user_id: Uuid) {
    let Ok(Some(mut frag)) = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE id = $1 AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await
    else {
        return;
    };
    decrypt_fragment(&state.cipher, &mut frag);
    let text = if frag.raw_text.trim().is_empty() {
        frag.content.clone()
    } else {
        frag.raw_text.clone()
    };
    let project_ctx = if frag.project_id.is_some() {
        load_project_prompt(&state, user_id, frag.project_id.unwrap()).await
    } else {
        None
    };
    let c = if frag.is_private {
        classify(&text, &frag.kind)
    } else if let Some(llm) = state
        .llm_for(user_id)
        .await
        .as_deref()
        .filter(|l| l.has_chat())
    {
        match llm
            .understand_with_context(&text, &frag.kind, project_ctx.as_ref(), &[])
            .await
        {
            Ok(out) => out.classification,
            Err(e) => {
                tracing::warn!("编辑后 LLM 理解失败，降级为规则版: {e}");
                classify(&text, &frag.kind)
            }
        }
    } else {
        classify(&text, &frag.kind)
    };
    let stored_summary = if frag.is_private {
        encrypt_text(&state.cipher, &c.summary)
    } else {
        c.summary.clone()
    };
    let updated = sqlx::query_as::<_, Fragment>(
        "UPDATE fragments SET summary = $2, entities = $3, tags = $4
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING *",
    )
    .bind(id)
    .bind(&stored_summary)
    .bind(&c.entities)
    .bind(&c.tags)
    .fetch_optional(&state.pool)
    .await;
    match updated {
        Ok(Some(mut f)) => {
            decrypt_fragment(&state.cipher, &mut f);
            broadcast_fragment(&state, user_id, "upsert", &f);
            if !f.is_private {
                if let Err(e) = ensure_embedding(&state, &f).await {
                    tracing::warn!("编辑后向量化失败 fragment={}: {e}", f.id);
                }
            }
            tracing::info!("[异步加工] 已刷新编辑后的摘要 fragment={id}");
        }
        Ok(None) => {}
        Err(e) => tracing::warn!("编辑后更新摘要失败 fragment={id}: {e}"),
    }
}


async fn apply_derived_due_at(
    state: &AppState,
    fragment: Option<Fragment>,
    text: &str,
    due_label: Option<&str>,
    created_at: DateTime<Utc>,
) -> Option<Fragment> {
    let mut frag = fragment?;
    if frag.cat == Some(crate::models::Category::Todo) && frag.due_at.is_none() {
        if let Some(due_at) = crate::timeparse::derive_due_at(text, due_label, created_at) {
            if let Ok(mut row) = sqlx::query_as::<_, Fragment>(
                "UPDATE fragments SET due_at = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING *",
            )
            .bind(frag.id)
            .bind(due_at)
            .fetch_one(&state.pool)
            .await
            {
                decrypt_fragment(&state.cipher, &mut row);
                return Some(row);
            }
        }
    }
    decrypt_fragment(&state.cipher, &mut frag);
    Some(frag)
}

/// 启动时给历史待办补推导 due_at
pub async fn backfill_todo_due_at(state: &AppState) -> anyhow::Result<u64> {
    let rows = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments
         WHERE cat = 'todo' AND due_at IS NULL AND deleted_at IS NULL",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut changed = 0u64;
    for mut f in rows {
        decrypt_fragment(&state.cipher, &mut f);
        let text = if f.raw_text.trim().is_empty() {
            f.content.clone()
        } else {
            f.raw_text.clone()
        };
        if text.trim_start().starts_with('（') || text.contains("待配置") {
            continue;
        }
        if let Some(due_at) =
            crate::timeparse::derive_due_at(&text, f.due_label.as_deref(), f.created_at)
        {
            sqlx::query("UPDATE fragments SET due_at = $2 WHERE id = $1 AND due_at IS NULL")
                .bind(f.id)
                .bind(due_at)
                .execute(&state.pool)
                .await?;
            changed += 1;
            tracing::info!(
                "[待办] 补推导提醒时间 fragment={} due_at={}",
                f.id,
                due_at.to_rfc3339()
            );
        }
    }
    Ok(changed)
}


#[cfg(test)]
mod project_match_tests {
    use super::*;

    #[test]
    fn matches_project_name_prefix_and_ignores_case() {
        let pid = Uuid::nil();
        let opts = vec![(pid, "GrainEver".to_string(), vec!["grain".to_string()])];
        assert_eq!(match_project_text(&opts, "grainever待办事项：1、windows").map(|x| x.1), Some("GrainEver".to_string()));
        assert_eq!(match_project_text(&opts, "关于 GrainEver 的笔记").map(|x| x.0), Some(pid));
        assert!(match_project_text(&opts, "mygrainevernment").is_none());
    }

    #[test]
    fn matches_alias_and_longest_candidate() {
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        let opts = vec![
            (a, "Grain".to_string(), vec![]),
            (b, "GrainEver".to_string(), vec![]),
        ];
        assert_eq!(match_project_text(&opts, "GrainEver 周报").map(|x| x.0), Some(b));
        let opts2 = vec![(a, "OctoEver".to_string(), vec!["八爪".to_string()])];
        assert_eq!(match_project_text(&opts2, "八爪项目今天进展").map(|x| x.0), Some(a));
    }
}
