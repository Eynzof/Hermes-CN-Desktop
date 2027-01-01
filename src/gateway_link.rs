//! One renderer-owned Core socket. Events only hint that the in-memory
//! cursor changed. Only poll delivers data, including frames read before open
//! returns and the unacknowledged tail of a socket that already closed.
mod outbound;

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde::Serialize;
use tauri::{Emitter, Manager, State};
use tokio::sync::{mpsc, Mutex, Notify};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_util::sync::CancellationToken;

use crate::error::{logged_error, AppError, AppResult};
use crate::process::ws_dialer::{connect_captured, stale, BackendSnapshot};
use crate::state::{AppState, AppStateInner};
use crate::{tray, turn_notify};

const MAX_SPOOL_FRAMES: usize = 2048;
const MAX_SPOOL_BYTES: usize = 8 * 1024 * 1024;
// Keep the reader and spool bounded independently of Base64 uploads.
pub(crate) const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const WRITER_GRACE: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkClose {
    link_id: u64,
    code: Option<u16>,
    reason: String,
    origin: &'static str,
    terminal_auth: bool,
    retryable: bool,
}

impl LinkClose {
    fn new(
        link_id: u64,
        origin: &'static str,
        code: Option<u16>,
        reason: impl Into<String>,
    ) -> Self {
        let terminal_auth = matches!(code, Some(4401 | 4403));
        Self {
            link_id,
            origin,
            code,
            reason: reason.into(),
            terminal_auth,
            retryable: !terminal_auth && origin != "client",
        }
    }

