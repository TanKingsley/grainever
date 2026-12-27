pub mod ask;
pub mod auth_routes;
pub mod briefing;
pub mod calendar;
pub mod diaries;
pub mod capture;
pub mod fragments;
pub mod invites;
pub mod memory;
pub mod projects;
pub mod push;
pub mod review;
pub mod settings;
pub mod site;
pub mod sync;
pub mod topics;
pub mod wechat_mp;

use axum::extract::{Path, Request};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use tower_http::cors::{AllowOrigin, Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::state::AppState;

/// 请求日志：打印 [HTTP] 方法 路径 -> 状态码 (耗时)
async fn log_request(req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let logged_path = if path.starts_with("/api/v1/asr-audio/") {
        "/api/v1/asr-audio/<hidden>".to_string()
    } else {
        path.clone()
    };
    let started = std::time::Instant::now();
    let res = next.run(req).await;
    let status = res.status();
    if path != "/health" || status.is_server_error() {
        tracing::info!(
            "[HTTP] {} {} -> {} ({}ms)",
            method,
            logged_path,
            status.as_u16(),
            started.elapsed().as_millis()
        );
    }
    res
}

/// 临时公开音频：仅用于阿里云 Fun-ASR 异步拉取，token 随机且 15 分钟过期
async fn public_asr_audio(Path(token): Path<String>) -> Response {
    match crate::asr_temp::get(&token) {
        Some((bytes, mime)) => {
            let content_type = if mime.trim().is_empty() {
                "application/octet-stream".to_string()
            } else {
                mime
            };
            (
                [
                    (header::CONTENT_TYPE, content_type),
                    (header::CACHE_CONTROL, "no-store".to_string()),
                ],
                bytes,
            )
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

pub fn app(state: AppState) -> Router {
    let protected = Router::new()
        .merge(fragments::router())
        .merge(capture::router())
        .merge(ask::router())
        .merge(memory::router())
        .merge(push::router())
        .merge(topics::router())
        .merge(settings::router())
        .merge(sync::router())
        .merge(auth_routes::me_router())
        .merge(invites::router())
        .merge(review::router())
        .merge(wechat_mp::router())
        .merge(calendar::router())
        .merge(projects::router())
        .merge(diaries::router())
        .merge(briefing::router())
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            crate::auth::auth_middleware,
        ));

    let cors = build_cors(&state.config.cors_origins);
    Router::new()
        .route("/health", get(|| async { Json(serde_json::json!({ "ok": true })) }))
        .route("/r/{id}", get(ask::public_report))
        .route("/api/v1/asr-audio/{token}", get(public_asr_audio))
        .merge(auth_routes::public_router())
        .merge(invites::public_router())
        .merge(wechat_mp::public_router())
        .merge(site::router())
        .merge(protected)
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(log_request))
        .with_state(state)
}

/// 开发期未配置 CORS_ORIGINS 时放开；配置后只允许白名单来源（自动包含 Tauri 桌面端来源）。
fn build_cors(origins: &[String]) -> CorsLayer {
    if origins.is_empty() {
        return CorsLayer::permissive();
    }
    let mut values: Vec<axum::http::HeaderValue> = Vec::new();
    let mut all = origins.to_vec();
    for extra in ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"] {
        if !all.iter().any(|o| o == extra) {
            all.push(extra.to_string());
        }
    }
    for origin in all {
        match origin.parse::<axum::http::HeaderValue>() {
            Ok(v) => values.push(v),
            Err(_) => tracing::warn!("忽略无效的 CORS 来源: {origin}"),
        }
    }
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(values))
        .allow_methods(Any)
        .allow_headers(Any)
}
