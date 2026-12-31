// Real loopback HTTP integration tests for the Artifact preview sandbox server
// (`src/preview_sandbox.rs`) and artifact native command guards (`src/commands/artifacts.rs`).
//
// Starts a genuine hyper HTTP/1.1 loopback server on `127.0.0.1:0` proxying to
// a `wiremock::MockServer` standing in for Hermes Core.

use std::sync::Arc;

use hermes_agent_cn::commands::artifacts::{resolve_reveal_path, validate_artifact_browser_url};
use hermes_agent_cn::preview_sandbox::{
    start_with_upstream, StaticUpstream, CSP_NORMAL, CSP_OFFLINE, CSP_PASSIVE,
};
use hermes_agent_cn::ui_store;
use pretty_assertions::assert_eq;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("reqwest test client")
}

/// Send a raw HTTP/1.1 request over TCP so reqwest / URL parsers do not
/// normalize `..`, backslashes, or percent-encoded sequences before they hit
/// the loopback server.
async fn send_raw_http_get(port: u16, host_header: &str, raw_target: &str) -> (u16, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("connect loopback sandbox");
    let raw_req =
        format!("GET {raw_target} HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\n\r\n");
    stream
        .write_all(raw_req.as_bytes())
        .await
        .expect("write raw HTTP request");

    let mut buf = Vec::new();
    stream
        .read_to_end(&mut buf)
        .await
        .expect("read raw HTTP response");
    let text = String::from_utf8_lossy(&buf).into_owned();
    let status = text
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(0);
    (status, text)
}

#[tokio::test]
async fn wrong_or_missing_nonce_and_bad_host_return_403_without_hitting_upstream() {
    let core = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_string("should not reach"))
        .expect(0)
        .mount(&core)
        .await;

    let upstream = Arc::new(StaticUpstream::new(core.uri(), Some("secret-tok".into())));
    let sandbox = start_with_upstream(upstream, false).await.unwrap();
    let info = sandbox.info();
    let client = http_client();

    // Wrong nonce -> 403 and no CORS wildcard
    let wrong_nonce_url = format!(
        "{}/p/{}/a/demo/v/1/index.html",
        info.base_url,
        "0".repeat(32)
    );
    let res = client.get(&wrong_nonce_url).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 403);
    assert!(res.headers().get("access-control-allow-origin").is_none());
    assert_eq!(
        res.headers()
            .get("x-content-type-options")
            .and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );

    // Missing nonce -> 403
    let missing_nonce_url = format!("{}/a/demo/v/1/index.html", info.base_url);
    let res = client.get(&missing_nonce_url).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 403);

    // DNS-rebinding Host header -> 403
    let valid_path = format!(
        "/p/{}/index.html",
        sandbox.grant("default", "demo", 1).unwrap()
    );
    let (status, _) =
        send_raw_http_get(sandbox.handle().port(), "evil.example:80", &valid_path).await;
    assert_eq!(status, 403);
}

#[tokio::test]
async fn path_traversal_variants_return_403_without_hitting_upstream() {
    let core = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_string("secret"))
        .expect(0)
        .mount(&core)
        .await;

    let upstream = Arc::new(StaticUpstream::new(core.uri(), None));
    let sandbox = start_with_upstream(upstream, false).await.unwrap();
    let port = sandbox.handle().port();
    let host = format!("127.0.0.1:{port}");
    let nonce = sandbox.grant("default", "demo", 1).unwrap();

    let attacks = [
        format!("/p/{nonce}/../secret.txt"),
        format!("/p/{nonce}/sub/../../secret.txt"),
        format!("/p/{nonce}/%2e%2e/secret.txt"),
        format!("/p/{nonce}/%2E%2E%2Fsecret.txt"),
        format!("/p/{nonce}/sub%5csecret.txt"),
        format!("/p/{nonce}/sub\\secret.txt"),
        format!("/p/{nonce}/index.html%00.png"),
        format!("/p/{nonce}/a/../v/1/index.html"),
        format!("/p/{nonce}/a/bad%2fslug/v/1/index.html"),
    ];

    for raw_target in attacks {
        let (status, raw_resp) = send_raw_http_get(port, &host, &raw_target).await;
        assert_eq!(
            status, 403,
            "expected 403 for traversal target {raw_target}"
        );
        assert!(
            !raw_resp
                .to_ascii_lowercase()
                .contains("access-control-allow-origin: *"),
            "rejected traversal response must not grant CORS wildcard for {raw_target}"
        );
    }
}

