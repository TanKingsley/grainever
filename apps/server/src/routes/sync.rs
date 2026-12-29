use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::state::{AppState, SyncEvent};

pub fn router() -> Router<AppState> {
    Router::new().route("/api/v1/ws", get(ws_handler))
}

/// 广播一条通用的“请重新拉取数据”事件（报告生成、项目/主题变更等）
pub fn broadcast_reload(state: &AppState, user_id: Uuid) {
    let payload = serde_json::json!({ "type": "reload" }).to_string();
    let _ = state.tx.send(SyncEvent { user_id, payload });
}

/// 实时同步通道：连接后推送
/// - `{"type":"fragment","action":"upsert|delete","fragment":{...}}`
/// - `{"type":"calendar_event","action":"upsert|delete|reload",...}`
/// - `{"type":"reload"}` 让客户端重新拉取非碎片类数据
/// 服务端每 25 秒发送一次 WebSocket Ping，防止 Nginx/网络中间层因空闲断开。
async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state, user_id))
}

async fn handle_socket(socket: WebSocket, state: AppState, user_id: Uuid) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.tx.subscribe();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
    heartbeat.tick().await; // 跳过创建时立即触发的一次

    loop {
        tokio::select! {
            ev = rx.recv() => {
                match ev {
                    Ok(SyncEvent { user_id: target, payload }) => {
                        if target != user_id {
                            continue;
                        }
                        if sender.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        // 事件积压被丢弃时让客户端做一次全量刷新，避免长期不一致
                        let payload = serde_json::json!({ "type": "reload" }).to_string();
                        if sender.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            msg = receiver.next() => {
                match msg {
                    Some(Ok(Message::Text(t))) if t.as_str() == "ping" => {
                        if sender.send(Message::Pong(Default::default())).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
            _ = heartbeat.tick() => {
                if sender.send(Message::Ping(Default::default())).await.is_err() {
                    break;
                }
            }
        }
    }
}
