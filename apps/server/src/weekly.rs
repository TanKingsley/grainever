use std::collections::HashMap;

use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Timelike, Utc, Weekday};
use serde_json::json;
use uuid::Uuid;

use crate::models::{Category, Fragment};
use crate::state::AppState;

pub fn week_start_of(date: NaiveDate) -> NaiveDate {
    date - Duration::days(date.weekday().num_days_from_monday() as i64)
}

fn remove_block_ci(html: &str, open: &str, close: &str) -> String {
    let mut out = html.to_string();
    loop {
        let lower = out.to_lowercase();
        let Some(start) = lower.find(open) else { break };
        let Some(rel_end) = lower[start..].find(close) else {
            out.truncate(start);
            break;
        };
        let end = start + rel_end + close.len();
        out.replace_range(start..end, "");
    }
    out
}

/// 剥离模型输出里的 markdown 代码围栏与首尾解释性废话，只留下 HTML 片段本身
fn strip_llm_html_leak(raw: &str) -> String {
    let mut t = raw.trim().to_string();
    // 优先取 ```html / ``` 围栏内的内容
    if let Some(pos) = t.find("```") {
        let after_fence = &t[pos + 3..];
        let after_fence = after_fence
            .strip_prefix("html")
            .or_else(|| after_fence.strip_prefix("HTML"))
            .unwrap_or(after_fence);
        t = after_fence.trim_start_matches(['\r', '\n']).to_string();
        if let Some(end) = t.find("```") {
            t.truncate(end);
        }
    }
    // 兜底：截取第一个 < 到最后一个 >
    let lower = t.to_lowercase();
    if let (Some(a), Some(b)) = (lower.find('<'), lower.rfind('>')) {
        if a < b {
            t = t[a..=b].to_string();
        }
    }
    t.trim().to_string()
}

/// 清洗模型生成的 HTML：剥离代码围栏/解释段，去掉脚本 / 样式 / 框架注入类标签，只保留安全的展示片段
pub(crate) fn sanitize_report_html(html: &str) -> String {
    let mut h = strip_llm_html_leak(html);
    for (open, close) in [
        ("<script", "</script>"),
        ("<style", "</style>"),
        ("<iframe", "</iframe>"),
        ("<object", "</object>"),
        ("<noscript", "</noscript>"),
    ] {
        h = remove_block_ci(&h, open, close);
    }
    // 去掉可能存在的文档外壳，只保留 body 内部片段
    let lower = h.to_lowercase();
    if let Some(body_start) = lower.find("<body") {
        if let Some(gt) = lower[body_start..].find('>') {
            let start = body_start + gt + 1;
            let end = lower[start..]
                .rfind("</body>")
                .map(|i| start + i)
                .unwrap_or(h.len());
            h = h[start..end].to_string();
        }
    }
    strip_event_handlers(&h)
}

/// 去掉内联事件属性（onclick= 等）
fn strip_event_handlers(h: &str) -> String {
    let lower = h.to_lowercase();
    let mut out = String::with_capacity(h.len());
    let mut idx = 0usize;
    while idx < h.len() {
        let Some(rel) = lower[idx..].find(" on") else {
            out.push_str(&h[idx..]);
            break;
        };
        let pos = idx + rel;
        out.push_str(&h[idx..pos]);
        let after_space = &h[pos + 1..];
        let name_len = after_space
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(after_space.len());
        let name = &after_space[..name_len];
        let rest = &after_space[name_len..];
        let trimmed_rest = rest.trim_start();
        if name.len() > 2 && name.to_ascii_lowercase().starts_with("on") && trimmed_rest.starts_with('=') {
            let eq_pos = name_len + (rest.len() - trimmed_rest.len());
            let after_eq = &trimmed_rest[1..];
            let lead = after_eq.len() - after_eq.trim_start().len();
            let v = &after_eq[lead..];
            let q = v.chars().next().filter(|c| *c == '"' || *c == '\'');
            let val_len = match q {
                Some(qc) => {
                    let a = &v[1..];
                    let e = a.find(qc).map(|i| i + 1).unwrap_or(a.len());
                    1 + e
                }
                None => v.find(|c: char| c.is_whitespace() || c == '>').unwrap_or(v.len()),
            };
            idx = pos + 1 + eq_pos + 1 + lead + val_len;
        } else {
            out.push(' ');
            idx = pos + 1;
        }
    }
    out
}

fn fmt_cat(cat: Category) -> &'static str {
    cat.label()
}

