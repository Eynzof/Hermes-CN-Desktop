//! Host-initiated changes to the policy of the persistent managed gateway.
//! Ordinary profile selection continues to use the existing multiplexed link.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter};

use super::lifecycle::{self, LifecycleLock};
use super::managed_env::{self, ManagedGatewayScope, PolicySnapshot, PolicyUpdate};
use super::managed_gateway::{self, ManagedBackend, ManagedGatewayMeta};
use crate::commands::{profiles, restart};
use crate::connection::ConnectionMode;
use crate::desktop_control;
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
    let pending = change.stop(app).await?;
    if clear_managed_policy {
        change.policy.replace(None)?;
    }
    desktop_control::confirm_recovery_stop(pending && !clear_managed_policy)
}

/// Drain without a prompt, replace the process policy, then launch and select
/// the profile. This preserves the current gateway scope. Passing
/// `None` clears only the runtime registration, as in
/// [`managed_env::replace_managed_policy_dir`].
///
/// Await to completion on the desktop async runtime. Once shutdown begins,
/// automatic recovery stays disabled until a new connection is committed.
/// A failed switch blocks ordinary launches until another host relaunch
/// commits the pair or recovery explicitly clears the registration.
pub async fn relaunch_managed_gateway_with_policy(
    state: &AppState,
    app: Option<&AppHandle>,
    profile_name: &str,
    managed_dir: Option<PathBuf>,
) -> Result<ManagedPolicyRelaunchResult, AppError> {
    relaunch(state, app, None, profile_name, managed_dir).await
}

/// Switch the scope and policy together, draining any previous owner under
/// the same desktop lifecycle lock. Only `default` is valid in an isolated
/// home. Select [`ManagedGatewayScope::Shared`] explicitly to return to the
/// multiplexed gateway. Recovery semantics match the policy-only operation.
pub async fn relaunch_managed_gateway_with_scope(
    state: &AppState,
    app: Option<&AppHandle>,
    scope: ManagedGatewayScope,
    profile_name: &str,
    managed_dir: Option<PathBuf>,
) -> Result<ManagedPolicyRelaunchResult, AppError> {
    relaunch(state, app, Some(scope), profile_name, managed_dir).await
}

async fn relaunch(
    state: &AppState,
    app: Option<&AppHandle>,
    scope: Option<ManagedGatewayScope>,
    profile_name: &str,
    managed_dir: Option<PathBuf>,
) -> Result<ManagedPolicyRelaunchResult, AppError> {
    if !is_valid_profile_name(profile_name) {
        return Err(AppError::ProfileInvalidName(profile_name.into()));
    }
    let preserve_scope = scope.is_none();
    let target = match scope {
        Some(scope) => PolicySnapshot::prepare_scope(scope, managed_dir)?,
        None => PolicySnapshot::prepare(managed_dir)?,
    };
    if target.isolated().is_some() && profile_name != "default" {
        return Err(AppError::ProfileInvalidName(profile_name.into()));
    }
    let mut change = Change::begin(state).await?;
    if preserve_scope && target.isolated() != managed_env::registered_home().as_ref() {
        return Err(AppError::ProfileNotOwner);
    }
    let root = target.gateway_home();
    let base = root.to_str().ok_or(AppError::ProfileNotOwner)?;
    let home = profiles::profile_hermes_home(base, profile_name);
    check_profile(profile_name, &home)?;
    // Acquiring the OS lock may have waited for a different process.
    target.recheck_target()?;
    {
        let inner = state.inner.lock()?;
        next_profile_generation(&inner)?;
        // Detachment and adoption each invalidate the previous connection.
        inner
            .backend_generation
            .checked_add(2)
            .ok_or(AppError::NotReady)?;
    }
    change.stop_for(app, Some(&target)).await?;
    desktop_control::confirm_recovery_stop(true)?;
    let env = change.policy.install_for_launch(target)?;
    managed_gateway::validate_current_with(&env).await?;
    change.lock.confirm_stopped().await?;
    check_profile(profile_name, &home)?;

    // Only disarm cleanup when the profile and connection are both published.
    let result = managed_gateway::ensure_with(&change.lock, &env, |backend| {
        if backend.handle.ownership_state.as_deref() != Some("managed-detached")
            || !backend
                .handle
                .managed_gateway
                .as_ref()
                .is_some_and(|meta| meta.gateway_home == root && meta.policy == env.policy)
        {
            return Err(AppError::ProfileNotOwner);
        }
        commit_profile(state, backend, profile_name, &home, &env.policy)
    })
    .await?;
    if let Some(app) = app {
        crate::supervisor::ensure_managed_background_tasks_started(app);
    }
    Ok(result)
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
    policy: &managed_env::PolicySnapshot,
) -> Result<ManagedPolicyRelaunchResult, AppError> {
    check_profile(profile, home)?;
    policy.check()?;
    let home = home.to_str().ok_or(AppError::ProfileNotOwner)?;
    let offline = crate::ui_store::artifact_sandbox_offline(home);
    let mut inner = state.inner.lock()?;
    check_owner(&inner)?;
    let root = policy.gateway_home();
    let base = root.to_str().ok_or(AppError::ProfileNotOwner)?;
    if inner.dashboard_handle.is_some()
        || profiles::profile_hermes_home(base, profile) != Path::new(home)
    {
        return Err(AppError::ProfileNotOwner);
    }
    let generation = next_profile_generation(&inner)?;
    let previous = profiles::read_active_profile_sticky(base);
    profiles::write_active_profile_sticky(base, profile)?;
    if let Err(err) = policy
        .check()
        .and_then(|_| desktop_control::commit_policy())
    {
        profiles::write_active_profile_sticky(base, &previous)?;
        return Err(err);
    }
    inner.hermes_home_base = base.to_owned();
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
    policy: PolicyUpdate,
    lock: LifecycleLock,
    _operation: UpdateOperation,
    _restart: restart::RestartGuard<'a>,
    // Fields drop in declaration order. Synchronous listeners must be able
    // to acquire every guard above, on failure and cancellation too.
    notify: AfterChange,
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
            // A failed transition may leave the old selection detached
            // while the registration already describes the new target.
            if let Some(handle) = &inner.dashboard_handle {
                let base = handle
                    .managed_gateway
                    .as_ref()
                    .map_or(&lock.home, |meta| &meta.gateway_home);
                if Path::new(&inner.hermes_home_base) != base {
                    return Err(AppError::ProfileNotOwner);
                }
            }
            inner
                .backend_generation
                .checked_add(1)
                .ok_or(AppError::NotReady)?;
        }
        Ok(Self {
            state,
            notify: AfterChange(
                None,
                Some(std::fs::File::open(lock.host.join("lifecycle.lock"))?),
            ),
            policy: PolicyUpdate::begin()?,
            lock,
            _operation: operation,
            _restart: restart,
        })
    }

    async fn stop(&mut self, app: Option<&AppHandle>) -> Result<bool, AppError> {
        self.stop_for(app, None).await
    }

    async fn stop_for(
        &mut self,
        app: Option<&AppHandle>,
        target: Option<&PolicySnapshot>,
    ) -> Result<bool, AppError> {
        // Persist the fail-closed intent *before* the first destructive step.
        // This covers a failed policy write, probe, launch, or dropped future.
        let pending = desktop_control::begin_recovery()?;
        if let Some(app) = app {
            let app = app.clone();
            self.notify.0 = Some(Box::new(move || {
                let _ = app.emit("managed-runtime-changed", ());
                crate::tray::sync_menu_from_runtime(&app);
            }));
        }
        if let Some(target) = target {
            target.recheck_target()?;
        }
        let cached = self
            .state
            .inner
            .lock()?
            .dashboard_handle
            .as_ref()
            .and_then(|handle| handle.managed_gateway.clone());
        let owner = if self
            .lock
            .recover_lost_owner(cached.as_ref(), target)
            .await?
        {
            None
        } else if let Some(meta) = cached.filter(|meta| !meta.peer.exited()) {
            Some(meta)
        } else {
            managed_gateway::discover_for_drain(&self.lock).await?
        };
        // Discovery may have waited for a detached owner's control socket.
        // A lost target must not send even the first pause request.
        if let Some(target) = target {
            target.recheck_target()?;
        }
        if let Some(meta) = owner {
            drain(&self.lock, &meta).await?;
        } else {
            self.lock.confirm_stopped().await?;
        }
        restart::detach_dashboard(self.state)?;
        Ok(pending)
    }
}

