//! Loopback browser companion for the packaged desktop UI.
//!
//! The browser never receives the Core dashboard token or OAuth cookies. It
//! authenticates to this process with a separate process-lifetime bearer token;
//! Rust then forwards REST and the official `/api/ws` protocol using the live
//! desktop connection state.

use std::convert::Infallible;
use std::net::Ipv4Addr;
use std::sync::LazyLock;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{
    HeaderName, HeaderValue, ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN, AUTHORIZATION, CACHE_CONTROL, CONNECTION, CONTENT_SECURITY_POLICY,
    CONTENT_TYPE, HOST, ORIGIN, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_VERSION,
    UPGRADE, VARY,
};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use tauri::Manager;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};
use tokio_tungstenite::tungstenite::{Message, Utf8Bytes};
use tokio_tungstenite::WebSocketStream;

use crate::commands::api_proxy::{
    api_request_from_state_for_caller, is_owner_only_api_path, normalize_api_path_for_guard,
    ApiCaller, ApiRequestInput,
};
use crate::commands::kanban_events::{
    events_query, final_rejection, rejection_close_code, KANBAN_EVENTS_PATH,
};
use crate::error::AppError;
use crate::process::ws_dialer::{connect_core_stream_checked, CoreSocket};
use crate::state::{AppState, BrowserCompanionHandle, DashboardAuth};

const PREFERRED_PORT: u16 = 9546;
const MAX_REQUEST_BYTES: u64 = 100 * 1024 * 1024;
const COMPANION_TOKEN_HEADER: &str = "x-hermes-browser-token";

type CompanionBody = Full<Bytes>;

static PROXY_HTTP_CLIENT: LazyLock<crate::network_proxy::GatewayClients> = LazyLock::new(|| {
    crate::network_proxy::GatewayClients::new(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .redirect(reqwest::redirect::Policy::none())
    })
});

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenBrowserCompanionResult {
    pub ok: bool,
    pub url: String,
    pub port: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserRuntimeConfig {
    platform: &'static str,
    api_base_url: String,
    gateway_url: String,
    session_token: String,
    current_profile: String,
    connection_mode: String,
    backend_ready: bool,
    guide_state: String,
    managed_runtime_desired_state: String,
    managed_runtime_lifecycle_state: String,
    portable: bool,
    browser_companion: bool,
    telemetry_disabled: bool,
}

const NATIVE_GATEWAY_COMPANION_DISABLED_MESSAGE: &str =
    "当前连接不支持浏览器伴生模式；请前往「高级 → 引擎与连接 → 连接与访问」启用内置网页版。";

#[tauri::command]
pub async fn open_browser_companion(
    app: tauri::AppHandle,
) -> Result<OpenBrowserCompanionResult, AppError> {
    let existing = {
        let state = app.state::<AppState>();
        let inner = state.inner.lock()?;
        if !companion_allows_auth(&inner.dashboard_auth()) {
            return Err(AppError::InvalidRequest(
                NATIVE_GATEWAY_COMPANION_DISABLED_MESSAGE.to_string(),
            ));
        }
        inner.browser_companion.clone()
    };

    let handle = match existing {
        Some(handle) => handle,
        None => start_companion_server(&app).await?,
    };

    let companion_origin = format!("http://127.0.0.1:{}", handle.port);
    // In `tauri dev` the frontend assets are intentionally not embedded. Use
    // the live Vite page there, while keeping API/WS on the companion origin.
    // Debug bundles and release builds have web/dist and stay same-origin.
    let page_origin = if cfg!(dev) {
        current_dev_page_origin(&app)?
    } else {
        companion_origin.clone()
    };
    let launch_url = format!(
        "{}/#hermes-browser-origin={}&hermes-browser-token={}",
        page_origin.trim_end_matches('/'),
        urlencoding::encode(&companion_origin),
        urlencoding::encode(&handle.token),
    );

    open::that(&launch_url)
        .map_err(|error| AppError::Internal("无法打开系统浏览器".into()).with_raw(error))?;

    Ok(OpenBrowserCompanionResult {
        ok: true,
        url: page_origin,
        port: handle.port,
    })
}

fn current_dev_page_origin(app: &tauri::AppHandle) -> Result<String, AppError> {
    let window = app
        .get_webview_window(crate::tray::MAIN_WINDOW_LABEL)
        .ok_or_else(|| AppError::Internal("无法读取社区桌面版主窗口".to_string()))?;
    let current_url = window
        .url()
        .map_err(|error| AppError::Internal("无法读取社区桌面版当前地址".into()).with_raw(error))?;
    loopback_page_origin(&current_url).ok_or_else(|| {
        AppError::Internal(format!("当前桌面端地址不是本机 HTTP 地址：{current_url}"))
    })
}

fn loopback_page_origin(current_url: &url::Url) -> Option<String> {
    let origin = current_url.origin().ascii_serialization();
    is_loopback_origin(&origin).then_some(origin)
}

async fn start_companion_server(
    app: &tauri::AppHandle,
) -> Result<BrowserCompanionHandle, AppError> {
    let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, PREFERRED_PORT)).await {
        Ok(listener) => listener,
        Err(_) => TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|error| {
                AppError::Internal("浏览器伴生服务无法监听本机端口".into()).with_raw(error)
            })?,
    };
    let port = listener
        .local_addr()
        .map_err(|error| AppError::Internal("无法读取浏览器伴生端口".into()).with_raw(error))?
        .port();
    let token = generate_companion_token()?;
    let handle = BrowserCompanionHandle { port, token };

    {
        let state = app.state::<AppState>();
        state.inner.lock()?.browser_companion = Some(handle.clone());
    }

    let server_app = app.clone();
    let server_token = handle.token.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = serve(listener, server_app, server_token, port).await {
            log::error!("Browser companion server stopped: {error}");
        }
    });

    Ok(handle)
}

