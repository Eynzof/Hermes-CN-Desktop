//! Run the real probe clients with a hostile environment in an isolated child.
//! Never change environment variables in the multi-threaded test runner.
use hermes_agent_cn::process::dashboard;
use hermes_agent_cn::win_console::HideConsoleWindow;
use std::process::Command;
use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};

#[tokio::test]
#[serial_test::serial]
async fn probes_bypass_process_proxy() {
    if std::env::var_os("H276_TEST_CHILD").is_none() {
        let proxy = MockServer::start().await;
        let status = tokio::process::Command::from({
            let mut cmd = Command::new(std::env::current_exe().unwrap());
            cmd.hide_console_window();
            cmd.args(["--exact", "probes_bypass_process_proxy", "--nocapture"])
                .env("H276_TEST_CHILD", "1")
                .env_remove("REQUEST_METHOD")
                .env_remove("NO_PROXY")
                .env_remove("no_proxy");
            for key in [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
            ] {
                cmd.env(key, proxy.uri());
            }
            cmd
        })
        .status()
        .await
        .unwrap();
        assert_eq!(proxy.received_requests().await.unwrap().len(), 0);
        assert!(status.success());
        return;
    }
    let gateway = MockServer::start().await;
    Mock::given(path("/api/status"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({"hermes_home":"local"})),
        )
        .mount(&gateway)
        .await;
    for origin in [
        gateway.uri(),
        gateway.uri().replace("127.0.0.1", "localhost"),
    ] {
        assert!(dashboard::probe_dashboard(&origin).await);
        assert!(dashboard::probe_attached_dashboard(&origin).await);
        assert_eq!(
            dashboard::fetch_attached_dashboard_hermes_home(&origin)
                .await
                .as_deref(),
            Some("local")
        );
    }
}

fn manual(scheme: &str, port: u16) -> serde_json::Value {
    serde_json::json!({"schemaVersion":1,"mode":"manual","manual":{
        "scheme":scheme, "host":"127.0.0.1", "port":port,"credentialRef":null
    },"bypass":[]})
}

#[tokio::test]
async fn draft_rejects_arbitrary_urls_and_classifies_connect_auth() {
    use hermes_agent_cn::commands::proxy::proxy_test_draft;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    assert!(
        proxy_test_draft(manual("http", port), "https://other.invalid".into())
            .await
            .is_err()
    );
    let responder = async {
        let (mut conn, _) = server.accept().await.unwrap();
        let mut bytes = [0; 2048];
        let n = conn.read(&mut bytes).await.unwrap();
        let headers = std::str::from_utf8(&bytes[..n])
            .unwrap()
            .to_ascii_lowercase();
        assert!(headers.starts_with("connect duckduckgo.com:443 http/1.1"));
        for field in ["cookie", "authorization", "x-hermes", "ticket"] {
            assert!(!headers.contains(field));
        }
        conn.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
    };
    let test = proxy_test_draft(manual("http", port), "duckduckgo".into());
    let (result, _) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(test, responder)
    })
    .await
    .unwrap();
    let value = serde_json::to_value(result.unwrap()).unwrap();
    assert_eq!(value["route"], "proxy");
    assert_eq!(value["status"], "proxy_auth_required");
    assert!(value["elapsedMs"].is_number());
    assert!(!value.to_string().contains("127.0.0.1"));
}

#[tokio::test]
async fn socks5_draft_sends_hostname_to_proxy() {
    use hermes_agent_cn::commands::proxy::proxy_test_draft;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    let responder = async {
        let (mut conn, _) = server.accept().await.unwrap();
        let mut hello = [0; 3];
        conn.read_exact(&mut hello).await.unwrap();
        assert_eq!(hello, [5, 1, 0]);
        conn.write_all(&[5, 0]).await.unwrap();
        let mut request = [0; 5];
        conn.read_exact(&mut request).await.unwrap();
        assert_eq!(request[..4], [5, 1, 0, 3]);
        let mut domain = vec![0; request[4] as usize];
        conn.read_exact(&mut domain).await.unwrap();
        assert_eq!(domain, b"api.x.ai");
        assert_eq!(conn.read_u16().await.unwrap(), 443);
        conn.write_all(&[5, 5, 0, 1, 127, 0, 0, 1, 0, 0])
            .await
            .unwrap();
    };
    let test = proxy_test_draft(manual("socks5", port), "xai".into());
    let (result, _) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(test, responder)
    })
    .await
    .unwrap();
    let value = serde_json::to_value(result.unwrap()).unwrap();
    assert_eq!(value["route"], "proxy");
    assert_eq!(value["status"], "proxy_unreachable");
}

