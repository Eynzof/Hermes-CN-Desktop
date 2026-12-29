//! Host-initiated changes to the policy of the persistent managed gateway.
//! Ordinary profile selection continues to use the existing multiplexed link.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter};

use super::lifecycle::{self, LifecycleLock};
use super::managed_env::{self, PolicyUpdate};
use super::managed_gateway::{self, ManagedBackend, ManagedGatewayMeta};
use crate::commands::{profiles, restart};
use crate::connection::ConnectionMode;
use crate::desktop_control::{self, ManagedRuntimeDesiredState};
use crate::error::AppError;
use crate::profile_name::is_valid_profile_name;
use crate::state::{AppState, AppStateInner};
use crate::update_operation::UpdateOperation;

/// Snapshot of the connection and profile published by one successful switch.
#[derive(Debug, Clone)]
pub struct ManagedPolicyRelaunchResult {
    pub profile_name: String,
    pub hermes_home: String,
    pub profile_generation: u64,
    pub backend_generation: u64,
    pub api_base_url: String,
    pub gateway_url: String,
}

/// Stop the managed gateway without prompting, even when work is pending.
/// Clearing affects only the runtime registration and happens after verified
/// shutdown. A valid build-time policy still takes precedence.
///
/// Await on the desktop async runtime. A drain error can leave the old process
/// alive with its original policy. The caller must handle the error.
pub async fn stop_managed_gateway_for_recovery(
    state: &AppState,
    app: Option<&AppHandle>,
    clear_managed_policy: bool,
) -> Result<(), AppError> {
    let mut change = Change::begin(state).await?;
    change.stop(app).await?;
    if clear_managed_policy {
        change.policy.replace(None)?;
    }
    Ok(())
}

/// Drain without a prompt, replace the process policy, then launch and select
/// the profile. The gateway always runs at the managed base home. Passing
/// `None` clears only the runtime registration, as in
/// [`managed_env::replace_managed_policy_dir`].
///
/// Await to completion on the desktop async runtime. Once shutdown begins,
/// automatic recovery stays disabled until a new connection is committed.
/// A failed launch leaves the requested registration in place for recovery.
pub async fn relaunch_managed_gateway_with_policy(
    state: &AppState,
    app: Option<&AppHandle>,
    profile_name: &str,
    managed_dir: Option<PathBuf>,
) -> Result<ManagedPolicyRelaunchResult, AppError> {
    if !is_valid_profile_name(profile_name) {
        return Err(AppError::ProfileInvalidName(profile_name.into()));
    }
    if let Some(dir) = &managed_dir {
        managed_env::validate_policy_dir(dir)?;
    }
    let mut change = Change::begin(state).await?;
    let base = change.lock.home.to_str().ok_or(AppError::ProfileNotOwner)?;
    let home = profiles::profile_hermes_home(base, profile_name);
    check_profile(profile_name, &home)?;
    // Acquiring the OS lock may have waited for a different process.
    if let Some(dir) = &managed_dir {
        managed_env::validate_policy_dir(dir)?;
    }
    {
        let inner = state.inner.lock()?;
        next_profile_generation(&inner)?;
        // Detachment and adoption each invalidate the previous connection.
        inner
            .backend_generation
            .checked_add(2)
            .ok_or(AppError::NotReady)?;
    }
    change.stop(app).await?;
    change.policy.replace(managed_dir)?;
    let effective = managed_env::current_managed_policy_dir();
    managed_gateway::validate_current().await?;
    change.lock.confirm_stopped().await?;
    check_profile(profile_name, &home)?;
    managed_env::check_launch_policy(effective.as_deref())?;

    // Split spawn_and_adopt at the point where it would publish the backend.
    // A Core-initiated restart may have won during the second capability probe.
    let backend = managed_gateway::ensure_locked(&change.lock).await?;
    let meta = backend
        .handle
        .managed_gateway
        .clone()
        .ok_or(AppError::NotReady)?;
    if backend.handle.ownership_state.as_deref() != Some("managed-detached")
        || meta.gateway_home != change.lock.home
    {
        return Err(AppError::ProfileNotOwner);
    }
    let result = commit_profile(state, backend, profile_name, &home, effective.as_deref());
    if let Err(err) = &result {
        // Persistence can fail even after the process has started. It has not
        // been published to AppState. Drain this exact peer under the same lock.
        drain(&change.lock, &meta).await.map_err(|cleanup| {
            AppError::ProfileSwitchFailed(format!("{err}；停止新网关失败：{cleanup}"))
        })?;
    } else if let Some(app) = app {
        // An offline bootstrap has no supervisor or telemetry task yet.
        crate::supervisor::ensure_managed_background_tasks_started(app);
    }
    result
}

