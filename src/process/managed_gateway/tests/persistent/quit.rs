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

fn install_managed_image() {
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
}

#[tokio::test]
#[serial]
async fn full_quit_escalates_only_the_verified_tree_if_drain_stalls() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let home = runtime::hermes_home_dir();
    fs::write(home.join("hang-after-ack"), "").unwrap();
    install_managed_image();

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

fn remote_state() -> AppState {
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = crate::connection::ConnectionMode::Remote;
        inner.dashboard_handle = Some(DashboardHandle::remote(
            "https://remote.invalid".into(),
            "test".into(),
        ));
    }
    state
}

#[tokio::test]
#[serial]
async fn full_quit_uncached_waits_through_draining_and_listener_close() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.unwrap();
    let state = remote_state();
    // Core unlinks its socket before it finishes closing the session DB.
    lifecycle::checked_request(&meta, "pause-for-update", json!({"force":false}))
        .await
        .unwrap();
    let before = Instant::now();
    crate::background::finish_full_quit(&state, || {
        assert!(
            meta.peer.exited(),
            "exited after {:?} with PID {} still draining",
            before.elapsed(),
            meta.peer.pid
        );
        std::net::TcpListener::bind(live.handle.api_base_url.trim_start_matches("http://"))
            .unwrap();
    })
    .await;
    assert_eq!(
        fs::read_to_string(meta.gateway_home.join("calls"))
            .unwrap()
            .matches("pause-for-update")
            .count(),
        1
    );
}

#[tokio::test]
#[serial]
async fn full_quit_uncached_retries_a_transient_control_eof() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.unwrap();
    fs::write(meta.gateway_home.join("eof-once"), "").unwrap();
    crate::background::finish_full_quit(&remote_state(), || {}).await;
    assert!(
        meta.peer.exited(),
        "first control EOF abandoned PID {}",
        meta.peer.pid
    );
    assert!(fs::read_to_string(meta.gateway_home.join("calls"))
        .unwrap()
        .contains("pause-for-update false"));
}

#[tokio::test]
#[serial]
async fn full_quit_uncached_reaps_a_verified_owner_with_a_lost_listener() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    install_managed_image();
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.unwrap();
    fs::remove_file(meta.gateway_home.join("gateway.sock")).unwrap();
    let before = Instant::now();
    tokio::time::timeout(
        Duration::from_secs(7),
        crate::background::finish_full_quit(&remote_state(), || {}),
    )
    .await
    .unwrap();
    assert!(
        meta.peer.exited(),
        "lost listener abandoned PID {} after {:?}",
        meta.peer.pid,
        before.elapsed()
    );
    assert!(before.elapsed() >= Duration::from_secs(3));
    LifecycleLock::acquire()
        .await
        .unwrap()
        .confirm_stopped()
        .await
        .unwrap();
}

#[tokio::test]
#[serial]
async fn full_quit_uncached_never_escalates_an_external_image_or_mismatched_instance() {
    for wrong_instance in [false, true] {
        let fixture = Fixture::new("http://127.0.0.1:0");
        let _reset = QuitReset;
        if wrong_instance {
            install_managed_image();
        }
        let live = ensure_managed_backend().await.unwrap();
        let meta = live.handle.managed_gateway.unwrap();
        if wrong_instance {
            // Same OS peer and installed image, but the control reply
            // disagrees with the launch record even while starting.
            let proof = Provenance::current("other-instance".into(), meta.peer.clone()).unwrap();
            lifecycle::write_record(
                &meta.host_state_dir.join("managed-gateway-owner.json"),
                &proof,
            )
            .unwrap();
            fs::write(meta.gateway_home.join("starting"), "").unwrap();
        } else {
            assert!(meta
                .peer
                .verify_inside(&runtime::runtime_root().join("versions"))
                .is_err());
            fs::remove_file(meta.gateway_home.join("gateway.sock")).unwrap();
        }
        crate::background::finish_full_quit(&remote_state(), || {}).await;
        assert!(meta.peer.verify(), "stopped an unverified gateway");
        assert!(!fs::read_to_string(meta.gateway_home.join("calls"))
            .unwrap()
            .contains("pause-for-update"));
        drop(fixture);
        assert!(meta.peer.wait(Duration::from_secs(2)));
    }
}

#[tokio::test]
#[serial]
async fn full_quit_uncached_discovery_and_drain_share_one_deadline() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    install_managed_image();
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.unwrap();
    let home = &meta.gateway_home;
    fs::write(home.join("starting"), "").unwrap();
    fs::write(home.join("hang-after-ack"), "").unwrap();
    let state = remote_state();
    // The gateway becomes ready after 2.5s but never exits after its ACK.
    // A fresh 4s drain budget here would exceed the test deadline.
    let before = Instant::now();
    tokio::time::timeout(Duration::from_secs(6), async {
        tokio::join!(crate::background::finish_full_quit(&state, || {}), async {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            fs::remove_file(home.join("starting")).unwrap();
        });
    })
    .await
    .expect("the cooperative budget restarted after discovery");
    assert!(meta.peer.exited());
    assert!(before.elapsed() >= Duration::from_secs(3));
    assert!(fs::read_to_string(home.join("calls"))
        .unwrap()
        .contains("pause-for-update false"));
}

