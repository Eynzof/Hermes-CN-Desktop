use super::*;
mod isolated;
mod round3;
use crate::bootstrap::acquire_or_attach_for_switch;
use crate::process::gateway_control::{REQUIRED_MANAGED_CAPABILITIES, REQUIRED_TICKET_PURPOSES};
use serde_json::json;
use std::os::unix::fs::PermissionsExt;
use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};

// Reuse the existing detached test Core, including its real peer
// credentials, PID birth check, busy work and control socket.
fn install(f: &Fixture, origin: &str) -> PathBuf {
    let cli = runtime::runtime_root().join("versions/test/hermes");
    fs::create_dir_all(cli.parent().unwrap()).unwrap();
    let probe = json!({"protocol":1, "purposes":REQUIRED_TICKET_PURPOSES,
        "managed_lifecycle_revision":1, "managed_capabilities":REQUIRED_MANAGED_CAPABILITIES});
    let script = format!(
        r#"#!/bin/sh
[ "$*" = "gateway --help" ] && exit 0
if [ "$*" = "gateway tickets --probe" ]; then
  if [ -f "$0.probes" ] && [ -f "$0.pause" ]; then
    touch "$0.waiting"
    while [ -f "$0.pause" ]; do sleep 0.02; done
  fi
  echo "$HERMES_MANAGED_DIR" >> "$0.probes"
  echo '{probe}'
  exit 0
fi
[ "$*" = "--profile default gateway run" ] || exit 9
if [ -f "$HERMES_HOME/previous" ] && kill -0 "$(cat "$HERMES_HOME/previous")" 2>/dev/null; then exit 10; fi
printf '%s|%s|%s|%s|%s|%s\n' "$HERMES_HOME" "$GATEWAY_MULTIPLEX_PROFILES" "$HERMES_MANAGED_DIR" \
  "${{HERMES_TEST_SHARED_SECRET-unset}}" "${{HERMES_TEST_LOCAL_KEY-unset}}" "$HERMES_GATEWAY_RUNTIME_DIR" >> "$HERMES_HOME/launch-env"
echo "${{HERMES_PROFILE-unset}}|${{HERMES_PROFILE_NAME-unset}}" > "$HERMES_HOME/selectors"
echo $$ > "$HERMES_HOME/launcher"
echo "${{HERMES_MANAGED_DIR-unset}}" >> "$HERMES_HOME/policies"
while [ -f "$HERMES_HOME/before-bind" ]; do sleep 0.02; done
export HERMES_TEST_CORE_HOME="$HERMES_HOME"
exec '{}' --exact process::managed_gateway::tests::persistent::mock_core --nocapture
"#,
        std::env::current_exe().unwrap().display()
    );
    fs::write(&cli, script).unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(f.base.join("origin"), origin).unwrap();
    runtime::write_test_current_record(&cli);
    cli
}

fn owner_hash() -> String {
    let path = runtime::managed_host_state_dir().join("managed-gateway-owner.json");
    let record: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    record["bundled_env_hash"].as_str().unwrap().to_owned()
}

async fn start_busy(f: &Fixture, server: &MockServer) -> ManagedGatewayMeta {
    install(f, &server.uri());
    let backend = managed_gateway::ensure_managed_backend().await.unwrap();
    let meta = backend.handle.managed_gateway.clone().unwrap();
    let mut inner = f.state.inner.lock().unwrap();
    inner.dashboard_handle = Some(backend.handle);
    inner.native_gateway = Some(backend.native_gateway);
    fs::write(f.base.join("busy"), "").unwrap();
    meta
}

#[tokio::test]
#[serial_test::serial]
async fn staged_user_plugins_are_ready_for_policy_target_before_sticky_commit() {
    use pretty_assertions::assert_eq;
    let f = Fixture::new();
    let cli = install(&f, URL);
    let root = cli.parent().unwrap().join("_internal/plugins");
    fs::create_dir_all(root.join("builtin")).unwrap();
    fs::write(root.join("builtin/plugin.yaml"), "name: builtin").unwrap();
    fs::write(root.join("builtin/__init__.py"), "").unwrap();
    runtime::stage_test_plugin(&root, "pass");
    let work = f.base.join("profiles/work");
    fs::write(work.join("config.yaml"), "{}").unwrap();
    assert!(!f.base.join("active_profile").exists());
    let result = f.relaunch().await.unwrap();
    f.stop(true).await.unwrap();
    assert_eq!(result.profile_name, "work");
    assert!(work.join("plugins/example/plugin.yaml").is_file());
}