// Use a separate open of the stable lock inode. An abandoned force drain
// can still hold a clone of the original lock in its blocking worker.
struct AfterChange(Option<Box<dyn FnOnce() + Send>>, Option<std::fs::File>);

impl Drop for AfterChange {
    fn drop(&mut self) {
        let (Some(notify), Some(file)) = (self.0.take(), self.1.take()) else {
            return;
        };
        if fs2::FileExt::try_lock_exclusive(&file).is_ok() {
            drop(file);
            notify();
            return;
        }
        // Waiting here could deadlock the executor that the worker uses.
        if let Err(err) = std::thread::Builder::new()
            .name("gateway-notify".into())
            .spawn(move || {
                if let Err(err) = fs2::FileExt::lock_exclusive(&file) {
                    log::error!("Could not confirm lifecycle lock release: {err}");
                    return;
                }
                drop(file);
                notify();
            })
        {
            log::error!("Could not schedule gateway notification: {err}");
        }
    }
}

async fn drain(lock: &LifecycleLock, meta: &ManagedGatewayMeta) -> Result<(), AppError> {
    // drain(..., None) cancels on busy. Use the same verified force path as
    // the dialog, retaining the identity, Kanban and final exit checks.
    lifecycle::drain_with(lock, meta, |_| async { lifecycle::Decision::Force }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop_control::ManagedRuntimeDesiredState;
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
        _reset: managed_env::TestReset,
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
                _reset: managed_env::TestReset,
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
        let lock = runtime::runtime_root().join("desktop-control.lock");
        let _ = fs::remove_file(&lock);
        fs::create_dir(lock).unwrap();
        assert!(matches!(f.stop(true).await, Err(err) if err.code() == "file_error"));
        assert!(matches!(f.relaunch().await, Err(err) if err.code() == "file_error"));
        f.assert_untouched();
    }

    #[tokio::test]
    #[serial]
    async fn failed_running_intent_write_restores_sticky_and_leaves_backend_detached() {
        let f = Fixture::new();
        f.stop(false).await.unwrap();
        let lock = runtime::runtime_root().join("desktop-control.lock");
        let _ = fs::remove_file(&lock);
        fs::create_dir(lock).unwrap();
        let result = commit_profile(
            &f.state,
            mock_backend(),
            "work",
            &f.base.join("profiles/work"),
            &managed_env::LaunchEnv::for_drain().policy,
        );
        assert!(matches!(result, Err(err) if err.code() == "file_error"));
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
            &managed_env::LaunchEnv::for_drain().policy,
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
    mod gateway;
    mod recovery;
}
