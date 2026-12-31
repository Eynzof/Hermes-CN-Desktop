//! External dashboard probes, Local token discovery and shared WS URLs.
use regex::Regex;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

const PROBE_TIMEOUT: Duration = Duration::from_millis(900);
const SESSION_TOKEN_TIMEOUT: Duration = Duration::from_secs(3);
const ATTACHED_DASHBOARD_TIMEOUT: Duration = Duration::from_secs(5);
static SESSION_TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"__HERMES_SESSION_TOKEN__="([^"]+)""#).expect("valid session token regex")
});
static PROBE_HTTP_CLIENT: LazyLock<crate::network_proxy::GatewayClients> = LazyLock::new(|| {
    crate::network_proxy::GatewayClients::new(|| reqwest::Client::builder().timeout(PROBE_TIMEOUT))
});
static SESSION_TOKEN_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(SESSION_TOKEN_TIMEOUT)
        .build()
        .expect("valid dashboard session token HTTP client")
});
static ATTACHED_HTTP_CLIENT: LazyLock<crate::network_proxy::GatewayClients> = LazyLock::new(|| {
    crate::network_proxy::GatewayClients::new(|| {
        reqwest::Client::builder().timeout(ATTACHED_DASHBOARD_TIMEOUT)
    })
});

fn probe_dashboard_port(api_base_url: &str) -> bool {
    let parsed = match url::Url::parse(api_base_url) {
        Ok(url) => url,
        Err(err) => {
            log::debug!("Invalid dashboard probe URL {}: {}", api_base_url, err);
            return false;
        }
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let port = parsed.port_or_known_default().unwrap_or(80);
    let Some(addr) = (host, port)
        .to_socket_addrs()
        .ok()
        .and_then(|mut addrs| addrs.next())
    else {
        return false;
    };
    TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).is_ok()
}

/// Check if a compatible dashboard status endpoint is reachable at the given
/// base URL. Returns true if /api/status responds with 2xx or 401.
pub async fn probe_dashboard(api_base_url: &str) -> bool {
    let url = format!("{}/api/status", api_base_url);

    match PROBE_HTTP_CLIENT
        .for_url(api_base_url)
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(res) => res.status().is_success() || res.status().as_u16() == 401,
        Err(_) => false,
    }
}

