//! Shared Core WebSocket dialer. The same identity snapshot covers both attempts.
//! Never publish a refreshed credential until its handshake succeeds.
use crate::connection::ConnectionMode;
use crate::error::{AppError, AppResult};
use crate::process::dashboard::{
    build_gateway_url, build_gateway_ws_url_with_ticket, fetch_session_token,
};
use crate::state::{AppState, AppStateInner, DashboardAuth};
use std::sync::Arc;
use std::time::Duration;
use tauri::Emitter;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

/// Arc identity distinguishes two logins at the same origin. The backend
/// generation also catches A → B → A switches. Only the main dial owns a link.
#[derive(Clone)]
pub(crate) struct BackendSnapshot {
    pub base_url: String,
    pub auth: DashboardAuth,
    pub mode: ConnectionMode,
    pub home: String,
    pub home_base: String,
    profile: String,
    backend_generation: u64,
    profile_generation: u64,
    link_id: Option<u64>,
}

impl BackendSnapshot {
    pub fn capture(inner: &AppStateInner) -> Self {
        Self {
            base_url: inner.api_base_url.clone(),
            auth: inner.dashboard_auth(),
            mode: inner.connection_mode,
            home: inner.hermes_home.clone(),
            home_base: inner.hermes_home_base.clone(),
            profile: inner.current_profile.clone(),
            backend_generation: inner.backend_generation,
            profile_generation: inner.profile_generation,
            link_id: None,
        }
    }

    pub(crate) fn for_link(mut self, id: u64) -> Self {
        self.link_id = Some(id);
        self
    }

    pub(crate) fn same_context(&self, inner: &AppStateInner) -> bool {
        self.backend_generation == inner.backend_generation
            && self
                .link_id
                .is_none_or(|id| inner.gateway_links.is_current(id))
            && self.mode == inner.connection_mode
            && self.base_url == inner.api_base_url
            // A managed main link is multiplexed. Other calls remain
            // profile-bound even if a switch returns to the original home.
            && ((self.link_id.is_some() && self.mode == ConnectionMode::Managed
                    && matches!(self.auth, DashboardAuth::NativeGateway(_)))
                || (self.profile_generation == inner.profile_generation
                    && self.profile == inner.current_profile && self.home == inner.hermes_home))
            && self.home_base == inner.hermes_home_base
    }

    pub fn matches(&self, inner: &AppStateInner) -> bool {
        self.same_context(inner)
            && match &self.auth {
                DashboardAuth::Unavailable => {
                    matches!(inner.dashboard_auth(), DashboardAuth::Unavailable)
                }
                DashboardAuth::NativeGateway(a) => inner
                    .native_gateway
                    .as_ref()
                    .is_some_and(|b| Arc::ptr_eq(a, b)),
                DashboardAuth::Oauth(a) => {
                    inner.native_gateway.is_none()
                        && inner
                            .oauth_session
                            .as_ref()
                            .is_some_and(|b| Arc::ptr_eq(a, b))
                }
                DashboardAuth::Token(token) => {
                    inner.native_gateway.is_none()
                        && inner.oauth_session.is_none()
                        && *token == inner.session_token
                }
            }
    }

    pub fn check(&self, state: &AppState) -> AppResult<()> {
        let inner = state.inner.lock()?;
        self.matches(&inner).then_some(()).ok_or_else(stale)
    }

    fn local_token_context(&self, inner: &AppStateInner) -> bool {
        self.same_context(inner)
            && self.mode == ConnectionMode::Local
            && matches!(self.auth, DashboardAuth::Token(_))
            && inner.native_gateway.is_none()
            && inner.oauth_session.is_none()
    }

    fn can_publish(&self, inner: &AppStateInner, token: &str) -> bool {
        self.local_token_context(inner)
            && (inner.session_token.as_deref() == Some(token) || self.matches(inner))
    }

    pub fn publish_token(&mut self, inner: &mut AppStateInner, token: String) -> AppResult<()> {
        if !self.can_publish(inner, &token) {
            return Err(stale());
        }
        // Concurrent 401s may have recovered the same credential. Adopt it in
        // this snapshot too, so that a subsequent install stays valid.
        if inner.session_token.as_deref() != Some(&token) {
            inner.gateway_url = build_gateway_url(&self.base_url, Some(&token));
            inner.session_token = Some(token);
        }
        self.auth = inner.dashboard_auth();
        Ok(())
    }

