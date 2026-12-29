use super::*;
use crate::commands::connection::apply_managed_with;
use tauri::{
    test::{mock_builder, mock_context, noop_assets},
    Manager,
};

fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
    mock_builder()
        .manage(AppState::new())
        .build(mock_context(noop_assets()))
        .unwrap()
}

#[tokio::test]
#[serial]
async fn rollback_rejects_machine_policy_lost_during_smoke_before_drain() {
    let f = Fixture::new();
    let current = install(&f, URL);
    let app = mock_app();
    let state = app.state::<AppState>();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home_base = f.base.to_string_lossy().into_owned();
        inner.hermes_home = inner.hermes_home_base.clone();
    }
    let version = "1.0.3-cn.15";
    let target = runtime::runtime_root()
        .join("versions")
        .join(version)
        .join("hermes-agent-cn-runtime");
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    let smoke = r#"if [ "$*" = "gateway --help" ]; then
echo "$HERMES_MANAGED_DIR" > "$0.smoke"
while [ -f "$0.pause" ]; do sleep 0.02; done
exit 0
fi"#;
    let script = fs::read_to_string(&current)
        .unwrap()
        .replace(r#"[ "$*" = "gateway --help" ] && exit 0"#, smoke);
    fs::write(&target, script).unwrap();
    fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
    let mut record = runtime::read_current_record().unwrap();
    record.previous_runtime_version = Some(version.into());
    assert!(runtime::publish_record(record).ok);
    let machine = f.base.join("machine");
    fs::create_dir(&machine).unwrap();
    managed_env::TEST_MACHINE_DIR
        .scope(machine.clone(), async {
            let backend = managed_gateway::ensure_managed_backend().await.unwrap();
            let old = backend
                .handle
                .managed_gateway
                .as_ref()
                .unwrap()
                .peer
                .clone();
            state.inner.lock().unwrap().dashboard_handle = Some(backend.handle);
            fs::write(target.with_extension("pause"), "").unwrap();
            let mut rollback = Box::pin(runtime_manager::runtime_rollback(app.state()));
            let observed = target.with_extension("smoke");
            at_barrier(&mut rollback, &observed).await;
            assert!(replace_managed_policy_dir(None).is_err());
            fs::rename(&machine, f.base.join("hidden")).unwrap();
            fs::remove_file(target.with_extension("pause")).unwrap();
            let result = rollback.await;
            fs::rename(f.base.join("hidden"), &machine).unwrap();
            let preserved = old.verify() && state.inner.lock().unwrap().backend_generation == 0;
            stop_managed_gateway_for_recovery(&state, None, true)
                .await
                .unwrap();
            assert_eq!(
                fs::read_to_string(observed).unwrap().trim(),
                machine.to_str().unwrap()
            );
            assert!(!result.is_ok_and(|r| r.ok) && preserved);
            assert!(!target.with_extension("probes").exists());
            assert_eq!(
                runtime::read_current_record().unwrap().executable_path,
                current.to_string_lossy()
            );
        })
        .await;
}

#[tokio::test]
#[serial]
async fn rejected_boot_reaps_the_unpublished_child() {
    let f = Fixture::new();
    install(&f, URL);
    restart::detach_dashboard(&f.state).unwrap();
    let boot = crate::bootstrap::acquire_or_attach(None, false, || async { Ok(()) })
        .await
        .unwrap();
    let peer = boot.handle.managed_gateway.as_ref().unwrap().peer.clone();
    fs::rename(&f.first, f.base.join("moved")).unwrap();
    fs::create_dir(&f.first).unwrap();
    let rejected = crate::bootstrap::publish_managed_boot(&f.state, boot).await;
    let exited = peer.exited();
    let unpublished = f.state.inner.lock().unwrap().dashboard_handle.is_none();
    f.stop(true).await.unwrap();
    assert!(rejected.is_err() && unpublished && exited);
}

#[tokio::test]
#[serial]
async fn corrupt_control_blocks_ordinary_paths_until_explicit_recovery() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let path = desktop_control::control_path();
    desktop_control::confirm_recovery_stop(true).unwrap();
    fs::write(&path, "{").unwrap();
    assert!(matches!(
        desktop_control::initialize(),
        Err(AppError::FileError(_))
    ));
    assert!(runtime_manager::restart_dashboard(&f.state).await.is_err());
    assert!(desktop_control::require_explicit_switch_allowed().is_err());
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "{");
    assert!(!cli.with_extension("probes").exists());
    assert!(!f.base.join("launcher").exists());
    f.stop(true).await.unwrap();
    f.assert_stopped(1);
    fs::write(path, "{").unwrap();
    f.relaunch().await.unwrap();
    assert_eq!(
        desktop_control::read().managed_runtime_desired_state,
        ManagedRuntimeDesiredState::Running
    );
    f.stop(true).await.unwrap();
}

