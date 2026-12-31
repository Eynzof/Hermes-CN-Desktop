// Exercise the production HTTP listener, including request targets a URL parser
// would normalize before sending. No Core, credentials or external network.
use std::{fs, sync::Arc};

use hermes_agent_cn::preview_sandbox::{
    start_with_upstream, RunningPreviewSandbox, StaticUpstream,
};
use pretty_assertions::assert_eq;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

struct Workspace {
    server: RunningPreviewSandbox,
    upstream: Arc<StaticUpstream>,
    root: TempDir,
    host: String,
    prefix: String,
}

impl Workspace {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let upstream = Arc::new(StaticUpstream::new("", None));
        let server = start_with_upstream(upstream.clone(), false).await.unwrap();
        let handle = server.handle();
        let info = handle.register_workspace_root(root.path()).unwrap();
        let host = format!("127.0.0.1:{}", handle.port());
        let prefix = format!("/w/{}", info.nonce);
        assert_eq!(info.base_url, format!("http://{host}{prefix}"));
        assert_ne!(info.nonce, server.grant("default", "demo", 1).unwrap());
        assert_eq!(info.nonce.len(), 32);
        assert!(info.nonce.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(
            handle
                .register_workspace_root(&root.path().join("."))
                .unwrap()
                .nonce,
            info.nonce
        );
        Self {
            server,
            upstream,
            root,
            host,
            prefix,
        }
    }

    async fn request(
        &self,
        method: &str,
        path: &str,
        host: &str,
        extra: &str,
        status: u16,
    ) -> (String, Vec<u8>) {
        let mut socket = TcpStream::connect(&self.host).await.unwrap();
        let request =
            format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\n{extra}Connection: close\r\n\r\n");
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut bytes = Vec::new();
        socket.read_to_end(&mut bytes).await.unwrap();
        let split = bytes.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let headers = String::from_utf8_lossy(&bytes[..split]).to_ascii_lowercase();
        assert!(
            headers.starts_with(&format!("http/1.1 {status} ")),
            "{path}: {headers}"
        );
        for expected in [
            "x-content-type-options: nosniff",
            "cache-control: no-store",
            "referrer-policy: no-referrer",
        ] {
            assert!(headers.lines().any(|line| line == expected), "{headers}");
        }
        assert!(!headers.contains("access-control-allow-origin: *"));
        (headers, bytes[split + 4..].to_vec())
    }

    async fn get(&self, path: &str, status: u16) -> (String, Vec<u8>) {
        self.request(
            "GET",
            &format!("{}/{path}", self.prefix),
            &self.host,
            "",
            status,
        )
        .await
    }
}

#[tokio::test]
async fn serves_local_resources_verbatim_and_isolates_active_content() {
    let ws = Workspace::new().await;
    for (extension, mime) in [
        ("html", "text/html"),
        ("htm", "text/html"),
        ("css", "text/css"),
        ("js", "text/javascript"),
        ("mjs", "text/javascript"),
        ("json", "application/json"),
        ("svg", "image/svg+xml"),
        ("png", "image/png"),
        ("jpg", "image/jpeg"),
        ("jpeg", "image/jpeg"),
        ("gif", "image/gif"),
        ("webp", "image/webp"),
        ("ico", "image/x-icon"),
        ("woff2", "font/woff2"),
        ("pdf", "application/pdf"),
        ("mp4", "video/mp4"),
        ("webm", "video/webm"),
        ("mp3", "audio/mpeg"),
        ("wav", "audio/wav"),
        ("ogg", "audio/ogg"),
    ] {
        let content = b"<head></head>\x00\xff";
        fs::write(ws.root.path().join(format!("表 1.{extension}")), content).unwrap();
        let (headers, body) = ws.get(&format!("%E8%A1%A8%201.{extension}?v=2"), 200).await;
        assert!(
            headers.contains(&format!("content-type: {mime}")),
            "{headers}"
        );
        assert_eq!(body, content);
        if matches!(extension, "html" | "htm" | "svg") {
            let csp = headers
                .lines()
                .find(|line| line.starts_with("content-security-policy:"))
                .unwrap();
            for rule in [
                "default-src 'none'",
                "sandbox allow-scripts",
                "connect-src 'none'",
                "base-uri 'none'",
                "form-action 'none'",
                "script-src 'self'",
                "media-src 'self'",
            ] {
                assert!(csp.contains(rule), "{csp}");
            }
            assert!(!csp.contains("allow-same-origin") && !csp.contains("unsafe-eval"));
        }
    }
}

