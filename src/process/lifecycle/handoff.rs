//! Startup recovery for an identified peer that cannot be admitted or
//! drained through the current protocol. Never follow a replacement PID.
use super::*;
use crate::process::managed_env::LaunchEnv;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum UnusableReason {
    Legacy,
    Failed,
}

#[derive(Debug, PartialEq, Eq)]
pub(in crate::process) struct UnusableOwner {
    pub(super) reason: UnusableReason,
    pub(super) home: PathBuf,
    pub(super) peer: Peer,
    pub(super) instance_id: Option<String>,
}

impl UnusableOwner {
    fn describe(&self) -> String {
        let reason = match self.reason {
            UnusableReason::Legacy => "旧版后台内核",
            UnusableReason::Failed => "启动失败的后台内核",
        };
        format!(
            "{reason}（PID {}，路径 {}）",
            self.peer.pid,
            self.peer.executable_path.display()
        )
    }

    pub(super) fn startup_error(&self) -> AppError {
        AppError::DashboardStartup(format!(
            "检测到{}。请先停止该内核。如有守护脚本或计划任务反复启动它，请一并暂停后再重启桌面端。",
            self.describe()
        ))
    }

    pub(in crate::process) fn check_for_boot(
        &self,
        lock: &LifecycleLock,
        env: &LaunchEnv,
        allow_upgrade: bool,
    ) -> Result<(), AppError> {
        env.validate()?;
        if self.home != env.policy.gateway_home()
            || lock.host != runtime::managed_host_state_dir()
            || self.peer.pid == std::process::id()
            || !self.peer.verify()
        {
            return Err(AppError::ProfileNotOwner);
        }
        managed_gateway::ensure_not_global_cli_home(&self.home)?;
        let name = self
            .peer
            .executable_path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(AppError::ProfileNotOwner)?;
        let hermes = runtime::runtime_binary_names().iter().any(|n| n == name)
            || name == format!("hermes{}", std::env::consts::EXE_SUFFIX);
        if !hermes || (!allow_upgrade && self.reason == UnusableReason::Legacy) {
            return Err(self.startup_error());
        }
        Ok(())
    }

    // Staging can take seconds. Recheck every home and the exact OS launch,
    // including the reported state, before sending a stop request.
    async fn recheck(&self, lock: &LifecycleLock, env: &LaunchEnv) -> Result<(), AppError> {
        if !matches!(lock.probe_now().await?, Probe::UnusableOwner(live) if live == *self) {
            return Err(AppError::ProfileNotOwner);
        }
        if process_util::app_exiting() {
            return Err(process_util::app_exiting_error());
        }
        self.check_for_boot(lock, env, true)
    }

    pub(in crate::process) async fn stop_for_boot(
        self,
        lock: &LifecycleLock,
        env: &Arc<LaunchEnv>,
    ) -> Result<(), AppError> {
        // Keep the transaction and policy reservation if boot is cancelled
        // after the stop request but before process exit.
        let guard = lock.clone();
        let env = env.clone();
        tokio::task::spawn_blocking(move || {
            let rt = tokio::runtime::Handle::current();
            if !self.peer.exited() {
                self.stop_verified(&rt, &guard, &env)?;
            }
            rt.block_on(self.wait_for_release(&guard))
        })
        .await
        .map_err(|e| {
            AppError::Internal("等待旧内核退出的任务异常结束，请重试".into()).with_raw(e)
        })?
    }

    fn stop_verified(
        &self,
        rt: &tokio::runtime::Handle,
        lock: &LifecycleLock,
        env: &LaunchEnv,
    ) -> Result<(), AppError> {
        rt.block_on(self.recheck(lock, env))?;
        let root = runtime::runtime_root()
            .canonicalize()
            .map_err(io_error)?
            .join("versions");
        // The legacy pause verb is available on both sockets and Windows
        // pipes. It doesn't require the endpoint/ticket fields of a ready peer.
        let pause = rt.block_on(lifecycle_request(
            &self.home,
            "pause-for-update",
            json!({"force":false}),
            Some(&self.peer),
            Duration::from_secs(2),
        ));
        if self.peer.exited() {
            return Ok(());
        }
        let accepted = matches!(pause, Ok((ref reply, _))
            if reply["pausing"] == true || reply["already_stopping"] == true);
        if !self.peer.executable_path.starts_with(&root) {
            // External Hermes may cooperate but never receives OS signals.
            return if accepted && self.peer.wait(FORCE_GRACE) {
                Ok(())
            } else {
                Err(self.startup_error())
            };
        }
        if !accepted {
            // A missing ACK alone never authorizes a signal. The same
            // unusable peer must still answer identify on the original home.
            rt.block_on(self.recheck(lock, env))?;
            self.request_termination(&root)?;
        }
        self.peer
            .wait_then_escalate(&root, FORCE_GRACE)
            .map_err(AppError::RuntimeUnavailable)
    }

    fn request_termination(&self, root: &Path) -> Result<(), AppError> {
        #[cfg(windows)]
        let _pin = pin_process(self.peer.pid)?;
        self.peer
            .verify_inside(root)
            .map_err(AppError::RuntimeUnavailable)?;
        managed_gateway::write_planned_stop_marker(&self.home, &self.peer)?;
        #[cfg(unix)]
        self.peer
            .signal(root, libc::SIGTERM)
            .map_err(AppError::RuntimeUnavailable)?;
        #[cfg(windows)]
        process_util::terminate_pid_until(
            self.peer.pid,
            false,
            Instant::now() + Duration::from_secs(1),
        );
        Ok(())
    }

    async fn wait_for_release(&self, lock: &LifecycleLock) -> Result<(), AppError> {
        tokio::time::timeout(Duration::from_secs(5), self.wait_for_quiet(lock))
            .await
            .map_err(|_| {
                AppError::DashboardStartup(
                    "等待后台内核释放连接超时，请停止旧守护脚本或计划任务后重试。".into(),
                )
            })?
    }

    async fn wait_for_quiet(&self, lock: &LifecycleLock) -> Result<(), AppError> {
        // A watchdog can leave a short gap before the next listener binds.
        // Require both the control endpoint and gateway.lock to stay free.
        let mut quiet = None;
        loop {
            match lock.probe_now().await? {
                Probe::Absent => {
                    if quiet.get_or_insert_with(Instant::now).elapsed()
                        >= Duration::from_millis(750)
                    {
                        return lock.forget_home();
                    }
                }
                Probe::InTransition => quiet = None,
                Probe::UnusableOwner(next)
                    if next.home == self.home && next.peer.pid != self.peer.pid =>
                {
                    return Err(AppError::DashboardStartup(format!(
                        "检测到{}被外部守护任务重新拉起，阻断了内核升级。请先停止旧守护脚本或计划任务，再重启桌面端。",
                        next.describe()
                    )));
                }
                _ => {
                    return Err(AppError::DashboardStartup(
                        "检测到另一个后台内核，已取消升级。请停止后台内核后重试。".into(),
                    ))
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

#[cfg(windows)]
fn pin_process(pid: u32) -> Result<std::os::windows::io::OwnedHandle, AppError> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: retain the process object across verification and the non-force
    // taskkill request so that Windows cannot reuse its PID in between.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return Err(AppError::ProfileNotOwner);
        }
        Ok(OwnedHandle::from_raw_handle(handle))
    }
}