    fn overflow(id: u64) -> Self {
        Self::new(id, "spool_overflow", Some(1009), "unknown_delivery")
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Wake {
    link_id: u64,
    latest_idx: u64,
    closed: bool,
    overflowed: bool,
}

#[derive(Debug, Serialize)]
pub struct Frame {
    idx: u64,
    data: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStatus {
    link_id: u64,
    oldest_idx: u64,
    latest_idx: u64,
    overflowed: bool,
    closed: Option<LinkClose>,
}

#[derive(Debug, Serialize)]
pub struct Poll {
    #[serde(flatten)]
    status: LinkStatus,
    frames: Vec<Frame>,
}

#[derive(Default)]
struct Spool {
    frames: VecDeque<(u64, String)>,
    bytes: usize,
    ack: u64,
    offered: u64,
    latest: u64,
    overflowed: bool,
    closed: Option<LinkClose>,
    wake_pending: bool,
}

impl Spool {
    fn status(&self, link_id: u64) -> LinkStatus {
        LinkStatus {
            link_id,
            oldest_idx: self.ack + 1,
            latest_idx: self.latest,
            overflowed: self.overflowed,
            closed: self.closed.clone(),
        }
    }

    fn wake(&self, link_id: u64) -> Wake {
        Wake {
            link_id,
            latest_idx: self.latest,
            closed: self.closed.is_some(),
            overflowed: self.overflowed,
        }
    }

    fn finish(&mut self, close: LinkClose) -> Wake {
        self.overflowed |= close.origin == "spool_overflow";
        let id = close.link_id;
        self.closed.get_or_insert(close);
        self.wake(id)
    }

    fn push(&mut self, id: u64, data: String) -> Result<Option<Wake>, LinkClose> {
        if let Some(close) = &self.closed {
            return Err(close.clone());
        }
        if self.frames.len() == MAX_SPOOL_FRAMES
            || data.len() > MAX_FRAME_BYTES
            || (!self.frames.is_empty() && self.bytes + data.len() > MAX_SPOOL_BYTES)
        {
            let close = LinkClose::overflow(id);
            self.finish(close.clone());
            return Err(close);
        }
        self.latest += 1;
        self.bytes += data.len();
        self.frames.push_back((self.latest, data));
        // Coalesce only the hint. Poll re-arms it under the same lock.
        Ok((!std::mem::replace(&mut self.wake_pending, true)).then(|| self.wake(id)))
    }

    fn poll(&mut self, id: u64, ack: u64, max: usize) -> AppResult<Poll> {
        // A renderer cannot acknowledge a frame it has never been offered.
        // Repeating the last ACK after a lost IPC reply is safe.
        if ack < self.ack || ack > self.offered || max == 0 {
            return Err(AppError::InvalidRequest(
                "消息读取位置或数量无效，请重新连接".into(),
            ));
        }
        while self.ack < ack {
            let (_, data) = self
                .frames
                .pop_front()
                .expect("offered frames stay queued until ACK");
            self.bytes -= data.len();
            self.ack += 1;
        }
        self.wake_pending = false;
        let frames: Vec<_> = self
            .frames
            .iter()
            .take(max.min(MAX_SPOOL_FRAMES))
            .map(|(idx, data)| Frame {
                idx: *idx,
                data: data.clone(),
            })
            .collect();
        self.offered = self.offered.max(ack + frames.len() as u64);
        Ok(Poll {
            status: self.status(id),
            frames,
        })
    }
}

struct GatewayLink {
    id: u64,
    cancel: CancellationToken,
    tx: Option<mpsc::Sender<String>>,
    spool: Spool,
    owner: BackendSnapshot,
}

/// Protected by AppState::inner. The reader lease spans the whole socket pump,
/// including writer-error grace. Replacement cancels even a dial in progress.
#[derive(Default)]
pub struct GatewayLinks {
    next_link_id: u64,
    current: Option<GatewayLink>,
    reader: Arc<Mutex<()>>,
}

impl GatewayLinks {
    pub(crate) fn is_current(&self, id: u64) -> bool {
        self.current
            .as_ref()
            .is_some_and(|link| link.id == id && !link.cancel.is_cancelled())
    }

    pub(crate) fn invalidate(&mut self) {
        if let Some(link) = self.current.take() {
            link.cancel.cancel();
            if let Ok(mut watch) = turn_notify::watch().lock() {
                watch.retire(link.id);
            }
        }
    }

    pub fn is_live(&self) -> bool {
        self.current
            .as_ref()
            .is_some_and(|l| l.tx.is_some() && l.spool.closed.is_none())
    }
}

struct Opening {
    id: u64,
    owner: BackendSnapshot,
    cancel: CancellationToken,
    reader: Arc<Mutex<()>>,
}

impl Opening {
    async fn reader_lease(&self) -> AppResult<tokio::sync::OwnedMutexGuard<()>> {
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err(stale()),
            guard = self.reader.clone().lock_owned() => Ok(guard),
        }
    }
}

fn reserve(inner: &mut AppStateInner) -> Opening {
    inner.gateway_links.invalidate();
    let id = inner
        .gateway_links
        .next_link_id
        .checked_add(1)
        .expect("exhausted link IDs");
    inner.gateway_links.next_link_id = id;
    let owner = BackendSnapshot::capture(inner).for_link(id);
    let cancel = CancellationToken::new();
    inner.gateway_links.current = Some(GatewayLink {
        id,
        owner: owner.clone(),
        cancel: cancel.clone(),
        tx: None,
        spool: Spool::default(),
    });
    Opening {
        id,
        owner,
        cancel,
        reader: inner.gateway_links.reader.clone(),
    }
}

fn current(inner: &mut AppStateInner, id: u64) -> AppResult<&mut GatewayLink> {
    if !inner
        .gateway_links
        .current
        .as_ref()
        .is_some_and(|l| l.id == id && l.owner.matches(inner))
    {
        return Err(stale());
    }
    inner.gateway_links.current.as_mut().ok_or_else(stale)
}

fn install(
    inner: &mut AppStateInner,
    opening: &Opening,
    tx: mpsc::Sender<String>,
) -> AppResult<LinkStatus> {
    if opening.cancel.is_cancelled() || !opening.owner.matches(inner) {
        return Err(stale());
    }
    let link = inner
        .gateway_links
        .current
        .as_mut()
        .filter(|l| l.id == opening.id)
        .ok_or_else(stale)?;
    link.owner = opening.owner.clone();
    link.tx = Some(tx);
    turn_notify::watch().lock()?.begin(link.id);
    Ok(link.spool.status(link.id))
}

#[tauri::command]
pub async fn gateway_link_open(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<LinkStatus> {
    let mut opening = {
        let mut inner = state.inner.lock()?;
        reserve(&mut inner)
    };
    let id = opening.id;
    let result = tokio::select! {
        biased;
        _ = opening.cancel.cancelled() => return Err(stale()),
        result = tokio::time::timeout(Duration::from_secs(30),
            connect_captured(&app, &state, None, &mut opening.owner)) => result,
    };
    let stream = match result {
        Ok(Ok(stream)) => stream,
        failure => {
            let (code, reason) = match failure {
                Ok(Err(e)) => {
                    let code = matches!(e.error, AppError::AuthSessionExpired(_)).then_some(
                        if e.http_status == Some(403) {
                            4403
                        } else {
                            4401
                        },
                    );
                    (code, e.error.to_string())
                }
                _ => (None, "实时连接超时，请检查网络或内核状态".into()),
            };
            let mut inner = state.inner.lock()?;
            let link = current(&mut inner, id)?;
            link.spool.finish(LinkClose::new(id, "dial", code, reason));
            return Ok(link.spool.status(id));
        }
    };
    let lease = opening.reader_lease().await?;
    let (tx, mut rx) = mpsc::channel(256);
    let status = {
        let mut inner = state.inner.lock()?;
        install(&mut inner, &opening, tx)?
    };
    tauri::async_runtime::spawn(async move {
        let _lease = lease;
        let (sink, read) = stream.split();
        let close = tokio::select! {
            biased;
            _ = opening.cancel.cancelled() => return,
            close = pump(id, sink, read, &mut rx, |data| ingest(&app,id,data)) => close,
        };
        let wake = {
            let state = app.state::<AppState>();
            let Ok(mut inner) = state.inner.lock() else {
                return;
            };
            if close.code == Some(4401) {
                opening.owner.auth_expired(&app, &inner);
            }
            let Ok(link) = current(&mut inner, id) else {
                return;
            };
            link.tx = None;
            link.spool.finish(close)
        };
        let _ = app.emit("gateway-link-wake", wake);
        if let Ok(mut watch) = turn_notify::watch().lock() {
            watch.retire(id);
        }
        sync_activity(&app);
    });
    Ok(status)
}

fn ingest(app: &tauri::AppHandle, id: u64, data: String) -> Result<(), LinkClose> {
    let activity = turn_notify::parse_inbound(&data);
    let changed = activity.is_some();
    let wake;
    let mut finished = None;
    {
        let state = app.state::<AppState>();
        let replaced = || LinkClose::new(id, "replaced", None, "link superseded");
        let mut inner = state.inner.lock().map_err(|_| replaced())?;
        let link = current(&mut inner, id).map_err(|_| replaced())?;
        wake = link.spool.push(id, data)?;
        if let Some(activity) = activity {
            if let Ok(mut watch) = turn_notify::watch().lock() {
                finished = watch.observe(id, activity, Instant::now());
            }
        }
    }
    if let Some(wake) = wake {
        let _ = app.emit("gateway-link-wake", wake);
    }
    if changed {
        sync_activity(app);
    }
    if let Some(finished) = finished {
        fallback_turn_notification(app, id, finished);
    }
    Ok(())
}

fn sync_activity(app: &tauri::AppHandle) {
    let live = crate::gateway_telemetry::live_telemetry();
    crate::prevent_sleep::sync_runtime_activity(
        crate::background::current_active_task_count(),
        live.gateway_running,
    );
    tray::sync_menu_from_runtime(app);
}

fn fallback_turn_notification(
    app: &tauri::AppHandle,
    id: u64,
    finished: turn_notify::FinishedTurn,
) {
    if !tray::main_window_hidden_to_tray() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(turn_notify::PAGE_GRACE).await;
        if !tray::main_window_hidden_to_tray() {
            return;
        }
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let claimed = {
                let state = app.state::<AppState>();
                let Ok(mut inner) = state.inner.lock() else {
                    return;
                };
                if current(&mut inner, id).is_err() {
                    return;
                }
                turn_notify::watch()
                    .lock()
                    .map(|mut w| w.claim_fallback(&finished, Instant::now()))
                    .unwrap_or(false)
            };
            if claimed {
                crate::commands::notify::notify_finished_turn_from_relay(&app, finished)
            }
        })
        .await;
    });
}

