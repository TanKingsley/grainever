use std::sync::{Arc, RwLock};

use sqlx::PgPool;
use uuid::Uuid;

use crate::ai::llm::LlmClient;
use crate::ai::Understanding;
use crate::config::Config;
use crate::storage::Storage;

/// 同步事件：推给 WebSocket 订阅者
#[derive(Clone, Debug)]
pub struct SyncEvent {
    pub user_id: Uuid,
    pub payload: String,
}

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Config,
    pub ai: Arc<dyn Understanding>,
    /// 运行时 AI 客户端（可在设置页里热更新，无需重启）
    pub llm: Arc<RwLock<Option<Arc<LlmClient>>>>,
    /// MinIO / S3 兼容存储；启动时连不上则为 None
    pub storage: Option<Arc<Storage>>,
    /// 碎片变更广播（WebSocket 实时同步）
    pub tx: tokio::sync::broadcast::Sender<SyncEvent>,
}

impl AppState {
    pub fn llm(&self) -> Option<Arc<LlmClient>> {
        self.llm.read().unwrap().clone()
    }

    pub fn set_llm(&self, client: Option<Arc<LlmClient>>) {
        *self.llm.write().unwrap() = client;
    }
}
