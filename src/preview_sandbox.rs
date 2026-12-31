//! Loopback-only preview server for artifacts and registered workspace files.
//! The /w/ route has a separate local-only policy. The artifact route below
//! serves versioned artifact assets on `http://127.0.0.1:<port>/p/<grant>/<path>`
//! by streaming raw bytes from the active Core connection (Managed / Local / Remote,
//! including Bearer token or OAuth cookie auth) and rewriting security headers uniformly:
//! - Strict normal-mode or pure-offline CSP (hot-swappable via `AtomicBool`, no restart)
//! - Constant `connect-src 'self'` in both modes
//! - `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`
//! - `Access-Control-Allow-Origin: null` only for opaque subresources
//! - Non-intrusive 2-theme HTML bridge `<script>` injected only into `200 OK` `text/html` responses

pub mod workspace;
mod workspace_http;

use std::convert::Infallible;
use std::future::Future;
use std::net::Ipv4Addr;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use bytes::Bytes;
use futures_util::StreamExt;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Empty, Full, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::header::{
    HeaderName, HeaderValue, ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_ORIGIN, AUTHORIZATION,
    CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_SECURITY_POLICY, CONTENT_TYPE, ETAG,
    HOST, IF_MODIFIED_SINCE, IF_NONE_MATCH, IF_RANGE, LAST_MODIFIED, ORIGIN, RANGE,
    REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS,
};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::capability_registry::{
    ArtifactGrant, ArtifactGrantRegistry, AttachmentRegistry, Epoch, RootRegistry,
};
use crate::connection::ConnectionMode;
use crate::error::{AppError, AppResult};
use crate::process::dashboard::fetch_session_token;
use crate::state::{AppState, DashboardAuth};

/// Exact CSP header for normal mode (`pure_offline == false`), allowing whitelisted
/// static CDNs (including BootCDN and npmmirror) while keeping `connect-src 'self'`.
pub const CSP_NORMAL: &str = concat!("sandbox allow-scripts allow-forms; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://cdn.tailwindcss.com https://cdn.plot.ly https://cdn.bootcdn.net https://registry.npmmirror.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://cdn.bootcdn.net; font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://cdn.bootcdn.net; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self' ", env!("DESKTOP_UI_SCHEME"), ": http://", env!("DESKTOP_UI_SCHEME"), ".localhost http://localhost:* http://127.0.0.1:*");

/// Exact CSP header for pure-offline mode (`pure_offline == true`), removing every
/// external CDN origin while preserving `connect-src 'self'`.
pub const CSP_OFFLINE: &str = concat!("sandbox allow-scripts allow-forms; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self' ", env!("DESKTOP_UI_SCHEME"), ": http://", env!("DESKTOP_UI_SCHEME"), ".localhost http://localhost:* http://127.0.0.1:*");

pub const CSP_PASSIVE: &str = "default-src 'none'; object-src 'self'; img-src 'self';";
const MAX_HTML_INJECT_BYTES: usize = 32 * 1024 * 1024;
const THEME_BRIDGE_MARKER: &[u8] = b"data-hermes-theme-bridge";

/// Lightweight, non-intrusive inline script injected only into `text/html` artifact
/// responses. Reads `mode` / `theme` query parameters on load and listens for
/// `postMessage({ type: "hermes:theme", mode, theme, tokens })` to update
/// `data-theme`, `data-hermes-theme`, `color-scheme: light dark`, and
/// `--hermes-{bg,fg,surface,accent,border}` across the 2 community desktop themes.
const THEME_BRIDGE_SCRIPT: &str = r##"<script data-hermes-theme-bridge>(function(){try{var root=document.documentElement;var LIGHT={mode:"light",bg:"#f4f4f3",fg:"#171716",surface:"#ffffff",accent:"#171716",border:"#d5d5d2"};var DARK={mode:"dark",bg:"#111111",fg:"#f1f1ef",surface:"#181818",accent:"#f1f1ef",border:"#3a3a3a"};var PRESETS={"light-modern":LIGHT,"dark-modern":DARK,"light":LIGHT,"dark":DARK};var KEYS=["bg","fg","surface","accent","border"];function safeName(v){return typeof v==="string"&&/^[a-zA-Z0-9_-]{1,64}$/.test(v)?v:"";}function resolveMode(m,t){if(m==="light"||m==="dark")return m;var p=PRESETS[t];if(p)return p.mode;try{return window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}catch(_){return"light";}}function apply(mode,theme,tokens){var safeTheme=safeName(theme);var safeMode=resolveMode(mode,safeTheme);if(!safeTheme)safeTheme=safeMode==="dark"?"dark-modern":"light-modern";var preset=PRESETS[safeTheme]||PRESETS[safeMode];root.dataset.theme=safeMode;root.dataset.hermesTheme=safeTheme;root.style.colorScheme="light dark";for(var i=0;i<KEYS.length;i++){var k=KEYS[i];var v=tokens&&typeof tokens==="object"?(tokens[k]||tokens["--hermes-"+k]):"";if((typeof v!=="string"||!v)&&preset)v=preset[k];if(typeof v==="string"&&v.length>0&&v.length<=128){root.style.setProperty("--hermes-"+k,v);}}try{window.dispatchEvent(new CustomEvent("hermes:theme",{detail:{mode:safeMode,theme:safeTheme,tokens:tokens||null}}));}catch(_){}}var qs=new URLSearchParams(window.location.search);apply(qs.get("mode"),qs.get("theme"),null);window.addEventListener("message",function(ev){var d=ev&&ev.data;if(!d||typeof d!=="object"||d.type!=="hermes:theme")return;apply(d.mode,d.theme,d.tokens);});}catch(_){}})();</script>"##;

type SandboxBody = BoxBody<Bytes, std::io::Error>;

