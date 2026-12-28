//! Rust-side WebSocket relay to the runtime's native JSON-RPC gateway (`/api/ws`).
//!
//! The official Hermes desktop connects its renderer DIRECTLY to the dashboard's
//! `/api/ws` JSON-RPC WebSocket. A Tauri webview can't always do that (a packaged
//! WKWebView may refuse `ws://127.0.0.1` from the `tauri://` origin as mixed
//! content), so this module lets the *Rust* process — which has no webview origin
//! restriction — open that exact official socket and relay frames to/from the
//! webview over Tauri events + commands. The kernel therefore always sees a
//! standard official JSON-RPC/WS client, regardless of platform.
//!
//! This supersedes the removed fork-only SSE+POST relay path (P-009): one
//! ordered bidirectional channel, no per-RPC HTTP round trip, no async-ack split,
//! and the session token never leaves Rust (no query-string leak).
//!
//! Wire contract with the JS shim (`web/src/lib/gateway-relay-socket.ts`):
//!   - `gateway_ws_open { connectionId }`  → resolves once the WS handshake succeeds
//!   - emits `gateway-ws-message { connectionId, data }` for single inbound text frames
//!   - emits `gateway-ws-batch   { connectionId, frames }` for micro-batched streaming delta bursts
//!   - emits `gateway-ws-closed  { connectionId, message }` on close/error/EOF
//!   - `gateway_ws_send  { connectionId, data }` → write one text frame
//!   - `gateway_ws_close { connectionId }`        → tear the connection down
//!
//! Every event is tagged with `connectionId` so a stale relay from a prior
//! connection can never deliver into a freshly-opened socket's shim.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use crate::error::AppError;
use crate::process::dashboard::{
    build_gateway_url, build_gateway_ws_url_with_ticket, fetch_session_token,
};
use crate::state::{AppState, GatewayWsHandle};
use crate::{tray, turn_notify};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayWsOpenInput {
    pub connection_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayWsSendInput {
    pub connection_id: String,
    pub data: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayWsCloseInput {
    pub connection_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WsMessagePayload {
    connection_id: String,
    data: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WsBatchPayload {
    connection_id: String,
    frames: Vec<String>,
}

/// Micro-batching window for high-frequency streaming deltas (~120 Hz max IPC rate).
const RELAY_BATCH_WINDOW: Duration = Duration::from_millis(8);
const RELAY_MAX_BATCH_FRAMES: usize = 24;
const RELAY_MAX_BATCH_BYTES: usize = 64 * 1024;

/// Fast parse-free check for high-frequency streaming delta notifications that
/// are safe to micro-batch within [`RELAY_BATCH_WINDOW`]. RPC responses and
/// interactive/lifecycle events always flush immediately with 0 ms added latency.
fn is_batchable_stream_delta(frame: &str) -> bool {
    if frame.len() > 8 * 1024 {
        return false;
    }
    if frame.contains("\"result\"") || frame.contains("\"error\"") {
        return false;
    }
    const DELTA_TYPES: [&str; 6] = [
        "\"type\":\"message.delta\"",
        "\"type\": \"message.delta\"",
        "\"type\":\"thinking.delta\"",
        "\"type\": \"thinking.delta\"",
        "\"type\":\"reasoning.delta\"",
        "\"type\": \"reasoning.delta\"",
    ];
    DELTA_TYPES.iter().any(|needle| frame.contains(needle))
}

#[derive(Debug)]
struct RelayFrameBatcher {
    frames: Vec<String>,
    bytes: usize,
    last_emit: Option<Instant>,
}

impl RelayFrameBatcher {
    fn new() -> Self {
        Self {
            frames: Vec::new(),
            bytes: 0,
            last_emit: None,
        }
    }

    /// Enqueue an inbound text frame. Returns `Some(batch)` whenever frames must
    /// cross the IPC boundary immediately (non-delta frame, first delta after
    /// an idle gap >= 8 ms, or batch capacity reached) while preserving strict
    /// FIFO order.
    fn push(&mut self, frame: String, now: Instant) -> Option<Vec<String>> {
        let batchable = is_batchable_stream_delta(&frame);
        let frame_len = frame.len();

        if !batchable {
            self.frames.push(frame);
            self.bytes += frame_len;
            return self.flush(now);
        }

        if self.frames.is_empty() {
            let idle_enough = self
                .last_emit
                .is_none_or(|prev| now.saturating_duration_since(prev) >= RELAY_BATCH_WINDOW);
            if idle_enough {
                self.last_emit = Some(now);
                return Some(vec![frame]);
            }
        }

        self.frames.push(frame);
        self.bytes += frame_len;
        if self.frames.len() >= RELAY_MAX_BATCH_FRAMES || self.bytes >= RELAY_MAX_BATCH_BYTES {
            return self.flush(now);
        }
        None
    }

    fn flush(&mut self, now: Instant) -> Option<Vec<String>> {
        if self.frames.is_empty() {
            return None;
        }
        self.bytes = 0;
        self.last_emit = Some(now);
        Some(std::mem::take(&mut self.frames))
    }

    fn next_flush_deadline(&self) -> Option<tokio::time::Instant> {
        if self.frames.is_empty() {
            return None;
        }
        let anchor = self.last_emit.unwrap_or_else(Instant::now);
        let remaining = RELAY_BATCH_WINDOW.saturating_sub(anchor.elapsed());
        Some(tokio::time::Instant::now() + remaining)
    }
}

fn emit_relay_frames(app: &tauri::AppHandle, connection_id: &str, mut frames: Vec<String>) {
    match frames.len() {
        0 => {}
        1 => {
            if let Some(data) = frames.pop() {
                let _ = app.emit(
                    "gateway-ws-message",
                    WsMessagePayload {
                        connection_id: connection_id.to_string(),
                        data,
                    },
                );
            }
        }
        _ => {
            let _ = app.emit(
                "gateway-ws-batch",
                WsBatchPayload {
                    connection_id: connection_id.to_string(),
                    frames,
                },
            );
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WsClosedPayload {
    connection_id: String,
    message: String,
    /// WebSocket close code, when the peer sent a Close frame. 4401 = bad
    /// credentials, 4403 = host/origin rejected. The frontend uses this to
    /// stop blindly reconnecting and surface a re-login prompt instead.
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<u16>,
}

/// Reserve the slot before awaiting the handshake. Otherwise a slow, obsolete
/// open can overwrite a replacement socket after the webview has closed it.
fn begin_relay(state: &AppState, handle: GatewayWsHandle) -> Result<(), AppError> {
    let mut inner = state.inner.lock()?;
    if let Some(prev) = inner.gateway_ws.replace(handle) {
        prev.abort.store(true, Ordering::Release);
        prev.notify.notify_waiters();
    }
    Ok(())
}

fn close_relay(state: &AppState, connection_id: &str) -> Result<(), AppError> {
    let mut inner = state.inner.lock()?;
    if let Some(handle) = inner.gateway_ws.as_ref() {
        if handle.connection_id == connection_id {
            handle.abort.store(true, Ordering::Release);
            handle.notify.notify_waiters();
            inner.gateway_ws = None;
        }
    }
    Ok(())
}

pub type GatewayWebSocket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

/// Another Core WebSocket on the same dashboard, opened with the gateway's own
/// auth: `path` replaces `/api/ws` (any remote path prefix is kept) and `query`
/// is appended after the credential. Used by the kanban events relay.
pub struct CoreSocket {
    pub path: &'static str,
    pub query: Vec<(String, String)>,
}

impl CoreSocket {
    /// Point a gateway URL (`…/api/ws?token=…` or `?ticket=…`) at this socket.
    pub fn url(&self, gateway_url: &str) -> String {
        let Ok(mut url) = url::Url::parse(gateway_url) else {
            return gateway_url.to_string();
        };
        let prefix = url.path().strip_suffix("/api/ws").unwrap_or("").to_string();
        url.set_path(&format!("{prefix}{}", self.path));
        if !self.query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (key, value) in &self.query {
                pairs.append_pair(key, value);
            }
        }
        url.to_string()
    }
}

/// Open the currently configured Core gateway with the desktop-owned auth.
/// Both the webview relay and the browser companion use this one path so token
/// refresh and gated-remote OAuth ticket behavior cannot drift apart.
pub async fn connect_gateway_stream(
    app: &tauri::AppHandle,
    state: &AppState,
) -> Result<GatewayWebSocket, AppError> {
    connect_core_stream(app, state, None).await
}

/// [`connect_gateway_stream`] for `socket` (None = the gateway itself).
pub async fn connect_core_stream(
    app: &tauri::AppHandle,
    state: &AppState,
    socket: Option<&CoreSocket>,
) -> Result<GatewayWebSocket, AppError> {
    connect_core_stream_checked(app, state, socket)
        .await
        .map_err(|failure| failure.error)
}

/// A failed Core WebSocket connect. `http_status` is set when the server
/// answered the upgrade with a plain HTTP response (e.g. 401/403/404) instead
/// of switching protocols — a rejection, not a network blip.
#[derive(Debug)]
pub struct CoreConnectError {
    pub error: AppError,
    pub http_status: Option<u16>,
}

impl From<AppError> for CoreConnectError {
    fn from(error: AppError) -> Self {
        Self {
            error,
            http_status: None,
        }
    }
}

/// HTTP status of a rejected WebSocket upgrade, if that is what failed.
pub fn ws_http_status(err: &tokio_tungstenite::tungstenite::Error) -> Option<u16> {
    match err {
        tokio_tungstenite::tungstenite::Error::Http(resp) => Some(resp.status().as_u16()),
        _ => None,
    }
}

/// Dial a canonical local Gateway WebSocket using a freshly minted single-use
/// control-socket ticket (originless):
/// - Main `/api/ws` (`socket == None`): `interactive` (`scope: "host"`) via
///   `Sec-WebSocket-Protocol: hermes-gateway-v1, hermes-gateway-ticket.<ticket>`.
/// - Plugin sockets (`socket == Some(...)`): `native-http` via header
///   `X-Hermes-Gateway-Ticket: <ticket>` (matching Core `native_http.py::redeem_native_ws`).
pub async fn connect_native_gateway_socket(
    native: &crate::process::gateway_control::NativeGatewayClient,
    socket: Option<&CoreSocket>,
) -> Result<GatewayWebSocket, CoreConnectError> {
    use crate::process::gateway_control::{
        build_native_gateway_ws_url, gateway_ws_subprotocol_header, GatewayTicketPurpose,
        GATEWAY_WS_PROTOCOL,
    };
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tokio_tungstenite::tungstenite::http::header::{HeaderName, HeaderValue};

    let origin = &native.endpoint().api_origin;
    match socket {
        None => {
            let ticket = native
                .mint_ticket(
                    GatewayTicketPurpose::Interactive,
                    None,
                    Duration::from_secs(5),
                )
                .await
                .map_err(|err| {
                    CoreConnectError::from(AppError::GatewayWs(format!(
                        "本地 Gateway WS 票据签发失败: {err}"
                    )))
                })?;
            let ws_url = build_native_gateway_ws_url(origin, "/api/ws", &[])
                .map_err(|err| CoreConnectError::from(AppError::GatewayWs(err.to_string())))?;
            let mut req = ws_url
                .into_client_request()
                .map_err(|err| CoreConnectError::from(AppError::GatewayWs(err.to_string())))?;
            let subprotocol = gateway_ws_subprotocol_header(&ticket);
            req.headers_mut().insert(
                HeaderName::from_static("sec-websocket-protocol"),
                HeaderValue::from_str(&subprotocol)
                    .map_err(|err| CoreConnectError::from(AppError::GatewayWs(err.to_string())))?,
            );
            let (ws, resp) =
                tokio_tungstenite::connect_async(req)
                    .await
                    .map_err(|err| CoreConnectError {
                        http_status: ws_http_status(&err),
                        // Local native Gateway HTTP 401/403 (e.g. draining 1013
                        // rejected before accept, or restarting ticket store) is
                        // retryable — never surface OAuth AuthSessionExpired / 4401.
                        error: AppError::GatewayWs(err.to_string()),
                    })?;
            let echoed = resp
                .headers()
                .get("sec-websocket-protocol")
                .and_then(|v| v.to_str().ok());
            if echoed != Some(GATEWAY_WS_PROTOCOL) {
                return Err(CoreConnectError::from(AppError::GatewayWs(format!(
                    "本地 Gateway 未协商 {GATEWAY_WS_PROTOCOL} 子协议 (got {echoed:?})"
                ))));
            }
            Ok(ws)
        }
        Some(plugin_socket) => {
            let profile = plugin_socket
                .query
                .iter()
                .find(|(k, _)| k == "profile")
                .map(|(_, v)| v.as_str());
            let ticket = native
                .mint_ticket(
                    GatewayTicketPurpose::NativeHttp,
                    profile,
                    Duration::from_secs(5),
                )
                .await
                .map_err(|err| {
                    CoreConnectError::from(AppError::GatewayWs(format!(
                        "本地 Gateway 插件 WS 票据签发失败: {err}"
                    )))
                })?;
            let ws_url =
                build_native_gateway_ws_url(origin, plugin_socket.path, &plugin_socket.query)
                    .map_err(|err| CoreConnectError::from(AppError::GatewayWs(err.to_string())))?;
            let mut req = ws_url
                .into_client_request()
                .map_err(|err| CoreConnectError::from(AppError::GatewayWs(err.to_string())))?;
            req.headers_mut().insert(
                HeaderName::from_static("x-hermes-gateway-ticket"),
                HeaderValue::from_str(&ticket)
                    .map_err(|err| CoreConnectError::from(AppError::GatewayWs(err.to_string())))?,
            );
            tokio_tungstenite::connect_async(req)
                .await
                .map(|(ws, _)| ws)
                .map_err(|err| CoreConnectError {
                    http_status: ws_http_status(&err),
                    error: AppError::GatewayWs(err.to_string()),
                })
        }
    }
}

/// [`connect_core_stream`] that keeps the handshake's HTTP status.
pub async fn connect_core_stream_checked(
    app: &tauri::AppHandle,
    state: &AppState,
    socket: Option<&CoreSocket>,
) -> Result<GatewayWebSocket, CoreConnectError> {
    let aim = |url: String| match socket {
        Some(socket) => socket.url(&url),
        None => url,
    };
    let (api_base_url, auth, is_remote) = {
        let inner = state.inner.lock().map_err(AppError::from)?;
        (
            inner.api_base_url.clone(),
            inner.dashboard_auth(),
            inner.connection_mode == crate::connection::ConnectionMode::Remote,
        )
    };

    match &auth {
        crate::state::DashboardAuth::NativeGateway(native) => {
            connect_native_gateway_socket(native, socket).await
        }
        // Gated remote: mint a single-use 30s ticket per connect. A 401 mint
        // means the session is dead → surface an auth error (frontend prompts
        // re-login); one retry covers a TTL race between mint and connect.
        crate::state::DashboardAuth::Oauth(session) => {
            let ticket = match session.mint_ws_ticket().await {
                Ok(t) => t,
                Err(err) => {
                    if let AppError::AuthSessionExpired(_) = &err {
                        emit_ws_auth_expired(app, &api_base_url);
                    }
                    return Err(err.into());
                }
            };
            let url = aim(build_gateway_ws_url_with_ticket(&api_base_url, &ticket));
            match tokio_tungstenite::connect_async(url).await {
                Ok((ws, _)) => Ok(ws),
                Err(_) => {
                    // Ticket may have expired (single-use, 30s); mint fresh once.
                    let ticket2 = match session.mint_ws_ticket().await {
                        Ok(t) => t,
                        Err(err) => {
                            if let AppError::AuthSessionExpired(_) = &err {
                                emit_ws_auth_expired(app, &api_base_url);
                            }
                            return Err(err.into());
                        }
                    };
                    let url2 = aim(build_gateway_ws_url_with_ticket(&api_base_url, &ticket2));
                    tokio_tungstenite::connect_async(url2)
                        .await
                        .map(|(ws, _)| ws)
                        .map_err(|err| CoreConnectError {
                            http_status: ws_http_status(&err),
                            error: map_ws_connect_error(err),
                        })
                }
            }
        }
        crate::state::DashboardAuth::Token(token) => {
            let token = token.clone();
            match tokio_tungstenite::connect_async(aim(build_gateway_url(
                &api_base_url,
                token.as_deref(),
            )))
            .await
            {
                Ok((ws, _resp)) => Ok(ws),
                // Remote tokens are static; scraping the remote's HTML for a
                // fresh one would just hammer it with a doomed retry.
                Err(first_err) if is_remote => Err(CoreConnectError {
                    http_status: ws_http_status(&first_err),
                    error: AppError::GatewayWs(first_err.to_string()),
                }),
                Err(first_err) => {
                    // Token may have rotated (dashboard restarted). Refresh once.
                    match fetch_session_token(&api_base_url).await {
                        Some(fresh) => {
                            let fresh_url = build_gateway_url(&api_base_url, Some(&fresh));
                            {
                                let mut inner = state.inner.lock().map_err(AppError::from)?;
                                inner.session_token = Some(fresh.clone());
                                inner.gateway_url = fresh_url.clone();
                            }
                            tokio_tungstenite::connect_async(aim(fresh_url))
                                .await
                                .map(|(ws, _)| ws)
                                .map_err(|e| CoreConnectError {
                                    http_status: ws_http_status(&e),
                                    error: AppError::GatewayWs(e.to_string()),
                                })
                        }
                        None => Err(CoreConnectError {
                            http_status: ws_http_status(&first_err),
                            error: AppError::GatewayWs(first_err.to_string()),
                        }),
                    }
                }
            }
        }
    }
}

/// Open the official `/api/ws` WebSocket from Rust and start relaying frames.
///
/// Resolves once the handshake completes; the JS shim treats that as `onopen`.
/// On token rotation (dashboard restart between launches) the first connect can
/// fail auth — we refresh the session token once and retry before surfacing the error.
#[tauri::command]
pub async fn gateway_ws_open(
    input: GatewayWsOpenInput,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), AppError> {
    let connection_id = input.connection_id;
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let abort = Arc::new(AtomicBool::new(false));
    let notify = Arc::new(Notify::new());
    let cancelled = notify.notified();
    begin_relay(
        &state,
        GatewayWsHandle {
            connection_id: connection_id.clone(),
            tx,
            abort: abort.clone(),
            notify: notify.clone(),
        },
    )?;
    let connected = tokio::select! {
        biased;
        _ = cancelled => return Err(AppError::GatewayWs("relay closed".into())),
        result = connect_gateway_stream(&app, &state) => result,
    };
    let stream = match connected {
        // Replacement can race the successful dial after select polled cancellation.
        Ok(stream) => {
            if abort.load(Ordering::Acquire) {
                drop(stream);
                return Err(AppError::GatewayWs("relay closed".into()));
            }
            stream
        }
        Err(err) => {
            close_relay(&state, &connection_id)?;
            return Err(err);
        }
    };
    let (mut sink, mut read) = stream.split();

    // Writer task: drains outbound frames; closes the socket on abort / channel drop.
    {
        let abort_w = abort.clone();
        let notify_w = notify.clone();
        tauri::async_runtime::spawn(async move {
            // The dashboard's uvicorn pings every 20s and closes the socket when it
            // doesn't see a pong within 20s (ws_ping_timeout). On this split
            // sink/stream relay, tungstenite's automatic pong only flushes when the
            // write half is polled — and the writer sits idle between RPCs. So on an
            // otherwise-quiet gateway the queued pong never goes out, uvicorn drops
            // the connection, and the desktop reconnects every ~20-40s ("网关经常
            // 中断，需要重连"). Send our own keepalive ping well under that window:
            // it keeps the socket warm and, by driving the sink, flushes any pending
            // pong. The reader already ignores inbound Ping/Pong frames.
            let mut keepalive = tokio::time::interval(std::time::Duration::from_secs(10));
            keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                let cancelled = notify_w.notified();
                if abort_w.load(Ordering::Acquire) {
                    break;
                }
                tokio::select! {
                    _ = cancelled => break,
                    _ = keepalive.tick() => {
                        // Empty payload; uvicorn just needs the frame to keep the
                        // socket alive (and the send flushes any pending pong).
                        if sink.send(Message::Ping(Default::default())).await.is_err() {
                            break;
                        }
                    }
                    out = rx.recv() => match out {
                        Some(text) => {
                            if sink.send(Message::text(text)).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
            }
            let _ = sink.close().await;
        });
    }

    // Reader task: relays inbound text frames to the webview; emits closed on end.
    {
        let app_r = app.clone();
        let cid = connection_id.clone();
        let abort_r = abort.clone();
        let notify_r = notify.clone();
        tauri::async_runtime::spawn(async move {
            let mut reason = String::from("closed");
            let mut close_code: Option<u16> = None;
            let mut batcher = RelayFrameBatcher::new();
            loop {
                let cancelled = notify_r.notified();
                if abort_r.load(Ordering::Acquire) {
                    break;
                }
                let flush_deadline = batcher.next_flush_deadline();
                let flush_sleep = async move {
                    match flush_deadline {
                        Some(deadline) => tokio::time::sleep_until(deadline).await,
                        None => std::future::pending::<()>().await,
                    }
                };
                tokio::pin!(flush_sleep);
                tokio::select! {
                    _ = cancelled => break,
                    _ = &mut flush_sleep => {
                        if let Some(frames) = batcher.flush(Instant::now()) {
                            emit_relay_frames(&app_r, &cid, frames);
                        }
                    }
                    item = read.next() => match item {
                        Some(Ok(Message::Text(t))) => {
                            let text = t.to_string();
                            fallback_turn_notification(&app_r, text.as_str());
                            if let Some(frames) = batcher.push(text, Instant::now()) {
                                emit_relay_frames(&app_r, &cid, frames);
                            }
                        }
                        // The JSON-RPC gateway speaks text frames only; ping/pong are
                        // handled inside tungstenite, binary is unexpected — ignore both.
                        Some(Ok(Message::Binary(_))) | Some(Ok(Message::Ping(_)))
                        | Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                        Some(Ok(Message::Close(frame))) => {
                            // Capture the numeric close code (4401 auth, 4403
                            // host/origin) so the frontend can stop reconnecting.
                            close_code = frame.as_ref().map(|f| u16::from(f.code));
                            reason = frame
                                .map(|f| f.reason.to_string())
                                .filter(|r| !r.is_empty())
                                .unwrap_or_else(|| "closed".to_string());
                            break;
                        }
                        Some(Err(e)) => {
                            reason = e.to_string();
                            break;
                        }
                        None => {
                            reason = "stream ended".to_string();
                            break;
                        }
                    }
                }
            }
            if let Some(frames) = batcher.flush(Instant::now()) {
                emit_relay_frames(&app_r, &cid, frames);
            }
            // Wake the writer so it closes the socket too.
            abort_r.store(true, Ordering::Release);
            notify_r.notify_waiters();
            // Drop the handle if it is still ours (a newer open may have replaced it).
            if let Ok(mut inner) = app_r.state::<AppState>().inner.lock() {
                if inner
                    .gateway_ws
                    .as_ref()
                    .is_some_and(|h| h.connection_id == cid)
                {
                    inner.gateway_ws = None;
                }
            }
            // A 4401 (auth) close on an oauth remote means re-login is needed;
            // tell the frontend explicitly (the close-code event handles the
            // reconnect-suppression, this drives the banner).
            if close_code == Some(4401) {
                let expired_base_url =
                    app_r
                        .state::<AppState>()
                        .inner
                        .lock()
                        .ok()
                        .and_then(|inner| {
                            inner
                                .oauth_session
                                .is_some()
                                .then(|| inner.api_base_url.clone())
                        });
                if let Some(base_url) = expired_base_url {
                    emit_ws_auth_expired(&app_r, &base_url);
                }
            }
            let _ = app_r.emit(
                "gateway-ws-closed",
                WsClosedPayload {
                    connection_id: cid,
                    message: reason,
                    code: close_code,
                },
            );
        });
    }

    Ok(())
}

/// 回合完成时主窗口收在托盘里：给页面 [`turn_notify::PAGE_GRACE`] 自己发完成通知，
/// 页面没发（Windows 上收进托盘后 WebView2 页面处理不到中继转发的帧，F-19）就由 Rust 发。
/// 窗口在宽限期内被重新打开时不发：页面会核对回合并显示回复。
fn fallback_turn_notification(app: &tauri::AppHandle, frame: &str) {
    let Some(finished) = turn_notify::observe_inbound(frame, Instant::now()) else {
        return;
    };
    let live = crate::background::live_telemetry();
    crate::prevent_sleep::sync_runtime_activity(
        crate::background::current_active_task_count(),
        live.gateway_running,
    );
    crate::tray::sync_menu_from_runtime(app);
    if !tray::main_window_hidden_to_tray() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(turn_notify::PAGE_GRACE).await;
        if !tray::main_window_hidden_to_tray() {
            return;
        }
        let claimed = turn_notify::watch()
            .lock()
            .map(|mut watch| watch.claim_fallback(&finished, Instant::now()))
            .unwrap_or(false);
        if !claimed {
            return;
        }
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::commands::notify::notify_finished_turn_from_relay(&app, finished)
        })
        .await;
    });
}

/// Map a tungstenite connect error to an auth error when the upgrade was
/// rejected with HTTP 401/403 (some servers reject before accepting the WS).
fn map_ws_connect_error(err: tokio_tungstenite::tungstenite::Error) -> AppError {
    use tokio_tungstenite::tungstenite::Error as WsErr;
    if let WsErr::Http(resp) = &err {
        let status = resp.status().as_u16();
        if status == 401 || status == 403 {
            return AppError::AuthSessionExpired(format!(
                "gateway rejected the WebSocket upgrade with HTTP {status}"
            ));
        }
    }
    AppError::GatewayWs(err.to_string())
}

/// Emit `connection-auth-expired` from the WS path (mint 401 / close 4401).
fn emit_ws_auth_expired(app: &tauri::AppHandle, base_url: &str) {
    let _ = app.emit(
        "connection-auth-expired",
        serde_json::json!({ "baseUrl": base_url, "reason": "session_expired", "loginUrl": null }),
    );
}

fn send_relay_frame<F>(
    state: &AppState,
    connection_id: &str,
    data: String,
    on_outbound: F,
) -> Result<(), AppError>
where
    F: FnOnce(turn_notify::Outbound),
{
    let tx = {
        let inner = state.inner.lock()?;
        match &inner.gateway_ws {
            Some(handle) if handle.connection_id == connection_id => handle.tx.clone(),
            _ => {
                return Err(AppError::GatewayWs(
                    "no active relay connection".to_string(),
                ));
            }
        }
    };

    // 记下页面发起的回合（prompt.submit / session.interrupt），供收进托盘时兜底通知。
    // 只看不改；排进发送队列成功后才记，没发出去的 prompt 不算回合。
    // `state.inner` 必须在此之前释放，避免后续 `tray::sync_menu_from_runtime` 再次锁 `AppState::inner` 导致自死锁。
    let observed = turn_notify::parse_outbound(&data);
    tx.send(data)
        .map_err(|_| AppError::GatewayWs("relay send channel closed".to_string()))?;
    if let Some(outbound) = observed {
        on_outbound(outbound);
    }
    Ok(())
}

#[tauri::command]
pub async fn gateway_ws_send(
    app: tauri::AppHandle,
    input: GatewayWsSendInput,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    send_relay_frame(&state, &input.connection_id, input.data, |outbound| {
        if let Ok(mut watch) = turn_notify::watch().lock() {
            watch.on_outbound(outbound);
        }
        let live = crate::background::live_telemetry();
        crate::prevent_sleep::sync_runtime_activity(
            crate::background::current_active_task_count(),
            live.gateway_running,
        );
        crate::tray::sync_menu_from_runtime(&app);
    })
}

#[tauri::command]
pub async fn gateway_ws_close(
    input: GatewayWsCloseInput,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    close_relay(&state, &input.connection_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn delta_frame(seq: usize, token: &str) -> String {
        format!(
            r#"{{"jsonrpc":"2.0","method":"event","params":{{"type":"message.delta","session_seq":{seq},"payload":{{"delta":"{token}"}}}}}}"#
        )
    }

    #[test]
    fn first_delta_emits_immediately_and_burst_batches_in_fifo_order() {
        let mut batcher = RelayFrameBatcher::new();
        let t0 = Instant::now();

        let first = batcher.push(delta_frame(1, "A"), t0);
        assert_eq!(first, Some(vec![delta_frame(1, "A")]));

        // Rapid deltas within the 8ms window queue up without crossing IPC.
        let t1 = t0 + Duration::from_millis(2);
        assert_eq!(batcher.push(delta_frame(2, "B"), t1), None);
        assert_eq!(batcher.push(delta_frame(3, "C"), t1), None);

        // Flush emits queued deltas in exact FIFO order.
        let flushed = batcher.flush(t0 + Duration::from_millis(9));
        assert_eq!(
            flushed,
            Some(vec![delta_frame(2, "B"), delta_frame(3, "C")])
        );
    }

    #[test]
    fn non_delta_frame_flushes_pending_deltas_and_itself_in_order() {
        let mut batcher = RelayFrameBatcher::new();
        let t0 = Instant::now();
        let _ = batcher.push(delta_frame(1, "A"), t0);

        let t1 = t0 + Duration::from_millis(1);
        assert_eq!(batcher.push(delta_frame(2, "B"), t1), None);

        let complete = r#"{"jsonrpc":"2.0","method":"event","params":{"type":"message.complete"}}"#
            .to_string();
        let flushed = batcher.push(complete.clone(), t1);
        assert_eq!(flushed, Some(vec![delta_frame(2, "B"), complete]));
    }

    #[test]
    fn rpc_response_mentioning_delta_is_never_delayed() {
        let rpc_response =
            r#"{"jsonrpc":"2.0","id":7,"result":{"sample":"\"type\":\"message.delta\""}}"#;
        assert!(!is_batchable_stream_delta(rpc_response));

        let mut batcher = RelayFrameBatcher::new();
        let t0 = Instant::now();
        let _ = batcher.push(delta_frame(1, "A"), t0);
        let out = batcher.push(rpc_response.to_string(), t0 + Duration::from_millis(1));
        assert_eq!(out, Some(vec![rpc_response.to_string()]));
    }

    #[test]
    fn batch_flushes_at_frame_cap() {
        let mut batcher = RelayFrameBatcher::new();
        let t0 = Instant::now();
        let _ = batcher.push(delta_frame(0, "seed"), t0);

        let t1 = t0 + Duration::from_millis(1);
        for i in 1..RELAY_MAX_BATCH_FRAMES {
            assert_eq!(batcher.push(delta_frame(i, "x"), t1), None);
        }
        let full = batcher.push(delta_frame(RELAY_MAX_BATCH_FRAMES, "last"), t1);
        assert_eq!(full.map(|v| v.len()), Some(RELAY_MAX_BATCH_FRAMES));
    }

    #[tokio::test]
    async fn replacing_pending_relay_cancels_it_and_ignores_its_late_close() {
        let state = AppState::default();
        let handle = |id: &str| GatewayWsHandle {
            connection_id: id.to_owned(),
            tx: mpsc::unbounded_channel().0,
            abort: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(Notify::new()),
        };
        let old = handle("old");
        let aborted = old.abort.clone();
        let notify = old.notify.clone();
        let cancelled = notify.notified();
        begin_relay(&state, old).unwrap();
        begin_relay(&state, handle("new")).unwrap();
        tokio::time::timeout(Duration::from_secs(1), cancelled)
            .await
            .unwrap();
        assert!(aborted.load(Ordering::Acquire));
        close_relay(&state, "old").unwrap();
        assert_eq!(
            state
                .inner
                .lock()
                .unwrap()
                .gateway_ws
                .as_ref()
                .unwrap()
                .connection_id,
            "new"
        );
        close_relay(&state, "new").unwrap();
        assert!(state.inner.lock().unwrap().gateway_ws.is_none());
    }

    #[test]
    fn send_relay_frame_releases_app_state_lock_before_outbound_hook() {
        let state = AppState::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.gateway_ws = Some(GatewayWsHandle {
                connection_id: "conn-1".to_string(),
                tx,
                abort: Arc::new(AtomicBool::new(false)),
                notify: Arc::new(Notify::new()),
            });
        }

        let prompt_frame = r#"{"jsonrpc":"2.0","id":1,"method":"prompt.submit","params":{"session_id":"s-1","text":"hello"}}"#
            .to_string();
        let mut prompt_hook_ran = false;
        send_relay_frame(&state, "conn-1", prompt_frame.clone(), |outbound| {
            prompt_hook_ran = true;
            assert!(matches!(
                outbound,
                turn_notify::Outbound::Prompt { ref session_id, .. } if session_id == "s-1"
            ));
            // Simulates `tray::sync_menu_from_runtime` re-acquiring `AppState::inner`.
            // If `send_relay_frame` still held the mutex, `try_lock` would fail with WouldBlock
            // (and a blocking `.lock()` would self-deadlock).
            let guard = state
                .inner
                .try_lock()
                .expect("AppState::inner must not be held during post-send hook");
            assert!(guard.gateway_ws.is_some());
        })
        .unwrap();
        assert!(prompt_hook_ran);
        assert_eq!(rx.try_recv().unwrap(), prompt_frame);

        let interrupt_frame =
            r#"{"jsonrpc":"2.0","id":2,"method":"session.interrupt","params":{"session_id":"s-1"}}"#
                .to_string();
        let mut interrupt_hook_ran = false;
        send_relay_frame(&state, "conn-1", interrupt_frame.clone(), |outbound| {
            interrupt_hook_ran = true;
            assert_eq!(
                outbound,
                turn_notify::Outbound::Interrupt {
                    session_id: "s-1".to_string(),
                }
            );
            let _guard = state
                .inner
                .try_lock()
                .expect("AppState::inner must not be held during interrupt post-send hook");
        })
        .unwrap();
        assert!(interrupt_hook_ran);
        assert_eq!(rx.try_recv().unwrap(), interrupt_frame);
    }

    #[cfg(unix)]
    #[allow(clippy::result_large_err)]
    #[tokio::test]
    async fn connect_native_gateway_socket_verifies_main_subprotocol_and_plugin_ticket_headers() {
        use std::os::unix::fs::PermissionsExt;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::{TcpListener, UnixListener};
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
        use tokio_tungstenite::tungstenite::http::header::{HeaderName, HeaderValue};

        use crate::process::gateway_control::{
            GatewayEndpoint, NativeGatewayClient, GATEWAY_WS_PROTOCOL,
        };

        // 1. Bind mock local WebSocket server that serves 4 upgrades:
        //    (a) main /api/ws echoing `hermes-gateway-v1`,
        //    (b) main /api/ws omitting `Sec-WebSocket-Protocol` (must fail),
        //    (c) plugin /api/plugins/kanban/ws?profile=work with `X-Hermes-Gateway-Ticket`,
        //    (d) main /api/ws rejecting with HTTP 403 (draining — must map to retryable GatewayWs, not AuthSessionExpired).
        let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ws_addr = tcp.local_addr().unwrap();
        let ws_server = tokio::spawn(async move {
            for round in 0..4 {
                let (mut stream, _) = tcp.accept().await.unwrap();
                if round == 3 {
                    // Simulate Core draining returning HTTP 403 before WS upgrade accept.
                    let mut buf = [0u8; 1024];
                    let _ = tokio::io::AsyncReadExt::read(&mut stream, &mut buf).await;
                    let _ = stream
                        .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 8\r\n\r\ndraining")
                        .await;
                    let _ = stream.shutdown().await;
                    continue;
                }
                let mut ws = tokio_tungstenite::accept_hdr_async(
                    stream,
                    move |req: &Request, mut resp: Response| {
                        assert!(
                            req.headers().get("origin").is_none(),
                            "native WS dial must be originless"
                        );
                        match round {
                            0 => {
                                assert_eq!(req.uri().path(), "/api/ws");
                                assert_eq!(
                                    req.headers()
                                        .get("sec-websocket-protocol")
                                        .and_then(|v| v.to_str().ok()),
                                    Some("hermes-gateway-v1, hermes-gateway-ticket.ws-main-1")
                                );
                                resp.headers_mut().insert(
                                    HeaderName::from_static("sec-websocket-protocol"),
                                    HeaderValue::from_static(GATEWAY_WS_PROTOCOL),
                                );
                            }
                            1 => {
                                assert_eq!(req.uri().path(), "/api/ws");
                                // Intentionally omit Sec-WebSocket-Protocol echo.
                            }
                            _ => {
                                assert_eq!(req.uri().path(), "/api/plugins/kanban/ws");
                                assert_eq!(req.uri().query(), Some("board=team&profile=work"));
                                assert_eq!(
                                    req.headers()
                                        .get("x-hermes-gateway-ticket")
                                        .and_then(|v| v.to_str().ok()),
                                    Some("ws-plugin-1")
                                );
                            }
                        }
                        Ok(resp)
                    },
                )
                .await
                .unwrap();
                let _ = ws.close(None).await;
            }
        });

        // 2. Bind mock Unix control socket serving 4 tickets (3 interactive, 1 native-http for `work`).
        let dir = tempfile::Builder::new()
            .prefix("hgw-ws-")
            .tempdir_in("/tmp")
            .unwrap();
        let home = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();
        let work_home = home.join("profiles").join("work");
        std::fs::create_dir_all(&work_home).unwrap();
        std::fs::set_permissions(&work_home, std::fs::Permissions::from_mode(0o700)).unwrap();

        let sock_path = home.join("gateway.sock");
        let uds = UnixListener::bind(&sock_path).unwrap();
        std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600)).unwrap();

        let expected_home = home.to_string_lossy().to_string();
        let expected_work = work_home.to_string_lossy().to_string();
        let uds_server = tokio::spawn(async move {
            for round in 0..4 {
                let (stream, _) = uds.accept().await.unwrap();
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                let req: serde_json::Value = serde_json::from_str(&line).unwrap();
                let (profile_id, ticket) = match round {
                    0 => {
                        assert_eq!(req["params"]["purpose"], "interactive");
                        assert_eq!(req["params"]["scope"], "host");
                        (&expected_home, "ws-main-1")
                    }
                    1 => {
                        assert_eq!(req["params"]["purpose"], "interactive");
                        (&expected_home, "ws-main-2")
                    }
                    2 => {
                        assert_eq!(req["params"]["purpose"], "native-http");
                        assert_eq!(req["params"]["profile_id"], expected_work);
                        (&expected_work, "ws-plugin-1")
                    }
                    _ => {
                        assert_eq!(req["params"]["purpose"], "interactive");
                        (&expected_home, "ws-main-3")
                    }
                };
                let reply = serde_json::json!({
                    "ok": true,
                    "protocol": 1,
                    "id": 1,
                    "result": {
                        "instance_id": "gw-ws-1",
                        "profile_id": profile_id,
                        "ticket": ticket
                    }
                })
                .to_string();
                w.write_all(format!("{reply}\n").as_bytes()).await.unwrap();
            }
        });

        let endpoint = GatewayEndpoint {
            profile_id: home.to_string_lossy().to_string(),
            instance_id: "gw-ws-1".to_string(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: format!("http://127.0.0.1:{}", ws_addr.port()),
            capabilities: vec!["session-authority-v1".to_string()],
            supervisor: "desktop".to_string(),
            control_home: None,
            code_sha: None,
            transport: None,
        };
        let native = NativeGatewayClient::new(endpoint, None, Vec::new(), Vec::new());

        // (a) Main /api/ws with echoed subprotocol succeeds.
        let mut main_ws = connect_native_gateway_socket(&native, None)
            .await
            .expect("main /api/ws handshake ok");
        let _ = main_ws.close(None).await;

        // (b) Main /api/ws without echoed `hermes-gateway-v1` is rejected.
        let err = connect_native_gateway_socket(&native, None)
            .await
            .expect_err("missing echoed subprotocol must fail");
        let err_msg = err.error.to_string();
        assert!(
            err_msg.contains(GATEWAY_WS_PROTOCOL) || err_msg.contains("SubProtocol"),
            "unexpected error: {err_msg}"
        );

        // (c) Plugin socket uses `X-Hermes-Gateway-Ticket` for `profile=work`.
        let plugin_socket = CoreSocket {
            path: "/api/plugins/kanban/ws",
            query: vec![
                ("board".to_string(), "team".to_string()),
                ("profile".to_string(), "work".to_string()),
            ],
        };
        let mut plugin_ws = connect_native_gateway_socket(&native, Some(&plugin_socket))
            .await
            .expect("plugin WS handshake ok");
        let _ = plugin_ws.close(None).await;

        // (d) Draining HTTP 403 maps to retryable GatewayWs (never AuthSessionExpired).
        let drain_err = connect_native_gateway_socket(&native, None)
            .await
            .expect_err("draining 403 must fail connect");
        assert_eq!(drain_err.http_status, Some(403));
        assert!(
            matches!(drain_err.error, AppError::GatewayWs(_)),
            "draining local Gateway must not surface AuthSessionExpired, got {:?}",
            drain_err.error
        );

        uds_server.await.unwrap();
        ws_server.await.unwrap();
    }
}