fn generate_companion_token() -> Result<String, AppError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|error| AppError::Internal("无法生成浏览器伴生令牌".into()).with_raw(error))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

async fn serve(
    listener: TcpListener,
    app: tauri::AppHandle,
    token: String,
    port: u16,
) -> Result<(), AppError> {
    loop {
        let (stream, _) = listener
            .accept()
            .await
            .map_err(|error| AppError::Internal("浏览器伴生连接失败".into()).with_raw(error))?;
        let io = TokioIo::new(stream);
        let request_app = app.clone();
        let request_token = token.clone();
        tauri::async_runtime::spawn(async move {
            let service = service_fn(move |request| {
                let app = request_app.clone();
                let token = request_token.clone();
                async move { handle_request(request, app, token, port).await }
            });
            if let Err(error) = http1::Builder::new()
                .serve_connection(io, service)
                .with_upgrades()
                .await
            {
                log::debug!("Browser companion connection ended: {error}");
            }
        });
    }
}

async fn handle_request(
    mut request: Request<Incoming>,
    app: tauri::AppHandle,
    token: String,
    port: u16,
) -> Result<Response<CompanionBody>, Infallible> {
    if !valid_host(request.headers().get(HOST), port) {
        return Ok(text_response(StatusCode::FORBIDDEN, "不允许访问此主机"));
    }

    let cors_origin = request
        .headers()
        .get(ORIGIN)
        .and_then(|value| value.to_str().ok())
        .filter(|origin| is_loopback_origin(origin))
        .and_then(|origin| HeaderValue::from_str(origin).ok());
    if request.headers().contains_key(ORIGIN) && cors_origin.is_none() {
        return Ok(text_response(
            StatusCode::FORBIDDEN,
            "不允许来自此地址的请求",
        ));
    }

    if request.method() == Method::OPTIONS {
        return Ok(with_cors(
            empty_response(StatusCode::NO_CONTENT),
            cors_origin.as_ref(),
        ));
    }

    let path = request.uri().path().to_string();
    let is_api_like = path.starts_with("/api/")
        || path.starts_with("/__hermes_")
        || normalize_api_path_for_guard(&path)
            .is_some_and(|norm| norm.starts_with("/api/") || norm.starts_with("/__hermes_"));

    if is_owner_only_companion_path(&path) {
        if !has_companion_token(&request, &token) {
            return Ok(with_cors(
                text_response(
                    StatusCode::UNAUTHORIZED,
                    "未获授权，请从桌面端重新打开浏览器连接",
                ),
                cors_origin.as_ref(),
            ));
        }
        return Ok(with_cors(
            owner_only_forbidden_response(),
            cors_origin.as_ref(),
        ));
    }

    if path == "/api/ws" {
        if !has_companion_token(&request, &token) {
            return Ok(with_cors(
                text_response(
                    StatusCode::UNAUTHORIZED,
                    "未获授权，请从桌面端重新打开浏览器连接",
                ),
                cors_origin.as_ref(),
            ));
        }
        if !companion_allows_app(&app) {
            return Ok(with_cors(
                owner_only_forbidden_response(),
                cors_origin.as_ref(),
            ));
        }
        return Ok(websocket_upgrade(&mut request, app, None));
    }

    // 看板事件流：和 /api/ws 一样由 Rust 带桌面端凭据去连，浏览器只拿得到伴生令牌。
    if path == KANBAN_EVENTS_PATH {
        if !has_companion_token(&request, &token) {
            return Ok(with_cors(
                text_response(
                    StatusCode::UNAUTHORIZED,
                    "未获授权，请从桌面端重新打开浏览器连接",
                ),
                cors_origin.as_ref(),
            ));
        }
        if !companion_allows_app(&app) {
            return Ok(with_cors(
                owner_only_forbidden_response(),
                cors_origin.as_ref(),
            ));
        }
        let query = match kanban_events_query(request.uri().query()) {
            Ok(query) => query,
            Err(error) => {
                return Ok(with_cors(
                    text_response(StatusCode::BAD_REQUEST, &error.to_string()),
                    cors_origin.as_ref(),
                ))
            }
        };
        let socket = CoreSocket {
            path: KANBAN_EVENTS_PATH,
            query,
        };
        return Ok(websocket_upgrade(&mut request, app, Some(socket)));
    }

    if path == "/__hermes_runtime" {
        if !has_companion_token(&request, &token) {
            return Ok(with_cors(
                text_response(
                    StatusCode::UNAUTHORIZED,
                    "未获授权，请从桌面端重新打开浏览器连接",
                ),
                cors_origin.as_ref(),
            ));
        }
        let response = match runtime_config_response(&app.state::<AppState>(), &token, port) {
            Ok(response) => response,
            Err(error) => text_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
        };
        return Ok(with_cors(response, cors_origin.as_ref()));
    }

    if is_api_like {
        if !has_companion_token(&request, &token) {
            return Ok(with_cors(
                text_response(
                    StatusCode::UNAUTHORIZED,
                    "未获授权，请从桌面端重新打开浏览器连接",
                ),
                cors_origin.as_ref(),
            ));
        }
        // 再次按规范化路径兜底拦截，防止任何绕过进入 binary proxy_http 或 proxy_desktop_api。
        if is_owner_only_api_path(&path) {
            return Ok(with_cors(
                owner_only_forbidden_response(),
                cors_origin.as_ref(),
            ));
        }
        // 上传和附件下载是二进制，不能走要求 UTF-8 的 proxy_desktop_api。
        let response = if path == "/api/upload" || is_binary_kanban_route(request.method(), &path) {
            proxy_http(request, &app).await
        } else {
            proxy_desktop_api(request, &app).await
        };
        return Ok(with_cors(response, cors_origin.as_ref()));
    }

    Ok(serve_asset(&app, &path))
}