#[tokio::test]
async fn workspace_pdf_and_raster_images_have_script_free_policy() {
    let ws = Workspace::new().await;
    for ext in ["pdf", "png", "jpeg", "gif", "webp", "ico", "avif"] {
        let path = format!("file.{ext}");
        fs::write(ws.root.path().join(&path), b"test").unwrap();
        for (method, range, status) in [
            ("GET", "", 200),
            ("HEAD", "", 200),
            ("GET", "Range: bytes=1-2\r\n", 206),
        ] {
            let (headers, _) = ws
                .request(
                    method,
                    &format!("{}/{path}", ws.prefix),
                    &ws.host,
                    range,
                    status,
                )
                .await;
            let csp = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-security-policy: "));
            assert_eq!(csp, Some(hermes_agent_cn::preview_sandbox::CSP_PASSIVE));
        }
    }
}

#[tokio::test]
async fn accepts_only_exact_host_nonce_get_and_head() {
    let ws = Workspace::new().await;
    fs::write(ws.root.path().join("a.js"), "ok").unwrap();
    let path = format!("{}/a.js", ws.prefix);
    for host in [
        "elsewhere.example:80",
        "127.0.0.1:1",
        "127.0.0.1",
        &ws.host.replace("127.0.0.1", "localhost"),
    ] {
        ws.request("GET", &path, host, "", 403).await;
    }
    ws.request("GET", &path, &ws.host, "Host: other.example\r\n", 403)
        .await;
    for method in ["POST", "PUT", "DELETE", "OPTIONS"] {
        ws.request(method, &path, &ws.host, "", 405).await;
    }
    for invalid in ["bad", &ws.server.grant("default", "demo", 1).unwrap()] {
        ws.request("GET", &format!("/w/{invalid}/a.js"), &ws.host, "", 404)
            .await;
    }
    let (headers, body) = ws.request("HEAD", &path, &ws.host, "", 200).await;
    assert!(headers.contains("content-length: 2"));
    assert!(body.is_empty());
}

#[tokio::test]
async fn single_byte_ranges_are_bounded_and_seekable() {
    let ws = Workspace::new().await;
    for name in ["file.mp4", "file.pdf"] {
        let path = format!("{}/{name}", ws.prefix);
        fs::write(ws.root.path().join(name), b"0123456789").unwrap();
        for (range, expected, span) in [
            ("2-5", "2345", "2-5"),
            ("7-", "789", "7-9"),
            ("-2", "89", "8-9"),
            ("-50", "0123456789", "0-9"),
            ("0-0", "0", "0-0"),
            ("8-99", "89", "8-9"),
        ] {
            let (headers, body) = ws
                .request(
                    "GET",
                    &path,
                    &ws.host,
                    &format!("Range: bytes={range}\r\n"),
                    206,
                )
                .await;
            assert!(headers.contains("accept-ranges: bytes"));
            assert!(headers.contains(&format!("content-range: bytes {span}/10")));
            assert!(headers.contains(&format!("content-length: {}", expected.len())));
            assert_eq!(body, expected.as_bytes());
        }
        let (headers, body) = ws
            .request("HEAD", &path, &ws.host, "Range: bytes=2-3\r\n", 206)
            .await;
        assert!(headers.contains("content-range: bytes 2-3/10"));
        assert!(body.is_empty());
        for invalid in [
            "bytes=8-7",
            "bytes=10-",
            "bytes=-0",
            "bytes=-",
            "other=2-3",
            "bytes=0-1,3-4",
            "bytes=+2-3",
            "bytes=0-1\r\nRange: bytes=0-1",
        ] {
            let (headers, _) = ws
                .request(
                    "GET",
                    &path,
                    &ws.host,
                    &format!("Range: {invalid}\r\n"),
                    416,
                )
                .await;
            assert!(headers.contains("content-range: bytes */10"));
        }
        fs::write(ws.root.path().join(name), []).unwrap();
        assert!(ws.get(name, 200).await.1.is_empty());
        assert!(ws
            .request("GET", &path, &ws.host, "Range: bytes=0-\r\n", 416)
            .await
            .0
            .contains("content-range: bytes */0"));
    }
}

