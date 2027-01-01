//! Local Gateway control-socket ticket client, persistent CLI ticket bridge,
//! and strictly read-only Gateway discovery.
//!
//! Mirrors Core's native gateway control/ticket protocol (`hermes_cli/gateway_runtime_tickets.py`,
//! `hermes_cli/gateway_runtime_cli.py`, and `hermes_cli/dashboard_auth/native_http.py`):
//! - On POSIX, mints single-use tickets directly over `<control_home>/gateway.sock`
//!   (or validated `<control_home>/gateway.sock.path` fallback) with strict lstat,
//!   UID, mode, and 64 KiB NDJSON bounds.
//! - Windows uses a verified local Named Pipe. Only the POSIX group-writable fallback
//!   maintains a persistent `hermes gateway tickets --serve` child bridge with
//!   bounded line I/O and clean teardown on drop.
//! - Provides strictly read-only discovery via `hermes gateway attach --json`
//!   (never passing `--start` or `--recover`).

#[cfg(not(windows))]
mod interactive;

use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

/// Protocol version spoken by Core's control socket and `gateway tickets`.
pub const GATEWAY_RUNTIME_PROTOCOL: u32 = 1;
/// Required capability advertised by canonical session-authority gateways.
pub const SESSION_AUTHORITY_CAPABILITY: &str = "session-authority-v1";
/// Maximum NDJSON line size accepted from control sockets and CLI bridges (64 KiB).
pub const MAX_CONTROL_LINE_BYTES: usize = 64 * 1024;
/// Maximum stderr diagnostic bytes captured from discovery/probe children.
const MAX_STDERR_BYTES: usize = 4 * 1024;
/// Drain reason for a graceful restart's after-turn wait that remains attachable.
const RESTART_WAIT_REASON: &str = "restart_wait";

/// Every ticket purpose required from a canonical gateway (`gateway/runtime_bootstrap.py`).
pub const REQUIRED_TICKET_PURPOSES: &[&str] = &[
    "interactive",
    "native-http",
    "native-profile-create",
    "native-profile-registry",
];

/// Minimum Core `managed_lifecycle_revision` required to run Desktop's unified
/// Managed Gateway (`--profile default gateway run`).
pub const MIN_MANAGED_LIFECYCLE_REVISION: u32 = 1;

/// Core capabilities required in `gateway tickets --probe` before Desktop enables
/// unified Managed Gateway (Core P-201 host-state isolation + P-203 Kanban freeze) (#6).
pub const REQUIRED_MANAGED_CAPABILITIES: &[&str] =
    &["host_state_isolation_v1", "kanban_dispatch_freeze_v1"];

/// Core capability advertised once P-204 CN Basic-Auth Webapp is available (#6).
pub const WEBAPP_BASIC_AUTH_CAPABILITY: &str = "webapp_basic_auth_v1";

/// `/api/profiles/<suffix>` collection routes by HTTP method.
/// Mirror of Core's `hermes_cli/dashboard_auth/native_http.py::PROFILE_COLLECTION_ROUTES`.
const PROFILE_COLLECTION_ROUTES: &[(&str, &[&str])] = &[
    ("active", &["GET", "POST"]),
    ("import", &["POST"]),
    ("projects/tree", &["GET"]),
    ("sessions", &["GET"]),
    ("sessions/pull-requests", &["POST"]),
    ("sessions/sidebar", &["GET"]),
];

/// Wire-compatible endpoint descriptor emitted by Core's gateway runtime.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GatewayEndpoint {
    pub profile_id: String,
    pub instance_id: String,
    #[serde(default)]
    pub authority_epoch: u64,
    pub runtime_protocol: u32,
    pub api_origin: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub supervisor: String,
    #[serde(default)]
    pub control_home: Option<String>,
    #[serde(default)]
    pub code_sha: Option<String>,
    #[serde(default)]
    pub transport: Option<String>,
}

impl GatewayEndpoint {
    /// True when this endpoint describes a gateway on this local machine.
    pub fn is_local(&self) -> bool {
        self.transport.is_none()
    }

    /// Control home whose socket answers for this endpoint (multiplexer root for
    /// served secondaries, or `profile_id` when self-hosted).
    pub fn effective_control_home(&self) -> &str {
        self.control_home
            .as_deref()
            .filter(|value| !value.is_empty())
            .unwrap_or(&self.profile_id)
    }

    /// Validate that this endpoint is a local, bare-origin loopback gateway
    /// speaking runtime protocol v1 with `session-authority-v1`.
    pub fn validate_local(&self) -> Result<(), GatewayControlError> {
        if !self.is_local() {
            return Err(GatewayControlError::InvalidEndpoint(
                "gateway endpoint is not local".to_string(),
            ));
        }
        if self.runtime_protocol != GATEWAY_RUNTIME_PROTOCOL {
            return Err(GatewayControlError::InvalidEndpoint(format!(
                "unsupported gateway runtime_protocol: {}",
                self.runtime_protocol
            )));
        }
        if self.instance_id.trim().is_empty() || self.profile_id.trim().is_empty() {
            return Err(GatewayControlError::InvalidEndpoint(
                "gateway endpoint missing instance_id or profile_id".to_string(),
            ));
        }
        if !self
            .capabilities
            .iter()
            .any(|cap| cap == SESSION_AUTHORITY_CAPABILITY)
        {
            return Err(GatewayControlError::InvalidEndpoint(format!(
                "gateway endpoint missing required capability {SESSION_AUTHORITY_CAPABILITY}"
            )));
        }
        validate_loopback_bare_origin(&self.api_origin)
    }
}

/// Ticket purposes minted for local or bridged gateway requests.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GatewayTicketPurpose {
    Interactive,
    NativeHttp,
    NativeProfileCreate,
    NativeProfileRegistry,
}

impl GatewayTicketPurpose {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Interactive => "interactive",
            Self::NativeHttp => "native-http",
            Self::NativeProfileCreate => "native-profile-create",
            Self::NativeProfileRegistry => "native-profile-registry",
        }
    }

    /// Interactive desktop WebSockets request `scope: "host"` so one connection
    /// can select every profile the gateway serves.
    pub const fn scope(self) -> Option<&'static str> {
        match self {
            Self::Interactive => Some("host"),
            Self::NativeHttp | Self::NativeProfileCreate | Self::NativeProfileRegistry => None,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum GatewayControlError {
    #[error("{0}")]
    RefusedOwner(#[from] super::gateway_control_windows::RefusedOwner),
    #[error("本地服务的连接信息无效，请重启内核")]
    InvalidEndpoint(String),
    #[error("无法连接到指定档案，请检查档案名称")]
    InvalidRoute(String),
    #[error("本地服务目录的路径或权限不安全，请检查数据目录")]
    UnsafeControlPath(String),
    #[error("档案目录允许同组用户写入，请使用内置内核连接")]
    GroupWritableHome(Vec<PathBuf>),
    #[error("未找到本地服务，请确认内核已启动")]
    ControlSocketMissing(String),
    #[error("本地服务已发生变化，请重新连接")]
    StaleOwner(String),
    #[error("本地服务响应异常，请检查内核版本")]
    Protocol(String),
    #[error("本地服务响应超时，请稍后重试")]
    Timeout(String),
    #[error("无法与本地服务通信，请检查内核状态")]
    Io(String),
    #[error("本地服务命令执行失败，请检查内核是否安装完整")]
    ProcessFailed(String),
    #[error("无法启动本地服务命令，请检查文件权限")]
    Spawn(#[source] std::io::Error),
    #[error("本地服务拒绝了连接请求，请重新连接")]
    TicketRefused { code: String, message: String },
}

impl GatewayControlError {
    pub(crate) fn peer_io(error: std::io::Error) -> Self {
        use std::io::ErrorKind::{BrokenPipe, ConnectionAborted, ConnectionReset, UnexpectedEof};
        if matches!(
            error.kind(),
            BrokenPipe | ConnectionAborted | ConnectionReset | UnexpectedEof
        ) {
            Self::Io("gateway closed the control connection".into())
        } else {
            Self::Io(error.to_string())
        }
    }

    /// True when the cached gateway owner is gone or out-of-sync and a single
    /// re-discovery may recover. Unsafe filesystem permissions are never stale.
    pub fn is_stale_error(&self) -> bool {
        matches!(
            self,
            Self::ControlSocketMissing(_) | Self::StaleOwner(_) | Self::Timeout(_)
        )
    }
}

/// Validate `origin` is a bare `http` or `https` loopback origin (`127.0.0.1` or
/// `[::1]`) with an explicit port and no credentials, path, query, or fragment.
pub fn validate_loopback_bare_origin(origin: &str) -> Result<(), GatewayControlError> {
    let parsed = url::Url::parse(origin).map_err(|error| {
        GatewayControlError::InvalidEndpoint(format!("invalid api_origin URL: {error}"))
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(GatewayControlError::InvalidEndpoint(format!(
            "unsupported api_origin scheme: {}",
            parsed.scheme()
        )));
    }
    let host_ok = match parsed.host() {
        Some(url::Host::Ipv4(v4)) => {
            IpAddr::V4(v4).is_loopback() && v4 == std::net::Ipv4Addr::LOCALHOST
        }
        Some(url::Host::Ipv6(v6)) => v6 == std::net::Ipv6Addr::LOCALHOST,
        _ => false,
    };
    if !host_ok {
        return Err(GatewayControlError::InvalidEndpoint(format!(
            "api_origin must be 127.0.0.1 or [::1]: {origin}"
        )));
    }
    if parsed.port().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(GatewayControlError::InvalidEndpoint(format!(
            "api_origin must be a bare loopback origin with explicit port: {origin}"
        )));
    }
    Ok(())
}

/// Parse a relative `/api/...` path or full URL into a `url::Url` for uniform
/// path/query inspection.
fn parse_route_url(path_or_url: &str) -> Option<url::Url> {
    if path_or_url.starts_with("http://") || path_or_url.starts_with("https://") {
        url::Url::parse(path_or_url).ok()
    } else if path_or_url.starts_with('/') {
        url::Url::parse(&format!("http://127.0.0.1{path_or_url}")).ok()
    } else {
        url::Url::parse(&format!("http://127.0.0.1/{path_or_url}")).ok()
    }
}

/// The `/api/profiles/` suffix of `pathname` (trailing slashes dropped), or `""`.
pub fn profile_route_suffix(pathname: &str) -> &str {
    let trimmed = pathname.trim_end_matches('/');
    trimmed.strip_prefix("/api/profiles/").unwrap_or("")
}

/// The `/api/profiles/<suffix>` collection route served by `(method, pathname)`,
/// or `None` when the path addresses a named profile (including profiles literally
/// named `active`, `import`, or `sessions` under non-collection methods).
pub fn profile_collection_route<'a>(pathname: &'a str, method: Option<&str>) -> Option<&'a str> {
    let suffix = profile_route_suffix(pathname);
    if suffix.is_empty() {
        return None;
    }
    let methods = PROFILE_COLLECTION_ROUTES
        .iter()
        .find_map(|(name, methods)| (*name == suffix).then_some(*methods))?;
    match method {
        None => Some(suffix),
        Some(verb) => {
            let upper = verb.to_ascii_uppercase();
            methods
                .iter()
                .any(|allowed| *allowed == upper)
                .then_some(suffix)
        }
    }
}

/// Classify the native HTTP ticket purpose needed for `(path_or_url, method)`.
pub fn native_grant_purpose(path_or_url: &str, method: &str) -> GatewayTicketPurpose {
    let verb = method.to_ascii_uppercase();
    let pathname = parse_route_url(path_or_url)
        .map(|u| u.path().trim_end_matches('/').to_string())
        .unwrap_or_else(|| {
            path_or_url
                .split(['?', '#'])
                .next()
                .unwrap_or(path_or_url)
                .trim_end_matches('/')
                .to_string()
        });

    if verb == "POST" && pathname == "/api/profiles" {
        return GatewayTicketPurpose::NativeProfileCreate;
    }
    let suffix = profile_route_suffix(&pathname);
    if matches!(verb.as_str(), "PATCH" | "DELETE")
        && !suffix.is_empty()
        && !suffix.contains('/')
        && profile_collection_route(&pathname, Some(&verb)).is_none()
    {
        return GatewayTicketPurpose::NativeProfileRegistry;
    }
    GatewayTicketPurpose::NativeHttp
}

/// Extract the profile selector carried by `path_or_url` (method-aware).
pub fn scoped_profile_of(path_or_url: &str, method: Option<&str>) -> Option<String> {
    let parsed = parse_route_url(path_or_url)?;
    let pathname = parsed.path().to_string();
    let collection = profile_collection_route(&pathname, method);

    if collection == Some("sessions/sidebar") {
        return parsed
            .query_pairs()
            .find(|(key, _)| key == "recents_profile")
            .map(|(_, value)| value.into_owned());
    }

    let suffix = profile_route_suffix(&pathname);
    let first_segment = suffix.split('/').next().unwrap_or("");
    if !first_segment.is_empty() && collection.is_none() {
        return urlencoding::decode(first_segment)
            .ok()
            .map(|s| s.into_owned());
    }

    parsed
        .query_pairs()
        .find(|(key, _)| key == "profile")
        .map(|(_, value)| value.into_owned())
}

/// True when `name` matches Core's valid profile identifier syntax (`^[A-Za-z0-9][A-Za-z0-9._-]*$`).
pub fn is_valid_profile_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Returns `true` for host-level routes where ambient `X-Hermes-Profile` must
/// not synthesize a sibling-profile query selector or native ticket target.
pub fn is_host_level_route(path_or_url: &str, _method: Option<&str>) -> bool {
    let raw = parse_route_url(path_or_url).map(|u| u.path().to_string());
    let fallback = path_or_url.split(['?', '#']).next().unwrap_or(path_or_url);
    let path = raw.as_deref().unwrap_or(fallback).trim_end_matches('/');
    const TREES: &[&str] = &[
        "/api/profiles",
        "/api/webapp-access",
        "/api/gateway",
        "/api/gateway-connections",
        "/api/network-proxy",
        "/api/network/proxy",
    ];
    const EXACT: &[&str] = &[
        "/api/shutdown",
        "/api/hermes/update",
        "/api/config/schema",
        "/api/config/defaults",
        "/api/plugins/kanban/dispatch/freeze",
        "/api/plugins/kanban/dispatch/unfreeze",
    ];
    path.starts_with("/api/webapp/")
        || EXACT.contains(&path)
        || TREES
            .iter()
            .any(|p| path == *p || path.strip_prefix(p).is_some_and(|r| r.starts_with('/')))
}

/// Resolve the target profile name for a native REST grant from the URL, JSON
/// body, or (when neither specifies `profile` on a profile-scoped route) the
/// `X-Hermes-Profile` request header.
///
/// Returns `(target_profile, from_header)` where `from_header == true` tells
/// the proxy to also append `?profile=<name>` to the forwarded URL so Core's
/// FastAPI route handler scopes to the same profile as the minted ticket.
pub fn native_grant_profile_with_headers(
    path_or_url: &str,
    body: Option<&serde_json::Value>,
    method: Option<&str>,
    headers: Option<&std::collections::HashMap<String, String>>,
) -> Result<(Option<String>, bool), GatewayControlError> {
    let explicit_url = scoped_profile_of(path_or_url, method);
    let explicit = native_grant_profile(path_or_url, body, method)?;
    if explicit.is_some() || explicit_url.is_some() {
        return Ok((explicit, false));
    }
    if is_host_level_route(path_or_url, method) {
        return Ok((None, false));
    }
    let header_profile = headers.and_then(|map| {
        map.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("x-hermes-profile"))
            .map(|(_, v)| v.trim())
            .filter(|v| !v.is_empty())
    });
    let Some(profile) = header_profile else {
        return Ok((None, false));
    };
    if !is_valid_profile_name(profile) {
        return Err(GatewayControlError::InvalidRoute(format!(
            "invalid X-Hermes-Profile selector: {profile}"
        )));
    }
    Ok((Some(profile.to_string()), true))
}

