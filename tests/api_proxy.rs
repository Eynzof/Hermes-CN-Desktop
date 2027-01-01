// HTTP-boundary tests for api_request / external_request / upload_file.
//
// Uses wiremock to stand in for a live hermes dashboard. Exercises the
// _impl entry points so we don't need to construct a Tauri State here.
//
// Covers:
//   - Origin validation: absolute URL outside the dashboard origin is rejected
//   - Token injection: Bearer + X-Hermes-Session-Token are added on every request
//   - Caller cannot override auth headers
//   - Other caller headers are forwarded
//   - Local intercepts (session log, session archive, cron runs) do NOT hit the dashboard
//   - POST body is forwarded verbatim
//   - Archive filter post-processing removes archived sessions
//   - external_request: timeout → 408, unreachable → 0
//   - upload_file: success path, base64 decode failure, multipart shape

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use hermes_agent_cn::commands::api_proxy::{
    api_request_impl, api_request_impl_native_gateway, api_request_impl_oauth,
    api_request_impl_with_home_base, api_request_impl_with_mode, download_external_image,
    download_external_image_impl, external_request, external_request_impl, upload_file_impl,
    upload_file_impl_with_gateway_ticket, ApiRequestInput, DownloadExternalImageInput,
    UploadFileInput,
};
use hermes_agent_cn::connection::ConnectionMode;
use hermes_agent_cn::error::AppError;
use hermes_agent_cn::oauth_session;
use hermes_agent_cn::ui_store;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

fn input_get(p: &str) -> ApiRequestInput {
    ApiRequestInput {
        allow_model_endpoint: false,
        path: p.to_string(),
        method: Some("GET".to_string()),
        headers: None,
        body: None,
    }
}

fn tempdir() -> tempfile::TempDir {
    tempfile::tempdir().expect("create tempdir")
}

// --- Origin validation -----------------------------------------------------

#[tokio::test]
async fn absolute_url_outside_origin_is_rejected() {
    let server = MockServer::start().await;
    // Should NEVER hit the dashboard.
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;

    let home = tempdir();
    let result = api_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "https://evil.example.com/api/data".to_string(),
            method: Some("GET".to_string()),
            headers: None,
            body: None,
        },
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await;

    let err = result.expect_err("cross-origin request must be rejected");
    assert!(matches!(err, AppError::OriginViolation(_)), "got {:?}", err);
}

#[tokio::test]
async fn absolute_url_same_origin_is_allowed() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/echo"))
        .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"ok":true}"#))
        .expect(1)
        .mount(&server)
        .await;

    let home = tempdir();
    let absolute = format!("{}/api/echo", server.uri());
    let result = api_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: absolute,
            method: Some("GET".to_string()),
            headers: None,
            body: None,
        },
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await
    .expect("should succeed");

    assert_eq!(result.status, 200);
    assert!(result.ok);
}

// --- Token injection -------------------------------------------------------