#[tokio::test]
async fn denied_names_and_paths_are_indistinguishable_from_missing_files() {
    let ws = Workspace::new().await;
    let root = ws.root.path();
    fs::create_dir(root.join("dir")).unwrap();
    fs::create_dir(root.join(".git")).unwrap();
    fs::write(root.join("x"), "ok").unwrap();
    fs::write(root.join("dir/x"), "ok").unwrap();
    for name in [
        ".env",
        ".env.prod",
        ".git/config",
        "dir/.netrc",
        "id_rsa",
        "id_ed25519",
        "secret.pem",
        "A.KEY",
        "a.p12",
        "a.pfx",
    ] {
        fs::write(root.join(name), "private").unwrap();
        ws.get(name, 404).await;
    }
    for path in [
        "missing",
        "dir",
        "dir/../x",
        "dir/%2e%2E/x",
        "dir\\x",
        "dir%5cx",
        "dir%2Fx",
        "dir//x",
        "%00x",
        "x%7f",
        "%2Eenv",
        "%252eenv",
        "x:stream",
    ] {
        ws.get(path, 404).await;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = tempfile::NamedTempFile::new().unwrap();
        symlink(outside.path(), root.join("outside.html")).unwrap();
        symlink(".git", root.join("alias")).unwrap();
        symlink("secret.pem", root.join("cert.txt")).unwrap();
        symlink("dir/x", root.join("inside")).unwrap();
        for path in ["outside.html", "alias/config", "cert.txt"] {
            ws.get(path, 404).await;
        }
        assert_eq!(ws.get("inside", 200).await.1, b"ok");
    }
}

// The production IPC must derive the workspace from a Core-owned session row.
async fn session_fixture(
    state: &hermes_agent_cn::state::AppState,
    root: &std::path::Path,
    dirs: &[&str],
) -> wiremock::MockServer {
    use wiremock::{
        matchers::{path, query_param},
        Mock, MockServer, ResponseTemplate,
    };
    let core = MockServer::start().await;
    for (index, dir) in std::iter::once(&"").chain(dirs).enumerate() {
        let id = format!("session-{index}");
        Mock::given(path(format!("/api/sessions/{id}")))
            .and(query_param("profile", "default"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "id":id,"profile":"default","cwd":root.join(dir)
            })))
            .mount(&core)
            .await;
    }
    let mut inner = state.inner.lock().unwrap();
    inner.connection_mode = hermes_agent_cn::connection::ConnectionMode::Local;
    inner.api_base_url = core.uri();
    inner.session_token = Some("fixture".into());
    core
}

#[test]
#[serial_test::serial]
fn native_commands_match_the_bridge_and_obey_connection_mode() {
    use hermes_agent_cn::connection::ConnectionMode;
    use hermes_agent_cn::state::AppState;
    use serde_json::{json, Value};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
    use tauri::Manager;

    let ws = tauri::async_runtime::block_on(Workspace::new());
    let state = AppState::new();
    state.inner.lock().unwrap().preview_sandbox = Some(ws.server.handle().clone());
    let _core = tauri::async_runtime::block_on(session_fixture(&state, ws.root.path(), &[]));
    let app = mock_builder()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            hermes_agent_cn::preview_sandbox::workspace::register_workspace_preview_root,
            hermes_agent_cn::commands::tabular_preview::read_tabular_preview,
            hermes_agent_cn::commands::preview::read_workspace_file,
            hermes_agent_cn::commands::preview::read_workspace_file_bytes,
            hermes_agent_cn::commands::preview::write_workspace_file,
            hermes_agent_cn::commands::preview::read_attachment_data_url,
            hermes_agent_cn::commands::preview::read_media_data_url,
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let raw = |name: &str, input: Value| {
        let url = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: name.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: url.parse().unwrap(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
                body: tauri::ipc::InvokeBody::Json(json!({"input":input})),
            },
        )
    };
    let invoke = |name: &str, input: Value| {
        raw(name, input).map(|body| body.deserialize::<Value>().unwrap())
    };
    let root = ws.root.path();
    fs::write(root.join("test.csv"), "名,值\n一,1\n二,2\n").unwrap();
    assert!(invoke("register_workspace_preview_root", json!({"rootPath":root})).is_err());
    let register = || {
        invoke(
            "register_workspace_preview_root",
            json!({"sessionId":"session-0","profile":"default"}),
        )
    };
    let read = || {
        invoke(
            "read_tabular_preview",
            json!({"grant":ws.prefix.strip_prefix("/w/").unwrap(),"relPath":"test.csv","maxRows":1}),
        )
    };
    assert_eq!(
        register().unwrap(),
        json!({
            "baseUrl": format!("http://{}{}",ws.host,ws.prefix),
            "nonce": ws.prefix.strip_prefix("/w/").unwrap()
        })
    );
    assert_eq!(
        read().unwrap(),
        json!({
            "encoding": "UTF-8", "delimiter": ",", "headers": ["名","值"],
            "rows": [["一","1"]], "totalRows": 2, "truncated": true, "columnCount": 2
        })
    );
    let grant = ws.prefix.strip_prefix("/w/").unwrap();
    for name in ["book.xlsx", "note.docx"] {
        let bytes = b"PK\x03\x04\x00\xff";
        fs::write(root.join(name), bytes).unwrap();
        let output = raw(
            "read_workspace_file_bytes",
            json!({"grant":grant,"path":name}),
        )
        .unwrap();
        assert!(matches!(output,tauri::ipc::InvokeResponseBody::Raw(data) if data==bytes));
        assert!(raw(
            "read_workspace_file_bytes",
            json!({"grant":"unknown","path":name})
        )
        .is_err());
        assert!(raw("read_attachment_data_url", json!({"path":root.join(name)})).is_err());
        assert!(raw(
            "read_media_data_url",
            json!({"profile":"default","path":root.join(name)})
        )
        .is_err());
    }
    let current = invoke(
        "read_workspace_file",
        json!({"grant":grant,"path":"test.csv"}),
    )
    .unwrap();
    let save = json!({"grant":grant,"path":"test.csv","content":"persisted","expectedSha256":current["sha256"]});
    let saved = invoke("write_workspace_file", save.clone()).unwrap();
    assert_ne!(saved["sha256"], current["sha256"]);
    assert_eq!(
        invoke("write_workspace_file", save).unwrap_err()["code"],
        "preview_conflict"
    );
    assert_eq!(
        fs::read_to_string(root.join("test.csv")).unwrap(),
        "persisted"
    );
    app.state::<AppState>()
        .inner
        .lock()
        .unwrap()
        .connection_mode = ConnectionMode::Remote;
    assert!(register().is_err());
    assert!(read().is_err());
}