/// Append `?profile=<profile>` (or `&profile=<profile>`) before any `#fragment`.
pub fn append_profile_query(path: &str, profile: &str) -> String {
    let (without_frag, frag) = match path.find('#') {
        Some(idx) => (&path[..idx], Some(&path[idx..])),
        None => (path, None),
    };
    let sep = if without_frag.contains('?') { '&' } else { '?' };
    let encoded = urlencoding::encode(profile);
    match frag {
        Some(f) => format!("{without_frag}{sep}profile={encoded}{f}"),
        None => format!("{without_frag}{sep}profile={encoded}"),
    }
}

/// Resolve the target profile name for a native REST grant from the URL or JSON
/// body's `profile` field. Returns `Ok(None)` when no explicit sibling profile
/// is selected (meaning the gateway's own profile).
pub fn native_grant_profile(
    path_or_url: &str,
    body: Option<&serde_json::Value>,
    method: Option<&str>,
) -> Result<Option<String>, GatewayControlError> {
    let raw = scoped_profile_of(path_or_url, method)
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            body.and_then(|value| value.as_object())
                .and_then(|obj| obj.get("profile"))
                .and_then(|value| value.as_str())
                .map(str::to_string)
        });
    let Some(profile) = raw else {
        return Ok(None);
    };
    let trimmed = profile.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !is_valid_profile_name(trimmed) {
        return Err(GatewayControlError::InvalidRoute(format!(
            "invalid profile selector: {trimmed}"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

/// Compute the routed `GatewayEndpoint` for a sibling profile served by the
/// same local multiplexed gateway.
pub fn routed_gateway_endpoint(
    endpoint: &GatewayEndpoint,
    profile: Option<&str>,
) -> Result<GatewayEndpoint, GatewayControlError> {
    if !endpoint.is_local() {
        return Err(GatewayControlError::InvalidEndpoint(
            "cannot route profile on non-local gateway endpoint".to_string(),
        ));
    }
    let Some(profile) = profile.map(str::trim).filter(|p| !p.is_empty()) else {
        return Ok(endpoint.clone());
    };
    if !is_valid_profile_name(profile) {
        return Err(GatewayControlError::InvalidRoute(format!(
            "invalid profile name: {profile}"
        )));
    }

    let profile_path = Path::new(&endpoint.profile_id);
    let in_profiles_dir = profile_path
        .parent()
        .and_then(|p| p.file_name())
        .is_some_and(|name| name == "profiles");
    let own_name = if in_profiles_dir {
        profile_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("default")
    } else {
        "default"
    };
    if profile == own_name {
        return Ok(endpoint.clone());
    }

    let root = if in_profiles_dir {
        profile_path
            .parent()
            .and_then(|p| p.parent())
            .unwrap_or(profile_path)
    } else {
        profile_path
    };
    let target_home = if profile == "default" {
        root.to_path_buf()
    } else {
        root.join("profiles").join(profile)
    };

    let mut routed = endpoint.clone();
    routed.control_home = Some(endpoint.effective_control_home().to_string());
    routed.profile_id = target_home.to_string_lossy().into_owned();
    Ok(routed)
}

/// Read a single LF-terminated line bounded to `max_bytes` (excluding CRLF).
async fn read_bounded_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<String>, GatewayControlError> {
    let mut buf = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|error| GatewayControlError::Io(error.to_string()))?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            if buf.len() > max_bytes {
                return Err(GatewayControlError::Protocol(format!(
                    "control line exceeded {max_bytes} bytes"
                )));
            }
            let line = String::from_utf8(buf).map_err(|error| {
                GatewayControlError::Protocol(format!("invalid UTF-8: {error}"))
            })?;
            return Ok(Some(line));
        }

        if let Some(newline_pos) = available.iter().position(|&b| b == b'\n') {
            let chunk = &available[..newline_pos];
            if buf.len() + chunk.len() > max_bytes + 1 {
                reader.consume(newline_pos + 1);
                return Err(GatewayControlError::Protocol(format!(
                    "control line exceeded {max_bytes} bytes"
                )));
            }
            buf.extend_from_slice(chunk);
            reader.consume(newline_pos + 1);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            if buf.len() > max_bytes {
                return Err(GatewayControlError::Protocol(format!(
                    "control line exceeded {max_bytes} bytes"
                )));
            }
            let line = String::from_utf8(buf).map_err(|error| {
                GatewayControlError::Protocol(format!("invalid UTF-8: {error}"))
            })?;
            return Ok(Some(line));
        }

        let len = available.len();
        if buf.len() + len > max_bytes + 1 {
            return Err(GatewayControlError::Protocol(format!(
                "control line exceeded {max_bytes} bytes"
            )));
        }
        buf.extend_from_slice(available);
        reader.consume(len);
    }
}

fn configure_hidden_command(program: &Path, args: &[String], env: &[(String, String)]) -> Command {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (key, value) in env {
        cmd.env(key, value);
    }
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW prevents flashing console windows for background probes.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// Output of `hermes gateway tickets --probe`.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct TicketsProbeResult {
    pub protocol: u32,
    pub purposes: Vec<String>,
    #[serde(default)]
    pub windows_service_session: bool,
    #[serde(default)]
    pub managed_lifecycle_revision: Option<u32>,
    #[serde(default)]
    pub managed_capabilities: Vec<String>,
}

impl TicketsProbeResult {
    /// True only when Core explicitly advertises Desktop-managed lifecycle
    /// revision >= 1 plus host-state isolation (`P-201`) and Kanban dispatch
    /// freeze (`P-203`). Older Core runtimes (such as `cn.14`) emit only
    /// `protocol` + `purposes` and are ineligible for managed mode.
    pub fn supports_managed_gateway_v1(&self) -> bool {
        self.managed_lifecycle_revision
            .is_some_and(|rev| rev >= MIN_MANAGED_LIFECYCLE_REVISION)
            && REQUIRED_MANAGED_CAPABILITIES
                .iter()
                .all(|req| self.managed_capabilities.iter().any(|cap| cap == req))
    }

    /// True when Core also advertises CN Basic-Auth Webapp support (`P-204`).
    pub fn supports_webapp_basic_auth_v1(&self) -> bool {
        self.supports_managed_gateway_v1()
            && self
                .managed_capabilities
                .iter()
                .any(|cap| cap == WEBAPP_BASIC_AUTH_CAPABILITY)
    }
}

/// Probe what ticket protocol and purposes the local runtime supports.
/// No live gateway is touched. Nonzero exits (even with empty stderr) are
/// execution failures. Only interpret stdout as a protocol reply on success.
pub async fn probe_gateway_tickets(
    program: &Path,
    base_args: &[String],
    env: &[(String, String)],
    timeout: Duration,
) -> Result<TicketsProbeResult, GatewayControlError> {
    let mut args = base_args.to_vec();
    args.extend(["gateway", "tickets", "--probe"].map(str::to_string));

    let (code, stdout, stderr) =
        run_bounded_cli(program, &args, env, timeout, "gateway tickets --probe").await?;
    if code != 0 {
        return Err(GatewayControlError::ProcessFailed(format!(
            "gateway tickets --probe exited {code}: {}",
            last_non_empty_line(&stderr)
        )));
    }
    let parsed: TicketsProbeResult = serde_json::from_str(stdout.trim()).map_err(|error| {
        GatewayControlError::Protocol(format!("invalid tickets --probe JSON: {error}"))
    })?;
    if parsed.protocol != GATEWAY_RUNTIME_PROTOCOL {
        return Err(GatewayControlError::Protocol(format!(
            "unsupported tickets protocol: {}",
            parsed.protocol
        )));
    }
    for required in REQUIRED_TICKET_PURPOSES {
        if !parsed.purposes.iter().any(|p| p == required) {
            return Err(GatewayControlError::Protocol(format!(
                "tickets --probe missing required purpose: {required}"
            )));
        }
    }
    Ok(parsed)
}

/// Persistent `hermes gateway tickets --serve` child bridge.
///
/// Works on both Windows (Named Pipe + SID ACL handled by Core) and POSIX
/// (including group-writable homes where only Core checks NSS private groups).
/// `kill_on_drop(true)` ensures no orphan child survives if the bridge is dropped.
pub struct GatewayTicketsBridge {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    endpoint: GatewayEndpoint,
    next_id: u64,
}

impl GatewayTicketsBridge {
    /// Spawn `<program> [base_args...] gateway tickets --serve` and complete
    /// the initial `hello` handshake.
    pub async fn spawn(
        program: &Path,
        base_args: &[String],
        env: &[(String, String)],
        handshake_timeout: Duration,
    ) -> Result<Self, GatewayControlError> {
        let mut args = base_args.to_vec();
        args.extend(["gateway", "tickets", "--serve"].map(str::to_string));

        let mut cmd = configure_hidden_command(program, &args, env);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        let mut child = cmd.spawn().map_err(|error| {
            GatewayControlError::ProcessFailed(format!("failed to spawn tickets bridge: {error}"))
        })?;
        let stdin = child.stdin.take().ok_or_else(|| {
            GatewayControlError::ProcessFailed("tickets bridge stdin unavailable".to_string())
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            GatewayControlError::ProcessFailed("tickets bridge stdout unavailable".to_string())
        })?;
        let mut reader = BufReader::new(stdout);

        let hello_line = match tokio::time::timeout(
            handshake_timeout,
            read_bounded_line(&mut reader, MAX_CONTROL_LINE_BYTES),
        )
        .await
        {
            Ok(Ok(Some(line))) => line,
            Ok(Ok(None)) => {
                let _ = child.kill().await;
                return Err(GatewayControlError::StaleOwner(
                    "tickets bridge exited before hello".to_string(),
                ));
            }
            Ok(Err(error)) => {
                let _ = child.kill().await;
                return Err(error);
            }
            Err(_) => {
                let _ = child.kill().await;
                return Err(GatewayControlError::Timeout(
                    "tickets bridge hello timed out".to_string(),
                ));
            }
        };

        let payload: serde_json::Value = serde_json::from_str(&hello_line).map_err(|error| {
            GatewayControlError::Protocol(format!("invalid tickets bridge hello JSON: {error}"))
        })?;
        match payload.get("type").and_then(|v| v.as_str()) {
            Some("error") => {
                let _ = child.kill().await;
                let err_obj = payload.get("error");
                let code = err_obj
                    .and_then(|e| e.get("code"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("unavailable")
                    .to_string();
                let message = err_obj
                    .and_then(|e| e.get("message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("gateway unavailable")
                    .to_string();
                return Err(GatewayControlError::TicketRefused { code, message });
            }
            Some("hello") => {}
            other => {
                let _ = child.kill().await;
                return Err(GatewayControlError::Protocol(format!(
                    "unexpected tickets bridge handshake type: {other:?}"
                )));
            }
        }

        let protocol = payload
            .get("protocol")
            .and_then(|v| v.as_u64())
            .unwrap_or_default();
        if protocol != u64::from(GATEWAY_RUNTIME_PROTOCOL) {
            let _ = child.kill().await;
            return Err(GatewayControlError::Protocol(format!(
                "unsupported tickets bridge protocol: {protocol}"
            )));
        }
        let endpoint_val = payload.get("endpoint").cloned().ok_or_else(|| {
            GatewayControlError::Protocol("tickets bridge hello missing endpoint".to_string())
        })?;
        let endpoint: GatewayEndpoint = serde_json::from_value(endpoint_val).map_err(|error| {
            GatewayControlError::Protocol(format!("invalid tickets bridge endpoint: {error}"))
        })?;
        if let Err(error) = endpoint.validate_local() {
            let _ = child.kill().await;
            return Err(error);
        }

        Ok(Self {
            child,
            stdin,
            stdout: reader,
            endpoint,
            next_id: 1,
        })
    }

    pub fn endpoint(&self) -> &GatewayEndpoint {
        &self.endpoint
    }

    /// Mint one single-use ticket over the live bridge channel.
    pub async fn mint(
        &mut self,
        purpose: GatewayTicketPurpose,
        profile: Option<&str>,
        timeout: Duration,
    ) -> Result<String, GatewayControlError> {
        let profile = profile.map(str::trim).filter(|p| !p.is_empty());
        if purpose == GatewayTicketPurpose::Interactive && profile.is_some() {
            return Err(GatewayControlError::InvalidRoute(
                "interactive tickets take no profile".to_string(),
            ));
        }
        if let Some(name) = profile {
            if !is_valid_profile_name(name) {
                return Err(GatewayControlError::InvalidRoute(format!(
                    "invalid profile name: {name}"
                )));
            }
        }

        let request_id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);

        let mut req_obj = serde_json::Map::new();
        req_obj.insert("id".to_string(), serde_json::json!(request_id));
        req_obj.insert("purpose".to_string(), serde_json::json!(purpose.as_str()));
        if let Some(name) = profile {
            req_obj.insert("profile".to_string(), serde_json::json!(name));
        }
        let mut line = serde_json::to_string(&serde_json::Value::Object(req_obj))
            .map_err(|error| GatewayControlError::Protocol(error.to_string()))?;
        if line.len() > MAX_CONTROL_LINE_BYTES {
            return Err(GatewayControlError::Protocol(
                "ticket request exceeded 64 KiB limit".to_string(),
            ));
        }
        line.push('\n');

        tokio::time::timeout(timeout, async {
            self.stdin
                .write_all(line.as_bytes())
                .await
                .map_err(|error| {
                    GatewayControlError::StaleOwner(format!("bridge write failed: {error}"))
                })?;
            self.stdin.flush().await.map_err(|error| {
                GatewayControlError::StaleOwner(format!("bridge flush failed: {error}"))
            })?;
            let reply_line = read_bounded_line(&mut self.stdout, MAX_CONTROL_LINE_BYTES)
                .await?
                .ok_or_else(|| {
                    GatewayControlError::StaleOwner(
                        "tickets bridge closed unexpectedly".to_string(),
                    )
                })?;
            parse_bridge_ticket_reply(&reply_line, request_id)
        })
        .await
        .map_err(|_| GatewayControlError::Timeout("ticket mint timed out".to_string()))?
    }

    /// Gracefully close stdin and reap the bridge process bounded by `deadline` (#15).
    pub async fn shutdown_bounded(mut self, deadline: std::time::Instant) {
        drop(self.stdin);
        let graceful = deadline
            .saturating_duration_since(std::time::Instant::now())
            .min(Duration::from_millis(250));
        if !graceful.is_zero()
            && tokio::time::timeout(graceful, self.child.wait())
                .await
                .is_ok()
        {
            return;
        }
        let _ = self.child.start_kill();
        let kill_wait = deadline
            .saturating_duration_since(std::time::Instant::now())
            .min(Duration::from_millis(200));
        if !kill_wait.is_zero() {
            let _ = tokio::time::timeout(kill_wait, self.child.wait()).await;
        }
    }

    /// Gracefully close stdin and reap the bridge process.
    pub async fn shutdown(self) {
        self.shutdown_bounded(std::time::Instant::now() + Duration::from_millis(500))
            .await;
    }
}

fn parse_bridge_ticket_reply(line: &str, expected_id: u64) -> Result<String, GatewayControlError> {
    let payload: serde_json::Value = serde_json::from_str(line).map_err(|error| {
        GatewayControlError::Protocol(format!("invalid ticket reply JSON: {error}"))
    })?;
    let reply_id = payload.get("id").and_then(|v| v.as_u64());
    if reply_id != Some(expected_id) {
        return Err(GatewayControlError::Protocol(format!(
            "ticket reply id mismatch: expected {expected_id}, got {reply_id:?}"
        )));
    }
    if payload.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        let ticket = payload
            .get("ticket")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                GatewayControlError::Protocol("ticket reply missing non-empty ticket".to_string())
            })?;
        return Ok(ticket.to_string());
    }
    let err_obj = payload.get("error");
    let code = err_obj
        .and_then(|e| e.get("code"))
        .and_then(|v| v.as_str())
        .unwrap_or("ticket_unavailable")
        .to_string();
    let message = err_obj
        .and_then(|e| e.get("message"))
        .and_then(|v| v.as_str())
        .unwrap_or("gateway refused ticket")
        .to_string();
    Err(GatewayControlError::TicketRefused { code, message })
}

/// Read-only discovery verdict parsed from `hermes gateway attach --json`
/// (executed strictly without `--start` or `--recover`).
/// Intentionally omits any returned single-use ticket credential.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GatewayDiscoveryVerdict {
    pub state: String,
    pub reason_code: Option<String>,
    pub detail: Option<String>,
    pub endpoint: Option<GatewayEndpoint>,
    pub client_code_sha: Option<String>,
    pub windows_service_session: bool,
    pub exit_code: i32,
}

