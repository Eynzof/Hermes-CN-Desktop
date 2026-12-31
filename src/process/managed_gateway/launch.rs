//! Own the exact child handle through admission. A detached gateway only
//! outlives the caller once publication has succeeded.

use super::*;
use crate::state::set_runtime_exit_code;

// Discovery and drain clone peer metadata, never the right to publish a
// child. The original DashboardHandle carries that right across boot tasks.
impl Clone for ManagedGatewayMeta {
    fn clone(&self) -> Self {
        Self {
            pending: None,
            peer: self.peer.clone(),
            policy: self.policy.clone(),
            exit_code: self.exit_code.clone(),
            gateway_home: self.gateway_home.clone(),
            host_state_dir: self.host_state_dir.clone(),
            instance_id: self.instance_id.clone(),
            native_client: self.native_client.clone(),
        }
    }
}

impl ManagedGatewayMeta {
    pub(crate) fn unexpected_exit_code(&self) -> Option<i32> {
        match self.exit_code.load(Ordering::Acquire) {
            RUNNING | PLANNED_DRAIN => None,
            code => Some(code),
        }
    }
}

impl ManagedBackend {
    pub(crate) fn take_pending(&mut self) -> Option<Box<PendingChild>> {
        self.handle.managed_gateway.as_mut()?.pending.take()
    }
}

pub(crate) async fn ensure_with<T>(
    lock: &LifecycleLock,
    env: &Arc<LaunchEnv>,
    publish: impl FnOnce(ManagedBackend) -> Result<T, AppError>,
) -> Result<T, AppError> {
    set_runtime_exit_code(None);
    let mut backend = acquire_pending(lock, env, || {}).await?;
    let pending = backend.take_pending();
    let result = publish(backend)?;
    if let Some(child) = pending {
        child.detach();
    }
    Ok(result)
}

pub(super) async fn spawn_for_admission(
    lock: &LifecycleLock,
    env: &Arc<LaunchEnv>,
    record: runtime::RuntimeInstallRecord,
    mut cmd: Command,
    effective_path: &std::ffi::OsStr,
    on_spawn: impl FnOnce(),
) -> Result<ManagedBackend, AppError> {
    set_runtime_exit_code(None);
    let mut pending = {
        let gate = process_util::spawn_gate();
        if *gate {
            return Err(process_util::app_exiting_error());
        }
        env.validate()?;
        if let Some(home) = env.policy.isolated() {
            lock.remember_home(home)?;
        } else {
            lock.forget_home()?;
        }
        let child = spawn_detached(&mut cmd)
            .map_err(|e| AppError::DashboardStartup(crate::spawn_error::describe(&cmd, &e)))?;
        PendingChild {
            child: Some(child),
            lock: lock.clone(),
            _env: env.clone(),
            exit: Arc::new(AtomicI32::new(RUNNING)),
        }
    };
    crate::path_resolver::mark_applied_to_runtime(effective_path);
    let start = Instant::now();
    on_spawn();
    let mut exited_since = None;
    loop {
        // Drop the exact unpublished child and release the lifecycle lock
        // before full quit looks for a previously admitted gateway.
        if process_util::app_exiting() {
            return Err(process_util::app_exiting_error());
        }
        // A competing gateway may have won the Core lock or a launcher
        // delegated to another process. Never signal the discovered PID.
        if let Some(ready) = lock.ready().await? {
            env.validate()?;
            if ready.home != env.policy.gateway_home() {
                return Err(AppError::ProfileNotOwner);
            }
            let child = pending.child.as_mut().unwrap();
            let ours = child.id() == ready.peer.pid && child.try_wait()?.is_none();
            let launched = ours.then(|| Launched {
                pid: child.id(),
                exit_code: pending.exit.clone(),
                record,
            });
            let live = discover(lock, ready, launched, env).await?;
            let mut backend = live.admit(lock).await?;
            if ours {
                let meta = backend
                    .handle
                    .managed_gateway
                    .as_mut()
                    .ok_or(AppError::ProfileNotOwner)?;
                meta.pending = Some(Box::new(pending));
            }
            return Ok(backend);
        }
        if let Some(status) = pending.child.as_mut().unwrap().try_wait()? {
            if exited_since.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(2) {
                set_runtime_exit_code(status.code());
                let code = status.code().unwrap_or(-1);
                return Err(AppError::DashboardStartup(format!(
                    "托管网关提前退出（{code}），请检查日志"
                )));
            }
        }
        if start.elapsed() >= MANAGED_GATEWAY_READY_TIMEOUT {
            return Err(AppError::DashboardStartup(
                "托管网关启动超时，请检查日志".into(),
            ));
        }
        tokio::time::sleep(lifecycle::readiness_delay(start.elapsed())).await;
    }
}

pub(crate) struct PendingChild {
    child: Option<Child>,
    // The future can be dropped at any await, in any executor. The OS
    // transaction must survive until even a not-yet-bound child is reaped.
    pub(crate) lock: LifecycleLock,
    _env: Arc<LaunchEnv>,
    exit: Arc<AtomicI32>,
}

impl PendingChild {
    pub(crate) fn detach(mut self) {
        let exit = self.exit.clone();
        let mut child = self.child.take().unwrap();
        std::thread::spawn(move || {
            let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
            exit.store(code, Ordering::Release);
        });
    }
}