    pub fn persist_rotated_cookies(&self, state: &AppState) -> AppResult<()> {
        let DashboardAuth::Oauth(session) = &self.auth else {
            return Ok(());
        };
        let _update = crate::connection::config_update();
        let cookies = {
            let inner = state.inner.lock()?;
            if !self.matches(&inner) || !session.take_dirty() {
                return Ok(());
            }
            session.export_cookies()
        };
        crate::oauth_session::persist_cookies(&self.base_url, session, cookies);
        Ok(())
    }

    pub fn auth_expired(&self, app: &tauri::AppHandle<impl tauri::Runtime>, inner: &AppStateInner) {
        if matches!(self.auth, DashboardAuth::Oauth(_)) && self.matches(inner) {
            let _ = app.emit(
                "connection-auth-expired",
                serde_json::json!({
                    "baseUrl": self.base_url, "reason": "session_expired", "loginUrl": null,
                    "linkId": self.link_id
                }),
            );
        }
    }
}

pub(crate) fn stale() -> AppError {
    AppError::GatewayWs("gateway link superseded".into())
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
            let (ws, resp) = connect(req).await.map_err(|err| CoreConnectError {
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
            connect(req)
                .await
                .map(|(ws, _)| ws)
                .map_err(|err| CoreConnectError {
                    http_status: ws_http_status(&err),
                    error: AppError::GatewayWs(err.to_string()),
                })
        }
    }
}

/// Retain the HTTP upgrade status for plugin sockets and Browser Companion.
pub async fn connect_core_stream_checked(
    app: &tauri::AppHandle<impl tauri::Runtime>,
    state: &AppState,
    socket: Option<&CoreSocket>,
) -> Result<GatewayWebSocket, CoreConnectError> {
    let mut owner = {
        let inner = state.inner.lock().map_err(AppError::from)?;
        BackendSnapshot::capture(&inner)
    };
    connect_captured(app, state, socket, &mut owner).await
}

pub(crate) async fn connect_captured(
    app: &tauri::AppHandle<impl tauri::Runtime>,
    state: &AppState,
    socket: Option<&CoreSocket>,
    owner: &mut BackendSnapshot,
) -> Result<GatewayWebSocket, CoreConnectError> {
    let result = dial(state, socket, owner).await;
    owner.persist_rotated_cookies(state)?;
    let mut inner = state.inner.lock().map_err(AppError::from)?;
    match result {
        Ok((stream, Some(token))) => {
            owner.publish_token(&mut inner, token)?;
            Ok(stream)
        }
        _ if !owner.matches(&inner) => Err(stale().into()),
        Ok((stream, None)) => Ok(stream),
        Err(failure) => {
            if matches!(failure.error, AppError::AuthSessionExpired(_)) {
                owner.auth_expired(app, &inner);
            }
            Err(failure)
        }
    }
}

async fn dial(
    state: &AppState,
    socket: Option<&CoreSocket>,
    owner: &BackendSnapshot,
) -> Result<(GatewayWebSocket, Option<String>), CoreConnectError> {
    let aim = |url: String| match socket {
        Some(socket) => socket.url(&url),
        None => url,
    };
    let failure = |err: tokio_tungstenite::tungstenite::Error| CoreConnectError {
        http_status: ws_http_status(&err),
        error: AppError::GatewayWs(err.to_string()),
    };
    let base = &owner.base_url;
    match &owner.auth {
        DashboardAuth::Unavailable => Err(AppError::NotReady.into()),
        DashboardAuth::NativeGateway(native) => connect_native_gateway_socket(native, socket)
            .await
            .map(|stream| (stream, None)),
        DashboardAuth::Oauth(session) => {
            let ticket = session.mint_ws_ticket().await?;
            owner.check(state)?;
            // A single-use 30s ticket may expire during the first upgrade.
            if let Ok((ws, _)) = connect(aim(build_gateway_ws_url_with_ticket(base, &ticket))).await
            {
                return Ok((ws, None));
            }
            owner.check(state)?;
            let ticket = session.mint_ws_ticket().await?;
            owner.check(state)?;
            connect(aim(build_gateway_ws_url_with_ticket(base, &ticket)))
                .await
                .map(|(ws, _)| (ws, None))
                .map_err(|err| CoreConnectError {
                    http_status: ws_http_status(&err),
                    error: map_ws_connect_error(err),
                })
        }
        DashboardAuth::Token(token) => {
            let first = connect(aim(build_gateway_url(base, token.as_deref()))).await;
            let err = match first {
                Ok((ws, _)) => return Ok((ws, None)),
                Err(err) if owner.mode == ConnectionMode::Remote => return Err(failure(err)),
                Err(err) => err,
            };
            {
                let inner = state.inner.lock().map_err(AppError::from)?;
                if !owner.local_token_context(&inner) {
                    return Err(stale().into());
                }
            }
            let fresh = fetch_session_token(base)
                .await
                .ok_or_else(|| failure(err))?;
            {
                let inner = state.inner.lock().map_err(AppError::from)?;
                if !owner.can_publish(&inner, &fresh) {
                    return Err(stale().into());
                }
            }
            connect(aim(build_gateway_url(base, Some(&fresh))))
                .await
                .map(|(ws, _)| (ws, Some(fresh)))
                .map_err(failure)
        }
    }
}