impl GatewayDiscoveryVerdict {
    /// True when the gateway is ready or in a graceful restart after-turn wait
    /// with a validated local endpoint.
    pub fn is_attachable(&self) -> bool {
        self.endpoint.is_some()
            && (self.state == "ready"
                || (self.state == "draining"
                    && self.reason_code.as_deref() == Some(RESTART_WAIT_REASON)))
    }

    /// Returns `Some((gateway_sha, client_sha))` when both are known and differ.
    pub fn stale_code(&self) -> Option<(&str, &str)> {
        let gateway = self
            .endpoint
            .as_ref()
            .and_then(|ep| ep.code_sha.as_deref())
            .filter(|s| !s.is_empty())?;
        let client = self.client_code_sha.as_deref().filter(|s| !s.is_empty())?;
        (!gateway.eq_ignore_ascii_case(client)).then_some((gateway, client))
    }

    /// Parse raw `(exit_code, stdout, stderr)` emitted by `hermes gateway attach --json`.
    pub fn parse_output(
        exit_code: i32,
        stdout: &str,
        stderr: &str,
    ) -> Result<Self, GatewayControlError> {
        let trimmed = stdout.trim();
        let payload: serde_json::Value = serde_json::from_str(trimmed).map_err(|_| {
            let reason = last_non_empty_line(stderr);
            let suffix = if reason.is_empty() {
                String::new()
            } else {
                format!(": {reason}")
            };
            GatewayControlError::Protocol(format!(
                "hermes gateway attach produced no JSON verdict (exit {exit_code}){suffix}"
            ))
        })?;
        let Some(obj) = payload.as_object() else {
            return Err(GatewayControlError::Protocol(
                "gateway attach verdict must be a JSON object".to_string(),
            ));
        };
        let state = obj
            .get("state")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                GatewayControlError::Protocol("gateway attach verdict missing state".to_string())
            })?
            .to_string();
        let reason_code = obj
            .get("reason_code")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let detail = obj
            .get("detail")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let client_code_sha = obj
            .get("client_code_sha")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let windows_service_session = obj
            .get("start_context")
            .and_then(|v| v.get("windows_service_session"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let endpoint = match obj.get("endpoint") {
            Some(value) if !value.is_null() => {
                let parsed: GatewayEndpoint =
                    serde_json::from_value(value.clone()).map_err(|error| {
                        GatewayControlError::InvalidEndpoint(format!(
                            "invalid endpoint in discovery verdict: {error}"
                        ))
                    })?;
                Some(parsed)
            }
            _ => None,
        };

        let verdict = Self {
            state,
            reason_code,
            detail,
            endpoint,
            client_code_sha,
            windows_service_session,
            exit_code,
        };
        if verdict.is_attachable() {
            if let Some(ep) = verdict.endpoint.as_ref() {
                ep.validate_local()?;
            }
        }
        Ok(verdict)
    }
}

/// Strictly read-only local gateway discovery.
///
/// Invokes `<program> [base_args...] gateway attach --json --timeout <secs>`
/// without `--start` or `--recover`, so it never spawns or replaces a daemon.
pub async fn discover_local_gateway_readonly(
    program: &Path,
    base_args: &[String],
    env: &[(String, String)],
    timeout: Duration,
) -> Result<GatewayDiscoveryVerdict, GatewayControlError> {
    let timeout_secs = timeout.as_secs().clamp(1, 30).to_string();
    let mut args = base_args.to_vec();
    args.extend(["gateway", "attach", "--json", "--timeout", &timeout_secs].map(str::to_string));
    // Give the CLI slightly longer than its own `--timeout` to flush its verdict line.
    let hard_timeout = timeout + Duration::from_secs(5);
    let (code, stdout, stderr) =
        run_bounded_cli(program, &args, env, hard_timeout, "gateway attach").await?;
    GatewayDiscoveryVerdict::parse_output(code, &stdout, &stderr)
}

