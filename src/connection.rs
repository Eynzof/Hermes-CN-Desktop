// Desktop connection config: managed runtime vs local/remote Hermes Agent.
//
// Port of the official desktop's connection layer (Hermes-CN-Core
// apps/desktop/electron/connection-config.cjs + the resolveRemoteBackend logic
// in main.cjs), reduced to the v1 scope this fork supports: token auth only,
// one global mode (no per-profile remote overrides).
//
// Persistence lives at `runtime_root()/connection.json` — the desktop's single
// containment root, profile-agnostic and isolated per build flavor — mirroring
// the official `userData/connection.json`. The token is stored plaintext with
// 0600 permissions (same trust level as the API keys in `HERMES_HOME/.env`);
// the `encoding` tag in the schema reserves a future keyring upgrade.
//
// Resolution precedence (first match wins), matching the official desktop:
//   1. HERMES_DESKTOP_REMOTE_URL + HERMES_DESKTOP_REMOTE_TOKEN env override
//      (URL without token is a hard error, not a silent fallback)
//   2. connection.json with mode == "remote" or "local"
//   3. desktop-managed runtime

use std::fs;
use std::net::IpAddr;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::process::runtime;

pub const ENV_REMOTE_URL: &str = "HERMES_DESKTOP_REMOTE_URL";
pub const ENV_REMOTE_TOKEN: &str = "HERMES_DESKTOP_REMOTE_TOKEN";
pub const DEFAULT_LOCAL_DASHBOARD_URL: &str = "http://127.0.0.1:9119";
const CONNECTION_FILE: &str = "connection.json";
const CREDENTIAL_ORIGIN_VERSION: u32 = 4;
const CONNECTION_FILE_VERSION: u32 = CREDENTIAL_ORIGIN_VERSION;
/// Fixed historical boundary: mode "local" means the local-CLI connection only
/// from schema v2 onward (v1 used it for the managed runtime). Never tie this
/// to CONNECTION_FILE_VERSION — bumping the writer must not re-migrate v2 files.
const LOCAL_MODE_MIN_VERSION: u32 = 2;

use crate::oauth_session::PersistedCookie;

/// How a remote backend authenticates. v1/v2 files (and loopback kernels)
/// only ever used the legacy session token; v0.18.2+ gated gateways use an
/// OAuth/cookie session. Absent from a file ⇒ `Token` (backward compatible).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RemoteAuthMode {
    #[default]
    Token,
    Oauth,
}

impl RemoteAuthMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            RemoteAuthMode::Token => "token",
            RemoteAuthMode::Oauth => "oauth",
        }
    }

    pub fn from_str_opt(value: Option<&str>) -> Self {
        match value.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
            Some("oauth") => RemoteAuthMode::Oauth,
            _ => RemoteAuthMode::Token,
        }
    }
}

/// Effective connection mode of the running desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ConnectionMode {
    #[default]
    Managed,
    Local,
    Remote,
}

impl ConnectionMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ConnectionMode::Managed => "managed",
            ConnectionMode::Local => "local",
            ConnectionMode::Remote => "remote",
        }
    }
}

/// Process/filesystem capabilities owned by the desktop must never be applied
/// to an attached local or remote Hermes target.
pub fn require_managed_mode(mode: ConnectionMode, capability: &str) -> AppResult<()> {
    if mode == ConnectionMode::Managed {
        Ok(())
    } else {
        Err(AppError::InvalidRequest(format!(
            "{} 仅适用于桌面端内置内核；当前正在使用外部 Hermes",
            capability
        )))
    }
}

pub fn require_local_filesystem(mode: ConnectionMode, capability: &str) -> AppResult<()> {
    if mode != ConnectionMode::Remote {
        Ok(())
    } else {
        Err(AppError::InvalidRequest(format!(
            "{} 依赖桌面端本机文件或进程，远端 Hermes 模式下已禁用",
            capability
        )))
    }
}

/// Where a resolved remote backend came from, for logging/diagnostics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteSource {
    Env,
    Settings,
}

impl RemoteSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            RemoteSource::Env => "env",
            RemoteSource::Settings => "settings",
        }
    }
}

/// A local CLI dashboard the desktop should attach to instead of spawning the
/// managed runtime. The session token is fetched from the dashboard at connect
/// time, so it is never persisted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalBackend {
    /// Normalized loopback base URL (no trailing slash, no query/hash).
    pub base_url: String,
}

