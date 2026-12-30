//! Persistent launch evidence. A control socket alone does not prove which
//! release, policy or profile mode started the peer.

use super::*;

#[derive(Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub(super) struct Provenance {
    pub(super) instance_id: String,
    pub(super) runtime_version: String,
    kernel_version: String,
    pub(super) source_commit: Option<String>,
    artifact_sha256: Option<String>,
    local_dirty_hash: Option<String>,
    pub(super) executable_path: PathBuf,
    bundled_env_hash: String,
    // A new directory at the same spelling cannot prove the old peer used it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    policy_file_id: Option<(u64, u64)>,
    // Absence is exactly the original shared, multiplexed wire format.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    isolated_home: Option<DirectoryId>,
    pub(super) peer: Peer,
}

impl Provenance {
    pub(super) fn read(path: &Path) -> Option<Self> {
        serde_json::from_slice(&fs::read(path).ok()?).ok()
    }

    #[cfg(all(test, unix))]
    pub(super) fn current(instance_id: String, peer: Peer) -> Option<Self> {
        Some(Self::from_record(
            runtime::read_current_record()?,
            instance_id,
            peer,
        ))
    }

    #[cfg(all(test, unix))]
    pub(super) fn from_record(
        record: runtime::RuntimeInstallRecord,
        instance_id: String,
        peer: Peer,
    ) -> Self {
        Self::with_env(record, instance_id, peer, &LaunchEnv::for_drain())
    }

    pub(super) fn with_env(
        record: runtime::RuntimeInstallRecord,
        instance_id: String,
        peer: Peer,
        env: &LaunchEnv,
    ) -> Self {
        Self {
            instance_id,
            runtime_version: record.runtime_version,
            kernel_version: record.kernel_version,
            source_commit: record.source_commit,
            artifact_sha256: record.artifact_sha256,
            local_dirty_hash: record.local_dirty_hash,
            executable_path: canonicalize_loose(Path::new(&record.executable_path)),
            bundled_env_hash: env.hash.clone(),
            policy_file_id: env.policy.file_id(),
            isolated_home: env.policy.isolated().cloned(),
            peer,
        }
    }
}

pub(crate) fn recorded_owner_alive() -> bool {
    let path = runtime::managed_host_state_dir().join("managed-gateway-owner.json");
    Provenance::read(&path).is_some_and(|owner| !owner.peer.exited() && owner.peer.verify())
}

impl ManagedGatewayMeta {
    pub(crate) fn recorded_owner(&self, lock: &LifecycleLock) -> bool {
        self.host_state_dir == lock.host
            && self.peer.pid != std::process::id()
            && self.peer.verify()
            && Provenance::read(&lock.owner_path()).is_some_and(|record| {
                record.instance_id == self.instance_id
                    && record.peer == self.peer
                    && record.isolated_home.as_ref() == self.policy.isolated()
            })
    }

    // An attached boot may have released the lock between discovery and
    // publication. Require the same isolated proof under the reacquired lock.
    pub(crate) fn check_publication(
        &self,
        lock: &LifecycleLock,
        env: &LaunchEnv,
    ) -> Result<(), AppError> {
        if self.policy.isolated().is_some() {
            let record = runtime::read_current_record().ok_or(AppError::ProfileNotOwner)?;
            let expected =
                Provenance::with_env(record, self.instance_id.clone(), self.peer.clone(), env);
            if Provenance::read(&lock.owner_path()).as_ref() != Some(&expected) {
                return Err(AppError::ProfileNotOwner);
            }
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    #[serial_test::serial]
    fn legacy_record_round_trips_without_scope_bytes() {
        let peer = Peer::read(std::process::id()).unwrap();
        let raw = format!(
            r#"{{"instance_id":"a","runtime_version":"r","kernel_version":"k","source_commit":null,"artifact_sha256":null,"local_dirty_hash":null,"executable_path":"/runtime","bundled_env_hash":"legacy","peer":{}}}"#,
            serde_json::to_string(&peer).unwrap()
        );
        let record: Provenance = serde_json::from_str(&raw).unwrap();
        assert!(record.isolated_home.is_none());
        assert_eq!(serde_json::to_string(&record).unwrap(), raw);
    }
}