async fn proxy_desktop_api(
    request: Request<Incoming>,
    app: &tauri::AppHandle,
) -> Response<CompanionBody> {
    let method = request.method().as_str().to_string();
    let path = request
        .uri()
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/")
        .to_string();
    let headers = request
        .headers()
        .iter()
        .filter(|(name, _)| should_forward_request_header(name.as_str()))
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.as_str().to_string(), value.to_string()))
        })
        .collect();
    let body = match request
        .into_body()
        .collect()
        .await
        .map(|collected| collected.to_bytes())
    {
        Ok(body) if body.len() as u64 <= MAX_REQUEST_BYTES => body,
        Ok(_) => return text_response(StatusCode::PAYLOAD_TOO_LARGE, "请求内容过大"),
        Err(_) => return text_response(StatusCode::BAD_REQUEST, "无法读取请求内容"),
    };
    let body = if body.is_empty() {
        None
    } else {
        match String::from_utf8(body.to_vec()) {
            Ok(body) => Some(body),
            Err(_) => return text_response(StatusCode::BAD_REQUEST, "请求内容必须使用 UTF-8 编码"),
        }
    };
    let state = app.state::<AppState>();
    let result = match api_request_from_state_for_caller(
        app,
        ApiRequestInput {
            allow_model_endpoint: false,
            path,
            method: Some(method),
            headers: Some(headers),
            body,
        },
        &state,
        ApiCaller::BrowserCompanion,
    )
    .await
    {
        Ok(result) => result,
        Err(error) => return text_response(StatusCode::BAD_GATEWAY, &error.to_string()),
    };

    let mut response = Response::new(Full::new(Bytes::from(result.body)));
    *response.status_mut() =
        StatusCode::from_u16(result.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    for (name, value) in result.headers {
        if !should_forward_response_header(&name) {
            continue;
        }
        let Ok(name) = HeaderName::from_bytes(name.as_bytes()) else {
            continue;
        };
        let Ok(value) = HeaderValue::from_str(&value) else {
            continue;
        };
        response.headers_mut().append(name, value);
    }
    response
}