#[tokio::test]
async fn token_proxy_rejects_managed_mode_before_network_io() {
    let server = MockServer::start().await;
    let result = api_request_impl_with_mode(
        input_get("/api/status"),
        &server.uri(),
        Some("external-token"),
        "",
        "",
        ConnectionMode::Managed,
    )
    .await;
    assert!(matches!(result, Err(AppError::NotReady)));
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn injects_bearer_and_session_token_headers_when_token_present() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/whoami"))
        .and(header("authorization", "Bearer s3cret"))
        .and(header("x-hermes-session-token", "s3cret"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;

    let home = tempdir();
    let result = api_request_impl(
        input_get("/api/whoami"),
        &server.uri(),
        Some("s3cret"),
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");
    assert_eq!(result.status, 200);
}

#[tokio::test]
async fn does_not_send_auth_headers_when_token_absent() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/anon"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;

    let home = tempdir();
    let result = api_request_impl(
        input_get("/api/anon"),
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");
    assert_eq!(result.status, 200);

    // Verify no auth header was sent.
    let req = &server.received_requests().await.unwrap()[0];
    assert!(req.headers.get("authorization").is_none());
    assert!(req.headers.get("x-hermes-session-token").is_none());
}

#[tokio::test]
async fn caller_cannot_override_auth_header() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/secure"))
        .and(header("authorization", "Bearer real-token"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;

    let home = tempdir();
    let mut h = HashMap::new();
    // Case-insensitive attempt to override.
    h.insert("Authorization".to_string(), "Bearer ATTACKER".to_string());
    h.insert("X-Hermes-Session-Token".to_string(), "ATTACKER".to_string());

    let _ = api_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/secure".to_string(),
            method: Some("GET".to_string()),
            headers: Some(h),
            body: None,
        },
        &server.uri(),
        Some("real-token"),
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");

    // wiremock asserts the expected header was real-token, not ATTACKER.
    // It would not have matched if the caller's value won.
}

#[tokio::test]
async fn forwards_non_auth_caller_headers() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/ping"))
        .and(header("x-trace-id", "trace-123"))
        .and(header("accept-language", "zh-CN"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;

    let home = tempdir();
    let mut h = HashMap::new();
    h.insert("X-Trace-Id".to_string(), "trace-123".to_string());
    h.insert("Accept-Language".to_string(), "zh-CN".to_string());

    let r = api_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/ping".to_string(),
            method: Some("GET".to_string()),
            headers: Some(h),
            body: None,
        },
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");
    assert_eq!(r.status, 200);
}

// --- POST body forwarding --------------------------------------------------

#[tokio::test]
async fn post_body_is_forwarded_verbatim() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(201).set_body_string(r#"{"id":"x"}"#))
        .expect(1)
        .mount(&server)
        .await;

    let home = tempdir();
    let result = api_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/sessions".to_string(),
            method: Some("POST".to_string()),
            headers: None,
            body: Some(r#"{"prompt":"hello"}"#.to_string()),
        },
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");
    assert_eq!(result.status, 201);

    let req = &server.received_requests().await.unwrap()[0];
    assert_eq!(req.body, br#"{"prompt":"hello"}"#);
}

// --- Local intercepts ------------------------------------------------------

#[tokio::test]
async fn cron_runs_intercept_reads_profile_output_without_hitting_dashboard() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;

    let base = tempdir();
    let output_dir = base
        .path()
        .join("profiles")
        .join("alpha")
        .join("cron")
        .join("output")
        .join("job1");
    std::fs::create_dir_all(&output_dir).unwrap();
    std::fs::write(
        output_dir.join("2026-06-07_09-00-00.md"),
        "# Cron Job: A\n\n## Response\n\nok",
    )
    .unwrap();

    let result = api_request_impl_with_home_base(
        input_get("/__hermes_cron_runs/alpha/job1?limit=30"),
        &server.uri(),
        None,
        base.path().join("profiles").join("alpha").to_str().unwrap(),
        base.path().to_str().unwrap(),
    )
    .await
    .expect("cron local route should succeed");

    assert_eq!(result.status, 200);
    assert!(result.ok);
    assert!(result.body.contains("2026-06-07_09-00-00.md"));
    assert!(result.body.contains("success"));
}

#[tokio::test]
async fn session_log_intercept_does_not_hit_dashboard() {
    let server = MockServer::start().await;
    // 0 matches expected — any hit means we bled through.
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;

    let home = tempdir();
    // Don't bother creating the file — we just want to confirm we reach the
    // local handler (which will 404) and never touch the upstream server.
    let r = api_request_impl(
        input_get("/__hermes_session_log/nonexistent"),
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");
    assert_eq!(r.status, 404);
}

#[tokio::test]
async fn archive_intercept_writes_local_state_and_does_not_hit_dashboard() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;

    let home = tempdir();
    let r = api_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/sessions/sess-1/archive".to_string(),
            method: Some("POST".to_string()),
            headers: None,
            body: None,
        },
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");
    assert_eq!(r.status, 200);
    let archived = ui_store::read_archived_session_ids(home.path().to_str().unwrap());
    assert!(home.path().join("desktop-ui.sqlite").exists());
    assert!(archived.contains("sess-1"));
}

// --- Archive filter post-processing ----------------------------------------

#[tokio::test]
async fn archived_sessions_are_filtered_from_list_response() {
    let server = MockServer::start().await;
    let body = serde_json::json!({
        "sessions": [
            {"id": "keep-1", "title": "alive"},
            {"id": "archived-2", "title": "gone"},
            {"id": "keep-3", "title": "also alive"},
        ],
        "total": 3,
    });
    Mock::given(method("GET"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(&server)
        .await;

    let home = tempdir();
    // Pre-populate archive state in the UI SQLite store.
    ui_store::set_session_archived(home.path().to_str().unwrap(), "archived-2", true).unwrap();

    let r = api_request_impl(
        input_get("/api/sessions"),
        &server.uri(),
        None,
        home.path().to_str().unwrap(),
    )
    .await
    .expect("ok");

    let parsed: serde_json::Value = serde_json::from_str(&r.body).unwrap();
    let sessions = parsed["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 2);
    assert_eq!(parsed["total"], 2);
    assert!(sessions.iter().all(|s| s["id"] != "archived-2"));
}

// --- external_request ------------------------------------------------------

// Note: external_request has a hardcoded 15s timeout that we cannot inject,
// so reliably exercising the 408 branch in a unit test would either time out
// the test or require code changes. The branch logic itself (mapping
// reqwest::Error::is_timeout() → status 408) is straightforward; the
// unreachable test below covers the symmetric is_connect / network-error
// branch.

#[tokio::test]
async fn external_request_returns_zero_status_on_unreachable() {
    // Bind a TcpListener to claim a free port from the OS, then drop it.
    // Anyone trying to connect to that port within the test window will
    // get ECONNREFUSED — the most reliable way to provoke the network-
    // error branch without depending on external infrastructure.
    let port = {
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        let p = l.local_addr().unwrap().port();
        drop(l);
        p
    };

    let target_url: url::Url = format!("http://127.0.0.1:{}/anything", port)
        .parse()
        .expect("valid mock URL");
    let result = external_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: target_url.to_string(),
            method: Some("GET".to_string()),
            headers: None,
            body: None,
        },
        target_url,
    )
    .await
    .expect("function returns Ok with status=0 on network error");

    assert!(!result.ok, "expected non-ok, got status={}", result.status);
    assert_eq!(result.status, 0);
    assert_eq!(result.status_text, "网络异常");
    assert_eq!(result.body, "网络请求失败，请检查地址和网络连接");

    // Silence unused-import lint for Duration when this is the only consumer.
    let _ = Duration::from_secs(0);
}

#[tokio::test]
async fn external_request_succeeds_against_mock_server() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/ok"))
        .respond_with(ResponseTemplate::new(200).set_body_string("hello"))
        .mount(&server)
        .await;

    let target_url: url::Url = format!("{}/ok", server.uri())
        .parse()
        .expect("valid mock URL");
    let result = external_request_impl(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: target_url.to_string(),
            method: Some("GET".to_string()),
            headers: None,
            body: None,
        },
        target_url,
    )
    .await
    .expect("ok");
    assert_eq!(result.status, 200);
    assert_eq!(result.body, "hello");
    assert!(result.ok);
}

#[tokio::test]
async fn external_request_command_allows_loopback_http() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v1/models"))
        .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"data":[{"id":"local"}]}"#))
        .mount(&server)
        .await;

    let result = external_request(ApiRequestInput {
        allow_model_endpoint: false,
        path: format!("{}/v1/models", server.uri()),
        method: Some("GET".to_string()),
        headers: None,
        body: None,
    })
    .await
    .expect("loopback HTTP should be valid for local model providers");

    assert_eq!(result.status, 200);
    assert_eq!(result.body, r#"{"data":[{"id":"local"}]}"#);
    assert!(result.ok);
}