#[tokio::test]
#[serial]
async fn full_quit_uncached_does_not_follow_a_replaced_launch_record() {
    let fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    install_managed_image();
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.unwrap();
    fs::remove_file(meta.gateway_home.join("gateway.sock")).unwrap();
    let state = remote_state();
    let proof = Provenance::current("replacement".into(), meta.peer.clone()).unwrap();
    tokio::join!(crate::background::finish_full_quit(&state, || {}), async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        lifecycle::write_record(
            &meta.host_state_dir.join("managed-gateway-owner.json"),
            &proof,
        )
        .unwrap();
    });
    assert!(meta.peer.verify());
    drop(fixture);
    assert!(meta.peer.wait(Duration::from_secs(2)));
}

#[tokio::test]
#[serial]
async fn full_quit_uncached_recovers_from_a_stale_cached_generation() {
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let old = ensure_managed_backend().await.unwrap();
    {
        let lock = LifecycleLock::acquire().await.unwrap();
        lifecycle::drain(&lock, old.handle.managed_gateway.as_ref().unwrap(), None)
            .await
            .unwrap();
    }
    let new = ensure_managed_backend().await.unwrap();
    let meta = new.handle.managed_gateway.unwrap();
    let state = AppState::new();
    state.inner.lock().unwrap().dashboard_handle = Some(old.handle);
    crate::background::finish_full_quit(&state, || {}).await;
    assert!(meta.peer.exited(), "stale cache hid PID {}", meta.peer.pid);
}

#[tokio::test]
#[serial]
async fn full_quit_waits_for_a_late_gateway_unlock_only_during_final_confirmation() {
    let _fixture = Fixture::new("unused");
    let env = LaunchEnv::acquire().unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    // Model the last reference to gateway.lock outliving the peer and socket.
    let tail = fs::File::create(lock.home.join("gateway.lock")).unwrap();
    fs2::FileExt::lock_exclusive(&tail).unwrap();
    let locator = lock.host.join("isolated-gateway-home.json");
    fs::write(&locator, "{}").unwrap();
    let fast = Duration::from_millis(150);
    assert!(tokio::time::timeout(fast, lock.confirm_stopped())
        .await
        .expect("ordinary confirmation must still fail immediately")
        .is_err());
    let quit = lifecycle::drain_for_quit(&lock, &env, None);
    tokio::pin!(quit);
    assert!(
        tokio::time::timeout(fast, &mut quit).await.is_err(),
        "full quit abandoned cleanup before the last file reference closed"
    );
    assert!(locator.exists());
    drop(tail);
    tokio::time::timeout(Duration::from_secs(2), quit)
        .await
        .unwrap()
        .unwrap();
    assert!(!locator.exists());
}

#[tokio::test]
#[serial]
async fn full_quit_bounds_a_persistent_gateway_lock_and_preserves_the_locator() {
    let _fixture = Fixture::new("unused");
    let env = LaunchEnv::acquire().unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    let held = fs::File::create(lock.home.join("gateway.lock")).unwrap();
    fs2::FileExt::lock_exclusive(&held).unwrap();
    let locator = lock.host.join("isolated-gateway-home.json");
    fs::write(&locator, "{}").unwrap();
    let result = tokio::time::timeout(
        Duration::from_millis(1500),
        lifecycle::drain_for_quit(&lock, &env, None),
    )
    .await
    .expect("full quit waited indefinitely for gateway.lock");
    assert!(matches!(result, Err(AppError::RuntimeUnavailable(_))));
    assert!(locator.exists());
}

#[tokio::test]
#[serial]
async fn full_quit_rechecks_the_owner_when_a_late_lock_is_released() {
    let _fixture = Fixture::new("unused");
    let env = LaunchEnv::acquire().unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    let held = fs::File::create(lock.home.join("gateway.lock")).unwrap();
    fs2::FileExt::lock_exclusive(&held).unwrap();
    let quit = lifecycle::drain_for_quit(&lock, &env, None);
    tokio::pin!(quit);
    assert!(tokio::time::timeout(Duration::from_millis(100), &mut quit)
        .await
        .is_err());
    // The replacement has a launch record but has not bound a socket yet.
    let peer = Peer::read(std::process::id()).unwrap();
    let new = Provenance::current("replacement".into(), peer).unwrap();
    lifecycle::write_record(&lock.owner_path(), &new).unwrap();
    drop(held);
    let result = tokio::time::timeout(Duration::from_millis(350), quit)
        .await
        .expect("a new owner must stop the retry immediately");
    assert!(matches!(result, Err(AppError::RuntimeUnavailable(_))));
}

#[tokio::test]
#[serial]
async fn full_quit_draining_reclaims_the_owned_kanban_worker() {
    use crate::win_console::HideConsoleWindow;
    let _fixture = Fixture::new("http://127.0.0.1:0");
    let _reset = QuitReset;
    let live = ensure_managed_backend().await.unwrap();
    let home = runtime::hermes_home_dir();
    // This shell blocks on stdin outside the gateway process group. Closing
    // the test's pipe also releases it if the assertion fails.
    let mut worker = Command::new("/bin/sh")
        .hide_console_window()
        .args([
            "-c",
            "read -r line",
            "worker",
            "-m",
            "hermes_cli.kanban_worker_client",
        ])
        .env("HERMES_DESKTOP_MANAGED", "1")
        .env("HERMES_HOME", &home)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let state = AppState::new();
    state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
    crate::background::finish_full_quit(&state, || {}).await;
    let stopped = process_util::wait_for_pid_exit(worker.id(), Duration::from_secs(1));
    drop(worker.stdin.take());
    worker.wait().unwrap();
    assert!(stopped, "committed drain left the Kanban worker behind");
}
