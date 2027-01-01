// HTTP proxy commands: api_request, external_request, upload_file.
//
// Replaces the Electron ipcMain handlers at
// hermes-cn-ui-v1/apps/desktop/src/main/main.ts lines 532-650.
//
// api_request is the most complex: it intercepts certain routes locally
// (session logs, archive, runtime update) and proxies everything else
// to the hermes dashboard with auth header injection.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::LazyLock;
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::State;

mod profile_guard;
pub(crate) use profile_guard::check_ws_frame;

use crate::cron_runs;
use crate::error::AppError;
use crate::process::dashboard::fetch_session_token;
use crate::process::gateway_control::{
    GatewayControlError, GatewayTicketPurpose, NativeGatewayClient,
};
use crate::process::ws_dialer::BackendSnapshot;
use crate::session_archive;
use crate::session_log;
use crate::state::AppState;

const SESSION_LOG_ROUTE_PREFIX: &str = "/__hermes_session_log/";
const EXTERNAL_TIMEOUT: Duration = Duration::from_secs(15);
const DASHBOARD_PROXY_TIMEOUT: Duration = Duration::from_secs(30);
const DASHBOARD_AUDIO_PROXY_TIMEOUT: Duration = Duration::from_secs(180);
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_UPLOAD_BYTES: usize = 100 * 1024 * 1024;
const MAX_UPLOAD_BASE64_LEN: usize = MAX_UPLOAD_BYTES.div_ceil(3) * 4;
const MAX_EXTERNAL_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_EXTERNAL_IMAGE_REDIRECTS: usize = 5;
// Dashboard-facing clients never follow redirects: a gated dashboard answers
// unauthenticated requests with 401 JSON, but a misconfigured one could 302 →
// /login. Following that silently would turn a 401 into a 200 whose body is
// login-page HTML (and drop auth headers on a cross-host hop). Fail loud.
static LOOPBACK_PROXY_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(DASHBOARD_PROXY_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("valid loopback proxy client")
});
static REMOTE_PROXY_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(DASHBOARD_PROXY_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("valid remote proxy client")
});

fn proxy_client(remote: bool, base: &str) -> &'static reqwest::Client {
    if remote && !url::Url::parse(base).is_ok_and(|url| crate::network_proxy::loopback(&url)) {
        &REMOTE_PROXY_HTTP_CLIENT
    } else {
        &LOOPBACK_PROXY_HTTP_CLIENT
    }
}

pub(crate) fn external_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .timeout(EXTERNAL_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApiCaller {
    /// Native Tauri WebView IPC caller with owner-level local permissions.
    NativeDesktop,
    /// Loopback Browser Companion caller; must never access owner-only routes.
    BrowserCompanion,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestInput {
    pub path: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default)]
    pub body: Option<String>,
    /// Allow HTTP and private addresses for user-configured model probes and
    /// diagnostics only. Generic external requests must leave this false.
    #[serde(default)]
    pub allow_model_endpoint: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestResult {
    pub ok: bool,
    pub status: u16,
    pub status_text: String,
    pub headers: HashMap<String, String>,
    pub body: String,
    /// Exact raw wire byte length before any UTF-8/BOM decoding (populated on `external_request`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_bytes_len: Option<usize>,
    /// Lowercase hex SHA-256 over the exact raw wire bytes (populated on `external_request`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_sha256: Option<String>,
    /// Base64 of exact raw wire bytes (populated on `external_request` up to 2 MiB).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_body_base64: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadExternalImageInput {
    pub url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadExternalImageResult {
    pub final_url: String,
    pub filename: String,
    pub mime_type: String,
    pub data_base64: String,
    pub size: usize,
}

fn json_result(status: u16, status_text: &str, body: serde_json::Value) -> ApiRequestResult {
    let mut headers = HashMap::new();
    headers.insert("content-type".to_string(), "application/json".to_string());
    ApiRequestResult {
        ok: (200..300).contains(&status),
        status,
        status_text: status_text.to_string(),
        headers,
        body: serde_json::to_string(&body).unwrap_or_default(),
        raw_bytes_len: None,
        raw_sha256: None,
        raw_body_base64: None,
    }
}

/// Owner-only API prefixes that the Browser Companion must never reach.
const OWNER_ONLY_API_PREFIXES: &[&str] = &[
    "/api/webapp-access",
    "/api/webapp/window-ticket",
    "/api/gateway-connections",
    "/api/shutdown",
    "/api/hermes/update",
    "/api/plugins/kanban/dispatch/freeze",
];

fn decode_hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_once(input: &str, strict: bool) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                if strict {
                    return None;
                }
                out.push(bytes[i]);
                i += 1;
                continue;
            }
            match (
                decode_hex_nibble(bytes[i + 1]),
                decode_hex_nibble(bytes[i + 2]),
            ) {
                (Some(hi), Some(lo)) => {
                    let decoded = (hi << 4) | lo;
                    if decoded == 0 {
                        return None;
                    }
                    out.push(decoded);
                    i += 3;
                }
                _ => {
                    if strict {
                        return None;
                    }
                    out.push(bytes[i]);
                    i += 1;
                }
            }
        } else {
            if bytes[i] == 0 {
                return None;
            }
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Normalize a request path (or full URL) for security boundary checks:
/// strip query/fragment, decode up to 3 percent-encoding passes (strict on
/// first pass, rejecting malformed `%` sequences, NUL bytes, or invalid UTF-8),
/// unify backslashes, resolve `.` / `..` segments, collapse repeated slashes,
/// lowercase ASCII, and trim trailing slashes. Returns `None` on malformed
/// input so callers fail closed.
pub(crate) fn normalize_api_path_for_guard(raw_path: &str) -> Option<String> {
    normalized_path(raw_path).map(|path| path.to_ascii_lowercase())
}

// Profile names are case-sensitive even when matching route prefixes.
fn normalized_path(raw_path: &str) -> Option<String> {
    let stripped = if raw_path.starts_with("http://") || raw_path.starts_with("https://") {
        url::Url::parse(raw_path).ok()?.path().to_string()
    } else {
        raw_path
            .split(['?', '#'])
            .next()
            .unwrap_or(raw_path)
            .to_string()
    };

    let mut decoded = percent_decode_once(&stripped, true)?;
    for _ in 0..2 {
        let next = percent_decode_once(&decoded, false)?;
        if next == decoded {
            break;
        }
        decoded = next;
    }

    if decoded.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }

    let unified = decoded.replace('\\', "/");
    let mut segments: Vec<String> = Vec::new();
    for segment in unified.split('/') {
        match segment {
            "" | "." => continue,
            ".." => {
                segments.pop();
            }
            other => segments.push(other.to_owned()),
        }
    }

    if segments.is_empty() {
        Some("/".to_string())
    } else {
        Some(format!("/{}", segments.join("/")))
    }
}

/// True if `raw_path` resolves to an owner-only route (or fails normalization,
/// failing closed).
pub(crate) fn is_owner_only_api_path(raw_path: &str) -> bool {
    let Some(normalized) = normalize_api_path_for_guard(raw_path) else {
        return true;
    };
    OWNER_ONLY_API_PREFIXES.iter().any(|prefix| {
        normalized == *prefix
            || normalized
                .strip_prefix(prefix)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// Extract the URL path component (strip query string).
fn url_path(path: &str) -> String {
    if let Ok(url) = url::Url::parse(&format!("http://x{}", path)) {
        url.path().to_string()
    } else {
        path.split('?').next().unwrap_or(path).to_string()
    }
}

fn is_audio_api_path(path: &str) -> bool {
    url_path(path).starts_with("/api/audio/")
}

fn upload_limit_error() -> AppError {
    AppError::InvalidRequest(format!(
        "上传文件大小超过 {} MB 上限",
        MAX_UPLOAD_BYTES / 1024 / 1024
    ))
}

fn external_image_limit_error() -> AppError {
    AppError::InvalidRequest(format!(
        "外部图片大小超过 {} MB 上限",
        MAX_EXTERNAL_IMAGE_BYTES / 1024 / 1024
    ))
}

fn ensure_upload_base64_size(encoded_len: usize) -> Result<(), AppError> {
    if encoded_len > MAX_UPLOAD_BASE64_LEN {
        return Err(upload_limit_error());
    }
    Ok(())
}

fn ensure_upload_decoded_size(decoded_len: usize) -> Result<(), AppError> {
    if decoded_len > MAX_UPLOAD_BYTES {
        return Err(upload_limit_error());
    }
    Ok(())
}

pub(super) fn is_blocked_external_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || octets[0] == 0
                || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        }
        IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || v6
                    .to_ipv4_mapped()
                    .is_some_and(|v4| is_blocked_external_ip(IpAddr::V4(v4)))
        }
    }
}

fn is_allowed_local_external_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_unspecified(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6
                    .to_ipv4_mapped()
                    .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified())
        }
    }
}

fn is_allowed_local_external_domain(host: &str) -> bool {
    let lower_host = host.trim_end_matches('.').to_ascii_lowercase();
    lower_host == "localhost" || lower_host.ends_with(".localhost")
}

fn is_allowed_local_external_url(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => is_allowed_local_external_domain(host),
        Some(url::Host::Ipv4(ip)) => is_allowed_local_external_ip(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => is_allowed_local_external_ip(IpAddr::V6(ip)),
        None => false,
    }
}

fn validate_external_url_shape(raw: &str) -> Result<url::Url, AppError> {
    let url = url::Url::parse(raw)?;
    let is_local_url = is_allowed_local_external_url(&url);
    if url.scheme() != "https" && !(url.scheme() == "http" && is_local_url) {
        return Err(AppError::InvalidRequest(
            "外部地址仅支持 HTTPS，只有本地地址可使用 HTTP".to_string(),
        ));
    }

    match url
        .host()
        .ok_or_else(|| AppError::InvalidRequest("请填写完整的服务器地址".to_string()))?
    {
        url::Host::Domain(_) => {}
        url::Host::Ipv4(ip) => {
            let ip = IpAddr::V4(ip);
            if !is_allowed_local_external_ip(ip) && is_blocked_external_ip(ip) {
                return Err(AppError::InvalidRequest(
                    "不允许访问此内网或本地地址".to_string(),
                ));
            }
        }
        url::Host::Ipv6(ip) => {
            let ip = IpAddr::V6(ip);
            if !is_allowed_local_external_ip(ip) && is_blocked_external_ip(ip) {
                return Err(AppError::InvalidRequest(
                    "不允许访问此内网或本地地址".to_string(),
                ));
            }
        }
    }

    Ok(url)
}