fn companion_allows_auth(auth: &DashboardAuth) -> bool {
    matches!(auth, DashboardAuth::Token(_) | DashboardAuth::Oauth(_))
}

fn companion_allows_app(app: &tauri::AppHandle) -> bool {
    let state = app.state::<AppState>();
    state
        .inner
        .lock()
        .map(|inner| companion_allows_auth(&inner.dashboard_auth()))
        .unwrap_or(false)
}

fn is_owner_only_companion_path(path: &str) -> bool {
    // Only apply to API-shaped or malformed paths (never block normal SPA assets).
    match normalize_api_path_for_guard(path) {
        None => true,
        Some(norm) if norm.starts_with("/api/") => is_owner_only_api_path(path),
        Some(_) => false,
    }
}

fn owner_only_forbidden_response() -> Response<CompanionBody> {
    let payload = serde_json::json!({
        "ok": false,
        "error": "owner_only_route",
        "message": "此操作仅支持在桌面应用中执行"
    });
    json_response(StatusCode::FORBIDDEN, &payload)
        .unwrap_or_else(|_| text_response(StatusCode::FORBIDDEN, "Forbidden"))
}

/// 看板附件的上传（multipart）和下载（文件内容）。
fn is_binary_kanban_route(method: &Method, path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/plugins/kanban/") else {
        return false;
    };
    (method == Method::POST && rest.starts_with("tasks/") && rest.ends_with("/attachments"))
        || (method == Method::GET && rest.starts_with("attachments/"))
}

/// 浏览器带来的事件流查询参数里只取 board / since（校验后重建），伴生令牌不往内核带。
fn kanban_events_query(query: Option<&str>) -> Result<Vec<(String, String)>, AppError> {
    let mut board = None;
    let mut since = None;
    for (key, value) in url::form_urlencoded::parse(query.unwrap_or_default().as_bytes()) {
        match key.as_ref() {
            "board" => board = Some(value.into_owned()),
            "since" => {
                since =
                    Some(value.parse::<u64>().map_err(|_| {
                        AppError::InvalidRequest(format!("看板更新位置无效：{value}"))
                    })?)
            }
            _ => {}
        }
    }
    events_query(board.as_deref(), since)
}

fn valid_host(value: Option<&HeaderValue>, port: u16) -> bool {
    let Some(host) = value.and_then(|value| value.to_str().ok()) else {
        return false;
    };
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

fn is_loopback_origin(origin: &str) -> bool {
    let Ok(url) = url::Url::parse(origin) else {
        return false;
    };
    if url.scheme() != "http" {
        return false;
    }
    match url.host_str() {
        Some("localhost") => true,
        Some(host) => host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback()),
        None => false,
    }
}

fn has_companion_token(request: &Request<Incoming>, expected: &str) -> bool {
    let bearer = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    let explicit = request
        .headers()
        .get(COMPANION_TOKEN_HEADER)
        .and_then(|value| value.to_str().ok());
    let query = request.uri().query().and_then(|query| {
        url::form_urlencoded::parse(query.as_bytes())
            .find(|(key, _)| key == "token")
            .map(|(_, value)| value.into_owned())
    });
    bearer == Some(expected) || explicit == Some(expected) || query.as_deref() == Some(expected)
}

fn runtime_config_response(
    state: &AppState,
    token: &str,
    port: u16,
) -> Result<Response<CompanionBody>, AppError> {
    let inner = state.inner.lock()?;
    let control = crate::desktop_control::read();
    let installed = crate::process::runtime::read_current_record().is_some();
    let managed_running = inner.connection_mode == crate::connection::ConnectionMode::Managed
        && inner
            .dashboard_handle
            .as_ref()
            .is_some_and(|handle| handle.is_managed());
    let lifecycle =
        crate::desktop_control::managed_runtime_lifecycle_state(installed, managed_running);
    let origin = format!("http://127.0.0.1:{port}");
    let payload = BrowserRuntimeConfig {
        platform: "web",
        api_base_url: origin.clone(),
        gateway_url: format!(
            "ws://127.0.0.1:{port}/api/ws?token={}",
            urlencoding::encode(token)
        ),
        session_token: token.to_string(),
        current_profile: inner.current_profile.clone(),
        connection_mode: inner.connection_mode.as_str().to_string(),
        backend_ready: inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty(),
        guide_state: control.guide_state.as_str().to_string(),
        managed_runtime_desired_state: control.managed_runtime_desired_state.as_str().to_string(),
        managed_runtime_lifecycle_state: lifecycle.to_string(),
        portable: crate::process::runtime::portable_mode_active(),
        browser_companion: true,
        telemetry_disabled: super::gateway::telemetry_disabled_from_env(),
    };
    json_response(StatusCode::OK, &payload)
}

