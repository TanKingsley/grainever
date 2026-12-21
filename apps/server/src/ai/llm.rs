use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};

use crate::ai::classify::classify;
use crate::ai::{Classification, Understanding};
use crate::config::{Config, ProviderCfg};
use crate::models::Category;

/// 多服务商 AI 客户端：对话 / Embedding / ASR / 视觉 各自独立配置 base、key、model
/// （均走 OpenAI 兼容接口，也可以指向不同的国内云厂商）
#[derive(Clone)]
pub struct LlmClient {
    chat: ProviderCfg,
    embed: ProviderCfg,
    asr: ProviderCfg,
    vision: ProviderCfg,
    http: reqwest::Client,
}

impl LlmClient {
    /// 四类能力都没配置时返回 None
    pub fn from_config(cfg: &Config) -> Option<Self> {
        if !cfg.ai_chat.ready() && !cfg.ai_embed.ready() && !cfg.ai_asr.ready() && !cfg.ai_vision.ready() {
            return None;
        }
        Some(Self {
            chat: cfg.ai_chat.clone(),
            embed: cfg.ai_embed.clone(),
            asr: cfg.ai_asr.clone(),
            vision: cfg.ai_vision.clone(),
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

    /// 文本向量化（OpenAI 兼容 /embeddings）
    pub async fn embed(&self, texts: &[String]) -> anyhow::Result<Vec<Vec<f32>>> {
        let p = &self.embed;
        if !p.ready() {
            anyhow::bail!("未配置 Embedding 模型");
        }
        let started = std::time::Instant::now();
        let resp = self
            .http
            .post(format!("{}/embeddings", p.base))
            .bearer_auth(&p.key)
            .json(&json!({
                "model": p.model,
                "input": texts,
            }))
            .send()
            .await?;
        let status = resp.status();
        let body: Value = resp.json().await?;
        if !status.is_success() {
            anyhow::bail!("Embedding 接口错误 {status}: {body}");
        }
        let data = body["data"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::with_capacity(data.len());
        for item in data {
            let vec: Vec<f32> = item["embedding"]
                .as_array()
                .map(|arr| arr.iter().filter_map(|v| v.as_f64().map(|f| f as f32)).collect())
                .unwrap_or_default();
            if vec.is_empty() {
                anyhow::bail!("Embedding 返回为空");
            }
            out.push(vec);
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
    pub async fn summarize_topic(&self, topic: &str, digest: &str) -> anyhow::Result<String> {
        let sys = r#"你是个人知识助理。用户有一个碎片主题，下面是该主题下的全部碎片记录。请写一份「主题综述」：
- 用简洁中文，4-6 句或 2-4 条短要点（每条以「- 」开头，普通文本，不要 markdown 标题/加粗/代码块）
- 说清楚：这个主题在关注什么；已经形成的结论或推进到哪一步；还没解决的问题 / 下一步可以做什么
- 只基于给出的碎片内容归纳，不要编造没有出现的事实；引用具体信息时保留原意
直接输出综述正文。"#;
        let user = format!("主题：{topic}\n\n该主题下的碎片：\n{}", digest.chars().take(8000).collect::<String>());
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

    /// 生成 HTML 格式的每周沉淀报告（只返回可直接插入页面的 HTML 片段，内联样式，不含 script/style 标签）
    pub async fn generate_report_html(&self, period_label: &str, digest: &str) -> anyhow::Result<String> {
        let sys_tpl = r#"你是个人碎片沉淀助手的报告设计师。根据用户本期的碎片数据，生成一份精美的中文「__TITLE__」HTML 片段。
严格要求：
1. 只输出 HTML 片段（不要 markdown 代码块、不要 <html>/<head>/<body> 外层、不要 <script>、不要 <style> 标签），所有样式用内联 style 属性。
2. 视觉基调「沉积纸感」：页面纸白底 #F3F4F0，卡片 #FDFDFB，正文墨绿 #26332D，辅助 #96A29A，主强调松绿 #33604F；四类归属色：项目 #4C5E9C、随想 #A8752C、知识 #2F7A68、待办 #BF5B3F。
3. 必须包含这些区块（按顺序）：
   - 报告头部：标题「拾穗 · __TITLE__」+ 日期 / 日期范围；
   - 概览：本周新增碎片总数（大号数字）+ 与上周对比；
   - 沉积构成：用一条四段色条（div 宽度按占比）展示 项目/随想/知识/待办 数量与占比；
   - 本周综述：依据碎片内容写 2-3 句中文总结（不得编造数据中没有的内容）；
   - 反复浮现的主题：彩色标签；
   - 到期待办：列表展示内容与时限；
   - 你可能忘了：高亮一条较早的碎片原文；
   - 本周新碎片：最多 8 条，每条含归属色点、主题、一句话摘要；
   - 页脚：数据说明（由拾穗自动生成）。
4. 设计要像一份真正的报告：合理留白，卡片圆角 12-16px，字号层级清晰，宽度必须自适应（外层容器 width:100%、不要写死像素宽度或 max-width），卡片用 width:100% + box-sizing:border-box，表格/图片不要超出容器，保证窗口放大缩小都能自动适配；不要用 emoji。
只输出 HTML 片段。"#;
        let sys = sys_tpl.replace("__TITLE__", period_label);
        let raw = self
            .chat_completion(
                &self.chat,
                json!([
                    {"role": "system", "content": sys},
                    {"role": "user", "content": format!("本周数据（JSON）：\n{}", digest.chars().take(8000).collect::<String>())}
                ]),
            )
            .await?;
        let cleaned = clean_html_block(&raw);
        if cleaned.trim().is_empty() {
            anyhow::bail!("模型返回的 HTML 为空");
        }
        Ok(cleaned)
    }

    /// 结构化理解：返回四分类 + 主题 + 标签 + 时限
    pub async fn understand(&self, text: &str, kind: &str) -> anyhow::Result<Classification> {
        let sys = r#"你是个人碎片整理助手。根据用户的一条碎片，输出 JSON（不要 markdown 代码块）：
{"summary":"一句话摘要(不超过40字)","cat":"proj|know|todo|think","topic":"简短主题(2-6字)","tags":["2-4个具体标签"],"due_label":"有时限时填（如 明天/周五/下周一），否则 null","entities":["关键实体"]}
分类口径（互斥）：proj=正在推进的事/有上下文；know=可复用的结论、资料、方法；todo=要做的动作，有时限或明确对象；think=情绪、碎片、随想。
标签要求：2-4 个具体主题词（如 产品构想、ASR、时间管理），禁止只给「随想」「其他」「未分类」这类无信息标签。
entities：抽取人名、项目名、产品名等关键实体，没有则空数组。
只输出 JSON。"#;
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
        Ok(Classification {
            cat,
            topic,
            tags,
            due_label,
            summary,
            entities,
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

    /// 语音转写（OpenAI 兼容 /audio/transcriptions，使用 ASR 配置）
    pub async fn transcribe(&self, bytes: Vec<u8>, filename: &str, mime: &str) -> anyhow::Result<String> {
        let p = &self.asr;
        if !p.ready() {
            anyhow::bail!("未配置 ASR 模型");
        }
        let started = std::time::Instant::now();
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename.to_string())
            .mime_str(mime)?;
        let form = reqwest::multipart::Form::new()
            .part("file", part)
            .text("model", p.model.clone());
        let resp = self
            .http
            .post(format!("{}/audio/transcriptions", p.base))
            .bearer_auth(&p.key)
            .multipart(form)
            .send()
            .await?;
        let status = resp.status();
        let body: Value = resp.json().await?;
        if !status.is_success() {
            anyhow::bail!("ASR 接口错误 {status}: {body}");
        }
        let text = body["text"].as_str().unwrap_or_default().trim().to_string();
        tracing::info!(
            "[AI] 语音转写 model={} provider={} 耗时={}ms 文本={}字",
            p.model,
            host_of(&p.base),
            started.elapsed().as_millis(),
            text.chars().count()
        );
        Ok(text)
    }
}

/// 从 base URL 中提取主机名，方便日志里识别是哪个服务商
fn host_of(base: &str) -> String {
    base.split("://").nth(1).unwrap_or(base).split('/').next().unwrap_or(base).to_string()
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

fn clean_html_block(s: &str) -> String {
    let t = s.trim();
    let t = t.strip_prefix("```html").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t);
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