fn check_profile(profile: &str, home: &Path) -> Result<(), AppError> {
    if profile != "default" && !home.is_dir() {
        return Err(AppError::ProfileDirMissing(home.display().to_string()));
    }
    Ok(())
}

fn next_profile_generation(inner: &AppStateInner) -> Result<u64, AppError> {
    inner
        .profile_generation
        .checked_add(1)
        .ok_or(AppError::NotReady)
}

fn commit_profile(
    state: &AppState,
    backend: ManagedBackend,
    profile: &str,
    home: &Path,
    policy: Option<&Path>,
) -> Result<ManagedPolicyRelaunchResult, AppError> {
    check_profile(profile, home)?;
    managed_env::check_launch_policy(policy)?;
    let home = home.to_str().ok_or(AppError::ProfileNotOwner)?;
    let offline = crate::ui_store::artifact_sandbox_offline(home);
    let mut inner = state.inner.lock()?;
    check_owner(&inner)?;
    if inner.dashboard_handle.is_some()
        || profiles::profile_hermes_home(&inner.hermes_home_base, profile) != Path::new(home)
    {
        return Err(AppError::ProfileNotOwner);
    }
    let generation = next_profile_generation(&inner)?;
    let base = &inner.hermes_home_base;
    profiles::write_active_profile_sticky(base, profile)?;
    if let Err(err) =
        desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Running)
    {
        profiles::write_active_profile_sticky(base, &inner.current_profile)?;
        return Err(err);
    }
    inner.profile_generation = generation;
    inner.current_profile = profile.to_owned();
    let (api_base_url, gateway_url) = restart::adopt_backend(&mut inner, backend, home, offline);
    let result = ManagedPolicyRelaunchResult {
        profile_name: inner.current_profile.clone(),
        hermes_home: inner.hermes_home.clone(),
        profile_generation: generation,
        backend_generation: inner.backend_generation,
        api_base_url,
        gateway_url,
    };
    drop(inner);
    crate::supervisor::resume_after_manual_restart();
    crate::gateway_telemetry::trigger_wake("profile");
    Ok(result)
}

fn check_owner(inner: &AppStateInner) -> Result<(), AppError> {
    if inner.connection_mode != ConnectionMode::Managed
        || inner
            .dashboard_handle
            .as_ref()
            .is_some_and(|h| !h.is_managed())
    {
        return Err(AppError::ProfileNotOwner);
    }
    if inner.app_update_in_flight {
        return Err(AppError::ProfileSwitchInFlight);
    }
    Ok(())
}

struct Change<'a> {
    state: &'a AppState,
    notify: Option<&'a AppHandle>,
    policy: PolicyUpdate,
    lock: LifecycleLock,
    _operation: UpdateOperation,
    _restart: restart::RestartGuard<'a>,
}

impl<'a> Change<'a> {
    async fn begin(state: &'a AppState) -> Result<Self, AppError> {
        let restart =
            restart::RestartGuard::try_begin(state)?.ok_or(AppError::ProfileSwitchInFlight)?;
        {
            let inner = state.inner.lock()?;
            check_owner(&inner)?;
        }
        // An update download can otherwise begin while waiting on the OS lock.
        let operation = UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
        let lock = LifecycleLock::acquire().await?;
        {
            let inner = state.inner.lock()?;
            check_owner(&inner)?;
            if Path::new(&inner.hermes_home_base) != lock.home {
                return Err(AppError::ProfileNotOwner);
            }
            inner
                .backend_generation
                .checked_add(1)
                .ok_or(AppError::NotReady)?;
        }
        Ok(Self {
            state,
            notify: None,
            policy: PolicyUpdate::begin()?,
            lock,
            _operation: operation,
            _restart: restart,
        })
    }

