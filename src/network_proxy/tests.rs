use super::*;
use crate::win_console::HideConsoleWindow;
use serde_json::json;
use std::process::Command;

#[test]
fn settings_codes_have_independent_localized_descriptions() {
    use pretty_assertions::assert_eq;
    let code = Config::parse(config("http", "localhost", 0)).err().unwrap();
    assert_eq!(code, "proxy_invalid_port");
    assert!(describe_error(code).contains("端口"));
    assert_eq!(
        describe_error("proxy_unknown"),
        "网络代理异常，请检查代理设置"
    );
}

fn config(scheme: &str, host: &str, port: u32) -> serde_json::Value {
    json!({"schemaVersion":1,"mode":"manual","manual":{
        "scheme":scheme,"host":host,"port":port,"credentialRef":null
    },"bypass":[]})
}

#[test]
fn reject_unsafe_drafts_without_echoing_values() {
    for host in ["alice:secret@example.org", "https://user:p@host", "a@b"] {
        assert_eq!(
            Config::parse(config("http", host, 80)).err(),
            Some("proxy_auth_unsupported")
        );
    }
    for host in [
        "",
        "not a host",
        "bad/name",
        "example.com:80",
        "[::1]:90",
        "https://example.com",
        "::1",
        "a?b",
        "host#frag",
        "foo\nbar",
        "x%40host",
        "host\\evil",
        "-bad",
        "127.1",
        "200.300.500.1",
        "a..b",
        "localhost\0",
    ] {
        assert!(Config::parse(config("http", host, 80)).is_err(), "{host:?}");
    }
    for (scheme, port) in [("ftp", 80), ("file", 80), ("http", 0), ("http", 65536)] {
        assert!(Config::parse(config(scheme, "example.org", port)).is_err());
    }
    let mut input = config("http", "test.example", 80);
    input["manual"]["credentialRef"] = json!("secret");
    assert_eq!(Config::parse(input).err(), Some("proxy_auth_unsupported"));
    for bypass in [
        "user@example.com",
        "https://a",
        "a\nb",
        "*",
        "10.0.0.1,other",
        "example.org:80",
    ] {
        let mut input = config("http", "test.example", 80);
        input["bypass"] = json!([bypass]);
        assert!(Config::parse(input).is_err());
    }
}

#[test]
fn normalized_endpoints_and_bypass() {
    for (scheme, host, port, expected) in [
        ("http", "127.0.0.1", 1, "http://127.0.0.1:1"),
        ("socks5", "[::1]", 65535, "socks5h://[::1]:65535"),
        ("https", "Proxy.Example.", 443, "https://proxy.example:443"),
    ] {
        let mut input = config(scheme, host, port);
        input["bypass"] = json!([".Test.Org", ".test.org", "office.example"]);
        let cfg = Config::parse(input).unwrap();
        assert_eq!(cfg.manual.url(), expected);
        assert_eq!(cfg.bypass, [".test.org", "office.example"]);
    }
}

#[test]
fn local_destinations_are_never_proxied() {
    let mut input = config("http", "example.org", 8080);
    input["bypass"] = json!([".test.org", "office.example"]);
    let routes = Routes::new(&Config::parse(input).unwrap(), &System::default()).unwrap();
    for host in [
        "localhost.",
        "A.Localhost",
        "127.0.0.1",
        "127.3.2.1",
        "[::1]",
        "[::ffff:127.1.0.3]",
        "[::]",
        "0.0.0.0",
        "[::ffff:0.0.0.0]",
        "10.0.0.2",
        "172.16.4.1",
        "192.168.0.1",
        "100.64.0.0",
        "100.64.0.1",
        "100.127.255.254",
        "[::ffff:100.64.1.2]",
        "[::ffff:100.127.255.254]",
        "[fd00::3]",
        "ollama.local",
        "host.docker.internal",
        "host.DOCKER.internal.",
        "host.containers.internal",
        "host.lima.internal",
        "model",
        "office.example",
        "sub.test.org",
        "test.org",
    ] {
        for scheme in ["http", "https"] {
            let url = url::Url::parse(&format!("{scheme}://{host}:11434/v1/models")).unwrap();
            assert!(routes.select(&url).is_none(), "{url}");
        }
    }
    for host in [
        "notlocalhost.org",
        "notlocalhost.test",
        "localhost.attacker.test",
        "othertest.org",
        "outside.example",
        "172.32.0.1",
        "128.0.0.1",
        "100.63.255.255",
        "100.128.0.0",
        "100.128.0.1",
        "[::ffff:100.63.255.255]",
        "[::ffff:100.128.0.1]",
        "notdocker.internal",
        "host.docker.internal.attacker.test",
    ] {
        assert!(
            routes
                .select(&url::Url::parse(&format!("http://{host}:11434/")).unwrap())
                .is_some(),
            "{host}"
        );
    }
}

