//! Core binds the control endpoint and profile lock in HERMES_HOME. The
//! desktop transaction, launch record and isolated locator stay host-wide.

use super::*;
use crate::process::managed_env::{registered_home, DirectoryId};

#[derive(serde::Deserialize)]
struct Owner {
    peer: Peer,
    instance_id: String,
    #[serde(default)]
    isolated_home: Option<DirectoryId>,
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

    async fn probe_owner(&self) -> Result<Probe, AppError> {
        // An unreachable verified peer still excludes every other launch.
        // Only explicit recovery may stop it without the original socket.
        if self.lost_owner().is_some() {
            return Err(AppError::ProfileNotOwner);
        }
        let mut result = Probe::Absent;
        for home in self.homes()? {
            let probe = probe(&home).await?;
            if !matches!(probe, Probe::Absent) {
                if !matches!(result, Probe::Absent) {
                    return Err(AppError::ProfileNotOwner);
                }
                result = probe;
            }
        }
        if let Some(owner) = self.owner() {
            let home = owner
                .isolated_home
                .as_ref()
                .map_or(&self.home, |id| &id.resolved);
            match &result {
                Probe::Ready(live) if live.peer != owner.peer || &live.home != home => {
                    return Err(AppError::ProfileNotOwner);
                }
                Probe::Absent => return Ok(Probe::InTransition),
                _ => {}
            }
        }
        if matches!(result, Probe::Absent) && self.gateway_locked()? {
            return Ok(Probe::InTransition);
        }
        Ok(result)
    }

    pub async fn ready(&self) -> Result<Option<Identified>, AppError> {
        let deadline = Instant::now() + READY_TIMEOUT;
        loop {
            match self.probe_owner().await? {
                Probe::Ready(owner) => return Ok(Some(*owner)),
                Probe::Absent => return Ok(None),
                Probe::InTransition => {}
            }
            if process_util::app_exiting() {
                return Err(process_util::app_exiting_error());
            }
            if Instant::now() >= deadline {
                return Err(AppError::DashboardStartup(
                    "网关仍在启动或退出，未改动运行时".into(),
                ));
            }
            tokio::time::sleep(POLL).await;
        }
    }

    pub async fn confirm_stopped(&self) -> Result<(), AppError> {
        if !matches!(self.probe_owner().await?, Probe::Absent) {
            return Err(AppError::RuntimeUnavailable(
                "检测到另一个网关，已取消更改".into(),
            ));
        }
        self.forget_home()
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
