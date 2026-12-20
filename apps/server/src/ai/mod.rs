pub mod classify;
pub mod llm;

use crate::models::Category;

#[derive(Debug, Clone)]
pub struct Classification {
    pub cat: Category,
    pub topic: String,
    pub tags: Vec<String>,
    pub due_label: Option<String>,
    /// 一句话摘要（长内容折叠用）
    pub summary: String,
    /// 关键实体（人 / 事 / 项目名）
    pub entities: Vec<String>,
}

/// AI 理解能力的抽象层。
/// 接国内云 LLM 的结构化输出实现见 llm::LlmUnderstanding，未配置时降级 RuleUnderstanding。
#[async_trait::async_trait]
pub trait Understanding: Send + Sync {
    async fn understand(&self, text: &str, kind: &str) -> Classification;
}
