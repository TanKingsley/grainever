pub mod ask;
pub mod auth_routes;
pub mod capture;
pub mod fragments;
pub mod memory;
pub mod push;
pub mod settings;
pub mod sync;
pub mod topics;

use axum::middleware;
use axum::routing::get;
use axum::{Json, Router};
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

use crate::state::AppState;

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
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            crate::auth::auth_middleware,
        ));

    Router::new()
        .route("/health", get(|| async { Json(serde_json::json!({ "ok": true })) }))
        .route("/r/{id}", get(ask::public_report))
        .merge(auth_routes::public_router())
        .merge(protected)
        .layer(CorsLayer::permissive()) // 开发期放开；上线改为桌面端 origin
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