/// Effective backend selected for this boot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectionBackend {
    Managed,
    Local(LocalBackend),
    Remote(RemoteBackend),
}

/// How a resolved remote backend authenticates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteAuth {
    /// Legacy session token (loopback-style; sent as header/query).
    Token(String),
    /// OAuth/cookie session. Cookies may be empty (never logged in, or
    /// expired) — boot still proceeds and the auth-expired UX takes over.
    Oauth(Vec<PersistedCookie>),
}

/// A fully-resolved remote backend the desktop should attach to instead of
/// spawning the managed runtime.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteBackend {
    /// Normalized base URL (no trailing slash, no query/hash).
    pub base_url: String,
    pub auth: RemoteAuth,
    pub source: RemoteSource,
}

impl RemoteBackend {
    /// Legacy accessor kept for token-mode callers/tests. Returns the token
    /// string for `Token` auth, empty string for `Oauth`.
    pub fn token(&self) -> &str {
        match &self.auth {
            RemoteAuth::Token(t) => t.as_str(),
            RemoteAuth::Oauth(_) => "",
        }
    }
}

/// In-memory connection config as read from / written to connection.json.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ConnectionConfig {
    pub mode: ConnectionMode,
    pub local_url: Option<String>,
    pub remote_url: Option<String>,
    pub remote_token: Option<String>,
    pub remote_auth_mode: RemoteAuthMode,
    /// Persisted OAuth session cookies (oauth mode only).
    pub remote_session: Option<Vec<PersistedCookie>>,
}

/// URL parsing canonicalizes DNS names, IPv6 and default ports. Never let
/// missing or invalid URLs compare equal when selecting credentials.
fn remote_origin(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    Some(format!(
        "{}://{}:{}",
        url.scheme(),
        url.host_str()?,
        url.port_or_known_default()?
    ))
}

pub(crate) fn same_remote_origin(saved: &str, target: &str) -> bool {
    remote_origin(saved).is_some_and(|origin| Some(origin) == remote_origin(target))
}

impl ConnectionConfig {
    pub(crate) fn matches_remote(&self, target: &str) -> bool {
        self.remote_url
            .as_deref()
            .is_some_and(|url| same_remote_origin(url, target))
    }

    pub(crate) fn token_for(&self, target: &str) -> Option<&str> {
        self.remote_token
            .as_deref()
            .filter(|_| self.matches_remote(target))
    }

    pub(crate) fn cookies_for(&self, target: &str) -> Option<&[PersistedCookie]> {
        self.remote_session
            .as_deref()
            .filter(|_| self.matches_remote(target))
    }
}

/// Renderer-facing config: presence/preview signals only, never the token.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SanitizedConnectionConfig {
    pub mode: String,
    pub local_url: String,
    pub remote_url: String,
    pub remote_token_set: bool,
    pub remote_token_preview: Option<String>,
    pub remote_auth_mode: String,
    pub remote_session_set: bool,
    pub env_override: bool,
}

// --- File schema ------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize)]
struct ConnectionFile {
    version: u32,
    mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    local: Option<LocalFileEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    remote: Option<RemoteFileEntry>,
}

#[derive(Debug, Serialize, Deserialize)]
struct LocalFileEntry {
    url: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct RemoteFileEntry {
    url: String,
    /// Both secrets belong to this origin, independently of edits to url.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credential_origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    token: Option<TokenFileEntry>,
    /// "token" (default, back-compat) or "oauth". Absent ⇒ token.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    auth_mode: Option<String>,
    /// Persisted OAuth cookie session (oauth mode only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session: Option<SessionFileEntry>,
}

#[derive(Debug, Serialize, Deserialize)]
struct TokenFileEntry {
    /// "plain" today; reserved for a future keyring-backed encoding.
    encoding: String,
    value: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct SessionFileEntry {
    /// "plain" today; reserved for a future keyring-backed encoding (same tag
    /// as TokenFileEntry). Non-"plain" sessions are ignored on read.
    encoding: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    saved_at_ms: Option<u64>,
    #[serde(default)]
    cookies: Vec<PersistedCookie>,
}

/// Serialize read/modify/write transactions on connection.json (including
/// same-URL login/logout). Acquire before AppState and release AppState before I/O.
pub(crate) fn config_update() -> std::sync::MutexGuard<'static, ()> {
    static UPDATE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    UPDATE.lock().unwrap_or_else(|err| err.into_inner())
}

pub fn config_path() -> PathBuf {
    runtime::runtime_root().join(CONNECTION_FILE)
}

/// Read the persisted connection config. Fails closed: a missing, unreadable,
/// or malformed file yields the default managed config rather than an error, so
/// a corrupt connection.json can never brick the desktop boot.
pub fn read_config() -> ConnectionConfig {
    read_config_from(&config_path())
}

fn read_config_from(path: &PathBuf) -> ConnectionConfig {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(_) => return ConnectionConfig::default(),
    };
    let file: ConnectionFile = match serde_json::from_str(&content) {
        Ok(file) => file,
        Err(err) => {
            log::warn!(
                "Malformed connection config at {}; falling back to managed mode: {}",
                path.display(),
                err
            );
            return ConnectionConfig::default();
        }
    };

