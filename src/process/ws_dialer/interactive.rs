//! Shared originless upgrade for the main link and profile-bound audio.
use super::{connect, ws_error, ws_http_status, CoreConnectError, CoreSocket, GatewayWebSocket};
use crate::error::AppError;
use crate::process::gateway_control::{
    build_native_gateway_ws_url, gateway_ws_subprotocol_header, GatewayTicketPurpose,
    NativeGatewayClient, GATEWAY_WS_PROTOCOL,
};
use std::time::Duration;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, SEC_WEBSOCKET_PROTOCOL};

pub(super) async fn dial(
    native: &NativeGatewayClient,
    socket: Option<&CoreSocket>,
) -> Result<GatewayWebSocket, CoreConnectError> {
    let origin = &native.endpoint().api_origin;
    let (path, query) = socket.map_or(("/api/ws", &[][..]), |s| (s.path, s.query.as_slice()));
    let profile = query
        .iter()
        .find(|(key, _)| key == "profile")
        .map(|(_, v)| v.as_str());
    let ticket = native
        .mint_ticket(
            GatewayTicketPurpose::Interactive,
            profile,
            Duration::from_secs(5),
        )
        .await
        .map_err(|err| {
            CoreConnectError::from(AppError::GatewayWs(format!("无法获取实时连接凭据：{err}")))
        })?;
    let ws_url = build_native_gateway_ws_url(origin, path, query).map_err(ws_error)?;
    let mut req = ws_url.into_client_request().map_err(ws_error)?;
    let subprotocol = gateway_ws_subprotocol_header(&ticket);
    req.headers_mut().insert(
        SEC_WEBSOCKET_PROTOCOL,
        HeaderValue::from_str(&subprotocol).map_err(ws_error)?,
    );
    let (ws, resp) = connect(req).await.map_err(|err| CoreConnectError {
        http_status: ws_http_status(&err),
        // Local native Gateway HTTP 401/403 (e.g. draining 1013
        // rejected before accept, or restarting ticket store) is
        // retryable — never surface OAuth AuthSessionExpired / 4401.
        error: ws_error(err),
    })?;
    let echoed = resp
        .headers()
        .get(SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok());
    if echoed != Some(GATEWAY_WS_PROTOCOL) {
        return Err(CoreConnectError::from(AppError::GatewayWs(
            "本地服务不支持所需的实时连接协议，请检查内核版本".into(),
        )));
    }
    Ok(ws)
}