pub(super) async fn assert_views(
    app: &tauri::App<tauri::test::MockRuntime>,
    expected: &str,
    running: bool,
) {
    let control = runtime_manager::get_desktop_control_state(app.state()).unwrap();
    let config = crate::commands::gateway::get_runtime_config(app.state()).unwrap();
    let info = runtime_manager::runtime_info(app.state()).await.unwrap();
    assert_eq!(control.running, running);
    assert_eq!(control.lifecycle_state, expected);
    assert_eq!(config.managed_runtime_lifecycle_state, expected);
    assert_eq!(info.managed_runtime_lifecycle_state, expected);
    if expected == "error" {
        assert!(!control.ok && control.error.is_some() && info.last_error.is_some());
        assert!(config.managed_runtime_error.is_some());
    }
}

#[tokio::test]
#[serial]
async fn all_views_report_error_without_proof_of_exit_or_valid_control() {
    let _f = Fixture::new();
    let app = mock_app();
    desktop_control::begin_recovery().unwrap();
    assert_views(&app, "error", false).await;
    fs::write(desktop_control::control_path(), "{").unwrap();
    assert_views(&app, "error", false).await;
}

#[tokio::test]
#[serial]
async fn dropped_force_drain_notifies_only_after_worker_unlocks() {
    let f = Fixture::new();
    let server = MockServer::start().await;
    let owner = start_busy(&f, &server).await;
    Mock::given(path("/api/plugins/kanban/dispatch/freeze"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_delay(Duration::from_millis(400))
                .set_body_json(json!({"frozen":true,"drained":true,"in_flight":0})),
        )
        .mount(&server)
        .await;
    let mut change = Change::begin(&f.state).await.unwrap();
    let file = fs::File::open(change.lock.host.join("lifecycle.lock")).unwrap();
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    change.notify.0 = Some(Box::new(move || {
        let _ = tx.send(fs2::FileExt::try_lock_exclusive(&file).is_ok());
    }));
    let mut drain = Box::pin(change.stop(None));
    at_barrier(
        &mut drain,
        &runtime::managed_host_state_dir().join("managed-kanban-freeze.json"),
    )
    .await;
    drop(drain);
    drop(change);
    let mut notified = tokio::time::timeout(Duration::from_millis(60), &mut rx).await;
    let early = notified.is_ok();
    if !early {
        notified = tokio::time::timeout(Duration::from_secs(12), &mut rx).await;
    }
    let acquired = notified.unwrap().unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    assert!(owner.peer.exited());
    drop(lock);
    assert!(!early && acquired);
}

fn external(mode: ConnectionMode) -> Fixture {
    let f = Fixture::new();
    {
        let mut inner = f.state.inner.lock().unwrap();
        inner.connection_mode = mode;
        inner.native_gateway = None;
        inner.dashboard_handle = Some(match mode {
            ConnectionMode::Local => DashboardHandle::local_gateway(URL.into()),
            ConnectionMode::Remote => DashboardHandle::remote(URL.into(), "old".into()),
            _ => unreachable!(),
        });
    }
    f
}

fn assert_external(f: &Fixture, mode: ConnectionMode) {
    let inner = f.state.inner.lock().unwrap();
    assert_eq!(inner.connection_mode, mode);
    assert!(inner.native_gateway.is_none());
    assert!(!inner.dashboard_handle.as_ref().unwrap().is_managed());
    assert_eq!(inner.session_token.as_deref(), Some("old"));
    assert_eq!(inner.api_base_url, URL);
    assert_eq!((inner.backend_generation, inner.profile_generation), (0, 0));
}

#[tokio::test]
#[serial]
async fn switch_handoff_revalidates_identity_and_persists_before_exposing_child() {
    for replace in [true, false] {
        let f = external(ConnectionMode::Remote);
        install(&f, URL);
        desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Stopped)
            .unwrap();
        let result = apply_managed_with(&f.state, |_| async {
            let backend = acquire_or_attach_for_switch(None, false, || async { Ok(()) }).await?;
            assert_external(&f, ConnectionMode::Remote);
            if replace {
                fs::rename(&f.first, f.base.join("old")).unwrap();
                fs::create_dir(&f.first).unwrap();
            } else {
                let path = runtime::runtime_root().join("desktop-control.lock");
                fs::remove_file(&path).unwrap();
                fs::create_dir(&path).unwrap();
            }
            Ok(backend)
        })
        .await;
        assert!(result.is_err());
        assert_external(&f, ConnectionMode::Remote);
        assert_quiet(&f).await;
        assert_eq!(
            desktop_control::read().managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Stopped
        );
    }
}