#[tokio::test]
async fn socks5_closed_port_is_unreachable() {
    use hermes_agent_cn::commands::proxy::proxy_test_draft;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let out = serde_json::to_value(
        proxy_test_draft(manual("socks5", port), "xai".into())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(out["route"], "proxy");
    assert_eq!(out["status"], "proxy_unreachable");
}

async fn check_socks5_method(reply: [u8; 2], expected: &str) {
    use hermes_agent_cn::commands::proxy::proxy_test_draft;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let responder = async {
        let (mut conn, _) = listener.accept().await.unwrap();
        let mut greeting = [0; 3];
        conn.read_exact(&mut greeting).await.unwrap();
        assert_eq!(greeting, [5, 1, 0]);
        conn.write_all(&reply).await.unwrap();
    };
    let request = proxy_test_draft(manual("socks5", port), "duckduckgo".into());
    let (result, _) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(request, responder)
    })
    .await
    .unwrap();
    let out = serde_json::to_value(result.unwrap()).unwrap();
    assert_eq!(out["route"], "proxy");
    assert_eq!(out["status"], expected);
    assert!(!out.to_string().contains("127.0.0.1"));
}

#[tokio::test]
async fn socks5_no_acceptable_authentication_is_auth_required() {
    check_socks5_method([5, 0xff], "proxy_auth_required").await;
}

#[tokio::test]
async fn socks5_username_password_selection_is_auth_required() {
    check_socks5_method([5, 2], "proxy_auth_required").await;
}

#[tokio::test]
async fn socks5_invalid_version_is_protocol_mismatch() {
    check_socks5_method([4, 0], "protocol_mismatch").await;
}

async fn check_https_proxy(reply: &[u8], expected: &str) {
    use hermes_agent_cn::commands::proxy::proxy_test_draft;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let responder = async {
        let (mut stream, _) = proxy.accept().await.unwrap();
        let mut header = [0; 5];
        stream.read_exact(&mut header).await.unwrap();
        assert_eq!(header[..2], [22, 3]); // TLS ClientHello, never a plaintext CONNECT.
        let mut payload = vec![0; u16::from_be_bytes([header[3], header[4]]) as usize];
        stream.read_exact(&mut payload).await.unwrap();
        assert_eq!(payload[0], 1);
        stream.write_all(reply).await.unwrap();
    };
    let draft = proxy_test_draft(
        manual("https", proxy.local_addr().unwrap().port()),
        "xai".into(),
    );
    let (out, _) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(draft, responder)
    })
    .await
    .unwrap();
    let out = serde_json::to_value(out.unwrap()).unwrap();
    assert_eq!(out["route"], "proxy");
    assert_eq!(out["status"], expected);
    assert!(!out.to_string().contains("127.0.0.1"));
}

#[tokio::test]
async fn https_proxy_begins_with_tls_and_never_downgrades() {
    check_https_proxy(&[21, 3, 3, 0, 2, 2, 40], "tls_error").await; // fatal handshake failure
}

#[tokio::test]
async fn https_proxy_on_cleartext_port_is_protocol_mismatch() {
    check_https_proxy(
        b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n",
        "protocol_mismatch",
    )
    .await;
}

#[tokio::test]
async fn draft_never_sends_a_direct_request_when_manual_target_is_excluded() {
    use hermes_agent_cn::commands::proxy::proxy_test_draft;
    let mut cfg = manual("http", 1);
    cfg["bypass"] = serde_json::json!(["api.x.ai"]);
    let out = serde_json::to_value(proxy_test_draft(cfg, "xai".into()).await.unwrap()).unwrap();
    assert_eq!(out["route"], "direct");
    assert_eq!(out["status"], "bypassed_direct");
    assert!(out.get("httpStatus").is_none());
}