async fn write_frames<W: Sink<Message, Error = WsError> + Unpin>(
    mut sink: W,
    rx: &mut mpsc::Receiver<String>,
    pong_notify: Arc<Notify>,
) -> Result<(), WsError> {
    loop {
        tokio::select! {
            biased;
            // tungstenite queued the reply while reading Ping. Flush it before
            // the next queued RPC, even with an always-ready outbound channel.
            _ = pong_notify.notified() => sink.flush().await?,
            data = rx.recv() => match data {
                Some(text) => sink.send(Message::text(text)).await?,
                None => return Ok(()),
            },
        }
    }
}

async fn read_frames<R, F>(
    id: u64,
    mut read: R,
    pong_notify: Arc<Notify>,
    mut ingest: F,
) -> LinkClose
where
    R: Stream<Item = Result<Message, WsError>> + Unpin,
    F: FnMut(String) -> Result<(), LinkClose>,
{
    while let Some(item) = read.next().await {
        match item {
            Ok(Message::Text(text)) => {
                if let Err(close) = ingest(text.to_string()) {
                    return close;
                }
            }
            Ok(Message::Ping(_)) => pong_notify.notify_one(),
            Ok(Message::Close(frame)) => {
                let code = frame.as_ref().map(|f| u16::from(f.code));
                let reason = frame
                    .map(|f| f.reason.to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "closed".into());
                return LinkClose::new(id, "peer", code, reason);
            }
            Ok(_) => (),
            Err(WsError::Capacity(_)) => return LinkClose::overflow(id),
            Err(error) => {
                let reason = logged_error("接收消息失败，请重新连接", error);
                return LinkClose::new(id, "reader", None, reason);
            }
        }
    }
    LinkClose::new(id, "eof", None, "实时连接已断开")
}

