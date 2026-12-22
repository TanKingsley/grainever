use std::time::Instant;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::ai::classify::classify;
use crate::models::{Category, Fragment};
use crate::routes::ask::ensure_embedding;
use crate::routes::capture::fetch_and_summarize;
use crate::routes::fragments::broadcast_fragment;
use crate::state::AppState;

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
            if let Ok(Some(f)) = updated {
                broadcast_fragment(&state, user_id, "upsert", &f);
            }
            None
        }
    }
}

async fn process_inner(state: &AppState, id: Uuid, user_id: Uuid) -> anyhow::Result<Option<Fragment>> {
    let Some(frag) = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments WHERE id = $1 AND deleted_at IS NULL",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    else {
        return Ok(None);
    };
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
        .bind(&content)
        .bind(&raw_text)
        .bind(&c.summary)
        .bind(&c.entities)
        .bind(final_cat)
        .bind(&final_topic)
        .bind(&c.tags)
        .bind(&c.due_label)
        .bind(&meta)
        .fetch_optional(&state.pool)
        .await?;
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
            let mut transcribed = false;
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
                                    raw_text = if supplement.is_empty() {
                                        transcribed_text.clone()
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
                            format!("（链接解析失败：{e}）")
                        } else {
                            supplement.clone()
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
    let c = if let Some(llm) = state
        .llm_for(user_id)
        .await
        .as_deref()
        .filter(|l| l.has_chat())
    {
        match llm.understand(&text_for_ai, &kind).await {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("LLM 理解失败，降级为规则版: {e}");
                classify(&text_for_ai, &kind)
            }
        }
    } else {
        classify(&text_for_ai, &kind)
    };
    let final_cat = override_cat.or(Some(c.cat));
    let final_topic = override_topic.unwrap_or_else(|| c.topic.clone());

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
    .bind(&content)
    .bind(&raw_text)
    .bind(&c.summary)
    .bind(&c.entities)
    .bind(final_cat)
    .bind(&final_topic)
    .bind(&c.tags)
    .bind(&c.due_label)
    .bind(&meta)
    .fetch_optional(&state.pool)
    .await?;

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