#[tokio::test]
async fn csp_switches_live_between_normal_and_pure_offline_while_preserving_connect_src_self() {
    let core = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/artifacts/demo/versions/1/files/app.js"))
        .and(header("authorization", "Bearer tok-live"))
        .and(header("x-hermes-session-token", "tok-live"))
        .respond_with(
            ResponseTemplate::new(200)
                // Upstream dangerous headers that sandbox MUST strip/override:
                .insert_header("content-security-policy", "default-src * 'unsafe-inline'")
                .insert_header("set-cookie", "session=leaked; HttpOnly")
                .insert_header("x-frame-options", "DENY")
                .set_body_raw("console.log('ok');", "text/javascript; charset=utf-8"),
        )
        .expect(2)
        .mount(&core)
        .await;

    let upstream = Arc::new(StaticUpstream::new(core.uri(), Some("tok-live".into())));
    let sandbox = start_with_upstream(upstream, false).await.unwrap();
    let info = sandbox.info();
    let url = format!(
        "{}/p/{}/app.js",
        info.base_url,
        sandbox.grant("default", "demo", 1).unwrap()
    );
    let client = http_client();

    // 1. Normal mode: allows whitelisted CDNs (incl. BootCDN + npmmirror) & connect-src 'self'
    let normal_res = client.get(&url).send().await.unwrap();
    assert_eq!(normal_res.status().as_u16(), 200);
    let normal_csp = normal_res
        .headers()
        .get("content-security-policy")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert_eq!(normal_csp, CSP_NORMAL);
    assert!(normal_csp.contains("https://cdn.bootcdn.net"));
    assert!(normal_csp.contains("https://registry.npmmirror.com"));
    assert!(normal_csp.contains("connect-src 'self'"));
    assert!(normal_csp.contains("img-src 'self' data: blob:"));
    assert_eq!(
        normal_res.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert_eq!(
        normal_res.headers().get("referrer-policy").unwrap(),
        "no-referrer"
    );
    assert_eq!(
        normal_res.headers().get("cache-control").unwrap(),
        "no-store"
    );
    assert!(normal_res
        .headers()
        .get("access-control-allow-origin")
        .is_none());
    assert!(normal_res.headers().get("set-cookie").is_none());
    assert!(normal_res.headers().get("x-frame-options").is_none());
    assert_eq!(normal_res.text().await.unwrap(), "console.log('ok');");

    // 2. Live hot-switch to pure-offline mode (no restart!)
    sandbox.set_pure_offline(true);
    assert!(sandbox.info().pure_offline);

    let offline_res = client.get(&url).send().await.unwrap();
    assert_eq!(offline_res.status().as_u16(), 200);
    let offline_csp = offline_res
        .headers()
        .get("content-security-policy")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert_eq!(offline_csp, CSP_OFFLINE);
    assert!(!offline_csp.contains("https://"));
    assert!(!offline_csp.contains("cdn.bootcdn.net"));
    assert!(!offline_csp.contains("registry.npmmirror.com"));
    assert!(offline_csp.contains("connect-src 'self'"));
    assert!(offline_csp.contains("img-src 'self' data: blob:"));
    assert_eq!(offline_res.text().await.unwrap(), "console.log('ok');");
}

#[tokio::test]
async fn html_response_injects_non_intrusive_theme_bridge_without_clobbering_markup() {
    let core = MockServer::start().await;
    let raw_html = "<!DOCTYPE html><html><head><title>Chart</title></head><body><main id=\"app\">Hello</main></body></html>";
    Mock::given(method("GET"))
        .and(path("/api/artifacts/page-1/versions/3/files/index.html"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(raw_html, "text/html; charset=utf-8"))
        .expect(1)
        .mount(&core)
        .await;

    let fragment_html = "<main id=\"frag\">Fragment only</main>";
    Mock::given(method("GET"))
        .and(path("/api/artifacts/page-1/versions/3/files/fragment.html"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(fragment_html, "text/html; charset=utf-8"),
        )
        .expect(1)
        .mount(&core)
        .await;

    let upstream = Arc::new(StaticUpstream::new(core.uri(), None));
    let sandbox = start_with_upstream(upstream, false).await.unwrap();
    let info = sandbox.info();
    let url = format!(
        "{}/p/{}/index.html?mode=dark&theme=dark-modern",
        info.base_url,
        sandbox.grant("default", "page-1", 3).unwrap()
    );
    let res = http_client().get(&url).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 200);
    assert_eq!(
        res.headers().get("content-type").unwrap(),
        "text/html; charset=utf-8"
    );
    assert_eq!(
        res.headers().get("content-security-policy").unwrap(),
        CSP_NORMAL
    );
    let body = res.text().await.unwrap();
    assert!(body.starts_with("<!DOCTYPE html><html><head><script data-hermes-theme-bridge>"));
    assert!(body.contains("dataset.theme"));
    assert!(body.contains("dataset.hermesTheme"));
    assert!(body.contains("colorScheme=\"light dark\""));
    assert!(body.contains("hermes:theme"));
    assert!(body.contains("--hermes-"));
    assert!(body.contains("light-modern"));
    assert!(body.contains("dark-modern"));
    assert!(!body.contains("dracula"));
    assert!(!body.contains("catppuccin-mocha"));
    assert!(body
        .ends_with("<title>Chart</title></head><body><main id=\"app\">Hello</main></body></html>"));

    // HTML fragment without <head> injects right at document start.
    let frag_url = format!(
        "{}/p/{}/fragment.html?mode=light&theme=light-modern",
        info.base_url,
        sandbox.grant("default", "page-1", 3).unwrap()
    );
    let frag_res = http_client().get(&frag_url).send().await.unwrap();
    assert_eq!(frag_res.status().as_u16(), 200);
    let frag_body = frag_res.text().await.unwrap();
    assert!(frag_body.starts_with("<script data-hermes-theme-bridge>"));
    assert!(frag_body.ends_with(fragment_html));
}

#[tokio::test]
async fn png_and_pdf_range_binary_responses_stream_byte_for_byte_unmodified() {
    let core = MockServer::start().await;

    // 1. Real PNG signature + arbitrary binary payload containing `<head>` bytes to prove zero HTML injection!
    let mut png_bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png_bytes.extend_from_slice(b"<head>raw-binary-\x00\xff\xfe-bytes</head>");

    Mock::given(method("GET"))
        .and(path("/api/artifacts/img-1/versions/1/files/hero.png"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "image/png")
                .set_body_bytes(png_bytes.clone()),
        )
        .expect(1)
        .mount(&core)
        .await;

    // 2. PDF byte-range response verifying `Range` header passthrough + `206 Partial Content`.
    let pdf_slice = b"%PDF-1.7\n1 0 obj\n".to_vec();
    Mock::given(method("GET"))
        .and(path("/api/artifacts/doc-1/versions/2/files/report.pdf"))
        .and(header("range", "bytes=0-16"))
        .respond_with(
            ResponseTemplate::new(206)
                .insert_header("content-type", "application/pdf")
                .insert_header("accept-ranges", "bytes")
                .insert_header("content-range", "bytes 0-16/1024")
                .set_body_bytes(pdf_slice.clone()),
        )
        .expect(1)
        .mount(&core)
        .await;

    let upstream = Arc::new(StaticUpstream::new(core.uri(), None));
    let sandbox = start_with_upstream(upstream, false).await.unwrap();
    let info = sandbox.info();
    let client = http_client();

    let png_res = client
        .get(format!(
            "{}/p/{}/hero.png",
            info.base_url,
            sandbox.grant("default", "img-1", 1).unwrap()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(png_res.status().as_u16(), 200);
    assert_eq!(png_res.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(png_res.headers()["content-security-policy"], CSP_PASSIVE);
    let got_png = png_res.bytes().await.unwrap();
    assert_eq!(got_png.as_ref(), png_bytes.as_slice());

    let pdf_res = client
        .get(format!(
            "{}/p/{}/report.pdf",
            info.base_url,
            sandbox.grant("default", "doc-1", 2).unwrap()
        ))
        .header("Range", "bytes=0-16")
        .send()
        .await
        .unwrap();
    assert_eq!(pdf_res.status().as_u16(), 206);
    assert_eq!(
        pdf_res.headers().get("content-type").unwrap(),
        "application/pdf"
    );
    assert_eq!(pdf_res.headers().get("accept-ranges").unwrap(), "bytes");
    assert_eq!(
        pdf_res.headers().get("content-range").unwrap(),
        "bytes 0-16/1024"
    );
    assert_eq!(
        pdf_res.headers().get("content-security-policy").unwrap(),
        CSP_PASSIVE
    );
    let got_pdf = pdf_res.bytes().await.unwrap();
    assert_eq!(got_pdf.as_ref(), pdf_slice.as_slice());
}

#[tokio::test]
async fn open_artifact_in_browser_guard_and_ui_store_offline_persistence_work_end_to_end() {
    let core = MockServer::start().await;
    let upstream = Arc::new(StaticUpstream::new(core.uri(), None));
    let sandbox = start_with_upstream(upstream, false).await.unwrap();
    let info = sandbox.info();

    let valid_sandbox = format!(
        "{}/p/{}/index.html?mode=light&theme=light-modern",
        info.base_url,
        sandbox.grant("default", "deck", 1).unwrap()
    );
    assert!(validate_artifact_browser_url(&valid_sandbox).is_err());
    assert!(validate_artifact_browser_url("https://example.com/report").is_ok());

    for blocked in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "data:text/html,hi",
        "http://example.com/insecure",
        &format!(
            "{}/p/{}/a/deck/v/1/index.html",
            info.base_url,
            "f".repeat(32)
        ),
        &format!(
            "{}/p/{}/../secret",
            info.base_url,
            sandbox.grant("default", "deck", 1).unwrap()
        ),
    ] {
        assert!(
            validate_artifact_browser_url(blocked).is_err(),
            "expected open_artifact_in_browser guard to block {blocked}"
        );
    }

    // Verify ui_store persistence key `artifact_sandbox_offline` defaults false and survives reload.
    let home = tempfile::tempdir().unwrap();
    let home_str = home.path().to_str().unwrap();
    assert!(!ui_store::artifact_sandbox_offline(home_str));
    ui_store::set_artifact_sandbox_offline(home_str, true).unwrap();
    assert!(ui_store::artifact_sandbox_offline(home_str));

    // Verify reveal path canonicalization accepts real file and rejects missing path.
    let artifact_file = home.path().join("export.html");
    std::fs::write(&artifact_file, b"<h1>ok</h1>").unwrap();
    assert_eq!(
        resolve_reveal_path(artifact_file.to_str().unwrap()).unwrap(),
        std::fs::canonicalize(&artifact_file).unwrap()
    );
    assert!(resolve_reveal_path(home.path().join("missing.html").to_str().unwrap()).is_err());
}

#[tokio::test]
async fn opaque_subresources_only_and_svg_sandbox_on_head_and_get() {
    let core = MockServer::start().await;
    Mock::given(path("/api/artifacts/demo/versions/1/files/picture.svg"))
        .and(wiremock::matchers::query_param("profile", "alpha"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("content-type", "image/svg+xml; charset=utf-8"),
        )
        .expect(2)
        .mount(&core)
        .await;
    let server = start_with_upstream(Arc::new(StaticUpstream::new(core.uri(), None)), false)
        .await
        .unwrap();
    let nonce = server.grant("alpha", "demo", 1).unwrap();
    let url = format!("{}/p/{nonce}/picture.svg", server.info().base_url);
    for method in [reqwest::Method::GET, reqwest::Method::HEAD] {
        let res = http_client()
            .request(method, &url)
            .header("origin", "null")
            .header("sec-fetch-dest", "image")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        assert_eq!(res.headers()["access-control-allow-origin"], "null");
        assert!(res.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("sandbox allow-scripts allow-forms;"));
    }
    let port = server.handle().port();
    for host in [
        format!("localhost:{port}"),
        format!("127.0.0.1:{port}\r\nHost: 127.0.0.1:{port}"),
    ] {
        let (status, _) = send_raw_http_get(port, &host, &format!("/p/{nonce}/picture.svg")).await;
        assert!(matches!(status, 400 | 403));
    }
}

#[tokio::test]
async fn inline_shell_is_static_opaque_and_has_no_upstream_or_cors() {
    let core = MockServer::start().await;
    let upstream = Arc::new(StaticUpstream::new(core.uri(), Some("unused".into())));
    let handle = start_with_upstream(upstream, false).await.unwrap();
    let url = format!("{}/inline.html", handle.info().base_url);
    let client = http_client();
    let res = client.get(&url).send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert!(res.headers().get("access-control-allow-origin").is_none());
    let csp = res.headers()["content-security-policy"].to_str().unwrap();
    for rule in [
        "sandbox allow-scripts allow-forms;",
        "default-src 'none'",
        "connect-src 'none'",
        "form-action 'none'",
        "frame-ancestors",
    ] {
        assert!(csp.contains(rule));
    }
    assert!(!csp.contains("allow-same-origin"));
    assert!(res.text().await.unwrap().contains("MessageChannel"));
    for request in [
        client.get(&url).header("origin", "null"),
        client.get(&url).header("host", "localhost"),
        client.get(format!("{url}?file=other")),
        client.post(&url),
    ] {
        assert_eq!(request.send().await.unwrap().status(), 403);
    }
    assert!(core.received_requests().await.unwrap().is_empty());
}
