//! Core binds the control endpoint and profile lock in HERMES_HOME. The
//! desktop transaction, launch record and isolated locator stay host-wide.

use super::*;
use crate::process::managed_env::{registered_home, DirectoryId, LaunchEnv};

#[derive(serde::Deserialize, PartialEq, Eq)]
struct Owner {
    peer: Peer,
    instance_id: String,
    #[serde(default)]
    isolated_home: Option<DirectoryId>,
}

impl Owner {
    fn home<'a>(&'a self, lock: &'a LifecycleLock) -> &'a Path {
        self.isolated_home
            .as_ref()
            .map_or(&lock.home, |id| &id.resolved)
    }

    fn verify_scope(&self, lock: &LifecycleLock, env: &LaunchEnv) -> Result<(), AppError> {
        env.validate()?;
        if self.peer.pid == std::process::id()
            || self.instance_id.is_empty()
            || lock.host != runtime::managed_host_state_dir()
            || self.isolated_home.as_ref() != env.policy.isolated()
            || self.home(lock) != env.policy.gateway_home()
        {
            return Err(AppError::ProfileNotOwner);
        }
        Ok(())
    }
}

pub(crate) async fn probe(home: &Path) -> Result<Probe, AppError> {
    probe_with_owner(home, None).await?.compatible()
}

impl OwnerProbe {
    fn compatible(self) -> Result<Probe, AppError> {
        match self {
            Probe::Absent => Ok(Probe::Absent),
            Probe::InTransition => Ok(Probe::InTransition),
            Probe::Ready(owner) => Ok(Probe::Ready(owner)),
            Probe::UnusableOwner(owner) => Err(owner.startup_error()),
        }
    }

    pub(in crate::process) fn into_ready(self) -> Result<Option<Identified>, AppError> {
        match self.compatible()? {
            Probe::Ready(owner) => Ok(Some(*owner)),
            Probe::Absent => Ok(None),
            Probe::InTransition => Err(AppError::NotReady),
        }
    }
}

async fn probe_with_owner(home: &Path, expected: Option<&Owner>) -> Result<OwnerProbe, AppError> {
    if !home.try_exists().map_err(io_error)? {
        return Ok(Probe::Absent);
    }
    let peer = expected.map(|owner| &owner.peer);
    let (value, pid) =
        match lifecycle_request(home, "identify", json!({}), peer, Duration::from_secs(2)).await {
            Ok(reply) => reply,
            Err(ControlError::ControlSocketMissing(_)) => return Ok(Probe::Absent),
            Err(ControlError::StaleOwner(msg)) if msg == "gateway pipe absent" => {
                return Ok(Probe::Absent)
            }
            Err(ControlError::Timeout(_)) => return Ok(Probe::InTransition),
            Err(ControlError::Io(message))
                if matches!(
                    message.as_str(),
                    "gateway closed the control pipe"
                        | "gateway closed the control socket"
                        | "gateway closed the control connection"
                ) =>
            {
                return Ok(Probe::InTransition)
            }
            Err(err) => return Err(control_error(err)),
        };
    // Check the launch even for starting/draining replies. decode_probe
    // intentionally discards the descriptor until the gateway is ready.
    if expected.is_some_and(|owner| {
        value["instance_id"] != owner.instance_id
            || value["runtime_protocol"] != 1
            || !matches_birth(&owner.peer, &value["start_time"])
    }) {
        return Err(AppError::ProfileNotOwner);
    }
    decode_probe(home, value, pid)
}

impl LifecycleLock {
    fn locator(&self) -> PathBuf {
        self.host.join("isolated-gateway-home.json")
    }

    // Publish before spawn so even a desktop crash between exec and the
    // first identify cannot hide the isolated socket from the next boot.
    // This hint never supplies credentials or authorizes adoption.
    pub(crate) fn remember_home(&self, home: &DirectoryId) -> Result<(), AppError> {
        write_record(&self.locator(), home)
    }

    fn owner(&self) -> Option<Owner> {
        fs::read(self.owner_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Owner>(&bytes).ok())
            .filter(|record| !record.peer.exited() && record.peer.verify())
    }