async fn proxy_http(request: Request<Incoming>, app: &tauri::AppHandle) -> Response<CompanionBody> {
    let (base_url, auth, mode) = {
        let state = app.state::<AppState>();
        let inner = match state.inner.lock() {
            Ok(inner) => inner,
            Err(error) => {
                return text_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &AppError::from(error).to_string(),
                )
            }
        };
        (
            inner.api_base_url.clone(),
            inner.dashboard_auth(),
            inner.connection_mode,
        )
    };
    if base_url.trim().is_empty() {
        return text_response(StatusCode::SERVICE_UNAVAILABLE, "内核尚未就绪");
    }

    let method = match reqwest::Method::from_bytes(request.method().as_str().as_bytes()) {
        Ok(method) => method,
        Err(_) => return text_response(StatusCode::BAD_REQUEST, "不支持此请求方式"),
    };
    let path = request
        .uri()
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/")
        .to_string();
    let target = format!("{}{}", base_url.trim_end_matches('/'), path);
    let request_headers = request.headers().clone();
    let body = match request
        .into_body()
        .collect()
        .await
        .map(|collected| collected.to_bytes())
    {
        Ok(body) if body.len() as u64 <= MAX_REQUEST_BYTES => body,
        Ok(_) => return text_response(StatusCode::PAYLOAD_TOO_LARGE, "请求内容过大"),
        Err(_) => return text_response(StatusCode::BAD_REQUEST, "无法读取请求内容"),
    };

    let mut upstream = match &auth {
        DashboardAuth::Token(_) => {
            let client = if mode == crate::connection::ConnectionMode::Remote {
                PROXY_HTTP_CLIENT.for_url(&base_url)
            } else {
                &PROXY_HTTP_CLIENT.direct
            };
            client.request(method, &target)
        }
        DashboardAuth::Oauth(session) => session.client().request(method, &target),
        // Browser Companion must never mint native local-gateway owner tickets (Astra P0-03).
        DashboardAuth::Unavailable | DashboardAuth::NativeGateway(_) => {
            return owner_only_forbidden_response()
        }
    };
    if let DashboardAuth::Token(Some(real_token)) = &auth {
        upstream = upstream
            .header(AUTHORIZATION.as_str(), format!("Bearer {real_token}"))
            .header("x-hermes-session-token", real_token);
    }
    for (name, value) in &request_headers {
        if should_forward_request_header(name.as_str()) {
            upstream = upstream.header(name.as_str(), value.as_bytes());
        }
    }
    if !body.is_empty() {
        upstream = upstream.body(body);
    }

    let result = match upstream.send().await {
        Ok(result) => result,
        Err(error) => {
            return text_response(StatusCode::BAD_GATEWAY, &AppError::from(error).to_string())
        }
    };
    if let DashboardAuth::Oauth(session) = &auth {
        if session.take_dirty() {
            crate::oauth_session::persist_if_dirty(&base_url, session);
        }
    }

    let status = result.status();
    let headers = result.headers().clone();
    let body = match result.bytes().await {
        Ok(body) => body,
        Err(error) => {
            return text_response(StatusCode::BAD_GATEWAY, &AppError::from(error).to_string())
        }
    };
    let mut response = Response::new(Full::new(body));
    *response.status_mut() = status;
    for (name, value) in &headers {
        if should_forward_response_header(name.as_str()) {
            response.headers_mut().append(name.clone(), value.clone());
        }
    }
    response
}

fn should_forward_request_header(name: &str) -> bool {
    !matches!(
        name.to_ascii_lowercase().as_str(),
        "authorization"
            | "x-hermes-session-token"
            | COMPANION_TOKEN_HEADER
            | "host"
            | "content-length"
            | "connection"
            | "origin"
            | "accept-encoding"
            | "upgrade"
    )
}

fn should_forward_response_header(name: &str) -> bool {
    !matches!(
        name.to_ascii_lowercase().as_str(),
        "content-length"
            | "connection"
            | "transfer-encoding"
            | "set-cookie"
            | "access-control-allow-origin"
            | "access-control-allow-headers"
            | "access-control-allow-methods"
    )
}

