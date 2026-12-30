use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::ai::llm::LlmClient;
use crate::config::{apply_provider_map, Config, ProviderCfg};
use crate::crypto::FieldCipher;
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
    /// 私密碎片字段加密器
    pub cipher: FieldCipher,
    /// 每个用户自己的 AI 客户端缓存（设置页热更新后替换对应条目）
    pub llm_cache: Arc<RwLock<HashMap<Uuid, Option<Arc<LlmClient>>>>>,
    /// MinIO / S3 兼容存储；启动时连不上则为 None
    pub storage: Option<Arc<Storage>>,
    /// 碎片变更广播（WebSocket 实时同步）
    pub tx: tokio::sync::broadcast::Sender<SyncEvent>,
}

impl AppState {
    /// 读取某个用户的 AI 客户端；未配置该能力时返回 None
    pub async fn llm_for(&self, user_id: Uuid) -> Option<Arc<LlmClient>> {
        if let Ok(cache) = self.llm_cache.read() {
            if let Some(cached) = cache.get(&user_id) {
                return cached.clone();
            }
        }
        let rows = match sqlx::query(
            "SELECT key, value FROM user_settings WHERE user_id = $1 AND key LIKE 'ai.%'",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!("读取用户 AI 配置失败 user={user_id}: {e}");
                return None;
            }
        };
        let mut map = HashMap::new();
        for row in rows {
            let key: String = row.get("key");
            let value: String = row.get("value");
            if let Some(stripped) = key.strip_prefix("ai.") {
                map.insert(stripped.to_string(), value);
            }
        }
        let mut cfg = self.config.clone();
        // 公网多用户模式：AI 模型完全由每个用户自己配置，不继承服务端环境变量里的共享 Key
        if self.config.auth_required {
            cfg.ai_chat = ProviderCfg::default();
            cfg.ai_embed = ProviderCfg::default();
            cfg.ai_asr = ProviderCfg::default();
            cfg.ai_vision = ProviderCfg::default();
        }
        // 平台级自建 Embedding 服务（自托管）作为默认值，用户自己的 Embedding 配置优先
        if let Some(platform_embed) = self.config.platform_embed_provider() {
            cfg.ai_embed = platform_embed;
        }
        apply_provider_map(&mut cfg, &map);
        let client = LlmClient::from_config(&cfg).map(Arc::new);
        if let Ok(mut cache) = self.llm_cache.write() {
            cache.insert(user_id, client.clone());
        }
        client
    }

    pub fn set_llm_for(&self, user_id: Uuid, client: Option<Arc<LlmClient>>) {
        if let Ok(mut cache) = self.llm_cache.write() {
            cache.insert(user_id, client);
        }
    }
}