fn validate_model_endpoint_ip(ip: IpAddr) -> Result<(), AppError> {
    let blocked = match ip.to_canonical() {
        IpAddr::V4(ip) => {
            ip.is_link_local() || ip.is_broadcast() || (ip.octets()[0] == 0 && !ip.is_unspecified())
        }
        IpAddr::V6(ip) => ip.is_unicast_link_local(),
    };
    if blocked {
        return Err(AppError::InvalidRequest(
            "不允许访问此链路本地或元数据地址".into(),
        ));
    }
    Ok(())
}

fn validate_model_endpoint_url_shape(raw: &str) -> Result<url::Url, AppError> {
    let url = url::Url::parse(raw)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::InvalidRequest(
            "模型地址仅支持 HTTP 或 HTTPS".into(),
        ));
    }
    match url.host() {
        Some(url::Host::Domain(_)) => {}
        Some(url::Host::Ipv4(ip)) => validate_model_endpoint_ip(ip.into())?,
        Some(url::Host::Ipv6(ip)) => validate_model_endpoint_ip(ip.into())?,
        None => return Err(AppError::InvalidRequest("请填写完整的服务器地址".into())),
    }
    Ok(url)
}

fn validate_resolved_addresses(
    addresses: &[SocketAddr],
    allow_model_endpoint: bool,
) -> Result<(), AppError> {
    for addr in addresses {
        if allow_model_endpoint {
            validate_model_endpoint_ip(addr.ip())?;
        } else if is_blocked_external_ip(addr.ip()) {
            return Err(AppError::InvalidRequest(
                "域名指向受限的内网或本地地址，无法访问".into(),
            ));
        }
    }
    Ok(())
}

async fn resolve_external_host(url: &url::Url, host: &str) -> Result<Vec<SocketAddr>, AppError> {
    let port = url
        .port_or_known_default()
        .ok_or_else(|| AppError::InvalidRequest("请填写服务器端口".into()))?;
    let resolved = tokio::net::lookup_host((host, port)).await.map_err(|e| {
        AppError::InvalidRequest("无法解析服务器地址，请检查地址和网络连接".into()).with_raw(e)
    })?;
    Ok(resolved.collect())
}

async fn validate_external_url(raw: &str) -> Result<url::Url, AppError> {
    let url = validate_external_url_shape(raw)?;
    if let Some(host) = url.domain() {
        if !is_allowed_local_external_domain(host) {
            validate_resolved_addresses(&resolve_external_host(&url, host).await?, false)?;
        }
    }
    Ok(url)
}

async fn validate_model_endpoint_url(raw: &str) -> Result<(url::Url, Vec<SocketAddr>), AppError> {
    let url = validate_model_endpoint_url_shape(raw)?;
    let addresses = match url.domain() {
        None => Vec::new(),
        // Keep *.localhost local even on systems that don't resolve the suffix.
        Some(host) if is_allowed_local_external_domain(host) => vec![
            SocketAddr::from(([127, 0, 0, 1], 0)),
            SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, 0)),
        ],
        Some(host) => {
            let addresses = resolve_external_host(&url, host).await?;
            if addresses.is_empty() {
                return Err(AppError::InvalidRequest(
                    "无法解析服务器地址，请检查地址和网络连接".into(),
                ));
            }
            validate_resolved_addresses(&addresses, true)?;
            addresses
        }
    };
    Ok((url, addresses))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn url_path_strips_query_string() {
        assert_eq!(url_path("/api/foo?bar=1&baz=2"), "/api/foo");
    }

    #[test]
    fn url_path_passes_through_without_query() {
        assert_eq!(url_path("/api/foo"), "/api/foo");
    }

    #[test]
    fn url_path_handles_empty_path() {
        assert_eq!(url_path(""), "/");
    }

    #[test]
    fn url_path_handles_root() {
        assert_eq!(url_path("/"), "/");
    }

    #[test]
    fn audio_api_path_matches_audio_routes_with_queries() {
        assert!(is_audio_api_path("/api/audio/transcribe"));
        assert!(is_audio_api_path("/api/audio/speak?debug=1"));
        assert!(!is_audio_api_path("/api/model/info"));
    }

    #[test]
    fn json_result_2xx_is_ok() {
        let r = json_result(200, "OK", serde_json::json!({"x": 1}));
        assert!(r.ok);
        assert_eq!(r.status, 200);
        assert_eq!(r.status_text, "OK");
        assert_eq!(
            r.headers.get("content-type"),
            Some(&"application/json".to_string())
        );
        assert_eq!(r.body, "{\"x\":1}");
    }

    #[test]
    fn json_result_4xx_is_not_ok() {
        let r = json_result(404, "Not Found", serde_json::json!({"message": "nope"}));
        assert!(!r.ok);
        assert_eq!(r.status, 404);
    }

    #[test]
    fn json_result_5xx_is_not_ok() {
        let r = json_result(503, "Down", serde_json::json!(null));
        assert!(!r.ok);
        assert_eq!(r.status, 503);
    }

    #[test]
    fn json_result_boundary_300_is_not_ok() {
        // 300..399 redirects are explicitly not "ok" by this convention.
        let r = json_result(301, "Moved", serde_json::json!(null));
        assert!(!r.ok);
    }

    #[test]
    fn upload_base64_limit_is_checked_before_decode() {
        assert!(ensure_upload_base64_size(MAX_UPLOAD_BASE64_LEN).is_ok());
        let err = ensure_upload_base64_size(MAX_UPLOAD_BASE64_LEN + 1).unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(msg) if msg.contains("100 MB")));
    }

    #[test]
    fn upload_decoded_limit_is_checked_after_decode() {
        assert!(ensure_upload_decoded_size(MAX_UPLOAD_BYTES).is_ok());
        let err = ensure_upload_decoded_size(MAX_UPLOAD_BYTES + 1).unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(msg) if msg.contains("100 MB")));
    }

    #[test]
    fn external_url_shape_requires_https() {
        let err = validate_external_url_shape("http://api.example.com/models").unwrap_err();
        assert!(err.to_string().contains("仅支持 HTTPS"));
    }

    #[test]
    fn external_url_shape_accepts_local_http_targets() {
        for raw in [
            "http://localhost:1234/v1/models",
            "http://service.localhost:1234/v1/models",
            "http://127.0.0.1:1234/v1/models",
            "http://0.0.0.0:1234/v1/models",
            "http://[::1]:1234/v1/models",
        ] {
            let url = validate_external_url_shape(raw).unwrap();
            assert_eq!(url.scheme(), "http");
        }
    }

    #[tokio::test]
    async fn external_url_allows_localhost_without_dns_rejection() {
        let url = validate_external_url("http://localhost:1234/v1/models")
            .await
            .unwrap();
        assert_eq!(url.host_str(), Some("localhost"));
    }

    #[test]
    fn external_url_shape_rejects_private_ip_literals() {
        for raw in [
            "https://10.0.0.1/status",
            "https://172.16.0.1/status",
            "https://192.168.1.1/status",
            "https://169.254.169.254/latest/meta-data",
            "https://[fc00::1]/status",
            "https://[fe80::1]/status",
        ] {
            let err = validate_external_url_shape(raw).unwrap_err();
            assert!(
                err.to_string().contains("内网或本地地址") || err.to_string().contains("localhost"),
                "unexpected error for {raw}: {err}"
            );
        }
    }

    #[test]
    fn external_url_shape_accepts_public_https_hosts() {
        let url = validate_external_url_shape("https://api.example.com/v1/models").unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("api.example.com"));
    }

    #[test]
    fn model_endpoint_policy_accepts_http_and_lan_only_for_models() {
        for raw in [
            "http://api.example.com/v1/chat/completions",
            "http://203.0.113.2/v1",
            "http://192.168.1.10:11434/v1/models",
            "http://10.0.0.5:8000/v1",
            "http://172.16.0.5:8000/v1",
            "http://100.64.1.2:8000/v1",
            "http://[fd00::1]:8000/v1",
            "http://[::ffff:192.168.1.10]/v1",
            "https://192.168.1.10/v1",
            "https://10.0.0.1/v1",
            "https://100.127.255.254/v1",
            "https://[fc00::1]/v1",
        ] {
            assert!(validate_model_endpoint_url_shape(raw).is_ok(), "{raw}");
            assert!(validate_external_url_shape(raw).is_err(), "{raw}");
        }
        for raw in [
            "file:///etc/passwd",
            "ftp://example.com",
            "javascript:void(0)",
        ] {
            assert!(validate_model_endpoint_url_shape(raw).is_err(), "{raw}");
        }
    }

    #[tokio::test]
    async fn model_endpoints_accept_loopback_and_keep_localhost_names_local() {
        for raw in [
            "http://localhost:1234/v1",
            "http://model.localhost:1234/v1",
            "http://127.3.2.1/v1",
            "http://0.0.0.0/v1",
            "http://[::1]/v1",
            "http://[::ffff:0.0.0.0]/v1",
        ] {
            let (url, addresses) = validate_model_endpoint_url(raw).await.unwrap();
            if url.domain().is_some() {
                assert!(!addresses.is_empty());
                assert!(addresses.iter().all(|addr| addr.ip().is_loopback()));
            }
        }
    }

    #[test]
    fn model_endpoint_dns_allows_private_servers_but_generic_dns_rejects_them() {
        let addresses = [
            "203.0.113.1:443",
            "192.168.1.10:443",
            "100.64.1.2:443",
            "[fd00::1]:443",
        ]
        .map(|addr| addr.parse().unwrap());
        validate_resolved_addresses(&addresses, true).unwrap();
        let err = validate_resolved_addresses(&addresses, false).unwrap_err();
        assert!(err.to_string().contains("域名指向受限的内网或本地地址"));
    }

    #[test]
    fn model_endpoints_reject_restricted_literals_and_any_restricted_dns_answer() {
        for ip in [
            "169.254.169.254",
            "169.254.0.1",
            "169.254.255.255",
            "0.0.0.1",
            "0.255.255.255",
            "255.255.255.255",
            "fe80::1",
            "febf::1",
            "::ffff:169.254.169.254",
            "::ffff:0.1.2.3",
            "::ffff:255.255.255.255",
        ] {
            let addr = SocketAddr::new(ip.parse().unwrap(), 443);
            let raw = format!("https://{addr}/");
            let answers = ["203.0.113.2:443".parse().unwrap(), addr];
            let literal = validate_model_endpoint_url_shape(&raw).unwrap_err();
            let dns = validate_resolved_addresses(&answers, true).unwrap_err();
            for err in [literal, dns] {
                assert!(
                    err.to_string().contains("不允许访问此链路本地或元数据地址"),
                    "{raw}: {err}"
                );
            }
            assert!(validate_external_url_shape(&raw).is_err(), "{raw}");
            assert!(
                validate_resolved_addresses(&answers, false).is_err(),
                "{raw}"
            );
        }
    }

    #[tokio::test]
    async fn model_endpoint_opt_in_is_scoped_to_the_current_external_request() {
        let path = "http://169.254.169.254/latest/meta-data";
        let opted_in = serde_json::from_value(serde_json::json!({
            "path": path, "allowModelEndpoint": true
        }))
        .unwrap();
        let err = external_request(opted_in).await.unwrap_err();
        assert!(
            err.to_string().contains("不允许访问此链路本地或元数据地址"),
            "{err}"
        );

        for request in [
            serde_json::json!({ "path": path }),
            serde_json::json!({ "path": path, "allowModelEndpoint": false }),
        ] {
            let err = external_request(serde_json::from_value(request).unwrap())
                .await
                .unwrap_err();
            assert!(err.to_string().contains("仅支持 HTTPS"), "{err}");
        }
    }

    #[test]
    fn owner_only_guard_blocks_direct_subpaths_and_bypass_attempts() {
        for blocked in [
            "/api/webapp-access",
            "/api/webapp-access/",
            "/api/webapp-access/lan",
            "/api/WEBAPP-ACCESS/Status?foo=1",
            "/api//webapp-access//lan",
            "/api/./webapp-access",
            "/api/sessions/../webapp-access",
            "/api/webapp%2daccess",
            "/api/webapp%252daccess/lan",
            "/api/foo%2f..%2fwebapp-access",
            "/api/webapp\\..\\webapp-access",
            "/api/webapp/window-ticket",
            "/api/webapp/window-ticket?profile=default",
            "/api/gateway-connections",
            "/api/gateway-connections/remote-1",
            "/api/shutdown",
            "/api/SHUTDOWN/",
            "/api/upload/../shutdown",
            "/api/hermes/update",
            "/api/hermes/update?force=1",
            "http://127.0.0.1:9120/api/shutdown",
            "/api/bad%ZZencoding",
            "/api/sessions%00/test",
        ] {
            assert!(
                is_owner_only_api_path(blocked),
                "expected owner-only guard to block {blocked}"
            );
        }
    }

    #[test]
    fn owner_only_guard_allows_ordinary_api_routes() {
        for allowed in [
            "/api/sessions",
            "/api/sessions/abc?profile=default",
            "/api/upload",
            "/api/status",
            "/api/webapp-info",
            "/api/gateway-connections-help",
            "/api/fs/download/100%25_final.pdf",
            "/api/plugins/kanban/tasks/t_1/attachments",
        ] {
            assert!(
                !is_owner_only_api_path(allowed),
                "expected owner-only guard to allow {allowed}"
            );
        }
    }
}