/// More tolerant probe for an already-running local/remote dashboard we do not
/// own. The normal readiness probe is intentionally short so managed startup
/// loops remain responsive, but a user CLI dashboard can briefly spend more
/// than 900ms in `/api/status` while spawning TUI sidecars or loading plugins.
/// Treat that as transient instead of reporting "9119 unreachable".
pub async fn probe_attached_dashboard(api_base_url: &str) -> bool {
    let url = format!("{}/api/status", api_base_url);

    for attempt in 0..3 {
        match ATTACHED_HTTP_CLIENT
            .for_url(api_base_url)
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await
        {
            Ok(res) if res.status().is_success() || res.status().as_u16() == 401 => {
                return true;
            }
            Ok(res) => {
                log::debug!(
                    "Attached dashboard probe at {} returned HTTP {}",
                    api_base_url,
                    res.status()
                );
            }
            Err(err) => {
                log::debug!(
                    "Attached dashboard probe attempt {} at {} failed: {}",
                    attempt + 1,
                    api_base_url,
                    err
                );
            }
        }
        if attempt < 2 {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    if probe_dashboard_port(api_base_url) {
        log::warn!(
            "Attached dashboard port is listening at {}, but /api/status did not answer within {:?}",
            api_base_url,
            ATTACHED_DASHBOARD_TIMEOUT
        );
    }
    false
}

/// Probe the upstream-native `/api/ws` gateway by actually completing a
/// WebSocket handshake (the route is a WS upgrade, so it never appears in
/// openapi.json — an HTTP GET can't verify it). The connection is dropped
/// immediately after the handshake; the server reaps the orphan transport.
pub async fn dashboard_supports_ws(api_base_url: &str, token: Option<&str>) -> bool {
    dashboard_supports_ws_url(&build_gateway_url(api_base_url, token)).await
}

/// WS handshake probe for a gated gateway using a freshly-minted ticket.
pub async fn dashboard_supports_ws_ticket(api_base_url: &str, ticket: &str) -> bool {
    dashboard_supports_ws_url(&build_gateway_ws_url_with_ticket(api_base_url, ticket)).await
}

async fn dashboard_supports_ws_url(url: &str) -> bool {
    matches!(
        tokio::time::timeout(
            std::time::Duration::from_secs(4),
            tokio_tungstenite::connect_async(url.to_string()),
        )
        .await,
        Ok(Ok(_))
    )
}

/// Tolerant HERMES_HOME lookup for attached local dashboards. This mirrors
/// `probe_attached_dashboard` so a busy CLI dashboard does not make the
/// desktop fall back to its managed runtime data root.
pub async fn fetch_attached_dashboard_hermes_home(api_base_url: &str) -> Option<String> {
    let url = format!("{}/api/status", api_base_url);

    for attempt in 0..3 {
        match ATTACHED_HTTP_CLIENT
            .for_url(api_base_url)
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await
        {
            Ok(res) => match res.json::<serde_json::Value>().await {
                Ok(data) => {
                    if let Some(home) = data
                        .get("hermes_home")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                        .filter(|s| !s.trim().is_empty())
                    {
                        return Some(home);
                    }
                }
                Err(err) => {
                    log::debug!(
                        "Attached dashboard hermes_home parse attempt {} at {} failed: {}",
                        attempt + 1,
                        api_base_url,
                        err
                    );
                }
            },
            Err(err) => {
                log::debug!(
                    "Attached dashboard hermes_home attempt {} at {} failed: {}",
                    attempt + 1,
                    api_base_url,
                    err
                );
            }
        }
        if attempt < 2 {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    None
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostServeRecord {
    role: String,
    pid: u32,
    #[serde(default)]
    host: String,
    port: Option<u16>,
    protocol_version: u32,
    #[serde(default)]
    token_fingerprint: String,
}

#[derive(Debug, Deserialize)]
struct HostIdentityResponse {
    #[serde(default)]
    ok: bool,
    pid: u32,
    role: String,
}

fn is_loopback_target_url(parsed: &url::Url) -> bool {
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    match parsed.host() {
        Some(url::Host::Domain(host)) => {
            let lower = host.to_ascii_lowercase();
            lower == "localhost" || lower.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => std::net::IpAddr::V6(ip).is_loopback(),
        None => false,
    }
}

fn is_loopback_dialable_bind_host(host: &str) -> bool {
    let normalized = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    matches!(
        normalized.as_str(),
        "" | "0.0.0.0" | "::" | "*" | "127.0.0.1" | "::1" | "localhost"
    )
}

fn sha256_token_fingerprint(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let mut hex = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[cfg(unix)]
fn is_owned_regular_file(path: &Path, expected_uid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;

    match fs::symlink_metadata(path) {
        Ok(meta) => meta.file_type().is_file() && meta.uid() == expected_uid,
        Err(_) => false,
    }
}

#[cfg(unix)]
fn is_owned_dir(path: &Path, expected_uid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;

    match fs::metadata(path) {
        Ok(meta) => meta.is_dir() && meta.uid() == expected_uid,
        Err(_) => false,
    }
}

/// Read the same-OS-user `host-serve.json` + `host-serve.token` published by
/// Core `gateway/host_rendezvous.py`, returning `(pid, token)` only when the
/// record is valid, loopback-dialable, matches `target_port`, and its token
/// matches `tokenFingerprint`.
fn read_host_rendezvous_candidate(api_base_url: &str, lock_dir: &Path) -> Option<(u32, String)> {
    let parsed = url::Url::parse(api_base_url).ok()?;
    if !is_loopback_target_url(&parsed) {
        return None;
    }
    let target_port = parsed.port_or_known_default()?;

    let record_path = lock_dir.join("host-serve.json");
    let token_path = lock_dir.join("host-serve.token");

    #[cfg(unix)]
    {
        let uid = unsafe { libc::geteuid() };
        if !is_owned_dir(lock_dir, uid)
            || !is_owned_regular_file(&record_path, uid)
            || !is_owned_regular_file(&token_path, uid)
        {
            return None;
        }
    }
    #[cfg(not(unix))]
    {
        if !record_path.is_file() || !token_path.is_file() {
            return None;
        }
    }

    let raw_record = fs::read_to_string(&record_path).ok()?;
    let record: HostServeRecord =
        serde_json::from_str(raw_record.trim_start_matches('\u{feff}')).ok()?;
    if record.protocol_version != 1
        || record.role != "serve"
        || record.pid == 0
        || record.port != Some(target_port)
        || !is_loopback_dialable_bind_host(&record.host)
        || record.token_fingerprint.is_empty()
    {
        return None;
    }

    let raw_token = fs::read_to_string(&token_path).ok()?;
    let token = raw_token.trim_start_matches('\u{feff}').trim().to_string();
    if token.is_empty() {
        return None;
    }
    if sha256_token_fingerprint(&token) != record.token_fingerprint {
        return None;
    }

    Some((record.pid, token))
}

async fn verify_host_rendezvous_identity(
    api_base_url: &str,
    expected_pid: u32,
    token: &str,
) -> bool {
    let url = format!("{}/api/host/identity", api_base_url.trim_end_matches('/'));
    let Ok(res) = SESSION_TOKEN_HTTP_CLIENT
        .get(&url)
        .header("Accept", "application/json")
        .header("X-Hermes-Session-Token", token)
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
    else {
        return false;
    };
    if !res.status().is_success() {
        return false;
    }
    let Ok(identity) = res.json::<HostIdentityResponse>().await else {
        return false;
    };
    identity.ok && identity.role == "serve" && identity.pid == expected_pid
}

async fn fetch_session_token_from_host_rendezvous(
    api_base_url: &str,
    lock_dir: &Path,
) -> Option<String> {
    let (pid, token) = read_host_rendezvous_candidate(api_base_url, lock_dir)?;
    if verify_host_rendezvous_identity(api_base_url, pid, &token).await {
        Some(token)
    } else {
        None
    }
}

async fn fetch_session_token_from_html(api_base_url: &str) -> Option<String> {
    let url = format!("{}/", api_base_url.trim_end_matches('/'));

    let res = SESSION_TOKEN_HTTP_CLIENT
        .get(&url)
        .header("Accept", "text/html")
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let html = res.text().await.ok()?;
    SESSION_TOKEN_RE.captures(&html).map(|c| c[1].to_string())
}

/// Fetch the session token for a loopback dashboard.
///
/// Core v1.0+ no longer embeds `__HERMES_SESSION_TOKEN__` into public HTML
/// (`GET /`) and instead publishes a same-OS-user `host-serve.json` +
/// `host-serve.token` pair under `gateway_lock_dir()`, verified via
/// `GET /api/host/identity`. Fall back to legacy HTML extraction only when no
/// matching live rendezvous owner is found (older Core versions).
pub async fn fetch_session_token(api_base_url: &str) -> Option<String> {
    let lock_dir = crate::process::runtime::gateway_lock_dir();
    if let Some(token) = fetch_session_token_from_host_rendezvous(api_base_url, &lock_dir).await {
        return Some(token);
    }
    fetch_session_token_from_html(api_base_url).await
}

/// Build a WebSocket gateway URL from the dashboard API base URL.
pub fn build_gateway_url(api_base_url: &str, token: Option<&str>) -> String {
    let ws_url = api_base_url
        .replace("http://", "ws://")
        .replace("https://", "wss://");
    match token {
        Some(t) => format!(
            "{}/api/ws?token={}",
            ws_url.trim_end_matches('/'),
            urlencoding::encode(t)
        ),
        None => format!("{}/api/ws", ws_url.trim_end_matches('/')),
    }
}

/// Build the gated `/api/ws?ticket=` URL for an OAuth remote. Mirrors the
/// official desktop's `buildGatewayWsUrlWithTicket`; the ticket is single-use
/// and short-lived, so callers mint a fresh one per (re)connect.
pub fn build_gateway_ws_url_with_ticket(api_base_url: &str, ticket: &str) -> String {
    let ws_url = api_base_url
        .replace("http://", "ws://")
        .replace("https://", "wss://");
    format!(
        "{}/api/ws?ticket={}",
        ws_url.trim_end_matches('/'),
        urlencoding::encode(ticket)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gateway_url_without_token() {
        assert_eq!(
            build_gateway_url("http://127.0.0.1:9119", None),
            "ws://127.0.0.1:9119/api/ws"
        );
    }

    #[test]
    fn gateway_url_with_token_is_appended() {
        assert_eq!(
            build_gateway_url("http://127.0.0.1:9119", Some("abc123")),
            "ws://127.0.0.1:9119/api/ws?token=abc123"
        );
    }

    #[test]
    fn gateway_url_encodes_token_query_value() {
        assert_eq!(
            build_gateway_url("http://127.0.0.1:9119", Some("token with space&x=y")),
            "ws://127.0.0.1:9119/api/ws?token=token%20with%20space%26x%3Dy"
        );
    }

    #[test]
    fn gateway_url_promotes_https_to_wss() {
        assert_eq!(
            build_gateway_url("https://example.com:443", Some("tok")),
            "wss://example.com:443/api/ws?token=tok"
        );
    }

    #[test]
    fn gateway_url_does_not_promote_other_schemes() {
        // Only http/https are rewritten — anything else passes through.
        let out = build_gateway_url("file:///local", None);
        assert_eq!(out, "file:///local/api/ws");
    }
}