fn cat_color(cat: Category) -> &'static str {
    match cat {
        Category::Proj => "#4C5E9C",
        Category::Think => "#A8752C",
        Category::Know => "#2F7A68",
        Category::Todo => "#BF5B3F",
    }
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 未配置对话模型 / 模型失败时的模板版 HTML 报告
#[allow(clippy::too_many_arguments)]
fn template_report_html(
    period_label: &str,
    period_sub: &str,
    period_word: &str,
    total: usize,
    prev_total: usize,
    counts: &HashMap<Category, i64>,
    themes: &[(String, i64, Category)],
    todos: &[Fragment],
    forgot: Option<&Fragment>,
    rows: &[Fragment],
) -> String {
    let c = |cat: Category| counts.get(&cat).copied().unwrap_or(0);
    let sum: i64 = counts.values().sum();
    let pct = |cat: Category| {
        if sum > 0 {
            (c(cat) as f64 / sum as f64 * 100.0).round() as i64
        } else {
            0
        }
    };
    let diff = if total >= prev_total {
        format!("比上期多 {} 条", total - prev_total)
    } else {
        format!("比上期少 {} 条", prev_total - total)
    };
    let flex = |cat: Category| {
        if sum > 0 {
            c(cat).max(if c(cat) == 0 { 0 } else { 1 })
        } else {
            1
        }
    };
    let bar = format!(
        r#"<div style="display:flex;gap:2px;height:10px;border-radius:4px;overflow:hidden;margin:12px 0 8px"><div style="flex:{};background:#4C5E9C"></div><div style="flex:{};background:#A8752C"></div><div style="flex:{};background:#2F7A68"></div><div style="flex:{};background:#BF5B3F"></div></div>"#,
        flex(Category::Proj),
        flex(Category::Think),
        flex(Category::Know),
        flex(Category::Todo)
    );
    let legend = [
        (Category::Proj, c(Category::Proj), pct(Category::Proj)),
        (Category::Think, c(Category::Think), pct(Category::Think)),
        (Category::Know, c(Category::Know), pct(Category::Know)),
        (Category::Todo, c(Category::Todo), pct(Category::Todo)),
    ]
    .iter()
    .map(|(cat, n, p)| {
        format!(
            r#"<span style="display:inline-flex;align-items:center;gap:6px;margin-right:16px;font-size:12.5px;color:#5C6B63"><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{}"></i>{} <b style="color:#26332D">{}</b>（{}%）</span>"#,
            cat_color(*cat), fmt_cat(*cat), n, p
        )
    })
    .collect::<Vec<_>>()
    .join("");
    let themes_html = if themes.is_empty() {
        format!(r#"<span style="font-size:12.5px;color:#96A29A">{}还没有聚合出主题</span>"#, period_word)
    } else {
        themes
            .iter()
            .map(|(t, n, cat)| {
                format!(
                    r#"<span style="display:inline-block;margin:0 8px 8px 0;padding:5px 12px;border-radius:999px;font-size:12.5px;font-weight:600;background:{}22;color:{}">#{t} ×{n}</span>"#,
                    cat_color(*cat), cat_color(*cat)
                )
            })
            .collect::<Vec<_>>()
            .join("")
    };
    let todos_html = if todos.is_empty() {
        format!(r#"<div style="font-size:12.5px;color:#96A29A;padding:8px 0">{}没有到期待办</div>"#, period_word)
    } else {
        todos
            .iter()
            .take(6)
            .map(|t| {
                let due = t.due_label.clone().unwrap_or_else(|| "待确认".into());
                format!(
                    r#"<div style="display:flex;align-items:center;gap:10px;padding:9px 0;border-top:1px solid #EEF0EA;font-size:13px;color:#26332D"><i style="width:16px;height:16px;border-radius:50%;border:1.6px solid #C4CABF;background:{};flex-shrink:0;display:inline-block"></i><span style="flex:1">{}</span><span style="font-size:10.5px;font-weight:700;color:#BF5B3F;background:#F7E8E2;border-radius:999px;padding:2px 9px">{}</span></div>"#,
                    if t.done { "#33604F" } else { "transparent" },
                    esc(&t.content.chars().take(60).collect::<String>()),
                    esc(&due)
                )
            })
            .collect::<Vec<_>>()
            .join("")
    };
    let forgot_html = match forgot {
        Some(f) => {
            let cat = f.cat.unwrap_or(Category::Think);
            format!(
                r#"<div style="background:#EFEFE6;border:1px solid #E0E0D2;border-radius:14px;padding:14px 16px;position:relative;overflow:hidden"><div style="font-family:monospace;font-size:10.5px;color:#96A29A;padding-bottom:8px">{} · {}</div><div style="font-family:'Songti SC',serif;font-size:15px;line-height:1.85;color:#26332D">「{}」</div><div style="position:absolute;left:0;right:0;bottom:0;height:3px;background:{};opacity:.6"></div></div>"#,
                f.created_at.format("%m.%d"),
                fmt_cat(cat),
                esc(&f.content.chars().take(120).collect::<String>()),
                cat_color(cat)
            )
        }
        None => r#"<div style="font-size:12.5px;color:#96A29A">还没有更早的碎片可以回顾</div>"#.to_string(),
    };
    let rows_html = rows
        .iter()
        .take(8)
        .map(|f| {
            let cat = f.cat.unwrap_or(Category::Think);
            let topic = f.topic.clone().unwrap_or_default();
            let text = f
                .summary
                .clone()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| f.content.chars().take(70).collect());
            format!(
                r#"<div style="display:flex;align-items:flex-start;gap:9px;padding:9px 0;border-top:1px solid #EEF0EA;font-size:13px;line-height:1.65;color:#26332D"><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{};margin-top:6px;flex-shrink:0"></i><div><span style="font-size:11px;font-weight:700;color:{}">{} · #{}</span><div>{}</div></div></div>"#,
                cat_color(cat), cat_color(cat), fmt_cat(cat), esc(&topic), esc(&text)
            )
        })
        .collect::<Vec<_>>()
        .join("");

    format!(
        r#"<div style="width:100%;font-family:-apple-system,'PingFang SC',sans-serif;color:#26332D;box-sizing:border-box">
<div style="padding:6px 4px 18px"><div style="font-family:'Songti SC',serif;font-size:26px;font-weight:700;letter-spacing:1px">拾穗 · {period_label}</div><div style="font-family:monospace;font-size:11.5px;color:#96A29A;margin-top:6px">{period_sub}</div></div>
<div style="background:#FDFDFB;border:1px solid #E3E6DF;border-radius:16px;padding:18px 20px;margin-bottom:14px"><div style="display:flex;align-items:baseline;gap:10px"><span style="font-family:monospace;font-size:46px;font-weight:600;color:#33604F;line-height:1">{}</span><span style="font-size:13px;color:#5C6B63">条新碎片 · {}</span></div>{bar}<div style="margin-top:8px">{legend}</div></div>
<div style="background:#E7EFE9;border:1px solid #D8E4DC;border-radius:14px;padding:14px 18px;margin-bottom:14px;font-size:13.5px;line-height:1.85">{period_word}你沉淀了 <b style="color:#33604F">{}</b> 条碎片（项目 {}、随想 {}、知识 {}、待办 {}），{}。</div>
<div style="background:#FDFDFB;border:1px solid #E3E6DF;border-radius:14px;padding:16px 18px;margin-bottom:14px"><div style="font-size:12.5px;font-weight:700;color:#5C6B63;padding-bottom:10px">反复浮现的主题</div>{themes_html}</div>
<div style="background:#FDFDFB;border:1px solid #E3E6DF;border-radius:14px;padding:16px 18px;margin-bottom:14px"><div style="font-size:12.5px;font-weight:700;color:#5C6B63;padding-bottom:4px">到期待办</div>{todos_html}</div>
<div style="margin-bottom:14px"><div style="font-size:12.5px;font-weight:700;color:#5C6B63;padding:0 2px 8px">你可能忘了</div>{forgot_html}</div>
<div style="background:#FDFDFB;border:1px solid #E3E6DF;border-radius:14px;padding:16px 18px;margin-bottom:14px"><div style="font-size:12.5px;font-weight:700;color:#5C6B63;padding-bottom:4px">{period_word}新碎片</div>{rows_html}</div>
<div style="text-align:center;font-size:11px;color:#96A29A;padding:8px 0 4px">由拾穗自动生成 · {} · 全部内容基于你的原文</div>
</div>"#,
        total,
        diff,
        total,
        c(Category::Proj),
        c(Category::Think),
        c(Category::Know),
        c(Category::Todo),
        if themes.is_empty() {
            "暂未形成反复出现的主题".to_string()
        } else {
            format!(
                "反复浮现的主题是 {}",
                themes
                    .iter()
                    .map(|(t, n, _)| format!("#{t}（×{n}）"))
                    .collect::<Vec<_>>()
                    .join("、")
            )
        },
        Utc::now().format("%Y-%m-%d")
    )
}

fn clamp_report_refs(v: Option<&serde_json::Value>, max_ref: i64) -> Vec<i64> {
    let mut out = Vec::new();
    let Some(arr) = v.and_then(|x| x.as_array()) else {
        return out;
    };
    for x in arr {
        if let Some(n) = x.as_i64() {
            if n >= 1 && n <= max_ref && !out.contains(&n) {
                out.push(n);
            }
        }
        if out.len() >= 3 {
            break;
        }
    }
    out
}

/// 校验模型返回的报告来源编号，只保留真实存在的碎片 ref
fn validate_report_citations(
    mut d: serde_json::Value,
    source_count: usize,
) -> serde_json::Value {
    let max_ref = source_count.min(30) as i64;
    let paragraphs_len = d
        .get("paragraphs")
        .and_then(|x| x.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let actions_len = d
        .get("actions")
        .and_then(|x| x.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let Some(c) = d.get("citations").cloned() else {
        d["citations"] = json!({"lead": [], "paragraphs": [], "actions": []});
        return d;
    };
    let lead = clamp_report_refs(c.get("lead"), max_ref);
    let paragraphs: Vec<Vec<i64>> = c
        .get("paragraphs")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .take(paragraphs_len)
                .map(|it| clamp_report_refs(Some(it), max_ref))
                .collect()
        })
        .unwrap_or_default();
    let actions: Vec<Vec<i64>> = c
        .get("actions")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .take(actions_len)
                .map(|it| clamp_report_refs(Some(it), max_ref))
                .collect()
        })
        .unwrap_or_default();
    d["citations"] = json!({
        "lead": lead,
        "paragraphs": paragraphs,
        "actions": actions,
    });
    d
}