async fn pump<W, R, F>(
    id: u64,
    sink: W,
    read: R,
    rx: &mut mpsc::Receiver<String>,
    ingest: F,
) -> LinkClose
where
    W: Sink<Message, Error = WsError> + Unpin,
    R: Stream<Item = Result<Message, WsError>> + Unpin,
    F: FnMut(String) -> Result<(), LinkClose>,
{
    let pong_notify = Arc::new(Notify::new());
    let reader = read_frames(id, read, pong_notify.clone(), ingest);
    tokio::pin!(reader);
    let reason = tokio::select! {
        close = &mut reader => return close,
        result = write_frames(sink,rx,pong_notify) => match result {
            Ok(()) => return LinkClose::new(id,"client",None,"closed"),
            Err(error) => logged_error("发送消息失败，请重新连接", error),
        },
    };
    // Keep the receiver alive until the close has been classified. A concurrent
    // send should never replace the peer's 4401 with a generic queue failure.
    if let Ok(close) = tokio::time::timeout(WRITER_GRACE, reader).await {
        if matches!(close.origin, "peer" | "spool_overflow") {
            return close;
        }
    }
    LinkClose::new(id, "writer", None, reason)
}

#[tauri::command]
pub async fn gateway_link_poll(
    state: State<'_, AppState>,
    link_id: u64,
    ack_idx: u64,
    max_frames: usize,
) -> AppResult<Poll> {
    let mut inner = state.inner.lock()?;
    current(&mut inner, link_id)?
        .spool
        .poll(link_id, ack_idx, max_frames)
}