static SANDBOX_PROXY_HTTP_CLIENT: LazyLock<crate::network_proxy::GatewayClients> =
    LazyLock::new(|| {
        crate::network_proxy::GatewayClients::new(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(60))
                .redirect(reqwest::redirect::Policy::none())
        })
    });

/// Public IPC payload returned by `artifact_sandbox_info` and
/// `set_artifact_sandbox_offline`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSandboxInfo {
    pub base_url: String,
    pub pure_offline: bool,
}

/// Process-lifetime handle to the loopback artifact preview sandbox.
#[derive(Clone)]
pub struct PreviewSandboxHandle {
    port: u16,
    pure_offline: Arc<AtomicBool>,
    pub(crate) roots: Arc<Mutex<RootRegistry>>,
    pub(crate) artifacts: Arc<Mutex<ArtifactGrantRegistry>>,
    pub(crate) attachments: Arc<Mutex<AttachmentRegistry>>,
}

impl PreviewSandboxHandle {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn pure_offline(&self) -> bool {
        self.pure_offline.load(Ordering::Acquire)
    }

    pub fn set_pure_offline(&self, offline: bool) {
        self.pure_offline.store(offline, Ordering::Release);
    }

    #[cfg(test)]
    pub(crate) fn dummy_for_tests(pure_offline: bool) -> Self {
        Self {
            port: 0,
            roots: Default::default(),
            artifacts: Default::default(),
            attachments: Default::default(),
            pure_offline: Arc::new(AtomicBool::new(pure_offline)),
        }
    }

    pub fn info(&self) -> ArtifactSandboxInfo {
        ArtifactSandboxInfo {
            base_url: self.base_url(),
            pure_offline: self.pure_offline(),
        }
    }
}

/// Snapshot of the active Core upstream target used by the sandbox proxy.
#[derive(Clone)]
pub struct SandboxUpstreamTarget {
    pub api_base_url: String,
    pub auth: DashboardAuth,
    pub connection_mode: ConnectionMode,
    pub epoch: Epoch,
}

/// Upstream resolver abstraction so production resolves live `AppState` while
/// integration tests can bind directly to a `wiremock::MockServer`.
pub trait SandboxUpstream: Send + Sync + 'static {
    fn target(&self) -> Option<SandboxUpstreamTarget>;

    fn refresh_token(
        &self,
        _stale_token: Option<String>,
        _api_base_url: String,
    ) -> Pin<Box<dyn Future<Output = Option<String>> + Send>> {
        Box::pin(async { None })
    }
}

/// Static / test upstream resolver backed by a `Mutex<SandboxUpstreamTarget>`.
pub struct StaticUpstream {
    inner: Mutex<SandboxUpstreamTarget>,
}

impl StaticUpstream {
    pub fn new(api_base_url: impl Into<String>, session_token: Option<String>) -> Self {
        Self {
            inner: Mutex::new(SandboxUpstreamTarget {
                api_base_url: api_base_url.into(),
                auth: DashboardAuth::Token(session_token),
                connection_mode: ConnectionMode::Local,
                epoch: Epoch::default(),
            }),
        }
    }

    pub fn with_target(target: SandboxUpstreamTarget) -> Self {
        Self {
            inner: Mutex::new(target),
        }
    }

    pub fn set_target(&self, target: SandboxUpstreamTarget) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = target;
        }
    }
}

impl SandboxUpstream for StaticUpstream {
    fn target(&self) -> Option<SandboxUpstreamTarget> {
        self.inner.lock().ok().map(|guard| guard.clone())
    }
}

/// Production upstream resolver backed by Tauri's managed `AppState`.
struct AppStateUpstream<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> SandboxUpstream for AppStateUpstream<R> {
    fn target(&self) -> Option<SandboxUpstreamTarget> {
        let state = self.app.state::<AppState>();
        let inner = state.inner.lock().ok()?;
        Some(SandboxUpstreamTarget {
            api_base_url: inner.api_base_url.clone(),
            auth: inner.dashboard_auth(),
            connection_mode: inner.connection_mode,
            epoch: Epoch::from(&*inner),
        })
    }

    fn refresh_token(
        &self,
        stale_token: Option<String>,
        api_base_url: String,
    ) -> Pin<Box<dyn Future<Output = Option<String>> + Send>> {
        let app = self.app.clone();
        Box::pin(async move {
            let state = app.state::<AppState>();
            let mut owner = {
                let inner = state.inner.lock().ok()?;
                if inner.connection_mode != ConnectionMode::Local
                    || inner.native_gateway.is_some()
                    || inner.api_base_url != api_base_url
                    || inner.session_token != stale_token
                {
                    return None;
                }
                crate::process::ws_dialer::BackendSnapshot::capture(&inner)
            };
            let fresh_token = match std::env::var("HERMES_DESKTOP_SESSION_TOKEN")
                .ok()
                .or_else(|| std::env::var("HERMES_DASHBOARD_SESSION_TOKEN").ok())
            {
                Some(token) => Some(token),
                None => fetch_session_token(&api_base_url).await,
            };
            if fresh_token.is_none() || fresh_token == stale_token {
                return None;
            }
            owner
                .publish_token(&mut *state.inner.lock().ok()?, fresh_token.clone()?)
                .ok()?;
            fresh_token
        })
    }
}

/// Guard returned by [`start_with_upstream`] that stops the accept loop when dropped.
pub struct RunningPreviewSandbox {
    handle: PreviewSandboxHandle,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl RunningPreviewSandbox {
    /// Headless harness equivalent of authenticated native issuance.
    pub fn grant(&self, profile: &str, slug: &str, version: u64) -> AppResult<String> {
        self.handle.artifacts.lock()?.grant(
            Epoch::default(),
            &ArtifactGrant {
                profile: profile.into(),
                slug: slug.into(),
                version,
            },
        )
    }

    pub fn handle(&self) -> &PreviewSandboxHandle {
        &self.handle
    }

    pub fn info(&self) -> ArtifactSandboxInfo {
        self.handle.info()
    }

    pub fn set_pure_offline(&self, offline: bool) {
        self.handle.set_pure_offline(offline);
    }
}

impl Drop for RunningPreviewSandbox {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

/// Return the active CSP header string for the given offline flag.
pub fn content_security_policy(pure_offline: bool) -> &'static str {
    if pure_offline {
        CSP_OFFLINE
    } else {
        CSP_NORMAL
    }
}

/// Generate a cryptographically random 32-character lowercase hex nonce (128 bits).
pub fn generate_nonce() -> AppResult<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|error| AppError::Internal(format!("无法生成沙箱预览 nonce: {error}")))?;
    let mut hex = String::with_capacity(32);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