async fn run_bounded_cli(
    program: &Path,
    args: &[String],
    env: &[(String, String)],
    timeout: Duration,
    label: &str,
) -> Result<(i32, String, String), GatewayControlError> {
    // Windows may block CreateProcess itself during an antivirus scan.
    // kill_on_drop also covers a child returned after the caller timed out.
    let deadline = tokio::time::Instant::now() + timeout;
    let mut cmd = configure_hidden_command(program, args, env);
    let spawn = tokio::task::spawn_blocking(move || cmd.spawn());
    let mut child = tokio::time::timeout_at(deadline, spawn)
        .await
        .map_err(|_| GatewayControlError::Timeout(label.into()))?
        .map_err(|e| GatewayControlError::ProcessFailed(e.to_string()))?
        .map_err(GatewayControlError::Spawn)?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| GatewayControlError::ProcessFailed(format!("{label} stdout unavailable")))?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| GatewayControlError::ProcessFailed(format!("{label} stderr unavailable")))?;

    let read_fut = async {
        let stdout_task = async {
            let mut out = Vec::new();
            let mut limited = (&mut stdout).take((MAX_CONTROL_LINE_BYTES + 1) as u64);
            limited
                .read_to_end(&mut out)
                .await
                .map_err(|error| GatewayControlError::Io(error.to_string()))?;
            if out.len() > MAX_CONTROL_LINE_BYTES {
                return Err(GatewayControlError::Protocol(format!(
                    "{label} stdout exceeded {MAX_CONTROL_LINE_BYTES} bytes"
                )));
            }
            Ok(String::from_utf8_lossy(&out).into_owned())
        };
        let stderr_task = async {
            let mut err = Vec::new();
            let mut limited = (&mut stderr).take((MAX_STDERR_BYTES * 4) as u64);
            let _ = limited.read_to_end(&mut err).await;
            // A localized Windows error can straddle the byte limit.
            let start = err.len().saturating_sub(MAX_STDERR_BYTES);
            String::from_utf8_lossy(&err[start..]).into_owned()
        };
        let (out_res, err_text) = tokio::join!(stdout_task, stderr_task);
        let status = child
            .wait()
            .await
            .map_err(|error| GatewayControlError::Io(error.to_string()))?;
        let out_text = out_res?;
        Ok((status.code().unwrap_or(7), out_text, err_text))
    };

    tokio::time::timeout_at(deadline, read_fut)
        .await
        .map_err(|_| GatewayControlError::Timeout(label.into()))?
}

fn last_non_empty_line(text: &str) -> &str {
    text.lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or("")
}

#[cfg(unix)]
mod unix_socket {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::collections::HashSet;
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    use tokio::net::UnixStream;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum NodeKind {
        Home,
        Directory,
        File,
        Socket,
    }

    impl NodeKind {
        const fn label(self) -> &'static str {
            match self {
                Self::Home | Self::Directory => "directory",
                Self::File => "file",
                Self::Socket => "socket",
            }
        }
    }

    /// Resolve symlinks following Python's `posixpath.realpath` semantics
    /// (preserving ordinary component letter case on case-insensitive volumes).
    pub(super) async fn posix_realpath(dir: &Path) -> Result<PathBuf, GatewayControlError> {
        let raw = dir.to_string_lossy();
        let mut rest: Vec<String> = raw.split('/').rev().map(str::to_string).collect();
        let mut resolved = if raw.starts_with('/') {
            PathBuf::from("/")
        } else {
            std::env::current_dir().map_err(|error| GatewayControlError::Io(error.to_string()))?
        };
        let mut links = 0usize;

        while let Some(name) = rest.pop() {
            if name.is_empty() || name == "." {
                continue;
            }
            if name == ".." {
                if let Some(parent) = resolved.parent() {
                    resolved = parent.to_path_buf();
                }
                continue;
            }
            let next = resolved.join(&name);
            let meta = tokio::fs::symlink_metadata(&next).await.map_err(|error| {
                if error.kind() == std::io::ErrorKind::NotFound {
                    GatewayControlError::StaleOwner(format!(
                        "profile home does not exist: {}",
                        next.display()
                    ))
                } else {
                    GatewayControlError::Io(error.to_string())
                }
            })?;
            if !meta.file_type().is_symlink() {
                resolved = next;
                continue;
            }
            links += 1;
            if links > 40 {
                return Err(GatewayControlError::UnsafeControlPath(format!(
                    "too many levels of symbolic links: {}",
                    dir.display()
                )));
            }
            let target = tokio::fs::read_link(&next)
                .await
                .map_err(|error| GatewayControlError::Io(error.to_string()))?;
            let target_str = target.to_string_lossy();
            if target_str.starts_with('/') {
                resolved = PathBuf::from("/");
            }
            rest.extend(target_str.split('/').rev().map(str::to_string));
        }
        Ok(resolved)
    }

    /// Validate ownership, non-symlink file type, and permissions using `lstat`.
    /// Returns `Ok(true)` only when `kind == NodeKind::Home` and the home has
    /// group-write (`0o020`) set (caller should delegate to the Python bridge).
    async fn private_node(path: &Path, kind: NodeKind) -> Result<bool, GatewayControlError> {
        let meta = tokio::fs::symlink_metadata(path).await.map_err(|error| {
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) {
                GatewayControlError::ControlSocketMissing(format!("{}: {error}", path.display()))
            } else {
                GatewayControlError::Io(error.to_string())
            }
        })?;

        let ft = meta.file_type();
        let valid = !ft.is_symlink()
            && match kind {
                NodeKind::Home | NodeKind::Directory => ft.is_dir(),
                NodeKind::File => ft.is_file(),
                NodeKind::Socket => ft.is_socket(),
            };
        if !valid {
            return Err(GatewayControlError::UnsafeControlPath(format!(
                "{} must be a {} (refusing symlink or unexpected file type)",
                path.display(),
                kind.label()
            )));
        }

        let current_uid = unsafe { libc::geteuid() };
        if meta.uid() != current_uid {
            return Err(GatewayControlError::UnsafeControlPath(format!(
                "{} is owned by uid {}, expected uid {current_uid}",
                path.display(),
                meta.uid()
            )));
        }

        let mode = meta.mode() & 0o777;
        if kind == NodeKind::Home {
            if (mode & 0o002) != 0 {
                return Err(GatewayControlError::UnsafeControlPath(format!(
                    "profile home {} is world-writable (mode {:o})",
                    path.display(),
                    mode
                )));
            }
            return Ok((mode & 0o020) != 0);
        }

        if (mode & 0o077) != 0 {
            return Err(GatewayControlError::UnsafeControlPath(format!(
                "{} is accessible to other users (mode {:o})",
                path.display(),
                mode
            )));
        }
        Ok(false)
    }

    fn sha256_prefix_16(text: &str) -> String {
        let digest = Sha256::digest(text.as_bytes());
        let mut hex = String::with_capacity(16);
        for byte in &digest[..8] {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{byte:02x}");
        }
        hex
    }

    pub(super) async fn resolve_control_socket(
        control_home: &Path,
    ) -> Result<PathBuf, GatewayControlError> {
        let direct = control_home.join("gateway.sock");
        match private_node(&direct, NodeKind::Socket).await {
            Ok(_) => return Ok(direct),
            Err(GatewayControlError::ControlSocketMissing(_)) => {}
            Err(error) => return Err(error),
        }

        let pointer = control_home.join("gateway.sock.path");
        private_node(&pointer, NodeKind::File).await?;
        let raw_target = tokio::fs::read_to_string(&pointer)
            .await
            .map_err(|error| GatewayControlError::Io(error.to_string()))?;
        let target = PathBuf::from(raw_target.trim());
        let expected_parent = format!(
            "hermes-gw-{}",
            sha256_prefix_16(&control_home.to_string_lossy())
        );

        let valid_shape = target.is_absolute()
            && target.file_name().and_then(|n| n.to_str()) == Some("control.sock")
            && target
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                == Some(expected_parent.as_str());
        if !valid_shape {
            return Err(GatewayControlError::StaleOwner(
                "invalid gateway control pointer".to_string(),
            ));
        }

        let parent = target.parent().ok_or_else(|| {
            GatewayControlError::StaleOwner("invalid gateway control pointer".to_string())
        })?;
        private_node(parent, NodeKind::Directory).await?;
        private_node(&target, NodeKind::Socket).await?;
        Ok(target)
    }

    pub(super) async fn lifecycle_exchange(
        home: &Path,
        request: &str,
        expected: Option<&super::super::process_util::Peer>,
    ) -> Result<(String, u32), GatewayControlError> {
        use super::super::gateway_control_windows::RefusedOwner;
        let io = GatewayControlError::peer_io;
        let home = posix_realpath(home).await?;
        private_node(&home, NodeKind::Home).await?;
        let path = resolve_control_socket(&home).await?;
        let mut stream = UnixStream::connect(path)
            .await
            .map_err(|err| match err.kind() {
                std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::NotFound => {
                    GatewayControlError::ControlSocketMissing(err.to_string())
                }
                _ => io(err),
            })?;
        let credentials = stream.peer_cred().map_err(io)?;
        let pid = credentials
            .pid()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or(RefusedOwner::Unverified)?;
        if credentials.uid() != unsafe { libc::geteuid() }
            || expected.is_some_and(|peer| peer.pid != pid || !peer.verify())
        {
            return Err(RefusedOwner::Unverified.into());
        }
        stream.write_all(request.as_bytes()).await.map_err(io)?;
        let mut reply = Vec::new();
        const LIMIT: usize = 512 * 1024;
        BufReader::new(stream.take((LIMIT + 2) as u64))
            .read_until(b'\n', &mut reply)
            .await
            .map_err(io)?;
        if reply.is_empty() {
            return Err(GatewayControlError::Io(
                "gateway closed the control socket".into(),
            ));
        }
        if reply.pop() != Some(b'\n') || reply.len() > LIMIT {
            return Err(GatewayControlError::Protocol(
                "invalid gateway reply framing".into(),
            ));
        }
        Ok((
            String::from_utf8(reply).map_err(|e| GatewayControlError::Protocol(e.to_string()))?,
            pid,
        ))
    }

    pub(super) async fn mint_local_gateway_ticket(
        endpoint: &GatewayEndpoint,
        purpose: GatewayTicketPurpose,
        timeout: Duration,
    ) -> Result<String, GatewayControlError> {
        endpoint.validate_local()?;

        let home = PathBuf::from(&endpoint.profile_id);
        let control_home = PathBuf::from(endpoint.effective_control_home());
        let mut checked = HashSet::new();
        let mut group_writable = Vec::new();
        for dir in [&home, &control_home] {
            if !checked.insert(dir.clone()) {
                continue;
            }
            let resolved = posix_realpath(dir).await?;
            if resolved != *dir {
                return Err(GatewayControlError::StaleOwner(format!(
                    "noncanonical gateway profile path: {}",
                    dir.display()
                )));
            }
            if private_node(dir, NodeKind::Home).await? {
                group_writable.push(dir.clone());
            }
        }
        if !group_writable.is_empty() {
            return Err(GatewayControlError::GroupWritableHome(group_writable));
        }

        let socket_path = resolve_control_socket(&control_home).await?;

        let request = control_ticket_request(endpoint, purpose)?;
        let exchange = async {
            let stream = UnixStream::connect(&socket_path).await.map_err(|error| {
                GatewayControlError::StaleOwner(format!(
                    "gateway ticket control socket connect failed: {error}"
                ))
            })?;
            let (read_half, mut write_half) = stream.into_split();
            write_half
                .write_all(request.as_bytes())
                .await
                .map_err(|error| {
                    GatewayControlError::StaleOwner(format!(
                        "gateway ticket request write failed: {error}"
                    ))
                })?;
            let mut reader = BufReader::new(read_half);
            let line = read_bounded_line(&mut reader, MAX_CONTROL_LINE_BYTES)
                .await?
                .ok_or_else(|| {
                    GatewayControlError::StaleOwner(
                        "gateway ticket connection closed without response".to_string(),
                    )
                })?;
            parse_control_socket_reply(&line, endpoint)
        };

        tokio::time::timeout(timeout, exchange)
            .await
            .map_err(|_| GatewayControlError::Timeout("gateway ticket deadline".to_string()))?
    }
}

