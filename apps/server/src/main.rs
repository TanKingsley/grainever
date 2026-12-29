mod ai;
mod asr_temp;
mod auth;
mod briefing;
mod config;
mod crypto;
mod error;
mod models;
mod notify;
mod processor;
mod push;
mod routes;
mod state;
mod storage;
mod timeparse;
mod weekly;

use std::sync::Arc;

use sqlx::postgres::PgPoolOptions;

use crate::config::Config;
use crate::state::AppState;
use crate::storage::Storage;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "grainever_server=info,tower_http=warn".into()),
        )
        .init();

    let mut config = Config::from_env()?;

    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect(&config.database_url)
        .await?;

    sqlx::migrate!("./migrations").run(&pool).await?;
    tracing::info!("数据库迁移完成");

    // 部署后默认账号（grainever / 默认密码），已存在则不覆盖
    if let Err(e) = routes::auth_routes::ensure_default_account(
        &pool,
        &config.default_username,
        &config.default_password,
        &config.default_email,
    )
    .await
    {
        tracing::warn!("创建默认账号失败: {e}");
    }

    // AI 模型配置按用户保存在 user_settings（ai.*），每个用户登录后在设置页配置并跨端共享

    let field_cipher = crate::crypto::FieldCipher::from_config(&config);
    let storage = match Storage::new(&config, field_cipher.clone()).await {
        Ok(s) => Some(Arc::new(s)),
        Err(e) => {
            tracing::warn!("对象存储初始化失败（上传接口将不可用）: {e}");
            None
        }
    };

    if !config.auth_required {
        tracing::warn!(
            "[安全提示] AUTH_REQUIRED=false：未登录请求会落到开发账号；公网部署请设置 AUTH_REQUIRED=true"
        );
    }
    if config.auth_dev_mode && config.auth_required {
        tracing::warn!("[安全提示] AUTH_DEV_MODE=true 会在接口响应中返回验证码，公网部署请设为 false");
    }
    if config.cors_origins.is_empty() && config.auth_required {
        tracing::warn!("[安全提示] 未配置 CORS_ORIGINS，当前允许任意来源跨域访问");
    }
    if config.jwt_secret == "grainever-dev-secret-change-me" {
        tracing::warn!("[安全提示] 正在使用默认 JWT_SECRET，公网部署请更换为随机长字符串");
    }
    if config.data_encryption_key.trim().is_empty() {
        tracing::warn!("[安全提示] 未配置 DATA_ENCRYPTION_KEY，私密内容加密密钥由 JWT_SECRET 派生；建议单独配置一个随机密钥");
    }
    if config.auth_required && !config.email_otp_ready() {
        tracing::warn!("[提示] 未配置 SMTP_HOST / SMTP_FROM，邮箱验证码不可用（仍可使用密码登录/注册）");
    }
    let addr = config.bind_addr.parse::<std::net::SocketAddr>()?;
    let (tx, _) = tokio::sync::broadcast::channel(256);
    let state = AppState {
        pool,
        cipher: field_cipher,
        config,
        llm_cache: Arc::new(std::sync::RwLock::new(std::collections::HashMap::new())),
        storage,
        tx,
    };

    // 若数据库带 pgvector 扩展，初始化向量索引表并同步历史数组向量；否则自动回退数组检索
    crate::routes::ask::init_pgvector(&state.pool).await;

    // 历史项目归属补全：正文明确出现已有项目名/别名时自动归入项目
    {
        let st = state.clone();
        tokio::spawn(async move {
            match crate::processor::backfill_project_assignments(&st).await {
                Ok(n) if n > 0 => tracing::info!("[项目] 已自动归类 {n} 条历史碎片"),
                Ok(_) => {}
                Err(e) => tracing::warn!("历史碎片项目归类失败: {e}"),
            }
        });
    }

    // 历史待办：根据正文/due_label 补推导结构化 due_at（如「下午五点部门周会」）
    {
        let st = state.clone();
        tokio::spawn(async move {
            match crate::processor::backfill_todo_due_at(&st).await {
                Ok(n) if n > 0 => tracing::info!("[待办] 已补全 {} 条待办的提醒时间", n),
                Ok(_) => {}
                Err(e) => tracing::warn!("补全待办提醒时间失败: {e}"),
            }
        });
    }

    // 历史对象存储附件补加密
    if let Some(storage) = state.storage.clone() {
        tokio::spawn(async move {
            match storage.encrypt_existing_objects().await {
                Ok(n) if n > 0 => tracing::info!("[隐私] 已补加密 {} 个对象存储附件", n),
                Ok(_) => {}
                Err(e) => tracing::warn!("补加密对象存储附件失败: {e}"),
            }
        });
    }

    // 历史私密碎片补加密（老版本明文入库的数据）
    match crypto::encrypt_existing_private_fragments(&state.pool, &state.cipher).await {
        Ok(n) if n > 0 => tracing::info!("[隐私] 已补加密 {} 条历史私密碎片", n),
        Ok(_) => {}
        Err(e) => tracing::warn!("补加密历史私密碎片失败: {e}"),
    }

    // 启动恢复：把上次进程中断时仍处于 processing 的碎片重新排入加工队列
    {
        let rec_state = state.clone();
        tokio::spawn(async move {
            match sqlx::query_as::<_, models::Fragment>(
                "SELECT * FROM fragments WHERE status = 'processing' AND deleted_at IS NULL",
            )
            .fetch_all(&rec_state.pool)
            .await
            {
                Ok(rows) if !rows.is_empty() => {
                    tracing::info!("[异步加工] 恢复 {} 条未完成加工的记录", rows.len());
                    for f in rows {
                        let st = rec_state.clone();
                        tokio::spawn(async move {
                            processor::process_fragment(st, f.id, f.user_id).await;
                        });
                    }
                }
                Ok(_) => {}
                Err(e) => tracing::warn!("[异步加工] 恢复任务查询失败: {e}"),
            }
        });
    }

    let listener = tokio::net::TcpListener::bind(addr).await?;

    // 周日 20:00 后自动生成周报
    weekly::spawn_scheduler(state.clone());
    tracing::info!("拾穗服务端已启动: http://{addr}");
    tracing::info!(
        "[启动] 对象存储:{} | AI 模型:按用户配置（登录后在设置页填写，同一账号多端共享）",
        if state.storage.is_some() { "已连接" } else { "未连接" },
    );
    tracing::info!("日志级别可通过环境变量 RUST_LOG 调整，例如 RUST_LOG=grainever_server=debug");

    axum::serve(listener, routes::app(state)).await?;
    Ok(())
}