/// Synchronously bind `127.0.0.1:0` and spawn the loopback preview sandbox on
/// Tauri's async runtime. Safe to call directly inside `tauri::Builder::setup`.
pub fn start_for_app<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    initial_pure_offline: bool,
) -> AppResult<PreviewSandboxHandle> {
    let std_listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|error| {
        AppError::Internal(format!("产物预览沙箱服务无法监听本机端口: {error}"))
    })?;
    std_listener
        .set_nonblocking(true)
        .map_err(|error| AppError::Internal(format!("产物预览沙箱无法配置非阻塞监听: {error}")))?;
    let port = std_listener
        .local_addr()
        .map_err(|error| AppError::Internal(format!("无法读取产物预览沙箱端口: {error}")))?
        .port();
    let pure_offline = Arc::new(AtomicBool::new(initial_pure_offline));
    let handle = PreviewSandboxHandle {
        port,
        roots: Default::default(),
        artifacts: Default::default(),
        attachments: Default::default(),
        pure_offline,
    };

    let upstream = Arc::new(AppStateUpstream { app });
    let server_handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::from_std(std_listener) {
            Ok(listener) => listener,
            Err(error) => {
                log::error!("Artifact preview sandbox listener conversion failed: {error}");
                return;
            }
        };
        if let Err(error) = serve_loop(listener, server_handle, upstream, None).await {
            log::error!("Artifact preview sandbox server stopped: {error}");
        }
    });

    log::info!(
        "Artifact preview sandbox listening on http://127.0.0.1:{} (pure_offline={})",
        handle.port(),
        handle.pure_offline()
    );
    Ok(handle)
}

/// Start the loopback preview sandbox with a custom upstream resolver (used by
/// integration tests and headless harnesses).
pub async fn start_with_upstream<U: SandboxUpstream>(
    upstream: Arc<U>,
    initial_pure_offline: bool,
) -> AppResult<RunningPreviewSandbox> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|error| {
            AppError::Internal(format!("产物预览沙箱服务无法监听本机端口: {error}"))
        })?;
    let port = listener
        .local_addr()
        .map_err(|error| AppError::Internal(format!("无法读取产物预览沙箱端口: {error}")))?
        .port();
    let pure_offline = Arc::new(AtomicBool::new(initial_pure_offline));
    let handle = PreviewSandboxHandle {
        port,
        roots: Default::default(),
        artifacts: Default::default(),
        attachments: Default::default(),
        pure_offline,
    };

    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server_handle = handle.clone();
    tokio::spawn(async move {
        if let Err(error) = serve_loop(listener, server_handle, upstream, Some(shutdown_rx)).await {
            log::debug!("Artifact preview sandbox server ended: {error}");
        }
    });

    Ok(RunningPreviewSandbox {
        handle,
        shutdown_tx: Some(shutdown_tx),
    })
}

async fn serve_loop<U: SandboxUpstream>(
    listener: TcpListener,
    handle: PreviewSandboxHandle,
    upstream: Arc<U>,
    mut shutdown: Option<oneshot::Receiver<()>>,
) -> Result<(), AppError> {
    loop {
        let accepted = match shutdown.as_mut() {
            Some(rx) => {
                tokio::select! {
                    _ = rx => return Ok(()),
                    res = listener.accept() => res,
                }
            }
            None => listener.accept().await,
        };
        let (stream, _) = accepted
            .map_err(|error| AppError::Internal(format!("产物预览沙箱接受连接失败: {error}")))?;
        let io = TokioIo::new(stream);
        let req_handle = handle.clone();
        let req_upstream = Arc::clone(&upstream);
        tokio::spawn(async move {
            let service = service_fn(move |request| {
                let handle = req_handle.clone();
                let upstream = Arc::clone(&req_upstream);
                async move { handle_request(request, handle, upstream).await }
            });
            if let Err(error) = http1::Builder::new().serve_connection(io, service).await {
                log::debug!("Artifact preview sandbox connection ended: {error}");
            }
        });
    }
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn contains_raw_traversal_or_forbidden(raw_path: &str) -> bool {
    if raw_path.contains('\0')
        || raw_path.contains('\\')
        || raw_path.contains("..")
        || raw_path.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return true;
    }
    let lower = raw_path.to_ascii_lowercase();
    lower.contains("%00")
        || lower.contains("%5c")
        || lower.contains("%2e%2e")
        || lower.contains("%2e.")
        || lower.contains(".%2e")
}

pub(crate) fn is_safe_slug(slug: &str) -> bool {
    if slug.is_empty() || slug.len() > 128 || slug == "." || slug == ".." || slug.contains("..") {
        return false;
    }
    let mut chars = slug.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
}