#[tokio::test]
async fn model_request_reaches_localhost_without_following_redirects() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v1/models"))
        .respond_with(ResponseTemplate::new(302).insert_header("Location", "/other"))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path("/other"))
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&server)
        .await;

    let url = format!(
        "http://model.localhost:{}/v1/models",
        server.address().port()
    );
    let result = external_request(ApiRequestInput {
        allow_model_endpoint: true,
        ..input_get(&url)
    })
    .await
    .unwrap();
    assert_eq!(result.status, 302);
}

#[tokio::test]
async fn image_downloads_never_honor_model_endpoint_opt_in() {
    for url in [
        "http://api.example.com/img.png",
        "https://192.168.1.10/img.png",
    ] {
        let input = serde_json::from_value(serde_json::json!({
            "url": url, "allowModelEndpoint": true
        }))
        .unwrap();
        let err = download_external_image(input).await.unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(_)), "{url}: {err}");
    }
}

// --- download_external_image -----------------------------------------------

const TINY_PNG: &[u8] = &[
    0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', 0, 0, 0, 0,
];

#[tokio::test]
async fn download_external_image_succeeds_against_mock_server() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/img/logo.png"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "image/png")
                .set_body_bytes(TINY_PNG),
        )
        .mount(&server)
        .await;

    let url = format!("{}/img/logo.png", server.uri());
    let result = download_external_image_impl(
        DownloadExternalImageInput { url: url.clone() },
        url.parse().expect("valid URL"),
    )
    .await
    .expect("ok");

    assert_eq!(result.final_url, url);
    assert_eq!(result.filename, "logo.png");
    assert_eq!(result.mime_type, "image/png");
    assert_eq!(result.size, TINY_PNG.len());
    assert_eq!(
        result.data_base64,
        base64::engine::general_purpose::STANDARD.encode(TINY_PNG)
    );
}