fn collect_citation_refs(c: &serde_json::Value) -> Vec<i64> {
    let mut refs = std::collections::BTreeSet::new();
    let mut add = |v: Option<&serde_json::Value>| {
        if let Some(arr) = v.and_then(|x| x.as_array()) {
            for x in arr {
                if let Some(n) = x.as_i64() {
                    refs.insert(n);
                }
            }
        }
    };
    add(c.get("lead"));
    for key in ["paragraphs", "actions"] {
        if let Some(arr) = c.get(key).and_then(|x| x.as_array()) {
            for item in arr {
                add(Some(item));
            }
        }
    }
    refs.into_iter().collect()
}

/// 通用报告生成：period_type = "weekly" | "daily"
#[allow(clippy::too_many_arguments)]
async fn generate_report_inner(
    state: &AppState,
    user_id: Uuid,
    period_type: &str,
    period_start: NaiveDate,
    period_end: NaiveDate,
    start_utc: chrono::DateTime<Utc>,
    end_utc: chrono::DateTime<Utc>,
    prev_start_utc: chrono::DateTime<Utc>,
    forgot_before_utc: chrono::DateTime<Utc>,
) -> anyhow::Result<serde_json::Value> {
    let rows = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE AND created_at >= $2 AND created_at < $3
         ORDER BY created_at DESC",
    )
    .bind(user_id)
    .bind(start_utc)
    .bind(end_utc)
    .fetch_all(&state.pool)
    .await?;

    // 0 条或只有极短噪音（如测试字符）时不生成正式报告，避免每天产出空报告/负反馈
    let meaningful_count = rows
        .iter()
        .filter(|f| {
            if f.kind == "text" {
                f.content.trim().chars().count() >= 4
            } else {
                true
            }
        })
        .count();
    if meaningful_count == 0 {
        tracing::info!(
            "[报告] 跳过生成：有效内容不足 user={user_id} period_type={period_type} period={period_start} total={}",
            rows.len()
        );
        return Ok(json!({
            "skipped": true,
            "reason": "low_content",
            "message": if period_type == "daily" {
                "今天还没有可沉淀的内容，记录几条后再来看看"
            } else {
                "本周还没有可沉淀的内容，记录几条后再来看看"
            },
            "period_type": period_type,
            "week_start": period_start.to_string(),
            "week_end": period_end.to_string(),
        }));
    }
    let content_chars: usize = rows.iter().map(|f| f.content.chars().count()).sum();

    let prev_total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE AND created_at >= $2 AND created_at < $3",
    )
    .bind(user_id)
    .bind(prev_start_utc)
    .bind(start_utc)
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);

    let mut counts: HashMap<Category, i64> = HashMap::new();
    let mut theme_map: HashMap<String, (i64, Category)> = HashMap::new();
    let mut todo_list: Vec<Fragment> = vec![];
    for f in &rows {
        if let Some(c) = f.cat {
            *counts.entry(c).or_default() += 1;
        }
        if let (Some(t), Some(c)) = (f.topic.clone(), f.cat) {
            theme_map.entry(t).and_modify(|e| e.0 += 1).or_insert((1, c));
        }
        if f.cat == Some(Category::Todo) {
            todo_list.push(f.clone());
        }
    }
    let mut themes: Vec<(String, i64, Category)> = theme_map
        .into_iter()
        .map(|(t, (n, c))| (t, n, c))
        .collect();
    themes.sort_by(|a, b| b.1.cmp(&a.1));
    themes.truncate(8);

    let forgot = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments
         WHERE user_id = $1 AND deleted_at IS NULL AND is_private = FALSE
           AND cat IS DISTINCT FROM 'todo' AND created_at < $2
         ORDER BY created_at ASC LIMIT 1",
    )
    .bind(user_id)
    .bind(forgot_before_utc)
    .fetch_optional(&state.pool)
    .await?;

    let is_daily = period_type == "daily";
    let period_label = if is_daily { "每日沉淀报告" } else { "每周沉淀报告" };
    let period_word = if is_daily { "今天" } else { "本周" };
    let period_sub = if is_daily {
        period_start.format("%Y.%m.%d").to_string()
    } else {
        format!(
            "{} – {} · 第 {} 周",
            period_start.format("%Y.%m.%d"),
            period_end.format("%Y.%m.%d"),
            period_start.iso_week().week()
        )
    };

    let by_cat = |c: Category| counts.get(&c).copied().unwrap_or(0);
    let template = format!(
        "{}你沉淀了 {} 条碎片（项目 {}、随想 {}、知识 {}、待办 {}）{}。",
        period_word,
        rows.len(),
        by_cat(Category::Proj),
        by_cat(Category::Think),
        by_cat(Category::Know),
        by_cat(Category::Todo),
        if themes.is_empty() {
            String::new()
        } else {
            format!(
                "反复浮现的主题：{}",
                themes
                    .iter()
                    .map(|(t, n, _)| format!("#{t}×{n}"))
                    .collect::<Vec<_>>()
                    .join("、")
            )
        }
    );

    let themes_json: Vec<serde_json::Value> = themes
        .iter()
        .map(|(t, n, c)| json!({ "topic": t, "cat": c, "count": n }))
        .collect();
    let todos_json: Vec<serde_json::Value> = todo_list
        .iter()
        .map(|f| {
            json!({
                "id": f.id,
                "content": f.content,
                "due_label": f.due_label,
                "done": f.done,
            })
        })
        .collect();

    let html = template_report_html(
        period_label,
        &period_sub,
        period_word,
        rows.len(),
        prev_total as usize,
        &counts,
        &themes,
        &todo_list,
        forgot.as_ref(),
        &rows,
    );
    let html_source = "template".to_string();

    let mut report_digest = serde_json::Value::Null;
    let mut digest_source = "rule".to_string();
    let llm_arc = state.llm_for(user_id).await;
    if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) {
        // 内容过少时只出规则简报，不让模型写“信息稀薄/实质为空”之类负反馈
        if meaningful_count >= 2 || content_chars >= 80 {
            let digest = json!({
                "period_type": period_type,
                "period_label": period_label,
                "week_start": period_start.to_string(),
                "week_end": period_end.to_string(),
                "total": rows.len(),
                "prev_period_total": prev_total,
                "by_category": {
                    "proj": by_cat(Category::Proj),
                    "think": by_cat(Category::Think),
                    "know": by_cat(Category::Know),
                    "todo": by_cat(Category::Todo),
                },
                "themes": themes.iter().map(|(t, n, c)| json!({"topic": t, "count": n, "cat": fmt_cat(*c)})).collect::<Vec<_>>(),
                "todos": todo_list.iter().take(8).map(|f| json!({"content": f.content, "due": f.due_label, "done": f.done})).collect::<Vec<_>>(),
                "forgot": forgot.as_ref().map(|f| json!({"content": f.content, "cat": f.cat.map(fmt_cat), "created_at": f.created_at.format("%m.%d").to_string()})),
                "fragments": rows.iter().take(30).enumerate().map(|(i, f)| json!({
                    "ref": i + 1,
                    "cat": f.cat.map(fmt_cat),
                    "topic": f.topic,
                    "summary": f.summary.clone().unwrap_or_else(|| f.content.chars().take(70).collect::<String>()),
                    "date": f.created_at.format("%m.%d").to_string(),
                })).collect::<Vec<_>>(),
            })
            .to_string();
            match llm.generate_report_digest(period_label, &digest).await {
                Ok(d) => {
                    report_digest = validate_report_citations(d, rows.len());
                    digest_source = "llm".into();
                }
                Err(e) => tracing::warn!("报告结构化摘要生成失败，使用规则汇总: {e}"),
            }
        }
    }

    let issue_no = if is_daily {
        period_start.format("%Y-%m-%d").to_string()
    } else {
        format!("{}-W{:02}", period_start.format("%Y"), period_start.iso_week().week())
    };
    let delta = rows.len() as i64 - prev_total;
    let delta_label = if delta > 0 {
        format!("较上期增加 {} 条", delta)
    } else if delta < 0 {
        format!("较上期减少 {} 条", -delta)
    } else {
        "与上期持平".to_string()
    };
    let summary_text = report_digest["lead"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| template.clone());

    tracing::info!(
        "[报告] 生成 {} 报告 user={} period={}~{} 碎片={} 来源={} html={}字",
        if is_daily { "每日" } else { "每周" },
        user_id,
        period_start,
        period_end,
        rows.len(),
        digest_source,
        html.chars().count()
    );
    let summary_source = digest_source.clone();
    let composition = json!({
        "proj": by_cat(Category::Proj),
        "think": by_cat(Category::Think),
        "know": by_cat(Category::Know),
        "todo": by_cat(Category::Todo),
    });
    // 沉积节奏：周报按天、日报按 3 小时分桶，带分类构成
    let mut rhythm_buckets: Vec<serde_json::Value> = Vec::new();
    for b in 0..if is_daily { 8 } else { 7 } {
        let (label, date_filter) = if is_daily {
            (format!("{:02}-{:02}", b * 3, b * 3 + 3), None)
        } else {
            let d = period_start + Duration::days(b as i64);
            let wd = ["一", "二", "三", "四", "五", "六", "日"]
                [(d.weekday().num_days_from_monday() as usize).min(6)];
            (format!("周{wd}"), Some(d))
        };
        let (mut c_proj, mut c_think, mut c_know, mut c_todo) = (0i64, 0i64, 0i64, 0i64);
        for f in &rows {
            let local_dt = f.created_at.with_timezone(&Local);
            let in_bucket = if is_daily {
                (local_dt.hour() as usize) / 3 == b
            } else {
                date_filter == Some(local_dt.date_naive())
            };
            if !in_bucket {
                continue;
            }
            match f.cat {
                Some(Category::Proj) => c_proj += 1,
                Some(Category::Think) => c_think += 1,
                Some(Category::Know) => c_know += 1,
                Some(Category::Todo) => c_todo += 1,
                None => {}
            }
        }
        rhythm_buckets.push(json!({
            "label": label,
            "count": c_proj + c_think + c_know + c_todo,
            "proj": c_proj,
            "think": c_think,
            "know": c_know,
            "todo": c_todo,
        }));
    }

    // 高光摘录：优先覆盖不同分类并选择有实质文字的碎片
    let mut picked: Vec<usize> = Vec::new();
    let mut seen_cats: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (idx, f) in rows.iter().enumerate() {
        let text = f
            .summary
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| f.content.clone());
        if text.trim().chars().count() < 8 {
            continue;
        }
        let key = f.cat.map(fmt_cat).unwrap_or("none").to_string();
        if seen_cats.insert(key) {
            picked.push(idx);
        }
        if picked.len() >= 4 {
            break;
        }
    }
    for (idx, f) in rows.iter().enumerate() {
        if picked.len() >= 5 {
            break;
        }
        if picked.contains(&idx) {
            continue;
        }
        let text = f
            .summary
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| f.content.clone());
        if text.trim().chars().count() >= 12 {
            picked.push(idx);
        }
    }
    picked.sort_unstable();
    let highlights: Vec<serde_json::Value> = picked
        .into_iter()
        .map(|idx| {
            let f = &rows[idx];
            let text = f
                .summary
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| f.content.clone());
            let text: String = text.trim().chars().take(140).collect();
            json!({
                "ref": idx + 1,
                "id": f.id,
                "kind": f.kind,
                "cat": f.cat.map(fmt_cat),
                "topic": f.topic,
                "text": text,
                "created_at": f.created_at,
            })
        })
        .collect();

    let cited_refs = collect_citation_refs(&report_digest["citations"]);
    let sources: Vec<serde_json::Value> = cited_refs
        .into_iter()
        .filter_map(|r| {
            rows.get((r - 1) as usize).map(|f| {
                json!({
                    "ref": r,
                    "id": f.id,
                    "cat": f.cat.map(fmt_cat),
                    "topic": f.topic,
                    "summary": f.summary.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| f.content.chars().take(80).collect::<String>()),
                    "created_at": f.created_at,
                })
            })
        })
        .collect();
    // 补充稳定统计：活跃天数、最长连续、最活跃日、最集中时段、高频标签
    let mut day_counts: HashMap<NaiveDate, usize> = HashMap::new();
    let mut hour_counts = [0usize; 24];
    let mut tag_counts: HashMap<String, usize> = HashMap::new();
    for f in &rows {
        let local = f.created_at.with_timezone(&Local);
        *day_counts.entry(local.date_naive()).or_default() += 1;
        hour_counts[local.hour() as usize] += 1;
        for tag in &f.tags {
            let t = tag.trim();
            if !t.is_empty() {
                *tag_counts.entry(t.to_string()).or_default() += 1;
            }
        }
    }
    let active_days = day_counts.len();
    let mut sorted_days: Vec<NaiveDate> = day_counts.keys().copied().collect();
    sorted_days.sort_unstable();
    let mut continuous_days = 0usize;
    let mut run = 0usize;
    let mut prev_day: Option<NaiveDate> = None;
    for d in &sorted_days {
        run = if prev_day.map(|p| *d == p + Duration::days(1)).unwrap_or(false) {
            run + 1
        } else {
            1
        };
        continuous_days = continuous_days.max(run);
        prev_day = Some(*d);
    }
    let active_day_json = day_counts
        .iter()
        .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
        .map(|(d, n)| {
            let wd = ["一", "二", "三", "四", "五", "六", "日"]
                [(d.weekday().num_days_from_monday() as usize).min(6)];
            json!({
                "label": format!("周{wd}"),
                "date": d.format("%m.%d").to_string(),
                "count": n,
            })
        });
    let peak_hour_json = hour_counts
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(&a.0)))
        .filter(|(_, n)| **n > 0)
        .map(|(h, n)| {
            json!({
                "hour": h,
                "label": format!("{:02}:00–{:02}:00", h, h + 1),
                "count": n,
            })
        });
    let mut top_tags: Vec<(String, usize)> = tag_counts.into_iter().collect();
    top_tags.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    top_tags.truncate(6);
    let top_tags_json: Vec<serde_json::Value> = top_tags
        .into_iter()
        .map(|(tag, count)| json!({ "tag": tag, "count": count }))
        .collect();

    let summary = json!({
        "period_type": period_type,
        "issue_no": issue_no,
        "period": period_sub,
        "total": rows.len(),
        "delta": delta,
        "delta_label": delta_label,
        "by_category": composition,
        "composition": composition,
        "themes": themes_json,
        "todos": todos_json,
        "forgot": forgot.map(|f| json!({
            "id": f.id,
            "content": f.content,
            "cat": f.cat,
            "topic": f.topic,
            "created_at": f.created_at,
        })),
        "summary": summary_text,
        "summary_source": summary_source,
        "digest": report_digest,
        "digest_source": digest_source,
        "sources": sources,
        "rhythm": {
            "unit": if is_daily { "hour" } else { "day" },
            "buckets": rhythm_buckets,
        },
        "highlights": highlights,
        "stats": {
            "active_days": active_days,
            "continuous_days": continuous_days,
            "active_day": active_day_json,
            "peak_hour": peak_hour_json,
            "top_tags": top_tags_json,
        },
        "html": html,
        "html_source": html_source,
    });

    sqlx::query(
        "INSERT INTO weekly_reports (user_id, period_type, week_start, week_end, summary)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, period_type, week_start)
         DO UPDATE SET week_end = EXCLUDED.week_end, summary = EXCLUDED.summary, generated_at = now()",
    )
    .bind(user_id)
    .bind(period_type)
    .bind(period_start)
    .bind(period_end)
    .bind(&summary)
    .execute(&state.pool)
    .await?;

    if !summary
        .get("skipped")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        crate::routes::sync::broadcast_reload(state, user_id);
    }
    Ok(summary)
}