#[tokio::test]
#[serial]
async fn relaunch_replaces_detached_owner_and_hashes_the_launched_policy() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    // No in-memory metadata. The old owner must be discovered and drained.
    let backend = managed_gateway::ensure_managed_backend().await.unwrap();
    let old = backend.handle.managed_gateway.unwrap();
    let before = owner_hash();
    crate::supervisor::pause_for_test();
    let result = f.relaunch().await.unwrap();
    assert!(!crate::supervisor::is_paused());
    assert!(old.peer.exited());
    let new = f
        .state
        .inner
        .lock()
        .unwrap()
        .dashboard_handle
        .as_ref()
        .unwrap()
        .managed_gateway
        .clone()
        .unwrap();
    assert_ne!(old.peer, new.peer);
    assert_eq!(new.gateway_home, f.base);
    assert_eq!(result.profile_name, "work");
    assert_eq!(
        (result.profile_generation, result.backend_generation),
        (1, 2)
    );
    let first = effective(Some(&f.first)).unwrap();
    let second = effective(Some(&f.second)).unwrap();
    assert_eq!(
        fs::read_to_string(f.base.join("policies")).unwrap(),
        format!("{}\n{}\n", first.display(), second.display())
    );
    let probes = fs::read_to_string(cli.with_extension("probes")).unwrap();
    assert_eq!(probes.lines().last(), second.to_str());
    assert_eq!(before != owner_hash(), first != second);
    f.stop(true).await.unwrap();
    f.assert_stopped(3);
    assert!(new.peer.exited());
}

#[tokio::test]
#[serial]
async fn busy_drain_failure_preserves_old_policy_and_recovery_forces_without_prompt() {
    let server = MockServer::start().await;
    let f = Fixture::new();
    let old = start_busy(&f, &server).await;
    Mock::given(path("/api/plugins/kanban/dispatch/freeze"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"frozen":true,"drained":false,"in_flight":1})),
        )
        .mount(&server)
        .await;
    assert!(f.relaunch().await.is_err());
    assert!(f.stop(true).await.is_err());
    assert!(old.peer.verify());
    assert_eq!(current_managed_policy_dir(), effective(Some(&f.first)));
    assert_eq!(f.state.inner.lock().unwrap().backend_generation, 0);
    assert!(f.state.inner.lock().unwrap().native_gateway.is_some());
    server.reset().await;
    f.stop(true).await.unwrap();
    assert!(old.peer.exited());
    assert!(fs::read_to_string(f.base.join("calls"))
        .unwrap()
        .contains("pause-for-update true"));
    f.assert_stopped(1);
    assert_eq!(current_managed_policy_dir(), effective(None));
}

#[tokio::test]
#[serial]
async fn policy_removed_during_drain_stays_stopped_without_a_bare_launch() {
    let server = MockServer::start().await;
    let f = Fixture::new();
    let old = start_busy(&f, &server).await;
    let target = f.second.clone();
    Mock::given(path("/api/plugins/kanban/dispatch/freeze"))
        .respond_with(move |_: &wiremock::Request| {
            fs::remove_dir(&target).unwrap();
            ResponseTemplate::new(200)
                .set_body_json(json!({"frozen":true,"drained":true,"in_flight":0}))
        })
        .mount(&server)
        .await;
    assert!(matches!(
        f.relaunch().await,
        Err(AppError::InvalidRequest(_))
    ));
    assert!(old.peer.exited());
    f.assert_stopped(1);
    assert_eq!(
        replace_managed_policy_dir(None).unwrap(),
        Some(f.first.clone())
    );
    assert_eq!(
        fs::read_to_string(f.base.join("policies"))
            .unwrap()
            .lines()
            .count(),
        1
    );
}

