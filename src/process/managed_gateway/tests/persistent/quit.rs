use super::*;

struct QuitReset;

impl Drop for QuitReset {
    fn drop(&mut self) {
        process_util::reset_app_exiting_for_tests();
        crate::background::reset_explicit_quit_for_tests();
    }
}

#[tokio::test]
#[serial]
async fn full_quit_reaps_the_gateway_and_releases_its_port_before_exit() {
    use crate::background::{finish_full_quit, should_confirm_quit};
    use std::net::{SocketAddr, TcpListener};

    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.clone().unwrap();
    let addr: SocketAddr = live
        .handle
        .api_base_url
        .strip_prefix("http://")
        .unwrap()
        .parse()
        .unwrap();
    let state = AppState::new();
    state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
    assert!(meta.peer.verify());
    assert!(TcpListener::bind(addr).is_err());
    assert!(!should_confirm_quit(false, 1, 1, true));
    let desired = crate::desktop_control::read().managed_runtime_desired_state;

    let exits = std::sync::atomic::AtomicUsize::new(0);
    let exit = || {
        exits.fetch_add(1, Ordering::SeqCst);
        state.detach_for_exit();
        assert!(
            meta.peer.exited(),
            "full quit left gateway {} on {addr}",
            meta.peer.pid
        );
        TcpListener::bind(addr).expect("gateway port was not released");
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            finish_full_quit(&state, exit),
            finish_full_quit(&state, exit)
        );
        finish_full_quit(&state, exit).await;
    })
    .await
    .expect("concurrent full quit hung");
    assert_eq!(exits.load(Ordering::SeqCst), 1);
    let calls = fs::read_to_string(meta.gateway_home.join("calls")).unwrap();
    assert_eq!(calls.matches("pause-for-update false").count(), 1);
    assert!(!calls.contains("pause-for-update true"));
    assert!(!calls.contains("cancel-update-pause"));
    assert!(state.inner.lock().unwrap().dashboard_handle.is_none());
    assert_eq!(
        crate::desktop_control::read().managed_runtime_desired_state,
        desired
    );
    assert!(
        ensure_managed_backend().await.is_err(),
        "respawn during quit"
    );
    assert!(LifecycleLock::acquire()
        .await
        .unwrap()
        .confirm_stopped()
        .await
        .is_ok());
}