#[test]
fn gateway_snapshot_only_applies_to_child() {
    let mut cfg = Config::parse(config("socks5", "[::1]", 1080)).unwrap();
    cfg.bypass = vec!["model.example".into()];
    let mut sys = System::default();
    sys.bypass = vec!["EXAMPLE.org".into(), "example.org".into()];
    let make = |cfg: &Config| {
        let mut cmd = Command::new("unused");
        cmd.hide_console_window();
        cmd.env("ALL_PROXY", "old")
            .env("all_proxy", "old")
            .env("DDGS_PROXY", "other")
            .env("no_proxy", "example.org,office.lan");
        gateway::apply(&mut cmd, cfg, 17, &sys, &[]);
        cmd.get_envs()
            .map(|(k, v)| {
                (
                    if cfg!(windows) {
                        k.to_string_lossy().to_ascii_uppercase()
                    } else {
                        k.to_string_lossy().into_owned()
                    },
                    v.map(|s| s.to_string_lossy().to_string()),
                )
            })
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    let env = make(&cfg);
    assert_eq!(env["HERMES_MANAGED_PROXY_MODE"].as_deref(), Some("manual"));
    assert_eq!(env["HERMES_MANAGED_PROXY_VERSION"].as_deref(), Some("17"));
    for key in ["HTTP_PROXY", "HTTPS_PROXY", "HERMES_MANAGED_PROXY_URL"] {
        assert_eq!(env[key].as_deref(), Some("socks5h://[::1]:1080"));
    }
    assert_eq!(env["ALL_PROXY"], None);
    let no = env["NO_PROXY"].as_ref().unwrap();
    for host in [
        "localhost",
        "127.0.0.1",
        "::1",
        "100.64.0.0/10",
        ".docker.internal",
        ".containers.internal",
        ".lima.internal",
        "model.example",
        "office.lan",
        "example.org",
    ] {
        assert_eq!(no.split(',').filter(|v| *v == host).count(), 1);
    }
    #[cfg(unix)]
    {
        assert_eq!(env["no_proxy"], env["NO_PROXY"]);
        assert_eq!(env["https_proxy"], env["HTTPS_PROXY"]);
        assert_eq!(env["http_proxy"], env["HTTP_PROXY"]);
        assert_eq!(env["all_proxy"], None);
    }
    cfg.mode = Mode::Direct;
    let env = make(&cfg);
    for key in [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "DDGS_PROXY",
        "PRIMP_PROXY",
        "WS_PROXY",
        "WSS_PROXY",
        "SOCKS_PROXY",
        "HERMES_MANAGED_PROXY_URL",
    ] {
        assert_eq!(env[key], None);
    }
    assert_eq!(env["NO_PROXY"].as_deref(), Some("*"));
    cfg.mode = Mode::System;
    let env = make(&cfg);
    assert_eq!(env["ALL_PROXY"].as_deref(), Some("old"));
    assert_eq!(env["DDGS_PROXY"].as_deref(), Some("other"));
    assert!(!env.contains_key("HTTP_PROXY"));
    assert_eq!(env["HERMES_MANAGED_PROXY_URL"], None);
}

#[test]
fn saved_generation_does_not_claim_old_gateway() {
    assert!(!gateway::restart_required(false, true, Some(1), 2));
    assert!(!gateway::restart_required(true, false, None, 2));
    assert!(gateway::restart_required(true, true, None, 2));
    assert!(gateway::restart_required(true, true, Some(1), 2));
    assert!(!gateway::restart_required(true, true, Some(2), 2));
}

#[tokio::test]
#[serial_test::serial]
async fn saved_generation_swaps_clients_without_retargeting_in_flight_requests() {
    use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};
    let root = tempfile::tempdir().unwrap();
    let store = Store::default();
    let prefs = root.path().join("network-proxy.json");
    let other = root.path().join("other.json");
    let one = MockServer::start().await;
    let two = MockServer::start().await;
    let local = MockServer::start().await;
    for (listener, body) in [(&one, "old"), (&two, "new"), (&local, "direct")] {
        Mock::given(path("/fetch"))
            .respond_with(ResponseTemplate::new(200).set_body_string(body))
            .expect(1)
            .mount(listener)
            .await;
    }
    let manual = |server: &MockServer| {
        Config::parse(config("http", "127.0.0.1", server.address().port().into())).unwrap()
    };
    let first = store.publish(prefs.clone(), manual(&one), 2).unwrap();
    let request = first.clients.external.get("http://provider.invalid/fetch");
    let next = store.publish(prefs.clone(), manual(&two), 3).unwrap();
    assert_eq!(request.send().await.unwrap().text().await.unwrap(), "old");
    assert_eq!(
        next.clients
            .external
            .get("http://provider.invalid/fetch")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        "new"
    );
    assert_eq!(
        next.clients
            .external
            .get(format!("{}/fetch", local.uri()))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        "direct"
    );
    assert_eq!(store.read(other).unwrap().version, 1);
    let reopened = store.read(prefs.clone()).unwrap();
    assert_eq!(reopened.version, 3);
    assert_eq!(reopened.config.manual.url(), two.uri());
    let blocked = root.path().join("directory");
    std::fs::create_dir(&blocked).unwrap();
    assert!(store.publish(blocked, Config::default(), 4).is_err());
    assert!(Arc::ptr_eq(&reopened, &store.read(prefs).unwrap()));
}

