use super::*;
use crate::process::gateway_control::{GatewayEndpoint, NativeGatewayClient};
use crate::process::{lifecycle::LifecycleLock, runtime};
use crate::state::{BackendOwnership, DashboardHandle};
use pretty_assertions::assert_eq;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use wiremock::matchers::{header, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[derive(Clone, Copy, Debug, PartialEq)]
enum Reply {
    Ready,
    Unsupported,
    Stall,
    Standalone,
    NotServed,
    WrongPid,
    NoTicket,
    Unreadable,
    Superseded,
}

fn assert_state_unlocked(state: &AppState) {
    let inner = state
        .inner
        .try_lock()
        .expect("AppState held across gateway I/O");
    assert_eq!(inner.current_profile, "default");
    assert_eq!(inner.profile_generation, 0);
}

async fn restore(reply: Reply) {
    let tmp = TempDir::new().unwrap();
    let _env = EnvGuard(std::env::var_os(runtime::RUNTIME_ROOT_ENV));
    std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
    let base = runtime::hermes_home_dir();
    write(&base.join("config.yaml"), "model: test\n");
    let base = base.canonicalize().unwrap();
    if reply == Reply::Ready {
        for name in [
            "extra-secret",
            "extra-store/deep/token",
            "extra-shared",
            "extra-shared-wal",
        ] {
            write(&base.join(name), "fixture");
            fs::set_permissions(base.join(name), fs::Permissions::from_mode(0o644)).unwrap();
        }
        crate::ui_store::set_kv(
            &base.to_string_lossy(),
            crate::ui_store::UiStoreSetKvInput {
                key: "hermes.active-profile".into(),
                value: json!("work"),
                profile: None,
            },
        )
        .unwrap();
    }
    let zip = tmp.path().join("backup.zip");
    export_profile_backup_to_path(&base, "work", &zip).unwrap();
    if reply == Reply::Ready {
        // Simulate a v1 cache populated by a newer Core. The restore must
        // honor all three additions without needing the gateway to be online.
        let mut policy = serde_json::to_value(BackupDataContract::embedded()).unwrap();
        for (key, name) in [
            ("secret_files", "extra-secret"),
            ("credential_store_dirs", "extra-store"),
            ("installation_shared_files", "extra-shared"),
        ] {
            policy[key].as_array_mut().unwrap().push(json!(name));
        }
        fs::write(
            runtime::runtime_root().join("backup-contract.cache.json"),
            serde_json::to_vec(&policy).unwrap(),
        )
        .unwrap();
    }
    let target = base.join("profiles/restored-work");
    let socket = base.join("gateway.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600)).unwrap();
    let server = MockServer::start().await;
    let state = Arc::new(AppState::new());
    let identity = json!({
        "pid":std::process::id(), "hermes_home":base, "state":"ready",
        "profile_id":base, "instance_id":"owner", "runtime_protocol":1,
        "api_origin":server.uri(), "capabilities":["session-authority-v1"]
    });
    {
        let endpoint: GatewayEndpoint = serde_json::from_value(identity.clone()).unwrap();
        let mut handle = DashboardHandle::local_gateway(server.uri());
        handle.ownership = BackendOwnership::ManagedDetached;
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home_base = base.display().to_string();
        inner.hermes_home = inner.hermes_home_base.clone();
        inner.api_base_url = server.uri();
        inner.dashboard_handle = Some(handle);
        inner.native_gateway = Some(Arc::new(NativeGatewayClient::new(
            endpoint,
            None,
            vec![],
            vec![],
        )));
    }

    let read = matches!(reply, Reply::Ready | Reply::Unreadable | Reply::Superseded);
    let during_read = state.clone();
    Mock::given(method("GET"))
        .and(path("/api/config"))
        .and(query_param("profile", "restored-work"))
        .and(header("X-Hermes-Gateway-Ticket", "test-ticket"))
        .respond_with(move |_: &wiremock::Request| {
            assert_state_unlocked(&during_read);
            if reply == Reply::Superseded {
                during_read.inner.lock().unwrap().backend_generation += 1;
            }
            ResponseTemplate::new(if reply == Reply::Unreadable { 503 } else { 200 })
                .set_body_json(json!({"model":"test"}))
        })
        .expect(u64::from(read))
        .mount(&server)
        .await;

    let mut verbs = Vec::new();
    let control = async {
        let mut concurrent_lock = None;
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let mut stream = BufReader::new(stream);
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            let req: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(req["protocol"], 1);
            assert!(
                target.join("config.yaml").is_file(),
                "rescan before publication"
            );
            assert!(!active_profile_sticky_path(&base).exists());
            assert_state_unlocked(&state);
            if concurrent_lock.is_none() {
                // Acquire before answering and retain through the HTTP read. A
                // concurrent fork can briefly inherit the old fd until exec,
                // so use the real bounded acquisition rather than a single try.
                concurrent_lock = Some(
                    tokio::time::timeout(Duration::from_millis(500), LifecycleLock::acquire())
                        .await
                        .expect("lifecycle lock held across gateway I/O")
                        .unwrap(),
                );
            }
            let verb = req["verb"].as_str().unwrap();
            verbs.push(verb.to_owned());
            let mut response = json!({"protocol":1,"id":req["id"],"ok":true});
            response["result"] = match verb {
                "identify" => identity.clone(),
                "rescan-profiles" => match reply {
                    Reply::Stall => std::future::pending().await,
                    Reply::Unsupported => {
                        response["ok"] = json!(false);
                        json!(null)
                    }
                    Reply::Standalone => json!({"multiplex":false,"served_profiles":["default"]}),
                    Reply::NotServed => json!({"multiplex":true,"served_profiles":["default"]}),
                    Reply::WrongPid => {
                        json!({"pid":0,"multiplex":true,"served_profiles":["restored-work"]})
                    }
                    // Core omits pid on this verb, even on success.
                    _ => json!({"multiplex":true,"served_profiles":["default","restored-work"]}),
                },
                "session-ticket" => {
                    assert_eq!(req["params"]["profile_id"], json!(target));
                    assert_eq!(req["params"]["purpose"], "native-http");
                    response["ok"] = json!(reply != Reply::NoTicket);
                    json!({"profile_id":target,"instance_id":"owner","ticket":"test-ticket"})
                }
                _ => panic!("unexpected control verb: {verb}"),
            };
            stream
                .write_all(format!("{response}\n").as_bytes())
                .await
                .unwrap();
        }
    };
    let start = Instant::now();
    let result = tokio::select! {
        out = run_backup_import_profile(&state, None, || async { Ok(Some(zip)) }) => out.unwrap(),
        _ = control => unreachable!(),
        _ = tokio::time::sleep(Duration::from_secs(6)) => panic!("unbounded restore"),
    };
    let elapsed = start.elapsed();
    eprintln!(
        "{reply:?} {verbs:?} {elapsed:?} ok={} softSwitched={:?}",
        result.ok, result.soft_switched
    );
    let success = reply == Reply::Ready;
    assert_eq!(result.ok, success, "{:?}", result.error);
    assert_eq!(result.soft_switched, Some(success));
    assert_eq!(result.profile_generation, success.then_some(1));
    assert_eq!(result.target_profile_name.as_deref(), Some("restored-work"));
    assert!(target.join("config.yaml").is_file());
    let mut expected = vec!["identify", "rescan-profiles"];
    if read || reply == Reply::NoTicket {
        expected.push("session-ticket");
    }
    assert_eq!(verbs, expected);
    let inner = state.inner.lock().unwrap();
    assert!(!inner.dashboard_restart_in_flight);
    assert!(inner.native_gateway.is_some());
    if success {
        assert!(elapsed < Duration::from_secs(1));
        assert_eq!(inner.current_profile, "restored-work");
        assert_eq!(inner.profile_generation, 1);
        drop(inner);
        assert!(!target.join("extra-shared").exists());
        assert!(!target.join("extra-shared-wal").exists());
        for (rel, mode) in [
            ("extra-secret", 0o600),
            ("extra-store", 0o700),
            ("extra-store/deep", 0o700),
            ("extra-store/deep/token", 0o600),
        ] {
            assert_eq!(
                fs::metadata(target.join(rel)).unwrap().permissions().mode() & 0o777,
                mode,
                "{rel}"
            );
        }
        let ui = crate::ui_store::snapshot(&target.to_string_lossy()).unwrap();
        assert_eq!(
            ui.kv.get("hermes.active-profile"),
            Some(&json!("restored-work"))
        );
        assert_eq!(
            fs::read_to_string(active_profile_sticky_path(&base))
                .unwrap()
                .trim(),
            "restored-work"
        );
    } else {
        assert!(result
            .error
            .as_deref()
            .is_some_and(|msg| msg.contains("restored-work")));
        assert_eq!(inner.current_profile, "default");
        assert_eq!(inner.profile_generation, 0);
        assert!(!active_profile_sticky_path(&base).exists());
    }
}

#[tokio::test]
#[serial_test::serial]
async fn published_restore_rescans_then_reads_target_without_locks() {
    restore(Reply::Ready).await;
}

#[tokio::test]
#[serial_test::serial]
async fn unsupported_rescan_keeps_current_profile() {
    restore(Reply::Unsupported).await;
}

#[tokio::test]
#[serial_test::serial]
async fn stalled_rescan_keeps_current_profile() {
    restore(Reply::Stall).await;
}

#[tokio::test]
#[serial_test::serial]
async fn rescan_ack_alone_cannot_commit_a_switch() {
    for reply in [
        Reply::Standalone,
        Reply::NotServed,
        Reply::WrongPid,
        Reply::NoTicket,
        Reply::Unreadable,
        Reply::Superseded,
    ] {
        restore(reply).await;
    }
}
