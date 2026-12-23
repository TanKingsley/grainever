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
    pub project_id: Option<Uuid>,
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
    /// 创建时直接指定结构化提醒/到期时间
    #[serde(default)]
    pub due_at: Option<DateTime<Utc>>,
    /// 创建时直接指定所属项目
    #[serde(default)]
    pub project_id: Option<Uuid>,
}

fn default_source() -> String {
    "桌面".to_string()
}

#[derive(Debug, Deserialize)]
pub struct UpdateFragment {
    /// 编辑原文/内容（不传表示不修改）
    pub content: Option<String>,
    pub raw_text: Option<String>,
    pub cat: Option<Category>,
    pub topic: Option<String>,
    pub tags: Option<Vec<String>>,
    pub done: Option<bool>,
    pub due_label: Option<String>,
    /// 结构化到期时间：不传不改；传 null 清除；传时间值设置
    #[serde(default, deserialize_with = "deserialize_double_option_due_at")]
    pub due_at: Option<Option<DateTime<Utc>>>,
    /// 所属项目：不传不改；传 null 清除；传项目 id 设置
    #[serde(default, deserialize_with = "deserialize_double_option_project_id")]
    pub project_id: Option<Option<Uuid>>,
    pub is_private: Option<bool>,
    /// 乐观锁：客户端修改时基于的 updated_at；服务端版本更新过则返回 409 冲突
    pub base_updated_at: Option<DateTime<Utc>>,
}


fn deserialize_double_option_due_at<'de, D>(
    deserializer: D,
) -> Result<Option<Option<DateTime<Utc>>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<DateTime<Utc>>::deserialize(deserializer)?;
    Ok(Some(opt))
}

fn deserialize_double_option_project_id<'de, D>(
    deserializer: D,
) -> Result<Option<Option<Uuid>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<Uuid>::deserialize(deserializer)?;
    Ok(Some(opt))
}
