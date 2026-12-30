use std::collections::HashMap;
use std::env;

use uuid::Uuid;

/// 单个 AI 能力的服务商配置（OpenAI 兼容接口）
/// 对话 / Embedding / ASR / 视觉 各类能力可以各自使用不同的服务商、不同的 Key
#[derive(Clone, Debug, Default)]
pub struct ProviderCfg {
    pub base: String,
    pub key: String,
    pub model: String,
}

impl ProviderCfg {
    pub fn ready(&self) -> bool {
        !self.base.is_empty() && !self.key.is_empty() && !self.model.is_empty()
    }
}

#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub bind_addr: String,
    /// 鉴权上线前，所有请求都归属到这个开发用户
    pub dev_user_id: Uuid,

    // 对象存储（MinIO / S3 兼容）
    pub s3_endpoint: String,
    pub s3_bucket: String,
    pub s3_access_key: String,
    pub s3_secret_key: String,

    // AI 能力：每类独立配置；环境变量未单独指定 BASE/KEY 时回退到 AI_API_BASE / AI_API_KEY
    pub ai_chat: ProviderCfg,
    pub ai_embed: ProviderCfg,
    pub ai_asr: ProviderCfg,
    pub ai_vision: ProviderCfg,

    /// 平台级自建 Embedding 服务（如 OctoEver /embed）；未设置时使用用户自己的 Embedding 配置
    pub embedding_service_base: String,
    pub embedding_service_key: String,
    pub embedding_service_model: String,
    /// 平台级自建 Rerank 服务（如 OctoEver /rerank）；用于问答/检索结果精排
    pub rerank_base: String,
    pub rerank_key: String,

    /// 对外可访问的服务地址（用于生成周报分享链接，推送到各平台时使用）
    pub public_base_url: String,
    /// 微信公众号接口地址（默认官方地址，可用 WECHAT_API_BASE 指向 mock）
    pub wechat_api_base: String,

    // 账户与鉴权
    pub jwt_secret: String,
    pub auth_required: bool,
    /// 开发模式：请求验证码时直接把验证码返回给客户端（上线接短信/邮件前使用）
    pub auth_dev_mode: bool,
    /// 公网部署时允许的浏览器来源（逗号分隔）；为空表示开发期放开所有来源
    pub cors_origins: Vec<String>,
    // 平台级 SMTP（登录/注册邮箱验证码使用）
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_user: String,
    pub smtp_pass: String,
    pub smtp_from: String,
    /// 私密字段加密密钥材料（建议独立配置 DATA_ENCRYPTION_KEY；留空时由 JWT_SECRET 派生）
    pub data_encryption_key: String,
    /// 部署后默认账号（用户名 + 密码 + 邮箱）；不存在时服务端启动自动创建
    pub default_username: String,
    pub default_password: String,
    pub default_email: String,
}

impl Config {
    /// 是否已配置平台级邮件发送
    pub fn email_otp_ready(&self) -> bool {
        !self.smtp_host.is_empty() && !self.smtp_from.is_empty()
    }
}

/// 规范化 API Base：允许用户直接粘贴完整的接口地址（如 https://api.deepseek.com/chat/completions），
/// 自动裁掉具体接口后缀，保留到 /v1 或域名根为止。
pub fn normalize_base(input: &str) -> String {
    let mut b = input.trim().trim_end_matches('/').to_string();
    for suffix in [
        "/chat/completions",
        "/completions",
        "/embeddings",
        "/audio/transcriptions",
        "/audio/speech",
        "/images/generations",
        "/messages",
    ] {
        if let Some(stripped) = b.strip_suffix(suffix) {
            b = stripped.trim_end_matches('/').to_string();
            break;
        }
    }
    b
}