/// Core implementation of `api_request` with no Tauri State dependency.
/// Exposed for integration tests; production callers go through the
/// `#[tauri::command]` wrapper below.
pub async fn api_request_impl(
    input: ApiRequestInput,
    api_base_url: &str,
    session_token: Option<&str>,
    hermes_home: &str,
) -> Result<ApiRequestResult, AppError> {
    api_request_impl_with_home_base(input, api_base_url, session_token, hermes_home, hermes_home)
        .await
}

/// How the proxied dashboard request authenticates.
enum ProxyAuth<'a> {
    /// Explicit Local and Remote token connections send both authentication headers.
    Token(Option<&'a str>),
    /// Gated remote: use the cookie-aware session client, inject no headers.
    Oauth(&'a crate::oauth_session::OauthSession),
    /// Canonical local Gateway (`hermes-gateway-v1`): inject single-use
    /// `X-Hermes-Gateway-Ticket` and strip `Origin`.
    NativeGateway(&'a str),
}

/// Core implementation variant used by the Tauri command so local desktop
/// intercepts can read both the active profile home and the profile root.
/// Token-auth entry point for an attached local service.
pub async fn api_request_impl_with_home_base(
    input: ApiRequestInput,
    api_base_url: &str,
    session_token: Option<&str>,
    hermes_home: &str,
    hermes_home_base: &str,
) -> Result<ApiRequestResult, AppError> {
    api_request_impl_with_mode(
        input,
        api_base_url,
        session_token,
        hermes_home,
        hermes_home_base,
        crate::connection::ConnectionMode::Local,
    )
    .await
}

/// Token-auth entry point parameterized by `ConnectionMode` so `Remote` mode
/// never touches local disk intercepts or local SQLite archive state.
pub async fn api_request_impl_with_mode(
    input: ApiRequestInput,
    api_base_url: &str,
    session_token: Option<&str>,
    hermes_home: &str,
    hermes_home_base: &str,
    mode: crate::connection::ConnectionMode,
) -> Result<ApiRequestResult, AppError> {
    if mode == crate::connection::ConnectionMode::Managed {
        return Err(AppError::NotReady);
    }
    api_request_impl_inner(
        input,
        api_base_url,
        ProxyAuth::Token(session_token),
        hermes_home,
        hermes_home_base,
        mode,
    )
    .await
}

/// OAuth-auth entry point for gated remote gateways (cookie session client).
/// Always runs with `ConnectionMode::Remote` so local disk intercepts never fire.
pub async fn api_request_impl_oauth(
    input: ApiRequestInput,
    api_base_url: &str,
    session: &crate::oauth_session::OauthSession,
    hermes_home: &str,
    hermes_home_base: &str,
) -> Result<ApiRequestResult, AppError> {
    api_request_impl_inner(
        input,
        api_base_url,
        ProxyAuth::Oauth(session),
        hermes_home,
        hermes_home_base,
        crate::connection::ConnectionMode::Remote,
    )
    .await
}

/// Native local Gateway entry point (`X-Hermes-Gateway-Ticket`, originless).
pub async fn api_request_impl_native_gateway(
    input: ApiRequestInput,
    api_base_url: &str,
    gateway_ticket: &str,
    hermes_home: &str,
    hermes_home_base: &str,
) -> Result<ApiRequestResult, AppError> {
    api_request_impl_native_gateway_with_mode(
        input,
        api_base_url,
        gateway_ticket,
        hermes_home,
        hermes_home_base,
        crate::connection::ConnectionMode::Managed,
    )
    .await
}

async fn api_request_impl_native_gateway_with_mode(
    input: ApiRequestInput,
    api_base_url: &str,
    gateway_ticket: &str,
    hermes_home: &str,
    hermes_home_base: &str,
    mode: crate::connection::ConnectionMode,
) -> Result<ApiRequestResult, AppError> {
    api_request_impl_inner(
        input,
        api_base_url,
        ProxyAuth::NativeGateway(gateway_ticket),
        hermes_home,
        hermes_home_base,
        mode,
    )
    .await
}

async fn api_request_impl_inner(
    input: ApiRequestInput,
    api_base_url: &str,
    auth: ProxyAuth<'_>,
    hermes_home: &str,
    hermes_home_base: &str,
    mode: crate::connection::ConnectionMode,
) -> Result<ApiRequestResult, AppError> {
    let method = input.method.as_deref().unwrap_or("GET");
    let path = &input.path;
    let url_p = url_path(path);
    let is_remote = mode == crate::connection::ConnectionMode::Remote;

    // 1. Session log intercept (desktop-local disk only; never read local disk in Remote mode)
    if let Some(rest) = url_p.strip_prefix(SESSION_LOG_ROUTE_PREFIX) {
        if is_remote {
            return Ok(json_result(
                409,
                "Conflict",
                serde_json::json!({
                    "ok": false,
                    "error": "remote_local_disk_blocked",
                    "message": "远程连接模式下不支持读取本机桌面端会话日志"
                }),
            ));
        }
        let session_id = urlencoding::decode(rest).unwrap_or_default().to_string();
        let (status, body) = session_log::handle_session_log_request(&session_id, hermes_home);
        let status_text = if status == 200 { "OK" } else { "Not Found" };
        return Ok(json_result(status, status_text, body));
    }

    // Validate an absolute URL before allowing a local archive intercept.
    let absolute = path
        .strip_prefix("http://")
        .or_else(|| path.strip_prefix("https://"));
    if absolute.is_some() {
        let base = url::Url::parse(api_base_url)?;
        let target = url::Url::parse(path)?;
        if target.origin() != base.origin() {
            return Err(AppError::OriginViolation(
                base.origin().ascii_serialization(),
            ));
        }
    }

    // 2. Resolve the local archive store once. Remote requests skip even the
    // directory checks and are forwarded with their original selector.
    let archive_filter = if is_remote {
        None
    } else {
        // Url::parse collapses encoded dot segments. Keep the raw path for
        // profile validation so an invalid selector cannot become unscoped.
        let route = absolute.map_or(path.as_str(), |rest| {
            &rest[rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len())..]
        });
        // HTTP URL parsing treats backslashes as slashes. Reject ambiguous
        // paths before forwarding, without restricting search query text.
        if route
            .split(['?', '#'])
            .next()
            .is_some_and(|p| p.contains('\\'))
        {
            return Ok(json_result(
                400,
                "Bad Request",
                serde_json::json!({"error": "无效的请求路径"}),
            ));
        }
        match session_archive::archive_route(route, method, hermes_home, hermes_home_base) {
            session_archive::ArchiveRoute::Pass => None,
            session_archive::ArchiveRoute::Filter(filter) => Some(filter),
            session_archive::ArchiveRoute::Reply(status, body) => {
                let status_text = if status == 200 { "OK" } else { "Error" };
                return Ok(json_result(status, status_text, body));
            }
        }
    };

    // 3. Cron run history intercept (desktop-local disk only; never read local disk in Remote mode)
    if url_p.starts_with("/__hermes_cron_runs/") {
        if is_remote {
            return Ok(json_result(
                409,
                "Conflict",
                serde_json::json!({
                    "ok": false,
                    "error": "remote_local_disk_blocked",
                    "message": "远程连接模式下不支持读取本机计划任务运行历史"
                }),
            ));
        }
        if let Some((status, body)) =
            cron_runs::handle_cron_runs_request(path, method, hermes_home_base)
        {
            let status_text = if status == 200 { "OK" } else { "Error" };
            return Ok(json_result(status, status_text, body));
        }
    }

    // 4. Runtime update intercept (managed desktop runtime only; never run local updater in Remote/Local modes)
    if url_p == "/api/hermes/update" && method.to_uppercase() == "POST" {
        if mode != crate::connection::ConnectionMode::Managed {
            return Ok(json_result(
                409,
                "Conflict",
                serde_json::json!({
                    "ok": false,
                    "error": "当前未连接到内置内核，无法更新内核"
                }),
            ));
        }
        // A stateless proxy has no ownership or restart guard.
        return Err(AppError::NotReady);
    }

    // 5. Proxy to dashboard
    let full_url = if absolute.is_some() {
        path.to_string()
    } else {
        let base = api_base_url.trim_end_matches('/');
        let p = if path.starts_with('/') {
            path.to_string()
        } else {
            format!("/{}", path)
        };
        format!("{}{}", base, p)
    };

    let is_audio = is_audio_api_path(path);
    let http_method = method.parse().unwrap_or(reqwest::Method::GET);
    let mut req = match &auth {
        ProxyAuth::Token(_) | ProxyAuth::NativeGateway(_) => {
            let request = proxy_client(is_remote, &full_url).request(http_method, &full_url);
            if is_audio {
                request.timeout(DASHBOARD_AUDIO_PROXY_TIMEOUT)
            } else {
                request
            }
        }
        ProxyAuth::Oauth(session) => {
            // One cookie-aware client (30s default); override per-request for
            // long-poll audio so streaming TTS/STT is not cut short.
            let mut b = session.client().request(http_method, &full_url);
            if is_audio {
                b = b.timeout(DASHBOARD_AUDIO_PROXY_TIMEOUT);
            }
            b
        }
    };

    // Inject auth headers (token/native-gateway modes; oauth rides the cookie jar).
    match &auth {
        ProxyAuth::Token(Some(token)) => {
            req = req
                .header("Authorization", format!("Bearer {}", token))
                .header("X-Hermes-Session-Token", *token);
        }
        ProxyAuth::NativeGateway(ticket) => {
            req = req.header("X-Hermes-Gateway-Ticket", *ticket);
        }
        ProxyAuth::Token(None) | ProxyAuth::Oauth(_) => {}
    }

    // Forward caller headers (don't override auth; strip Origin on NativeGateway
    // because Core's native_http.py rejects any request carrying an Origin header).
    let strip_origin = matches!(auth, ProxyAuth::NativeGateway(_));
    if let Some(ref headers) = input.headers {
        for (key, value) in headers {
            let lower = key.to_lowercase();
            if lower != "authorization"
                && lower != "x-hermes-session-token"
                && lower != "x-hermes-gateway-ticket"
                && !(strip_origin && lower == "origin")
            {
                req = req.header(key.as_str(), value.as_str());
            }
        }
    }

    if let Some(ref body) = input.body {
        req = req.body(body.clone());
    }

    let res = req.send().await?;
    let status = res.status().as_u16();
    let status_text = res.status().canonical_reason().unwrap_or("").to_string();
    let res_headers: HashMap<String, String> = res
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    let raw_body = res.text().await.unwrap_or_default();

    // 6. Post-process: filter archived sessions (local disk SQLite only; skip in Remote mode)
    let body = match archive_filter {
        Some(filter) => session_archive::filter_archived_from_response(filter, &raw_body),
        None => raw_body,
    };

    Ok(ApiRequestResult {
        ok: (200..300).contains(&status),
        status,
        status_text,
        headers: res_headers,
        body,
        raw_bytes_len: None,
        raw_sha256: None,
        raw_body_base64: None,
    })
}

/// A retry uses the *rediscovered* origin and its own single-use ticket.
/// Never replay mutations, profile management grants or arbitrary I/O errors.
async fn native_request(
    state: &AppState,
    owner: &BackendSnapshot,
    native: &NativeGatewayClient,
    mut input: ApiRequestInput,
    purpose: GatewayTicketPurpose,
    profile: Option<&str>,
) -> Result<ApiRequestResult, AppError> {
    let method = input.method.as_deref().unwrap_or("GET");
    let safe = purpose == GatewayTicketPurpose::NativeHttp
        && (method.eq_ignore_ascii_case("GET") || method.eq_ignore_ascii_case("HEAD"));
    // Validate absolute paths against the original origin before a port change.
    if input.path.starts_with("http://") || input.path.starts_with("https://") {
        let target = url::Url::parse(&input.path)?;
        let origin = url::Url::parse(&owner.base_url)?.origin();
        if target.origin() != origin {
            return Err(AppError::OriginViolation(origin.ascii_serialization()));
        }
        input.path = target[url::Position::BeforePath..].to_owned();
    }
    let mut rediscovered = None;
    loop {
        let client = rediscovered.as_ref().unwrap_or(native);
        let retry = safe && rediscovered.is_none();
        let ticket = client
            .mint_ticket(purpose, profile, Duration::from_secs(5))
            .await;
        let response = match ticket {
            Ok(ticket) => {
                if rediscovered.is_some() {
                    owner.check(state)?;
                }
                let result = api_request_impl_native_gateway_with_mode(
                    input.clone(),
                    &client.endpoint().api_origin,
                    &ticket,
                    &owner.home,
                    &owner.home_base,
                    owner.mode,
                )
                .await?;
                if rediscovered.is_some() {
                    owner.check(state)?;
                }
                if !retry || result.status != 503 {
                    return Ok(result);
                }
                Some(result)
            }
            Err(
                GatewayControlError::StaleOwner(_) | GatewayControlError::ControlSocketMissing(_),
            ) if retry => None,
            Err(err) => {
                return Err(AppError::Internal(format!(
                    "获取本地服务连接凭据失败：{err}"
                )))
            }
        };
        owner.check(state)?;
        let next = native.rediscover(Duration::from_secs(5)).await;
        owner.check(state)?;
        rediscovered = Some(match next {
            Ok(next) => next,
            Err(error) => {
                return response
                    .ok_or_else(|| AppError::Internal(format!("无法重新连接本地服务：{error}")))
            }
        });
    }
}

/// Shared desktop proxy path for native Tauri IPC.
pub async fn api_request_from_state(
    app: &tauri::AppHandle,
    input: ApiRequestInput,
    state: &AppState,
) -> Result<ApiRequestResult, AppError> {
    api_request_from_state_for_caller(app, input, state, ApiCaller::NativeDesktop).await
}

/// Shared desktop proxy path parameterized by caller trust boundary so the
/// loopback Browser Companion can never reach owner-only desktop routes or
/// future native-only ticket issuance.
pub async fn api_request_from_state_for_caller(
    app: &tauri::AppHandle<impl tauri::Runtime>,
    input: ApiRequestInput,
    state: &AppState,
    caller: ApiCaller,
) -> Result<ApiRequestResult, AppError> {
    if caller == ApiCaller::BrowserCompanion && is_owner_only_api_path(&input.path) {
        return Ok(json_result(
            403,
            "Forbidden",
            serde_json::json!({
                "ok": false,
                "error": "owner_only_route",
                "message": "此操作仅支持在桌面应用中执行"
            }),
        ));
    }

    let (mut owner, isolated) = {
        let inner = state.inner.lock()?;
        let isolated = inner.connection_mode == crate::connection::ConnectionMode::Managed
            && !super::profiles::allows_named_profiles(&inner);
        (BackendSnapshot::capture(&inner), isolated)
    };
    if isolated {
        profile_guard::check(&input)?;
    }
    let mode = owner.mode;
    let api_base_url = owner.base_url.clone();
    let hermes_home = owner.home.clone();
    let hermes_home_base = owner.home_base.clone();
    let auth = &owner.auth;

    // Attached modes: the runtime-update intercept below manages the desktop
    // managed runtime, which is not what this shell is connected to.
    if mode != crate::connection::ConnectionMode::Managed
        && url_path(&input.path) == "/api/hermes/update"
        && input.method.as_deref().unwrap_or("GET").to_uppercase() == "POST"
    {
        return Ok(json_result(
            409,
            "Conflict",
            serde_json::json!({
                "ok": false,
                "error": "当前未连接到内置内核，无法更新内核"
            }),
        ));
    }

    if url_path(&input.path) == "/api/hermes/update"
        && input
            .method
            .as_deref()
            .unwrap_or("GET")
            .eq_ignore_ascii_case("POST")
    {
        use tauri::Manager;
        let resources = app.path().resource_dir().ok();
        let result = super::runtime_manager::install_update(state, resources.as_deref()).await?;
        let (code, status) = if result.ok {
            (200, "OK")
        } else {
            (503, "内核更新失败")
        };
        return Ok(json_result(
            code,
            status,
            serde_json::to_value(result).unwrap_or_default(),
        ));
    }

    // OAuth remote: cookie-authed proxy. The server may rotate AT/RT on the
    // response (captured by the jar) — persist promptly. A 401 with a
    // session_expired/unauthenticated envelope means re-login is needed.
    if let crate::state::DashboardAuth::Oauth(session) = auth {
        let result = api_request_impl_oauth(
            input,
            &api_base_url,
            session,
            &hermes_home,
            &hermes_home_base,
        )
        .await?;
        owner.persist_rotated_cookies(state)?;
        if result.status == 401 && is_auth_expired_body(&result.body) {
            emit_auth_expired(app, state, &owner, &result.body);
        }
        return Ok(result);
    }

    // Canonical local Gateway: mint a per-request single-use control-socket ticket.
    // Browser Companion must NEVER receive native-http / owner grants (Astra P0-03).
    if let crate::state::DashboardAuth::NativeGateway(native) = auth {
        if caller == ApiCaller::BrowserCompanion {
            return Ok(json_result(
                403,
                "Forbidden",
                serde_json::json!({
                    "ok": false,
                    "error": "owner_only_route",
                    "message": "浏览器伴生模式禁止签发本机 Gateway 原生权限票据"
                }),
            ));
        }
        let method = input.method.as_deref().unwrap_or("GET");
        let purpose = crate::process::gateway_control::native_grant_purpose(&input.path, method);
        let parsed_body = input
            .body
            .as_deref()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
        let (target_profile, from_header) =
            crate::process::gateway_control::native_grant_profile_with_headers(
                &input.path,
                parsed_body.as_ref(),
                Some(method),
                input.headers.as_ref(),
            )
            .map_err(|err| AppError::InvalidRequest(err.to_string()))?;
        let mut routed_input = input;
        if from_header {
            if let Some(ref profile) = target_profile {
                routed_input.path = crate::process::gateway_control::append_profile_query(
                    &routed_input.path,
                    profile,
                );
            }
        }
        let response = native_request(
            state,
            &owner,
            native,
            routed_input,
            purpose,
            target_profile.as_deref(),
        )
        .await?;
        // Core seeds the upstream persona before returning POST /api/profiles.
        // Do not wait for a profile switch or use a path supplied by the server.
        if purpose == GatewayTicketPurpose::NativeProfileCreate
            && mode == crate::connection::ConnectionMode::Managed
            && response.ok
            && owner.check(state).is_ok()
            && serde_json::from_str::<serde_json::Value>(&response.body)
                .is_ok_and(|body| body["ok"] == true)
        {
            if let Some(name) = parsed_body.as_ref().and_then(|body| body["name"].as_str()) {
                let name = name.trim().to_ascii_lowercase();
                if name != "default" && crate::profile_name::is_valid_profile_name(&name) {
                    let home = super::profiles::profile_hermes_home(&hermes_home_base, &name);
                    crate::environment::seed_managed_soul(&home, true);
                }
            }
        }
        return Ok(response);
    }

    let session_token = match auth {
        crate::state::DashboardAuth::Unavailable => return Err(AppError::NotReady),
        crate::state::DashboardAuth::Token(t) => t.clone(),
        crate::state::DashboardAuth::Oauth(_) | crate::state::DashboardAuth::NativeGateway(_) => {
            None
        }
    };
    let first = api_request_impl_with_mode(
        input.clone(),
        &api_base_url,
        session_token.as_deref(),
        &hermes_home,
        &hermes_home_base,
        mode,
    )
    .await?;
    // Only an explicitly attached local dashboard rotates a session token.
    if first.status != 401 || mode != crate::connection::ConnectionMode::Local {
        return Ok(first);
    }

    // Dashboard session tokens are process-local. If the dashboard restarts
    // while the Tauri process remains alive, the cached token becomes stale and
    // every proxied request fails with 401. Refresh from the dashboard HTML and
    // retry once so ordinary UI reads recover without requiring an app restart.
    let fresh_token = match std::env::var("HERMES_DESKTOP_SESSION_TOKEN")
        .ok()
        .or_else(|| std::env::var("HERMES_DASHBOARD_SESSION_TOKEN").ok())
    {
        Some(token) => Some(token),
        None => fetch_session_token(&api_base_url).await,
    };
    if fresh_token.is_none() || fresh_token == session_token {
        return Ok(first);
    }

    if let Some(token) = fresh_token.clone() {
        let mut inner = state.inner.lock()?;
        owner.publish_token(&mut inner, token)?;
    }

    api_request_impl_with_mode(
        input,
        &api_base_url,
        fresh_token.as_deref(),
        &hermes_home,
        &hermes_home_base,
        mode,
    )
    .await
}

/// The main API proxy command. Handles local route intercepts and proxies
/// to the dashboard for everything else.
#[tauri::command]
pub async fn api_request(
    app: tauri::AppHandle,
    input: ApiRequestInput,
    state: State<'_, AppState>,
) -> Result<ApiRequestResult, AppError> {
    api_request_from_state(&app, input, &state).await
}

/// True when a 401 body carries the gated-auth envelope signalling the remote
/// session is dead (needs re-login), vs a generic loopback `{detail:...}` 401.
fn is_auth_expired_body(body: &str) -> bool {
    let Ok(json) = serde_json::from_str::<serde_json::Value>(body) else {
        return false;
    };
    json.get("error")
        .and_then(|e| e.as_str())
        .map(|e| e == "session_expired" || e == "unauthenticated")
        .unwrap_or(false)
        || json.get("login_url").is_some()
}

/// Emit `connection-auth-expired` to the frontend so it can surface the
/// re-login banner. Debounced to 5s (a burst of 401s must not storm the UI).
fn emit_auth_expired(
    app: &tauri::AppHandle<impl tauri::Runtime>,
    state: &AppState,
    owner: &BackendSnapshot,
    body: &str,
) {
    use tauri::Emitter;
    let mut inner = match state.inner.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if !owner.matches(&inner) {
        return;
    }
    let now = std::time::Instant::now();
    if let Some(last) = inner.last_auth_expired_emit {
        if now.duration_since(last) < Duration::from_secs(5) {
            return;
        }
    }
    inner.last_auth_expired_emit = Some(now);
    let json = serde_json::from_str::<serde_json::Value>(body).unwrap_or_default();
    let reason = json
        .get("error")
        .and_then(|e| e.as_str())
        .unwrap_or("unauthenticated")
        .to_string();
    let login_url = json
        .get("login_url")
        .and_then(|u| u.as_str())
        .map(String::from);
    let _ = app.emit(
        "connection-auth-expired",
        serde_json::json!({ "baseUrl": owner.base_url, "reason": reason, "loginUrl": login_url }),
    );
}

/// Proxy an HTTP request to an arbitrary external URL (15s timeout).
#[tauri::command]
pub async fn external_request(input: ApiRequestInput) -> Result<ApiRequestResult, AppError> {
    let target_url = if input.allow_model_endpoint {
        let (url, addresses) = validate_model_endpoint_url(&input.path).await?;
        if let Some(host) = url.domain() {
            let snapshot = crate::network_proxy::current().map_err(proxy_error)?;
            let client = model_endpoint_client(&snapshot, host, &addresses)?;
            return external_request_impl_with_client(input, url, &client).await;
        }
        url
    } else {
        validate_external_url(&input.path).await?
    };
    external_request_impl(input, target_url).await
}

fn image_mime_from_magic(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n']) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        return Some("image/tiff");
    }
    None
}

