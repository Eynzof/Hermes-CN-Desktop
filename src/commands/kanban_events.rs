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
//!     `{ rejected: null }`；握手被内核拒绝（HTTP 401/403/404、登录失效）返回
//!     `{ rejected: <状态码> }`，页面当作终态不再重连；网络类失败返回错误，页面退避重连
//!   - 每个文本帧发 `kanban-events-message { connectionId, data }`
//!   - 断开时发 `kanban-events-closed { connectionId, message, code? }`
//!   - `kanban_events_close { connectionId }` → 关掉
//!
//! 同一时间只有一条（官方同样每个看板一条）。打开时先记一个代次：握手期间又来了新的
//! 打开请求，或者切换后端、重启、退出登录调了 [`shutdown`]，握手完成的这条就作废关掉，
//! 不会出现“后握手完成的反而赢”。读端 [`READ_TIMEOUT`] 内什么都没收到（内核每 20 秒
//! ping 一次，我们每 10 秒 ping 一次也会收到 pong）就当死连接断开，页面重连。
//!
//! 窗口收进托盘时，读端顺带对终态事件做系统通知兜底（见 `crate::kanban_notify`）。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};
use tokio::sync::Notify;
use tokio_tungstenite::tungstenite::Message;

use crate::commands::ws_proxy::{connect_core_stream_checked, CoreSocket, GatewayWebSocket};
use crate::error::AppError;
use crate::state::AppState;

pub const KANBAN_EVENTS_PATH: &str = "/api/plugins/kanban/events";

/// 读端多久收不到任何帧（含 ping / pong）就判定死连接。
pub const READ_TIMEOUT: Duration = Duration::from_secs(45);

/// 写端保活 ping 间隔：uvicorn 20 秒收不到 pong 就断开（见 ws_proxy.rs 同一段说明）。
const KEEPALIVE: Duration = Duration::from_secs(10);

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