fn websocket_upgrade(
    request: &mut Request<Incoming>,
    app: tauri::AppHandle,
    socket: Option<CoreSocket>,
) -> Response<CompanionBody> {
    let key = request
        .headers()
        .get(SEC_WEBSOCKET_KEY)
        .and_then(|value| value.to_str().ok());
    let version_ok = request
        .headers()
        .get(SEC_WEBSOCKET_VERSION)
        .is_some_and(|value| value == "13");
    let upgrade_ok = request
        .headers()
        .get(UPGRADE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    let connection_ok = request
        .headers()
        .get(CONNECTION)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(',')
                .any(|part| part.trim().eq_ignore_ascii_case("upgrade"))
        });
    let Some(key) = key.filter(|_| version_ok && upgrade_ok && connection_ok) else {
        return text_response(StatusCode::BAD_REQUEST, "实时连接请求无效");
    };

    let accept = derive_accept_key(key.as_bytes());
    let on_upgrade = hyper::upgrade::on(request);
    tauri::async_runtime::spawn(async move {
        let upgraded = match on_upgrade.await {
            Ok(upgraded) => upgraded,
            Err(error) => {
                log::debug!("Browser companion WebSocket upgrade failed: {error}");
                return;
            }
        };
        let client =
            WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await;
        if let Err(error) = relay_websocket(client, app, socket).await {
            log::debug!("Browser companion WebSocket relay ended: {error}");
        }
    });

    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(UPGRADE, "websocket")
        .header(CONNECTION, "Upgrade")
        .header(SEC_WEBSOCKET_ACCEPT, accept)
        .body(Full::new(Bytes::new()))
        .expect("valid WebSocket upgrade response")
}

/// `socket` 为 None 时连 `/api/ws`；否则连同一内核的另一条 WebSocket（看板事件流）。
async fn relay_websocket<S>(
    mut client: WebSocketStream<S>,
    app: tauri::AppHandle,
    socket: Option<CoreSocket>,
) -> Result<(), AppError>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

    let state = app.state::<AppState>();
    let mut upstream = match connect_core_stream_checked(&app, &state, socket.as_ref()).await {
        Ok(upstream) => upstream,
        Err(failure) => {
            // 看板事件流握手被内核拒绝时给页面 44xx，页面当作终态不再重连。
            let code = socket
                .as_ref()
                .and_then(|_| final_rejection(failure.http_status, &failure.error))
                .map(|status| CloseCode::from(rejection_close_code(status)))
                .unwrap_or(CloseCode::Error);
            let reason = Utf8Bytes::from(
                failure
                    .error
                    .to_string()
                    .chars()
                    .take(100)
                    .collect::<String>(),
            );
            let _ = client
                .send(Message::Close(Some(CloseFrame { code, reason })))
                .await;
            return Err(failure.error);
        }
    };

    loop {
        tokio::select! {
            item = client.next() => match item {
                Some(Ok(Message::Close(frame))) => {
                    let _ = upstream.send(Message::Close(frame)).await;
                    break;
                }
                Some(Ok(Message::Ping(_))) => {
                    if client.flush().await.is_err() { break; }
                }
                Some(Ok(Message::Frame(_) | Message::Pong(_))) => {}
                Some(Ok(message)) => {
                    if upstream.send(message).await.is_err() { break; }
                }
                Some(Err(error)) => return Err(AppError::GatewayWs("浏览器实时连接已中断".into()).with_raw(error)),
                None => break,
            },
            item = upstream.next() => match item {
                Some(Ok(Message::Close(frame))) => {
                    let _ = client.send(Message::Close(frame)).await;
                    break;
                }
                Some(Ok(Message::Ping(_))) => {
                    if upstream.flush().await.is_err() { break; }
                }
                Some(Ok(Message::Frame(_) | Message::Pong(_))) => {}
                Some(Ok(message)) => {
                    if client.send(message).await.is_err() { break; }
                }
                Some(Err(error)) => return Err(AppError::GatewayWs("浏览器实时连接已中断".into()).with_raw(error)),
                None => break,
            },
        }
    }

    let _ = client.close(None).await;
    let _ = upstream.close(None).await;
    Ok(())
}

fn resolve_asset(app: &tauri::AppHandle, path: &str) -> Option<tauri::Asset> {
    app.asset_resolver()
        .get(path.to_string())
        .or_else(|| app.asset_resolver().get(format!("/{path}")))
}