/// One request per verified socket. The peer identity is checked *on the
/// connection used for the write*, including after an identify round-trip.
pub(crate) async fn lifecycle_request(
    home: &Path,
    verb: &str,
    params: serde_json::Value,
    expected: Option<&super::process_util::Peer>,
    budget: Duration,
) -> Result<(serde_json::Value, u32), GatewayControlError> {
    let request = format!(
        "{}\n",
        serde_json::json!({"protocol":1,"verb":verb,"params":params,"id":1})
    );
    if request.len() > MAX_CONTROL_LINE_BYTES {
        return Err(GatewayControlError::Protocol("oversize request".into()));
    }
    #[cfg(unix)]
    let (line, pid) = tokio::time::timeout(
        budget,
        unix_socket::lifecycle_exchange(home, &request, expected),
    )
    .await
    .map_err(|_| GatewayControlError::Timeout(verb.into()))??;
    #[cfg(windows)]
    let (line, pid) = super::gateway_control_windows::exchange(
        home,
        &request,
        expected,
        std::time::Instant::now() + budget,
    )
    .await?;
    let reply: serde_json::Value =
        serde_json::from_str(&line).map_err(|e| GatewayControlError::Protocol(e.to_string()))?;
    if reply["protocol"] != 1
        || reply["id"] != 1
        || reply["ok"] != true
        || !reply["result"].is_object()
        // Core's profile verbs omit pid. Require a pinned OS peer and
        // reject mismatches even on these optional fields.
        || (reply["result"]["pid"] != pid && !(expected.is_some()
            && matches!(verb, "reconcile-platforms" | "serve-profile" | "rescan-profiles" | "reload-plugins")
            && reply["result"].get("pid").is_none()))
    {
        return Err(GatewayControlError::Protocol(format!(
            "invalid {verb} reply or peer pid"
        )));
    }
    Ok((reply["result"].clone(), pid))
}

pub(super) fn control_ticket_request(
    endpoint: &GatewayEndpoint,
    purpose: GatewayTicketPurpose,
) -> Result<String, GatewayControlError> {
    let mut params = serde_json::Map::new();
    params.insert(
        "profile_id".to_string(),
        serde_json::json!(endpoint.profile_id),
    );
    params.insert(
        "instance_id".to_string(),
        serde_json::json!(endpoint.instance_id),
    );
    params.insert("purpose".to_string(), serde_json::json!(purpose.as_str()));
    if let Some(scope) = purpose.scope() {
        params.insert("scope".to_string(), serde_json::json!(scope));
    }
    let mut request = serde_json::to_string(&serde_json::json!({
        "protocol": GATEWAY_RUNTIME_PROTOCOL,
        "id": 1,
        "verb": "session-ticket",
        "params": params,
    }))
    .map_err(|error| GatewayControlError::Protocol(error.to_string()))?;
    request.push('\n');

    if request.len() > MAX_CONTROL_LINE_BYTES {
        return Err(GatewayControlError::Protocol(
            "gateway request exceeds 64 KiB".into(),
        ));
    }
    Ok(request)
}

pub(super) fn parse_control_socket_reply(
    line: &str,
    endpoint: &GatewayEndpoint,
) -> Result<String, GatewayControlError> {
    let reply: serde_json::Value = serde_json::from_str(line).map_err(|error| {
        GatewayControlError::StaleOwner(format!("invalid gateway ticket JSON: {error}"))
    })?;
    let ok = reply.get("ok").and_then(|v| v.as_bool()) == Some(true);
    let protocol = reply.get("protocol").and_then(|v| v.as_u64());
    let id = reply.get("id").and_then(|v| v.as_u64());
    if !ok || protocol != Some(u64::from(GATEWAY_RUNTIME_PROTOCOL)) || id != Some(1) {
        return Err(GatewayControlError::StaleOwner(
            "invalid gateway ticket response".to_string(),
        ));
    }
    let result = reply
        .get("result")
        .and_then(|v| v.as_object())
        .ok_or_else(|| {
            GatewayControlError::StaleOwner("gateway ticket response missing result".to_string())
        })?;
    let instance_id = result.get("instance_id").and_then(|v| v.as_str());
    let profile_id = result.get("profile_id").and_then(|v| v.as_str());
    let ticket = result
        .get("ticket")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());

    if instance_id != Some(endpoint.instance_id.as_str())
        || profile_id != Some(endpoint.profile_id.as_str())
    {
        return Err(GatewayControlError::StaleOwner(
            "gateway ticket identity mismatch".to_string(),
        ));
    }
    let Some(ticket) = ticket else {
        return Err(GatewayControlError::StaleOwner(
            "gateway ticket response missing ticket".to_string(),
        ));
    };
    Ok(ticket.to_string())
}

/// Mint a single-use ticket directly over the local POSIX control socket.
#[cfg(unix)]
pub async fn mint_local_gateway_ticket_unix(
    endpoint: &GatewayEndpoint,
    purpose: GatewayTicketPurpose,
    timeout: Duration,
) -> Result<String, GatewayControlError> {
    unix_socket::mint_local_gateway_ticket(endpoint, purpose, timeout).await
}

/// Canonical WebSocket subprotocol name echoed by Core's `/api/ws`.
pub const GATEWAY_WS_PROTOCOL: &str = "hermes-gateway-v1";
const GATEWAY_WS_TICKET_PREFIX: &str = "hermes-gateway-ticket.";

/// Build the `Sec-WebSocket-Protocol` header value expected by Core's
/// `web_server_boundary.py::_gateway_ws_ticket_from_subprotocol`.
pub fn gateway_ws_subprotocol_header(ticket: &str) -> String {
    format!("{GATEWAY_WS_PROTOCOL}, {GATEWAY_WS_TICKET_PREFIX}{ticket}")
}

/// Build a `ws://` / `wss://` URL from a gateway `api_origin`, path, and query.
pub fn build_native_gateway_ws_url(
    api_origin: &str,
    path: &str,
    query: &[(String, String)],
) -> Result<String, GatewayControlError> {
    let mut parsed = url::Url::parse(api_origin).map_err(|error| {
        GatewayControlError::InvalidEndpoint(format!("invalid api_origin URL: {error}"))
    })?;
    let ws_scheme = match parsed.scheme() {
        "https" => "wss",
        "http" => "ws",
        other => {
            return Err(GatewayControlError::InvalidEndpoint(format!(
                "unsupported api_origin scheme: {other}"
            )))
        }
    };
    parsed.set_scheme(ws_scheme).map_err(|()| {
        GatewayControlError::InvalidEndpoint("failed to set WebSocket scheme".to_string())
    })?;
    parsed.set_path(path);
    parsed.set_query(None);
    if !query.is_empty() {
        let mut pairs = parsed.query_pairs_mut();
        for (key, value) in query {
            pairs.append_pair(key, value);
        }
    }
    Ok(parsed.to_string())
}

/// Thread-safe native local Gateway ticket minter.
///
/// On POSIX, mints tickets directly over the control Unix domain socket and
/// transparently falls back to a warm `hermes gateway tickets --serve` bridge
/// when a profile home is group-writable. Windows uses a verified Named Pipe
/// and never bypasses peer refusal by retrying via a CLI child.
pub struct NativeGatewayClient {
    endpoint: GatewayEndpoint,
    cli_program: Option<PathBuf>,
    cli_base_args: Vec<String>,
    cli_env: Vec<(String, String)>,
    bridge: tokio::sync::Mutex<Option<GatewayTicketsBridge>>,
}

impl std::fmt::Debug for NativeGatewayClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NativeGatewayClient")
            .field("api_origin", &self.endpoint.api_origin)
            .field("instance_id", &self.endpoint.instance_id)
            .field("profile_id", &self.endpoint.profile_id)
            .field("has_cli_bridge", &self.cli_program.is_some())
            .finish()
    }
}

impl NativeGatewayClient {
    pub fn new(
        endpoint: GatewayEndpoint,
        cli_program: Option<PathBuf>,
        cli_base_args: Vec<String>,
        cli_env: Vec<(String, String)>,
    ) -> Self {
        Self {
            endpoint,
            cli_program,
            cli_base_args,
            cli_env,
            bridge: tokio::sync::Mutex::new(None),
        }
    }

    pub fn endpoint(&self) -> &GatewayEndpoint {
        &self.endpoint
    }

    /// One read-only rediscovery for an idempotent HTTP request. The caller
    /// keeps the result request-local: this never adopts or replaces a daemon.
    pub(crate) async fn rediscover(&self, budget: Duration) -> Result<Self, GatewayControlError> {
        let program = self
            .cli_program
            .as_deref()
            .ok_or_else(|| GatewayControlError::StaleOwner("no discovery CLI configured".into()))?;
        let verdict = tokio::time::timeout(
            budget,
            discover_local_gateway_readonly(program, &self.cli_base_args, &self.cli_env, budget),
        )
        .await
        .map_err(|_| GatewayControlError::Timeout("gateway rediscovery".into()))??;
        if !verdict.is_attachable() {
            return Err(GatewayControlError::StaleOwner(
                "gateway is not ready".into(),
            ));
        }
        let endpoint = verdict
            .endpoint
            .ok_or_else(|| GatewayControlError::StaleOwner("missing gateway endpoint".into()))?;
        endpoint.validate_local()?;
        if endpoint.profile_id != self.endpoint.profile_id
            || endpoint.effective_control_home() != self.endpoint.effective_control_home()
        {
            return Err(GatewayControlError::InvalidEndpoint(
                "gateway home changed during rediscovery".into(),
            ));
        }
        Ok(Self::new(
            endpoint,
            self.cli_program.clone(),
            self.cli_base_args.clone(),
            self.cli_env.clone(),
        ))
    }

    /// Mint one single-use ticket for `(purpose, profile)`.
    pub async fn mint_ticket(
        &self,
        purpose: GatewayTicketPurpose,
        profile: Option<&str>,
        timeout: Duration,
    ) -> Result<String, GatewayControlError> {
        self.mint_ticket_until(purpose, profile, std::time::Instant::now() + timeout)
            .await
    }

    /// Mint one single-use ticket bounded by a single shared absolute `deadline` (#15).
    pub async fn mint_ticket_until(
        &self,
        purpose: GatewayTicketPurpose,
        profile: Option<&str>,
        deadline: std::time::Instant,
    ) -> Result<String, GatewayControlError> {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return Err(GatewayControlError::Timeout(
                "gateway ticket deadline exhausted".to_string(),
            ));
        }
        // A host-scoped /api/ws can multiplex, but Core checks every audio
        // selector against the interactive grant's actual profile_id.
        let profile = profile.map(str::trim).filter(|p| !p.is_empty());
        let routed = routed_gateway_endpoint(&self.endpoint, profile)?;

        #[cfg(unix)]
        {
            match mint_local_gateway_ticket_unix(&routed, purpose, remaining).await {
                Ok(ticket) => return Ok(ticket),
                Err(GatewayControlError::GroupWritableHome(dirs)) => {
                    if self.cli_program.is_none() {
                        return Err(GatewayControlError::GroupWritableHome(dirs));
                    }
                    // Fall through to the persistent CLI bridge below.
                }
                Err(error) => return Err(error),
            }
        }