// The path never chooses an upstream scope, including through legacy URLs.
fn parse_sandbox_path(raw_path: &str) -> Result<(&str, String), StatusCode> {
    let (nonce, rel) = raw_path
        .strip_prefix("/p/")
        .and_then(|p| p.split_once('/'))
        .ok_or(StatusCode::FORBIDDEN)?;
    if nonce.len() != 32
        || !nonce.bytes().all(|b| b.is_ascii_hexdigit())
        || contains_raw_traversal_or_forbidden(raw_path)
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut encoded_segments = Vec::new();
    for raw_seg in rel.split('/') {
        if raw_seg.is_empty() {
            return Err(StatusCode::FORBIDDEN);
        }
        let decoded = urlencoding::decode(raw_seg).map_err(|_| StatusCode::FORBIDDEN)?;
        if decoded.is_empty()
            || decoded == "."
            || decoded == ".."
            || decoded.contains("..")
            || decoded.contains('/')
            || decoded.contains('\\')
            || decoded.contains('\0')
            || decoded.chars().any(char::is_control)
        {
            return Err(StatusCode::FORBIDDEN);
        }
        if decoded.contains('%')
            || (encoded_segments.is_empty() && matches!(decoded.as_ref(), "prof" | "a"))
        {
            return Err(StatusCode::FORBIDDEN);
        }
        encoded_segments.push(urlencoding::encode(&decoded).into_owned());
    }
    Ok((nonce, encoded_segments.join("/")))
}

fn valid_host(value: Option<&HeaderValue>, port: u16) -> bool {
    let Some(host) = value.and_then(|v| v.to_str().ok()) else {
        return false;
    };
    host == format!("127.0.0.1:{port}")
}

/// Returns true when the Content-Type media type is `text/html`.
pub fn is_html_content_type(content_type: Option<&str>) -> bool {
    content_type
        .and_then(|ct| ct.split(';').next())
        .is_some_and(|media| media.trim().eq_ignore_ascii_case("text/html"))
}

/// Inject the non-intrusive 2-theme bridge `<script>` into an HTML document right
/// after `<head...>` (case-insensitive) or at the start of the document (after
/// any UTF-8 BOM and `<!DOCTYPE ...>` declaration).
pub fn inject_theme_bridge_html(html: &[u8]) -> Vec<u8> {
    if html
        .windows(THEME_BRIDGE_MARKER.len())
        .any(|window| window == THEME_BRIDGE_MARKER)
    {
        return html.to_vec();
    }

    let offset = find_html_injection_offset(html);
    let script_bytes = THEME_BRIDGE_SCRIPT.as_bytes();
    let mut out = Vec::with_capacity(html.len() + script_bytes.len());
    out.extend_from_slice(&html[..offset]);
    out.extend_from_slice(script_bytes);
    out.extend_from_slice(&html[offset..]);
    out
}

fn find_html_injection_offset(html: &[u8]) -> usize {
    if let Some(after_head) = find_after_head_open_tag(html) {
        return after_head;
    }

    // No <head> tag: keep UTF-8 BOM and <!DOCTYPE ...> at the very top so
    // browsers stay in standards mode.
    let mut pos = if html.starts_with(&[0xEF, 0xBB, 0xBF]) {
        3
    } else {
        0
    };
    let bom_end = pos;
    while pos < html.len() && html[pos].is_ascii_whitespace() {
        pos += 1;
    }
    if html.len().saturating_sub(pos) >= 9 && html[pos..pos + 9].eq_ignore_ascii_case(b"<!doctype")
    {
        if let Some(close_rel) = html[pos..].iter().position(|&b| b == b'>') {
            return pos + close_rel + 1;
        }
    }
    bom_end
}

fn find_after_head_open_tag(html: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i < html.len() {
        if html[i] != b'<' {
            i += 1;
            continue;
        }
        // Skip HTML comments `<!-- ... -->`.
        if html[i..].starts_with(b"<!--") {
            if let Some(end_rel) = html[i + 4..].windows(3).position(|w| w == b"-->") {
                i = i + 4 + end_rel + 3;
                continue;
            }
            return None;
        }
        // Match `<head` followed by `>`, whitespace, or `/` (never `<header>`).
        if html.len().saturating_sub(i) >= 6 && html[i..i + 5].eq_ignore_ascii_case(b"<head") {
            let next = html[i + 5];
            if next == b'>' || next.is_ascii_whitespace() || next == b'/' {
                let mut j = i + 5;
                let mut quote: Option<u8> = None;
                while j < html.len() {
                    let b = html[j];
                    if let Some(q) = quote {
                        if b == q {
                            quote = None;
                        }
                    } else if b == b'"' || b == b'\'' {
                        quote = Some(b);
                    } else if b == b'>' {
                        // Self-closing `<head/>` is not a valid container; skip it.
                        let mut k = j;
                        while k > i + 5 && html[k - 1].is_ascii_whitespace() {
                            k -= 1;
                        }
                        if k > i + 5 && html[k - 1] == b'/' {
                            i = j + 1;
                            break;
                        }
                        return Some(j + 1);
                    }
                    j += 1;
                }
                if j >= html.len() {
                    return None;
                }
                continue;
            }
        }
        i += 1;
    }
    None
}

// A desktop srcdoc inherits the main window's ban on inline scripts. The
// compiled JSX must instead execute in its own opaque, network-free document.
// Only a private channel delivers the bytes. This endpoint has no access to
// any file, profile, credential or preview grant.
const INLINE_SHELL: &str = r#"<!doctype html><meta charset="utf-8"><script>
if (parent !== window) {
  const channel = new MessageChannel();
  channel.port1.onmessage = ({data}) => {
    channel.port1.close();
    if (typeof data !== "string") return;
    document.open();
    document.write(data);
    document.close();
  };
  parent.postMessage({type:"hermes:inline-ready"}, "*", [channel.port2]);
}
</script>"#;
const INLINE_POLICY: &str = concat!(
    "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; ",
    "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; ",
    "connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ",
    env!("DESKTOP_UI_SCHEME"),
    ": http://",
    env!("DESKTOP_UI_SCHEME"),
    ".localhost"
);

