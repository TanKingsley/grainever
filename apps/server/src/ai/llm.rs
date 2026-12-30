use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};

use crate::ai::classify::classify;
use crate::ai::{Classification, Understanding};
use crate::config::{Config, ProviderCfg};
use crate::models::Category;

/// 多服务商 AI 客户端：对话 / Embedding / ASR / 视觉 各自独立配置 base、key、model
/// （均走 OpenAI 兼容接口，也可以指向不同的国内云厂商）
#[derive(Clone, Default)]
pub struct ProjectPromptInfo {
    pub name: String,
    pub aliases: Vec<String>,
    pub description: String,
    pub topics: Vec<String>,
    pub tags: Vec<String>,
}

#[derive(Clone, Default)]
pub struct ProjectOptionInfo {
    pub name: String,
    pub aliases: Vec<String>,
    pub description: String,
}

pub struct UnderstandOutcome {
    pub classification: Classification,
    pub suggested_project: Option<String>,
    pub suggestion_reason: Option<String>,
}

#[derive(Clone)]
pub struct LlmClient {
    chat: ProviderCfg,
    embed: ProviderCfg,
    asr: ProviderCfg,
    vision: ProviderCfg,
    rerank_base: String,
    rerank_key: String,
    public_base_url: String,
    http: reqwest::Client,
}

fn parse_embedding_vec(v: &Value) -> Option<Vec<f32>> {
    let arr = v.as_array()?;
    let vec: Vec<f32> = arr
        .iter()
        .filter_map(|x| x.as_f64().map(|f| f as f32))
        .collect();
    if vec.is_empty() { None } else { Some(vec) }
}

/// 判断 Embedding base 是否指向自建 /embed 接口（如 OctoEver）
fn embed_request_target(base: &str) -> (String, bool) {
    let base = base.trim_end_matches('/');
    if base.ends_with("/embed") {
        (base.to_string(), true)
    } else {
        (format!("{base}/embeddings"), false)
    }
}

fn rerank_request_target(base: &str) -> String {
    let base = base.trim_end_matches('/');
    if base.ends_with("/rerank") {
        base.to_string()
    } else {
        format!("{base}/rerank")
    }
}