#[tokio::test]
#[serial]
async fn sticky_write_failure_drains_the_unpublished_gateway() {
    let f = Fixture::new();
    install(&f, URL);
    fs::create_dir(f.base.join("active_profile")).unwrap();
    assert!(matches!(f.relaunch().await, Err(AppError::FileError(_))));
    f.assert_stopped(1);
    assert_eq!(f.state.inner.lock().unwrap().profile_generation, 0);
    assert!(f.base.join("policies").exists());
    LifecycleLock::acquire()
        .await
        .unwrap()
        .confirm_stopped()
        .await
        .unwrap();
}

use crate::commands::runtime_manager;
use crate::process::process_util::Peer;
use crate::win_console::HideConsoleWindow;
use std::time::Duration;

async fn at_barrier<T>(
    future: &mut std::pin::Pin<Box<impl std::future::Future<Output = T>>>,
    path: &Path,
) {
    tokio::time::timeout(Duration::from_secs(6), async {
        while !path.exists() {
            tokio::select! {
                _ = future.as_mut() => panic!("launch finished before {}", path.display()),
                _ = tokio::time::sleep(Duration::from_millis(5)) => {}
            }
        }
    })
    .await
    .unwrap();
}

fn launcher(f: &Fixture) -> u32 {
    fs::read_to_string(f.base.join("launcher"))
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

async fn assert_quiet(f: &Fixture) {
    let lock = tokio::time::timeout(Duration::from_secs(3), LifecycleLock::acquire())
        .await
        .unwrap()
        .unwrap();
    lock.confirm_stopped().await.unwrap();
    assert!(Peer::read(launcher(f)).is_none());
    assert!(!f.state.inner.lock().unwrap().dashboard_restart_in_flight);
}

#[tokio::test]
#[serial]
async fn audit_missing_during_second_probe() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    fs::write(cli.with_extension("pause"), "").unwrap();
    let mut change = Box::pin(f.relaunch());
    at_barrier(&mut change, &cli.with_extension("waiting")).await;
    fs::remove_dir(&f.second).unwrap();
    fs::remove_file(cli.with_extension("pause")).unwrap();
    assert!(change.await.is_err());
    assert!(!f.base.join("launcher").exists());
    assert!(!f.base.join("policies").exists());
    f.assert_stopped(1);
}

#[tokio::test]
#[serial]
async fn audit_record_write_failure() {
    let f = Fixture::new();
    install(&f, URL);
    fs::create_dir_all(runtime::managed_host_state_dir().join("managed-gateway-owner.json"))
        .unwrap();
    assert!(matches!(
        f.relaunch().await,
        Err(AppError::RuntimeUnavailable(_))
    ));
    assert!(f.base.join("calls").exists());
    assert_quiet(&f).await;
    f.assert_stopped(1);
}

#[tokio::test]
#[serial]
async fn audit_dropped_future_after_spawn() {
    let f = Fixture::new();
    install(&f, URL);
    let mut change = Box::pin(f.relaunch());
    at_barrier(&mut change, &f.base.join("gateway.sock")).await;
    let peer = Peer::read(launcher(&f)).unwrap();
    assert!(peer.verify());
    assert!(replace_managed_policy_dir(None).is_err());
    drop(change);
    assert!(peer.exited());
    assert_quiet(&f).await;
    f.assert_stopped(1);
}

#[tokio::test]
#[serial]
async fn audit_edge_stop_during_startup() {
    let f = Fixture::new();
    install(&f, URL);
    let gate = f.base.join("before-bind");
    fs::write(&gate, "").unwrap();
    let mut change = Box::pin(f.relaunch());
    at_barrier(&mut change, &f.base.join("policies")).await;
    let peer = Peer::read(launcher(&f)).unwrap();
    assert!(!f.base.join("gateway.sock").exists());
    drop(change);
    f.stop(true).await.unwrap();
    assert!(peer.exited());
    fs::remove_file(gate).unwrap();
    assert_quiet(&f).await;
    assert!(!f.base.join("gateway.sock").exists());
    assert_eq!(current_managed_policy_dir(), effective(None));
    f.assert_stopped(2);
}