#[tokio::test]
#[serial]
async fn dropped_boot_holds_lock_and_reaps_even_with_cloned_metadata() {
    let f = Fixture::new();
    install(&f, URL);
    let boot = crate::bootstrap::acquire_or_attach(None, false, || async { Ok(()) })
        .await
        .unwrap();
    let meta = boot.handle.managed_gateway.clone().unwrap();
    let file = fs::File::open(meta.host_state_dir.join("lifecycle.lock")).unwrap();
    assert!(fs2::FileExt::try_lock_exclusive(&file).is_err());
    assert!(replace_managed_policy_dir(None).is_err());
    drop(boot);
    fs2::FileExt::try_lock_exclusive(&file).unwrap();
    assert!(meta.peer.exited());
}

#[tokio::test]
#[serial]
async fn failed_switch_never_terminates_an_existing_owner() {
    let f = Fixture::new();
    install(&f, URL);
    let existing = managed_gateway::ensure_managed_backend().await.unwrap();
    let owner = existing.handle.managed_gateway.unwrap();
    let app = mock_app();
    assert_views(&app, "running", true).await;
    let attached =
        acquire_or_attach_for_switch(None, false, || async { panic!("already running") })
            .await
            .unwrap();
    desktop_control::begin_recovery().unwrap();
    assert!(crate::bootstrap::publish_managed_switch(&f.state, attached)
        .await
        .is_err());
    assert!(owner.peer.verify());
    f.stop(true).await.unwrap();
    assert!(owner.peer.exited());
}

#[tokio::test]
#[serial]
async fn external_switches_replay_both_modes_across_all_fourteen_cases() {
    for mode in [ConnectionMode::Remote, ConnectionMode::Local] {
        for intent in [
            ManagedRuntimeDesiredState::Stopped,
            ManagedRuntimeDesiredState::Uninstalled,
        ] {
            let f = external(mode);
            drop(managed_env::TestReset);
            desktop_control::set_managed_runtime_desired_state(intent).unwrap();
            let result = apply_managed_with(&f.state, |_| async {
                acquire_or_attach_for_switch(None, true, || async {
                    install(&f, URL);
                    Ok(())
                })
                .await
            })
            .await
            .unwrap();
            assert!(result.ok);
            assert_eq!(
                desktop_control::read().managed_runtime_desired_state,
                ManagedRuntimeDesiredState::Running
            );
            {
                let inner = f.state.inner.lock().unwrap();
                assert_eq!(inner.connection_mode, ConnectionMode::Managed);
                assert!(inner.native_gateway.is_some() && inner.session_token.is_none());
            }
            f.stop(true).await.unwrap();
        }
        for reason in ["stopping", "stopped", "pending", "missing", "replaced"] {
            let f = external(mode);
            match reason {
                "stopping" => {
                    desktop_control::begin_recovery().unwrap();
                }
                "stopped" | "pending" => {
                    desktop_control::begin_recovery().unwrap();
                    desktop_control::confirm_recovery_stop(reason == "pending").unwrap();
                }
                "missing" => fs::remove_dir(&f.first).unwrap(),
                "replaced" => {
                    fs::rename(&f.first, f.base.join("old")).unwrap();
                    fs::create_dir(&f.first).unwrap();
                }
                _ => unreachable!(),
            }
            let result =
                apply_managed_with(&f.state, |_| async { panic!("blocked {mode:?} {reason}") })
                    .await;
            assert!(result.is_err());
            assert_external(&f, mode);
            assert!(!f.base.join("launcher").exists());
        }
    }
}

#[tokio::test]
#[serial]
async fn truncated_control_during_restart_probe_preserves_the_old_owner() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let backend = managed_gateway::ensure_managed_backend().await.unwrap();
    let old = backend
        .handle
        .managed_gateway
        .as_ref()
        .unwrap()
        .peer
        .clone();
    f.state.inner.lock().unwrap().dashboard_handle = Some(backend.handle);
    fs::write(cli.with_extension("pause"), "").unwrap();
    let mut restart = Box::pin(runtime_manager::restart_dashboard(&f.state));
    at_barrier(&mut restart, &cli.with_extension("waiting")).await;
    fs::write(desktop_control::control_path(), "{").unwrap();
    fs::remove_file(cli.with_extension("pause")).unwrap();
    let result = restart.await;
    let kept = old.verify() && f.state.inner.lock().unwrap().backend_generation == 0;
    f.stop(true).await.unwrap();
    assert!(matches!(result, Err(AppError::FileError(_))) && kept);
    assert!(old.exited());
}