impl LlmClient {
    /// 四类能力都没配置时返回 None
    pub fn from_config(cfg: &Config) -> Option<Self> {
        if !cfg.ai_chat.ready()
            && !cfg.ai_embed.ready()
            && !cfg.ai_asr.ready()
            && !cfg.ai_vision.ready()
            && cfg.rerank_base.trim().is_empty()
        {
            return None;
        }
        Some(Self {
            chat: cfg.ai_chat.clone(),
            embed: cfg.ai_embed.clone(),
            asr: cfg.ai_asr.clone(),
            vision: cfg.ai_vision.clone(),
            rerank_base: cfg.rerank_base.trim().to_string(),
            rerank_key: cfg.rerank_key.trim().to_string(),
            public_base_url: cfg.public_base_url.trim_end_matches('/').to_string(),
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(90))
                .build()
                .expect("build http client"),
        })
    }

    pub fn embed_model_name(&self) -> &str {
        &self.embed.model
    }

    pub fn has_chat(&self) -> bool {
        self.chat.ready()
    }

    pub fn has_asr(&self) -> bool {
        self.asr.ready()
    }

    pub fn has_vision(&self) -> bool {
        self.vision.ready()
    }

    pub fn has_embed(&self) -> bool {
        self.embed.ready()
    }

    pub fn has_rerank(&self) -> bool {
        !self.rerank_base.is_empty()
    }

    async fn chat_completion(&self, p: &ProviderCfg, messages: Value) -> anyhow::Result<String> {
        if !p.ready() {
            anyhow::bail!("对话服务未配置完整（base / key / model）");
        }
        let started = std::time::Instant::now();
        let provider = host_of(&p.base);
        let resp = self
            .http
            .post(format!("{}/chat/completions", p.base))
            .bearer_auth(&p.key)
            .json(&json!({
                "model": p.model,
                "messages": messages,
                "temperature": 0.2,
                "stream": false,
            }))
            .send()
            .await?;
        let status = resp.status();
        let body: Value = resp.json().await?;
        if !status.is_success() {
            anyhow::bail!("对话接口错误 {status}: {body}");
        }
        let content = body["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        tracing::info!(
            "[AI] 对话调用 model={} provider={} 耗时={}ms 返回={}字",
            p.model,
            provider,
            started.elapsed().as_millis(),
            content.chars().count()
        );
        Ok(content)
    }

    /// 文本向量化：兼容 OpenAI /embeddings 与自建 /embed（OctoEver）两种格式
    pub async fn embed(&self, texts: &[String]) -> anyhow::Result<Vec<Vec<f32>>> {
        let p = &self.embed;
        if !p.ready() {
            anyhow::bail!("未配置 Embedding 模型");
        }
        let started = std::time::Instant::now();
        let (url, native_embed) = embed_request_target(&p.base);
        let payload = if native_embed {
            json!({
                "model": p.model,
                "texts": texts,
            })
        } else {
            json!({
                "model": p.model,
                "input": texts,
            })
        };
        let mut req = self.http.post(&url).json(&payload);
        if !p.key.trim().is_empty() {
            req = req.bearer_auth(&p.key);
        }
        let resp = req.send().await?;
        let status = resp.status();
        let body: Value = resp.json().await?;
        if !status.is_success() {
            anyhow::bail!("Embedding 接口错误 {status}: {body}");
        }
        let mut out: Vec<Vec<f32>> = Vec::new();
        if let Some(vectors) = body.get("vectors").and_then(|v| v.as_array()) {
            for v in vectors {
                let vec = parse_embedding_vec(v).ok_or_else(|| anyhow::anyhow!("Embedding 返回为空"))?;
                out.push(vec);
            }
        } else if let Some(data) = body.get("data").and_then(|v| v.as_array()) {
            for item in data {
                let vec = parse_embedding_vec(&item["embedding"])
                    .ok_or_else(|| anyhow::anyhow!("Embedding 返回为空"))?;
                out.push(vec);
            }
        }
        if out.is_empty() {
            anyhow::bail!("Embedding 返回为空");
        }
        if out.len() != texts.len() {
            anyhow::bail!(
                "Embedding 返回条数不匹配：请求 {} 条，返回 {} 条",
                texts.len(),
                out.len()
            );
        }
        tracing::info!(
            "[AI] 向量化 model={} provider={} 条数={} 维度={} 耗时={}ms",
            p.model,
            host_of(&p.base),
            texts.len(),
            out.first().map(|v| v.len()).unwrap_or(0),
            started.elapsed().as_millis()
        );
        Ok(out)
    }

    /// 候选精排：调用自建 Rerank 服务（OctoEver /rerank，pairs → scores）
    pub async fn rerank(&self, query: &str, docs: &[String]) -> anyhow::Result<Vec<f32>> {
        if !self.has_rerank() {
            anyhow::bail!("未配置 Rerank 服务");
        }
        if docs.is_empty() {
            return Ok(vec![]);
        }
        let started = std::time::Instant::now();
        let url = rerank_request_target(&self.rerank_base);
        let pairs: Vec<[&str; 2]> = docs.iter().map(|d| [query, d.as_str()]).collect();
        let mut req = self
            .http
            .post(&url)
            // 冷启动/首次加载 reranker 可能较慢（实测可达 20~30s），超时放宽避免误降级
            .timeout(Duration::from_secs(60))
            .json(&json!({ "pairs": pairs }));
        if !self.rerank_key.is_empty() {
            req = req.bearer_auth(&self.rerank_key);
        }
        let resp = req.send().await?;
        let status = resp.status();
        let body: Value = resp.json().await?;
        if !status.is_success() {
            anyhow::bail!("Rerank 接口错误 {status}: {body}");
        }
        let scores: Vec<f32> = body["scores"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_f64().map(|f| f as f32))
                    .collect()
            })
            .unwrap_or_default();
        if scores.len() != docs.len() {
            anyhow::bail!(
                "Rerank 返回数量不匹配：期望 {} 条，返回 {} 条",
                docs.len(),
                scores.len()
            );
        }
        tracing::info!(
            "[AI] Rerank 条数={} 耗时={}ms",
            docs.len(),
            started.elapsed().as_millis()
        );
        Ok(scores)
    }

    /// 检索问答：只基于命中的原文片段归纳，不改写原文；可注入长期记忆作为背景
    pub async fn answer(
        &self,
        query: &str,
        snippets: &[String],
        memories: &[String],
    ) -> anyhow::Result<String> {
        let list = snippets
            .iter()
            .enumerate()
            .map(|(i, s)| format!("[{}] {}", i + 1, s))
            .collect::<Vec<_>>()
            .join("\n");
        let sys = "你是个人碎片库的检索助手。只根据用户给出的编号原文片段回答，用简洁中文，2-4 句话；引用片段时用 [编号] 标注。不要编造片段里没有的内容；如果片段不足以回答，直接说明。用户长期记忆仅作为理解背景（比如用户称呼、偏好、进行中的项目），不能当作引用依据。";
        let memory_block = if memories.is_empty() {
            String::new()
        } else {
            format!(
                "\n\n用户长期记忆（背景参考）：\n{}",
                memories.iter().map(|m| format!("- {m}")).collect::<Vec<_>>().join("\n")
            )
        };
        let user = format!("用户的问题：{query}{memory_block}\n\n命中的碎片原文：\n{list}");
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": user}
                ]),
            )
            .await?;
        Ok(raw.trim().to_string())
    }

    /// 项目专属问答：基于该项目内碎片回答总结、进展、待办等问题
    pub async fn answer_project(
        &self,
        project_name: &str,
        question: &str,
        context: &str,
    ) -> anyhow::Result<String> {
        let sys = "你是用户的个人项目助手，只基于给定的项目碎片回答，不要编造。可以使用简洁中文，2-5 句话或 2-4 条要点；不要使用 markdown 加粗、标题或代码块；总结/摘要时梳理项目当前进展、关键结论与未决问题。引用碎片时在句末用 [编号] 标注。如果给出的项目碎片不足以回答，直接说明项目里还没有足够信息。";
        let user = format!(
            "项目：{project_name}\n\n项目碎片：\n{}\n\n用户问题：{question}",
            context.chars().take(12000).collect::<String>()
        );
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": user}
                ]),
            )
            .await?;
        Ok(raw.trim().to_string())
    }

    /// 每周报告的自然语言总结
    pub async fn summarize_week(&self, digest: &str) -> anyhow::Result<String> {
        let sys = "你是个人碎片沉淀助手。根据用户本周的碎片摘要，写一段 2-4 句中文周报总结：本周关注了什么、反复出现的主题是什么、有什么值得跟进。不要编造没出现的内容。";
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": digest}
                ]),
            )
            .await?;
        Ok(raw.trim().to_string())
    }

    /// 主题综述：汇总某个主题下的全部碎片，输出一段中文分析
    pub async fn summarize_topic(
        &self,
        topic: &str,
        digest: &str,
        focus: Option<&str>,
    ) -> anyhow::Result<String> {
        let sys = r#"你是个人知识助理。用户有一个碎片主题，下面是该主题下的全部碎片记录。请写一份「主题综述」：
- 用简洁中文，4-6 句或 2-4 条短要点（每条以「- 」开头，普通文本，不要 markdown 标题/加粗/代码块）
- 说清楚：这个主题在关注什么；已经形成的结论或推进到哪一步；还没解决的问题 / 下一步可以做什么
- 只基于给出的碎片内容归纳，不要编造没有出现的事实；引用具体信息时保留原意
直接输出综述正文。"#;
        let mut user = format!("主题：{topic}\n\n该主题下的碎片：\n{}", digest.chars().take(8000).collect::<String>());
        if let Some(f) = focus.filter(|s| !s.trim().is_empty()) {
            user.push_str(&format!("\n\n本次分析侧重点：{}", f.trim()));
        }
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": user}
                ]),
            )
            .await?;
        Ok(raw.trim().to_string())
    }

    /// 日历右侧「今日陪伴」：基于近三日碎片与日程生成简短回顾、知识追问和温暖寄语
    pub async fn generate_daily_briefing(&self, digest: &str) -> anyhow::Result<Value> {
        let sys = r#"你是个人碎片与日程工具的「今日陪伴」编辑。根据用户近三天的非私密碎片、日程和待办，生成一张简短、克制、有陪伴感的今日卡片。
严格要求：
1. 只输出 JSON（不要 markdown 代码块、不要解释），格式：
{"overview":"一句近况回顾（50字内）","followups":[{"question":"一个基于真实记录的知识追问（30字内）","hint":"相关线索（30字内，可为空）","topic":"相关主题（可空）"}],"tips":["今日小建议（25字内）"],"warm_message":"一句温暖克制的陪伴语（30字内）"}
2. followups 生成 2–4 条（优先 3 条左右），必须基于 digest 中真实出现的主题/内容，不要编造；如果用户最近在学某个主题，可以追问相关知识点、让其补充例子，或换一个角度提问。
3. tips 最多 3 条，结合今日日程数量/待办/过期情况给出轻量建议。
4. warm_message 像一位安静的陪伴者：如果前几天较忙可以说留点喘息空间，如果内容很少则温和邀请，不要催促，不要过度煽情；结尾可以带 1 个很小的 emoji（如 🌿 / ☀️ / 🌱）。
5. 不要出现“以下是”“作为AI”之类的套话。只输出 JSON。"#;
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": format!("近三日数据（JSON）：\n{}", digest.chars().take(6000).collect::<String>())}
                ]),
            )
            .await?;
        let cleaned = clean_json_block(&raw);
        let v: Value = serde_json::from_str(&cleaned)?;
        Ok(v)
    }

    /// 日记写作辅助：整理正文 / 起标题 / 续写一句 / 反问一句
    pub async fn diary_assist(
        &self,
        action: &str,
        day_label: &str,
        title: &str,
        content: &str,
    ) -> anyhow::Result<Value> {
        match action {
            "title" => {
                let sys = r#"你是日记编辑。根据给定日记内容，给出 3 个简短中文标题（每个 4-12 字），自然、克制、不煽情，不要书名号，不要解释。只输出 JSON 字符串数组，例如 ["雨天散步","慢慢整理的一天","一个小决定"]。"#;
                let raw = self
                    .chat_completion(
                        &self.chat,
                        json!([
                            {"role": "system", "content": sys},
                            {"role": "user", "content": format!("日期：{day_label}\n标题：{title}\n正文：\n{}", content.chars().take(4000).collect::<String>())}
                        ]),
                    )
                    .await?;
                let cleaned = clean_json_array(&raw);
                let arr: Vec<String> = serde_json::from_str::<Vec<String>>(&cleaned)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|t: String| -> String {
                        t.trim()
                            .trim_matches(['《', '》', '"', '「', '」'])
                            .chars()
                            .take(24)
                            .collect::<String>()
                    })
                    .filter(|t: &String| !t.is_empty())
                    .take(3)
                    .collect();
                if arr.is_empty() {
                    anyhow::bail!("模型没有返回可用标题");
                }
                Ok(json!({ "options": arr }))
            }
            "organize" => {
                let sys = r#"你是日记编辑。把用户这篇日记草稿整理得更顺畅、清爽：保留第一人称、原意和具体细节，不要编造，不要添加鸡汤，不要 markdown 标题/加粗/列表符号，直接输出整理后的日记正文。"#;
                let raw = self
                    .chat_completion(
                        &self.chat,
                        json!([
                            {"role": "system", "content": sys},
                            {"role": "user", "content": format!("日期：{day_label}\n标题：{title}\n正文：\n{}", content.chars().take(6000).collect::<String>())}
                        ]),
                    )
                    .await?;
                Ok(json!({ "text": raw.trim() }))
            }
            "continue" => {
                let sys = r#"你是日记写作陪伴者。基于用户已经写的日记，续写一句自然衔接的话（30 字内），不要编造新的事实，不要口号和鸡汤，直接输出续写内容，不要引号。"#;
                let raw = self
                    .chat_completion(
                        &self.chat,
                        json!([
                            {"role": "system", "content": sys},
                            {"role": "user", "content": format!("日期：{day_label}\n标题：{title}\n已写内容：\n{}", content.chars().take(4000).collect::<String>())}
                        ]),
                    )
                    .await?;
                Ok(json!({ "text": raw.trim().chars().take(80).collect::<String>() }))
            }
            _ => {
                let sys = r#"你是日记写作陪伴者。根据用户的日记内容，提出一个温和、具体的自我追问（25 字内），帮助继续回想或思考；不要质问，不要空泛，直接输出问题本身，不要引号。"#;
                let raw = self
                    .chat_completion(
                        &self.chat,
                        json!([
                            {"role": "system", "content": sys},
                            {"role": "user", "content": format!("日期：{day_label}\n标题：{title}\n日记：\n{}", content.chars().take(4000).collect::<String>())}
                        ]),
                    )
                    .await?;
                Ok(json!({ "text": raw.trim().chars().take(80).collect::<String>() }))
            }
        }
    }

    /// 日记草稿：根据某一天的碎片、日程与待办写一篇第一人称日记草稿
    pub async fn write_diary_draft(&self, day_label: &str, context: &str) -> anyhow::Result<String> {
        let sys = r#"你是用户的私人日记助手。根据用户这一天留下的非私密碎片、日程和待办，写一篇第一人称日记草稿。
严格要求：
1. 只基于给出的信息，不要编造没有出现的人和事；
2. 语气自然、克制、像用户本人随手记录，不要空话和鸡汤；
3. 150-300 字，可分 2-3 段；
4. 不要使用 markdown 标题、加粗、列表符号或代码块；
5. 不要写“作为AI”“以下是”之类的套话；只输出日记正文。"#;
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": format!("日期：{day_label}\n\n当天记录：\n{}", context.chars().take(8000).collect::<String>())}
                ]),
            )
            .await?;
        Ok(raw.trim().to_string())
    }

    /// 项目进展摘要：根据项目内碎片与待办生成结构化项目简报
    pub async fn summarize_project(&self, project_name: &str, digest: &str) -> anyhow::Result<Value> {
        let sys = r#"你是个人项目知识管理助手。根据用户某个项目下的碎片记录与待办，生成一份简洁的「项目进展摘要」。
严格要求：
1. 只输出 JSON（不要 markdown 代码块、不要解释），格式：
{"overview":"2-3 句项目当前整体进展（80字内）","progress":["已经推进/已形成的结论 2-4 条"],"open_questions":["尚未解决的问题或待验证的想法 1-3 条，没有则空数组"],"next_steps":["下一步可执行动作 1-3 条"]}
2. 只基于给出的项目数据归纳，不要编造没有出现的内容；不要使用 emoji。
3. 每条控制在 30 字内，具体、克制。只输出 JSON。"#;
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": format!("项目：{project_name}\n\n项目数据（JSON）：\n{}", digest.chars().take(8000).collect::<String>())}
                ]),
            )
            .await?;
        let cleaned = clean_json_block(&raw);
        let v: Value = serde_json::from_str(&cleaned)?;
        Ok(v)
    }

    /// 生成报告的结构化摘要（JSON）：一句总述 + 综述段落 + 下一步动作
    /// 前端只渲染结构化字段，不再直接渲染模型生成的 HTML。
    pub async fn generate_report_digest(&self, period_label: &str, digest: &str) -> anyhow::Result<Value> {
        let sys = r#"你是个人碎片沉淀助手的报告编辑。根据用户本期的碎片数据，写一份中文「__TITLE__」的结构化摘要。
严格要求：
1. 只输出 JSON（不要 markdown 代码块、不要任何解释文字），格式：
{"lead":"一句总述（40字内，概括本期沉淀重点）","paragraphs":["综述段落1","综述段落2","综述段落3"],"actions":["下一步可执行的行动1","行动2"],"citations":{"lead":[1],"paragraphs":[[1,2],[3],[2]],"actions":[[1]]}}
2. paragraphs 写 2-3 段，每段 60-120 字，像档案刊物的编者按：基于碎片归纳本期关注点、进展、变化与未决问题；不得编造数据中没有的事实。
3. actions 最多 3 条，只写数据里能看出或明显合理的下一步动作；没有则返回空数组。
4. citations 用来标注每条结论对应的来源碎片：输入数据中 fragments 每条都带有 ref 编号（1 起）；lead、paragraphs 的每个段落、actions 的每个行动分别给出 0-3 个来源 ref 编号，必须真实对应支撑该结论的碎片，无法确定就返回空数组。不要在正文里写 [1] 之类的编号，编号由系统渲染。
5. 语气克制、具体，不要写“以下是报告”“作为AI”之类的套话，不要使用 emoji。
6. 如果本期碎片很少或内容零散，只客观记录已有信息和事实，禁止写“实质为空”“信息量有限”“内容未知”“信息稀薄”“无有效内容”等评价性或贬低用户的表述；宁可少写，也不要输出负反馈。
只输出 JSON。"#;
        let sys = sys.replace("__TITLE__", period_label);
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": format!("本期数据（JSON）：\n{}", digest.chars().take(8000).collect::<String>())}
                ]),
            )
            .await?;
        let cleaned = clean_json_block(&raw);
        let v: Value = serde_json::from_str(&cleaned)?;
        let clean_list = |key: &str, max: usize| -> Vec<String> {
            v[key]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str())
                        .map(|x| x.trim().trim_start_matches(['-', '·', ' ']).to_string())
                        .filter(|x| !x.is_empty())
                        .take(max)
                        .collect()
                })
                .unwrap_or_default()
        };
        let lead = v["lead"].as_str().unwrap_or("").trim().to_string();
        let paragraphs = clean_list("paragraphs", 4);
        let actions = clean_list("actions", 3);
        if lead.is_empty() && paragraphs.is_empty() {
            anyhow::bail!("模型返回的报告摘要为空");
        }
        let parse_refs = |v: Option<&Value>| -> Vec<i64> {
            let Some(arr) = v.and_then(|x| x.as_array()) else {
                return Vec::new();
            };
            let mut out = Vec::new();
            for x in arr {
                if let Some(n) = x.as_i64() {
                    if n >= 1 && !out.contains(&n) {
                        out.push(n);
                    }
                }
                if out.len() >= 3 {
                    break;
                }
            }
            out
        };
        let parse_groups = |v: Option<&Value>, expected: usize| -> Vec<Vec<i64>> {
            let Some(arr) = v.and_then(|x| x.as_array()) else {
                return Vec::new();
            };
            arr.iter()
                .take(expected)
                .map(|item| parse_refs(Some(item)))
                .collect()
        };
        let citations = v.get("citations");
        let lead_refs = parse_refs(citations.and_then(|c| c.get("lead")));
        let paragraph_refs =
            parse_groups(citations.and_then(|c| c.get("paragraphs")), paragraphs.len());
        let action_refs = parse_groups(citations.and_then(|c| c.get("actions")), actions.len());
        Ok(json!({
            "lead": lead,
            "paragraphs": paragraphs,
            "actions": actions,
            "citations": {
                "lead": lead_refs,
                "paragraphs": paragraph_refs,
                "actions": action_refs,
            }
        }))
    }

    /// 主题聚类建议：找出现有主题中明显同义、应合并的主题对
    pub async fn suggest_topic_merges(
        &self,
        topics: &[(String, i64)],
    ) -> anyhow::Result<Vec<(String, String, String)>> {
        if topics.len() < 2 {
            return Ok(Vec::new());
        }
        let list = topics
            .iter()
            .map(|(t, n)| format!("- {}（{} 条）", t, n))
            .collect::<Vec<_>>()
            .join("\n");
        let sys = r#"你是个人碎片管理助手。下面列出了用户现有的主题名和碎片数量。请找出明显同义、指向同一领域或可合并的主题对，只输出 JSON：
{"merges":[{"source":"需要被合并的源主题","target":"保留的目标主题","reason":"简短原因"}]}
要求：
1. source 和 target 必须严格来自输入列表且不能相同；
2. 只合并确实同义/重复的主题（例如“问候测试”和“寒暄问候”），不确定就不要合并；
3. target 优先选择碎片更多、名称更规范的主题；
4. 最多返回 5 条，没有就给空数组 [];
5. 只输出 JSON，不要解释。"#;
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": format!("主题列表：\n{}", list)}
                ]),
            )
            .await?;
        let cleaned = clean_json_block(&raw);
        let v: Value = serde_json::from_str(&cleaned).unwrap_or(Value::Null);
        let Some(arr) = v.get("merges").and_then(|x| x.as_array()) else {
            return Ok(Vec::new());
        };
        let names: std::collections::HashSet<String> = topics
            .iter()
            .map(|(t, _)| t.to_lowercase())
            .collect();
        let mut out = Vec::new();
        for item in arr {
            let source = item.get("source").and_then(|x| x.as_str()).unwrap_or("").trim().trim_start_matches('#').trim().to_string();
            let target = item.get("target").and_then(|x| x.as_str()).unwrap_or("").trim().trim_start_matches('#').trim().to_string();
            let reason = item.get("reason").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            if source.is_empty()
                || target.is_empty()
                || source.eq_ignore_ascii_case(&target)
                || !names.contains(&source.to_lowercase())
                || !names.contains(&target.to_lowercase())
            {
                continue;
            }
            if out.iter().any(|(s, t, _): &(String, String, String)| s.eq_ignore_ascii_case(&source) && t.eq_ignore_ascii_case(&target)) {
                continue;
            }
            out.push((source, target, reason));
            if out.len() >= 5 {
                break;
            }
        }
        Ok(out)
    }

    /// 重温策展：对规则预筛出的候选碎片做语义/重要性筛选，输出结构化重温内容
    pub async fn curate_review(
        &self,
        period_label: &str,
        candidates_json: &str,
        feedback_context: &str,
    ) -> anyhow::Result<Value> {
        let sys_tpl = r#"你是个人知识库的「重温策展人」。本次重温周期：__PERIOD__。用户长期沉淀了知识、随想等碎片，现在需要从候选列表中挑选 1–3 条最值得回看的，并用结构化方式梳理出来。
严格要求：
1. 只输出 JSON（不要 markdown 代码块、不要解释文字），格式：
{"items":[{"id":"候选id","title":"凝练标题（不超过18字）","summary":"用 1-2 句话梳理这条内容为什么值得重温（不超过90字）","points":["关键点1","关键点2"],"reason":"入选理由，侧重语义价值/重要性判断（不超过36字）","importance":1-5,"questions":["引发思考的开放性问题1","问题2"]}]}
2. id 必须严格来自输入候选中出现的 id，不得编造；items 数量为 1–3 条，按 importance 从高到低排序。
3. 优先选择：有明确知识价值/长期复用性、能形成认知复利、重要但可能被遗忘的内容；不要只看是否带实体标签，要综合语义、重要性和时效判断；如果是上周周期，请优先挑选能代表整周脉络或最值得巩固的内容。
4. points 最多 3 条，每条简洁具体；questions 给 1–3 个能引发反思、迁移或行动的问题（不要泛泛而谈，要结合该条内容，但不得编造候选里没有的信息）。
5. 语气克制、具体，不要使用 emoji。
6. 参考用户近期重温反馈：已掌握的内容不要再次推荐；carried_over=true 表示此前延后到期的回顾内容；用户多次延后时优先挑选更容易切入、价值明确的内容。
只输出 JSON。"#;
        let sys = sys_tpl.replace("__PERIOD__", period_label);
        let user_prompt = format!(
            "{}\n候选碎片列表（JSON）：\n{}",
            feedback_context,
            candidates_json.chars().take(7000).collect::<String>()
        );
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": user_prompt}
                ]),
            )
            .await?;
        let cleaned = clean_json_block(&raw);
        let v: Value = serde_json::from_str(&cleaned)?;
        if !v.get("items").map(|x| x.is_array()).unwrap_or(false) {
            anyhow::bail!("模型返回的重温结果缺少 items 数组");
        }
        Ok(v)
    }

    /// 兼容旧调用：无项目语境的普通理解
    pub async fn understand(&self, text: &str, kind: &str) -> anyhow::Result<Classification> {
        Ok(self
            .understand_with_context(text, kind, None, &[])
            .await?
            .classification)
    }

    /// 结构化理解：返回四分类 + 主题 + 标签 + 时限；
    /// 支持携带当前项目词表约束生成，以及无项目时从用户项目列表中给出归属建议。
    pub async fn understand_with_context(
        &self,
        text: &str,
        kind: &str,
        project: Option<&ProjectPromptInfo>,
        project_options: &[ProjectOptionInfo],
    ) -> anyhow::Result<UnderstandOutcome> {
        let mut sys = String::from(
            r#"你是个人碎片整理助手。根据用户的一条碎片，输出 JSON（不要 markdown 代码块）：
{"summary":"一句话摘要(不超过40字)","cat":"proj|know|todo|think","topic":"简短主题(2-6字)","tags":["2-4个具体标签"],"due_label":"有时限时填（如 明天/周五/下周一），否则 null","entities":["关键实体"],"suggested_project":"建议归入的项目名或 null","project_reason":"建议原因或 null"}
分类口径（互斥）：proj=正在推进的事/有上下文；know=可复用的结论、资料、方法；todo=要做的动作，有时限或明确对象；think=情绪、碎片、随想。
标签要求：2-4 个具体主题词（如 产品构想、ASR、时间管理），禁止只给「随想」「其他」「未分类」这类无信息标签。
entities：抽取人名、项目名、产品名等关键实体，没有则空数组。"#,
        );
        if let Some(p) = project {
            sys.push_str(&format!(
                "\n当前碎片已归属项目「{}」。",
                p.name
            ));
            if !p.aliases.is_empty() {
                sys.push_str(&format!("项目别名：{}。", p.aliases.join("、")));
            }
            if !p.topics.is_empty() {
                sys.push_str(&format!(
                    "\n该项目已有主题词表：{}。topic 必须优先从已有主题词中选择，语义相近时复用完全相同的词；只有确实没有合适主题时才新建 2-6 字的新主题。",
                    p.topics.join(" / ")
                ));
            }
            if !p.tags.is_empty() {
                sys.push_str(&format!(
                    "\n该项目已有标签词表：{}。tags 应尽量复用已有标签，只有出现新概念时才新增（最多 4 个）。",
                    p.tags.join(" / ")
                ));
            }
            sys.push_str("\n不要建议更换项目，suggested_project 必须返回 null。");
        } else if !project_options.is_empty() {
            let list = project_options
                .iter()
                .map(|p| {
                    let mut s = p.name.clone();
                    if !p.aliases.is_empty() {
                        s.push_str(&format!("(别名: {})", p.aliases.join("、")));
                    }
                    if !p.description.is_empty() {
                        s.push_str(&format!(" - {}", p.description));
                    }
                    s
                })
                .collect::<Vec<_>>()
                .join("；");
            sys.push_str(&format!(
                "\n用户已有项目：{list}。判断归属时优先考虑已有项目：只要碎片内容明确提到其中某个项目名或别名（忽略大小写，项目名紧邻中文、位于开头或正文中都算），就必须把完整项目名填入 suggested_project（必须原样返回项目列表中的名称）；只有内容确实与所有已有项目无关时才返回 null。project_reason 用 20 字内说明原因。"
            ));
        } else {
            sys.push_str("\n用户还没有创建项目，suggested_project 和 project_reason 返回 null。");
        }
        sys.push_str("\n只输出 JSON。");
        let user = format!("类型：{kind}\n内容：{text}");
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": user}
                ]),
            )
            .await?;
        let cleaned = clean_json_block(&raw);
        let v: Value = serde_json::from_str(&cleaned)?;
        let cat = match v["cat"].as_str().unwrap_or("think") {
            "proj" => Category::Proj,
            "know" => Category::Know,
            "todo" => Category::Todo,
            _ => Category::Think,
        };
        let topic = v["topic"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("随想")
            .to_string();
        let mut tags: Vec<String> = v["tags"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| t.as_str())
                    .map(|s| s.trim().trim_start_matches('#').to_string())
                    .filter(|s| !s.is_empty())
                    .take(4)
                    .collect()
            })
            .unwrap_or_default();
        if tags.is_empty() {
            tags.push(cat.label().to_string());
        }
        let due_label = v["due_label"]
            .as_str()
            .filter(|s| !s.is_empty() && *s != "null")
            .map(|s| s.to_string());
        let summary = v["summary"]
            .as_str()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let t = text.split_whitespace().collect::<Vec<_>>().join(" ");
                if t.chars().count() <= 60 {
                    t
                } else {
                    t.chars().take(60).collect::<String>() + "…"
                }
            });
        let entities: Vec<String> = v["entities"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| t.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .take(6)
                    .collect()
            })
            .unwrap_or_default();
        let suggested_project = if project.is_some() {
            None
        } else {
            let raw_name = v["suggested_project"]
                .as_str()
                .map(|s| s.trim().trim_start_matches("项目：").trim().to_string())
                .filter(|s| !s.is_empty() && s != "null");
            raw_name.and_then(|name| {
                project_options.iter().find_map(|p| {
                    if p.name.eq_ignore_ascii_case(&name)
                        || p.aliases.iter().any(|a| a.eq_ignore_ascii_case(&name))
                    {
                        Some(p.name.clone())
                    } else {
                        None
                    }
                })
            })
        };
        let suggestion_reason = if suggested_project.is_some() {
            v["project_reason"]
                .as_str()
                .map(|s| s.trim().chars().take(60).collect::<String>())
                .filter(|s| !s.is_empty() && s != "null")
        } else {
            None
        };
        Ok(UnderstandOutcome {
            classification: Classification {
                cat,
                topic,
                tags,
                due_label,
                summary,
                entities,
            },
            suggested_project,
            suggestion_reason,
        })
    }

    /// 从碎片摘要中提取长期记忆（偏好 / 进行中的项目 / 约定 / 事实）
    pub async fn extract_memories(&self, digest: &str) -> anyhow::Result<Vec<(String, String)>> {
        let sys = r#"你是个人记忆提取助手。根据用户最近的碎片和已有记忆，做「记忆提取」：找出值得长期记住的稳定信息：
- preference：用户的偏好、习惯（如 喜欢简短回答、习惯用语音记录）
- project：正在推进的项目及其当前状态
- convention：约定、规则、时间安排
- fact：关于用户或身边人的长期事实
输出 JSON 数组（不要 markdown 代码块），最多 10 条，每条 {"kind":"preference|project|convention|fact","content":"一句中文陈述"}。
只保留稳定、跨会话有用的信息，忽略一次性琐事；已有记忆不要重复输出。没有可提取的就输出 []。"#;
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": digest}
                ]),
            )
            .await?;
        let cleaned = clean_json_array(&raw);
        let v: Value = serde_json::from_str(&cleaned)?;
        let mut out = Vec::new();
        if let Some(arr) = v.as_array() {
            for item in arr {
                let content = item["content"].as_str().unwrap_or_default().trim().to_string();
                if content.is_empty() {
                    continue;
                }
                let kind = match item["kind"].as_str().unwrap_or("fact") {
                    "preference" => "preference",
                    "project" => "project",
                    "convention" => "convention",
                    _ => "fact",
                }
                .to_string();
                out.push((kind, content));
                if out.len() >= 12 {
                    break;
                }
            }
        }
        Ok(out)
    }

    /// 网页正文摘要：把抓取到的标题与正文提炼成 100-200 字中文要点
    pub async fn summarize_link(&self, title: &str, text: &str) -> anyhow::Result<String> {
        let sys = "你是网页内容摘要助手。根据网页标题和正文，用简洁中文写 2-4 句核心要点（100-200 字），保留关键结论、观点或数字；不要编造正文没有的信息，不要输出 markdown。";
        let body: String = text.chars().take(6000).collect();
        let user = format!("标题：{title}\n\n正文（可能被截断）：\n{body}");
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": user}
                ]),
            )
            .await?;
        Ok(raw.trim().to_string())
    }

    /// 图片/白板理解：返回整理后的中文要点（使用视觉模型配置）
    pub async fn describe_image(&self, bytes: &[u8], mime: &str) -> anyhow::Result<String> {
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        let data_url = format!("data:{mime};base64,{b64}");
        let messages = json!([{
            "role": "user",
            "content": [
                {"type": "text", "text": "请识别这张图片（可能是白板、截图或照片）中的主要文字与要点，整理成一段简洁的中文，只输出整理后的内容。"},
                {"type": "image_url", "image_url": {"url": data_url}}
            ]
        }]);
        self.chat_completion(&self.vision, messages).await
    }

    /// 语音转写：优先 OpenAI 兼容 /audio/transcriptions；
    /// 阿里云百炼（aliyuncs.com）走 DashScope 原生接口，按模型自动选择同步/异步/对话式 ASR。
    pub async fn transcribe(&self, bytes: Vec<u8>, filename: &str, mime: &str) -> anyhow::Result<String> {
        let p = &self.asr;
        if !p.ready() {
            anyhow::bail!("未配置 ASR 模型");
        }
        let started = std::time::Instant::now();
        let base = p.base.trim_end_matches('/');
        let text = if is_aliyun_host(base) {
            self.transcribe_dashscope(base, bytes, filename, mime).await?
        } else {
            self.transcribe_openai_compat(base, bytes, filename, mime).await?
        };
        tracing::info!(
            "[AI] 语音转写 model={} provider={} 耗时={}ms 文本={}字",
            p.model,
            host_of(&p.base),
            started.elapsed().as_millis(),
            text.chars().count()
        );
        Ok(text)
    }

    /// OpenAI 兼容 /audio/transcriptions（硅基流动、OpenAI、Groq 等）
    async fn transcribe_openai_compat(
        &self,
        base: &str,
        bytes: Vec<u8>,
        filename: &str,
        mime: &str,
    ) -> anyhow::Result<String> {
        let p = &self.asr;
        let started = std::time::Instant::now();
        let mut urls = vec![format!("{base}/audio/transcriptions")];
        // 有些服务商要求 Base 带 /v1（如硅基流动）；用户只填域名时自动补一次 /v1 兜底
        if !base.contains("/v1") {
            urls.push(format!("{base}/v1/audio/transcriptions"));
        }
        let mut last_err: Option<String> = None;
        for (idx, url) in urls.iter().enumerate() {
            let has_fallback = idx + 1 < urls.len();
            let part = reqwest::multipart::Part::bytes(bytes.clone())
                .file_name(filename.to_string())
                .mime_str(mime)?;
            let form = reqwest::multipart::Form::new()
                .part("file", part)
                .text("model", p.model.clone());
            let resp = self
                .http
                .post(url)
                .bearer_auth(&p.key)
                .multipart(form)
                .send()
                .await
                .map_err(|e| anyhow::anyhow!("ASR 请求失败（{url}）：{e}"))?;
            let status = resp.status();
            let raw = resp.text().await.unwrap_or_default();
            let body: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            if status.is_success() {
                let text = body
                    .get("text")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .unwrap_or_else(|| {
                        if body.is_null() {
                            raw.trim().to_string()
                        } else {
                            String::new()
                        }
                    });
                tracing::info!(
                    "[AI] 语音转写 model={} provider={} 耗时={}ms 文本={}字",
                    p.model,
                    host_of(&p.base),
                    started.elapsed().as_millis(),
                    text.chars().count()
                );
                return Ok(text);
            }
            let detail = http_error_detail(status, &raw);
            last_err = Some(detail.clone());
            if has_fallback && (status.as_u16() == 404 || status.as_u16() == 405) {
                tracing::warn!("[AI] ASR 路径 {url} 返回 {status}，尝试自动补 /v1 重试");
                continue;
            }
            anyhow::bail!("ASR 接口错误 {detail}（请求地址：{url}）");
        }
        anyhow::bail!(
            "ASR 接口错误：{}",
            last_err.unwrap_or_else(|| "未知错误".into())
        );
    }

    /// 阿里云百炼：按模型名选择对应原生协议
    async fn transcribe_dashscope(
        &self,
        base: &str,
        bytes: Vec<u8>,
        filename: &str,
        mime: &str,
    ) -> anyhow::Result<String> {
        let model = self.asr.model.trim().to_lowercase();
        let is_filetrans = model.contains("filetrans");
        if (model.starts_with("qwen3-asr") || model.starts_with("qwen-asr")) && !is_filetrans {
            // Qwen3-ASR-Flash：OpenAI 兼容 chat/completions + input_audio Data URI
            self.transcribe_dashscope_chat(base, &bytes, filename, mime).await
        } else if model.starts_with("fun-asr-flash")
            || model.starts_with("qwen-audio-asr-flash")
            || (model.starts_with("qwen-audio-") && model.contains("asr-flash") && !is_filetrans)
        {
            // Fun-ASR-Flash / Qwen-Audio-ASR-Flash：同步多模态接口，支持 Base64 Data URI
            self.transcribe_dashscope_sync(base, &bytes, filename, mime).await
        } else {
            // Fun-ASR / Paraformer / Filetrans：异步提交 + 轮询，只接受公网音频 URL
            self.transcribe_dashscope_async(base, &bytes, filename, mime).await
        }
    }

    async fn transcribe_dashscope_chat(
        &self,
        base: &str,
        bytes: &[u8],
        filename: &str,
        mime: &str,
    ) -> anyhow::Result<String> {
        let p = &self.asr;
        let root = dashscope_api_root(base);
        let compat = if base.ends_with("/v1") {
            base.to_string()
        } else {
            format!("{root}/compatible-mode/v1")
        };
        let url = format!("{compat}/chat/completions");
        let data = audio_data_uri(bytes, mime, filename);
        let body = json!({
            "model": p.model,
            "messages": [{
                "role": "user",
                "content": [{
                    "type": "input_audio",
                    "input_audio": { "data": data }
                }]
            }],
            "stream": false,
            "asr_options": {}
        });
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&p.key)
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("ASR 请求失败（{url}）：{e}"))?;
        let status = resp.status();
        let raw = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            anyhow::bail!("ASR 接口错误 {}（请求地址：{url}）", http_error_detail(status, &raw));
        }
        let v: Value = serde_json::from_str(&raw)
            .map_err(|_| anyhow::anyhow!("ASR 响应不是有效 JSON（请求地址：{url}）：{}", snippet(&raw)))?;
        Ok(extract_dashscope_text(&v))
    }

    async fn transcribe_dashscope_sync(
        &self,
        base: &str,
        bytes: &[u8],
        filename: &str,
        mime: &str,
    ) -> anyhow::Result<String> {
        let p = &self.asr;
        let root = dashscope_api_root(base);
        let url = format!("{root}/api/v1/services/aigc/multimodal-generation/generation");
        let data = audio_data_uri(bytes, mime, filename);
        let format = audio_format(mime, filename);
        let body = json!({
            "model": p.model,
            "input": {
                "messages": [{
                    "role": "user",
                    "content": [{
                        "type": "input_audio",
                        "input_audio": { "data": data }
                    }]
                }]
            },
            "parameters": { "format": format }
        });
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&p.key)
            .header("X-DashScope-SSE", "disable")
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("ASR 请求失败（{url}）：{e}"))?;
        let status = resp.status();
        let raw = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            anyhow::bail!("ASR 接口错误 {}（请求地址：{url}）", http_error_detail(status, &raw));
        }
        let v: Value = serde_json::from_str(&raw)
            .map_err(|_| anyhow::anyhow!("ASR 响应不是有效 JSON（请求地址：{url}）：{}", snippet(&raw)))?;
        if let Some(code) = v.get("code").and_then(|x| x.as_str()) {
            let msg = v.get("message").and_then(|x| x.as_str()).unwrap_or("");
            anyhow::bail!("ASR 接口错误 {code}: {msg}（请求地址：{url}）");
        }
        Ok(extract_dashscope_text(&v))
    }

    async fn transcribe_dashscope_async(
        &self,
        base: &str,
        bytes: &[u8],
        filename: &str,
        mime: &str,
    ) -> anyhow::Result<String> {
        let p = &self.asr;
        let public_base = self.public_base_url.trim_end_matches('/');
        let low = public_base.to_lowercase();
        if public_base.is_empty()
            || low.contains("://127.0.0.1")
            || low.contains("://localhost")
            || low.contains("://0.0.0.0")
            || low.contains("://[::1]")
        {
            anyhow::bail!(
                "当前 ASR 模型 {} 需要服务商从公网拉取音频，但 PUBLIC_BASE_URL 为本地地址（{}）；请配置为公网地址后重启服务",
                p.model,
                public_base
            );
        }
        let token = crate::asr_temp::publish(bytes.to_vec(), &audio_mime(mime, filename));
        let audio_url = format!("{public_base}/api/v1/asr-audio/{token}");
        let root = dashscope_api_root(base);
        let submit_url = format!("{root}/api/v1/services/audio/asr/transcription");
        let body = json!({
            "model": p.model,
            "input": { "file_urls": [audio_url] },
            "parameters": {}
        });
        let resp = self
            .http
            .post(&submit_url)
            .bearer_auth(&p.key)
            .header("X-DashScope-Async", "enable")
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("ASR 提交失败（{submit_url}）：{e}"))?;
        let status = resp.status();
        let raw = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            anyhow::bail!("ASR 接口错误 {}（请求地址：{submit_url}）", http_error_detail(status, &raw));
        }
        let v: Value = serde_json::from_str(&raw)
            .map_err(|_| anyhow::anyhow!("ASR 响应不是有效 JSON（请求地址：{submit_url}）：{}", snippet(&raw)))?;
        let task_id = v
            .pointer("/output/task_id")
            .and_then(|x| x.as_str())
            .or_else(|| v.get("task_id").and_then(|x| x.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();
        if task_id.is_empty() {
            anyhow::bail!("ASR 提交失败：{}", snippet(&raw));
        }

        let query_url = format!("{root}/api/v1/tasks/{task_id}");
        let mut last_status = String::new();
        for _ in 0..120 {
            let resp = self
                .http
                .get(&query_url)
                .bearer_auth(&p.key)
                .send()
                .await
                .map_err(|e| anyhow::anyhow!("ASR 任务查询失败（{query_url}）：{e}"))?;
            let status = resp.status();
            let raw = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                anyhow::bail!("ASR 任务查询错误 {}（请求地址：{query_url}）", http_error_detail(status, &raw));
            }
            let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            if v.is_null() {
                anyhow::bail!("ASR 任务查询响应不是有效 JSON：{}", snippet(&raw));
            }
            let task_status = v
                .pointer("/output/task_status")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            last_status = task_status.clone();
            match task_status.as_str() {
                "SUCCEEDED" => {
                    if let Some(result_url) = v
                        .pointer("/output/results/0/transcription_url")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                    {
                        let resp = self
                            .http
                            .get(result_url)
                            .send()
                            .await
                            .map_err(|e| anyhow::anyhow!("下载 ASR 结果失败：{e}"))?;
                        let status = resp.status();
                        let raw = resp.text().await.unwrap_or_default();
                        if !status.is_success() {
                            anyhow::bail!("下载 ASR 结果失败 {status}：{}", snippet(&raw));
                        }
                        let rv: Value = serde_json::from_str(&raw)
                            .map_err(|_| anyhow::anyhow!("ASR 结果不是有效 JSON：{}", snippet(&raw)))?;
                        return Ok(extract_funasr_result_text(&rv));
                    }
                    let detail = v
                        .pointer("/output/results/0/message")
                        .and_then(|x| x.as_str())
                        .unwrap_or("未返回识别结果");
                    anyhow::bail!("ASR 转写失败：{detail}");
                }
                "FAILED" | "CANCELED" | "CANCELLED" | "UNKNOWN" => {
                    let detail = v
                        .pointer("/output/results/0/message")
                        .and_then(|x| x.as_str())
                        .or_else(|| v.get("message").and_then(|x| x.as_str()))
                        .unwrap_or("未知错误");
                    let code = v
                        .pointer("/output/results/0/code")
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    anyhow::bail!("ASR 转写失败（{task_status}）{code}：{detail}");
                }
                _ => tokio::time::sleep(Duration::from_secs(1)).await,
            }
        }
        anyhow::bail!("ASR 转写超时（任务 {task_id}，最后状态：{last_status}），请稍后重试")
    }

}