#[tokio::test]
#[serial]
async fn audit_race_ordinary_launch() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let gate = f.base.join("before-bind");
    fs::write(&gate, "").unwrap();
    let mut launch = Box::pin(managed_gateway::ensure_managed_backend());
    at_barrier(&mut launch, &f.base.join("policies")).await;
    assert!(matches!(
        replace_managed_policy_dir(Some(f.second.clone())),
        Err(AppError::ProfileSwitchInFlight)
    ));
    fs::remove_file(gate).unwrap();
    let first = launch.await.unwrap();
    let current = managed_env::LaunchEnv::acquire().unwrap();
    assert_eq!(current.hash, owner_hash());
    drop(current);
    let expected = effective(Some(&f.first)).unwrap();
    for path in [cli.with_extension("probes"), f.base.join("policies")] {
        assert_eq!(
            fs::read_to_string(path).unwrap().trim_end(),
            expected.to_str().unwrap()
        );
    }
    let reattached = managed_gateway::ensure_managed_backend().await.unwrap();
    assert_eq!(
        reattached.handle.ownership_state.as_deref(),
        Some("managed-detached")
    );
    assert_eq!(first.handle.attached_pid, reattached.handle.attached_pid);
    replace_managed_policy_dir(Some(f.second.clone())).unwrap();
    if effective(None).is_none() {
        assert!(managed_gateway::ensure_managed_backend().await.is_err());
        assert!(first.handle.managed_gateway.as_ref().unwrap().peer.verify());
    }
    f.stop(true).await.unwrap();
}

#[tokio::test]
#[serial]
async fn audit_race_override_on_second_probe() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let machine = tempfile::tempdir().unwrap();
    let path = machine.path().join("machine");
    let hidden = machine.path().join("hidden");
    fs::create_dir(&path).unwrap();
    managed_env::TEST_MACHINE_DIR
        .scope(path.clone(), async {
            fs::write(cli.with_extension("pause"), "").unwrap();
            let mut change = Box::pin(f.relaunch());
            at_barrier(&mut change, &cli.with_extension("waiting")).await;
            fs::rename(&path, &hidden).unwrap();
            fs::remove_file(cli.with_extension("pause")).unwrap();
            assert!(change.await.is_err());
            fs::rename(&hidden, &path).unwrap();
            assert!(!f.base.join("launcher").exists());
            assert_eq!(
                fs::read_to_string(cli.with_extension("probes")).unwrap(),
                format!("{}\n{}\n", path.display(), path.display())
            );
            f.assert_stopped(1);
        })
        .await;
}

#[tokio::test]
#[serial]
async fn audit_old_profile_after_sticky_failure() {
    let f = Fixture::new();
    install(&f, URL);
    let sticky = f.base.join("active_profile");
    fs::create_dir(&sticky).unwrap();
    assert!(matches!(f.relaunch().await, Err(AppError::FileError(_))));
    fs::remove_dir(sticky).unwrap();
    assert_quiet(&f).await;
    assert!(runtime_manager::restart_dashboard(&f.state).await.is_err());
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    assert!(desktop_control::set_managed_runtime_desired_state(
        ManagedRuntimeDesiredState::Running
    )
    .is_err());
    assert_eq!(f.state.inner.lock().unwrap().current_profile, "default");
    assert_eq!(
        fs::read_to_string(f.base.join("policies"))
            .unwrap()
            .lines()
            .count(),
        1
    );
    f.stop(false).await.unwrap();
    assert!(desktop_control::require_committed_policy().is_err());
    f.stop(true).await.unwrap();
    desktop_control::require_committed_policy().unwrap();
}

#[tokio::test]
#[serial]
async fn audit_edge_discovered_busy_owner() {
    use tauri::{
        test::{mock_builder, mock_context, noop_assets},
        Manager,
    };
    let f = Fixture::new();
    let server = MockServer::start().await;
    let old = start_busy(&f, &server).await;
    restart::detach_dashboard(&f.state).unwrap();
    Mock::given(path("/api/plugins/kanban/dispatch/freeze"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"frozen":true,"drained":false,"in_flight":1})),
        )
        .mount(&server)
        .await;
    assert!(f.stop(true).await.is_err());
    assert!(old.peer.verify());
    let app = mock_builder()
        .manage(AppState::new())
        .build(mock_context(noop_assets()))
        .unwrap();
    let snapshot = runtime_manager::get_desktop_control_state(app.state()).unwrap();
    assert_eq!(snapshot.desired_state, "stopped");
    assert!(!snapshot.ok && snapshot.running && !snapshot.backend_ready);
    assert_eq!(snapshot.lifecycle_state, "running");
    round3::assert_views(&app, "running", true).await;
    server.reset().await;
    f.stop(true).await.unwrap();
    assert!(old.peer.exited());
    let snapshot = runtime_manager::get_desktop_control_state(app.state()).unwrap();
    assert!(snapshot.ok && !snapshot.running);
    assert_eq!(snapshot.lifecycle_state, "stopped");
    round3::assert_views(&app, "stopped", false).await;
}