async fn connect(
    request: impl tokio_tungstenite::tungstenite::client::IntoClientRequest + Unpin,
) -> tokio_tungstenite::tungstenite::Result<(
    GatewayWebSocket,
    tokio_tungstenite::tungstenite::handshake::client::Response,
)> {
    use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
    let config =
        WebSocketConfig::default().max_message_size(Some(crate::gateway_link::MAX_FRAME_BYTES));
    tokio_tungstenite::connect_async_with_config(request, Some(config), false).await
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn checked_companion_and_kanban_upgrades_survive_a_main_link_cycle() {
        let app = tauri::test::mock_app();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = format!("http://{}", listener.local_addr().unwrap());
            inner.connection_mode = ConnectionMode::Local;
            inner.session_token = Some("local".into());
        }
        let kanban = CoreSocket {
            path: "/api/plugins/kanban/ws",
            query: vec![],
        };
        for socket in [None, Some(&kanban)] {
            let peer = async {
                let (tcp, _) = listener.accept().await.unwrap();
                crate::gateway_link::cycle_link(&state);
                tokio_tungstenite::accept_async(tcp).await.unwrap()
            };
            let dial = connect_core_stream_checked(app.handle(), &state, socket);
            let (stream, _peer) = tokio::join!(dial, peer);
            stream.expect("main link churn must not cancel a sibling upgrade");
        }
    }

    #[test]
    fn concurrent_token_publication_accepts_only_the_same_result_and_context() {
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = ConnectionMode::Local;
        inner.session_token = Some("old".into());
        let mut first = BackendSnapshot::capture(&inner);
        let mut second = first.clone();
        let mut stale = first.clone();
        first.publish_token(&mut inner, "rotated".into()).unwrap();
        second.publish_token(&mut inner, "rotated".into()).unwrap();
        assert!(second.matches(&inner));
        assert!(stale.publish_token(&mut inner, "different".into()).is_err());
        inner.invalidate_backend();
        assert!(stale.publish_token(&mut inner, "rotated".into()).is_err());
        assert_eq!(inner.session_token.as_deref(), Some("rotated"));
    }

    #[test]
    fn late_token_is_never_published_into_a_new_generation_or_principal() {
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = ConnectionMode::Local;
        inner.session_token = Some("old".into());
        let mut owner = BackendSnapshot::capture(&inner);
        inner.current_profile = "other".into();
        assert!(owner.publish_token(&mut inner, "wrong".into()).is_err());
        inner.current_profile = "default".into();
        inner.session_token = Some("other".into());
        assert!(owner.publish_token(&mut inner, "wrong".into()).is_err());
        inner.session_token = Some("old".into());
        inner.invalidate_backend();
        assert!(owner.publish_token(&mut inner, "wrong".into()).is_err());
        assert_eq!(inner.session_token.as_deref(), Some("old"));
        assert!(inner.gateway_url.is_empty());
    }
    #[test]
    fn same_origin_relogin_does_not_inherit_an_old_auth_failure() {
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        let url = "https://gateway-link-test.invalid";
        inner.api_base_url = url.into();
        inner.connection_mode = ConnectionMode::Remote;
        inner.oauth_session = Some(crate::oauth_session::session_for(url).unwrap());
        let owner = BackendSnapshot::capture(&inner);
        assert!(owner.matches(&inner));
        let old = inner.oauth_session.clone().unwrap();
        let next = Arc::new(crate::oauth_session::OauthSession::new(url).unwrap());
        assert!(crate::oauth_session::replace_current(
            &old,
            Some(next.clone())
        ));
        inner.oauth_session = Some(crate::oauth_session::session_for(url).unwrap());
        old.import_cookies(&[crate::oauth_session::PersistedCookie {
            name: "hermes_session_at".into(),
            value: "late".into(),
            expires_at_ms: None,
        }]);
        assert!(!owner.matches(&inner));
        assert!(next.export_cookies().is_empty());
        assert!(!crate::oauth_session::replace_current(&old, None));
        assert!(crate::oauth_session::replace_current(&next, None));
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
        let dir = tempfile::Builder::new().prefix("ws-").tempdir().unwrap();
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