/// 从 base URL 中提取主机名，方便日志里识别是哪个服务商
fn host_of(base: &str) -> String {
    base.split("://").nth(1).unwrap_or(base).split('/').next().unwrap_or(base).to_string()
}

fn is_aliyun_host(base: &str) -> bool {
    host_of(base).to_lowercase().ends_with("aliyuncs.com")
}

/// 从百炼兼容模式地址推导原生 API 根地址：
/// https://{workspace}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1 -> https://{workspace}.cn-beijing.maas.aliyuncs.com
fn dashscope_api_root(base: &str) -> String {
    let mut b = base.trim_end_matches('/');
    for suffix in ["/compatible-mode/v1", "/compatible-mode", "/api/v1"] {
        if let Some(stripped) = b.strip_suffix(suffix) {
            b = stripped.trim_end_matches('/');
            break;
        }
    }
    b.to_string()
}

fn audio_mime(mime: &str, filename: &str) -> String {
    let m = mime.split(';').next().unwrap_or("").trim().to_lowercase();
    if m.starts_with("audio/") {
        return m;
    }
    match filename.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "mp3" => "audio/mpeg".into(),
        "m4a" | "mp4" => "audio/mp4".into(),
        "webm" => "audio/webm".into(),
        "ogg" | "opus" => "audio/ogg".into(),
        "aac" => "audio/aac".into(),
        "flac" => "audio/flac".into(),
        "wav" => "audio/wav".into(),
        _ => "audio/wav".into(),
    }
}