fn local_day_start_utc(date: NaiveDate) -> anyhow::Result<chrono::DateTime<Utc>> {
    let start_local = Local
        .from_local_datetime(&date.and_hms_opt(0, 0, 0).unwrap())
        .single()
        .ok_or_else(|| anyhow::anyhow!("无效的日期"))?;
    Ok(start_local.with_timezone(&Utc))
}

/// 生成某个用户某一周的周报并写入（重复生成会覆盖）
pub async fn generate_for_week(
    state: &AppState,
    user_id: Uuid,
    week_start: NaiveDate,
) -> anyhow::Result<serde_json::Value> {
    let start = local_day_start_utc(week_start)?;
    let end = start + Duration::days(7);
    let prev_start = start - Duration::days(7);
    let week_end = week_start + Duration::days(6);
    generate_report_inner(
        state,
        user_id,
        "weekly",
        week_start,
        week_end,
        start,
        end,
        prev_start,
        start,
    )
    .await
}

/// 生成某个用户某一天的日报并写入（重复生成会覆盖）
pub async fn generate_daily_for_date(
    state: &AppState,
    user_id: Uuid,
    date: NaiveDate,
) -> anyhow::Result<serde_json::Value> {
    let start = local_day_start_utc(date)?;
    let end = start + Duration::days(1);
    let prev_start = start - Duration::days(1);
    generate_report_inner(
        state,
        user_id,
        "daily",
        date,
        date,
        start,
        end,
        prev_start,
        start,
    )
    .await
}

