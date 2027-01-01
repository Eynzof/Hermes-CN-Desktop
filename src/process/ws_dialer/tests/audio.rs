//! Mock the credential endpoint and the WebSocket peer on the same origin.
use super::*;

fn audio_socket(profile: Option<&str>) -> CoreSocket {
    let mut query = vec![("purpose".into(), "doubao-live".into())];
    if let Some(name) = profile {
        query.push(("profile".into(), name.to_string()));
    }
    CoreSocket {
        path: "/api/audio/transcribe-stream",
        query,
    }
}

// Serve credential issuance and the actual upgrade on one prefixed origin.
async fn http_reply(listener: &tokio::net::TcpListener, request: &str, status: &str, body: &str) {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (stream, _) = listener.accept().await.unwrap();
    let (reader, mut writer) = stream.into_split();
    let mut lines = BufReader::new(reader).lines();
    assert_eq!(
        lines.next_line().await.unwrap().unwrap(),
        format!("{request} HTTP/1.1")
    );
    while !lines.next_line().await.unwrap().unwrap().is_empty() {}
    let reply = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    writer.write_all(reply.as_bytes()).await.unwrap();
}

#[allow(clippy::result_large_err)]
#[tokio::test]
async fn audio_keeps_profile_and_path_prefix_for_oauth_and_local_token_refresh() {
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
    const SUFFIX: &str = "purpose=doubao-live&profile=work";
    let app = tauri::test::mock_app();
    let socket = audio_socket(Some("work"));
    for oauth in [true, false] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/prefix", listener.local_addr().unwrap());
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = base.clone();
            if oauth {
                inner.connection_mode = ConnectionMode::Remote;
                inner.oauth_session = Some(Arc::new(
                    crate::oauth_session::OauthSession::new(&base).unwrap(),
                ));
            } else {
                inner.connection_mode = ConnectionMode::Local;
                inner.session_token = Some("old".into());
            }
        }
        let server = async {
            let credential = if oauth {
                http_reply(
                    &listener,
                    "POST /prefix/api/auth/ws-ticket",
                    "200 OK",
                    r#"{"ticket":"fresh"}"#,
                )
                .await;
                "ticket=fresh"
            } else {
                http_reply(
                    &listener,
                    &format!("GET /prefix/api/audio/transcribe-stream?token=old&{SUFFIX}"),
                    "401 Unauthorized",
                    "",
                )
                .await;
                http_reply(
                    &listener,
                    "GET /prefix/",
                    "200 OK",
                    r#"__HERMES_SESSION_TOKEN__="new""#,
                )
                .await;
                "token=new"
            };
            let (tcp, _) = listener.accept().await.unwrap();
            tokio_tungstenite::accept_hdr_async(tcp, |request: &Request, response: Response| {
                assert_eq!(
                    request.uri().to_string(),
                    format!("/prefix/api/audio/transcribe-stream?{credential}&{SUFFIX}")
                );
                assert!(!request.headers().contains_key("origin"));
                Ok(response)
            })
            .await
            .unwrap()
        };
        let dial = connect_core_stream_checked(app.handle(), &state, Some(&socket));
        let (result, _peer) =
            tokio::time::timeout(Duration::from_secs(8), async { tokio::join!(dial, server) })
                .await
                .unwrap();
        result.unwrap();
        if !oauth {
            assert_eq!(
                state.inner.lock().unwrap().session_token.as_deref(),
                Some("new")
            );
        }
    }
}

#[cfg(any(unix, windows))]
#[allow(clippy::result_large_err)]
pub(super) async fn upgrade(
    profile: Option<&str>,
    echo: bool,
) -> Result<GatewayWebSocket, CoreConnectError> {
    use crate::process::gateway_control::{
        GatewayEndpoint, NativeGatewayClient, GATEWAY_WS_PROTOCOL,
    };
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let work = root.join("profiles").join("work");
    std::fs::create_dir_all(&work).unwrap();
    #[cfg(unix)]
    let uds = {
        use std::os::unix::fs::PermissionsExt;
        for home in [&root, &work] {
            std::fs::set_permissions(home, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let path = root.join("gateway.sock");
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
        listener
    };
    let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let native = NativeGatewayClient::new(
        GatewayEndpoint {
            profile_id: root.to_string_lossy().into_owned(),
            instance_id: "voice-gw".into(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: format!("http://{}", tcp.local_addr().unwrap()),
            capabilities: vec!["session-authority-v1".into()],
            supervisor: "desktop".into(),
            control_home: None,
            code_sha: None,
            transport: None,
        },
        None,
        vec![],
        vec![],
    );

    let home = if profile == Some("work") {
        &work
    } else {
        &root
    };
    let socket = audio_socket(profile);
    #[cfg(windows)]
    let pipe = {
        use crate::process::gateway_control_windows::windows_pipe_name;
        tokio::net::windows::named_pipe::ServerOptions::new()
            .create(windows_pipe_name(root.to_str().unwrap()))
            .unwrap()
    };
    let server = async {
        #[cfg(unix)]
        let (stream, _) = uds.accept().await.unwrap();
        #[cfg(windows)]
        let stream = {
            pipe.connect().await.unwrap();
            pipe
        };
        let mut control = BufReader::new(stream);
        let mut line = String::new();
        control.read_line(&mut line).await.unwrap();
        let req: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(req["params"]["purpose"], "interactive");
        assert_eq!(req["params"]["profile_id"], home.to_string_lossy().as_ref());
        let reply = serde_json::json!({
            "ok":true,"id":1,"protocol":1,
            "result":{"ticket":"voice-1","instance_id":"voice-gw","profile_id":home}
        });
        control
            .get_mut()
            .write_all(format!("{reply}\n").as_bytes())
            .await
            .unwrap();
        let (stream, _) = tcp.accept().await.unwrap();
        tokio_tungstenite::accept_hdr_async(stream, |req: &Request, mut resp: Response| {
            let suffix = profile.map(|p| format!("&profile={p}")).unwrap_or_default();
            assert_eq!(
                req.uri().to_string(),
                format!("/api/audio/transcribe-stream?purpose=doubao-live{suffix}")
            );
            assert!(!req.headers().contains_key("origin"));
            assert!(!req.headers().contains_key("x-hermes-gateway-ticket"));
            assert_eq!(
                req.headers()["sec-websocket-protocol"],
                "hermes-gateway-v1, hermes-gateway-ticket.voice-1"
            );
            if echo {
                resp.headers_mut().insert(
                    "sec-websocket-protocol",
                    GATEWAY_WS_PROTOCOL.parse().unwrap(),
                );
            }
            Ok(resp)
        })
        .await
        .unwrap()
    };
    let (client, _peer) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            connect_native_gateway_socket(&native, Some(&socket)),
            server
        )
    })
    .await
    .unwrap();
    client
}