        #[cfg(windows)]
        {
            super::gateway_control_windows::mint(&routed, purpose, deadline).await
        }
        #[cfg(not(windows))]
        if purpose == GatewayTicketPurpose::Interactive {
            self.mint_interactive_via_bridge(routed, deadline).await
        } else {
            self.mint_via_bridge_until(purpose, profile, deadline).await
        }
    }

    /// Start a single-pass synchronous ticket session bounded by one shared
    /// absolute `deadline` across spawn, mints, bridge teardown, and `Drop` (#15).
    pub fn start_sync_ticket_session(
        self: &std::sync::Arc<Self>,
        deadline: std::time::Instant,
    ) -> Result<SyncTicketSession, GatewayControlError> {
        let ephemeral = NativeGatewayClient::new(
            self.endpoint.clone(),
            self.cli_program.clone(),
            self.cli_base_args.clone(),
            self.cli_env.clone(),
        );
        let (req_tx, req_rx) = std::sync::mpsc::channel::<SyncTicketRequest>();
        let worker_done =
            std::sync::Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new()));
        let worker_done_bg = std::sync::Arc::clone(&worker_done);
        let handle = std::thread::Builder::new()
            .name("hermes-gw-ticket-sync".to_string())
            .spawn(move || {
                struct DoneSignal(std::sync::Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>);
                impl Drop for DoneSignal {
                    fn drop(&mut self) {
                        if let Ok(mut done) = self.0 .0.lock() {
                            *done = true;
                            self.0 .1.notify_all();
                        }
                    }
                }
                let _signal = DoneSignal(worker_done_bg);
                let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return;
                };
                while let Ok(req) = req_rx.recv() {
                    let result = rt.block_on(ephemeral.mint_ticket_until(
                        req.purpose,
                        req.profile.as_deref(),
                        req.deadline,
                    ));
                    let _ = req.reply_tx.send(result);
                }
                rt.block_on(async {
                    if let Some(bridge) = ephemeral.bridge.lock().await.take() {
                        bridge.shutdown_bounded(deadline).await;
                    }
                });
            })
            .map_err(|err| GatewayControlError::Io(err.to_string()))?;
        Ok(SyncTicketSession {
            req_tx: Some(req_tx),
            handle: Some(handle),
            worker_done,
            deadline,
        })
    }

    /// Synchronous ticket minter safe to call from `Drop` / `stop_for_app_exit`
    /// even when already running inside a Tokio worker thread.
    pub fn mint_ticket_sync(
        self: &std::sync::Arc<Self>,
        purpose: GatewayTicketPurpose,
        profile: Option<&str>,
        timeout: Duration,
    ) -> Result<String, GatewayControlError> {
        let session = self.start_sync_ticket_session(std::time::Instant::now() + timeout)?;
        session.mint(purpose, profile, timeout)
    }

    #[cfg(not(windows))]
    async fn mint_via_bridge_until(
        &self,
        purpose: GatewayTicketPurpose,
        profile: Option<&str>,
        deadline: std::time::Instant,
    ) -> Result<String, GatewayControlError> {
        let Some(program) = self.cli_program.as_deref() else {
            return Err(GatewayControlError::ProcessFailed(
                "gateway tickets bridge CLI is not configured".to_string(),
            ));
        };

        // Serialize mints, but never leave a partially read NDJSON stream in
        // the cache. Cancellation at any await drops the leased child (kill_on_drop).
        let mut guard = tokio::time::timeout_at(deadline.into(), self.bridge.lock())
            .await
            .map_err(|_| GatewayControlError::Timeout("waiting for ticket bridge".into()))?;
        for attempt in 0..2 {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err(GatewayControlError::Timeout(
                    "gateway ticket bridge deadline exhausted".to_string(),
                ));
            }
            let mut bridge = if let Some(cached) = guard.take() {
                cached
            } else {
                GatewayTicketsBridge::spawn(program, &self.cli_base_args, &self.cli_env, remaining)
                    .await?
            };
            if bridge.endpoint().instance_id != self.endpoint.instance_id
                || (purpose == GatewayTicketPurpose::Interactive
                    && bridge.endpoint().profile_id != self.endpoint.profile_id)
            {
                bridge.shutdown_bounded(deadline).await;
                return Err(GatewayControlError::StaleOwner(
                    "gateway identity changed during ticket bridge reconnect".into(),
                ));
            }
            let mint_remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if mint_remaining.is_zero() {
                return Err(GatewayControlError::Timeout(
                    "gateway ticket bridge deadline exhausted before mint".to_string(),
                ));
            }
            match bridge.mint(purpose, profile, mint_remaining).await {
                Ok(ticket) => {
                    // mint verified the request id and a non-empty ticket.
                    *guard = Some(bridge);
                    return Ok(ticket);
                }
                Err(error) => {
                    bridge.shutdown_bounded(deadline).await;
                    if attempt != 0 || !error.is_stale_error() {
                        return Err(error);
                    }
                }
            }
        }
        Err(GatewayControlError::StaleOwner(
            "gateway ticket bridge failed after reconnect".to_string(),
        ))
    }
}

struct SyncTicketRequest {
    purpose: GatewayTicketPurpose,
    profile: Option<String>,
    deadline: std::time::Instant,
    reply_tx: std::sync::mpsc::SyncSender<Result<String, GatewayControlError>>,
}

/// Single-pass synchronous ticket session bounded by an overall `deadline`.
///
/// Keeps one short-lived Tokio runtime and at most one `GatewayTicketsBridge`
/// child alive across all ticket mints in a shutdown pass, shutting the bridge
/// down bounded by `deadline` on `Drop` (#15).
pub struct SyncTicketSession {
    req_tx: Option<std::sync::mpsc::Sender<SyncTicketRequest>>,
    handle: Option<std::thread::JoinHandle<()>>,
    worker_done: std::sync::Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>,
    deadline: std::time::Instant,
}

impl SyncTicketSession {
    pub fn mint(
        &self,
        purpose: GatewayTicketPurpose,
        profile: Option<&str>,
        per_call_cap: Duration,
    ) -> Result<String, GatewayControlError> {
        let now = std::time::Instant::now();
        let remaining = self.deadline.saturating_duration_since(now);
        if remaining.is_zero() {
            return Err(GatewayControlError::Timeout(
                "shutdown ticket session budget exhausted".to_string(),
            ));
        }
        let Some(ref tx) = self.req_tx else {
            return Err(GatewayControlError::Io(
                "shutdown ticket session already closed".to_string(),
            ));
        };
        let call_deadline = self.deadline.min(now + per_call_cap);
        let (reply_tx, reply_rx) = std::sync::mpsc::sync_channel(1);
        tx.send(SyncTicketRequest {
            purpose,
            profile: profile.map(str::to_string),
            deadline: call_deadline,
            reply_tx,
        })
        .map_err(|_| {
            GatewayControlError::ProcessFailed("sync ticket session worker stopped".to_string())
        })?;
        reply_rx
            .recv_timeout(call_deadline.saturating_duration_since(std::time::Instant::now()))
            .map_err(|_| {
                GatewayControlError::Timeout(
                    "shutdown ticket mint exceeded pass deadline".to_string(),
                )
            })?
    }
}

impl Drop for SyncTicketSession {
    fn drop(&mut self) {
        drop(self.req_tx.take());
        let wait_limit = self
            .deadline
            .saturating_duration_since(std::time::Instant::now());
        if wait_limit.is_zero() {
            return;
        }
        let (lock, cvar) = &*self.worker_done;
        let finished = if let Ok(guard) = lock.lock() {
            if *guard {
                true
            } else {
                cvar.wait_timeout_while(guard, wait_limit, |done| !*done)
                    .map(|(g, _)| *g)
                    .unwrap_or(false)
            }
        } else {
            false
        };
        if finished {
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }
}

/// Locate an external `hermes` CLI binary on `PATH` without spawning anything.
pub fn find_external_hermes_cli() -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    #[cfg(windows)]
    let names = ["hermes.exe", "hermes.cmd", "hermes.bat", "hermes"];
    #[cfg(not(windows))]
    let names = ["hermes"];