/// `kanban_events_open` 的结果：`rejected` 有值表示握手被内核拒绝，页面不要再重连。
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KanbanEventsOpened {
    pub rejected: Option<u16>,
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

/// 中继收到的东西往哪儿送。正式运行时发 Tauri 事件，单测里记下来核对。
pub trait RelayEvents: Send + Sync + 'static {
    fn message(&self, connection_id: &str, data: &str);
    fn closed(&self, connection_id: &str, message: &str, code: Option<u16>);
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

/// 当前这一条中继，加上打开请求的代次。
pub struct Relays {
    active: Mutex<Option<Handle>>,
    generation: AtomicU64,
}

impl Default for Relays {
    fn default() -> Self {
        Self::new()
    }
}

impl Relays {
    pub const fn new() -> Self {
        Self {
            active: Mutex::new(None),
            generation: AtomicU64::new(0),
        }
    }

    /// 开始一次打开请求，返回它的代次。之后的打开请求或 [`Relays::shutdown`] 都会让它作废。
    pub fn begin(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn take(&self) -> Option<Handle> {
        self.active.lock().ok().and_then(|mut active| active.take())
    }

    /// 握手完成后接上读写两端。代次已经过期（握手期间有更新的打开请求或 shutdown）
    /// 就直接关掉这条连接，返回 false。
    pub fn install(
        &'static self,
        generation: u64,
        connection_id: String,
        stream: GatewayWebSocket,
        events: Arc<dyn RelayEvents>,
        read_timeout: Duration,
    ) -> bool {
        let abort = Arc::new(AtomicBool::new(false));
        let notify = Arc::new(Notify::new());
        {
            let Ok(mut active) = self.active.lock() else {
                return false;
            };
            if self.generation.load(Ordering::SeqCst) != generation {
                drop(active);
                tokio::spawn(async move {
                    let mut stream = stream;
                    let _ = stream.close(None).await;
                });
                return false;
            }
            if let Some(previous) = active.replace(Handle {
                connection_id: connection_id.clone(),
                abort: abort.clone(),
                notify: notify.clone(),
            }) {
                previous.stop();
            }
        }

        let (mut sink, mut read) = stream.split();

        // 写端只发保活 ping，顺带把 tungstenite 排队的 pong 冲出去。
        {
            let abort = abort.clone();
            let notify = notify.clone();
            tokio::spawn(async move {
                let mut keepalive = tokio::time::interval(KEEPALIVE);
                keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    // 先建好等待再看标志：stop() 在两者之间调用也能收到唤醒。
                    let stopped = notify.notified();
                    if abort.load(Ordering::Relaxed) {
                        break;
                    }
                    tokio::select! {
                        _ = stopped => break,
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

        tokio::spawn(async move {
            let mut reason = String::from("closed");
            let mut code: Option<u16> = None;
            loop {
                let stopped = notify.notified();
                if abort.load(Ordering::Relaxed) {
                    break;
                }
                tokio::select! {
                    _ = stopped => break,
                    item = tokio::time::timeout(read_timeout, read.next()) => match item {
                        Err(_) => {
                            reason = "timed out waiting for the kanban event stream".to_string();
                            break;
                        }
                        Ok(Some(Ok(Message::Text(text)))) => {
                            events.message(&connection_id, text.as_str());
                        }
                        Ok(Some(Ok(Message::Close(frame)))) => {
                            code = frame.as_ref().map(|f| u16::from(f.code));
                            reason = frame
                                .map(|f| f.reason.to_string())
                                .filter(|r| !r.is_empty())
                                .unwrap_or_else(|| "closed".to_string());
                            break;
                        }
                        Ok(Some(Ok(_))) => {}
                        Ok(Some(Err(err))) => {
                            reason = err.to_string();
                            break;
                        }
                        Ok(None) => {
                            reason = "stream ended".to_string();
                            break;
                        }
                    }
                }
            }
            abort.store(true, Ordering::Relaxed);
            notify.notify_waiters();
            if let Ok(mut active) = self.active.lock() {
                if active
                    .as_ref()
                    .is_some_and(|h| h.connection_id == connection_id)
                {
                    *active = None;
                }
            }
            events.closed(&connection_id, &reason, code);
        });
        true
    }

    /// 页面关掉自己的那条；不是当前这条就不动。
    pub fn close(&self, connection_id: &str) {
        if let Ok(mut active) = self.active.lock() {
            if active
                .as_ref()
                .is_some_and(|h| h.connection_id == connection_id)
            {
                if let Some(handle) = active.take() {
                    handle.stop();
                }
            }
        }
    }

    /// 拆掉当前中继，并让握手中的打开请求作废（切换后端、重启内核、退出登录、退出 App）。
    pub fn shutdown(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(handle) = self.take() {
            handle.stop();
        }
    }

    pub fn active_connection(&self) -> Option<String> {
        self.active
            .lock()
            .ok()
            .and_then(|active| active.as_ref().map(|h| h.connection_id.clone()))
    }
}

static RELAYS: Relays = Relays::new();

/// 切换后端、重启内核、退出登录、退出 App 时调用，和 `/api/ws` 中继一起拆。
pub fn shutdown() {
    RELAYS.shutdown();
}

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

/// 握手被拒的状态码里，哪些是终态：凭据不对 / 来源不对 / 内核没有看板插件。
/// 重试只会每 15 秒再抓一次 Dashboard 或再铸两张票，没有意义。
pub fn final_rejection(status: Option<u16>, error: &AppError) -> Option<u16> {
    match status {
        Some(code @ (401 | 403 | 404)) => Some(code),
        _ if matches!(error, AppError::AuthSessionExpired(_)) => Some(401),
        _ => None,
    }
}

/// 页面那边用的关闭码：4000 + HTTP 状态码（4401 / 4403 / 4404 都在页面的终态集合里）。
pub fn rejection_close_code(status: u16) -> u16 {
    4000 + status
}

struct TauriEvents {
    app: tauri::AppHandle,
    board: String,
}

impl RelayEvents for TauriEvents {
    fn message(&self, connection_id: &str, data: &str) {
        let _ = self.app.emit(
            "kanban-events-message",
            MessagePayload {
                connection_id: connection_id.to_string(),
                data: data.to_string(),
            },
        );
        fallback_notification(&self.app, &self.board, data);
    }

    fn closed(&self, connection_id: &str, message: &str, code: Option<u16>) {
        let _ = self.app.emit(
            "kanban-events-closed",
            ClosedPayload {
                connection_id: connection_id.to_string(),
                message: message.to_string(),
                code,
            },
        );
    }
}

/// 主窗口收在托盘里时：先给页面 PAGE_GRACE 自己发；页面没发就由 Rust 发系统通知。
fn fallback_notification(app: &tauri::AppHandle, board: &str, frame: &str) {
    if !crate::tray::main_window_hidden_to_tray() {
        return;
    }
    let events = crate::kanban_notify::parse_terminal_events(board, frame);
    if events.is_empty() {
        return;
    }
    let app = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(crate::turn_notify::PAGE_GRACE).await;
        if !crate::tray::main_window_hidden_to_tray() {
            return;
        }
        for event in events {
            let claimed = crate::kanban_notify::watch()
                .lock()
                .map(|mut watch| watch.claim_fallback(&event.key, std::time::Instant::now()))
                .unwrap_or(false);
            if !claimed {
                continue;
            }
            let app = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                crate::commands::notify::notify_kanban_event_from_relay(
                    &app,
                    event.title,
                    &event.body,
                )
            })
            .await;
        }
    });
}

#[tauri::command]
pub async fn kanban_events_open(
    input: KanbanEventsOpenInput,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<KanbanEventsOpened, AppError> {
    let socket = CoreSocket {
        path: KANBAN_EVENTS_PATH,
        query: events_query(input.board.as_deref(), input.since)?,
    };
    let generation = RELAYS.begin();
    // 页面换看板时先关旧的再开新的；这里也顺手停掉旧的，不留后台连接。
    if let Some(previous) = RELAYS.take() {
        previous.stop();
    }
    let stream = match connect_core_stream_checked(&app, &state, Some(&socket)).await {
        Ok(stream) => stream,
        Err(failure) => {
            return match final_rejection(failure.http_status, &failure.error) {
                Some(status) => Ok(KanbanEventsOpened {
                    rejected: Some(status),
                }),
                None => Err(failure.error),
            };
        }
    };
    let events = Arc::new(TauriEvents {
        app,
        board: input.board.unwrap_or_default().trim().to_string(),
    });
    if !RELAYS.install(
        generation,
        input.connection_id,
        stream,
        events,
        READ_TIMEOUT,
    ) {
        return Err(AppError::GatewayWs(
            "kanban event stream superseded by a newer request".to_string(),
        ));
    }
    Ok(KanbanEventsOpened::default())
}

#[tauri::command]
pub async fn kanban_events_close(input: KanbanEventsCloseInput) -> Result<(), AppError> {
    RELAYS.close(&input.connection_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
    use tokio_tungstenite::tungstenite::protocol::CloseFrame;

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

    #[test]
    fn handshake_rejections_are_final_but_network_failures_are_not() {
        let ws = AppError::GatewayWs("x".to_string());
        assert_eq!(final_rejection(Some(401), &ws), Some(401));
        assert_eq!(final_rejection(Some(403), &ws), Some(403));
        assert_eq!(final_rejection(Some(404), &ws), Some(404));
        assert_eq!(final_rejection(Some(500), &ws), None);
        assert_eq!(final_rejection(Some(502), &ws), None);
        assert_eq!(final_rejection(None, &ws), None);
        // OAuth 会话失效（铸票 401）也是终态，不再每次重连铸两张票。
        assert_eq!(
            final_rejection(None, &AppError::AuthSessionExpired("x".to_string())),
            Some(401)
        );
        assert_eq!(rejection_close_code(403), 4403);
        assert_eq!(rejection_close_code(404), 4404);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn rejected_upgrade_reports_its_http_status() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut tcp, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let _ = tcp.read(&mut buf).await;
            let _ = tcp
                .write_all(b"HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n")
                .await;
        });
        let err = tokio_tungstenite::connect_async(format!("ws://{addr}{KANBAN_EVENTS_PATH}"))
            .await
            .expect_err("upgrade must be rejected");
        assert_eq!(crate::commands::ws_proxy::ws_http_status(&err), Some(403));
    }

    // ── 中继生命周期：本机起一个 WebSocket 服务当内核 ─────────────────────────

    #[derive(Default)]
    struct Recorder {
        log: Mutex<Vec<String>>,
    }

    impl RelayEvents for Recorder {
        fn message(&self, connection_id: &str, data: &str) {
            self.log
                .lock()
                .unwrap()
                .push(format!("message {connection_id} {data}"));
        }
        fn closed(&self, connection_id: &str, message: &str, code: Option<u16>) {
            self.log
                .lock()
                .unwrap()
                .push(format!("closed {connection_id} {message} {code:?}"));
        }
    }

    impl Recorder {
        async fn wait_for(&self, needle: &str) -> Vec<String> {
            for _ in 0..200 {
                let log = self.log.lock().unwrap().clone();
                if log.iter().any(|line| line.contains(needle)) {
                    return log;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!(
                "timed out waiting for {needle:?}; log = {:?}",
                self.log.lock().unwrap()
            );
        }
    }

    /// 内核那一端的行为。
    #[derive(Clone, Copy)]
    enum Server {
        /// 发一帧事件后一直保持连接（会读，所以会回 pong）。
        SendThenHold,
        /// 发一帧事件后用 1001 关掉（看板被归档）。
        SendThenClose,
        /// 接受后既不读也不写：死连接。
        Silent,
    }

    async fn serve_once(behavior: Server) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
            match behavior {
                Server::SendThenHold => {
                    let _ = ws
                        .send(Message::text(r#"{"events":[{"id":1}],"cursor":1}"#))
                        .await;
                    while let Some(Ok(_)) = ws.next().await {}
                }
                Server::SendThenClose => {
                    let _ = ws
                        .send(Message::text(r#"{"events":[{"id":2}],"cursor":2}"#))
                        .await;
                    let _ = ws
                        .send(Message::Close(Some(CloseFrame {
                            code: CloseCode::Away,
                            reason: "board archived".into(),
                        })))
                        .await;
                    while let Some(Ok(_)) = ws.next().await {}
                }
                Server::Silent => {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    drop(ws);
                }
            }
        });
        format!("ws://{addr}{KANBAN_EVENTS_PATH}")
    }

    async fn connect(url: &str) -> GatewayWebSocket {
        tokio_tungstenite::connect_async(url).await.unwrap().0
    }

    fn relays() -> &'static Relays {
        Box::leak(Box::new(Relays::new()))
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn open_relays_frames_and_close_tears_down() {
        let relays = relays();
        let rec = Arc::new(Recorder::default());
        let url = serve_once(Server::SendThenHold).await;
        let g = relays.begin();
        assert!(relays.install(
            g,
            "a".into(),
            connect(&url).await,
            rec.clone(),
            READ_TIMEOUT
        ));
        rec.wait_for(r#"message a {"events":[{"id":1}],"cursor":1}"#)
            .await;
        assert_eq!(relays.active_connection().as_deref(), Some("a"));

        // 别人的 id 不动当前这条。
        relays.close("someone-else");
        assert_eq!(relays.active_connection().as_deref(), Some("a"));

        relays.close("a");
        rec.wait_for("closed a closed None").await;
        assert_eq!(relays.active_connection(), None);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn newer_open_replaces_the_old_relay() {
        let relays = relays();
        let rec = Arc::new(Recorder::default());
        let first = serve_once(Server::SendThenHold).await;
        let second = serve_once(Server::SendThenHold).await;
        let g1 = relays.begin();
        assert!(relays.install(
            g1,
            "a".into(),
            connect(&first).await,
            rec.clone(),
            READ_TIMEOUT
        ));
        let g2 = relays.begin();
        assert!(relays.install(
            g2,
            "b".into(),
            connect(&second).await,
            rec.clone(),
            READ_TIMEOUT
        ));
        rec.wait_for("closed a").await;
        rec.wait_for("message b").await;
        assert_eq!(relays.active_connection().as_deref(), Some("b"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn handshake_finished_after_a_newer_request_is_discarded() {
        let relays = relays();
        let rec = Arc::new(Recorder::default());
        let url = serve_once(Server::SendThenHold).await;
        let older = relays.begin();
        let newer = relays.begin();
        // 先发起的请求握手后完成：作废，不接管、不发事件。
        assert!(!relays.install(
            older,
            "old".into(),
            connect(&url).await,
            rec.clone(),
            READ_TIMEOUT
        ));
        assert_eq!(relays.active_connection(), None);
        let url2 = serve_once(Server::SendThenHold).await;
        assert!(relays.install(
            newer,
            "new".into(),
            connect(&url2).await,
            rec.clone(),
            READ_TIMEOUT
        ));
        rec.wait_for("message new").await;
        assert!(!rec.log.lock().unwrap().iter().any(|l| l.contains(" old ")));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn server_close_reports_its_code_and_clears_the_slot() {
        let relays = relays();
        let rec = Arc::new(Recorder::default());
        let url = serve_once(Server::SendThenClose).await;
        let g = relays.begin();
        assert!(relays.install(
            g,
            "a".into(),
            connect(&url).await,
            rec.clone(),
            READ_TIMEOUT
        ));
        let log = rec.wait_for("closed a board archived Some(1001)").await;
        assert!(log[0].starts_with("message a"));
        assert_eq!(relays.active_connection(), None);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn shutdown_stops_the_relay_and_voids_pending_handshakes() {
        let relays = relays();
        let rec = Arc::new(Recorder::default());
        let url = serve_once(Server::SendThenHold).await;
        let g = relays.begin();
        assert!(relays.install(
            g,
            "a".into(),
            connect(&url).await,
            rec.clone(),
            READ_TIMEOUT
        ));
        rec.wait_for("message a").await;

        // 握手中的请求：shutdown 之后才完成，也要作废。
        let pending = relays.begin();
        let url2 = serve_once(Server::SendThenHold).await;
        let stream = connect(&url2).await;
        relays.shutdown();
        rec.wait_for("closed a").await;
        assert!(!relays.install(pending, "b".into(), stream, rec.clone(), READ_TIMEOUT));
        assert_eq!(relays.active_connection(), None);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn silent_connection_times_out() {
        let relays = relays();
        let rec = Arc::new(Recorder::default());
        let url = serve_once(Server::Silent).await;
        let g = relays.begin();
        assert!(relays.install(
            g,
            "a".into(),
            connect(&url).await,
            rec.clone(),
            Duration::from_millis(300)
        ));
        rec.wait_for("closed a timed out").await;
        assert_eq!(relays.active_connection(), None);
    }
}