fn serve_asset(app: &tauri::AppHandle, request_path: &str) -> Response<CompanionBody> {
    let requested = normalize_asset_path(request_path);
    let asset = requested
        .as_deref()
        .and_then(|path| resolve_asset(app, path))
        .or_else(|| {
            requested
                .as_deref()
                .filter(|path| !path.rsplit('/').next().unwrap_or_default().contains('.'))
                .and_then(|_| resolve_asset(app, "index.html"))
        });
    let Some(asset) = asset else {
        return text_response(
            StatusCode::NOT_FOUND,
            "无法加载浏览器界面，请重启桌面应用后重试。",
        );
    };

    let mime = asset.mime_type().to_string();
    let csp = asset.csp_header().map(str::to_string);
    let bytes = Bytes::copy_from_slice(asset.bytes());
    let mut response = Response::new(Full::new(bytes));
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_str(&mime)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    if let Some(csp) = csp.and_then(|value| HeaderValue::from_str(&value).ok()) {
        response.headers_mut().insert(CONTENT_SECURITY_POLICY, csp);
    }
    response
}

fn normalize_asset_path(request_path: &str) -> Option<String> {
    let path = request_path.trim_start_matches('/');
    if path.is_empty() {
        return Some("index.html".to_string());
    }
    if path.split('/').any(|part| part == "..") {
        return None;
    }
    Some(path.to_string())
}