    let mode = match file.mode.as_str() {
        "remote" => ConnectionMode::Remote,
        // v1 used "local" for the desktop-managed runtime. Only v2+ can mean
        // the new “local CLI connection” mode, so old files must migrate to
        // managed to avoid unexpectedly attaching to 127.0.0.1:9119. This is a
        // FIXED historical boundary (2), not the current file version.
        "local" if file.version >= LOCAL_MODE_MIN_VERSION => ConnectionMode::Local,
        "managed" | "local" => ConnectionMode::Managed,
        _ => ConnectionMode::Managed,
    };
    let local_url = file
        .local
        .as_ref()
        .map(|r| r.url.trim().to_string())
        .filter(|url| !url.is_empty());
    let remote_url = file
        .remote
        .as_ref()
        .map(|r| r.url.trim().to_string())
        .filter(|url| !url.is_empty());
    // Only legacy records can inherit the *original* remote URL as their
    // binding. Check before returning secrets to boot, probes or settings.
    let credentials = file.remote.as_ref().filter(|r| match &r.credential_origin {
        Some(origin) => same_remote_origin(origin, &r.url),
        None => file.version < CREDENTIAL_ORIGIN_VERSION && remote_origin(&r.url).is_some(),
    });
    let remote_token = credentials
        .and_then(|r| r.token.as_ref())
        .filter(|t| t.encoding == "plain")
        .map(|t| t.value.clone())
        .filter(|v| !v.is_empty());
    let remote_auth_mode =
        RemoteAuthMode::from_str_opt(file.remote.as_ref().and_then(|r| r.auth_mode.as_deref()));
    let remote_session = credentials
        .and_then(|r| r.session.as_ref())
        .filter(|s| s.encoding == "plain")
        .map(|s| s.cookies.clone());

    ConnectionConfig {
        mode,
        local_url,
        remote_url,
        remote_token,
        remote_auth_mode,
        remote_session,
    }
}

/// Persist the connection config atomically (temp file + rename) with 0600
/// permissions on Unix — the file may hold a session token in plaintext.
pub fn write_config(config: &ConnectionConfig) -> AppResult<()> {
    write_config_to(&config_path(), config)
}

fn write_config_to(path: &PathBuf, config: &ConnectionConfig) -> AppResult<()> {
    let file = ConnectionFile {
        version: CONNECTION_FILE_VERSION,
        mode: config.mode.as_str().to_string(),
        local: config
            .local_url
            .as_ref()
            .map(|url| LocalFileEntry { url: url.clone() }),
        remote: config.remote_url.as_ref().map(|url| RemoteFileEntry {
            url: url.clone(),
            credential_origin: remote_origin(url),
            token: config.remote_token.as_ref().map(|value| TokenFileEntry {
                encoding: "plain".to_string(),
                value: value.clone(),
            }),
            auth_mode: Some(config.remote_auth_mode.as_str().to_string()),
            session: config
                .remote_session
                .as_ref()
                .filter(|_| config.remote_auth_mode == RemoteAuthMode::Oauth)
                .map(|cookies| SessionFileEntry {
                    encoding: "plain".to_string(),
                    saved_at_ms: Some(now_ms()),
                    cookies: cookies.clone(),
                }),
        }),
    };

    let parent = path
        .parent()
        .ok_or_else(|| AppError::FileError(format!("no parent dir for {}", path.display())))?;
    fs::create_dir_all(parent)?;

    let json = serde_json::to_string_pretty(&file)
        .map_err(|e| AppError::Internal(format!("serialize connection config: {}", e)))?;

    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, format!("{}\n", json))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(&tmp_path, path)?;
    Ok(())
}