#[tokio::test]
async fn download_external_image_rejects_non_image_content() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/page"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "text/html")
                .set_body_string("<html>not image</html>"),
        )
        .mount(&server)
        .await;

    let url = format!("{}/page", server.uri());
    let err = download_external_image_impl(
        DownloadExternalImageInput { url: url.clone() },
        url.parse().expect("valid URL"),
    )
    .await
    .expect_err("non-image should be rejected");

    assert!(
        matches!(err, AppError::InvalidRequest(ref msg) if msg.contains("图片内容")),
        "got {:?}",
        err
    );
}

#[tokio::test]
async fn download_external_image_rejects_declared_oversize_content() {
    let server = MockServer::start().await;
    let mut huge = Vec::with_capacity((20 * 1024 * 1024) + 1);
    huge.extend_from_slice(TINY_PNG);
    huge.resize((20 * 1024 * 1024) + 1, 0);
    Mock::given(method("GET"))
        .and(path("/huge.png"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "image/png")
                .set_body_bytes(huge),
        )
        .mount(&server)
        .await;

    let url = format!("{}/huge.png", server.uri());
    let err = download_external_image_impl(
        DownloadExternalImageInput { url: url.clone() },
        url.parse().expect("valid URL"),
    )
    .await
    .expect_err("oversize should be rejected");

    assert!(
        matches!(err, AppError::InvalidRequest(ref msg) if msg.contains("20 MB")),
        "got {:?}",
        err
    );
}

#[tokio::test]
async fn download_external_image_follows_and_revalidates_redirects() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/start"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", "/final.webp"))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/final.webp"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "application/octet-stream")
                .set_body_bytes(b"RIFF\x04\x00\x00\x00WEBP"),
        )
        .mount(&server)
        .await;

    let url = format!("{}/start", server.uri());
    let result = download_external_image_impl(
        DownloadExternalImageInput { url },
        format!("{}/start", server.uri())
            .parse()
            .expect("valid URL"),
    )
    .await
    .expect("redirected image should succeed");

    assert_eq!(result.final_url, format!("{}/final.webp", server.uri()));
    assert_eq!(result.mime_type, "image/webp");
    assert_eq!(result.filename, "final.webp");
}