/// 把用户保存的 AI 配置（键为 chat.base / chat.key / ...）叠加到 Config 上
pub fn apply_provider_map(cfg: &mut Config, map: &HashMap<String, String>) {
    for cap in ["chat", "embed", "asr", "vision"] {
        let p = match cap {
            "chat" => &mut cfg.ai_chat,
            "embed" => &mut cfg.ai_embed,
            "asr" => &mut cfg.ai_asr,
            _ => &mut cfg.ai_vision,
        };
        if let Some(v) = map.get(&format!("{cap}.base")) {
            p.base = normalize_base(v);
        }
        if let Some(v) = map.get(&format!("{cap}.key")) {
            p.key = v.clone();
        }
        if let Some(v) = map.get(&format!("{cap}.model")) {
            p.model = v.clone();
        }
    }
}

fn provider(
    base_var: &str,
    key_var: &str,
    model_var: &str,
    shared_base: &str,
    shared_key: &str,
) -> ProviderCfg {
    ProviderCfg {
        base: normalize_base(&env::var(base_var).unwrap_or_else(|_| shared_base.to_string())),
        key: env::var(key_var).unwrap_or_else(|_| shared_key.to_string()),
        model: env::var(model_var).unwrap_or_default(),
    }
}

impl Config {
    /// 平台级自建 Embedding 配置（EMBEDDING_BASE_URL + EMBEDDING_MODEL）
    pub fn platform_embed_provider(&self) -> Option<ProviderCfg> {
        if self.embedding_service_base.is_empty() || self.embedding_service_model.is_empty() {
            return None;
        }
        Some(ProviderCfg {
            base: self.embedding_service_base.clone(),
            key: if self.embedding_service_key.is_empty() {
                "local".to_string()
            } else {
                self.embedding_service_key.clone()
            },
            model: self.embedding_service_model.clone(),
        })
    }