fn image_extension(mime: &str) -> &'static str {
    match mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/tiff" => "tiff",
        "image/svg+xml" => "svg",
        "image/avif" => "avif",
        _ => "png",
    }
}

fn content_type_mime(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
        })
        .filter(|value| !value.is_empty())
}

fn filename_from_url(url: &url::Url, mime_type: &str) -> String {
    let ext = image_extension(mime_type);
    let candidate = url
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .unwrap_or("external-image");
    let safe: String = candidate
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let safe = safe.trim_matches('.').trim_matches('_');
    if safe.is_empty() {
        return format!("external-image.{ext}");
    }
    if safe.rsplit_once('.').is_some_and(|(_, suffix)| {
        (2..=8).contains(&suffix.len()) && suffix.chars().all(|ch| ch.is_ascii_alphanumeric())
    }) {
        safe.to_string()
    } else {
        format!("{safe}.{ext}")
    }
}

async fn read_response_limited(
    response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, AppError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(external_image_limit_error());
    }

    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| {
            AppError::InvalidRequest("图片下载中断，请重试".into()).with_raw(e.without_url())
        })?;
        if bytes.len() + chunk.len() > limit {
            return Err(external_image_limit_error());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn next_redirect_url(
    current: &url::Url,
    response: &reqwest::Response,
) -> Result<url::Url, AppError> {
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| AppError::InvalidRequest("图片链接跳转失败，未返回目标地址".to_string()))?;
    let next = current.join(location)?;
    validate_external_url(next.as_str()).await
}