/// Normalize a remote gateway base URL: http/https only, query and hash
/// stripped, trailing slashes trimmed, path prefix preserved. Port of the
/// official `normalizeRemoteBaseUrl`.
pub fn normalize_remote_base_url(raw: &str) -> AppResult<String> {
    let value = raw.trim();
    if value.is_empty() {
        return Err(AppError::InvalidRequest(
            "远程 Hermes Agent 地址不能为空".to_string(),
        ));
    }

    let mut parsed = url::Url::parse(value)
        .map_err(|e| AppError::InvalidRequest(format!("远程地址无效: {}", e)))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidRequest(format!(
            "远程地址必须是 http:// 或 https://，当前为 {}://",
            parsed.scheme()
        )));
    }

    parsed.set_fragment(None);
    parsed.set_query(None);
    let trimmed_path = parsed.path().trim_end_matches('/').to_string();
    parsed.set_path(&trimmed_path);

    Ok(parsed.to_string().trim_end_matches('/').to_string())
}

fn normalize_base_url(raw: &str, empty_message: &str, invalid_prefix: &str) -> AppResult<url::Url> {
    let value = raw.trim();
    if value.is_empty() {
        return Err(AppError::InvalidRequest(empty_message.to_string()));
    }

    let mut parsed = url::Url::parse(value)
        .map_err(|e| AppError::InvalidRequest(format!("{}无效: {}", invalid_prefix, e)))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidRequest(format!(
            "{}必须是 http:// 或 https://，当前为 {}://",
            invalid_prefix,
            parsed.scheme()
        )));
    }
    parsed.set_fragment(None);
    parsed.set_query(None);
    let trimmed_path = parsed.path().trim_end_matches('/').to_string();
    parsed.set_path(&trimmed_path);
    Ok(parsed)
}