#[test]
fn explicit_system_routing_and_exception_lists_are_protocol_specific() {
    let mut system = System::default();
    system.http = Some(url::Url::parse("http://user:secret@proxy.invalid:3128").unwrap());
    system.https = Some(url::Url::parse("https://another.invalid:443").unwrap());
    system.bypass = vec![".intranet.test".into(), "203.0.113.0/24".into()];
    let mut cfg = Config::default();
    let routes = Routes::new(&cfg, &system).unwrap();
    let route = |input: &str| routes.select(&url::Url::parse(input).unwrap());
    assert_eq!(
        route("http://example.org").unwrap().host_str(),
        Some("proxy.invalid")
    );
    assert_eq!(
        route("https://example.org").unwrap().host_str(),
        Some("another.invalid")
    );
    assert!(route("https://a.intranet.test").is_none());
    assert!(route("https://203.0.113.77").is_none());
    let summary = serde_json::to_value(system.summary()).unwrap();
    assert_eq!(summary["pacOrComplex"], true);
    assert!(summary["scheme"].is_null());
    assert!(!summary.to_string().contains("secret"));
    assert!(!summary.to_string().contains("invalid"));
    cfg.mode = Mode::Direct;
    assert!(Routes::new(&cfg, &system)
        .unwrap()
        .select(&url::Url::parse("https://example.org").unwrap())
        .is_none());
}