    pub fn from_env() -> anyhow::Result<Self> {
        let database_url = env::var("DATABASE_URL")
            .unwrap_or_else(|_| "postgres://grainever:grainever@localhost:15432/grainever".into());
        let bind_addr = env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".into());
        let dev_user_id = env::var("DEV_USER_ID")
            .unwrap_or_else(|_| "00000000-0000-0000-0000-000000000001".into())
            .parse::<Uuid>()?;

        let shared_base = env::var("AI_API_BASE").unwrap_or_default();
        let shared_key = env::var("AI_API_KEY").unwrap_or_default();

        Ok(Self {
            database_url,
            bind_addr,
            dev_user_id,
            s3_endpoint: env::var("S3_ENDPOINT").unwrap_or_else(|_| "http://127.0.0.1:19000".into()),
            s3_bucket: env::var("S3_BUCKET").unwrap_or_else(|_| "grainever".into()),
            s3_access_key: env::var("S3_ACCESS_KEY").unwrap_or_else(|_| "grainever".into()),
            s3_secret_key: env::var("S3_SECRET_KEY").unwrap_or_else(|_| "grainever-secret".into()),
            ai_chat: provider("AI_CHAT_BASE", "AI_CHAT_KEY", "AI_CHAT_MODEL", &shared_base, &shared_key),
            ai_embed: provider("AI_EMBED_BASE", "AI_EMBED_KEY", "AI_EMBED_MODEL", &shared_base, &shared_key),
            ai_asr: provider("AI_ASR_BASE", "AI_ASR_KEY", "AI_ASR_MODEL", &shared_base, &shared_key),
            ai_vision: provider("AI_VISION_BASE", "AI_VISION_KEY", "AI_VISION_MODEL", &shared_base, &shared_key),
            embedding_service_base: normalize_base(
                &env::var("EMBEDDING_BASE_URL").unwrap_or_default(),
            ),
            embedding_service_key: env::var("EMBEDDING_API_KEY")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "local".to_string()),
            embedding_service_model: env::var("EMBEDDING_MODEL")
                .unwrap_or_default()
                .trim()
                .to_string(),
            rerank_base: normalize_base(&env::var("RERANK_BASE_URL").unwrap_or_default()),
            rerank_key: env::var("RERANK_API_KEY").unwrap_or_default().trim().to_string(),
            public_base_url: env::var("PUBLIC_BASE_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:8080".into())
                .trim_end_matches('/')
                .to_string(),
            wechat_api_base: env::var("WECHAT_API_BASE")
                .unwrap_or_else(|_| "https://api.weixin.qq.com".into())
                .trim_end_matches('/')
                .to_string(),
            jwt_secret: env::var("JWT_SECRET").unwrap_or_else(|_| "grainever-dev-secret-change-me".into()),
            auth_required: env::var("AUTH_REQUIRED").map(|v| v == "true" || v == "1").unwrap_or(false),
            auth_dev_mode: env::var("AUTH_DEV_MODE").map(|v| v != "false" && v != "0").unwrap_or(true),
            cors_origins: env::var("CORS_ORIGINS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty())
                .collect(),
            smtp_host: env::var("SMTP_HOST").unwrap_or_default().trim().to_string(),
            smtp_port: env::var("SMTP_PORT")
                .ok()
                .and_then(|s| s.trim().parse::<u16>().ok())
                .unwrap_or(465),
            smtp_user: env::var("SMTP_USER").unwrap_or_default().trim().to_string(),
            smtp_pass: env::var("SMTP_PASS").unwrap_or_default(),
            smtp_from: {
                let from = env::var("SMTP_FROM").unwrap_or_default().trim().to_string();
                if from.is_empty() {
                    env::var("SMTP_USER").unwrap_or_default().trim().to_string()
                } else {
                    from
                }
            },
            data_encryption_key: env::var("DATA_ENCRYPTION_KEY").unwrap_or_default(),
            default_username: env::var("DEFAULT_ACCOUNT_USERNAME")
                .unwrap_or_else(|_| "grainever".into())
                .trim()
                .to_lowercase(),
            default_password: env::var("DEFAULT_ACCOUNT_PASSWORD").unwrap_or_default(),
            default_email: env::var("DEFAULT_ACCOUNT_EMAIL")
                .unwrap_or_default()
                .trim()
                .to_lowercase(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::normalize_base;

    #[test]
    fn strips_endpoint_suffixes() {
        assert_eq!(
            normalize_base("https://api.deepseek.com/chat/completions"),
            "https://api.deepseek.com"
        );
        assert_eq!(
            normalize_base("https://api.siliconflow.cn/v1/embeddings/"),
            "https://api.siliconflow.cn/v1"
        );
        assert_eq!(
            normalize_base("https://api.siliconflow.cn/v1/"),
            "https://api.siliconflow.cn/v1"
        );
        assert_eq!(normalize_base(""), "");
    }
}

#[cfg(test)]
pub(crate) fn test_config() -> Config {
    Config {
        database_url: String::new(),
        bind_addr: String::new(),
        dev_user_id: Uuid::nil(),
        s3_endpoint: String::new(),
        s3_bucket: String::new(),
        s3_access_key: String::new(),
        s3_secret_key: String::new(),
        ai_chat: ProviderCfg::default(),
        ai_embed: ProviderCfg::default(),
        ai_asr: ProviderCfg::default(),
        ai_vision: ProviderCfg::default(),
        embedding_service_base: String::new(),
        embedding_service_key: String::new(),
        embedding_service_model: String::new(),
        rerank_base: String::new(),
        rerank_key: String::new(),
        public_base_url: "http://127.0.0.1:8080".into(),
        wechat_api_base: "https://api.weixin.qq.com".into(),
        jwt_secret: "test-secret".into(),
        auth_required: false,
        auth_dev_mode: true,
        cors_origins: Vec::new(),
        smtp_host: String::new(),
        smtp_port: 465,
        smtp_user: String::new(),
        smtp_pass: String::new(),
        smtp_from: String::new(),
        data_encryption_key: String::new(),
        default_username: String::new(),
        default_password: String::new(),
        default_email: String::new(),
    }
}