    for dir in std::env::split_paths(&path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Strictly read-only discovery of an external local Gateway using a specific
/// `hermes` CLI binary (never passes `--start` or `--recover`).
///
/// When `target_base_url` is provided and differs from the default legacy
/// dashboard URL (`http://127.0.0.1:9119`), only adopts the discovered gateway
/// if its `api_origin` matches `target_base_url`.
pub async fn discover_external_local_gateway_with_cli(
    program: &Path,
    base_args: &[String],
    env: &[(String, String)],
    target_base_url: Option<&str>,
    timeout: Duration,
) -> Option<NativeGatewayClient> {
    let verdict = discover_local_gateway_readonly(program, base_args, env, timeout)
        .await
        .ok()?;
    if !verdict.is_attachable() {
        return None;
    }
    let endpoint = verdict.endpoint?;
    if let Some(target) = target_base_url
        .map(str::trim)
        .map(|s| s.trim_end_matches('/'))
        .filter(|s| !s.is_empty())
    {
        let origin = endpoint.api_origin.trim_end_matches('/');
        if target != crate::connection::DEFAULT_LOCAL_DASHBOARD_URL && origin != target {
            return None;
        }
    }
    Some(NativeGatewayClient::new(
        endpoint,
        Some(program.to_path_buf()),
        base_args.to_vec(),
        env.to_vec(),
    ))
}

/// Strictly read-only discovery of an external local Gateway via `hermes` on `PATH`.
pub async fn discover_external_local_gateway(
    target_base_url: Option<&str>,
    timeout: Duration,
) -> Option<NativeGatewayClient> {
    let cli = find_external_hermes_cli()?;
    discover_external_local_gateway_with_cli(&cli, &[], &[], target_base_url, timeout).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    pub(super) fn sample_endpoint(home: &str) -> GatewayEndpoint {
        GatewayEndpoint {
            profile_id: home.to_string(),
            instance_id: "gw-instance-1".to_string(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: "http://127.0.0.1:49152".to_string(),
            capabilities: vec!["session-authority-v1".to_string()],
            supervisor: "desktop".to_string(),
            control_home: None,
            code_sha: Some("abcdef1234".to_string()),
            transport: None,
        }
    }

    #[test]
    fn native_grant_purpose_handles_registry_and_literal_collection_names() {
        assert_eq!(
            native_grant_purpose("/api/profiles", "POST"),
            GatewayTicketPurpose::NativeProfileCreate
        );
        assert_eq!(
            native_grant_purpose("/api/profiles/", "POST"),
            GatewayTicketPurpose::NativeProfileCreate
        );
        assert_eq!(
            native_grant_purpose("/api/profiles", "GET"),
            GatewayTicketPurpose::NativeHttp
        );
        assert_eq!(
            native_grant_purpose("/api/profiles/work", "PATCH"),
            GatewayTicketPurpose::NativeProfileRegistry
        );
        assert_eq!(
            native_grant_purpose("/api/profiles/work/", "DELETE"),
            GatewayTicketPurpose::NativeProfileRegistry
        );
        // Literal profile names matching collection suffixes under PATCH/DELETE:
        assert_eq!(
            native_grant_purpose("/api/profiles/active", "PATCH"),
            GatewayTicketPurpose::NativeProfileRegistry
        );
        assert_eq!(
            native_grant_purpose("/api/profiles/import", "DELETE"),
            GatewayTicketPurpose::NativeProfileRegistry
        );
        assert_eq!(
            native_grant_purpose("/api/profiles/sessions", "DELETE"),
            GatewayTicketPurpose::NativeProfileRegistry
        );
        // Collection routes keep NativeHttp:
        assert_eq!(
            native_grant_purpose("/api/profiles/active", "POST"),
            GatewayTicketPurpose::NativeHttp
        );
        assert_eq!(
            native_grant_purpose("/api/profiles/import", "POST"),
            GatewayTicketPurpose::NativeHttp
        );
        assert_eq!(
            native_grant_purpose("/api/profiles/sessions/pull-requests", "POST"),
            GatewayTicketPurpose::NativeHttp
        );
        // Nested subpath under profile is not a registry op:
        assert_eq!(
            native_grant_purpose("/api/profiles/work/config", "PATCH"),
            GatewayTicketPurpose::NativeHttp
        );
    }

    #[test]
    fn native_grant_profile_resolves_path_query_sidebar_and_body() {
        assert_eq!(
            native_grant_profile("/api/profiles/work", None, Some("PATCH")).unwrap(),
            Some("work".to_string())
        );
        assert_eq!(
            native_grant_profile("/api/profiles/active", None, Some("PATCH")).unwrap(),
            Some("active".to_string())
        );
        assert_eq!(
            native_grant_profile("/api/profiles/active", None, Some("POST")).unwrap(),
            None
        );
        assert_eq!(
            native_grant_profile(
                "/api/profiles/sessions/sidebar?recents_profile=team-a",
                None,
                Some("GET")
            )
            .unwrap(),
            Some("team-a".to_string())
        );
        assert_eq!(
            native_grant_profile("/api/sessions?profile=work", None, Some("GET")).unwrap(),
            Some("work".to_string())
        );
        assert_eq!(
            native_grant_profile(
                "/api/sessions/s1",
                Some(&serde_json::json!({ "profile": "lab" })),
                Some("PATCH")
            )
            .unwrap(),
            Some("lab".to_string())
        );
        assert_eq!(
            native_grant_profile("/api/sessions?profile=current", None, Some("GET")).unwrap(),
            Some("current".to_string())
        );
        assert!(
            native_grant_profile("/api/sessions?profile=../escape", None, Some("GET")).is_err()
        );
    }

    #[test]
    fn routed_gateway_endpoint_maps_default_and_sibling_profiles() {
        let root_ep = sample_endpoint("/tmp/hermes-root");
        let work_ep = routed_gateway_endpoint(&root_ep, Some("work")).unwrap();
        assert!(work_ep.profile_id.replace('\\', "/") == "/tmp/hermes-root/profiles/work");
        assert_eq!(work_ep.control_home.as_deref(), Some("/tmp/hermes-root"));

        let back_to_default = routed_gateway_endpoint(&work_ep, Some("default")).unwrap();
        assert_eq!(back_to_default.profile_id, "/tmp/hermes-root");
        assert_eq!(
            back_to_default.control_home.as_deref(),
            Some("/tmp/hermes-root")
        );

        assert!(routed_gateway_endpoint(&root_ep, Some("../bad")).is_err());
    }

    #[test]
    fn endpoint_validation_enforces_loopback_bare_origin_and_capabilities() {
        let ep = sample_endpoint("/tmp/hermes-root");
        assert!(ep.validate_local().is_ok());

        let mut bad_host = ep.clone();
        bad_host.api_origin = "http://192.168.1.5:9120".to_string();
        assert!(bad_host.validate_local().is_err());

        let mut bad_path = ep.clone();
        bad_path.api_origin = "http://127.0.0.1:9120/api".to_string();
        assert!(bad_path.validate_local().is_err());

        let mut no_cap = ep.clone();
        no_cap.capabilities.clear();
        assert!(no_cap.validate_local().is_err());

        let mut remote = ep.clone();
        remote.transport = Some("ssh".to_string());
        assert!(remote.validate_local().is_err());
    }

    #[test]
    fn discovery_verdict_parser_handles_ready_restart_wait_absent_and_stale() {
        let ready_json = serde_json::json!({
            "state": "ready",
            "reason_code": null,
            "detail": null,
            "endpoint": sample_endpoint("/tmp/hermes-home"),
            "client_code_sha": "9999999999",
            "start_context": { "windows_service_session": false },
            "ticket": "should-not-be-stored"
        })
        .to_string();
        let verdict = GatewayDiscoveryVerdict::parse_output(0, &ready_json, "").unwrap();
        assert!(verdict.is_attachable());
        assert_eq!(verdict.stale_code(), Some(("abcdef1234", "9999999999")));

        let restart_wait_json = serde_json::json!({
            "state": "draining",
            "reason_code": "restart_wait",
            "endpoint": sample_endpoint("/tmp/hermes-home"),
            "client_code_sha": "abcdef1234",
            "start_context": { "windows_service_session": true }
        })
        .to_string();
        let wait_verdict =
            GatewayDiscoveryVerdict::parse_output(0, &restart_wait_json, "").unwrap();
        assert!(wait_verdict.is_attachable());
        assert!(wait_verdict.windows_service_session);
        assert_eq!(wait_verdict.stale_code(), None);

        let absent_json = serde_json::json!({
            "state": "absent",
            "reason_code": "not_running",
            "endpoint": null,
            "start_context": { "windows_service_session": false }
        })
        .to_string();
        let absent = GatewayDiscoveryVerdict::parse_output(5, &absent_json, "").unwrap();
        assert!(!absent.is_attachable());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn unix_control_socket_mints_ticket_and_enforces_security_bounds() {
        use std::os::unix::fs::PermissionsExt;
        use tokio::net::UnixListener;

        // Short temp path so macOS 104-byte sun_path limit is never exceeded.
        let dir = tempfile::Builder::new()
            .prefix("hgw-")
            .tempdir_in("/tmp")
            .unwrap();
        let home = unix_socket::posix_realpath(dir.path()).await.unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();

        let sock_path = home.join("gateway.sock");
        let listener = UnixListener::bind(&sock_path).unwrap();
        std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600)).unwrap();

        let ep = sample_endpoint(&home.to_string_lossy());
        let expected_home = ep.profile_id.clone();
        let expected_instance = ep.instance_id.clone();

        let server = tokio::spawn(async move {
            // Serve 3 connections: 1) valid interactive, 2) mismatched instance_id, 3) oversized response.
            for round in 0..3 {
                let (stream, _) = listener.accept().await.unwrap();
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                let req: serde_json::Value = serde_json::from_str(&line).unwrap();
                assert_eq!(req["verb"], "session-ticket");
                let reply = match round {
                    0 => {
                        assert_eq!(req["params"]["purpose"], "interactive");
                        assert_eq!(req["params"]["scope"], "host");
                        serde_json::json!({
                            "ok": true,
                            "protocol": 1,
                            "id": 1,
                            "result": {
                                "instance_id": expected_instance,
                                "profile_id": expected_home,
                                "ticket": "tok-interactive-123"
                            }
                        })
                        .to_string()
                    }
                    1 => serde_json::json!({
                        "ok": true,
                        "protocol": 1,
                        "id": 1,
                        "result": {
                            "instance_id": "wrong-instance",
                            "profile_id": expected_home,
                            "ticket": "tok-wrong"
                        }
                    })
                    .to_string(),
                    _ => "x".repeat(MAX_CONTROL_LINE_BYTES + 128),
                };
                w.write_all(format!("{reply}\n").as_bytes()).await.unwrap();
            }
        });

        // 1. Happy path interactive ticket
        let ticket = mint_local_gateway_ticket_unix(
            &ep,
            GatewayTicketPurpose::Interactive,
            Duration::from_secs(2),
        )
        .await
        .unwrap();
        assert_eq!(ticket, "tok-interactive-123");

        // 2. Identity mismatch rejected as stale
        let mismatch = mint_local_gateway_ticket_unix(
            &ep,
            GatewayTicketPurpose::NativeHttp,
            Duration::from_secs(2),
        )
        .await
        .unwrap_err();
        assert!(mismatch.is_stale_error(), "unexpected error: {mismatch}");

        // 3. Oversized (> 64 KiB) response rejected
        let oversized = mint_local_gateway_ticket_unix(
            &ep,
            GatewayTicketPurpose::NativeHttp,
            Duration::from_secs(2),
        )
        .await
        .unwrap_err();
        assert!(
            matches!(oversized, GatewayControlError::Protocol(_)),
            "expected protocol error for oversized reply, got: {oversized}"
        );

        server.await.unwrap();

        // 4. Group-writable home triggers GroupWritableHome fallback signal
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o770)).unwrap();
        let gw_err = mint_local_gateway_ticket_unix(
            &ep,
            GatewayTicketPurpose::NativeHttp,
            Duration::from_secs(2),
        )
        .await
        .unwrap_err();
        assert!(matches!(gw_err, GatewayControlError::GroupWritableHome(_)));

        // 5. World-writable home is refused as unsafe (not stale)
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o777)).unwrap();
        let ww_err = mint_local_gateway_ticket_unix(
            &ep,
            GatewayTicketPurpose::NativeHttp,
            Duration::from_secs(2),
        )
        .await
        .unwrap_err();
        assert!(matches!(ww_err, GatewayControlError::UnsafeControlPath(_)));
        assert!(!ww_err.is_stale_error());

        // Restore mode so tempdir cleans up cleanly
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn tickets_bridge_and_readonly_discovery_speak_core_ndjson_protocol() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::TempDir::new().unwrap();
        let script = dir.path().join("fake-hermes.sh");
        let ep_json =
            serde_json::to_string(&sample_endpoint(&dir.path().to_string_lossy())).unwrap();
        let body = format!(
            r#"#!/bin/sh
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--probe" ]; then
  printf '%s\n' '{{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"windows_service_session":false}}'
  exit 0
fi
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--serve" ]; then
  printf '%s\n' '{{"type":"hello","protocol":1,"endpoint":{ep_json}}}'
  while IFS= read -r line; do
    case "$line" in
      *'"profile":"missing"'*)
        printf '%s\n' '{{"id":2,"ok":false,"error":{{"code":"unknown_profile","message":"no such profile"}}}}'
        ;;
      *)
        printf '%s\n' '{{"id":1,"ok":true,"ticket":"bridge-tok-1","expires_in":30}}'
        ;;
    esac
  done
  exit 0
fi
if [ "$1" = "gateway" ] && [ "$2" = "attach" ]; then
  for arg in "$@"; do
    if [ "$arg" = "--start" ] || [ "$arg" = "--recover" ]; then
      echo "forbidden mutating flag: $arg" >&2
      exit 99
    fi
  done
  printf '%s\n' '{{"state":"ready","reason_code":null,"detail":null,"endpoint":{ep_json},"client_code_sha":"abcdef1234","start_context":{{"windows_service_session":false}}}}'
  exit 0