fn json_response<T: Serialize>(
    status: StatusCode,
    value: &T,
) -> Result<Response<CompanionBody>, AppError> {
    let body = serde_json::to_vec(value)
        .map_err(|error| AppError::Internal("序列化浏览器响应失败".into()).with_raw(error))?;
    let mut response = Response::new(Full::new(Bytes::from(body)));
    *response.status_mut() = status;
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

fn text_response(status: StatusCode, message: &str) -> Response<CompanionBody> {
    let mut response = Response::new(Full::new(Bytes::copy_from_slice(message.as_bytes())));
    *response.status_mut() = status;
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response
}

fn empty_response(status: StatusCode) -> Response<CompanionBody> {
    let mut response = Response::new(Full::new(Bytes::new()));
    *response.status_mut() = status;
    response
}

fn with_cors(
    mut response: Response<CompanionBody>,
    origin: Option<&HeaderValue>,
) -> Response<CompanionBody> {
    if let Some(origin) = origin {
        response
            .headers_mut()
            .insert(ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
        response
            .headers_mut()
            .insert(VARY, HeaderValue::from_static("Origin"));
        response.headers_mut().insert(
            ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST, PUT, PATCH, DELETE, OPTIONS"),
        );
        response.headers_mut().insert(
            ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static(
                "Authorization, Content-Type, X-Hermes-Session-Token, X-Hermes-Browser-Token, X-Hermes-Profile",
            ),
        );
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[serial_test::serial]
    async fn browser_runtime_serializes_process_telemetry_opt_out() {
        use crate::update_config::UpdateTestEnv;
        use pretty_assertions::assert_eq;

        let root = tempfile::TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(crate::process::runtime::RUNTIME_ROOT_ENV, root.path());
        let state = AppState::default();
        let keys = ["HERMES_DISABLE_TELEMETRY", "HERMES_NO_ANALYTICS"];
        let _restore = keys.map(UpdateTestEnv::unset);
        for (left, right, expected) in [
            (None, None, false),
            (Some("1"), Some("0"), true),
            (Some("false"), Some(" YES "), true),
            (Some(" TrUe "), Some("off"), true),
            (None, Some("on"), true),
            (Some("0"), Some("false"), false),
            (Some("no"), Some(""), false),
        ] {
            let _left = left.map(|v| UpdateTestEnv::set(keys[0], v));
            let _right = right.map(|v| UpdateTestEnv::set(keys[1], v));
            let response = runtime_config_response(&state, "test", PREFERRED_PORT).unwrap();
            let bytes = response.into_body().collect().await.unwrap().to_bytes();
            let config: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(config["telemetryDisabled"], expected);
        }
    }

    #[test]
    fn only_loopback_http_origins_are_allowed() {
        assert!(is_loopback_origin("http://localhost:9545"));
        assert!(is_loopback_origin("http://127.0.0.1:9546"));
        assert!(!is_loopback_origin("https://example.com"));
        assert!(!is_loopback_origin("http://example.com"));
    }

    #[test]
    fn browser_page_origin_follows_the_current_webview_port() {
        let url = url::Url::parse("http://localhost:9546/connection?tab=advanced#/health")
            .expect("valid dev URL");
        assert_eq!(
            loopback_page_origin(&url),
            Some("http://localhost:9546".to_string())
        );
    }

    #[test]
    fn browser_page_origin_rejects_non_loopback_pages() {
        let remote = url::Url::parse("https://example.com/connection").expect("valid remote URL");
        let local_https =
            url::Url::parse("https://localhost:9546/connection").expect("valid local URL");
        assert_eq!(loopback_page_origin(&remote), None);
        assert_eq!(loopback_page_origin(&local_https), None);
    }

    #[test]
    fn asset_paths_reject_parent_traversal_and_map_root() {
        assert_eq!(normalize_asset_path("/"), Some("index.html".to_string()));
        assert_eq!(
            normalize_asset_path("/assets/app.js"),
            Some("assets/app.js".to_string())
        );
        assert_eq!(normalize_asset_path("/../secret"), None);
    }

    #[test]
    fn kanban_attachment_bytes_bypass_the_utf8_proxy() {
        let post = Method::POST;
        let get = Method::GET;
        assert!(is_binary_kanban_route(
            &post,
            "/api/plugins/kanban/tasks/t_1/attachments"
        ));
        assert!(is_binary_kanban_route(
            &get,
            "/api/plugins/kanban/attachments/12"
        ));
        assert!(!is_binary_kanban_route(
            &get,
            "/api/plugins/kanban/tasks/t_1/attachments"
        ));
        assert!(!is_binary_kanban_route(&post, "/api/plugins/kanban/tasks"));
        assert!(!is_binary_kanban_route(&post, "/api/upload"));
    }

    #[test]
    fn kanban_events_query_keeps_only_board_and_cursor() {
        assert_eq!(
            kanban_events_query(Some("token=secret&board=team&since=9")).unwrap(),
            vec![
                ("board".to_string(), "team".to_string()),
                ("since".to_string(), "9".to_string())
            ]
        );
        assert_eq!(kanban_events_query(None).unwrap(), vec![]);
        assert!(kanban_events_query(Some("board=../x")).is_err());
        assert!(kanban_events_query(Some("since=-1")).is_err());
    }

    #[test]
    fn host_must_match_the_loopback_listener() {
        let good = HeaderValue::from_static("127.0.0.1:9546");
        let localhost = HeaderValue::from_static("localhost:9546");
        let wrong = HeaderValue::from_static("example.com:9546");
        assert!(valid_host(Some(&good), 9546));
        assert!(valid_host(Some(&localhost), 9546));
        assert!(!valid_host(Some(&wrong), 9546));
    }

    #[test]
    fn companion_blocks_owner_only_routes_and_keeps_assets_accessible() {
        for blocked in [
            "/api/webapp-access",
            "/api/webapp-access/lan",
            "/api/webapp/window-ticket",
            "/api/gateway-connections",
            "/api/gateway-connections/prod",
            "/api/shutdown",
            "/api/hermes/update",
            "/api/plugins/kanban/dispatch/freeze",
            "/api/plugins/kanban/dispatch/freeze?board=default",
            "/api/upload/../shutdown",
            "/api/plugins/kanban/attachments/../../../shutdown",
            "/%61pi/webapp-access",
            "/foo/../api/shutdown",
            "/api/bad%ZZpath",
        ] {
            assert!(
                is_owner_only_companion_path(blocked),
                "companion must block {blocked}"
            );
        }

        for allowed in [
            "/",
            "/index.html",
            "/assets/app.js",
            "/api/sessions",
            "/api/upload",
            "/api/plugins/kanban/attachments/12",
        ] {
            assert!(
                !is_owner_only_companion_path(allowed),
                "companion must allow {allowed}"
            );
        }
    }

    #[test]
    fn companion_refuses_native_gateway_auth_for_ws_and_launch() {
        use crate::process::gateway_control::{GatewayEndpoint, NativeGatewayClient};
        use std::sync::Arc;

        assert!(companion_allows_auth(&DashboardAuth::Token(None)));
        assert!(companion_allows_auth(&DashboardAuth::Token(Some(
            "legacy".to_string()
        ))));
        let native = Arc::new(NativeGatewayClient::new(
            GatewayEndpoint {
                profile_id: "/tmp/hermes".to_string(),
                instance_id: "gw-1".to_string(),
                authority_epoch: 1,
                runtime_protocol: 1,
                api_origin: "http://127.0.0.1:9120".to_string(),
                capabilities: vec!["session-authority-v1".to_string()],
                supervisor: "desktop".to_string(),
                control_home: None,
                code_sha: None,
                transport: None,
            },
            None,
            Vec::new(),
            Vec::new(),
        ));
        assert!(!companion_allows_auth(&DashboardAuth::NativeGateway(
            native
        )));
        assert!(NATIVE_GATEWAY_COMPANION_DISABLED_MESSAGE
            .contains("「高级 → 引擎与连接 → 连接与访问」"));
        assert!(!NATIVE_GATEWAY_COMPANION_DISABLED_MESSAGE.contains("「设置 → 远程网页访问」"));
    }
}
