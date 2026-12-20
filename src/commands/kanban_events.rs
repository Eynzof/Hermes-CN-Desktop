//! 看板事件流 `/api/plugins/kanban/events` 的 Rust 中继。
//!
//! 看板页靠内核看板插件的这条 WebSocket 即时刷新卡片、发完成通知（与官方桌面端
//! `apps/desktop/src/plugins/kanban/api.ts` 同一条流）。打包后的 webview 直连
//! `ws://127.0.0.1` 会被内核的 Origin 校验拒掉（Windows 的 `http://hermesui.localhost`），
//! 远程连接还要 OAuth 票据，所以和 `/api/ws` 一样由 Rust 用桌面端自己的凭据去连，
//! 把文本帧转给页面。只读：内核不收客户端消息，这里只发保活 ping。
//!
//! 与页面（`web/src/lib/kanban/socket.ts`）的约定：
//!   - `kanban_events_open { connectionId, board?, since? }` → 握手成功后返回
//!   - 每个文本帧发 `kanban-events-message { connectionId, data }`
//!   - 断开时发 `kanban-events-closed { connectionId, message, code? }`
//!   - `kanban_events_close { connectionId }` → 关掉
//!
//! 同一时间只有一条：页面换看板时先关旧的再开新的（官方同样每个看板一条）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};
use tokio::sync::Notify;
use tokio_tungstenite::tungstenite::Message;

use crate::commands::ws_proxy::{connect_core_stream, CoreSocket};
use crate::error::AppError;
use crate::state::AppState;