#[tauri::command]
pub async fn gateway_link_status(
    state: State<'_, AppState>,
    link_id: u64,
) -> AppResult<LinkStatus> {
    let mut inner = state.inner.lock()?;
    Ok(current(&mut inner, link_id)?.spool.status(link_id))
}

#[tauri::command]
pub async fn gateway_link_send(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    link_id: u64,
    data: String,
) -> AppResult<Option<LinkClose>> {
    let (frame, observed) = outbound::prepare(data)?;
    {
        let mut inner = state.inner.lock()?;
        if let Some(closed) = outbound::enqueue(&mut inner, link_id, frame)? {
            return Ok(Some(closed));
        }
        if let Some(outbound) = observed {
            turn_notify::watch().lock()?.sent(link_id, outbound);
        } else {
            return Ok(None);
        }
    }
    // The tray reads AppState. Never call it while holding AppState or TurnWatch.
    sync_activity(&app);
    Ok(None)
}

#[tauri::command]
pub async fn gateway_link_close(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    link_id: u64,
) -> AppResult<LinkClose> {
    let close = {
        let mut inner = state.inner.lock()?;
        close_link(&mut inner, link_id)?
    };
    sync_activity(&app);
    Ok(close)
}

fn close_link(inner: &mut AppStateInner, id: u64) -> AppResult<LinkClose> {
    // A concurrent local token refresh may have made the old credential
    // unusable. The renderer must still be able to release its own reader.
    let close = inner
        .gateway_links
        .current
        .as_ref()
        .filter(|link| link.id == id && link.owner.same_context(inner))
        .ok_or_else(stale)?
        .spool
        .closed
        .clone()
        .unwrap_or_else(|| LinkClose::new(id, "client", Some(1000), "closed"));
    inner.gateway_links.invalidate();
    Ok(close)
}