#[test]
fn gateway_star_is_exclusive_and_raw_values_never_enter_the_snapshot() {
    let cfg = Config::parse(config("http", "localhost", 9000)).unwrap();
    let mut cmd = Command::new("unused");
    cmd.hide_console_window();
    cmd.env("no_proxy", "other.example,private:user@secret")
        .env("NO_PROXY", "*,example.invalid");
    gateway::apply(&mut cmd, &cfg, 42, &System::default(), &[]);
    for (key, value) in cmd.get_envs() {
        if key.eq_ignore_ascii_case("NO_PROXY") || key == "HERMES_MANAGED_PROXY_BYPASS" {
            #[cfg(unix)]
            assert_eq!(value.unwrap(), "*");
            assert!(!value.unwrap().to_string_lossy().contains("secret"));
        }
    }
}

// Seed the pool as it was before a proxy was enabled. Only this isolated
// child sees the new system settings, and only loopback receives traffic.
#[tokio::test]
#[serial_test::serial]
async fn system_status_and_explicit_refresh_follow_runtime_changes() {
    use crate::{commands::proxy, state::AppState};
    use tauri::Manager;
    use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};

    let marker = "HERMES_TEST_PROXY_REFRESH";
    if std::env::var_os(marker).is_none() {
        let root = tempfile::tempdir().unwrap();
        let server = MockServer::start().await;
        Mock::given(path("/refreshed"))
            .respond_with(ResponseTemplate::new(204))
            .mount(&server)
            .await;
        let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
        cmd.hide_console_window();
        cmd.args([
            "--exact",
            "network_proxy::tests::system_status_and_explicit_refresh_follow_runtime_changes",
            "--nocapture",
        ])
        .env(marker, "1")
        .env(runtime::RUNTIME_ROOT_ENV, root.path())
        .env_remove("REQUEST_METHOD")
        .env_remove("NO_PROXY")
        .env_remove("no_proxy")
        .env("HTTP_PROXY", server.uri())
        .env("HTTPS_PROXY", server.uri());
        assert!(cmd.status().await.unwrap().success());
        assert_eq!(server.received_requests().await.unwrap().len(), 2);
        return;
    }

    let app = tauri::test::mock_app();
    app.manage(AppState::new());
    app.manage(NetworkProxyState::default());
    let prefs = settings_path(&runtime::hermes_home_dir());
    let config = Config::default();
    let system = System::default();
    let stale = Arc::new(Snapshot {
        path: prefs.clone(),
        clients: Clients::new(&Routes::new(&config, &system).unwrap()).unwrap(),
        config: config.clone(),
        version: 1,
        system,
    });
    let seed = || *STORE.0.write().unwrap() = Some(stale.clone());
    seed();
    let status = serde_json::to_value(proxy::proxy_get_status(app.state()).await.unwrap()).unwrap();
    assert!(Arc::ptr_eq(&STORE.read(prefs.clone()).unwrap(), &stale));
    let live = System::read();
    assert_eq!(
        status["system"],
        serde_json::to_value(live.summary()).unwrap()
    );
    assert!(!prefs.exists());
    let target = url::Url::parse("http://provider.invalid/refreshed").unwrap();
    for reset in [false, true] {
        seed();
        if reset {
            proxy::proxy_reset_to_system(app.state(), app.state(), None)
                .await
                .unwrap();
        } else {
            proxy::proxy_save_config(
                app.state(),
                app.state(),
                serde_json::to_value(&config).unwrap(),
                None,
            )
            .await
            .unwrap();
        }
        let active = STORE.read(prefs.clone()).unwrap();
        assert_eq!(active.version, stale.version + 1);
        assert!(active.system == live);
        let routes = Routes::new(&active.config, &active.system).unwrap();
        assert!(routes.select(&target).is_some());
        assert_eq!(
            active
                .clients
                .external
                .get(target.clone())
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        // An unchanged system should keep both the pool and the version.
        proxy::proxy_reset_to_system(app.state(), app.state(), None)
            .await
            .unwrap();
        assert!(Arc::ptr_eq(&active, &STORE.read(prefs.clone()).unwrap()));
    }
}