#[tokio::test]
async fn download_external_image_reports_network_errors_readably() {
    let port = {
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        let p = l.local_addr().unwrap().port();
        drop(l);
        p
    };
    let url = format!("http://127.0.0.1:{}/image.png", port);

    let err = download_external_image_impl(
        DownloadExternalImageInput { url: url.clone() },
        url.parse().expect("valid URL"),
    )
    .await
    .expect_err("unreachable target should fail");

    assert!(
        err.code() == "invalid_request" && err.to_string().contains("图片下载"),
        "got {:?}",
        err
    );
}

// --- upload_file -----------------------------------------------------------

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[tokio::test]
async fn upload_file_rejects_invalid_base64() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;

    let err = upload_file_impl(
        UploadFileInput {
            session_id: "s1".to_string(),
            name: "a.txt".to_string(),
            r#type: Some("text/plain".to_string()),
            data: "!!!not base64$$$".to_string(),
            kanban_task: None,
            kanban_board: None,
            profile: None,
        },
        &server.uri(),
        None,
    )
    .await
    .expect_err("base64 decode must fail");

    assert!(
        err.code() == "invalid_request" && err.to_string().contains("文件编码无效"),
        "got {:?}",
        err
    );
}

/// Records whether the captured request contains a multipart `file` field
/// and the auth headers.
struct CaptureUpload {
    saw_session_id: Arc<AtomicBool>,
    saw_file_part: Arc<AtomicBool>,
    auth_header: Arc<std::sync::Mutex<Option<String>>>,
}

impl Respond for CaptureUpload {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let body = String::from_utf8_lossy(&request.body).to_string();
        if body.contains("name=\"session_id\"") && body.contains("upload-session") {
            self.saw_session_id.store(true, Ordering::SeqCst);
        }
        if body.contains("name=\"file\"") && body.contains("filename=\"a.txt\"") {
            self.saw_file_part.store(true, Ordering::SeqCst);
        }
        if let Some(v) = request.headers.get("authorization") {
            *self.auth_header.lock().unwrap() = Some(v.to_str().unwrap_or("").to_string());
        }
        ResponseTemplate::new(200).set_body_string(r#"{"ok":true}"#)
    }
}

#[tokio::test]
async fn upload_file_posts_multipart_with_auth_header() {
    let server = MockServer::start().await;
    let saw_sess = Arc::new(AtomicBool::new(false));
    let saw_file = Arc::new(AtomicBool::new(false));
    let auth = Arc::new(std::sync::Mutex::new(None));
    Mock::given(method("POST"))
        .and(path("/api/upload"))
        .respond_with(CaptureUpload {
            saw_session_id: saw_sess.clone(),
            saw_file_part: saw_file.clone(),
            auth_header: auth.clone(),
        })
        .expect(1)
        .mount(&server)
        .await;

    let result = upload_file_impl(
        UploadFileInput {
            session_id: "upload-session".to_string(),
            name: "a.txt".to_string(),
            r#type: Some("text/plain".to_string()),
            data: b64(b"hello world"),
            kanban_task: None,
            kanban_board: None,
            profile: None,
        },
        &server.uri(),
        Some("my-token"),
    )
    .await
    .expect("ok");

    assert_eq!(result.status, 200);
    assert!(
        saw_sess.load(Ordering::SeqCst),
        "session_id form field missing"
    );
    assert!(saw_file.load(Ordering::SeqCst), "file part missing");
    assert_eq!(
        auth.lock().unwrap().as_deref(),
        Some("Bearer my-token"),
        "auth header missing or wrong"
    );
}

