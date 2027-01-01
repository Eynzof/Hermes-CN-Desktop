//! The main WebView exchanges control messages and PCM with Core. Only the
//! native dialer sees dashboard credentials. Each successful open owns one
//! task and only that task emits the terminal event.

use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, Runtime, State};
use tokio::sync::{mpsc, oneshot};
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::{protocol::CloseFrame, Message};

use crate::connection::ConnectionMode;
use crate::error::{AppError, AppResult};
use crate::process::ws_dialer::{
    connect_captured, BackendSnapshot, CoreSocket, GatewayWebSocket, TRANSCRIBE_STREAM_PATH,
};
use crate::profile_name::is_valid_profile_name;
use crate::state::{AppState, AppStateInner};
use crate::tray::MAIN_WINDOW_LABEL;

const FRAME_LIMIT: usize = 256 * 1024;
const QUEUE_SIZE: usize = 64;
const CLOSE_TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceLiveOpenInput {
    connection_id: String,
    ws_path: String,
    profile: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceLiveSendTextInput {
    connection_id: String,
    data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceLiveSendAudioInput {
    connection_id: String,
    pcm_base64: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceLiveCloseInput {
    connection_id: String,
    code: Option<u16>,
    reason: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Text<'a> {
    connection_id: &'a str,
    data: &'a str,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Audio<'a> {
    connection_id: &'a str,
    pcm_base64: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Closed<'a> {
    connection_id: &'a str,
    code: Option<u16>,
    reason: &'a str,
}

impl VoiceLiveOpenInput {
    fn socket(&self, inner: &AppStateInner) -> AppResult<CoreSocket> {
        let invalid = || AppError::InvalidRequest("语音连接参数无效".into());
        if self.connection_id.trim().is_empty() || self.connection_id.chars().count() > 128 {
            return Err(invalid());
        }
        // Match the raw path before any URL normalization can collapse dot
        // segments or reinterpret a host. Rebuild the query from known values.
        let (TRANSCRIBE_STREAM_PATH, query) = self.ws_path.split_once('?').ok_or_else(invalid)?
        else {
            return Err(invalid());
        };
        let mut purpose = false;
        let mut selected = None;
        for pair in query.split('&') {
            match pair.split_once('=') {
                Some(("purpose", "doubao-live")) if !purpose => purpose = true,
                Some(("profile", name)) if selected.is_none() => selected = Some(name),
                _ => return Err(invalid()),
            }
        }
        if !purpose
            || selected
                .zip(self.profile.as_deref())
                .is_some_and(|(a, b)| a != b)
        {
            return Err(invalid());
        }
        // api_request also routes an unqualified session POST by the active
        // managed profile (X-Hermes-Profile). Explicit selectors take priority.
        let managed = inner.connection_mode == ConnectionMode::Managed;
        let profile = selected.or(self.profile.as_deref()).or_else(|| {
            (managed && inner.current_profile != "default")
                .then_some(inner.current_profile.as_str())
        });
        let mut query = vec![("purpose".into(), "doubao-live".into())];
        if let Some(name) = profile {
            if !is_valid_profile_name(name) {
                return Err(invalid());
            }
            if managed {
                super::profiles::require_profile(inner, name)?;
            }
            query.push(("profile".into(), name.into()));
        }
        Ok(CoreSocket {
            path: TRANSCRIBE_STREAM_PATH,
            query,
        })
    }
}

fn closed_error() -> AppError {
    AppError::GatewayWs("语音连接已关闭或已切换".into())
}

fn close_frame(code: u16, mut reason: String) -> CloseFrame {
    // RFC 6455 control payloads have 125 bytes including the two-byte code.
    reason.truncate(reason.floor_char_boundary(123));
    let code = tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode::from(code);
    CloseFrame {
        code: if code.is_allowed() { code } else { 1000.into() },
        reason: reason.into(),
    }
}

struct Handle {
    id: Arc<str>,
    // None during the handshake. Shutdown and close must retire that slot too.
    outbound: Option<mpsc::Sender<Message>>,
    stop: oneshot::Sender<CloseFrame>,
}

#[derive(Default)]
struct Relays {
    active: Mutex<Option<Handle>>,
}

// Each open allocates a distinct Arc, even when the renderer reuses an ID.
// A late handshake or cleanup can only touch its own generation.
struct Generation {
    id: Arc<str>,
    relays: Arc<Relays>,
}

impl Generation {
    fn install(&self, sender: mpsc::Sender<Message>) -> bool {
        let mut active = self.relays.active.lock().unwrap_or_else(|e| e.into_inner());
        let Some(handle) = active.as_mut().filter(|h| Arc::ptr_eq(&h.id, &self.id)) else {
            return false;
        };
        handle.outbound = Some(sender);
        true
    }
}

impl Drop for Generation {
    fn drop(&mut self) {
        let mut active = self.relays.active.lock().unwrap_or_else(|e| e.into_inner());
        if active
            .as_ref()
            .is_some_and(|h| Arc::ptr_eq(&h.id, &self.id))
        {
            *active = None;
        }
    }
}

impl Relays {
    fn begin(self: &Arc<Self>, id: String) -> (Generation, oneshot::Receiver<CloseFrame>) {
        let (stop, stopped) = oneshot::channel();
        let generation = Generation {
            id: Arc::from(id),
            relays: self.clone(),
        };
        let next = Handle {
            id: generation.id.clone(),
            outbound: None,
            stop,
        };
        let previous = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .replace(next);
        if let Some(previous) = previous {
            let _ = previous
                .stop
                .send(close_frame(1000, "已切换语音通话".into()));
        }
        (generation, stopped)
    }

    async fn open<R: Runtime>(
        self: &Arc<Self>,
        app: &tauri::AppHandle<R>,
        state: &AppState,
        input: VoiceLiveOpenInput,
    ) -> AppResult<()> {
        let (socket, mut owner, (generation, stop)) = {
            let inner = state.inner.lock()?;
            (
                input.socket(&inner)?,
                BackendSnapshot::capture(&inner),
                self.begin(input.connection_id),
            )
        };
        let mut stream = timeout(
            Duration::from_secs(15),
            connect_captured(app, state, Some(&socket), &mut owner),
        )
        .await
        .map_err(|_| AppError::GatewayWs("语音连接超时".into()))?
        .map_err(|failure| failure.error)?;

        let (tx, rx) = mpsc::channel(QUEUE_SIZE);
        if !generation.install(tx) {
            let _ = timeout(CLOSE_TIMEOUT, stream.close(None)).await;
            return Err(closed_error());
        }
        tokio::spawn(relay(app.clone(), generation, stream, rx, stop));
        Ok(())
    }

    fn send(&self, id: &str, message: Message) -> AppResult<()> {
        let active = self.active.lock()?;
        let tx = active
            .as_ref()
            .filter(|h| h.id.as_ref() == id)
            .and_then(|h| h.outbound.as_ref())
            .ok_or_else(closed_error)?;
        tx.try_send(message).map_err(|err| match err {
            mpsc::error::TrySendError::Full(_) => {
                AppError::GatewayWs("语音发送队列已满，请检查网络连接".into())
            }
            mpsc::error::TrySendError::Closed(_) => closed_error(),
        })
    }

    fn send_text(&self, input: VoiceLiveSendTextInput) -> AppResult<()> {
        if input.data.len() > FRAME_LIMIT {
            return Err(AppError::InvalidRequest("语音消息过大".into()));
        }
        self.send(&input.connection_id, Message::Text(input.data.into()))
    }

    fn send_audio(&self, input: VoiceLiveSendAudioInput) -> AppResult<()> {
        let invalid = || AppError::InvalidRequest("音频数据无效或过大".into());
        if input.pcm_base64.is_empty() || input.pcm_base64.len() > FRAME_LIMIT.div_ceil(3) * 4 {
            return Err(invalid());
        }
        let pcm = STANDARD.decode(input.pcm_base64).map_err(|_| invalid())?;
        if pcm.is_empty() || pcm.len() > FRAME_LIMIT {
            return Err(invalid());
        }
        self.send(&input.connection_id, Message::Binary(pcm.into()))
    }

    fn close(&self, input: VoiceLiveCloseInput) {
        self.stop(
            Some(&input.connection_id),
            close_frame(input.code.unwrap_or(1000), input.reason.unwrap_or_default()),
        );
    }

    fn stop(&self, id: Option<&str>, frame: CloseFrame) {
        let handle = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take_if(|h| id.is_none_or(|id| h.id.as_ref() == id));
        if let Some(handle) = handle {
            // Cancellation bypasses the data queue, even when it's full.
            let _ = handle.stop.send(frame);
        }
    }

    fn shutdown(&self) {
        self.stop(None, close_frame(1001, "语音连接已关闭".into()));
    }
}

enum End {
    Local(CloseFrame),
    Peer(Option<CloseFrame>),
    Failed(&'static str),
}

async fn relay<R: Runtime>(
    app: tauri::AppHandle<R>,
    generation: Generation,
    stream: GatewayWebSocket,
    mut outbound: mpsc::Receiver<Message>,
    stop: oneshot::Receiver<CloseFrame>,
) {
    let id = generation.id.clone();
    let (mut writer, mut reader) = stream.split();

    let read = async {
        while let Some(item) = reader.next().await {
            let result = match item {
                Ok(Message::Text(data)) => app.emit_to(
                    MAIN_WINDOW_LABEL,
                    "voice-live-text",
                    Text {
                        connection_id: &id,
                        data: &data,
                    },
                ),
                Ok(Message::Binary(pcm)) => app.emit_to(
                    MAIN_WINDOW_LABEL,
                    "voice-live-audio",
                    Audio {
                        connection_id: &id,
                        pcm_base64: STANDARD.encode(pcm),
                    },
                ),
                Ok(Message::Close(frame)) => return End::Peer(frame),
                // Polling the next read flushes tungstenite's automatic Pong.
                Ok(_) => continue,
                Err(_) => return End::Failed("语音连接异常中断"),
            };
            if result.is_err() {
                return End::Failed("无法接收语音消息");
            }
        }
        End::Failed("语音连接已断开")
    };
    let write = async {
        while let Some(message) = outbound.recv().await {
            if !matches!(
                timeout(Duration::from_secs(10), writer.send(message)).await,
                Ok(Ok(()))
            ) {
                return Some(End::Failed("发送语音消息失败"));
            }
        }
        // Removing the handle drops the sender and signals stop. Only stop
        // carries the requested close code, even if recv observes EOF first.
        None
    };
    let end = tokio::select! {
        biased;
        frame = stop => End::Local(frame.unwrap_or_else(|_| close_frame(1001, String::new()))),
        end = read => end,
        Some(failure) = write => failure,
    };

    // Stop accepting data before notifying the WebView. The read and write
    // loops share this one exit, even on concurrent shutdown and peer close.
    drop(generation);
    let (frame, fallback) = match end {
        End::Local(frame) => {
            let _ = timeout(
                CLOSE_TIMEOUT,
                writer.send(Message::Close(Some(frame.clone()))),
            )
            .await;
            (Some(frame), "")
        }
        End::Peer(frame) => {
            // The protocol engine has already queued the close reply.
            let _ = timeout(CLOSE_TIMEOUT, writer.flush()).await;
            (frame, "")
        }
        End::Failed(reason) => (None, reason),
    };
    let _ = app.emit_to(
        MAIN_WINDOW_LABEL,
        "voice-live-closed",
        Closed {
            connection_id: &id,
            code: frame.as_ref().map(|f| f.code.into()),
            reason: frame.as_ref().map_or(fallback, |f| f.reason.as_str()),
        },
    );
}

static RELAYS: LazyLock<Arc<Relays>> = LazyLock::new(Default::default);

pub(crate) fn shutdown() {
    RELAYS.shutdown();
}

fn main_relays(window: &tauri::WebviewWindow) -> AppResult<&'static Arc<Relays>> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err(AppError::OriginViolation("仅可在主窗口使用语音通话".into()));
    }
    Ok(&RELAYS)
}

#[tauri::command]
pub async fn voice_live_open(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: VoiceLiveOpenInput,
) -> AppResult<()> {
    main_relays(&window)?
        .open(window.app_handle(), &state, input)
        .await
}

#[tauri::command]
pub fn voice_live_send_text(
    window: tauri::WebviewWindow,
    input: VoiceLiveSendTextInput,
) -> AppResult<()> {
    main_relays(&window)?.send_text(input)
}

#[tauri::command]
pub fn voice_live_send_audio(
    window: tauri::WebviewWindow,
    input: VoiceLiveSendAudioInput,
) -> AppResult<()> {
    main_relays(&window)?.send_audio(input)
}

#[tauri::command]
pub fn voice_live_close(window: tauri::WebviewWindow, input: VoiceLiveCloseInput) -> AppResult<()> {
    main_relays(&window)?.close(input);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serde_json::{json, Value};
    use tauri::Listener;
    use tokio::net::TcpListener;

    const URL: &str = "/api/audio/transcribe-stream?purpose=doubao-live";

    fn open_input(id: &str) -> VoiceLiveOpenInput {
        serde_json::from_value(json!({"connectionId": id, "wsPath": URL})).unwrap()
    }

    #[test]
    #[serial_test::serial]
    fn allowlist_accepts_only_the_voice_route_and_one_consistent_profile() {
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        let mut input = open_input("a");
        let url = |socket: CoreSocket| socket.url("ws://localhost/api/ws");
        assert_eq!(
            url(input.socket(&inner).unwrap()),
            format!("ws://localhost{URL}")
        );
        let work = format!("{URL}&profile=work");
        input.ws_path = work.clone();
        assert_eq!(
            url(input.socket(&inner).unwrap()),
            format!("ws://localhost{work}")
        );
        input.profile = Some("work".into());
        assert_eq!(
            url(input.socket(&inner).unwrap()),
            format!("ws://localhost{work}")
        );
        input.ws_path = URL.into();
        assert_eq!(
            url(input.socket(&inner).unwrap()),
            format!("ws://localhost{work}")
        );
        input.profile = Some("bad/name".into());
        assert!(input.socket(&inner).is_err());
        input.profile = Some("default".into());
        input.ws_path = work.clone();
        assert!(input.socket(&inner).is_err());
        inner.current_profile = "work".to_string();
        inner.connection_mode = ConnectionMode::Managed;
        assert_eq!(
            url(open_input("b").socket(&inner).unwrap()),
            format!("ws://localhost{work}")
        );
    }

    #[test]
    fn reject_ambiguous_paths_credentials_and_invalid_ids_before_dialing() {
        let state = AppState::new();
        let inner = state.inner.lock().unwrap();
        for bad in [
            "/api/ws?purpose=doubao-live",
            "/api/audio/transcribe-stream",
            "/api/audio/transcribe-stream?purpose=dictation",
            "/api/audio/transcribe-stream?profile=work",
            "/api/other/../audio/transcribe-stream?purpose=doubao-live",
            "ws://evil/api/audio/transcribe-stream?purpose=doubao-live",
            "https://evil/api/audio/transcribe-stream?purpose=doubao-live",
            "//evil/api/audio/transcribe-stream?purpose=doubao-live",
            "/api/audio/%2e%2e/audio/transcribe-stream?purpose=doubao-live",
        ] {
            let mut input = open_input("a");
            input.ws_path = bad.into();
            assert!(input.socket(&inner).is_err(), "{bad}");
        }
        for tail in [
            "#frag",
            "&token=x",
            "&ticket=x",
            "&relay_ticket=x",
            "&api_key=x",
            "&other=1",
            "&%74oken=x",
            "&purpose=doubao-live",
            "&profile=",
            "&profile=..",
            "&profile=a%2fb",
            "&profile=w&profile=w",
            "&profile=-x",
            "&profile=a%26ticket%3Dx",
            "&",
        ] {
            let mut input = open_input("a");
            input.ws_path.push_str(tail);
            assert!(input.socket(&inner).is_err(), "{tail}");
        }
        for id in ["", " \t", &"a".repeat(129)] {
            assert!(open_input(id).socket(&inner).is_err());
        }
        assert!(open_input(&"话".repeat(128)).socket(&inner).is_ok());
    }

    type Peer = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

    struct Harness {
        app: tauri::App<tauri::test::MockRuntime>,
        state: AppState,
        relays: Arc<Relays>,
        listener: TcpListener,
        events: mpsc::Receiver<(&'static str, Value)>,
    }

    impl Harness {
        async fn new() -> Self {
            let app = tauri::test::mock_app();
            let window =
                tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
                    .build()
                    .unwrap();
            let other = tauri::WebviewWindowBuilder::new(&app, "other", Default::default())
                .build()
                .unwrap();
            let (tx, events) = mpsc::channel(16);
            for name in ["voice-live-text", "voice-live-audio", "voice-live-closed"] {
                let send = tx.clone();
                window.listen(name, move |e| {
                    send.try_send((name, serde_json::from_str(e.payload()).unwrap()))
                        .unwrap();
                });
                let send = tx.clone();
                other.listen(name, move |_| {
                    send.try_send(("wrong-window", Value::Null)).unwrap();
                });
            }
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let state = AppState::new();
            {
                let mut inner = state.inner.lock().unwrap();
                inner.connection_mode = ConnectionMode::Remote;
                inner.api_base_url = format!("http://{}", listener.local_addr().unwrap());
                inner.session_token = Some("voice".into());
            }
            Self {
                app,
                state,
                relays: Arc::default(),
                listener,
                events,
            }
        }

        async fn open(&self, id: &str) -> Peer {
            let peer = async {
                let (tcp, _) = self.listener.accept().await.unwrap();
                tokio_tungstenite::accept_async(tcp).await.unwrap()
            };
            let open = self
                .relays
                .open(self.app.handle(), &self.state, open_input(id));
            let (opened, peer) = tokio::join!(open, peer);
            opened.unwrap();
            peer
        }

        async fn event(&mut self, name: &str) -> Value {
            let (actual, payload) = self.events.recv().await.unwrap();
            assert_eq!(actual, name);
            payload
        }
    }

    fn text(id: &str, data: &str) -> VoiceLiveSendTextInput {
        serde_json::from_value(json!({"connectionId":id, "data":data})).unwrap()
    }

    fn audio(id: &str, pcm: &str) -> VoiceLiveSendAudioInput {
        serde_json::from_value(json!({"connectionId":id, "pcmBase64":pcm})).unwrap()
    }

    fn close(id: &str) -> VoiceLiveCloseInput {
        serde_json::from_value(json!({"connectionId":id})).unwrap()
    }

    #[tokio::test]
    async fn text_and_pcm_round_trip_on_main_with_pong_and_peer_close() {
        timeout(Duration::from_secs(5), async {
            let mut h = Harness::new().await;
            let mut peer = h.open("a").await;
            h.relays.send_text(text("a", "你好")).unwrap();
            h.relays.send_audio(audio("a", "AAH/Ag==")).unwrap();
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::text("你好"));
            assert_eq!(
                peer.next().await.unwrap().unwrap(),
                Message::binary(vec![0, 1, 255, 2])
            );
            peer.send(Message::text("reply")).await.unwrap();
            peer.send(Message::binary(vec![255, 0, 1, 2]))
                .await
                .unwrap();
            assert_eq!(
                h.event("voice-live-text").await,
                json!({"connectionId":"a","data":"reply"})
            );
            assert_eq!(
                h.event("voice-live-audio").await,
                json!({"connectionId":"a","pcmBase64":"/wABAg=="})
            );
            peer.send(Message::Ping(vec![1, 2].into())).await.unwrap();
            assert_eq!(
                peer.next().await.unwrap().unwrap(),
                Message::Pong(vec![1, 2].into())
            );
            peer.close(Some(close_frame(4001, "结束".into())))
                .await
                .unwrap();
            assert_eq!(
                h.event("voice-live-closed").await,
                json!({"connectionId":"a","code":4001,"reason":"结束"})
            );
            assert!(matches!(peer.next().await, Some(Ok(Message::Close(_)))));
            h.relays.close(close("a"));
            assert!(h.relays.send_text(text("a", "late")).is_err());
            assert!(h.events.try_recv().is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn replacement_and_idempotent_close_are_scoped_to_the_matching_call() {
        timeout(Duration::from_secs(5), async {
            let mut h = Harness::new().await;
            let mut a = h.open("a").await;
            let mut b = h.open("b").await;
            assert!(matches!(a.next().await, Some(Ok(Message::Close(_)))));
            assert_eq!(h.event("voice-live-closed").await["connectionId"], "a");
            h.relays.close(close("a"));
            assert!(h.relays.send_audio(audio("a", "AA==")).is_err());
            h.relays.send_text(text("b", "live")).unwrap();
            assert_eq!(b.next().await.unwrap().unwrap(), Message::text("live"));
            h.relays.close(
                serde_json::from_value(
                    json!({"connectionId":"b","code":4100,"reason":"通话".repeat(50)}),
                )
                .unwrap(),
            );
            h.relays.close(close("b"));
            h.relays.shutdown();
            let Message::Close(Some(frame)) = b.next().await.unwrap().unwrap() else {
                panic!("missing close frame")
            };
            assert_eq!(u16::from(frame.code), 4100);
            assert_eq!(frame.reason.len(), 123);
            assert_eq!(
                h.event("voice-live-closed").await,
                json!({"connectionId":"b","code":4100,"reason":frame.reason.as_str()})
            );
            assert!(h.events.try_recv().is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn shutdown_or_matching_close_during_upgrade_never_installs_the_socket() {
        timeout(Duration::from_secs(5), async {
            let h = Harness::new().await;
            for shutdown in [true, false] {
                let peer = async {
                    let (stream, _) = h.listener.accept().await.unwrap();
                    assert!(h.relays.send_text(text("a", "early")).is_err());
                    if shutdown {
                        h.relays.shutdown();
                    } else {
                        h.relays.close(close("a"));
                    }
                    let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                    assert!(matches!(ws.next().await, Some(Ok(Message::Close(_)))));
                };
                let (opened, _) = tokio::join!(
                    h.relays.open(h.app.handle(), &h.state, open_input("a")),
                    peer
                );
                assert!(opened.is_err());
                assert!(h.relays.active.lock().unwrap().is_none());
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_late_handshake_cannot_replace_or_clear_the_newer_session() {
        timeout(Duration::from_secs(5), async {
            let mut h = Harness::new().await;
            let late = h.relays.open(h.app.handle(), &h.state, open_input("late"));
            let replacement = async {
                let (stream, _) = h.listener.accept().await.unwrap();
                let mut active = h.open("new").await;
                let mut stale = tokio_tungstenite::accept_async(stream).await.unwrap();
                assert!(matches!(stale.next().await, Some(Ok(Message::Close(_)))));
                h.relays.send_text(text("new", "ok")).unwrap();
                assert_eq!(active.next().await.unwrap().unwrap(), Message::text("ok"));
                h.relays.close(close("new"));
            };
            let (result, _) = tokio::join!(late, replacement);
            assert!(result.is_err());
            assert_eq!(h.event("voice-live-closed").await["connectionId"], "new");
            assert!(h.events.try_recv().is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn active_shutdown_and_broken_transport_emit_one_terminal_event_each() {
        timeout(Duration::from_secs(5), async {
            let mut h = Harness::new().await;
            let mut a = h.open("a").await;
            h.relays.shutdown();
            h.relays.shutdown();
            assert!(matches!(a.next().await, Some(Ok(Message::Close(_)))));
            assert_eq!(h.event("voice-live-closed").await["code"], 1001);
            drop(h.open("b").await);
            let end = h.event("voice-live-closed").await;
            assert_eq!(end["connectionId"], "b");
            assert_eq!(end["code"], Value::Null);
            assert!(!end["reason"].as_str().unwrap().is_empty());
            assert!(h.events.try_recv().is_err());
            assert!(h.relays.active.lock().unwrap().is_none());
        })
        .await
        .unwrap();
    }

    #[test]
    fn payload_limits_backpressure_and_stale_cleanup_are_enforced() {
        let relays = Arc::new(Relays::default());
        let (prior, _) = relays.begin("a".into());
        let (current, mut stop) = relays.begin("a".into());
        let (tx, _rx) = mpsc::channel(2);
        assert!(!prior.install(tx.clone()));
        assert!(current.install(tx));
        drop(prior);
        assert!(relays
            .send_text(text("a", &"中".repeat(FRAME_LIMIT / 3 + 1)))
            .is_err());
        for pcm in [
            "",
            "????",
            &STANDARD.encode(vec![1; FRAME_LIMIT + 1]),
            &STANDARD.encode(vec![1; FRAME_LIMIT + 4]),
        ] {
            assert!(relays.send_audio(audio("a", pcm)).is_err());
        }
        relays
            .send_text(text("a", &"x".repeat(FRAME_LIMIT)))
            .unwrap();
        relays
            .send_audio(audio("a", &STANDARD.encode(vec![1; FRAME_LIMIT])))
            .unwrap();
        assert!(relays.send_text(text("a", "full")).is_err());
        relays.close(close("a"));
        assert_eq!(u16::from(stop.try_recv().unwrap().code), 1000);
        assert!(relays.send_text(text("a", "closed")).is_err());
    }
}