/// 百炼同步 ASR 接口 parameters.format 必填，按文件名/ MIME 推断
fn audio_format(mime: &str, filename: &str) -> String {
    let ext = filename.rsplit('.').next().unwrap_or("").to_lowercase();
    let from_ext = match ext.as_str() {
        "wav" => "wav",
        "mp3" => "mp3",
        "m4a" | "mp4" => "m4a",
        "webm" => "webm",
        "ogg" => "ogg",
        "opus" => "opus",
        "aac" => "aac",
        "flac" => "flac",
        "amr" => "amr",
        "wma" => "wma",
        "avi" => "avi",
        "flv" => "flv",
        "mkv" => "mkv",
        "mov" => "mov",
        "mpeg" | "mpg" => "mpeg",
        "wmv" => "wmv",
        _ => "",
    };
    if !from_ext.is_empty() {
        return from_ext.to_string();
    }
    let m = mime.split(';').next().unwrap_or("").trim().to_lowercase();
    let from_mime = match m.as_str() {
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => "m4a",
        "audio/webm" => "webm",
        "audio/ogg" => "ogg",
        "audio/opus" => "opus",
        "audio/aac" => "aac",
        "audio/flac" => "flac",
        "audio/amr" => "amr",
        _ => "",
    };
    if !from_mime.is_empty() {
        from_mime.to_string()
    } else {
        "wav".to_string()
    }
}