fi
exit 2
"#
        );
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let probe = probe_gateway_tickets(&script, &[], &[], Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(probe.protocol, 1);

        let verdict = discover_local_gateway_readonly(&script, &[], &[], Duration::from_secs(5))
            .await
            .unwrap();
        assert!(verdict.is_attachable());
        assert_eq!(verdict.stale_code(), None);

        let mut bridge = GatewayTicketsBridge::spawn(&script, &[], &[], Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(bridge.endpoint().instance_id, "gw-instance-1");

        // Interactive with explicit profile is rejected locally before hitting wire.
        let bad_interactive = bridge
            .mint(
                GatewayTicketPurpose::Interactive,
                Some("work"),
                Duration::from_secs(2),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            bad_interactive,
            GatewayControlError::InvalidRoute(_)
        ));

        let tok = bridge
            .mint(
                GatewayTicketPurpose::NativeHttp,
                Some("work"),
                Duration::from_secs(2),
            )
            .await
            .unwrap();
        assert_eq!(tok, "bridge-tok-1");

        let refused = bridge
            .mint(
                GatewayTicketPurpose::NativeHttp,
                Some("missing"),
                Duration::from_secs(2),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            refused,
            GatewayControlError::TicketRefused { ref code, .. } if code == "unknown_profile"
        ));

        bridge.shutdown().await;
    }

    #[test]
    fn native_grant_profile_with_headers_routes_x_hermes_profile_on_scoped_routes() {
        let mut work_hdr = std::collections::HashMap::new();
        work_hdr.insert("X-Hermes-Profile".to_string(), "work".to_string());

        // Scoped routes without explicit ?profile= pick up X-Hermes-Profile and mark from_header=true
        assert_eq!(
            native_grant_profile_with_headers("/api/config", None, Some("PUT"), Some(&work_hdr))
                .unwrap(),
            (Some("work".to_string()), true)
        );
        assert_eq!(
            native_grant_profile_with_headers("/api/env", None, Some("PUT"), Some(&work_hdr))
                .unwrap(),
            (Some("work".to_string()), true)
        );
        assert_eq!(
            append_profile_query("/api/config", "work"),
            "/api/config?profile=work"
        );
        assert_eq!(
            append_profile_query("/api/logs?file=agent&lines=50", "work"),
            "/api/logs?file=agent&lines=50&profile=work"
        );

        // Explicit ?profile= always takes precedence over ambient X-Hermes-Profile
        assert_eq!(
            native_grant_profile_with_headers(
                "/api/config?profile=default",
                None,
                Some("PUT"),
                Some(&work_hdr),
            )
            .unwrap(),
            (Some("default".to_string()), false)
        );
        assert_eq!(
            native_grant_profile_with_headers(
                "/api/config/raw?profile=current",
                None,
                Some("GET"),
                Some(&work_hdr),
            )
            .unwrap(),
            (Some("current".to_string()), false)
        );

        // Host-level routes ignore X-Hermes-Profile
        for host_route in [
            "/api/profiles",
            "/api/profiles/active",
            "/api/webapp-access/start",
            "/api/shutdown",
            "/api/plugins/kanban/dispatch/freeze",
            "/api/plugins/kanban/dispatch/unfreeze",
            "/api/config/schema",
        ] {
            assert_eq!(
                native_grant_profile_with_headers(host_route, None, Some("POST"), Some(&work_hdr))
                    .unwrap(),
                (None, false),
                "host route should ignore X-Hermes-Profile: {host_route}"
            );
        }

        // Invalid X-Hermes-Profile header fails closed
        let mut bad_hdr = std::collections::HashMap::new();
        bad_hdr.insert("x-hermes-profile".to_string(), "../escape".to_string());
        assert!(matches!(
            native_grant_profile_with_headers("/api/config", None, Some("PUT"), Some(&bad_hdr)),
            Err(GatewayControlError::InvalidRoute(_))
        ));
    }

    #[test]
    fn ws_subprotocol_and_url_helpers_match_core_wire_contract() {
        assert_eq!(
            gateway_ws_subprotocol_header("tok-abc"),
            "hermes-gateway-v1, hermes-gateway-ticket.tok-abc"
        );
        assert_eq!(
            build_native_gateway_ws_url("http://127.0.0.1:49152", "/api/ws", &[]).unwrap(),
            "ws://127.0.0.1:49152/api/ws"
        );
        assert_eq!(
            build_native_gateway_ws_url(
                "http://127.0.0.1:49152",
                "/api/plugins/kanban/ws",
                &[
                    ("board".to_string(), "team".to_string()),
                    ("profile".to_string(), "work".to_string())
                ]
            )
            .unwrap(),
            "ws://127.0.0.1:49152/api/plugins/kanban/ws?board=team&profile=work"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn native_gateway_client_uses_unix_socket_and_falls_back_to_bridge_on_group_writable() {
        use std::os::unix::fs::PermissionsExt;
        use tokio::net::UnixListener;

        let dir = tempfile::Builder::new()
            .prefix("hgw-cli-")
            .tempdir_in("/tmp")
            .unwrap();
        let home = unix_socket::posix_realpath(dir.path()).await.unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();

        let sock_path = home.join("gateway.sock");
        let listener = UnixListener::bind(&sock_path).unwrap();
        std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600)).unwrap();

        let ep = sample_endpoint(&home.to_string_lossy());
        let ep_json = serde_json::to_string(&ep).unwrap();

        let script = home.join("fake-hermes-fallback.sh");
        let body = format!(
            r#"#!/bin/sh
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--serve" ]; then
  printf '%s\n' '{{"type":"hello","protocol":1,"endpoint":{ep_json}}}'
  while IFS= read -r line; do
    printf '%s\n' '{{"id":1,"ok":true,"ticket":"bridge-fallback-tok","expires_in":30}}'
  done
  exit 0
fi
if [ "$1" = "gateway" ] && [ "$2" = "attach" ]; then
  printf '%s\n' '{{"state":"ready","reason_code":null,"detail":null,"endpoint":{ep_json},"client_code_sha":"abcdef1234","start_context":{{"windows_service_session":false}}}}'
  exit 0
fi
exit 2
"#
        );
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let expected_home = ep.profile_id.clone();
        let expected_instance = ep.instance_id.clone();
        let uds_server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let (r, mut w) = stream.into_split();
            let mut reader = BufReader::new(r);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            let reply = serde_json::json!({
                "ok": true,
                "protocol": 1,
                "id": 1,
                "result": {
                    "instance_id": expected_instance,
                    "profile_id": expected_home,
                    "ticket": "uds-direct-tok"
                }
            })
            .to_string();
            w.write_all(format!("{reply}\n").as_bytes()).await.unwrap();
        });

        // Read-only discovery accepts default legacy URL and matching explicit URL, rejects mismatched URL.
        let discovered_default = discover_external_local_gateway_with_cli(
            &script,
            &[],
            &[],
            Some(crate::connection::DEFAULT_LOCAL_DASHBOARD_URL),
            Duration::from_secs(5),
        )
        .await
        .expect("should adopt discovered gateway for default URL");
        assert_eq!(discovered_default.endpoint().api_origin, ep.api_origin);

        assert!(discover_external_local_gateway_with_cli(
            &script,
            &[],
            &[],
            Some("http://127.0.0.1:49152"),
            Duration::from_secs(5),
        )
        .await
        .is_some());
        assert!(discover_external_local_gateway_with_cli(
            &script,
            &[],
            &[],
            Some("http://127.0.0.1:9999"),
            Duration::from_secs(5),
        )
        .await
        .is_none());

        // 1. Direct Unix control socket on private 0o700 home.
        let direct_tok = discovered_default
            .mint_ticket(
                GatewayTicketPurpose::NativeHttp,
                None,
                Duration::from_secs(3),
            )
            .await
            .unwrap();
        assert_eq!(direct_tok, "uds-direct-tok");
        uds_server.await.unwrap();

        // 2. Group-writable home transparently falls back to warm CLI tickets bridge.
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o770)).unwrap();
        let fallback_tok = discovered_default
            .mint_ticket(
                GatewayTicketPurpose::NativeHttp,
                None,
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(fallback_tok, "bridge-fallback-tok");

        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn literal_current_profile_is_not_folded_into_default() {
        assert_eq!(
            native_grant_profile("/api/config?profile=current", None, Some("PUT")).unwrap(),
            Some("current".to_string())
        );
        let mut headers = std::collections::HashMap::new();
        headers.insert("X-Hermes-Profile".to_string(), "current".to_string());
        assert_eq!(
            native_grant_profile_with_headers("/api/env", None, Some("PUT"), Some(&headers))
                .unwrap(),
            (Some("current".to_string()), true)
        );
        let ep = sample_endpoint("/tmp/hermes-root");
        let routed = routed_gateway_endpoint(&ep, Some("current")).unwrap();
        assert!(routed.profile_id.replace('\\', "/") == "/tmp/hermes-root/profiles/current");
        assert_eq!(routed.control_home.as_deref(), Some("/tmp/hermes-root"));
    }

    #[test]
    fn tickets_probe_rejects_old_cn14_payload_and_requires_managed_capabilities() {
        // Actual cn.14 / da9badcc payload (protocol 1 + purposes, NO managed lifecycle fields).
        let old_cn14: TicketsProbeResult = serde_json::from_str(
            r#"{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"windows_service_session":false}"#,
        )
        .unwrap();
        assert!(!old_cn14.supports_managed_gateway_v1());
        assert!(!old_cn14.supports_webapp_basic_auth_v1());

        // Partial capabilities (P-201 only, missing P-203 kanban freeze) must also fail closed.
        let partial: TicketsProbeResult = serde_json::from_str(
            r#"{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"windows_service_session":false,"managed_lifecycle_revision":1,"managed_capabilities":["host_state_isolation_v1"]}"#,
        )
        .unwrap();
        assert!(!partial.supports_managed_gateway_v1());

        // M2-capable Core (P-201 + P-203).
        let m2: TicketsProbeResult = serde_json::from_str(
            r#"{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"windows_service_session":false,"managed_lifecycle_revision":1,"managed_capabilities":["host_state_isolation_v1","kanban_dispatch_freeze_v1"]}"#,
        )
        .unwrap();
        assert!(m2.supports_managed_gateway_v1());
        assert!(!m2.supports_webapp_basic_auth_v1());

        // M3-capable Core (P-201 + P-203 + P-204).
        let m3: TicketsProbeResult = serde_json::from_str(
            r#"{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"windows_service_session":false,"managed_lifecycle_revision":1,"managed_capabilities":["host_state_isolation_v1","kanban_dispatch_freeze_v1","webapp_basic_auth_v1"]}"#,
        )
        .unwrap();
        assert!(m3.supports_managed_gateway_v1());
        assert!(m3.supports_webapp_basic_auth_v1());
    }

    #[cfg(unix)]
    fn test_bridge(dir: &tempfile::TempDir, replies: &str) -> NativeGatewayClient {
        let endpoint = sample_endpoint(&dir.path().to_string_lossy());
        let hello = serde_json::json!({"type":"hello", "protocol":1, "endpoint":endpoint});
        let script = dir.path().join("tickets.sh");
        std::fs::write(
            &script,
            format!("printf '%s\\n' '{hello}'\nread -r first || exit 1\n{replies}\n"),
        )
        .unwrap();
        NativeGatewayClient::new(
            endpoint,
            Some("/bin/sh".into()),
            vec![script.to_string_lossy().into_owned()],
            vec![(
                "MARKER".into(),
                dir.path().join("request").to_string_lossy().into_owned(),
            )],
        )
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_in_flight_mint_discards_the_leased_bridge() {
        let dir = tempfile::tempdir().unwrap();
        let client = test_bridge(
            &dir,
            r#"
            echo '{"id":1,"ok":true,"ticket":"fresh"}'
            read -r second || exit 1
            echo "$second" > "$MARKER"
            read -r third
        "#,
        );
        let mint = || {
            client.mint_via_bridge_until(
                GatewayTicketPurpose::NativeHttp,
                None,
                std::time::Instant::now() + Duration::from_secs(5),
            )
        };
        assert_eq!(mint().await.unwrap(), "fresh");
        assert!(client.bridge.lock().await.is_some());
        // The child is blocked after processing request 2. Drop that future
        // while waiting for the reply, with time left on the mint deadline.
        tokio::select! {
            result = mint() => panic!("second mint unexpectedly completed: {result:?}"),
            _ = async {
                while !dir.path().join("request").exists() {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            } => {}
        }
        assert!(client.bridge.lock().await.is_none());
        assert_eq!(mint().await.unwrap(), "fresh");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn ticket_cache_discards_mismatched_refused_and_second_stale_replies() {
        for (kind, reply) in [
            ("mismatch", r#"echo '{"id":2,"ok":true,"ticket":"wrong"}'"#),
            ("refused", r#"echo '{"id":1,"ok":false}'"#),
            ("stale", r#"echo attempt >> "$MARKER"; exit 0"#),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let client = test_bridge(&dir, reply);
            let error = client
                .mint_via_bridge_until(
                    GatewayTicketPurpose::NativeHttp,
                    None,
                    std::time::Instant::now() + Duration::from_secs(5),
                )
                .await
                .unwrap_err();
            match kind {
                "mismatch" => assert!(matches!(error, GatewayControlError::Protocol(_))),
                "refused" => assert!(matches!(error, GatewayControlError::TicketRefused { .. })),
                _ => {
                    assert!(matches!(error, GatewayControlError::StaleOwner(_)));
                    assert_eq!(
                        std::fs::read_to_string(dir.path().join("request"))
                            .unwrap()
                            .lines()
                            .count(),
                        2
                    );
                }
            }
            assert!(client.bridge.lock().await.is_none(), "{kind}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn timed_out_mint_leaves_no_cached_bridge() {
        let dir = tempfile::tempdir().unwrap();
        let client = test_bridge(
            &dir,
            r#"
            echo '{"id":1,"ok":true,"ticket":"fresh"}'
            read -r second
            read -r third
        "#,
        );
        let mint = |timeout| {
            client.mint_via_bridge_until(
                GatewayTicketPurpose::NativeHttp,
                None,
                std::time::Instant::now() + timeout,
            )
        };
        assert_eq!(mint(Duration::from_secs(5)).await.unwrap(), "fresh");
        assert!(matches!(
            mint(Duration::from_millis(100)).await,
            Err(GatewayControlError::Timeout(_))
        ));
        assert!(client.bridge.lock().await.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn sync_ticket_session_and_drop_stay_within_fast_shutdown_deadline_on_stalled_bridge() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::Builder::new()
            .prefix("hgw-slow-")
            .tempdir_in("/tmp")
            .unwrap();
        let home = std::fs::canonicalize(dir.path()).unwrap();
        // Make home group-writable (0o770) so NativeGatewayClient routes through the CLI bridge.
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o770)).unwrap();

        let script = home.join("stalled-bridge.sh");
        let ep = sample_endpoint(&home.to_string_lossy());
        let ep_json = serde_json::to_string(&ep).unwrap();
        // Emits hello quickly, then hangs forever on mint and ignores stdin EOF.
        let body = format!(
            r#"#!/bin/sh
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--serve" ]; then
  printf '%s\n' '{{"type":"hello","protocol":1,"endpoint":{ep_json}}}'
  sleep 30
fi
exit 0
"#
        );
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let client =
            std::sync::Arc::new(NativeGatewayClient::new(ep, Some(script), vec![], vec![]));
        let started = std::time::Instant::now();
        let deadline = started + Duration::from_millis(600);
        {
            let session = client.start_sync_ticket_session(deadline).unwrap();
            let err = session
                .mint(
                    GatewayTicketPurpose::NativeHttp,
                    None,
                    Duration::from_secs(5),
                )
                .unwrap_err();
            assert!(
                matches!(err, GatewayControlError::Timeout(_)),
                "expected Timeout from stalled bridge, got {err}"
            );
        }
        let elapsed = started.elapsed();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(
            elapsed < Duration::from_millis(1600),
            "SyncTicketSession + Drop must stay bounded under fast shutdown deadline; took {elapsed:?}"
        );
    }
}