#[tokio::test]
#[serial]
async fn audit_race_inherited_policy() {
    // Pass the parent value only to this isolated copy of the test process.
    const CHILD: &str = "HERMES_TEST_INHERITED_DIR";
    if std::env::var_os(CHILD).is_none() {
        let parent = tempfile::tempdir().unwrap();
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .hide_console_window()
            .args([
                "--exact",
                "process::managed_policy::tests::gateway::audit_race_inherited_policy",
            ])
            .env(CHILD, "1")
            .env("HERMES_MANAGED_DIR", parent.path())
            .output()
            .unwrap();
        assert!(
            child.status.success() && String::from_utf8_lossy(&child.stdout).contains("1 passed"),
            "{child:?}"
        );
        return;
    }
    let f = Fixture::new();
    let cli = install(&f, URL);
    f.stop(true).await.unwrap();
    relaunch_managed_gateway_with_policy(&f.state, None, "default", None)
        .await
        .unwrap();
    let expected = effective(None).map(|p| p.display().to_string());
    assert_eq!(
        fs::read_to_string(f.base.join("policies"))
            .unwrap()
            .trim_end(),
        expected.as_deref().unwrap_or("unset")
    );
    assert!(fs::read_to_string(cli.with_extension("probes"))
        .unwrap()
        .lines()
        .all(|line| line == expected.as_deref().unwrap_or("")));
    f.stop(true).await.unwrap();
}

#[tokio::test]
#[serial]
async fn explicit_switch_from_ordinary_stop() {
    switch_from_offline(ManagedRuntimeDesiredState::Stopped).await;
}

#[tokio::test]
#[serial]
async fn explicit_switch_from_uninstalled() {
    switch_from_offline(ManagedRuntimeDesiredState::Uninstalled).await;
}

async fn switch_from_offline(intent: ManagedRuntimeDesiredState) {
    let f = Fixture::new();
    drop(managed_env::TestReset);
    desktop_control::set_managed_runtime_desired_state(intent).unwrap();
    if intent == ManagedRuntimeDesiredState::Stopped {
        install(&f, URL);
    }
    assert!(crate::bootstrap::acquire_or_attach(None, true, || async {
        panic!("an offline desktop cannot start automatically")
    })
    .await
    .is_err());
    assert!(!f.base.join("launcher").exists());
    let backend = acquire_or_attach_for_switch(None, true, || async {
        if intent == ManagedRuntimeDesiredState::Uninstalled {
            install(&f, URL);
        }
        Ok(())
    })
    .await
    .expect("a manual switch may prepare and start an ordinary offline runtime");
    let peer = backend
        .handle
        .managed_gateway
        .as_ref()
        .unwrap()
        .peer
        .clone();
    assert!(peer.verify());
    assert_eq!(peer.pid, launcher(&f));
    assert_eq!(
        desktop_control::read().managed_runtime_desired_state,
        intent
    );
    crate::bootstrap::publish_managed_switch(&f.state, backend)
        .await
        .unwrap();
    assert_eq!(
        desktop_control::read().managed_runtime_desired_state,
        ManagedRuntimeDesiredState::Running
    );
    let attached = acquire_or_attach_for_switch(None, false, || async {
        panic!("a live owner must be reused")
    })
    .await
    .unwrap();
    assert_eq!(attached.handle.attached_pid, Some(peer.pid));
    f.stop(false).await.unwrap();
    assert!(peer.exited());
}