pub async fn download_external_image_impl(
    _input: DownloadExternalImageInput,
    mut target_url: url::Url,
) -> Result<DownloadExternalImageResult, AppError> {
    use base64::Engine;

    let snapshot = crate::network_proxy::current()
        .map_err(|code| AppError::Internal(crate::network_proxy::describe_error(code).into()))?;
    for redirect_count in 0..=MAX_EXTERNAL_IMAGE_REDIRECTS {
        let response = snapshot
            .clients
            .external
            .get(target_url.clone())
            .header(
                reqwest::header::ACCEPT,
                "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.3",
            )
            .send()
            .await
            .map_err(|e| {
                AppError::InvalidRequest("图片下载失败，请检查链接和网络连接".into())
                    .with_raw(e.without_url())
            })?;

        if response.status().is_redirection() {
            if redirect_count >= MAX_EXTERNAL_IMAGE_REDIRECTS {
                return Err(AppError::InvalidRequest(
                    "图片链接跳转次数过多，请更换链接".to_string(),
                ));
            }
            target_url = next_redirect_url(&target_url, &response).await?;
            continue;
        }

        if !response.status().is_success() {
            return Err(AppError::InvalidRequest(format!(
                "下载图片失败（HTTP {}）",
                response.status().as_u16()
            )));
        }

        let header_mime = content_type_mime(response.headers());
        let bytes = read_response_limited(response, MAX_EXTERNAL_IMAGE_BYTES).await?;
        let magic_mime = image_mime_from_magic(&bytes).map(str::to_string);
        let mime_type = match (header_mime, magic_mime) {
            // Trust explicit image/* for formats not covered by the small magic
            // table (for example avif), but still reject empty bodies below.
            (Some(header), _) if header.starts_with("image/") => header,
            (_, Some(magic)) => magic,
            _ => {
                return Err(AppError::InvalidRequest("此链接未返回图片内容".to_string()));
            }
        };
        if bytes.is_empty() {
            return Err(AppError::InvalidRequest(
                "下载的图片为空，请更换链接".to_string(),
            ));
        }
        let filename = filename_from_url(&target_url, &mime_type);
        return Ok(DownloadExternalImageResult {
            final_url: target_url.to_string(),
            filename,
            mime_type,
            data_base64: base64::engine::general_purpose::STANDARD.encode(bytes.as_slice()),
            size: bytes.len(),
        });
    }

    Err(AppError::InvalidRequest(
        "图片链接跳转次数过多，请更换链接".to_string(),
    ))
}

/// Download a public image URL for use as a composer attachment. The generic
/// policy applies to the initial URL and every redirect, without model opt-in.
#[tauri::command]
pub async fn download_external_image(
    input: DownloadExternalImageInput,
) -> Result<DownloadExternalImageResult, AppError> {
    let target_url = validate_external_url(&input.url).await?;
    download_external_image_impl(input, target_url).await
}

fn proxy_error(code: &'static str) -> AppError {
    AppError::Internal(crate::network_proxy::describe_error(code).into())
}

fn model_endpoint_client(
    snapshot: &crate::network_proxy::Snapshot,
    host: &str,
    addresses: &[SocketAddr],
) -> Result<reqwest::Client, AppError> {
    // The proxy selector already handles literal IPs and local suffixes. A
    // normal domain can also resolve to a LAN service. Pin the checked answers
    // for direct connections without changing the Host header or TLS name.
    let builder = if addresses
        .iter()
        .any(|addr| is_blocked_external_ip(addr.ip()))
    {
        external_builder().no_proxy()
    } else {
        snapshot.external_builder().map_err(proxy_error)?
    };
    Ok(builder.resolve_to_addrs(host, addresses).build()?)
}

/// Core implementation of `external_request` with validation already handled by
/// the caller. Exposed for integration tests so wiremock can exercise request
/// forwarding without loosening production URL validation.
pub async fn external_request_impl(
    input: ApiRequestInput,
    target_url: url::Url,
) -> Result<ApiRequestResult, AppError> {
    let snapshot = crate::network_proxy::current().map_err(proxy_error)?;
    external_request_impl_with_client(input, target_url, &snapshot.clients.external).await
}