fn inline_shell() -> Response<SandboxBody> {
    let mut response = sandbox_text_response(StatusCode::OK, INLINE_SHELL, true);
    let headers = response.headers_mut();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    #[cfg(not(debug_assertions))]
    let policy = HeaderValue::from_static(INLINE_POLICY);
    // Vite can fall back to another loopback port in a development build.
    #[cfg(debug_assertions)]
    let policy = format!("{INLINE_POLICY} http://localhost:* http://127.0.0.1:*")
        .parse()
        .expect("static inline preview policy");
    headers.insert(CONTENT_SECURITY_POLICY, policy);
    response
}

async fn handle_request<U: SandboxUpstream>(
    request: Request<Incoming>,
    handle: PreviewSandboxHandle,
    upstream: Arc<U>,
) -> Result<Response<SandboxBody>, Infallible> {
    if request.uri().path().starts_with("/w/") {
        return Ok(workspace_http::serve(request, handle, upstream).await);
    }
    let mut hosts = request.headers().get_all(HOST).iter();
    if !valid_host(hosts.next(), handle.port())
        || hosts.next().is_some()
        || request
            .uri()
            .authority()
            .is_some_and(|a| a.as_str() != format!("127.0.0.1:{}", handle.port()))
    {
        return Ok(rejected_response(StatusCode::FORBIDDEN, "Forbidden host"));
    }
    let reject = || rejected_response(StatusCode::FORBIDDEN, "Forbidden");
    if request.uri().path() == "/inline.html" {
        return Ok(
            if request.method() == Method::GET
                && request.uri().query().is_none()
                && !request.headers().contains_key(ORIGIN)
            {
                inline_shell()
            } else {
                reject()
            },
        );
    }
    let Ok((nonce, relative)) = parse_sandbox_path(request.uri().path()) else {
        return Ok(reject());
    };
    if request.uri().query().is_some_and(|q| {
        url::form_urlencoded::parse(q.as_bytes())
            .any(|(key, _)| !matches!(key.as_ref(), "mode" | "theme"))
    }) {
        return Ok(reject());
    }
    let Some(target) = upstream.target() else {
        return Ok(reject());
    };
    let Some(grant) = handle
        .artifacts
        .lock()
        .ok()
        .and_then(|mut r| r.resolve(target.epoch, nonce))
    else {
        return Ok(reject());
    };
    let mut origins = request.headers().get_all(ORIGIN).iter();
    let origin = origins.next();
    let opaque = origin.is_some_and(|o| o == "null");
    if origins.next().is_some()
        || origin.is_some_and(|o| !opaque && o.as_bytes() != handle.base_url().as_bytes())
    {
        return Ok(reject());
    }
    let allow_cors = opaque
        && matches!(
            request
                .headers()
                .get("sec-fetch-dest")
                .and_then(|v| v.to_str().ok()),
            Some("script" | "font" | "style" | "image" | "audio" | "video")
        );
    if opaque && !allow_cors {
        return Ok(reject());
    }
    let pure_offline = handle.pure_offline();
    let method = request.method().clone();

    if method != Method::GET && method != Method::HEAD {
        return Ok(sandbox_text_response(
            StatusCode::METHOD_NOT_ALLOWED,
            "Method Not Allowed",
            pure_offline,
        ));
    }

    if target.api_base_url.trim().is_empty() {
        return Ok(sandbox_text_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "Hermes Core 尚未就绪",
            pure_offline,
        ));
    }

    let upstream_url = format!(
        "{}/api/artifacts/{}/versions/{}/files/{}",
        target.api_base_url.trim_end_matches('/'),
        urlencoding::encode(&grant.slug),
        grant.version,
        relative
    );

    let forwarded_headers = extract_forwarded_request_headers(request.headers());
    let reqwest_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };

    let mut upstream_res = match send_upstream_request(
        &reqwest_method,
        &upstream_url,
        target.connection_mode,
        &target.auth,
        &grant.profile,
        &forwarded_headers,
    )
    .await
    {
        Ok(res) => res,
        Err(error) => {
            return Ok(sandbox_text_response(
                StatusCode::BAD_GATEWAY,
                &format!("无法连接 Hermes Core: {error}"),
                pure_offline,
            ));
        }
    };

    if let DashboardAuth::Oauth(session) = &target.auth {
        if session.take_dirty() {
            crate::oauth_session::persist_if_dirty(&target.api_base_url, session);
        }
    }

    // Retry once on 401 when the attached local dashboard rotated its session token.
    if upstream_res.status() == reqwest::StatusCode::UNAUTHORIZED
        && target.connection_mode == ConnectionMode::Local
    {
        if let DashboardAuth::Token(stale_token) = &target.auth {
            if let Some(fresh_token) = upstream
                .refresh_token(stale_token.clone(), target.api_base_url.clone())
                .await
            {
                let retry_auth = DashboardAuth::Token(Some(fresh_token));
                if let Ok(retried) = send_upstream_request(
                    &reqwest_method,
                    &upstream_url,
                    target.connection_mode,
                    &retry_auth,
                    &grant.profile,
                    &forwarded_headers,
                )
                .await
                {
                    upstream_res = retried;
                }
            }
        }
    }

    let status = StatusCode::from_u16(upstream_res.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let upstream_headers = upstream_res.headers().clone();
    let content_type = upstream_headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if method == Method::HEAD {
        let mut response = sandbox_empty_response(status, pure_offline);
        copy_safe_metadata_headers(&upstream_headers, response.headers_mut(), true);
        apply_sandbox_security_headers(response.headers_mut(), pure_offline, allow_cors);
        return Ok(response);
    }

    let should_inject_html =
        status == StatusCode::OK && is_html_content_type(content_type.as_deref());

    if should_inject_html {
        let html_bytes = match collect_bounded_bytes(upstream_res, MAX_HTML_INJECT_BYTES).await {
            Ok(bytes) => bytes,
            Err(CollectBytesError::TooLarge) => {
                return Ok(sandbox_text_response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "HTML artifact exceeds maximum preview size",
                    pure_offline,
                ));
            }
            Err(CollectBytesError::Upstream(err)) => {
                return Ok(sandbox_text_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("读取产物内容失败: {err}"),
                    pure_offline,
                ));
            }
        };
        let injected = inject_theme_bridge_html(&html_bytes);
        let len = injected.len();
        let body: SandboxBody = Full::new(Bytes::from(injected))
            .map_err(|never| match never {})
            .boxed();
        let mut response = Response::new(body);
        *response.status_mut() = status;
        copy_safe_metadata_headers(&upstream_headers, response.headers_mut(), false);
        if let Ok(val) = HeaderValue::from_str(&len.to_string()) {
            response.headers_mut().insert(CONTENT_LENGTH, val);
        }
        apply_sandbox_security_headers(response.headers_mut(), pure_offline, allow_cors);
        return Ok(response);
    }

    // Non-HTML (or non-200/206 Range responses): stream bytes verbatim with zero modification.
    let stream = upstream_res
        .bytes_stream()
        .map(|chunk| chunk.map(Frame::data).map_err(std::io::Error::other));
    let body: SandboxBody = BodyExt::boxed(StreamBody::new(stream));
    let mut response = Response::new(body);
    *response.status_mut() = status;
    copy_safe_metadata_headers(&upstream_headers, response.headers_mut(), true);
    apply_sandbox_security_headers(response.headers_mut(), pure_offline, allow_cors);
    Ok(response)
}

