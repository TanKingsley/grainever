pub mod ask;
pub mod auth_routes;
pub mod capture;
pub mod fragments;
pub mod memory;
pub mod push;
pub mod review;
pub mod settings;
pub mod sync;
pub mod topics;
pub mod wechat_mp;

use axum::extract::Request;
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::get;
use axum::{Json, Router};
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

use crate::state::AppState;

/// 请求日志：打印 [HTTP] 方法 路径 -> 状态码 (耗时)
async fn log_request(req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let started = std::time::Instant::now();
    let res = next.run(req).await;
    let status = res.status();
    if path != "/health" || status.is_server_error() {
        tracing::info!(
            "[HTTP] {} {} -> {} ({}ms)",
            method,
            path,
            status.as_u16(),
            started.elapsed().as_millis()
        );
    }
    res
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
        .merge(review::router())
        .merge(wechat_mp::router())
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            crate::auth::auth_middleware,
        ));

    Router::new()
        .route("/health", get(|| async { Json(serde_json::json!({ "ok": true })) }))
        .route("/r/{id}", get(ask::public_report))
        .merge(auth_routes::public_router())
        .merge(wechat_mp::public_router())
        .merge(protected)
        .layer(CorsLayer::permissive()) // 开发期放开；上线改为桌面端 origin
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(log_request))
        .with_state(state)
}