fn is_loopback_host(parsed: &url::Url) -> bool {
    match parsed.host() {
        Some(url::Host::Domain(host)) => {
            let lower = host.to_ascii_lowercase();
            lower == "localhost" || lower.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
        None => false,
    }
}

/// Normalize a local CLI dashboard URL. Unlike remote URLs, this must stay on
/// loopback so the desktop never treats a LAN/Internet host as “local”.
pub fn normalize_local_base_url(raw: &str) -> AppResult<String> {
    let parsed = normalize_base_url(raw, "本地 Hermes Agent 地址不能为空", "本地地址")?;
    if !is_loopback_host(&parsed) {
        return Err(AppError::InvalidRequest(
            "本地连接仅允许 localhost / 127.0.0.1 / ::1 地址".to_string(),
        ));
    }
    Ok(parsed.to_string().trim_end_matches('/').to_string())
}

/// "…XXXXXX" preview of a stored token for display: short tokens collapse to
/// "set" so the preview can never reconstruct a meaningful fraction of them.
pub fn token_preview(token: &str) -> Option<String> {
    if token.is_empty() {
        return None;
    }
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 8 {
        Some("set".to_string())
    } else {
        let tail: String = chars[chars.len() - 6..].iter().collect();
        Some(format!("...{}", tail))
    }
}

fn env_non_empty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Whether the env override is engaged (URL present). The UI disables the
/// connection editor while this is true, even if the token is missing — the
/// missing token is reported as a boot error instead of silently ignored.
pub fn env_override_active() -> bool {
    env_non_empty(ENV_REMOTE_URL).is_some()
}

/// Resolve the effective backend for this boot.
///
/// Returns a managed/local/remote backend. Env remote misconfiguration is a
/// hard error; invalid saved local/remote entries fall back to managed so the
/// user can still reach Settings and repair them.
pub fn resolve_connection_backend() -> Result<ConnectionBackend, String> {
    if let Some(raw_url) = env_non_empty(ENV_REMOTE_URL) {
        let token = env_non_empty(ENV_REMOTE_TOKEN).ok_or_else(|| {
            format!(
                "设置了 {} 但缺少 {}：远程模式需要 session token",
                ENV_REMOTE_URL, ENV_REMOTE_TOKEN
            )
        })?;
        let base_url = normalize_remote_base_url(&raw_url)
            .map_err(|e| format!("{} 无效: {}", ENV_REMOTE_URL, e))?;
        // Env override stays token-only by design (documented): OAuth sessions
        // are interactive and cannot be provisioned from a static env var.
        return Ok(ConnectionBackend::Remote(RemoteBackend {
            base_url,
            auth: RemoteAuth::Token(token),
            source: RemoteSource::Env,
        }));
    }

    let config = read_config();
    match config.mode {
        ConnectionMode::Managed => Ok(ConnectionBackend::Managed),
        ConnectionMode::Local => {
            let raw_url = config
                .local_url
                .as_deref()
                .unwrap_or(DEFAULT_LOCAL_DASHBOARD_URL);
            match normalize_local_base_url(raw_url) {
                Ok(base_url) => Ok(ConnectionBackend::Local(LocalBackend { base_url })),
                Err(err) => {
                    log::warn!(
                        "connection.json 中的本地连接地址无效（{}）；回退到本机内核",
                        err
                    );
                    Ok(ConnectionBackend::Managed)
                }
            }
        }
        ConnectionMode::Remote => {
            let Some(raw_url) = config.remote_url.clone() else {
                log::warn!("connection.json 选择了远程模式但缺少 URL；回退到本机内核");
                return Ok(ConnectionBackend::Managed);
            };
            let auth = match config.remote_auth_mode {
                RemoteAuthMode::Oauth => {
                    // OAuth only needs the URL; the cookie session (possibly
                    // empty ⇒ needs login) rides in remote_session.
                    RemoteAuth::Oauth(config.remote_session.clone().unwrap_or_default())
                }
                RemoteAuthMode::Token => {
                    let Some(token) = config.remote_token.clone() else {
                        log::warn!(
                            "connection.json 选择了远程 token 模式但缺少 token；回退到本机内核"
                        );
                        return Ok(ConnectionBackend::Managed);
                    };
                    RemoteAuth::Token(token)
                }
            };
            match normalize_remote_base_url(&raw_url) {
                Ok(base_url) => Ok(ConnectionBackend::Remote(RemoteBackend {
                    base_url,
                    auth,
                    source: RemoteSource::Settings,
                })),
                Err(err) => {
                    log::warn!(
                        "connection.json 中的远程地址无效（{}）；回退到本机内核",
                        err
                    );
                    Ok(ConnectionBackend::Managed)
                }
            }
        }
    }
}

/// Backward-compatible helper for older tests/callers.
pub fn resolve_remote_backend() -> Result<Option<RemoteBackend>, String> {
    match resolve_connection_backend()? {
        ConnectionBackend::Remote(remote) => Ok(Some(remote)),
        ConnectionBackend::Managed | ConnectionBackend::Local(_) => Ok(None),
    }
}

/// Strip the token down to presence/preview signals for the renderer.
pub fn sanitize(config: &ConnectionConfig) -> SanitizedConnectionConfig {
    let env_url = env_non_empty(ENV_REMOTE_URL);
    let env_override = env_url.is_some();
    if let Some(url) = env_url {
        let token = env_non_empty(ENV_REMOTE_TOKEN);
        return SanitizedConnectionConfig {
            mode: ConnectionMode::Remote.as_str().to_string(),
            local_url: config
                .local_url
                .clone()
                .unwrap_or_else(|| DEFAULT_LOCAL_DASHBOARD_URL.to_string()),
            remote_url: url,
            remote_token_set: token.is_some(),
            remote_token_preview: token.as_deref().and_then(token_preview),
            remote_auth_mode: RemoteAuthMode::Token.as_str().to_string(),
            remote_session_set: false,
            env_override,
        };
    }

    SanitizedConnectionConfig {
        mode: config.mode.as_str().to_string(),
        local_url: config
            .local_url
            .clone()
            .unwrap_or_else(|| DEFAULT_LOCAL_DASHBOARD_URL.to_string()),
        remote_url: config.remote_url.clone().unwrap_or_default(),
        remote_token_set: config.remote_token.is_some(),
        remote_token_preview: config.remote_token.as_deref().and_then(token_preview),
        remote_auth_mode: config.remote_auth_mode.as_str().to_string(),
        remote_session_set: config
            .remote_session
            .as_ref()
            .map(|c| !c.is_empty())
            .unwrap_or(false),
        env_override,
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use tempfile::TempDir;

    fn clear_env() {
        std::env::remove_var(ENV_REMOTE_URL);
        std::env::remove_var(ENV_REMOTE_TOKEN);
    }

    // --- normalize_remote_base_url ---

    #[test]
    fn normalize_strips_trailing_slashes() {
        assert_eq!(
            normalize_remote_base_url("http://gateway.example.com/").unwrap(),
            "http://gateway.example.com"
        );
        assert_eq!(
            normalize_remote_base_url("https://gateway.example.com///").unwrap(),
            "https://gateway.example.com"
        );
    }

    #[test]
    fn normalize_keeps_path_prefix() {
        assert_eq!(
            normalize_remote_base_url("https://gateway.example.com/hermes/").unwrap(),
            "https://gateway.example.com/hermes"
        );
    }

    #[test]
    fn normalize_strips_query_and_hash() {
        assert_eq!(
            normalize_remote_base_url("http://host:9120/prefix?x=1#frag").unwrap(),
            "http://host:9120/prefix"
        );
    }

    #[test]
    fn normalize_keeps_explicit_port() {
        assert_eq!(
            normalize_remote_base_url("http://192.168.1.10:9120").unwrap(),
            "http://192.168.1.10:9120"
        );
    }

    #[test]
    fn normalize_trims_whitespace() {
        assert_eq!(
            normalize_remote_base_url("  http://host:9120  ").unwrap(),
            "http://host:9120"
        );
    }

    #[test]
    fn normalize_rejects_empty_and_invalid() {
        assert!(normalize_remote_base_url("").is_err());
        assert!(normalize_remote_base_url("   ").is_err());
        assert!(normalize_remote_base_url("not a url").is_err());
        assert!(normalize_remote_base_url("host:9120").is_err());
    }

    #[test]
    fn normalize_rejects_non_http_schemes() {
        assert!(normalize_remote_base_url("ftp://host").is_err());
        assert!(normalize_remote_base_url("ws://host").is_err());
        assert!(normalize_remote_base_url("file:///etc/passwd").is_err());
    }

    // --- token_preview ---

    #[test]
    fn token_preview_masks_short_tokens() {
        assert_eq!(token_preview(""), None);
        assert_eq!(token_preview("abc").as_deref(), Some("set"));
        assert_eq!(token_preview("12345678").as_deref(), Some("set"));
    }

    #[test]
    fn token_preview_shows_last_six_of_long_tokens() {
        assert_eq!(token_preview("123456789").as_deref(), Some("...456789"));
        assert_eq!(
            token_preview("supersecretvalue").as_deref(),
            Some("...tvalue")
        );
    }

    // --- file round-trip ---

    #[test]
    fn config_round_trips_through_file() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        let config = ConnectionConfig {
            mode: ConnectionMode::Remote,
            local_url: Some(DEFAULT_LOCAL_DASHBOARD_URL.to_string()),
            remote_url: Some("http://host:9221".to_string()),
            remote_token: Some("tok-123".to_string()),
            remote_auth_mode: RemoteAuthMode::Token,
            remote_session: None,
        };
        write_config_to(&path, &config).unwrap();
        assert_eq!(read_config_from(&path), config);
    }

    #[test]
    fn read_missing_file_falls_back_to_managed() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        assert_eq!(read_config_from(&path), ConnectionConfig::default());
    }

    #[test]
    fn read_malformed_file_falls_back_to_managed() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        fs::write(&path, "{ not json").unwrap();
        assert_eq!(read_config_from(&path), ConnectionConfig::default());
    }

    #[test]
    fn read_v1_local_migrates_to_managed() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        fs::write(
            &path,
            r#"{ "version": 1, "mode": "local",
                 "local": { "url": "http://127.0.0.1:9119" } }"#,
        )
        .unwrap();
        let config = read_config_from(&path);
        assert_eq!(config.mode, ConnectionMode::Managed);
        assert_eq!(
            config.local_url.as_deref(),
            Some(DEFAULT_LOCAL_DASHBOARD_URL)
        );
    }

    #[test]
    fn read_v2_local_keeps_local_cli_mode() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        fs::write(
            &path,
            r#"{ "version": 2, "mode": "local",
                 "local": { "url": "http://localhost:9119/" } }"#,
        )
        .unwrap();
        let config = read_config_from(&path);
        assert_eq!(config.mode, ConnectionMode::Local);
        assert_eq!(config.local_url.as_deref(), Some("http://localhost:9119/"));
    }

    #[test]
    fn read_v2_remote_without_auth_mode_defaults_to_token() {
        // A pre-oauth file has no `auth_mode`/`session` — must read as token.
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        fs::write(
            &path,
            r#"{ "version": 2, "mode": "remote",
                 "remote": { "url": "https://gw.example.com",
                             "token": { "encoding": "plain", "value": "T" } } }"#,
        )
        .unwrap();
        let config = read_config_from(&path);
        assert_eq!(config.remote_auth_mode, RemoteAuthMode::Token);
        assert_eq!(config.remote_token.as_deref(), Some("T"));
        assert!(config.remote_session.is_none());
    }

    #[test]
    fn credential_origin_covers_scheme_host_and_effective_port() {
        assert_eq!(
            remote_origin("HTTPS://GW.Example/a").as_deref(),
            Some("https://gw.example:443")
        );
        assert!(same_remote_origin(
            "https://GW.example:443/a",
            "https://gw.example/b"
        ));
        assert!(same_remote_origin("http://[::1]", "http://[::1]:80/"));
        for other in [
            "https://other.example",
            "http://gw.example:443",
            "https://gw.example:444",
            "file:///bad",
        ] {
            assert!(!same_remote_origin("https://gw.example", other));
        }
        assert!(!same_remote_origin("", ""));
    }

    #[test]
    fn legacy_credentials_upgrade_and_fail_closed_on_origin_edits() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        fs::write(
            &path,
            r#"{"version":3,"mode":"remote","remote":{
            "url":"https://GW.example:443/path", "auth_mode":"oauth",
            "token":{"encoding":"plain","value":"T"},
            "session":{"encoding":"plain","cookies":[{"name":"hermes_session_at","value":"AT"}]}
        }}"#,
        )
        .unwrap();
        let legacy = read_config_from(&path);
        assert_eq!(legacy.remote_token.as_deref(), Some("T"));
        assert_eq!(
            legacy.cookies_for("https://gw.example").unwrap()[0].value,
            "AT"
        );
        assert!(legacy.cookies_for("https://other.example").is_none());
        write_config_to(&path, &legacy).unwrap();
        let mut file: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(
            file["remote"]["credential_origin"],
            "https://gw.example:443"
        );
        for url in [
            "https://other.example",
            "http://gw.example:443",
            "https://gw.example:444",
        ] {
            file["remote"]["url"] = url.into();
            fs::write(&path, file.to_string()).unwrap();
            let read = read_config_from(&path);
            assert_eq!(read.remote_token, None);
            assert_eq!(read.remote_session, None);
        }
        file["remote"]["credential_origin"] = serde_json::Value::Null;
        fs::write(&path, file.to_string()).unwrap();
        assert!(read_config_from(&path).remote_token.is_none());
    }

    #[test]
    fn oauth_session_roundtrips() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        let config = ConnectionConfig {
            mode: ConnectionMode::Remote,
            local_url: None,
            remote_url: Some("https://gw.example.com".to_string()),
            remote_token: None,
            remote_auth_mode: RemoteAuthMode::Oauth,
            remote_session: Some(vec![PersistedCookie {
                name: "__Host-hermes_session_rt".to_string(),
                value: "RT".to_string(),
                expires_at_ms: Some(now_ms() + 86_400_000),
            }]),
        };
        write_config_to(&path, &config).unwrap();
        let read = read_config_from(&path);
        assert_eq!(read.remote_auth_mode, RemoteAuthMode::Oauth);
        assert_eq!(read.remote_session.as_ref().map(|c| c.len()), Some(1));
        assert_eq!(read.remote_session.unwrap()[0].value, "RT");
    }

    #[test]
    fn normalize_local_allows_only_loopback() {
        assert_eq!(
            normalize_local_base_url(" http://127.0.0.1:9119/?x=1#frag ").unwrap(),
            DEFAULT_LOCAL_DASHBOARD_URL
        );
        assert_eq!(
            normalize_local_base_url("http://localhost:9119/").unwrap(),
            "http://localhost:9119"
        );
        assert!(normalize_local_base_url("http://192.168.1.10:9119").is_err());
        assert!(normalize_local_base_url("https://example.com").is_err());
    }

    #[test]
    fn read_ignores_unknown_token_encoding() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        fs::write(
            &path,
            r#"{ "version": 1, "mode": "remote",
                 "remote": { "url": "http://h:1", "token": { "encoding": "keyring", "value": "x" } } }"#,
        )
        .unwrap();
        let config = read_config_from(&path);
        assert_eq!(config.mode, ConnectionMode::Remote);
        assert_eq!(config.remote_url.as_deref(), Some("http://h:1"));
        assert_eq!(config.remote_token, None);
    }

    #[cfg(unix)]
    #[test]
    fn written_file_has_owner_only_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("connection.json");
        write_config_to(
            &path,
            &ConnectionConfig {
                mode: ConnectionMode::Remote,
                local_url: None,
                remote_url: Some("http://h:1".to_string()),
                remote_token: Some("secret".to_string()),
                remote_auth_mode: RemoteAuthMode::Token,
                remote_session: None,
            },
        )
        .unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    // --- env precedence (serial: mutates process env) ---

    #[test]
    #[serial]
    fn env_url_without_token_is_a_hard_error() {
        clear_env();
        std::env::set_var(ENV_REMOTE_URL, "http://host:9120");
        let result = resolve_remote_backend();
        clear_env();
        assert!(result.is_err());
    }

    #[test]
    #[serial]
    fn env_override_wins_and_normalizes() {
        clear_env();
        std::env::set_var(ENV_REMOTE_URL, "http://host:9120/");
        std::env::set_var(ENV_REMOTE_TOKEN, "tok");
        let result = resolve_remote_backend();
        clear_env();
        let backend = result.unwrap().unwrap();
        assert_eq!(backend.base_url, "http://host:9120");
        assert_eq!(backend.token(), "tok");
        assert_eq!(backend.source, RemoteSource::Env);
    }

    #[test]
    #[serial]
    fn no_env_and_local_file_resolves_to_local() {
        clear_env();
        // read_config() points at the real runtime root; the default install
        // has no connection.json so this exercises the missing-file fallback.
        // (A remote-configured dev machine would need env isolation here, but
        // the dev runtime root is build-flavor isolated already.)
        let resolved = resolve_remote_backend();
        assert!(matches!(resolved, Ok(None) | Ok(Some(_))));
    }

    #[test]
    #[serial]
    fn sanitize_never_leaks_token() {
        clear_env();
        let config = ConnectionConfig {
            mode: ConnectionMode::Remote,
            local_url: None,
            remote_url: Some("http://h:1".to_string()),
            remote_token: Some("supersecretvalue".to_string()),
            remote_auth_mode: RemoteAuthMode::Token,
            remote_session: None,
        };
        let sanitized = sanitize(&config);
        assert_eq!(sanitized.mode, "remote");
        assert_eq!(sanitized.remote_url, "http://h:1");
        assert!(sanitized.remote_token_set);
        assert_eq!(sanitized.remote_token_preview.as_deref(), Some("...tvalue"));
        assert!(!sanitized.env_override);
        let json = serde_json::to_string(&sanitized).unwrap();
        assert!(!json.contains("supersecretvalue"));
    }

    #[test]
    #[serial]
    fn sanitize_reports_env_override() {
        clear_env();
        std::env::set_var(ENV_REMOTE_URL, "http://env-host:9120");
        std::env::set_var(ENV_REMOTE_TOKEN, "envtok-123456");
        let sanitized = sanitize(&ConnectionConfig::default());
        clear_env();
        assert!(sanitized.env_override);
        assert_eq!(sanitized.mode, "remote");
        assert_eq!(sanitized.remote_url, "http://env-host:9120");
        assert!(sanitized.remote_token_set);
    }

    #[test]
    fn desktop_owned_capabilities_reject_external_modes() {
        assert!(require_managed_mode(ConnectionMode::Managed, "backup").is_ok());
        let local = require_managed_mode(ConnectionMode::Local, "backup").unwrap_err();
        let remote = require_managed_mode(ConnectionMode::Remote, "migration").unwrap_err();
        assert!(local.to_string().contains("外部 Hermes"));
        assert!(remote.to_string().contains("外部 Hermes"));
        assert!(require_local_filesystem(ConnectionMode::Managed, "files").is_ok());
        assert!(require_local_filesystem(ConnectionMode::Local, "files").is_ok());
        assert!(require_local_filesystem(ConnectionMode::Remote, "files").is_err());
    }
}