async fn external_request_impl_with_client(
    input: ApiRequestInput,
    target_url: url::Url,
    client: &reqwest::Client,
) -> Result<ApiRequestResult, AppError> {
    let method = input.method.as_deref().unwrap_or("GET");

    fn build_request(
        client: &reqwest::Client,
        method: &str,
        target_url: url::Url,
        headers: &Option<HashMap<String, String>>,
        body: &Option<String>,
    ) -> reqwest::RequestBuilder {
        let mut req = client.request(method.parse().unwrap_or(reqwest::Method::GET), target_url);
        if let Some(ref headers) = headers {
            for (key, value) in headers {
                req = req.header(key.as_str(), value.as_str());
            }
        }
        if let Some(ref body) = body {
            req = req.body(body.clone());
        }
        req
    }

    // A credentialed request must be sent exactly once. In particular, never
    // bypass a configured system proxy after a connect failure: doing so both
    // violates the user's network policy and can replay API keys/request bodies
    // to a second network path.
    let result = build_request(client, method, target_url, &input.headers, &input.body)
        .send()
        .await;

    match result {
        Ok(res) => {
            use base64::Engine;
            use sha2::{Digest, Sha256};

            const MAX_RAW_BASE64_BYTES: usize = 2 * 1024 * 1024;
            let status = res.status().as_u16();
            let status_text = res.status().canonical_reason().unwrap_or("").to_string();
            let headers: HashMap<String, String> = res
                .headers()
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
                .collect();
            let raw_bytes = res.bytes().await.unwrap_or_default();
            let raw_bytes_len = raw_bytes.len();
            let digest = Sha256::digest(&raw_bytes);
            let mut raw_sha256 = String::with_capacity(64);
            for byte in digest {
                use std::fmt::Write;
                let _ = write!(&mut raw_sha256, "{byte:02x}");
            }
            let raw_body_base64 = if raw_bytes_len <= MAX_RAW_BASE64_BYTES {
                Some(base64::engine::general_purpose::STANDARD.encode(&raw_bytes))
            } else {
                None
            };
            let body = String::from_utf8_lossy(&raw_bytes).into_owned();
            Ok(ApiRequestResult {
                ok: (200..300).contains(&status),
                status,
                status_text,
                headers,
                body,
                raw_bytes_len: Some(raw_bytes_len),
                raw_sha256: Some(raw_sha256),
                raw_body_base64,
            })
        }
        Err(e) => {
            let is_timeout = e.is_timeout();
            Ok(ApiRequestResult {
                ok: false,
                status: if is_timeout { 408 } else { 0 },
                status_text: if is_timeout {
                    "请求超时".to_string()
                } else {
                    "网络异常".to_string()
                },
                headers: HashMap::new(),
                body: crate::error::logged_error(
                    if is_timeout {
                        "请求超时，请检查网络或代理设置"
                    } else {
                        "网络请求失败，请检查地址和网络连接"
                    },
                    e.without_url(),
                ),
                raw_bytes_len: None,
                raw_sha256: None,
                raw_body_base64: None,
            })
        }
    }
}

/// Core implementation of `upload_file` with no Tauri State dependency.
/// Exposed for integration tests.
pub async fn upload_file_impl(
    input: UploadFileInput,
    api_base_url: &str,
    session_token: Option<&str>,
) -> Result<ApiRequestResult, AppError> {
    upload_file_impl_with_gateway_ticket(input, api_base_url, session_token, None).await
}

pub async fn upload_file_impl_with_gateway_ticket(
    input: UploadFileInput,
    api_base_url: &str,
    session_token: Option<&str>,
    gateway_ticket: Option<&str>,
) -> Result<ApiRequestResult, AppError> {
    let remote = gateway_ticket.is_none()
        && crate::process::gateway_control::validate_loopback_bare_origin(api_base_url).is_err();
    upload_with_client(
        input,
        api_base_url,
        session_token,
        gateway_ticket,
        proxy_client(remote, api_base_url),
    )
    .await
}

async fn upload_with_client(
    input: UploadFileInput,
    api_base_url: &str,
    session_token: Option<&str>,
    gateway_ticket: Option<&str>,
    client: &reqwest::Client,
) -> Result<ApiRequestResult, AppError> {
    use base64::Engine;

    ensure_upload_base64_size(input.data.len())?;
    let file_bytes = base64::engine::general_purpose::STANDARD
        .decode(&input.data)
        .map_err(|e| {
            AppError::InvalidRequest("上传文件编码无效，请重新选择文件".into()).with_raw(e)
        })?;
    ensure_upload_decoded_size(file_bytes.len())?;

    let mime_type = input
        .r#type
        .as_deref()
        .unwrap_or("application/octet-stream");

    let file_part = reqwest::multipart::Part::bytes(file_bytes)
        .file_name(input.name.clone())
        .mime_str(mime_type)?;

    let target = upload_target_path(&input)?;
    let form = if input.kanban_task.is_some() {
        reqwest::multipart::Form::new().part("file", file_part)
    } else {
        reqwest::multipart::Form::new()
            .text("session_id", input.session_id)
            .part("file", file_part)
    };

    let url = format!("{}{}", api_base_url.trim_end_matches('/'), target);
    let mut req = client.post(&url).timeout(UPLOAD_TIMEOUT).multipart(form);

    if let Some(ticket) = gateway_ticket {
        req = req.header("X-Hermes-Gateway-Ticket", ticket);
    } else if let Some(token) = session_token {
        req = req
            .header("Authorization", format!("Bearer {}", token))
            .header("X-Hermes-Session-Token", token);
    }

    let res = req.send().await?;
    let status = res.status().as_u16();
    let status_text = res.status().canonical_reason().unwrap_or("").to_string();
    let headers: HashMap<String, String> = res
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    let body = res.text().await.unwrap_or_default();

    Ok(ApiRequestResult {
        ok: (200..300).contains(&status),
        status,
        status_text,
        headers,
        body,
        raw_bytes_len: None,
        raw_sha256: None,
        raw_body_base64: None,
    })
}