/// Exercise the same state changes as a successful open followed by a client close.
#[cfg(test)]
pub(crate) fn cycle_link(state: &AppState) {
    let mut inner = state.inner.lock().unwrap();
    let opening = reserve(&mut inner);
    let (tx, _rx) = mpsc::channel(256);
    install(&mut inner, &opening, tx).unwrap();
    close_link(&mut inner, opening.id).unwrap();
    assert!(opening.cancel.is_cancelled());
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{sink, stream};
    use pretty_assertions::assert_eq;
    use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};
    use tokio_tungstenite::WebSocketStream;

    fn peer_close(code: u16) -> Message {
        Message::Close(Some(CloseFrame {
            code: code.into(),
            reason: "peer reason".into(),
        }))
    }

    #[test]
    fn atomic_ack_never_skips_unoffered_frames_or_moves_backwards() {
        let mut queue = Spool::default();
        for text in ["α", "b", "c"] {
            queue.push(1, text.into()).unwrap();
        }
        let error = queue.poll(1, 1, 1).unwrap_err();
        assert_eq!(error.code(), "invalid_request");
        assert!(error.to_string().contains("消息读取位置或数量无效"));
        let first = queue.poll(1, 0, 1).unwrap();
        assert_eq!(first.frames[0].data, "α");
        assert_eq!((first.status.oldest_idx, first.status.latest_idx), (1, 3));
        assert!(queue.poll(1, 2, 10).is_err());
        assert_eq!(queue.poll(1, 0, 1).unwrap().frames[0].idx, 1);
        let rest = queue.poll(1, 1, 10).unwrap();
        assert_eq!(
            rest.frames.iter().map(|f| f.idx).collect::<Vec<_>>(),
            [2, 3]
        );
        assert_eq!(queue.bytes, 2);
        assert!(queue.poll(1, 0, 1).is_err());
        assert!(queue.poll(1, 4, 1).is_err());
        assert!(queue.poll(1, 3, 0).is_err());
        assert_eq!(queue.bytes, 2);
        let empty = queue.poll(1, 3, 1).unwrap();
        assert_eq!(empty.status.oldest_idx, 4);
        assert_eq!(queue.bytes, 0);
    }

    #[test]
    fn overflow_is_terminal_and_only_an_empty_queue_admits_one_oversized_frame() {
        for (size, count) in [
            (1, MAX_SPOOL_FRAMES),
            (MAX_SPOOL_BYTES, 1),
            (MAX_FRAME_BYTES, 1),
        ] {
            let mut queue = Spool::default();
            for _ in 0..count {
                queue.push(7, "x".repeat(size)).unwrap();
            }
            let close = queue.push(7, "!".into()).unwrap_err();
            assert_eq!(close, LinkClose::overflow(7));
            assert!(close.retryable && !close.terminal_auth);
            let page = queue.poll(7, 0, MAX_SPOOL_FRAMES).unwrap();
            assert_eq!(page.frames.len(), count);
            assert!(page.status.overflowed);
            assert_eq!(page.status.closed, Some(close.clone()));
            queue.poll(7, count as u64, 1).unwrap();
            assert_eq!(queue.push(7, "new".into()).unwrap_err(), close);
        }
        let mut queue = Spool::default();
        assert!(queue.push(3, "x".repeat(MAX_FRAME_BYTES + 1)).is_err());
        assert_eq!(queue.bytes, 0);
    }

    #[tokio::test]
    async fn rapid_ready_and_close_before_open_reply_never_loses_the_tail() {
        for id in 1..=100 {
            let mut queue = Spool::default();
            let frames = stream::iter([Ok(Message::text("gateway.ready")), Ok(peer_close(1011))]);
            let close = read_frames(id, frames, Arc::new(Notify::new()), |text| {
                queue.push(id, text).map(drop)
            })
            .await;
            let wake = queue.finish(close);
            let wire = serde_json::to_value(wake).unwrap();
            assert_eq!(
                wire,
                serde_json::json!({"linkId":id,"latestIdx":1,"closed":true,"overflowed":false})
            );
            let page = serde_json::to_value(queue.poll(id, 0, 10).unwrap()).unwrap();
            assert_eq!(
                page["frames"],
                serde_json::json!([{"idx":1,"data":"gateway.ready"}])
            );
            assert_eq!(page["closed"]["code"], 1011);
            assert_eq!(page["closed"]["linkId"], id);
            assert_eq!(page["closed"]["terminalAuth"], false);
        }
    }

    #[tokio::test]
    async fn managed_profile_switch_keeps_link_reader_queue_and_sender_but_fences_http() {
        use crate::commands::profiles::switch_active_profile;
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("profiles/work")).unwrap();
        let state = AppState::new();
        let (tx, mut rx) = mpsc::channel(1);
        let (opening, http) = {
            let mut inner = state.inner.lock().unwrap();
            let url = "http://127.0.0.1:49152";
            inner.hermes_home = root.path().to_string_lossy().into_owned();
            inner.hermes_home_base = inner.hermes_home.clone();
            inner.api_base_url = url.into();
            let mut handle = crate::state::DashboardHandle::local_gateway(url.into());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
            inner.native_gateway = Some(crate::state::test_native_client(url));
            let opening = reserve(&mut inner);
            install(&mut inner, &opening, tx).unwrap();
            current(&mut inner, opening.id)
                .unwrap()
                .spool
                .push(opening.id, "queued".into())
                .unwrap();
            (opening, BackendSnapshot::capture(&inner))
        };
        for profile in ["work", "default"] {
            let result = switch_active_profile(&state, profile).await.unwrap();
            assert!(result.ok && result.soft_switched == Some(true));
            let mut inner = state.inner.lock().unwrap();
            assert!(!http.matches(&inner));
            assert!(!opening.cancel.is_cancelled());
            let link = current(&mut inner, opening.id).unwrap();
            let page = link.spool.poll(opening.id, 0, 1).unwrap();
            assert_eq!(page.frames[0].data, "queued");
            link.tx.as_ref().unwrap().try_send(profile.into()).unwrap();
            assert_eq!(rx.try_recv().unwrap(), profile);
        }
        close_link(&mut state.inner.lock().unwrap(), opening.id).unwrap();
    }

    #[test]
    fn only_backend_invalidation_cancels_sibling_work_even_when_the_url_is_reused() {
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = crate::connection::ConnectionMode::Local;
        inner.session_token = Some("same".into());
        let sibling = BackendSnapshot::capture(&inner);
        let mut first = reserve(&mut inner);
        close_link(&mut inner, first.id).unwrap();
        let next = reserve(&mut inner);
        assert_eq!(next.id, first.id + 1);
        assert!(sibling.matches(&inner));
        assert!(first
            .owner
            .publish_token(&mut inner, "same".into())
            .is_err());
        assert!(close_link(&mut inner, first.id).is_err());
        assert!(next.owner.matches(&inner));
        inner.invalidate_backend();
        assert!(!sibling.matches(&inner));
        assert!(next.cancel.is_cancelled());
        assert!(current(&mut inner, next.id).is_err());
    }

    #[test]
    fn token_refresh_does_not_prevent_releasing_the_previous_reader() {
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = crate::connection::ConnectionMode::Local;
        let opening = reserve(&mut inner);
        let (tx, _rx) = mpsc::channel(256);
        install(&mut inner, &opening, tx).unwrap();
        let mut http = BackendSnapshot::capture(&inner);
        http.publish_token(&mut inner, "new".into()).unwrap();
        assert!(current(&mut inner, opening.id).is_err());
        close_link(&mut inner, opening.id).unwrap();
        assert!(opening.cancel.is_cancelled());
        assert!(http.matches(&inner));
    }

    #[test]
    fn superseded_oauth_link_cannot_report_a_4401_for_its_successor() {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("connection-auth-expired", move |event| {
            tx.send(serde_json::from_str::<serde_json::Value>(event.payload()).unwrap())
                .unwrap();
        });
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = crate::connection::ConnectionMode::Remote;
        inner.oauth_session = Some(Arc::new(
            crate::oauth_session::OauthSession::new("https://link.invalid").unwrap(),
        ));
        let old = reserve(&mut inner);
        let next = reserve(&mut inner);
        old.owner.auth_expired(app.handle(), &inner);
        assert!(rx.try_recv().is_err());
        next.owner.auth_expired(app.handle(), &inner);
        assert_eq!(rx.try_recv().unwrap()["linkId"], next.id);
        close_link(&mut inner, next.id).unwrap();
        next.owner.auth_expired(app.handle(), &inner);
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn newer_open_cancels_pending_dial_and_serializes_reader_lifetimes() {
        let state = AppState::new();
        let begin = || reserve(&mut state.inner.lock().unwrap());
        let first = begin();
        let second = begin();
        assert!(second.id > first.id);
        assert!(first.cancel.is_cancelled());
        let (tx, _rx) = mpsc::channel(256);
        assert!(install(&mut state.inner.lock().unwrap(), &first, tx.clone()).is_err());
        let lease = second.reader.clone().lock_owned().await;
        install(&mut state.inner.lock().unwrap(), &second, tx.clone()).unwrap();
        let third = begin();
        assert!(second.cancel.is_cancelled());
        assert!(third.reader.try_lock().is_err());
        drop(lease);
        let _lease = third.reader.clone().lock_owned().await;
        let mut inner = state.inner.lock().unwrap();
        install(&mut inner, &third, tx).unwrap();
        assert!(current(&mut inner, second.id).is_err());
        assert!(current(&mut inner, third.id).is_ok());
        assert!(!second.owner.matches(&inner));
        assert!(inner.gateway_links.is_live());
        inner.gateway_links.invalidate();
        assert!(third.cancel.is_cancelled());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_opens_install_one_reader_and_cannot_publish_a_late_token() {
        let state = Arc::new(AppState::new());
        state.inner.lock().unwrap().connection_mode = crate::connection::ConnectionMode::Local;
        let gate = Arc::new(tokio::sync::Barrier::new(16));
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..16 {
            let state = state.clone();
            let gate = gate.clone();
            tasks.spawn(async move {
                let mut opening = reserve(&mut state.inner.lock().unwrap());
                gate.wait().await;
                let credential = opening.id.to_string();
                let mut inner = state.inner.lock().unwrap();
                if opening.owner.publish_token(&mut inner, credential).is_err() {
                    return None;
                }
                drop(inner);
                Some(opening)
            });
        }
        let mut installed = Vec::new();
        while let Some(task) = tasks.join_next().await {
            if let Some(opening) = task.unwrap() {
                let lease = opening.reader_lease().await.unwrap();
                let (tx, _rx) = mpsc::channel(256);
                install(&mut state.inner.lock().unwrap(), &opening, tx).unwrap();
                installed.push((opening.id, lease));
            }
        }
        assert_eq!(installed.len(), 1);
        let mut inner = state.inner.lock().unwrap();
        assert_eq!(installed[0].0, inner.gateway_links.next_link_id);
        assert_eq!(inner.session_token, Some(installed[0].0.to_string()));
        inner.gateway_links.invalidate();
    }

    #[tokio::test]
    async fn peer_close_wins_over_failed_writer_within_grace() {
        for code in [4401, 4403, 1011] {
            let (tx, mut rx) = mpsc::channel(256);
            tx.try_send("rpc".into()).unwrap();
            let writer = sink::unfold((), |(), _: Message| {
                std::future::ready(Err(WsError::ConnectionClosed))
            });
            let frames = stream::once(async {
                tokio::time::sleep(Duration::from_millis(10)).await;
                Ok(peer_close(code))
            });
            let closed = pump(6, writer, Box::pin(frames), &mut rx, |_| Ok(())).await;
            assert_eq!(closed.code, Some(code));
            assert_eq!(closed.terminal_auth, code != 1011);
            assert_eq!(closed.reason, "peer reason");
            assert_eq!(closed.origin, "peer");
        }
    }

    #[tokio::test]
    async fn writer_grace_is_bounded_even_when_the_reader_stalls() {
        let (tx, mut rx) = mpsc::channel(256);
        tx.try_send("rpc".into()).unwrap();
        let writer = sink::unfold((), |(), _: Message| {
            std::future::ready(Err(WsError::ConnectionClosed))
        });
        let close = tokio::time::timeout(
            Duration::from_secs(2),
            pump(2, writer, stream::pending(), &mut rx, |_| Ok(())),
        )
        .await
        .unwrap();
        assert_eq!(close.origin, "writer");
        assert_eq!(close.reason, "发送消息失败，请重新连接");
    }

    #[tokio::test]
    async fn ping_is_answered_while_outbound_queue_is_busy_and_when_idle() {
        for busy in [false, true] {
            let (a, b) = tokio::io::duplex(1024);
            let client = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
            let mut peer = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
            let (sink, read) = client.split();
            let (tx, mut rx) = mpsc::channel(256);
            if busy {
                for _ in 0..256 {
                    tx.try_send("x".repeat(512)).unwrap();
                }
                assert!(tx.try_send("full".into()).is_err());
            }
            peer.send(Message::Ping(b"nonce".to_vec().into()))
                .await
                .unwrap();
            let task = tokio::spawn(async move { pump(1, sink, read, &mut rx, |_| Ok(())).await });
            tokio::time::timeout(Duration::from_secs(2), async {
                loop {
                    match peer.next().await.unwrap().unwrap() {
                        Message::Pong(bytes) => {
                            assert_eq!(&bytes[..], b"nonce");
                            if busy {
                                assert!(tx.capacity() < 256);
                            }
                            break;
                        }
                        Message::Text(_) if busy => (),
                        other => panic!("unexpected frame {other:?}"),
                    }
                }
            })
            .await
            .unwrap();
            task.abort();
        }
    }
}