#[tokio::test]
async fn upload_file_routes_kanban_attachments_to_the_plugin() {
    let server = MockServer::start().await;
    let saw_sess = Arc::new(AtomicBool::new(false));
    let saw_file = Arc::new(AtomicBool::new(false));
    let auth = Arc::new(std::sync::Mutex::new(None));
    Mock::given(method("POST"))
        .and(path("/api/plugins/kanban/tasks/t_abc123/attachments"))
        .and(wiremock::matchers::query_param("board", "team"))
        .respond_with(CaptureUpload {
            saw_session_id: saw_sess.clone(),
            saw_file_part: saw_file.clone(),
            auth_header: auth.clone(),
        })
        .expect(1)
        .mount(&server)
        .await;

    let result = upload_file_impl(
        UploadFileInput {
            session_id: String::new(),
            // CaptureUpload 认的文件名是 a.txt。
            name: "a.txt".to_string(),
            r#type: Some("text/plain".to_string()),
            data: b64(b"kanban"),
            kanban_task: Some("t_abc123".to_string()),
            kanban_board: Some("team".to_string()),
            profile: None,
        },
        &server.uri(),
        Some("my-token"),
    )
    .await
    .expect("ok");

    assert_eq!(result.status, 200);
    assert!(
        !saw_sess.load(Ordering::SeqCst),
        "kanban upload must not carry session_id"
    );
    assert!(saw_file.load(Ordering::SeqCst), "file part missing");
    assert_eq!(auth.lock().unwrap().as_deref(), Some("Bearer my-token"));
}

#[tokio::test]
async fn upload_file_rejects_unsafe_kanban_targets() {
    for (task, board) in [("../x", None), ("t_1", Some("../etc")), ("t 1", None)] {
        let err = upload_file_impl(
            UploadFileInput {
                session_id: String::new(),
                name: "a.txt".to_string(),
                r#type: None,
                data: b64(b"x"),
                kanban_task: Some(task.to_string()),
                kanban_board: board.map(str::to_string),
                profile: None,
            },
            "http://127.0.0.1:9",
            None,
        )
        .await
        .expect_err("unsafe target must be refused before any request");
        assert!(
            err.to_string().contains("看板") && err.to_string().contains("无效"),
            "{err}"
        );
    }
}

// --- Counter mock for sanity ----------------------------------------------