fn audio_data_uri(bytes: &[u8], mime: &str, filename: &str) -> String {
    let m = audio_mime(mime, filename);
    format!(
        "data:{m};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

fn snippet(raw: &str) -> String {
    let s: String = raw.trim().chars().take(300).collect();
    if s.is_empty() {
        "（空响应）".to_string()
    } else {
        s
    }
}

fn http_error_detail(status: reqwest::StatusCode, raw: &str) -> String {
    let body: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
    if body.is_null() {
        let s = snippet(raw);
        if s == "（空响应）" {
            status.to_string()
        } else {
            format!("{status}: {s}")
        }
    } else {
        format!("{status}: {body}")
    }
}

/// 从百炼同步/对话式 ASR 响应中提取文本（兼容多种返回结构）
fn extract_dashscope_text(v: &Value) -> String {
    let pick = |x: Option<&Value>| -> Option<String> {
        x.and_then(|t| t.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    if let Some(t) = pick(v.pointer("/output/sentence/text")) {
        return t;
    }
    if let Some(arr) = v.pointer("/output/sentences").and_then(|x| x.as_array()) {
        let joined: String = arr
            .iter()
            .filter_map(|s| s.get("text").and_then(|x| x.as_str()))
            .collect::<Vec<_>>()
            .join("");
        if !joined.trim().is_empty() {
            return joined.trim().to_string();
        }
    }
    if let Some(t) = pick(v.pointer("/output/text")) {
        return t;
    }
    for ptr in ["/output/choices/0/message/content", "/choices/0/message/content"] {
        match v.pointer(ptr) {
            Some(Value::String(s)) if !s.trim().is_empty() => return s.trim().to_string(),
            Some(Value::Array(arr)) => {
                let joined: String = arr
                    .iter()
                    .filter_map(|item| {
                        item.get("text")
                            .and_then(|x| x.as_str())
                            .or_else(|| item.as_str())
                    })
                    .collect::<Vec<_>>()
                    .join("");
                if !joined.trim().is_empty() {
                    return joined.trim().to_string();
                }
            }
            _ => {}
        }
    }
    String::new()
}

/// 从 Fun-ASR 异步结果 JSON（transcription_url 指向的文件）中提取文本
fn extract_funasr_result_text(v: &Value) -> String {
    let mut parts = Vec::new();
    if let Some(arr) = v.get("transcripts").and_then(|x| x.as_array()) {
        for item in arr {
            if let Some(t) = item
                .get("text")
                .and_then(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                parts.push(t.to_string());
                continue;
            }
            if let Some(sentences) = item.get("sentences").and_then(|x| x.as_array()) {
                let joined: String = sentences
                    .iter()
                    .filter_map(|s| s.get("text").and_then(|x| x.as_str()))
                    .collect::<Vec<_>>()
                    .join("");
                if !joined.trim().is_empty() {
                    parts.push(joined.trim().to_string());
                }
            }
        }
    }
    parts.join("\n")
}

fn clean_json_block(s: &str) -> String {
    let t = s.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t);
    // 兜底：截取第一个 { 到最后一个 }
    if let (Some(a), Some(b)) = (t.find('{'), t.rfind('}')) {
        if a <= b {
            return t[a..=b].to_string();
        }
    }
    t.trim().to_string()
}

fn clean_json_array(s: &str) -> String {
    let t = s.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t);
    if let (Some(a), Some(b)) = (t.find('['), t.rfind(']')) {
        if a <= b {
            return t[a..=b].to_string();
        }
    }
    t.trim().to_string()
}


/// 配了云模型就用 LLM 理解，失败或未配置时降级到规则版；
/// 内部持有共享锁，设置页更新 AI 配置后无需重启即可生效。
pub struct LlmUnderstanding {
    pub client: std::sync::Arc<std::sync::RwLock<Option<std::sync::Arc<LlmClient>>>>,
}

#[async_trait::async_trait]
impl Understanding for LlmUnderstanding {
    async fn understand(&self, text: &str, kind: &str) -> Classification {
        let current = self.client.read().unwrap().clone();
        if let Some(client) = current.as_ref().filter(|c| c.has_chat()) {
            match client.understand(text, kind).await {
                Ok(c) => return c,
                Err(e) => tracing::warn!("LLM 理解失败，降级为规则版: {e}"),
            }
        }
        classify(text, kind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embed_target_detects_native_embed_endpoint() {
        assert_eq!(
            embed_request_target("http://host.docker.internal:8004/embed"),
            ("http://host.docker.internal:8004/embed".to_string(), true)
        );
        assert_eq!(
            embed_request_target("https://api.example.com/v1"),
            ("https://api.example.com/v1/embeddings".to_string(), false)
        );
    }

    #[test]
    fn rerank_target_avoids_double_suffix() {
        assert_eq!(rerank_request_target("http://host:8002"), "http://host:8002/rerank");
        assert_eq!(rerank_request_target("http://host:8002/rerank/"), "http://host:8002/rerank");
    }
    use crate::config::test_config;

    fn ready_provider() -> ProviderCfg {
        ProviderCfg { base: "http://127.0.0.1:9/v1".into(), key: "k".into(), model: "m".into() }
    }

    #[test]
    fn empty_config_builds_no_client() {
        let cfg = test_config();
        assert!(LlmClient::from_config(&cfg).is_none());
    }

    #[test]
    fn providers_are_independent() {
        let mut cfg = test_config();
        cfg.ai_chat = ProviderCfg { base: "http://chat".into(), key: "k1".into(), model: "chat-m".into() };
        cfg.ai_embed = ProviderCfg { base: "http://embed".into(), key: "k2".into(), model: "embed-m".into() };
        let client = LlmClient::from_config(&cfg).expect("client");
        assert!(client.has_chat());
        assert!(client.has_embed());
        assert!(!client.has_asr());
        assert!(!client.has_vision());
        assert_eq!(client.embed_model_name(), "embed-m");
    }

    #[test]
    fn incomplete_provider_is_not_ready() {
        let mut cfg = test_config();
        cfg.ai_asr = ProviderCfg { base: "http://asr".into(), key: String::new(), model: "asr-m".into() };
        assert!(LlmClient::from_config(&cfg).is_none());
    }

    #[test]
    fn dashscope_root_strips_compat_suffix() {
        assert_eq!(
            dashscope_api_root("https://llm-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/"),
            "https://llm-x.cn-beijing.maas.aliyuncs.com"
        );
        assert_eq!(
            dashscope_api_root("https://dashscope.aliyuncs.com"),
            "https://dashscope.aliyuncs.com"
        );
    }

    #[test]
    fn dashscope_text_extractors_cover_shapes() {
        let chat = json!({"choices":[{"message":{"content":"你好世界"}}]});
        assert_eq!(extract_dashscope_text(&chat), "你好世界");
        let sync = json!({"output":{"sentence":{"text":"同步结果"}}});
        assert_eq!(extract_dashscope_text(&sync), "同步结果");
        let result = json!({"transcripts":[{"text":"第一段"},{"sentences":[{"text":"第二"},{"text":"段"}]}]});
        assert_eq!(extract_funasr_result_text(&result), "第一段\n第二段");
    }

    #[test]
    fn audio_data_uri_uses_audio_mime() {
        assert_eq!(audio_mime("application/octet-stream", "voice.m4a"), "audio/mp4");
        assert!(audio_data_uri(b"hi", "audio/wav", "test.wav").starts_with("data:audio/wav;base64,"));
        assert_eq!(audio_format("audio/wav", "test.wav"), "wav");
        assert_eq!(audio_format("audio/mp4", "voice.m4a"), "m4a");
        assert_eq!(audio_format("audio/webm;codecs=opus", "voice.webm"), "webm");
    }

    #[test]
    fn clean_json_block_strips_code_fence() {
        let raw = "```json\n{\"cat\":\"proj\"}\n```";
        assert_eq!(clean_json_block(raw), "{\"cat\":\"proj\"}");
    }

    #[test]
    fn clean_json_block_extracts_inner_object() {
        let raw = "好的，结果是：{\"a\":1} 谢谢";
        assert_eq!(clean_json_block(raw), "{\"a\":1}");
    }
}
