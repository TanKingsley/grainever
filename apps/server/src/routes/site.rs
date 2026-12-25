use axum::http::header;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use axum::Router;

use crate::state::AppState;

const INDEX_HTML: &str = include_str!("../../static/index.html");
const INVITE_HTML: &str = include_str!("../../static/invite.html");
const SITE_CSS: &str = include_str!("../../static/site.css");

/// 公开站点：官网 / 下载页、邀请注册页与样式
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(index_page))
        .route("/invite/{token}", get(invite_page))
        .route("/site.css", get(site_css))
}

async fn index_page() -> Html<&'static str> {
    Html(INDEX_HTML)
}

async fn invite_page() -> Html<&'static str> {
    Html(INVITE_HTML)
}

async fn site_css() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/css; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=300"),
        ],
        SITE_CSS,
    )
        .into_response()
}