/// 按用户配置的推送时间（默认周日 20:00）自动生成周报；开启自动推送时同步推送到已配置通道
pub fn spawn_scheduler(state: AppState) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            ticker.tick().await;
            // 只处理有非私密碎片的用户，避免给空账号/种子账号每天生成空报告和刷日志
            let users: Result<Vec<(Uuid,)>, _> = sqlx::query_as(
                "SELECT u.id FROM users u
                 WHERE EXISTS (
                     SELECT 1 FROM fragments f
                     WHERE f.user_id = u.id AND f.deleted_at IS NULL AND f.is_private = FALSE
                 )",
            )
            .fetch_all(&state.pool)
            .await;
            let users = match users {
                Ok(u) => u,
                Err(e) => {
                    tracing::warn!("周报任务查询用户失败: {e}");
                    continue;
                }
            };
            let now = Local::now();
            let ws = week_start_of(now.date_naive());
            let today = now.date_naive();
            // 日报在次日定时（默认 06:00）生成「昨天」的完整日报；周报生成本周周报
            let daily_target = today - Duration::days(1);

            for (uid,) in users {
                let map = match crate::push::load_settings_map(&state.pool, uid).await {
                    Ok(m) => m,
                    Err(_) => continue,
                };

                // 每日「昨日重温」：按用户配置的时间（默认 06:00）为昨天生成重温精选
                let review_time = map
                    .get("review.time")
                    .cloned()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "06:00".into());
                let (rh, rm) = {
                    let mut parts = review_time.split(':');
                    let h: u32 = parts.next().and_then(|x| x.parse().ok()).unwrap_or(6);
                    let m: u32 = parts.next().and_then(|x| x.parse().ok()).unwrap_or(0);
                    (h.min(23), m.min(59))
                };
                if now.hour() > rh || (now.hour() == rh && now.minute() >= rm) {
                    let target = today - Duration::days(1);
                    let marker = target.to_string();
                    if map.get("review.last_run").map(|s| s.as_str()) != Some(marker.as_str()) {
                        match crate::routes::review::generate_for_day(&state, uid, target).await {
                            Ok(n) => {
                                tracing::info!(
                                    "已生成昨日重温 user={uid} day={target} items={n}"
                                );
                                let _ = sqlx::query(
                                    "INSERT INTO user_settings (user_id, key, value, updated_at)
                                     VALUES ($1, 'review.last_run', $2, now())
                                     ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
                                )
                                .bind(uid)
                                .bind(&marker)
                                .execute(&state.pool)
                                .await;
                            }
                            Err(e) => tracing::warn!("生成昨日重温失败 user={uid}: {e}"),
                        }
                    }
                }

                let parse_hm = |s: &str, dh: u32, dm: u32| {
                    let mut parts = s.split(':');
                    let h: u32 = parts.next().and_then(|x| x.parse().ok()).unwrap_or(dh);
                    let m: u32 = parts.next().and_then(|x| x.parse().ok()).unwrap_or(dm);
                    (h.min(23), m.min(59))
                };
                let reached = |h: u32, m: u32| -> bool {
                    now.hour() > h || (now.hour() == h && now.minute() >= m)
                };
                let write_marker = |key: &'static str, value: &str| {
                    let st = state.clone();
                    let val = value.to_string();
                    async move {
                        let _ = sqlx::query(
                            "INSERT INTO user_settings (user_id, key, value, updated_at)
                             VALUES ($1, $2, $3, now())
                             ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
                        )
                        .bind(uid)
                        .bind(key)
                        .bind(&val)
                        .execute(&st.pool)
                        .await;
                    }
                };

                // ── 今日陪伴：按用户配置时间生成当天简报（默认 07:00）──
                let briefing_time = map
                    .get("briefing.time")
                    .cloned()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "07:00".into());
                let (bth, btm) = parse_hm(&briefing_time, 7, 0);
                if reached(bth, btm) {
                    let marker_value = today.to_string();
                    if map.get("briefing.last_run").map(|s| s.as_str()) != Some(marker_value.as_str()) {
                        match crate::briefing::generate_for_day(&state, uid, today, false).await {
                            Ok(_) => {
                                tracing::info!("已按计划生成今日陪伴 user={uid} day={today}");
                                write_marker("briefing.last_run", &marker_value).await;
                            }
                            Err(e) => tracing::warn!("自动生成今日陪伴失败 user={uid}: {e}"),
                        }
                    }
                }

                // ── ① 平台内报告生成（日报 / 周报独立配置）────────────────
                let daily_time = map
                    .get("report.daily_time")
                    .cloned()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "08:00".into());
                let weekly_day_setting = map
                    .get("report.weekly_day")
                    .cloned()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "5".into());
                let weekly_time = map
                    .get("report.weekly_time")
                    .cloned()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "17:00".into());
                let weekly_weekday = match weekly_day_setting.as_str() {
                    "1" => Weekday::Mon,
                    "2" => Weekday::Tue,
                    "3" => Weekday::Wed,
                    "4" => Weekday::Thu,
                    "5" => Weekday::Fri,
                    "6" => Weekday::Sat,
                    _ => Weekday::Sun,
                };
                let (dh, dm) = parse_hm(&daily_time, 8, 0);
                if reached(dh, dm) {
                    let marker_value = daily_target.to_string();
                    if map.get("report.last_daily").map(|s| s.as_str())
                        != Some(marker_value.as_str())
                    {
                        match generate_daily_for_date(&state, uid, daily_target).await {
                            Ok(_) => {
                                tracing::info!(
                                    "已按计划生成每日报告 user={uid} date={daily_target}"
                                );
                                write_marker("report.last_daily", &marker_value).await;
                            }
                            Err(e) => tracing::warn!("自动生成日报失败 user={uid}: {e}"),
                        }
                    }
                }
                let (wh, wm) = parse_hm(&weekly_time, 17, 0);
                if now.weekday() == weekly_weekday && reached(wh, wm) {
                    let marker_value = ws.to_string();
                    if map.get("report.last_weekly").map(|s| s.as_str())
                        != Some(marker_value.as_str())
                    {
                        match generate_for_week(&state, uid, ws).await {
                            Ok(_) => {
                                tracing::info!(
                                    "已按计划生成每周报告 user={uid} week_start={ws}"
                                );
                                write_marker("report.last_weekly", &marker_value).await;
                            }
                            Err(e) => tracing::warn!("自动生成周报失败 user={uid}: {e}"),
                        }
                    }
                }

                // ── ② 外部推送：独立开关 + 日报/周报独立推送时间，绑定已配置且勾选的推送源 ──
                let has_mobile_push = crate::push::has_mobile_push_tokens(&state, uid).await;
                if map.get("push.auto").map(|s| s.as_str()) == Some("true") || has_mobile_push {
                    let legacy_push_time = map.get("push.push_time").cloned().unwrap_or_default();
                    let push_daily_time = map
                        .get("push.daily_time")
                        .cloned()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| {
                            if legacy_push_time.trim().is_empty() {
                                "08:30".into()
                            } else {
                                legacy_push_time.clone()
                            }
                        });
                    let push_weekly_time = map
                        .get("push.weekly_time")
                        .cloned()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| {
                            if legacy_push_time.trim().is_empty() {
                                "17:30".into()
                            } else {
                                legacy_push_time.clone()
                            }
                        });
                    // 日报推送：每天按日报推送时间推送昨日日报
                    let (pdh, pdm) = parse_hm(&push_daily_time, 8, 30);
                    if reached(pdh, pdm) {
                        let daily_push_marker = daily_target.to_string();
                        if map.get("push.last_push_daily").map(|s| s.as_str())
                            != Some(daily_push_marker.as_str())
                        {
                            let exists: Option<Uuid> = sqlx::query_scalar(
                                "SELECT id FROM weekly_reports
                                 WHERE user_id = $1 AND period_type = 'daily' AND week_start = $2",
                            )
                            .bind(uid)
                            .bind(daily_target)
                            .fetch_optional(&state.pool)
                            .await
                            .unwrap_or(None);
                            if exists.is_some() {
                                match crate::push::auto_push_if_enabled(
                                    &state, uid, "daily", daily_target,
                                )
                                .await
                                {
                                    Ok(n) => {
                                        if n > 0 {
                                            tracing::info!(
                                                "已自动推送每日报告 user={uid} 到 {n} 个通道"
                                            );
                                        }
                                        write_marker("push.last_push_daily", &daily_push_marker)
                                            .await;
                                    }
                                    Err(e) => tracing::warn!("自动推送日报失败 user={uid}: {e}"),
                                }
                            }
                        }
                    }
                    // 周报推送：在周报生成星期，按周报推送时间推送本周周报
                    if now.weekday() == weekly_weekday {
                        let (pwh, pwm) = parse_hm(&push_weekly_time, 17, 30);
                        if reached(pwh, pwm) {
                            let weekly_push_marker = ws.to_string();
                            if map.get("push.last_push_weekly").map(|s| s.as_str())
                                != Some(weekly_push_marker.as_str())
                            {
                                let exists: Option<Uuid> = sqlx::query_scalar(
                                    "SELECT id FROM weekly_reports
                                     WHERE user_id = $1 AND period_type = 'weekly' AND week_start = $2",
                                )
                                .bind(uid)
                                .bind(ws)
                                .fetch_optional(&state.pool)
                                .await
                                .unwrap_or(None);
                                if exists.is_some() {
                                    match crate::push::auto_push_if_enabled(
                                        &state, uid, "weekly", ws,
                                    )
                                    .await
                                    {
                                        Ok(n) => {
                                            if n > 0 {
                                                tracing::info!(
                                                    "已自动推送每周报告 user={uid} 到 {n} 个通道"
                                                );
                                            }
                                            write_marker(
                                                "push.last_push_weekly",
                                                &weekly_push_marker,
                                            )
                                            .await;
                                        }
                                        Err(e) => {
                                            tracing::warn!("自动推送周报失败 user={uid}: {e}")
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn week_start_is_monday() {
        let sunday = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
        assert_eq!(week_start_of(sunday), NaiveDate::from_ymd_opt(2026, 12, 14).unwrap());
        let monday = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        assert_eq!(week_start_of(monday), monday);
    }

    #[test]
    fn sanitize_strips_scripts_and_handlers() {
        let dirty = r#"<div onclick="alert(1)" style="color:red">hi<script>alert(2)</script><style>body{display:none}</style><iframe src="x"></iframe></div>"#;
        let clean = sanitize_report_html(dirty);
        assert!(clean.contains("hi"));
        assert!(clean.contains("color:red"));
        assert!(!clean.to_lowercase().contains("script"));
        assert!(!clean.to_lowercase().contains("onclick"));
        assert!(!clean.to_lowercase().contains("display:none"));
        assert!(!clean.to_lowercase().contains("iframe"));
    }

    #[test]
    fn sanitize_strips_code_fence_and_preamble() {
        let dirty = "这是根据数据生成的HTML片段。\n```html\n<div><p>正文</p></div>\n```\n以上。";
        let clean = sanitize_report_html(dirty);
        assert_eq!(clean, "<div><p>正文</p></div>");
    }

    #[test]
    fn template_report_contains_sections() {
        let mut counts = HashMap::new();
        counts.insert(Category::Proj, 2);
        let html = template_report_html(
            "每周沉淀报告",
            "2026.12.14 – 2026.12.20 · 第 51 周",
            "本周",
            2,
            1,
            &counts,
            &[("外呼".to_string(), 2, Category::Proj)],
            &[],
            None,
            &[],
        );
        assert!(html.contains("每周沉淀报告"));
        assert!(html.contains("反复浮现的主题"));
        assert!(html.contains("你可能忘了"));
        assert!(html.contains("比上期多 1 条"));
    }

    #[test]
    fn daily_template_title_differs() {
        let counts = HashMap::new();
        let html = template_report_html(
            "每日沉淀报告",
            "2026.12.20",
            "今天",
            0,
            0,
            &counts,
            &[],
            &[],
            None,
            &[],
        );
        assert!(html.contains("每日沉淀报告"));
        assert!(html.contains("今天你沉淀了"));
    }

    #[test]
    fn validates_report_citation_refs() {
        let d = json!({
            "lead": "x",
            "paragraphs": ["a"],
            "actions": ["b"],
            "citations": {
                "lead": [1, 9, 2, 2],
                "paragraphs": [[2, 99, 3]],
                "actions": [[0, 1]]
            }
        });
        let v = validate_report_citations(d, 3);
        assert_eq!(v["citations"]["lead"], json!([1, 2]));
        assert_eq!(v["citations"]["paragraphs"], json!([[2, 3]]));
        assert_eq!(v["citations"]["actions"], json!([[1]]));
        assert_eq!(collect_citation_refs(&v["citations"]), vec![1, 2, 3]);
    }
}