#[tokio::test]
#[serial]
async fn full_quit_leaves_an_unrecorded_gateway_alone() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.clone().unwrap();
    let path = meta.host_state_dir.join("managed-gateway-owner.json");
    fs::remove_file(path).unwrap();
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = crate::connection::ConnectionMode::Local;
        inner.dashboard_handle = Some(crate::state::DashboardHandle::local_gateway(
            live.handle.api_base_url,
        ));
    }
    crate::background::finish_full_quit(&state, || state.detach_for_exit()).await;
    assert!(meta.peer.verify());
    assert!(!fs::read_to_string(meta.gateway_home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    assert!(!meta
        .gateway_home
        .join(PLANNED_STOP_MARKER_FILENAME)
        .exists());
    process_util::reset_app_exiting_for_tests();
    let lock = LifecycleLock::acquire().await.unwrap();
    lifecycle::drain(&lock, &meta, None).await.unwrap();
}

#[tokio::test]
#[serial]
async fn full_quit_stops_a_busy_detached_owner_and_preserves_the_remote_connection_target() {
    let (origin, requests) = crate::kanban_exit::tests::fake_dashboard(|_| {
        (
            200,
            json!({"frozen":true,"drained":true,"in_flight":0}).to_string(),
        )
    });
    let _fixture = Fixture::new(&origin);
    let _reset = QuitReset;
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.unwrap();
    fs::write(meta.gateway_home.join("busy"), "").unwrap();
    let owned_root = runtime::runtime_root();

    // Simulate switching the UI to a live, independently managed remote
    // gateway. The old local Core is now known only by its launch record.
    let _other = Fixture::new("http://127.0.0.1:0");
    let other = ensure_managed_backend().await.unwrap();
    let foreign = other.handle.managed_gateway.unwrap();
    let remote_root = runtime::runtime_root();
    std::env::set_var(runtime::RUNTIME_ROOT_ENV, owned_root);
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = crate::connection::ConnectionMode::Remote;
        inner.dashboard_handle = Some(crate::state::DashboardHandle::remote(
            other.handle.api_base_url,
            "test".into(),
        ));
    }
    crate::background::finish_full_quit(&state, || state.detach_for_exit()).await;
    assert!(meta.peer.exited());
    let calls = fs::read_to_string(meta.gateway_home.join("calls")).unwrap();
    assert!(calls.contains("pause-for-update false"));
    assert!(calls.contains("pause-for-update true"));
    assert!(requests
        .lock()
        .unwrap()
        .iter()
        .any(|line| line.contains("dispatch/freeze")));
    assert!(foreign.peer.verify());
    assert!(!fs::read_to_string(foreign.gateway_home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    process_util::reset_app_exiting_for_tests();
    std::env::set_var(runtime::RUNTIME_ROOT_ENV, remote_root);
    let lock = LifecycleLock::acquire().await.unwrap();
    lifecycle::drain(&lock, &foreign, None).await.unwrap();
}

#[tokio::test]
#[serial]
async fn full_quit_with_a_mismatched_instance_never_pauses_a_live_peer() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.clone().unwrap();
    let state = AppState::new();
    state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
    let proof = Provenance::current("different-instance".into(), meta.peer.clone()).unwrap();
    lifecycle::write_record(
        &meta.host_state_dir.join("managed-gateway-owner.json"),
        &proof,
    )
    .unwrap();
    crate::background::finish_full_quit(&state, || state.detach_for_exit()).await;
    assert!(meta.peer.verify());
    assert!(!fs::read_to_string(meta.gateway_home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    process_util::reset_app_exiting_for_tests();
    let lock = LifecycleLock::acquire().await.unwrap();
    lifecycle::drain(&lock, &meta, None).await.unwrap();
}

#[tokio::test]
#[serial]
async fn full_quit_during_startup_reaps_the_unpublished_child() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let state = AppState::new();
    let home = runtime::hermes_home_dir();
    fs::write(home.join("delay-bind"), "").unwrap();
    tokio::time::timeout(Duration::from_secs(6), async {
        let (launched, ()) = tokio::join!(ensure_managed_backend(), async {
            let path = home.join("pending-pid");
            let pid = loop {
                if let Some(pid) = fs::read_to_string(&path).ok().and_then(|s| s.parse().ok()) {
                    break pid;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            };
            let peer = Peer::read(pid).unwrap();
            crate::background::finish_full_quit(&state, || {
                assert!(peer.exited());
                state.detach_for_exit();
            })
            .await;
        });
        assert!(launched.is_err());
    })
    .await
    .expect("full quit waited for gateway readiness");
}

#[tokio::test]
#[serial]
async fn full_quit_escalates_only_the_verified_tree_if_drain_stalls() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let home = runtime::hermes_home_dir();
    fs::write(home.join("hang-after-ack"), "").unwrap();
    // An external venv interpreter must never qualify for tree termination.
    // Make this fixture a real image under this installation's versions/.
    let cli = runtime::runtime_root().join("versions/test/hermes");
    let exe = std::env::current_exe().unwrap();
    let image = cli.with_file_name("test-core");
    fs::copy(&exe, &image).unwrap();
    let script = fs::read_to_string(&cli)
        .unwrap()
        .replace(exe.to_str().unwrap(), image.to_str().unwrap());
    fs::write(&cli, script).unwrap();

    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.clone().unwrap();
    let state = AppState::new();
    state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
    let before = Instant::now();
    tokio::time::timeout(
        Duration::from_secs(7),
        crate::background::finish_full_quit(&state, || state.detach_for_exit()),
    )
    .await
    .unwrap();
    assert!(meta.peer.exited());
    assert!(before.elapsed() >= Duration::from_secs(3));
    let pid = fs::read_to_string(home.join("worker-pid"))
        .unwrap()
        .parse()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while !process_util::pid_has_exited(pid) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("gateway worker survived tree termination");
}
