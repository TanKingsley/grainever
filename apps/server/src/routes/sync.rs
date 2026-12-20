use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};

use crate::auth::CurrentUser;
use crate::state::{AppState, SyncEvent};

pub fn router() -> Router<AppState> {
    Router::new().route("/api/v1/ws", get(ws_handler))
}

/// 实时同步通道：连接后推送 `{"type":"fragment","action":"upsert|delete","fragment":{...}}`
async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state, user_id))
}

async fn handle_socket(socket: WebSocket, state: AppState, user_id: uuid::Uuid) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.tx.subscribe();

    let send_task = tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(SyncEvent { user_id: target, payload }) => {
                    if target != user_id {
                        continue;
                    }
                    if sender.send(Message::Text(payload.into())).await.is_err() {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    // 接收客户端消息：ping/pong 或忽略
    while let Some(Ok(msg)) = receiver.next().await {
        match msg {
            Message::Text(t) if t.as_str() == "ping" => {}
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
}