#[tokio::test]
#[serial]
async fn explicit_switch_never_launches_during_recovery_or_with_missing_policy() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let denied = || async {
        assert!(acquire_or_attach_for_switch(None, false, || async {
            panic!("blocked switch reached preparation")
        })
        .await
        .is_err());
        assert!(!cli.with_extension("probes").exists());
        assert!(!f.base.join("launcher").exists());
    };
    f.stop(false).await.unwrap();
    denied().await;
    desktop_control::begin_recovery().unwrap();
    denied().await;
    desktop_control::confirm_recovery_stop(true).unwrap();
    denied().await;
    desktop_control::commit_policy().unwrap();
    fs::remove_dir(&f.first).unwrap();
    denied().await;
}

#[tokio::test]
#[serial]
async fn explicit_switch_rechecks_recovery_and_policy_after_preparation() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    desktop_control::require_explicit_switch_allowed().unwrap();
    let stopped = acquire_or_attach_for_switch(None, false, || async {
        desktop_control::begin_recovery().unwrap();
        desktop_control::confirm_recovery_stop(false).unwrap();
        Ok(())
    })
    .await;
    assert!(stopped.is_err());
    assert!(desktop_control::require_explicit_switch_allowed().is_err());

    desktop_control::commit_policy().unwrap();
    desktop_control::require_explicit_switch_allowed().unwrap();
    let missing = acquire_or_attach_for_switch(None, false, || async {
        fs::remove_dir(&f.first).unwrap();
        Ok(())
    })
    .await;
    assert!(missing.is_err());
    assert!(desktop_control::require_explicit_switch_allowed().is_err());
    assert!(!cli.with_extension("probes").exists());
    assert!(!f.base.join("launcher").exists());
}

#[tokio::test]
#[serial]
async fn boot_install_cannot_switch_to_a_fallback_policy() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let machine = f.base.join("machine");
    fs::create_dir(&machine).unwrap();
    managed_env::TEST_MACHINE_DIR
        .scope(machine.clone(), async {
            let result = crate::bootstrap::acquire_or_attach(None, false, || async {
                assert!(replace_managed_policy_dir(None).is_err());
                fs::remove_dir(machine).unwrap();
                Ok(())
            })
            .await;
            assert!(result.is_err());
            assert!(!cli.with_extension("probes").exists());
            assert!(!f.base.join("launcher").exists());
        })
        .await;
    f.assert_untouched();
}

#[tokio::test]
#[serial]
async fn queued_boot_rechecks_peer_profile_policy_and_intent_at_publication() {
    let f = Fixture::new();
    install(&f, URL);
    restart::detach_dashboard(&f.state).unwrap();
    let boot = crate::bootstrap::acquire_or_attach(None, false, || async { Ok(()) })
        .await
        .unwrap();
    profiles::write_active_profile_sticky(f.base.to_str().unwrap(), "work").unwrap();
    crate::bootstrap::publish_managed_boot(&f.state, boot)
        .await
        .unwrap();
    assert_eq!(f.state.inner.lock().unwrap().current_profile, "work");
    let stale = managed_gateway::ensure_managed_backend().await.unwrap();
    replace_managed_policy_dir(Some(f.second.clone())).unwrap();
    assert!(crate::bootstrap::publish_managed_boot(&f.state, stale)
        .await
        .is_err());
    replace_managed_policy_dir(Some(f.first.clone())).unwrap();
    let stopped = managed_gateway::ensure_managed_backend().await.unwrap();
    f.stop(true).await.unwrap();
    assert!(crate::bootstrap::publish_managed_boot(&f.state, stopped)
        .await
        .is_err());
    f.assert_stopped(3);
}

#[tokio::test]
#[serial]
async fn directory_swapped_after_spawn_cannot_be_admitted() {
    let f = Fixture::new();
    install(&f, URL);
    let gate = f.base.join("before-bind");
    fs::write(&gate, "").unwrap();
    let mut change = Box::pin(f.relaunch());
    at_barrier(&mut change, &f.base.join("policies")).await;
    fs::rename(&f.second, f.base.join("old-policy")).unwrap();
    fs::create_dir(&f.second).unwrap();
    fs::remove_file(gate).unwrap();
    assert!(change.await.is_err());
    assert_quiet(&f).await;
    f.assert_stopped(1);
}