enum CollectBytesError {
    TooLarge,
    Upstream(reqwest::Error),
}

async fn collect_bounded_bytes(
    res: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, CollectBytesError> {
    if let Some(content_len) = res.content_length() {
        if content_len > limit as u64 {
            return Err(CollectBytesError::TooLarge);
        }
    }
    let mut out = Vec::new();
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(CollectBytesError::Upstream)?;
        if out.len().saturating_add(chunk.len()) > limit {
            return Err(CollectBytesError::TooLarge);
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

fn extract_forwarded_request_headers(headers: &hyper::HeaderMap) -> Vec<(HeaderName, HeaderValue)> {
    let mut forwarded = Vec::new();
    for name in [RANGE, IF_RANGE, IF_NONE_MATCH, IF_MODIFIED_SINCE] {
        if let Some(value) = headers.get(&name) {
            forwarded.push((name, value.clone()));
        }
    }
    forwarded
}

async fn send_upstream_request(
    method: &reqwest::Method,
    url: &str,
    mode: ConnectionMode,
    auth: &DashboardAuth,
    profile: &str,
    forwarded_headers: &[(HeaderName, HeaderValue)],
) -> Result<reqwest::Response, String> {
    let mut builder = match auth {
        DashboardAuth::Unavailable => return Err("内核尚未就绪".into()),
        DashboardAuth::Token(_) | DashboardAuth::NativeGateway(_) => {
            let client =
                if mode == ConnectionMode::Remote && matches!(auth, DashboardAuth::Token(_)) {
                    SANDBOX_PROXY_HTTP_CLIENT.for_url(url)
                } else {
                    &SANDBOX_PROXY_HTTP_CLIENT.direct
                };
            client.request(method.clone(), url)
        }
        DashboardAuth::Oauth(session) => session.client().request(method.clone(), url),
    };
    match auth {
        DashboardAuth::Token(Some(token)) => {
            builder = builder
                .header(AUTHORIZATION.as_str(), format!("Bearer {token}"))
                .header("x-hermes-session-token", token);
        }
        DashboardAuth::NativeGateway(native) => {
            let ticket = native
                .mint_ticket(
                    crate::process::gateway_control::GatewayTicketPurpose::NativeHttp,
                    Some(profile),
                    Duration::from_secs(5),
                )
                .await
                .map_err(|err| err.to_string())?;
            builder = builder.header("x-hermes-gateway-ticket", ticket);
        }
        DashboardAuth::Unavailable | DashboardAuth::Token(None) | DashboardAuth::Oauth(_) => {}
    }
    builder = builder.query(&[("profile", profile)]);
    for (name, value) in forwarded_headers {
        builder = builder.header(name.as_str(), value.as_bytes());
    }
    builder.send().await.map_err(|err| err.to_string())
}

fn copy_safe_metadata_headers(
    upstream: &reqwest::header::HeaderMap,
    dest: &mut hyper::HeaderMap,
    include_content_length: bool,
) {
    let content_type = upstream
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| HeaderValue::from_str(s).ok())
        .unwrap_or_else(|| HeaderValue::from_static("application/octet-stream"));
    dest.insert(CONTENT_TYPE, content_type);

    for name in [ACCEPT_RANGES, CONTENT_RANGE, ETAG, LAST_MODIFIED] {
        if let Some(value) = upstream.get(&name) {
            if let Ok(val) = HeaderValue::from_bytes(value.as_bytes()) {
                dest.insert(name, val);
            }
        }
    }
    if include_content_length {
        if let Some(value) = upstream.get(CONTENT_LENGTH) {
            if let Ok(val) = HeaderValue::from_bytes(value.as_bytes()) {
                dest.insert(CONTENT_LENGTH, val);
            }
        }
    }
}

fn apply_sandbox_security_headers(
    headers: &mut hyper::HeaderMap,
    pure_offline: bool,
    allow_cors: bool,
) {
    let mime = headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let policy =
        if mime == "application/pdf" || (mime.starts_with("image/") && mime != "image/svg+xml") {
            CSP_PASSIVE
        } else {
            content_security_policy(pure_offline)
        };
    headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(policy));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if allow_cors {
        headers.insert(
            ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("null"),
        );
    }
}

fn rejected_response(status: StatusCode, message: &str) -> Response<SandboxBody> {
    let body: SandboxBody = Full::new(Bytes::from(message.to_string()))
        .map_err(|never| match never {})
        .boxed();
    let mut response = Response::new(body);
    *response.status_mut() = status;
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response
        .headers_mut()
        .insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
        .headers_mut()
        .insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn sandbox_empty_response(status: StatusCode, pure_offline: bool) -> Response<SandboxBody> {
    let body: SandboxBody = Empty::new().map_err(|never| match never {}).boxed();
    let mut response = Response::new(body);
    *response.status_mut() = status;
    apply_sandbox_security_headers(response.headers_mut(), pure_offline, false);
    response
}

fn sandbox_text_response(
    status: StatusCode,
    message: &str,
    pure_offline: bool,
) -> Response<SandboxBody> {
    let body: SandboxBody = Full::new(Bytes::from(message.to_string()))
        .map_err(|never| match never {})
        .boxed();
    let mut response = Response::new(body);
    *response.status_mut() = status;
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    apply_sandbox_security_headers(response.headers_mut(), pure_offline, false);
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn nonce_is_32_lowercase_hex_and_unique() {
        let a = generate_nonce().unwrap();
        let b = generate_nonce().unwrap();
        assert_eq!(a.len(), 32);
        assert_eq!(b.len(), 32);
        assert!(a.bytes().all(|ch| matches!(ch, b'0'..=b'9' | b'a'..=b'f')));
        assert_ne!(a, b);
    }

    #[test]
    fn parse_sandbox_path_accepts_valid_routes() {
        let nonce = "0123456789abcdef0123456789abcdef";
        let (key, rel) = parse_sandbox_path(
            "/p/0123456789abcdef0123456789abcdef/charts/%E6%8A%A5%E5%91%8A%201.html",
        )
        .unwrap();
        assert_eq!(key, nonce);
        assert_eq!(rel, "charts/%E6%8A%A5%E5%91%8A%201.html");
    }

    #[test]
    fn parse_sandbox_path_rejects_bad_nonce_and_traversal() {
        for bad in [
            "/",
            "/index.html",
            "/p/wrongnonce0000000000000000000000/index.html",
            "/p/0123456789abcdef0123456789abcdef/../secret.txt",
            "/p/0123456789abcdef0123456789abcdef/sub/../../secret.txt",
            "/p/0123456789abcdef0123456789abcdef/%2e%2e/secret.txt",
            "/p/0123456789abcdef0123456789abcdef/%2E%2E%2Fsecret.txt",
            "/p/0123456789abcdef0123456789abcdef/a\\b.txt",
            "/p/0123456789abcdef0123456789abcdef/a%5cb.txt",
            "/p/0123456789abcdef0123456789abcdef/a%00b.txt",
            "/p/0123456789abcdef0123456789abcdef/./index.html",
            "/p/0123456789abcdef0123456789abcdef/sub//index.html",
            "/p/0123456789abcdef0123456789abcdef/a/../v/1/index.html",
            "/p/0123456789abcdef0123456789abcdef/a/bad%2fslug/v/1/index.html",
        ] {
            assert_eq!(
                parse_sandbox_path(bad),
                Err(StatusCode::FORBIDDEN),
                "expected 403 for {bad}"
            );
        }
    }

    #[test]
    fn csp_matches_normal_and_offline_modes() {
        let normal = content_security_policy(false);
        assert!(normal.contains("default-src 'none'"));
        assert!(normal.contains("https://cdn.bootcdn.net"));
        assert!(normal.contains("https://registry.npmmirror.com"));
        assert!(normal.contains("https://cdn.jsdelivr.net"));
        assert!(normal.contains("connect-src 'self'"));
        assert!(normal.contains("img-src 'self' data: blob:"));
        assert!(normal.contains("frame-ancestors 'self' hermesui:"));

        let offline = content_security_policy(true);
        assert!(offline.contains("default-src 'none'"));
        assert!(offline.contains("script-src 'self' 'unsafe-inline' 'unsafe-eval';"));
        assert!(offline.contains("style-src 'self' 'unsafe-inline';"));
        assert!(offline.contains("font-src 'self' data:;"));
        assert!(offline.contains("connect-src 'self'"));
        assert!(!offline.contains("https://"));
    }

    #[test]
    fn html_injection_inserts_after_head_and_handles_edge_cases() {
        let full = b"<!DOCTYPE html><html><head><title>Demo</title></head><body>Hi</body></html>";
        let injected = String::from_utf8(inject_theme_bridge_html(full)).unwrap();
        assert!(
            injected.starts_with("<!DOCTYPE html><html><head><script data-hermes-theme-bridge>")
        );
        assert!(injected.contains("</script><title>Demo</title>"));
        assert!(injected.contains("hermes:theme"));
        assert!(injected.contains("light-modern"));
        assert!(injected.contains("dark-modern"));

        // Must not double-inject.
        assert_eq!(
            inject_theme_bridge_html(injected.as_bytes()),
            injected.as_bytes()
        );

        // Must skip commented <head> and not confuse <header> with <head>.
        let tricky = b"<!--<head>--><header>Top</header><HEAD data-x=\"a>b\"><meta charset=\"utf-8\"></head>";
        let tricky_out = String::from_utf8(inject_theme_bridge_html(tricky)).unwrap();
        assert!(tricky_out.contains("<HEAD data-x=\"a>b\"><script data-hermes-theme-bridge>"));

        // Fragment without <head> injects right after DOCTYPE or at beginning.
        let no_head = b"<!doctype html><body>Only body</body>";
        let no_head_out = String::from_utf8(inject_theme_bridge_html(no_head)).unwrap();
        assert!(no_head_out.starts_with("<!doctype html><script data-hermes-theme-bridge>"));

        let fragment = b"<header>Banner</header><main>Hi</main>";
        let frag_out = String::from_utf8(inject_theme_bridge_html(fragment)).unwrap();
        assert!(frag_out.starts_with("<script data-hermes-theme-bridge>"));
        assert!(frag_out.ends_with("<header>Banner</header><main>Hi</main>"));
    }

    #[test]
    fn html_content_type_detection_is_strict() {
        assert!(is_html_content_type(Some("text/html")));
        assert!(is_html_content_type(Some("text/html; charset=utf-8")));
        assert!(is_html_content_type(Some("TEXT/HTML; charset=UTF-8")));
        assert!(!is_html_content_type(Some("image/png")));
        assert!(!is_html_content_type(Some("image/svg+xml")));
        assert!(!is_html_content_type(Some("application/pdf")));
        assert!(!is_html_content_type(Some("text/plain; charset=utf-8")));
        assert!(!is_html_content_type(None));
    }
}

#[cfg(test)]
mod h310_regressions {
    use super::*;
    #[test]
    fn inline_ancestors_follow_build_mode() {
        assert!(!INLINE_POLICY.contains("http://localhost:"));
        assert!(!INLINE_POLICY.contains("127.0.0.1:"));
        let response = inline_shell();
        let policy = response.headers()[CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        let ancestors = policy.split_once("frame-ancestors ").unwrap().1;
        for origin in ["http://localhost:*", "http://127.0.0.1:*"] {
            assert_eq!(
                ancestors.split_whitespace().any(|item| item == origin),
                cfg!(debug_assertions)
            );
        }
        assert!(!ancestors.contains(":9545"));
        assert!(ancestors.contains(env!("DESKTOP_UI_SCHEME")));
    }

    #[test]
    fn synchronous_start_binds_before_returning() {
        let app = tauri::test::mock_app();
        app.manage(AppState::new());
        let start = std::time::Instant::now();
        let handle = start_for_app(app.handle().clone(), true).unwrap();
        let elapsed = start.elapsed();
        assert_ne!(handle.port(), 0);
        assert!(std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, handle.port())).is_err());
        println!("Synchronous preview bind and dispatch: {elapsed:?}");
    }

    #[tokio::test]
    async fn oauth_requests_use_the_granted_profile() {
        use crate::oauth_session::{OauthSession, PersistedCookie};
        use wiremock::{
            matchers::{header, path, query_param},
            Mock, MockServer, ResponseTemplate,
        };
        let core = MockServer::start().await;
        let session = OauthSession::new(&core.uri()).unwrap();
        session.import_cookies(&[PersistedCookie {
            name: "hermes_session_at".into(),
            value: "fixture".into(),
            expires_at_ms: None,
        }]);
        Mock::given(path("/api/artifacts/page/versions/2/files/index.html"))
            .and(query_param("profile", "owner"))
            .and(header("cookie", "hermes_session_at=fixture"))
            .respond_with(ResponseTemplate::new(200).insert_header("content-type", "text/html"))
            .expect(1)
            .mount(&core)
            .await;
        let upstream = Arc::new(StaticUpstream::with_target(SandboxUpstreamTarget {
            api_base_url: core.uri(),
            auth: DashboardAuth::Oauth(Arc::new(session)),
            connection_mode: ConnectionMode::Remote,
            epoch: Epoch::default(),
        }));
        let server = start_with_upstream(upstream.clone(), false).await.unwrap();
        let url = format!(
            "{}/p/{}/index.html",
            server.info().base_url,
            server.grant("owner", "page", 2).unwrap()
        );
        assert_eq!(reqwest::get(&url).await.unwrap().status(), 200);
        let mut changed = upstream.target().unwrap();
        changed.epoch = Epoch(2, 3);
        upstream.set_target(changed);
        assert_eq!(reqwest::get(&url).await.unwrap().status(), 403);
    }

    #[test]
    fn exact_host() {
        assert!(!valid_host(
            Some(&HeaderValue::from_static("localhost:1234")),
            1234
        ));
    }

    #[test]
    fn no_wildcard_cors() {
        let mut headers = hyper::HeaderMap::new();
        apply_sandbox_security_headers(&mut headers, false, true);
        assert_ne!(headers.get(ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), "*");
    }

    #[test]
    fn mime_policies() {
        for mime in ["text/html", "image/svg+xml", "application/pdf", "image/png"] {
            let mut headers = hyper::HeaderMap::new();
            headers.insert(CONTENT_TYPE, HeaderValue::from_static(mime));
            apply_sandbox_security_headers(&mut headers, false, false);
            let csp = headers[CONTENT_SECURITY_POLICY].to_str().unwrap();
            if matches!(mime, "text/html" | "image/svg+xml") {
                assert!(csp.contains("sandbox allow-scripts allow-forms;"));
            } else {
                assert!(!csp.contains("script-src"));
                assert!(csp.contains("object-src 'self'"));
            }
        }
    }
    #[tokio::test]
    async fn cannot_change_artifact_or_profile() {
        let core = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .respond_with(wiremock::ResponseTemplate::new(200))
            .mount(&core)
            .await;
        let upstream = Arc::new(StaticUpstream::new(core.uri(), Some("test".into())));
        let sandbox = start_with_upstream(upstream.clone(), false).await.unwrap();
        let info = sandbox.info();
        let key = sandbox.grant("alpha", "demo", 1).unwrap();
        let base = format!("{}/p/{key}", info.base_url);
        let allowed = reqwest::get(format!("{base}/index.html")).await.unwrap();
        assert_eq!(allowed.status(), 200);
        let requests = core.received_requests().await.unwrap();
        assert_eq!(requests[0].url.query(), Some("profile=alpha"));
        assert_eq!(
            requests[0].url.path(),
            "/api/artifacts/demo/versions/1/files/index.html"
        );
        for origin in ["https://example.org", "null"] {
            let res = reqwest::Client::new()
                .get(format!("{base}/index.html"))
                .header("Origin", origin)
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), 403);
        }
        for path in [
            "a/other/v/1/index.html",
            "a/demo/v/2/index.html",
            "prof/other/index.html",
            "index.html?profile=other",
        ] {
            let res = reqwest::get(format!("{base}/{path}")).await.unwrap();
            assert!(matches!(res.status().as_u16(), 403 | 404));
        }
        assert_eq!(core.received_requests().await.unwrap().len(), 1);
    }
}