    async fn stop(&mut self, app: Option<&'a AppHandle>) -> Result<(), AppError> {
        // Persist the fail-closed intent *before* the first destructive step.
        // This covers a failed policy write, probe, launch, or dropped future.
        desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Stopped)?;
        self.notify = app;
        if let Some(meta) = restart::owner_for_drain(self.state, &self.lock).await? {
            drain(&self.lock, &meta).await?;
        } else {
            self.lock.confirm_stopped().await?;
        }
        restart::detach_dashboard(self.state)
    }
}

impl Drop for Change<'_> {
    fn drop(&mut self) {
        if let Some(app) = self.notify {
            let _ = app.emit("managed-runtime-changed", ());
            crate::tray::sync_menu_from_runtime(app);
        }
    }
}

async fn drain(lock: &LifecycleLock, meta: &ManagedGatewayMeta) -> Result<(), AppError> {
    if meta.gateway_home != lock.home || meta.host_state_dir != lock.host {
        return Err(AppError::ProfileNotOwner);
    }
    // drain(..., None) cancels on busy. Use the same verified force path as
    // the dialog, retaining the identity, Kanban and final exit checks.
    lifecycle::drain_with(lock, meta, |_| async { lifecycle::Decision::Force }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::managed_env::{current_managed_policy_dir, replace_managed_policy_dir};
    use crate::process::runtime;
    use crate::state::{test_native_client, BackendOwnership, DashboardHandle};
    use serial_test::serial;
    use std::fs;

    const URL: &str = "http://127.0.0.1:49152";

    fn mock_backend() -> ManagedBackend {
        let mut handle = DashboardHandle::local_gateway(URL.into());
        handle.ownership = BackendOwnership::ManagedDetached;
        ManagedBackend {
            handle,
            native_gateway: test_native_client(URL),
        }
    }

    struct Fixture {
        state: AppState,
        base: PathBuf,
        first: PathBuf,
        second: PathBuf,
        previous_root: Option<std::ffi::OsString>,
        _temp: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path().canonicalize().unwrap();
            let previous_root = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
            std::env::set_var(runtime::RUNTIME_ROOT_ENV, &root);
            crate::process::process_util::reset_app_exiting_for_tests();
            let base = runtime::hermes_home_dir();
            let first = root.join("first");
            let second = root.join("second policy");
            for dir in [&base.join("profiles/work"), &first, &second] {
                fs::create_dir_all(dir).unwrap();
            }
            replace_managed_policy_dir(Some(first.clone())).unwrap();
            let state = AppState::new();
            {
                let backend = mock_backend();
                let mut inner = state.inner.lock().unwrap();
                inner.hermes_home_base = base.display().to_string();
                inner.hermes_home = inner.hermes_home_base.clone();
                inner.api_base_url = URL.into();
                inner.gateway_url = "ws://127.0.0.1:49152/api/ws".into();
                inner.session_token = Some("old".into());
                inner.native_gateway = Some(backend.native_gateway);
                inner.dashboard_handle = Some(backend.handle);
            }
            Self {
                state,
                base,
                first,
                second,
                previous_root,
                _temp: temp,
            }
        }

        async fn relaunch(&self) -> Result<ManagedPolicyRelaunchResult, AppError> {
            relaunch_managed_gateway_with_policy(
                &self.state,
                None,
                "work",
                Some(self.second.clone()),
            )
            .await
        }

        async fn stop(&self, clear: bool) -> Result<(), AppError> {
            stop_managed_gateway_for_recovery(&self.state, None, clear).await
        }

        fn assert_untouched(&self) {
            let inner = self.state.inner.lock().unwrap();
            assert_eq!(inner.backend_generation, 0);
            assert_eq!(inner.profile_generation, 0);
            assert_eq!(inner.session_token.as_deref(), Some("old"));
            assert!(inner.dashboard_handle.is_some());
            assert!(!inner.dashboard_restart_in_flight);
            assert!(!desktop_control::control_path().exists());
            assert!(!self.base.join("active_profile").exists());
            assert_eq!(current_managed_policy_dir(), effective(Some(&self.first)));
        }

        fn assert_stopped(&self, generation: u64) {
            let inner = self.state.inner.lock().unwrap();
            assert_eq!(inner.backend_generation, generation);
            assert!(inner.dashboard_handle.is_none());
            assert!(inner.native_gateway.is_none());
            assert!(inner.session_token.is_none());
            assert!(inner.api_base_url.is_empty() && inner.gateway_url.is_empty());
            assert!(!inner.gateway_links.is_live());
            assert!(!inner.dashboard_restart_in_flight);
            assert_eq!(
                desktop_control::read().managed_runtime_desired_state,
                ManagedRuntimeDesiredState::Stopped
            );
            assert!(!desktop_control::should_start_managed_runtime(
                &desktop_control::read()
            ));
        }
    }

    fn effective(path: Option<&Path>) -> Option<PathBuf> {
        option_env!("HERMES_DESKTOP_MANAGED_DIR")
            .map(str::trim)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute() && p.is_dir())
            .or_else(|| path.map(Path::to_owned))
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            replace_managed_policy_dir(None).unwrap();
            if let Some(previous) = &self.previous_root {
                std::env::set_var(runtime::RUNTIME_ROOT_ENV, previous);
            } else {
                std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
            }
        }
    }

    #[tokio::test]
    #[serial]
    async fn invalid_targets_leave_the_gateway_policy_and_generations_alone() {
        let f = Fixture::new();
        let file = f.base.join("file");
        fs::write(&file, "").unwrap();
        for (name, dir, code) in [
            ("../work", None, "profile_invalid_name"),
            ("absent", None, "profile_dir_missing"),
            ("work", Some(PathBuf::from(".")), "invalid_request"),
            ("work", Some(f.base.join("missing")), "invalid_request"),
            ("work", Some(file), "invalid_request"),
        ] {
            let error = relaunch_managed_gateway_with_policy(&f.state, None, name, dir)
                .await
                .unwrap_err();
            assert_eq!(error.code(), code);
            f.assert_untouched();
        }
        f.state.inner.lock().unwrap().profile_generation = u64::MAX;
        assert!(matches!(f.relaunch().await, Err(AppError::NotReady)));
        f.state.inner.lock().unwrap().profile_generation = 0;
        f.assert_untouched();
    }

    #[tokio::test]
    #[serial]
    async fn both_commands_reject_foreign_owners_updates_and_concurrent_restarts() {
        let f = Fixture::new();
        let guard = restart::RestartGuard::try_begin(&f.state).unwrap().unwrap();
        assert!(matches!(
            f.stop(true).await,
            Err(AppError::ProfileSwitchInFlight)
        ));
        assert!(matches!(
            f.relaunch().await,
            Err(AppError::ProfileSwitchInFlight)
        ));
        assert!(f.state.inner.lock().unwrap().dashboard_restart_in_flight);
        drop(guard);
        f.assert_untouched();
        f.state.inner.lock().unwrap().app_update_in_flight = true;
        assert!(matches!(
            f.stop(true).await,
            Err(AppError::ProfileSwitchInFlight)
        ));
        assert!(matches!(
            f.relaunch().await,
            Err(AppError::ProfileSwitchInFlight)
        ));
        f.assert_untouched();
        f.state.inner.lock().unwrap().app_update_in_flight = false;
        for mode in [
            ConnectionMode::Remote,
            ConnectionMode::Local,
            ConnectionMode::Managed,
        ] {
            let mut handle = DashboardHandle::local_gateway(URL.into());
            if mode != ConnectionMode::Managed {
                handle.ownership = BackendOwnership::ManagedDetached;
            }
            {
                let mut inner = f.state.inner.lock().unwrap();
                inner.connection_mode = mode;
                inner.dashboard_handle = Some(handle);
            }
            assert!(matches!(f.stop(true).await, Err(AppError::ProfileNotOwner)));
            assert!(matches!(f.relaunch().await, Err(AppError::ProfileNotOwner)));
            f.assert_untouched();
        }
    }

    #[tokio::test]
    #[serial]
    async fn recovery_detaches_and_only_clears_policy_when_requested() {
        let f = Fixture::new();
        f.stop(false).await.unwrap();
        f.assert_stopped(1);
        assert_eq!(current_managed_policy_dir(), effective(Some(&f.first)));
        f.stop(true).await.unwrap();
        f.assert_stopped(2);
        assert_eq!(current_managed_policy_dir(), effective(None));
        assert_eq!(replace_managed_policy_dir(None).unwrap(), None);
    }

    #[tokio::test]
    #[serial]
    async fn failed_stop_intent_write_prevents_detach_and_policy_changes() {
        let f = Fixture::new();
        fs::create_dir(desktop_control::control_path().with_extension("json.tmp")).unwrap();
        assert!(matches!(f.stop(true).await, Err(AppError::FileError(_))));
        assert!(matches!(f.relaunch().await, Err(AppError::FileError(_))));
        f.assert_untouched();
    }

    #[tokio::test]
    #[serial]
    async fn failed_running_intent_write_restores_sticky_and_leaves_backend_detached() {
        let f = Fixture::new();
        f.stop(false).await.unwrap();
        fs::create_dir(desktop_control::control_path().with_extension("json.tmp")).unwrap();
        let result = commit_profile(
            &f.state,
            mock_backend(),
            "work",
            &f.base.join("profiles/work"),
            current_managed_policy_dir().as_deref(),
        );
        assert!(matches!(result, Err(AppError::FileError(_))));
        assert!(!f.base.join("active_profile").exists());
        assert_eq!(f.state.inner.lock().unwrap().profile_generation, 0);
        f.assert_stopped(1);
    }

    #[tokio::test]
    #[serial]
    async fn failed_runtime_probe_after_detach_keeps_supervisor_stopped() {
        let f = Fixture::new();
        assert!(matches!(
            f.relaunch().await,
            Err(AppError::RuntimeSmokeFailed(_))
        ));
        f.assert_stopped(1);
        assert_eq!(f.state.inner.lock().unwrap().current_profile, "default");
        assert_eq!(f.state.inner.lock().unwrap().profile_generation, 0);
        assert!(!f.base.join("active_profile").exists());
        assert_eq!(
            replace_managed_policy_dir(None).unwrap(),
            Some(f.second.clone())
        );
    }

    #[tokio::test]
    #[serial]
    async fn commit_publishes_both_generations_sticky_profile_and_runtime_flags() {
        let f = Fixture::new();
        f.stop(false).await.unwrap();
        let work = f.base.join("profiles/work");
        crate::ui_store::set_artifact_sandbox_offline(work.to_str().unwrap(), true).unwrap();
        let sandbox = crate::preview_sandbox::PreviewSandboxHandle::dummy_for_tests(false);
        {
            let mut inner = f.state.inner.lock().unwrap();
            inner.yolo_mode = true;
            inner.preview_sandbox = Some(sandbox.clone());
        }
        let result = commit_profile(
            &f.state,
            mock_backend(),
            "work",
            &work,
            current_managed_policy_dir().as_deref(),
        )
        .unwrap();
        let inner = f.state.inner.lock().unwrap();
        assert_eq!(
            (result.backend_generation, result.profile_generation),
            (2, 1)
        );
        assert_eq!((inner.backend_generation, inner.profile_generation), (2, 1));
        assert_eq!(inner.current_profile, "work");
        assert_eq!(inner.hermes_home, work.to_string_lossy());
        assert_eq!(inner.hermes_home_base, f.base.to_string_lossy());
        assert_eq!(
            profiles::read_active_profile_sticky(&inner.hermes_home_base),
            "work"
        );
        assert!(sandbox.pure_offline() && !inner.yolo_mode);
        assert!(inner.native_gateway.is_some() && inner.dashboard_handle.is_some());
        assert_eq!(
            desktop_control::read().managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Running
        );
    }

    #[cfg(unix)]
    mod gateway {
        use super::*;
        use crate::process::gateway_control::{
            REQUIRED_MANAGED_CAPABILITIES, REQUIRED_TICKET_PURPOSES,
        };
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
  echo "$HERMES_MANAGED_DIR" >> "$0.probes"
  echo '{probe}'
  exit 0
fi
[ "$*" = "--profile default gateway run" ] || exit 9
echo "$HERMES_MANAGED_DIR" >> "$HERMES_HOME/policies"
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
            let record: serde_json::Value =
                serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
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
    }
}