#[tokio::test]
async fn registered_roots_are_isolated_and_disabled_in_remote_mode() {
    use hermes_agent_cn::connection::ConnectionMode;
    use hermes_agent_cn::preview_sandbox::SandboxUpstream;
    let ws = Workspace::new().await;
    let other = tempfile::tempdir().unwrap();
    let registration = ws
        .server
        .handle()
        .register_workspace_root(other.path())
        .unwrap();
    fs::write(other.path().join("file.csv"), "other").unwrap();
    ws.get("file.csv", 404).await;
    let path = format!("/w/{}/file.csv", registration.nonce);
    assert_eq!(
        ws.request("GET", &path, &ws.host, "", 200).await.1,
        b"other"
    );
    let mut target = ws.upstream.target().unwrap();
    target.connection_mode = ConnectionMode::Remote;
    ws.upstream.set_target(target);
    ws.request("GET", &path, &ws.host, "", 404).await;
}

#[tokio::test]
async fn opaque_font_and_module_subresources_do_not_grant_general_cors_reads() {
    let ws = Workspace::new().await;
    for (name, dest) in [("a.mjs", "script"), ("b.woff2", "font")] {
        fs::write(ws.root.path().join(name), "asset").unwrap();
        let path = format!("{}/{name}", ws.prefix);
        let headers = format!("Origin: null\r\nSec-Fetch-Dest: {dest}\r\n");
        let (allowed, _) = ws.request("GET", &path, &ws.host, &headers, 200).await;
        assert!(allowed.contains("access-control-allow-origin: null"));
        for blocked in [
            "Origin: null\r\nSec-Fetch-Dest: empty\r\n",
            "Origin: https://example.org\r\nSec-Fetch-Dest: script\r\n",
        ] {
            let (headers, _) = ws.request("GET", &path, &ws.host, blocked, 200).await;
            assert!(!headers.contains("access-control-allow-origin"));
        }
    }
}

#[tokio::test]
async fn range_crosses_multiple_stream_chunks_without_trailing_bytes() {
    let ws = Workspace::new().await;
    let bytes: Vec<_> = (0..256 * 1024).map(|i| (i % 251) as u8).collect();
    fs::write(ws.root.path().join("clip.mp4"), &bytes).unwrap();
    let (_, body) = ws
        .request(
            "GET",
            &format!("{}/clip.mp4", ws.prefix),
            &ws.host,
            "Range: bytes=65000-201000\r\n",
            206,
        )
        .await;
    assert_eq!(body.len(), 136001);
    assert!(body == bytes[65000..=201000]);
}