pub const KANBAN_EVENTS_PATH: &str = "/api/plugins/kanban/events";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanEventsOpenInput {
    pub connection_id: String,
    #[serde(default)]
    pub board: Option<String>,
    #[serde(default)]
    pub since: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanEventsCloseInput {
    pub connection_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MessagePayload {
    connection_id: String,
    data: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClosedPayload {
    connection_id: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<u16>,
}

struct Handle {
    connection_id: String,
    abort: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl Handle {
    fn stop(&self) {
        self.abort.store(true, Ordering::Relaxed);
        self.notify.notify_waiters();
    }
}

static ACTIVE: Mutex<Option<Handle>> = Mutex::new(None);

/// 看板 slug 的合法形状，与内核 `kanban_db._normalize_board_slug` 一致。
pub fn valid_board_slug(slug: &str) -> bool {
    let bytes = slug.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

/// 事件流的查询参数。空看板 = 内核当前看板；没有 since = 从尾部开始（内核不会重放历史）。
pub fn events_query(
    board: Option<&str>,
    since: Option<u64>,
) -> Result<Vec<(String, String)>, AppError> {
    let mut query = Vec::new();
    if let Some(board) = board.map(str::trim).filter(|b| !b.is_empty()) {
        if !valid_board_slug(board) {
            return Err(AppError::InvalidRequest(format!(
                "invalid kanban board: {board}"
            )));
        }
        query.push(("board".to_string(), board.to_string()));
    }
    if let Some(since) = since {
        query.push(("since".to_string(), since.to_string()));
    }
    Ok(query)
}

fn take_active() -> Option<Handle> {
    ACTIVE.lock().ok().and_then(|mut active| active.take())
}

#[tauri::command]
pub async fn kanban_events_open(
    input: KanbanEventsOpenInput,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), AppError> {
    let socket = CoreSocket {
        path: KANBAN_EVENTS_PATH,
        query: events_query(input.board.as_deref(), input.since)?,
    };
    if let Some(previous) = take_active() {
        previous.stop();
    }
    let stream = connect_core_stream(&app, &state, Some(&socket)).await?;
    let (mut sink, mut read) = stream.split();
    let abort = Arc::new(AtomicBool::new(false));
    let notify = Arc::new(Notify::new());
    let connection_id = input.connection_id;

    if let Ok(mut active) = ACTIVE.lock() {
        // 两次 open 并发时后到的赢，先到的那条立即关掉，不留后台连接。
        if let Some(previous) = active.replace(Handle {
            connection_id: connection_id.clone(),
            abort: abort.clone(),
            notify: notify.clone(),
        }) {
            previous.stop();
        }
    }

    // 写端只发保活 ping：uvicorn 20 秒收不到 pong 就断开（见 ws_proxy.rs 同一段说明）。
    {
        let abort = abort.clone();
        let notify = notify.clone();
        tauri::async_runtime::spawn(async move {
            let mut keepalive = tokio::time::interval(std::time::Duration::from_secs(10));
            keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                if abort.load(Ordering::Relaxed) {
                    break;
                }
                tokio::select! {
                    _ = notify.notified() => break,
                    _ = keepalive.tick() => {
                        if sink.send(Message::Ping(Default::default())).await.is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = sink.close().await;
        });
    }

    {
        let cid = connection_id;
        tauri::async_runtime::spawn(async move {
            let mut reason = String::from("closed");
            let mut code: Option<u16> = None;
            loop {
                if abort.load(Ordering::Relaxed) {
                    break;
                }
                tokio::select! {
                    _ = notify.notified() => break,
                    item = read.next() => match item {
                        Some(Ok(Message::Text(text))) => {
                            let _ = app.emit(
                                "kanban-events-message",
                                MessagePayload { connection_id: cid.clone(), data: text.to_string() },
                            );
                        }
                        Some(Ok(Message::Close(frame))) => {
                            code = frame.as_ref().map(|f| u16::from(f.code));
                            reason = frame
                                .map(|f| f.reason.to_string())
                                .filter(|r| !r.is_empty())
                                .unwrap_or_else(|| "closed".to_string());
                            break;
                        }
                        Some(Ok(_)) => {}
                        Some(Err(err)) => {
                            reason = err.to_string();
                            break;
                        }
                        None => {
                            reason = "stream ended".to_string();
                            break;
                        }
                    }
                }
            }
            abort.store(true, Ordering::Relaxed);
            notify.notify_waiters();
            if let Ok(mut active) = ACTIVE.lock() {
                if active.as_ref().is_some_and(|h| h.connection_id == cid) {
                    *active = None;
                }
            }
            let _ = app.emit(
                "kanban-events-closed",
                ClosedPayload {
                    connection_id: cid,
                    message: reason,
                    code,
                },
            );
        });
    }

    Ok(())
}

#[tauri::command]
pub async fn kanban_events_close(input: KanbanEventsCloseInput) -> Result<(), AppError> {
    if let Ok(mut active) = ACTIVE.lock() {
        if active
            .as_ref()
            .is_some_and(|h| h.connection_id == input.connection_id)
        {
            if let Some(handle) = active.take() {
                handle.stop();
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn board_slug_matches_core_rules() {
        assert!(valid_board_slug("default"));
        assert!(valid_board_slug("team-board_2"));
        assert!(valid_board_slug("9lives"));
        assert!(!valid_board_slug(""));
        assert!(!valid_board_slug("-lead"));
        assert!(!valid_board_slug("Upper"));
        assert!(!valid_board_slug("a/b"));
        assert!(!valid_board_slug("a?b=c"));
        assert!(!valid_board_slug(&"a".repeat(65)));
    }

    #[test]
    fn events_query_keeps_board_and_cursor() {
        assert_eq!(events_query(None, None).unwrap(), vec![]);
        assert_eq!(events_query(Some("  "), None).unwrap(), vec![]);
        assert_eq!(
            events_query(Some("team"), Some(42)).unwrap(),
            vec![
                ("board".to_string(), "team".to_string()),
                ("since".to_string(), "42".to_string())
            ]
        );
        assert!(events_query(Some("../etc"), None).is_err());
    }

    #[test]
    fn core_socket_retargets_gateway_url_with_auth() {
        let socket = CoreSocket {
            path: KANBAN_EVENTS_PATH,
            query: events_query(Some("team"), Some(7)).unwrap(),
        };
        assert_eq!(
            socket.url("ws://127.0.0.1:9120/api/ws?token=a%2Bb"),
            "ws://127.0.0.1:9120/api/plugins/kanban/events?token=a%2Bb&board=team&since=7"
        );
        // 远程地址带路径前缀时保留前缀；OAuth 票据原样带上。
        assert_eq!(
            socket.url("wss://remote.example/hermes/api/ws?ticket=t1"),
            "wss://remote.example/hermes/api/plugins/kanban/events?ticket=t1&board=team&since=7"
        );
        let bare = CoreSocket {
            path: KANBAN_EVENTS_PATH,
            query: vec![],
        };
        assert_eq!(
            bare.url("ws://127.0.0.1:9120/api/ws"),
            "ws://127.0.0.1:9120/api/plugins/kanban/events"
        );
    }
}