    fn homes(&self) -> Result<Vec<PathBuf>, AppError> {
        // These are hints for finding the previous owner, never launch
        // targets. Do not follow a replaced locator or open its replacement.
        let path = self.locator();
        let recorded = match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => {
                serde_json::from_slice::<DirectoryId>(&fs::read(&path).map_err(io_error)?).ok()
            }
            Ok(_) => None,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(io_error(e)),
        };
        let mut homes = vec![self.home.clone()];
        for home in [
            recorded,
            self.owner().and_then(|o| o.isolated_home),
            registered_home(),
        ]
        .into_iter()
        .flatten()
        {
            if home.check_location().is_ok() && !homes.contains(&home.resolved) {
                homes.push(home.resolved);
            }
        }
        Ok(homes)
    }

    fn lost_owner(&self) -> Option<Owner> {
        self.owner().filter(|owner| {
            owner
                .isolated_home
                .as_ref()
                .is_some_and(|home| home.check_location().is_err())
        })
    }

    pub(crate) fn verify_home(&self, meta: &ManagedGatewayMeta) -> Result<(), AppError> {
        if meta.host_state_dir != self.host || !self.homes()?.contains(&meta.gateway_home) {
            return Err(AppError::ProfileNotOwner);
        }
        if meta.gateway_home != self.home && !meta.peer.exited() {
            let owner = self.owner().ok_or(AppError::ProfileNotOwner)?;
            if owner.peer != meta.peer
                || owner.instance_id != meta.instance_id
                || !owner.isolated_home.is_some_and(|home| {
                    home.resolved == meta.gateway_home && home.check_location().is_ok()
                })
            {
                return Err(AppError::ProfileNotOwner);
            }
        }
        Ok(())
    }

    // A missing socket alone is not proof of exit. Core holds gateway.lock
    // during startup and teardown, even with a separate runtime directory.
    pub(super) fn gateway_locked(&self) -> Result<bool, AppError> {
        for home in self.homes()? {
            let path = home.join("gateway.lock");
            match OpenOptions::new().read(true).write(true).open(path) {
                Ok(file) if !try_lock(&file)? => return Ok(true),
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(io_error(e)),
            }
        }
        Ok(false)
    }

    async fn probe_owner(&self, expected: Option<&Owner>) -> Result<OwnerProbe, AppError> {
        let result = self.probe_control_and_owner(expected).await?;
        if matches!(result, Probe::Absent) && self.gateway_locked()? {
            return Ok(Probe::InTransition);
        }
        Ok(result)
    }

    async fn probe_control_and_owner(
        &self,
        expected: Option<&Owner>,
    ) -> Result<OwnerProbe, AppError> {
        // An unreachable verified peer still excludes every other launch.
        // Only explicit recovery may stop it without the original socket.
        if self.lost_owner().is_some() {
            return Err(AppError::ProfileNotOwner);
        }
        let mut result = Probe::Absent;
        for home in self.homes()? {
            let probe = probe_with_owner(&home, expected).await?;
            if !matches!(probe, Probe::Absent) {
                if !matches!(result, Probe::Absent)
                    || expected.is_some_and(|owner| owner.home(self) != home)
                {
                    return Err(AppError::ProfileNotOwner);
                }
                result = probe;
            }
        }
        if let Some(owner) = self.owner() {
            if expected.is_some_and(|initial| initial != &owner) {
                return Err(AppError::ProfileNotOwner);
            }
            match &result {
                Probe::Ready(live) if live.peer != owner.peer || live.home != owner.home(self) => {
                    return Err(AppError::ProfileNotOwner);
                }
                Probe::UnusableOwner(live)
                    if live.peer != owner.peer
                        || live.home != owner.home(self)
                        || live.instance_id.as_deref() != Some(&owner.instance_id) =>
                {
                    return Err(AppError::ProfileNotOwner);
                }
                Probe::Absent => return Ok(Probe::InTransition),
                _ => {}
            }
        }
        Ok(result)
    }

    pub async fn ready(&self) -> Result<Option<Identified>, AppError> {
        self.wait_for_owner(None).await?.into_ready()
    }

    pub(in crate::process) async fn probe_for_boot(&self) -> Result<OwnerProbe, AppError> {
        self.wait_for_owner(None).await
    }

    pub(super) async fn probe_now(&self) -> Result<OwnerProbe, AppError> {
        self.probe_owner(None).await
    }

    // An uncached full quit may meet Core mid-drain, including after the
    // listener went away. Pin this launch throughout the cooperative wait.
    pub(crate) async fn ready_for_quit(
        &self,
        env: &Arc<LaunchEnv>,
        deadline: Instant,
    ) -> Result<Option<Identified>, AppError> {
        let Some(owner) = self.owner() else {
            return Ok(None);
        };
        owner.verify_scope(self, env)?;
        if let Ok(result) =
            tokio::time::timeout_at(deadline.into(), self.wait_for_owner(Some(&owner))).await
        {
            return result?.into_ready();
        }

        let guard = self.clone();
        let env = env.clone();
        tokio::task::spawn_blocking(move || {
            if owner.peer.exited() {
                return Ok(());
            }
            owner.verify_scope(&guard, &env)?;
            if guard.owner().as_ref() != Some(&owner) {
                return Err(AppError::ProfileNotOwner);
            }
            let root = runtime::runtime_root().join("versions");
            owner
                .peer
                .verify_inside(&root)
                .map_err(AppError::RuntimeUnavailable)?;
            log::warn!(
                "Recorded gateway {} still in transition at full quit deadline",
                owner.peer.pid
            );
            owner
                .peer
                .wait_then_escalate(&root, Duration::ZERO)
                .map_err(AppError::RuntimeUnavailable)
        })
        .await
        .map_err(|err| {
            AppError::Internal("检查内核状态的任务异常结束，请重试".into()).with_raw(err)
        })??;
        Ok(None)
    }

    async fn wait_for_owner(&self, quitting: Option<&Owner>) -> Result<OwnerProbe, AppError> {
        let started = Instant::now();
        let deadline = started + READY_TIMEOUT;
        loop {
            match self.probe_owner(quitting).await? {
                Probe::InTransition => {}
                result => return Ok(result),
            }
            if quitting.is_none() && process_util::app_exiting() {
                return Err(process_util::app_exiting_error());
            }
            if Instant::now() >= deadline {
                return Err(AppError::DashboardStartup(
                    "网关仍在启动或退出，未改动运行时".into(),
                ));
            }
            let delay = if quitting.is_some() {
                POLL
            } else {
                readiness_delay(started.elapsed())
            };
            tokio::time::sleep(delay).await;
        }
    }

    pub async fn confirm_stopped(&self) -> Result<(), AppError> {
        self.confirm_stopped_inner(false).await
    }

    pub(super) async fn confirm_stopped_for_quit(&self) -> Result<(), AppError> {
        // The kernel can release the last file reference after the peer exits.
        // This window is also bounded by the outer full-quit timeout.
        tokio::time::timeout(Duration::from_millis(750), self.confirm_stopped_inner(true))
            .await
            .map_err(|_| AppError::RuntimeUnavailable("退出时等待网关释放锁超时".into()))?
    }

    async fn confirm_stopped_inner(&self, retry_lock: bool) -> Result<(), AppError> {
        // Retry only a lone lock. A new owner or listener always fails closed.
        while matches!(self.probe_control_and_owner(None).await?, Probe::Absent) {
            if !self.gateway_locked()? {
                return self.forget_home();
            }
            if !retry_lock {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Err(AppError::RuntimeUnavailable(
            "检测到另一个网关，已取消更改".into(),
        ))
    }

    pub(crate) fn forget_home(&self) -> Result<(), AppError> {
        match fs::remove_file(self.locator()) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_error(e)),
        }
    }
}

mod recovery;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::managed_env::{
        replace_managed_gateway_scope, ManagedGatewayScope, TestReset,
    };

    #[tokio::test]
    #[serial_test::serial]
    async fn a_restarted_desktop_checks_the_isolated_lock_even_without_a_socket() {
        let _reset = TestReset;
        let temp = tempfile::tempdir().unwrap();
        let isolated = temp.path().join("solo");
        fs::create_dir(&isolated).unwrap();
        let host = temp.path().join("host");
        let shared = temp.path().join("shared");
        replace_managed_gateway_scope(ManagedGatewayScope::Isolated(isolated.clone()), None)
            .unwrap();
        let first = LifecycleLock::at(shared.clone(), host.clone())
            .await
            .unwrap();
        first.remember_home(&registered_home().unwrap()).unwrap();
        let core = File::create(isolated.join("gateway.lock")).unwrap();
        core.lock_exclusive().unwrap();
        drop(first);
        drop(TestReset);
        let next = LifecycleLock::at(shared, host).await.unwrap();
        assert!(next.confirm_stopped().await.is_err());
        assert!(next.locator().exists());
        drop(core);
        next.confirm_stopped().await.unwrap();
        assert!(!next.locator().exists());
    }
}
