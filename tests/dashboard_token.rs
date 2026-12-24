// HTTP-boundary tests for fetch_session_token.
//
// The dashboard's index HTML embeds the session token via
// `__HERMES_SESSION_TOKEN__="<token>"`. Verify the regex extraction and
// edge cases (missing token, HTTP errors).

use hermes_agent_cn::process::dashboard::fetch_session_token;
use serial_test::serial;
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const HTML_WITH_TOKEN: &str = r#"<!DOCTYPE html>
<html>
  <head>
    <script>
      window.__HERMES_SESSION_TOKEN__="tok_abc_123";
    </script>
  </head>
  <body>ok</body>
</html>"#;

const HTML_WITHOUT_TOKEN: &str = r#"<!DOCTYPE html>
<html><body>nothing here</body></html>"#;

#[tokio::test]
async fn extracts_token_from_html() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string(HTML_WITH_TOKEN)
                .insert_header("content-type", "text/html"),
        )
        .mount(&server)
        .await;

    let token = fetch_session_token(&server.uri()).await;
    assert_eq!(token, Some("tok_abc_123".to_string()));
}

#[tokio::test]
async fn returns_none_when_token_missing() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(HTML_WITHOUT_TOKEN))
        .mount(&server)
        .await;

    let token = fetch_session_token(&server.uri()).await;
    assert_eq!(token, None);
}

#[tokio::test]
async fn returns_none_on_404() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    let token = fetch_session_token(&server.uri()).await;
    assert_eq!(token, None);
}

#[tokio::test]
async fn returns_none_on_empty_body() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(""))
        .mount(&server)
        .await;

    let token = fetch_session_token(&server.uri()).await;
    assert_eq!(token, None);
}

#[tokio::test]
async fn picks_first_token_when_multiple_present() {
    // Defensive: ensure the regex doesn't span across multiple matches.
    let html = r#"<script>__HERMES_SESSION_TOKEN__="first";</script>
<script>__HERMES_SESSION_TOKEN__="second";</script>"#;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(html))
        .mount(&server)
        .await;

    let token = fetch_session_token(&server.uri()).await;
    assert_eq!(token, Some("first".to_string()));
}

struct LockDirEnvGuard {
    prev: Option<std::ffi::OsString>,
}

impl LockDirEnvGuard {
    fn set(path: &std::path::Path) -> Self {
        let prev = std::env::var_os("HERMES_GATEWAY_LOCK_DIR");
        std::env::set_var("HERMES_GATEWAY_LOCK_DIR", path);
        Self { prev }
    }
}

impl Drop for LockDirEnvGuard {
    fn drop(&mut self) {
        match &self.prev {
            Some(value) => std::env::set_var("HERMES_GATEWAY_LOCK_DIR", value),
            None => std::env::remove_var("HERMES_GATEWAY_LOCK_DIR"),
        }
    }
}

fn sha256_prefix16(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    hex[..16].to_string()
}

fn write_host_serve_files(
    dir: &std::path::Path,
    port: u16,
    pid: u32,
    token: &str,
    fingerprint_override: Option<&str>,
) {
    let fp = fingerprint_override
        .map(str::to_string)
        .unwrap_or_else(|| sha256_prefix16(token));
    let record = serde_json::json!({
        "role": "serve",
        "pid": pid,
        "host": "127.0.0.1",
        "port": port,
        "protocolVersion": 1,
        "tokenFingerprint": fp,
        "profiles": ["default"],
        "updatedAt": "2026-12-24T00:00:00+00:00"
    });
    std::fs::write(
        dir.join("host-serve.json"),
        serde_json::to_string(&record).unwrap(),
    )
    .unwrap();
    std::fs::write(dir.join("host-serve.token"), token).unwrap();
}

#[tokio::test]
#[serial]
async fn reads_token_from_host_rendezvous_when_html_withholds_token() {
    let server = MockServer::start().await;
    let port = server.address().port();
    let expected_token = "tok_v1_rendezvous_secret_987654";
    let pid = 42424u32;

    // Core 1.0.3-cn.7 serves tokenless HTML at GET /
    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(HTML_WITHOUT_TOKEN))
        .mount(&server)
        .await;
    // And verifies the 0600 host-serve.token at GET /api/host/identity
    Mock::given(method("GET"))
        .and(path("/api/host/identity"))
        .and(header("x-hermes-session-token", expected_token))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "ok": true,
            "protocolVersion": 1,
            "pid": pid,
            "role": "serve",
            "servesSpa": true
        })))
        .mount(&server)
        .await;

    let tmp = TempDir::new().unwrap();
    write_host_serve_files(tmp.path(), port, pid, expected_token, None);
    let _guard = LockDirEnvGuard::set(tmp.path());

    let token = fetch_session_token(&server.uri()).await;
    assert_eq!(token, Some(expected_token.to_string()));
}

#[tokio::test]
#[serial]
async fn ignores_host_rendezvous_when_fingerprint_or_identity_mismatches() {
    let server = MockServer::start().await;
    let port = server.address().port();
    let expected_token = "tok_mismatch_test";
    let pid = 51515u32;

    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(HTML_WITHOUT_TOKEN))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/host/identity"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "ok": true,
            "protocolVersion": 1,
            "pid": pid + 1,
            "role": "serve",
            "servesSpa": true
        })))
        .mount(&server)
        .await;

    // 1. Fingerprint mismatch
    let tmp = TempDir::new().unwrap();
    write_host_serve_files(
        tmp.path(),
        port,
        pid,
        expected_token,
        Some("0000000000000000"),
    );
    let _guard = LockDirEnvGuard::set(tmp.path());
    assert_eq!(fetch_session_token(&server.uri()).await, None);

    // 2. Correct fingerprint, but live server reports different pid (port stolen / stale record)
    write_host_serve_files(tmp.path(), port, pid, expected_token, None);
    assert_eq!(fetch_session_token(&server.uri()).await, None);

    // 3. Mismatched port in host-serve.json
    write_host_serve_files(
        tmp.path(),
        port.wrapping_add(1),
        pid + 1,
        expected_token,
        None,
    );
    assert_eq!(fetch_session_token(&server.uri()).await, None);
}

#[cfg(unix)]
#[tokio::test]
#[serial]
async fn refuses_symlinked_host_rendezvous_token() {
    use std::os::unix::fs::symlink;

    let server = MockServer::start().await;
    let port = server.address().port();
    let expected_token = "tok_symlink_should_be_refused";
    let pid = 61616u32;

    Mock::given(method("GET"))
        .and(path("/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(HTML_WITHOUT_TOKEN))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/host/identity"))
        .and(header("x-hermes-session-token", expected_token))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "ok": true,
            "protocolVersion": 1,
            "pid": pid,
            "role": "serve",
            "servesSpa": true
        })))
        .mount(&server)
        .await;

    let tmp = TempDir::new().unwrap();
    let target = tmp.path().join("outside.txt");
    std::fs::write(&target, expected_token).unwrap();
    write_host_serve_files(tmp.path(), port, pid, expected_token, None);
    std::fs::remove_file(tmp.path().join("host-serve.token")).unwrap();
    symlink(&target, tmp.path().join("host-serve.token")).unwrap();
    let _guard = LockDirEnvGuard::set(tmp.path());

    assert_eq!(fetch_session_token(&server.uri()).await, None);
}