impl Drop for PendingChild {
    fn drop(&mut self) {
        let Some(mut child) = self.child.take() else {
            return;
        };
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        // This is our unreaped Child (a kernel handle on Windows), including
        // during exec. Do not rediscover by home, image, or PID for cleanup.
        if let Err(error) = child.kill() {
            log::warn!("Failed to terminate unpublished child: {error}");
        }
        if let Err(error) = child.wait() {
            log::error!("Could not confirm unpublished child exit: {error}");
            if let Err(err) = crate::desktop_control::begin_recovery() {
                log::error!("Cannot persist unresolved stop: {err}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::managed_env::{replace_managed_policy_dir, TestReset};
    use crate::win_console::HideConsoleWindow;
    use serial_test::serial;

    #[test]
    #[serial]
    fn review_supervisor_only_records_the_current_unplanned_exit() {
        let tmp = tempfile::tempdir().unwrap();
        let _root = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, tmp.path());
        let state = crate::state::AppState::new();
        let meta = ManagedGatewayMeta {
            pending: None,
            peer: Peer {
                pid: 42,
                start_time: 1,
                executable_path: tmp.path().join("demo"),
            },
            policy: PolicySnapshot::capture().unwrap(),
            exit_code: Arc::new(AtomicI32::new(RUNNING)),
            gateway_home: tmp.path().to_owned(),
            host_state_dir: tmp.path().to_owned(),
            instance_id: "demo".into(),
            native_client: crate::state::test_native_client("http://127.0.0.1:9120"),
        };
        let slot = state.inner.lock().unwrap().last_runtime_exit_code;
        for (generation, code, expected) in [
            (0, RUNNING, None),
            (0, PLANNED_DRAIN, None),
            (1, 23, None),
            (0, -1073741515, Some(-1073741515)),
            (0, 0, Some(0)),
        ] {
            *slot.lock().unwrap() = None;
            meta.exit_code.store(code, Ordering::Release);
            let planned = crate::supervisor::observe_gateway_exit(&state, generation, &meta);
            assert_eq!(planned, code == PLANNED_DRAIN);
            let actual = slot.lock().unwrap().take();
            assert_eq!(actual, expected);
        }
    }

    #[test]
    #[serial]
    fn admission_preserves_zero_and_signed_exit_codes_until_ready() {
        let state = crate::state::AppState::new();
        let slot = state.inner.lock().unwrap().last_runtime_exit_code;
        for code in [Some(0), Some(-1073741515), None] {
            set_runtime_exit_code(code);
            assert_eq!(*slot.lock().unwrap(), code);
        }
    }

    #[test]
    #[serial]
    fn pending_process() {
        if std::env::var_os("HERMES_TEST_PENDING_LAUNCH").is_some() {
            std::thread::sleep(Duration::from_secs(20));
        }
    }

    #[tokio::test]
    #[serial]
    async fn cancellation_reaps_only_our_exact_child_before_unlock() {
        let tmp = tempfile::tempdir().unwrap();
        let previous = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
        let lock = LifecycleLock::acquire().await.unwrap();
        if let Some(previous) = previous {
            std::env::set_var(runtime::RUNTIME_ROOT_ENV, previous);
        } else {
            std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
        }
        let spawn = || {
            Command::new(std::env::current_exe().unwrap())
                .hide_console_window()
                .args([
                    "--exact",
                    "process::managed_gateway::launch::tests::pending_process",
                ])
                .env("HERMES_TEST_PENDING_LAUNCH", "1")
                .stdout(Stdio::null())
                .spawn()
                .unwrap()
        };
        let mut other = spawn();
        let child = spawn();
        let pid = child.id();
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(lock.host.join("lifecycle.lock"))
            .unwrap();
        let pending = PendingChild {
            child: Some(child),
            lock,
            _env: LaunchEnv::for_drain(),
            exit: Arc::new(AtomicI32::new(RUNNING)),
        };
        assert!(fs2::FileExt::try_lock_exclusive(&file).is_err());
        drop(pending);
        let alive = other.try_wait().unwrap().is_none();
        let _ = other.kill();
        other.wait().unwrap();
        assert!(alive);
        assert!(Peer::read(pid).is_none());
        fs2::FileExt::try_lock_exclusive(&file).unwrap();
    }

    #[test]
    #[serial]
    fn required_directory_is_pinned_even_across_same_path_replacement() {
        let _reset = TestReset;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("policy");
        fs::create_dir(&dir).unwrap();
        replace_managed_policy_dir(Some(dir.clone())).unwrap();
        let before = PolicySnapshot::capture().unwrap();
        fs::rename(&dir, tmp.path().join("old")).unwrap();
        assert!(before.check().is_err());
        let smoke = Command::new(std::env::current_exe().unwrap())
            .hide_console_window()
            .arg("--list")
            .envs(crate::process::managed_env::policy_env())
            .output();
        assert_eq!(smoke.unwrap_err().kind(), std::io::ErrorKind::InvalidInput);
        fs::create_dir(&dir).unwrap();
        assert!(before.check().is_err());
        replace_managed_policy_dir(Some(dir)).unwrap();
        assert!(before.check().is_err());
    }
}
