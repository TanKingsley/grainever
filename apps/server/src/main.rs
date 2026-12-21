mod ai;
mod auth;
mod config;
mod error;
mod models;
mod processor;
mod push;
mod routes;
mod state;
mod storage;
mod weekly;

use std::sync::Arc;

use sqlx::postgres::PgPoolOptions;

use crate::ai::llm::{LlmClient, LlmUnderstanding};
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

    // 设置页保存过的 AI 配置优先于环境变量
    if let Err(e) = routes::settings::apply_saved_settings(&pool, &mut config).await {
        tracing::warn!("读取已保存设置失败: {e}");
    }

    let llm = LlmClient::from_config(&config).map(Arc::new);
    if llm.is_some() {
        tracing::info!("已配置云 AI 模型，启用 LLM 理解 / 图片理解 / 语音转写");
    } else {
        tracing::info!("未配置 AI_API_BASE / AI_API_KEY，AI 理解使用规则版兜底（可在桌面端「设置」页配置）");
    }

    let storage = match Storage::new(&config).await {
        Ok(s) => Some(Arc::new(s)),
        Err(e) => {
            tracing::warn!("对象存储初始化失败（上传接口将不可用）: {e}");
            None
        }
    };

    let llm_state = Arc::new(std::sync::RwLock::new(llm));
    let ai: Arc<dyn ai::Understanding> = Arc::new(LlmUnderstanding {
        client: llm_state.clone(),
    });

    let addr = config.bind_addr.parse::<std::net::SocketAddr>()?;
    let (tx, _) = tokio::sync::broadcast::channel(256);
    let state = AppState {
        pool,
        config,
        ai,
        llm: llm_state,
        storage,
        tx,
    };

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
        "[启动] AI 服务商 -> 对话:{} Embedding:{} ASR:{} 视觉:{} | 对象存储:{} | 自动更新推送:{}",
        if state.config.ai_chat.ready() { state.config.ai_chat.base.as_str() } else { "未配置" },
        if state.config.ai_embed.ready() { state.config.ai_embed.base.as_str() } else { "未配置" },
        if state.config.ai_asr.ready() { state.config.ai_asr.base.as_str() } else { "未配置" },
        if state.config.ai_vision.ready() { state.config.ai_vision.base.as_str() } else { "未配置" },
        if state.storage.is_some() { "已连接" } else { "未连接" },
        "见设置页"
    );
    tracing::info!("日志级别可通过环境变量 RUST_LOG 调整，例如 RUST_LOG=grainever_server=debug");

    axum::serve(listener, routes::app(state)).await?;
    Ok(())
}
