use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

/// 四分区沉积色分类，与前端 packages/core 保持一致
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub enum Category {
    Proj,
    Think,
    Know,
    Todo,
}

impl Category {
    pub fn label(self) -> &'static str {
        match self {
            Category::Proj => "项目",
            Category::Think => "随想",
            Category::Know => "知识",
            Category::Todo => "待办",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Fragment {
    pub id: Uuid,
    pub user_id: Uuid,
    pub device_id: Option<Uuid>,
    pub kind: String,
    pub status: String,
    pub raw_text: String,
    pub content: String,
    /// AI 生成的一句话摘要（长内容卡片优先显示）
    pub summary: Option<String>,
    /// AI 抽取的关键实体（人 / 事 / 项目名）
    pub entities: Vec<String>,
    pub cat: Option<Category>,
    pub topic: Option<String>,
    pub tags: Vec<String>,
    pub due_at: Option<DateTime<Utc>>,
    pub due_label: Option<String>,
    pub done: bool,
    pub source: String,
    pub meta: Value,
    pub is_private: bool,
    pub client_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct CreateFragment {
    /// 客户端生成的幂等 id；重试不会重复入库
    pub client_id: Option<String>,
    pub kind: String,
    /// 原始文本 / 语音转写稿，留空时用 content
    #[serde(default)]
    pub raw_text: String,
    pub content: String,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub meta: Value,
    /// 私密内容：跳过 AI 加工、向量化，不进入检索 / 报告 / 重温
    #[serde(default)]
    pub is_private: bool,
}

fn default_source() -> String {
    "桌面".to_string()
}

#[derive(Debug, Deserialize)]
pub struct UpdateFragment {
    pub cat: Option<Category>,
    pub topic: Option<String>,
    pub tags: Option<Vec<String>>,
    pub done: Option<bool>,
    pub due_label: Option<String>,
    pub is_private: Option<bool>,
    /// 乐观锁：客户端修改时基于的 updated_at；服务端版本更新过则返回 409 冲突
    pub base_updated_at: Option<DateTime<Utc>>,
}