#[tokio::test]
async fn proxy_invokes_dashboard_exactly_once_per_call() {
    let server = MockServer::start().await;
    let counter = Arc::new(AtomicUsize::new(0));
    let c2 = counter.clone();
    Mock::given(method("GET"))
        .and(path("/api/status"))
        .respond_with(move |_: &Request| {
            c2.fetch_add(1, Ordering::SeqCst);
            ResponseTemplate::new(200).set_body_string("{}")
        })
        .mount(&server)
        .await;

    let home = tempdir();
    for _ in 0..3 {
        let _ = api_request_impl(
            input_get("/api/status"),
            &server.uri(),
            None,
            home.path().to_str().unwrap(),
        )
        .await
        .expect("ok");
    }
    // Need to consume the value via load after issuing requests; wiremock
    // will also have recorded `received_requests` length but the AtomicUsize
    // is a stronger assertion that the closure ran exactly N times.
    assert_eq!(counter.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn native_gateway_proxy_injects_ticket_and_strips_origin_and_caller_auth() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/status"))
        .respond_with(|req: &Request| {
            assert_eq!(
                req.headers
                    .get("x-hermes-gateway-ticket")
                    .and_then(|v| v.to_str().ok()),
                Some("minted-native-ticket"),
                "must inject the minted gateway ticket"
            );
            assert!(
                req.headers.get("origin").is_none(),
                "native gateway requests must be originless"
            );
            assert!(
                req.headers.get("authorization").is_none(),
                "caller authorization header must be stripped"
            );
            assert!(
                req.headers.get("x-hermes-session-token").is_none(),
                "caller session token header must be stripped"
            );
            ResponseTemplate::new(200).set_body_string(r#"{"ok":true}"#)
        })
        .expect(1)
        .mount(&server)
        .await;

    let home = tempdir();
    let mut headers = HashMap::new();
    headers.insert("Origin".to_string(), "http://evil.example".to_string());
    headers.insert("Authorization".to_string(), "Bearer spoofed".to_string());
    headers.insert(
        "X-Hermes-Session-Token".to_string(),
        "stale-token".to_string(),
    );
    headers.insert(
        "X-Hermes-Gateway-Ticket".to_string(),
        "spoofed-ticket".to_string(),
    );

    let res = api_request_impl_native_gateway(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/status".to_string(),
            method: Some("GET".to_string()),
            headers: Some(headers),
            body: None,
        },
        &server.uri(),
        "minted-native-ticket",
        home.path().to_str().unwrap(),
        home.path().to_str().unwrap(),
    )
    .await
    .expect("native gateway proxy ok");
    assert_eq!(res.status, 200);
}

#[tokio::test]
async fn upload_file_with_gateway_ticket_sends_ticket_and_profile_query() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/upload"))
        .and(wiremock::matchers::query_param("profile", "work"))
        .respond_with(|req: &Request| {
            assert_eq!(
                req.headers
                    .get("x-hermes-gateway-ticket")
                    .and_then(|v| v.to_str().ok()),
                Some("upload-ticket-work")
            );
            assert!(req.headers.get("authorization").is_none());
            assert!(req.headers.get("origin").is_none());
            ResponseTemplate::new(200).set_body_string(r#"{"path":"/tmp/work/a.txt"}"#)
        })
        .expect(1)
        .mount(&server)
        .await;

    let res = upload_file_impl_with_gateway_ticket(
        UploadFileInput {
            session_id: "sess-work".to_string(),
            name: "a.txt".to_string(),
            r#type: Some("text/plain".to_string()),
            data: b64(b"hello-work"),
            kanban_task: None,
            kanban_board: None,
            profile: Some("work".to_string()),
        },
        &server.uri(),
        None,
        Some("upload-ticket-work"),
    )
    .await
    .expect("native ticket upload ok");
    assert_eq!(res.status, 200);
}

#[tokio::test]
async fn oauth_remote_mode_blocks_local_disk_intercepts_and_forwards_archive() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/sessions/remote-sess-1/archive"))
        .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"ok":true,"remote":true}"#))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "sessions": [{"id": "locally-archived", "title": "remote session"}],
            "total": 1
        })))
        .expect(1)
        .mount(&server)
        .await;

    let base = tempdir();
    let home = base.path().join("profiles").join("alpha");
    let sessions_dir = home.join("sessions");
    std::fs::create_dir_all(&sessions_dir).unwrap();
    std::fs::write(
        sessions_dir.join("session_local_secret.json"),
        r#"{"session_id":"local_secret","messages":[{"role":"user","content":"LOCAL_SECRET_DATA"}]}"#,
    )
    .unwrap();
    let cron_dir = home.join("cron").join("output").join("job1");
    std::fs::create_dir_all(&cron_dir).unwrap();
    std::fs::write(
        cron_dir.join("2026-06-07_09-00-00.md"),
        "# Cron Job: Local\n\n## Response\n\nLOCAL_CRON_SECRET",
    )
    .unwrap();
    ui_store::set_session_archived(home.to_str().unwrap(), "locally-archived", true).unwrap();

    let session = oauth_session::session_for(&server.uri()).unwrap();

    // 1. /__hermes_session_log/* must be explicitly blocked (409) without reading local disk.
    let log_res = api_request_impl_oauth(
        input_get("/__hermes_session_log/local_secret"),
        &server.uri(),
        &session,
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(log_res.status, 409, "got body: {}", log_res.body);
    assert!(!log_res.body.contains("LOCAL_SECRET_DATA"));

    // 2. /__hermes_cron_runs/* must be explicitly blocked (409) without reading local disk.
    let cron_res = api_request_impl_oauth(
        input_get("/__hermes_cron_runs/alpha/job1?limit=30"),
        &server.uri(),
        &session,
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(cron_res.status, 409, "got body: {}", cron_res.body);
    assert!(!cron_res.body.contains("LOCAL_CRON_SECRET"));

    // 3. POST /api/sessions/*/archive must forward to remote instead of writing local sqlite.
    let archive_res = api_request_impl_oauth(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/sessions/remote-sess-1/archive".to_string(),
            method: Some("POST".to_string()),
            headers: None,
            body: None,
        },
        &server.uri(),
        &session,
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(archive_res.status, 200);
    assert!(archive_res.body.contains(r#""remote":true"#));
    assert!(
        !ui_store::read_archived_session_ids(home.to_str().unwrap()).contains("remote-sess-1"),
        "remote archive must not mutate local desktop-ui.sqlite"
    );

    // 4. GET /api/sessions must NOT apply local archive filtering in remote mode.
    let list_res = api_request_impl_oauth(
        input_get("/api/sessions"),
        &server.uri(),
        &session,
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(list_res.status, 200);
    assert!(list_res.body.contains("locally-archived"));

    // 5. POST /api/hermes/update must be explicitly rejected (409) without running local updater.
    let update_res = api_request_impl_oauth(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/hermes/update".to_string(),
            method: Some("POST".to_string()),
            headers: None,
            body: None,
        },
        &server.uri(),
        &session,
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(update_res.status, 409);

    oauth_session::drop_session(&server.uri());
}

#[tokio::test]
async fn token_remote_mode_blocks_local_disk_intercepts_and_forwards_archive() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/sessions/remote-tok-1/archive"))
        .and(header("authorization", "Bearer remote-token"))
        .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"ok":true,"remote":true}"#))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "sessions": [{"id": "local-archived-tok", "title": "remote"}],
            "total": 1
        })))
        .expect(1)
        .mount(&server)
        .await;

    let base = tempdir();
    let home = base.path().join("profiles").join("beta");
    let sessions_dir = home.join("sessions");
    std::fs::create_dir_all(&sessions_dir).unwrap();
    std::fs::write(
        sessions_dir.join("session_tok_secret.json"),
        r#"{"session_id":"tok_secret","messages":[{"role":"user","content":"LOCAL_TOK_SECRET"}]}"#,
    )
    .unwrap();
    let cron_dir = home.join("cron").join("output").join("job2");
    std::fs::create_dir_all(&cron_dir).unwrap();
    std::fs::write(
        cron_dir.join("2026-06-07_09-00-00.md"),
        "# Cron Job: Local\n\n## Response\n\nLOCAL_TOK_CRON",
    )
    .unwrap();
    ui_store::set_session_archived(home.to_str().unwrap(), "local-archived-tok", true).unwrap();

    let log_res = api_request_impl_with_mode(
        input_get("/__hermes_session_log/tok_secret"),
        &server.uri(),
        Some("remote-token"),
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
        ConnectionMode::Remote,
    )
    .await
    .unwrap();
    assert_eq!(log_res.status, 409);
    assert!(!log_res.body.contains("LOCAL_TOK_SECRET"));

    let cron_res = api_request_impl_with_mode(
        input_get("/__hermes_cron_runs/beta/job2?limit=30"),
        &server.uri(),
        Some("remote-token"),
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
        ConnectionMode::Remote,
    )
    .await
    .unwrap();
    assert_eq!(cron_res.status, 409);
    assert!(!cron_res.body.contains("LOCAL_TOK_CRON"));

    let archive_res = api_request_impl_with_mode(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/sessions/remote-tok-1/archive".to_string(),
            method: Some("POST".to_string()),
            headers: None,
            body: None,
        },
        &server.uri(),
        Some("remote-token"),
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
        ConnectionMode::Remote,
    )
    .await
    .unwrap();
    assert_eq!(archive_res.status, 200);
    assert!(archive_res.body.contains(r#""remote":true"#));
    assert!(!ui_store::read_archived_session_ids(home.to_str().unwrap()).contains("remote-tok-1"));

    let list_res = api_request_impl_with_mode(
        input_get("/api/sessions"),
        &server.uri(),
        Some("remote-token"),
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
        ConnectionMode::Remote,
    )
    .await
    .unwrap();
    assert_eq!(list_res.status, 200);
    assert!(list_res.body.contains("local-archived-tok"));

    let update_res = api_request_impl_with_mode(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: "/api/hermes/update".to_string(),
            method: Some("POST".to_string()),
            headers: None,
            body: None,
        },
        &server.uri(),
        Some("remote-token"),
        home.to_str().unwrap(),
        base.path().to_str().unwrap(),
        ConnectionMode::Remote,
    )
    .await
    .unwrap();
    assert_eq!(update_res.status, 409);
}