// Only synthetic data under TempDir. Exercise the same roots via both commands
// and the already-issued HTTP URL of an otherwise ordinary parent workspace.
async fn assert_private_roots(
    ws: &Workspace,
    state: hermes_agent_cn::state::AppState,
    dirs: &[&str],
) {
    use hermes_agent_cn::commands::tabular_preview::{read_tabular_preview, TabularInput};
    use hermes_agent_cn::preview_sandbox::workspace::{
        register_workspace_preview_root, WorkspaceRootInput,
    };
    use tauri::Manager;

    state.inner.lock().unwrap().preview_sandbox = Some(ws.server.handle().clone());
    let root = ws.root.path();
    let _core = session_fixture(&state, root, dirs).await;
    let app = tauri::test::mock_app();
    app.manage(state);
    let register = |path: &std::path::Path| {
        let index = dirs
            .iter()
            .position(|dir| root.join(dir) == path)
            .map_or(0, |i| i + 1);
        register_workspace_preview_root(
            app.handle().clone(),
            app.state(),
            WorkspaceRootInput {
                profile: "default".into(),
                session_id: format!("session-{index}"),
            },
        )
    };
    let read = |path: &std::path::Path, rel_path: String| {
        read_tabular_preview(
            app.state(),
            TabularInput {
                grant: if path == root {
                    ws.prefix.strip_prefix("/w/").unwrap().into()
                } else {
                    path.to_string_lossy().into_owned()
                },
                rel_path,
                max_rows: None,
            },
        )
    };
    let mut denied = Vec::new();
    for dir in dirs {
        let path = root.join(dir);
        fs::create_dir_all(&path).unwrap();
        for name in ["auth.json", "config.yaml", "state.db", "connection.json"] {
            fs::write(path.join(name), "a,b\n1,2\n").unwrap();
        }
        denied.push((
            register(&path).await.is_err(),
            read(&path, "auth.json".into()).await.is_err(),
        ));
    }
    assert_eq!(
        denied,
        vec![(true, true); dirs.len()],
        "registration/table for {dirs:?}"
    );
    fs::write(root.join("normal.csv"), "a,b\n1,2").unwrap();
    let parent = register(root).await.unwrap();
    assert!(parent.base_url.ends_with(&ws.prefix));
    assert!(read(root, "normal.csv".into()).await.is_ok());
    ws.get("normal.csv", 200).await;
    for dir in dirs {
        for name in ["auth.json", "config.yaml", "state.db", "connection.json"] {
            let relative = format!("{dir}/{name}");
            assert!(read(root, relative.clone()).await.is_err(), "{relative}");
            ws.get(&relative, 404).await;
        }
    }
}

#[tokio::test]
#[serial_test::serial]
async fn hermes_private_roots_and_aliases_are_denied_on_both_entry_points() {
    let ws = Workspace::new().await;
    let root = ws.root.path();
    fs::create_dir_all(root.join(".hermes")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join(".hermes"), root.join("alias")).unwrap();
    let names = [
        ".hermes",
        ".HERMES",
        ".hermes/profiles/default",
        #[cfg(unix)]
        "alias",
    ];
    assert_private_roots(&ws, hermes_agent_cn::state::AppState::new(), &names).await;
}

#[tokio::test]
#[serial_test::serial]
async fn hermes_custom_homes_and_desktop_runtime_are_denied_on_both_entry_points() {
    use hermes_agent_cn::process::runtime::RUNTIME_ROOT_ENV;
    struct Restore(Option<std::ffi::OsString>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(value) = self.0.take() {
                std::env::set_var(RUNTIME_ROOT_ENV, value);
            } else {
                std::env::remove_var(RUNTIME_ROOT_ENV);
            }
        }
    }

    let ws = Workspace::new().await;
    let root = ws.root.path();
    let _restore = Restore(std::env::var_os(RUNTIME_ROOT_ENV));
    std::env::set_var(RUNTIME_ROOT_ENV, root.join("runtime"));
    let state = hermes_agent_cn::state::AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home = root.join("custom").to_str().unwrap().into();
        inner.hermes_home_base = root.join("base").to_str().unwrap().into();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("runtime"), root.join("runtime-alias")).unwrap();
    let names = [
        "custom",
        "custom/child",
        "base",
        "base/child",
        "runtime",
        "runtime/child",
        #[cfg(unix)]
        "runtime-alias",
    ];
    assert_private_roots(&ws, state, &names).await;
}