/// Upload a file to the dashboard's /api/upload endpoint.
/// The file data arrives as a base64-encoded string from the frontend.
#[tauri::command]
pub async fn upload_file(
    input: UploadFileInput,
    state: State<'_, AppState>,
) -> Result<ApiRequestResult, AppError> {
    let owner = {
        let inner = state.inner.lock()?;
        if inner.connection_mode == crate::connection::ConnectionMode::Managed {
            if let Some(profile) = input
                .profile
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                super::profiles::require_profile(&inner, profile)?;
            }
        }
        BackendSnapshot::capture(&inner)
    };
    let client = proxy_client(
        owner.mode == crate::connection::ConnectionMode::Remote,
        &owner.base_url,
    );
    match &owner.auth {
        crate::state::DashboardAuth::Unavailable => Err(AppError::NotReady),
        crate::state::DashboardAuth::NativeGateway(native) => {
            let profile = input
                .profile
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty());
            let ticket = native
                .mint_ticket(
                    crate::process::gateway_control::GatewayTicketPurpose::NativeHttp,
                    profile,
                    Duration::from_secs(5),
                )
                .await
                .map_err(|err| AppError::Internal(format!("获取上传凭据失败：{err}")))?;
            owner.check(&state)?;
            upload_with_client(input, &owner.base_url, None, Some(&ticket), client).await
        }
        crate::state::DashboardAuth::Token(session_token) => {
            upload_with_client(
                input,
                &owner.base_url,
                session_token.as_deref(),
                None,
                client,
            )
            .await
        }
        crate::state::DashboardAuth::Oauth(session) => {
            upload_with_client(input, &owner.base_url, None, None, session.client()).await
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadFileInput {
    pub session_id: String,
    pub name: String,
    #[serde(default)]
    pub r#type: Option<String>,
    /// Base64-encoded file content.
    pub data: String,
    /// 可选目标档案名（多档案网关下落盘到对应档案的 uploads 目录）。
    #[serde(default)]
    pub profile: Option<String>,
    /// 看板任务附件：设了就传到内核看板插件的
    /// `/api/plugins/kanban/tasks/<id>/attachments`，不走会话的 `/api/upload`。
    #[serde(default)]
    pub kanban_task: Option<String>,
    /// 附件所在看板（空 = 内核当前看板）。
    #[serde(default)]
    pub kanban_board: Option<String>,
}

fn valid_kanban_task_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// 上传目标路径：会话附件或看板任务附件。
pub fn upload_target_path(input: &UploadFileInput) -> Result<String, AppError> {
    let Some(task) = input.kanban_task.as_deref() else {
        if let Some(profile) = input
            .profile
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
        {
            if !crate::process::gateway_control::is_valid_profile_name(profile) {
                return Err(AppError::InvalidRequest(format!(
                    "上传目标档案名称无效：{profile}"
                )));
            }
            return Ok(format!(
                "/api/upload?profile={}",
                urlencoding::encode(profile)
            ));
        }
        return Ok("/api/upload".to_string());
    };
    if !valid_kanban_task_id(task) {
        return Err(AppError::InvalidRequest(format!(
            "看板任务编号无效：{task}"
        )));
    }
    let mut path = format!("/api/plugins/kanban/tasks/{task}/attachments");
    if let Some(board) = input
        .kanban_board
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
    {
        if !crate::commands::kanban_events::valid_board_slug(board) {
            return Err(AppError::InvalidRequest(format!("看板名称无效：{board}")));
        }
        path.push_str("?board=");
        path.push_str(board);
    }
    Ok(path)
}

#[cfg(test)]
mod external_request_tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    #[serial_test::serial]
    async fn model_endpoint_pins_private_dns_answers_and_bypasses_manual_proxies() {
        use crate::network_proxy::{Config, Store};

        let root = tempfile::tempdir().unwrap();
        let target = MockServer::start().await;
        let proxy = MockServer::start().await;
        Mock::given(path("/v1/models"))
            .respond_with(ResponseTemplate::new(200).set_body_string("direct"))
            .expect(2)
            .mount(&target)
            .await;
        let host = "model.example.invalid";
        let url = url::Url::parse(&format!(
            "http://{host}:{}/v1/models",
            target.address().port()
        ))
        .unwrap();
        for scheme in ["http", "socks5"] {
            let config = Config::parse(serde_json::json!({
                "schemaVersion": 1, "mode": "manual", "bypass": [],
                "manual": { "scheme": scheme, "host": "127.0.0.1", "port": proxy.address().port(), "credentialRef": null },
            })).unwrap();
            let snapshot = Store::default()
                .publish(root.path().join("prefs.json"), config, 2)
                .unwrap();
            let client = model_endpoint_client(&snapshot, host, &[*target.address()]).unwrap();
            let request = serde_json::from_value(serde_json::json!({
                "path": url.as_str(), "allowModelEndpoint": true
            }))
            .unwrap();
            let response = external_request_impl_with_client(request, url.clone(), &client)
                .await
                .unwrap();
            assert_eq!(response.body, "direct");
        }
        assert!(proxy.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn credentialed_post_is_not_replayed_without_the_proxy() {
        let target = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/secret"))
            .respond_with(ResponseTemplate::new(200))
            .expect(0)
            .mount(&target)
            .await;

        let proxy = TcpListener::bind(("127.0.0.1", 0)).expect("bind proxy");
        let proxy_addr = proxy.local_addr().expect("proxy address");
        let (captured_tx, captured_rx) = mpsc::channel();
        let proxy_thread = thread::spawn(move || {
            let (mut stream, _) = proxy.accept().expect("accept proxied request");
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .expect("set read timeout");
            let mut buf = vec![0_u8; 8192];
            let count = stream.read(&mut buf).unwrap_or(0);
            captured_tx
                .send(String::from_utf8_lossy(&buf[..count]).to_string())
                .expect("send captured request");
            // Drop without a response to emulate a proxy connection failure.
        });

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .proxy(reqwest::Proxy::all(format!("http://{}", proxy_addr)).expect("valid proxy URL"))
            .build()
            .expect("build proxied client");
        let target_url: url::Url = format!("{}/secret", target.uri())
            .parse()
            .expect("valid target URL");

        let result = external_request_impl_with_client(
            ApiRequestInput {
                allow_model_endpoint: false,
                path: target_url.to_string(),
                method: Some("POST".to_string()),
                headers: Some(HashMap::from([(
                    "Authorization".to_string(),
                    "Bearer sk-sensitive".to_string(),
                )])),
                body: Some("{\"prompt\":\"hello\"}".to_string()),
            },
            target_url,
            &client,
        )
        .await
        .expect("network errors are returned as a result envelope");

        assert!(!result.ok);
        assert_eq!(result.status, 0);
        let captured = captured_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("proxy should receive exactly one request");
        assert!(captured.contains("Bearer sk-sensitive"));
        proxy_thread.join().expect("proxy thread");
        target.verify().await;
    }
}

#[cfg(test)]
mod auth_retry_tests {
    use super::*;
    use crate::connection::{self, ConnectionConfig, ConnectionMode, RemoteAuthMode};
    use std::sync::Arc;
    use wiremock::{
        matchers::{header, path},
        Mock, MockServer, ResponseTemplate,
    };

    struct Env(&'static str, Option<std::ffi::OsString>);
    impl Env {
        fn set(key: &'static str, value: impl AsRef<std::ffi::OsStr>) -> Self {
            let guard = Self(key, std::env::var_os(key));
            std::env::set_var(key, value);
            guard
        }
    }
    impl Drop for Env {
        fn drop(&mut self) {
            match &self.1 {
                Some(value) => std::env::set_var(self.0, value),
                None => std::env::remove_var(self.0),
            }
        }
    }

    fn version() -> ApiRequestInput {
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/version".into(),
            method: None,
            body: None,
            headers: None,
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn concurrent_401s_both_retry_with_the_same_rotated_dashboard_token() {
        let _token = Env::set("HERMES_DESKTOP_SESSION_TOKEN", "rotated");
        let app = tauri::test::mock_app();
        let server = MockServer::start().await;
        for (token, code) in [("old", 401), ("rotated", 200)] {
            Mock::given(path("/api/version"))
                .and(header("Authorization", format!("Bearer {token}")))
                .respond_with(ResponseTemplate::new(code))
                .expect(2)
                .mount(&server)
                .await;
        }
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = server.uri();
            inner.connection_mode = ConnectionMode::Local;
            inner.session_token = Some("old".into());
        }
        let request = || {
            api_request_from_state_for_caller(
                app.handle(),
                version(),
                &state,
                ApiCaller::NativeDesktop,
            )
        };
        let (a, b) = tokio::join!(request(), request());
        assert_eq!((a.unwrap().status, b.unwrap().status), (200, 200));
        assert_eq!(
            state.inner.lock().unwrap().session_token.as_deref(),
            Some("rotated")
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn rotated_cookie_is_persisted_across_main_link_cycles_but_not_backend_changes() {
        let dir = tempfile::tempdir().unwrap();
        let _root = Env::set(crate::process::runtime::RUNTIME_ROOT_ENV, dir.path());
        let app = tauri::test::mock_app();
        let server = MockServer::start().await;
        let state = Arc::new(AppState::new());
        let session = crate::oauth_session::session_for(&server.uri()).unwrap();
        connection::write_config(&ConnectionConfig {
            mode: ConnectionMode::Remote,
            remote_url: Some(server.uri()),
            remote_auth_mode: RemoteAuthMode::Oauth,
            ..Default::default()
        })
        .unwrap();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = server.uri();
            inner.connection_mode = ConnectionMode::Remote;
            inner.oauth_session = Some(session.clone());
        }
        for (value, switch) in [("rotated", false), ("stale", true)] {
            let pending = state.clone();
            Mock::given(path("/api/version"))
                .respond_with(move |_: &wiremock::Request| {
                    if switch {
                        pending.inner.lock().unwrap().invalidate_backend();
                    } else {
                        crate::gateway_link::cycle_link(&pending);
                    }
                    ResponseTemplate::new(200).insert_header(
                        "set-cookie",
                        format!("hermes_session_rt={value}; Path=/; HttpOnly"),
                    )
                })
                .up_to_n_times(1)
                .expect(1)
                .mount(&server)
                .await;
            let response = api_request_from_state_for_caller(
                app.handle(),
                version(),
                &state,
                ApiCaller::NativeDesktop,
            )
            .await
            .unwrap();
            assert_eq!(response.status, 200);
            assert_eq!(session.export_cookies()[0].value, value);
            assert_eq!(
                connection::read_config().remote_session.unwrap()[0].value,
                "rotated"
            );
        }
        crate::oauth_session::drop_session(&server.uri());
    }

    #[test]
    fn network_proxy_routes_are_host_level_and_never_append_profile_query() {
        let mut master_hdr = std::collections::HashMap::new();
        master_hdr.insert("X-Hermes-Profile".to_string(), "master".to_string());

        for (route, verb) in [
            ("/api/network-proxy", "GET"),
            ("/api/network-proxy/status", "GET"),
            ("/api/network-proxy/probe", "POST"),
            ("/api/network-proxy/probe?target=xai", "POST"),
            ("/api/network/proxy", "GET"),
            ("/api/network/proxy/probe", "POST"),
        ] {
            assert!(
                crate::process::gateway_control::is_host_level_route(route, Some(verb)),
                "expected host-level route: {route}"
            );
            assert_eq!(
                crate::process::gateway_control::native_grant_profile_with_headers(
                    route,
                    None,
                    Some(verb),
                    Some(&master_hdr),
                )
                .unwrap(),
                (None, false),
                "network proxy route must not pick up X-Hermes-Profile: {route}"
            );
        }
    }
}

#[cfg(all(test, unix))]
mod native_retry_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::UnixListener;
    use wiremock::{
        matchers::{header, method, path},
        Mock, MockServer, ResponseTemplate,
    };

    use crate::process::gateway_control::GatewayEndpoint;
    use tauri::Manager;

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Scenario {
        Unavailable,
        StaleOwner,
        MissingSocket,
        Upload,
    }
    use Scenario::*;

    /// A real Unix control exchange and a read-only attach CLI fixture.
    /// A second HTTP listener makes reuse of either the first URL or ticket observable.
    async fn exercise(
        verb: &str,
        scenario: Scenario,
        switch: bool,
        retry_status: u16,
    ) -> Result<u16, AppError> {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();
        // Delay publishing the control socket until the attach CLI runs.
        let missing = scenario == MissingSocket;
        let socket = home.join(if missing {
            "pending.sock"
        } else {
            "gateway.sock"
        });
        let listener = UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        let app = tauri::test::mock_app();
        app.manage(AppState::new());
        let state = app.state::<AppState>();
        let first = MockServer::start().await;
        let second = MockServer::start().await;
        let can_retry = !switch && verb != "POST";
        let upload = scenario == Upload;
        Mock::given(method(verb))
            .and(path(if upload {
                "/api/upload"
            } else {
                "/api/version"
            }))
            .and(header("X-Hermes-Gateway-Ticket", "ticket-0"))
            .respond_with(ResponseTemplate::new(if upload { 201 } else { 503 }))
            .expect(u64::from(!missing && scenario != StaleOwner))
            .mount(&first)
            .await;
        Mock::given(method(verb))
            .and(path("/api/version"))
            .and(header("X-Hermes-Gateway-Ticket", "ticket-1"))
            .respond_with(ResponseTemplate::new(retry_status))
            .expect(u64::from(can_retry))
            .mount(&second)
            .await;

        let endpoint = GatewayEndpoint {
            profile_id: home.to_string_lossy().into_owned(),
            instance_id: "old".into(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: first.uri(),
            capabilities: vec!["session-authority-v1".into()],
            supervisor: String::new(),
            control_home: None,
            code_sha: None,
            transport: None,
        };
        let next = GatewayEndpoint {
            instance_id: "new".into(),
            api_origin: second.uri(),
            ..endpoint.clone()
        };
        let marker = home.join("discovery");
        let native = Arc::new(NativeGatewayClient::new(
            endpoint,
            Some("/bin/sh".into()),
            vec![
                "-c".into(),
                r#"test "$1 $2 $3" = 'gateway attach --json' || exit 9
                echo discovery >> "$MARKER"
                dir="$(dirname "$MARKER")"
                if test -S "$dir/pending.sock"; then
                    mv "$dir/pending.sock" "$dir/gateway.sock" || exit 8
                fi
                echo "$VERDICT""#
                    .into(),
                "hermes".into(),
            ],
            vec![
                ("MARKER".into(), marker.to_string_lossy().into_owned()),
                (
                    "VERDICT".into(),
                    serde_json::json!({"state":"ready","endpoint":next}).to_string(),
                ),
            ],
        ));
        let owner = {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = first.uri();
            inner.native_gateway = Some(native.clone());
            BackendSnapshot::capture(&inner)
        };
        let handle = app.handle().clone();
        let tickets = tokio::spawn(async move {
            let control_state = handle.state::<AppState>();
            for i in usize::from(missing)..=usize::from(can_retry) {
                let (pipe, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(pipe);
                let mut line = String::new();
                stream.read_line(&mut line).await.unwrap();
                let req: serde_json::Value = serde_json::from_str(&line).unwrap();
                assert_eq!(
                    req["params"]["instance_id"],
                    if i == 0 { "old" } else { "new" }
                );
                assert_eq!(req["params"]["purpose"], "native-http");
                if switch {
                    control_state.inner.lock().unwrap().invalidate_backend();
                } else {
                    crate::gateway_link::cycle_link(&control_state);
                }
                let reply = serde_json::json!({"id":1,"protocol":1,"ok":true,"result":{
                    "profile_id":req["params"]["profile_id"],
                    "instance_id": if scenario == StaleOwner || i==1 {"new"} else {"old"}, "ticket":format!("ticket-{i}")}});
                stream
                    .write_all(format!("{reply}\n").as_bytes())
                    .await
                    .unwrap();
            }
        });
        let input = ApiRequestInput {
            allow_model_endpoint: false,
            path: format!("{}/api/version?view=brief", first.uri()),
            method: Some(verb.into()),
            headers: None,
            body: None,
        };
        let result = if upload {
            upload_file(
                UploadFileInput {
                    session_id: "session".into(),
                    name: "file.txt".into(),
                    data: "YQ==".into(),
                    r#type: Some("text/plain".into()),
                    profile: None,
                    kanban_board: None,
                    kanban_task: None,
                },
                state.clone(),
            )
            .await
        } else {
            native_request(
                &state,
                &owner,
                &native,
                input,
                GatewayTicketPurpose::NativeHttp,
                None,
            )
            .await
        };
        tokio::time::timeout(Duration::from_secs(2), tickets)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(marker)
                .unwrap_or_default()
                .lines()
                .count(),
            usize::from(can_retry)
        );
        assert_eq!(state.inner.lock().unwrap().api_base_url, first.uri());
        result.map(|r| r.status)
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn desktop_soul_enriches_only_successful_managed_profile_creates() {
        use crate::connection::ConnectionMode;
        use std::fs;

        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700)).unwrap();
        let target = base.join("profiles/work");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("config.yaml"), "").unwrap();
        let socket = base.join("gateway.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        fs::set_permissions(socket, fs::Permissions::from_mode(0o600)).unwrap();
        let app = tauri::test::mock_app();
        let state = AppState::new();
        let server = MockServer::start().await;
        let endpoint = GatewayEndpoint {
            profile_id: base.to_string_lossy().into_owned(),
            instance_id: "owner".into(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: server.uri(),
            capabilities: vec!["session-authority-v1".into()],
            supervisor: String::new(),
            control_home: None,
            code_sha: None,
            transport: None,
        };
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = server.uri();
            inner.hermes_home_base = endpoint.profile_id.clone();
            inner.native_gateway = Some(Arc::new(NativeGatewayClient::new(
                endpoint,
                None,
                vec![],
                vec![],
            )));
        }
        let tickets = tokio::spawn(async move {
            loop {
                let (pipe, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(pipe);
                let mut line = String::new();
                stream.read_line(&mut line).await.unwrap();
                let req: serde_json::Value = serde_json::from_str(&line).unwrap();
                assert_eq!(req["params"]["purpose"], "native-profile-create");
                let reply = serde_json::json!({"id":1,"protocol":1,"ok":true,"result":{
                    "profile_id":req["params"]["profile_id"],"instance_id":"owner","ticket":"create"}});
                stream
                    .write_all(format!("{reply}\n").as_bytes())
                    .await
                    .unwrap();
            }
        });
        for (mode, status, ok, name, seeded) in [
            (ConnectionMode::Local, 200, true, "work", false),
            (ConnectionMode::Managed, 409, false, "work", false),
            (ConnectionMode::Managed, 200, false, "work", false),
            (ConnectionMode::Managed, 200, true, "../work", false),
            (ConnectionMode::Managed, 200, true, "default", false),
            (ConnectionMode::Managed, 200, true, "Work", true),
        ] {
            state.inner.lock().unwrap().connection_mode = mode;
            let _mock = Mock::given(method("POST"))
                .and(path("/api/profiles"))
                .respond_with(
                    ResponseTemplate::new(status).set_body_json(serde_json::json!({
                        "name": name, "ok": ok, "path": base,
                    })),
                )
                .expect(1)
                .mount_as_scoped(&server)
                .await;
            let input = ApiRequestInput {
                allow_model_endpoint: false,
                path: "/api/profiles".into(),
                method: Some("POST".into()),
                headers: None,
                body: Some(serde_json::json!({"name": name}).to_string()),
            };
            let response = api_request_from_state_for_caller(
                app.handle(),
                input,
                &state,
                ApiCaller::NativeDesktop,
            )
            .await
            .unwrap();
            assert_eq!(response.status, status);
            assert!(!base.join("SOUL.md").exists());
            assert_eq!(
                target.join("SOUL.md").exists(),
                seeded,
                "{mode:?} {status} {name}"
            );
        }
        tickets.abort();
    }

    #[tokio::test]
    async fn rediscovery_survives_main_link_cycles_and_remints_once_for_safe_reads_only() {
        assert_eq!(exercise("GET", StaleOwner, false, 200).await.unwrap(), 200);
        assert_eq!(
            exercise("HEAD", Unavailable, false, 204).await.unwrap(),
            204
        );
        assert_eq!(exercise("GET", Unavailable, false, 503).await.unwrap(), 503);
        assert_eq!(
            exercise("POST", Unavailable, false, 200).await.unwrap(),
            503
        );
        assert!(exercise("POST", StaleOwner, false, 200).await.is_err());
    }

    #[tokio::test]
    async fn missing_control_socket_is_rediscovered_only_for_safe_reads() {
        assert_eq!(
            exercise("GET", MissingSocket, false, 200).await.unwrap(),
            200
        );
        assert!(exercise("POST", MissingSocket, false, 200).await.is_err());
    }

    #[tokio::test]
    async fn native_upload_survives_a_main_link_cycle_during_ticket_mint() {
        assert_eq!(exercise("POST", Upload, false, 201).await.unwrap(), 201);
    }

    #[tokio::test]
    async fn stale_generation_cannot_rediscover_or_replay() {
        assert!(exercise("GET", StaleOwner, true, 200).await.is_err());
    }

    #[tokio::test]
    async fn external_request_hashes_exact_raw_wire_bytes_including_utf8_bom() {
        use base64::Engine;
        use sha2::{Digest, Sha256};

        let server = MockServer::start().await;
        let json = br#"{"schemaVersion":1,"ok":true}"#;
        let mut bom_payload = vec![0xEF, 0xBB, 0xBF];
        bom_payload.extend_from_slice(json);

        let expected_sha = {
            let digest = Sha256::digest(&bom_payload);
            let mut hex = String::with_capacity(64);
            for byte in digest {
                use std::fmt::Write;
                let _ = write!(&mut hex, "{byte:02x}");
            }
            hex
        };

        Mock::given(method("GET"))
            .and(path("/bom.json"))
            .respond_with(
                ResponseTemplate::new(200).set_body_raw(bom_payload.clone(), "application/json"),
            )
            .expect(1)
            .mount(&server)
            .await;

        let target = url::Url::parse(&format!("{}/bom.json", server.uri())).unwrap();
        let res = external_request_impl(
            ApiRequestInput {
                allow_model_endpoint: false,
                path: target.to_string(),
                method: Some("GET".to_string()),
                headers: None,
                body: None,
            },
            target,
        )
        .await
        .expect("external_request_impl ok");

        assert_eq!(res.status, 200);
        assert_eq!(res.raw_bytes_len, Some(bom_payload.len()));
        assert_eq!(res.raw_bytes_len, Some(json.len() + 3));
        assert_eq!(res.raw_sha256.as_deref(), Some(expected_sha.as_str()));
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(
                res.raw_body_base64
                    .as_deref()
                    .expect("raw_body_base64 present"),
            )
            .expect("valid base64");
        assert_eq!(decoded, bom_payload);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn native_network_proxy_probe_omits_profile_query_under_non_default_profile() {
        use crate::connection::ConnectionMode;
        use std::fs;

        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700)).unwrap();
        let master_home = base.join("profiles/master");
        fs::create_dir_all(&master_home).unwrap();
        let socket = base.join("gateway.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        fs::set_permissions(socket, fs::Permissions::from_mode(0o600)).unwrap();

        let app = tauri::test::mock_app();
        let state = AppState::new();
        let server = MockServer::start().await;
        let endpoint = GatewayEndpoint {
            profile_id: base.to_string_lossy().into_owned(),
            instance_id: "owner".into(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: server.uri(),
            capabilities: vec!["session-authority-v1".into()],
            supervisor: String::new(),
            control_home: None,
            code_sha: None,
            transport: None,
        };
        let expected_profile_id = endpoint.profile_id.clone();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = ConnectionMode::Managed;
            inner.api_base_url = server.uri();
            inner.hermes_home_base = base.to_string_lossy().into_owned();
            inner.hermes_home = master_home.to_string_lossy().into_owned();
            inner.current_profile = "master".to_string();
            inner.native_gateway = Some(Arc::new(NativeGatewayClient::new(
                endpoint,
                None,
                vec![],
                vec![],
            )));
        }

        let tickets = tokio::spawn(async move {
            loop {
                let (pipe, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(pipe);
                let mut line = String::new();
                stream.read_line(&mut line).await.unwrap();
                let req: serde_json::Value = serde_json::from_str(&line).unwrap();
                assert_eq!(req["params"]["purpose"], "native-http");
                assert_eq!(req["params"]["profile_id"], expected_profile_id);
                let reply = serde_json::json!({
                    "id": 1,
                    "protocol": 1,
                    "ok": true,
                    "result": {
                        "profile_id": req["params"]["profile_id"],
                        "instance_id": "owner",
                        "ticket": "host-ticket"
                    }
                });
                stream
                    .write_all(format!("{reply}\n").as_bytes())
                    .await
                    .unwrap();
            }
        });

        let mut headers = std::collections::HashMap::new();
        headers.insert("X-Hermes-Profile".to_string(), "master".to_string());

        for (verb, route) in [
            ("GET", "/api/network-proxy/status"),
            ("POST", "/api/network-proxy/probe"),
            ("GET", "/api/network/proxy"),
            ("POST", "/api/network/proxy/probe"),
        ] {
            let _mock = Mock::given(method(verb))
                .and(path(route))
                .respond_with(|req: &wiremock::Request| {
                    if req.url.query_pairs().any(|(k, _)| k == "profile") {
                        return ResponseTemplate::new(400).set_body_json(serde_json::json!({
                            "error": "profile_not_supported"
                        }));
                    }
                    ResponseTemplate::new(200).set_body_json(serde_json::json!({ "ok": true }))
                })
                .expect(1)
                .mount_as_scoped(&server)
                .await;

            let response = api_request_from_state_for_caller(
                app.handle(),
                ApiRequestInput {
                    allow_model_endpoint: false,
                    path: route.to_string(),
                    method: Some(verb.to_string()),
                    headers: Some(headers.clone()),
                    body: if verb == "POST" {
                        Some(r#"{"target":"duckduckgo"}"#.to_string())
                    } else {
                        None
                    },
                },
                &state,
                ApiCaller::NativeDesktop,
            )
            .await
            .unwrap();
            assert_eq!(response.status, 200, "route={route}");
        }

        tickets.abort();
    }
}
