//! Explicit recovery after an isolated home was removed or replaced.
//! Never use the replacement for IPC, markers, or worker cleanup.

use super::*;
use crate::process::managed_env::PolicySnapshot;

impl LifecycleLock {
    pub(crate) async fn recover_lost_owner(
        &self,
        cached: Option<&ManagedGatewayMeta>,
        target: Option<&PolicySnapshot>,
    ) -> Result<bool, AppError> {
        let Some(owner) = self.lost_owner() else {
            return Ok(false);
        };
        let home = owner
            .isolated_home
            .as_ref()
            .ok_or(AppError::ProfileNotOwner)?;
        if cached.is_some_and(|meta| {
            !meta.peer.exited()
                && (meta.peer != owner.peer
                    || meta.instance_id != owner.instance_id
                    || meta.gateway_home != home.resolved
                    || meta.host_state_dir != self.host)
        }) {
            return Err(AppError::ProfileNotOwner);
        }

        #[cfg(unix)]
        if let Some(moved) = home.renamed_sibling() {
            return self.stop_renamed(owner, moved, target).await.map(|_| true);
        }

        // If there is no authenticated socket left, the OS image must
        // belong to an installed managed release before any signal is sent.
        let guard = self.clone();
        let target = target.cloned();
        tokio::task::spawn_blocking(move || {
            if owner.peer.exited() {
                return Ok(true);
            }
            let root = runtime::runtime_root().join("versions");
            owner
                .peer
                .verify_inside(&root)
                .map_err(AppError::RuntimeUnavailable)?;
            if !guard.lost_owner().is_some_and(|live| {
                live.peer == owner.peer
                    && live.instance_id == owner.instance_id
                    && live.isolated_home == owner.isolated_home
            }) {
                return Err(AppError::ProfileNotOwner);
            }
            if let Some(target) = target {
                target.recheck_target()?;
            }
            #[cfg(unix)]
            owner
                .peer
                .signal(&root, libc::SIGTERM)
                .map_err(AppError::RuntimeUnavailable)?;
            owner
                .peer
                .wait_then_escalate(&root, FORCE_GRACE)
                .map_err(AppError::RuntimeUnavailable)?;
            Ok(true)
        })
        .await
        .map_err(|err| {
            AppError::Internal("恢复内核连接的任务异常结束，请重试".into()).with_raw(err)
        })?
    }

    #[cfg(unix)]
    async fn stop_renamed(
        &self,
        owner: Owner,
        moved: DirectoryId,
        target: Option<&PolicySnapshot>,
    ) -> Result<(), AppError> {
        let original = owner
            .isolated_home
            .as_ref()
            .ok_or(AppError::ProfileNotOwner)?;
        moved.check_location()?;
        let (identity, _) = lifecycle_request(
            &moved.resolved,
            "identify",
            json!({}),
            Some(&owner.peer),
            CONTROL_TIMEOUT,
        )
        .await
        .map_err(control_error)?;
        // Core still reports the spelling used at exec. The socket's parent
        // now has another name but must have exactly the saved file identity.
        if identity["instance_id"] != owner.instance_id
            || identity["runtime_protocol"] != 1
            || identity["hermes_home"].as_str().map(Path::new) != Some(original.resolved.as_path())
            || !matches_birth(&owner.peer, &identity["start_time"])
            || identity.get("sessions_only").is_some_and(|v| v != false)
        {
            return Err(AppError::ProfileNotOwner);
        }
        moved.check_location()?;
        if let Some(target) = target {
            target.recheck_target()?;
        }
        // Keep exclusivity even if the host drops the future after sending.
        let guard = self.clone();
        tokio::spawn(async move {
            let (reply, _) = lifecycle_request(
                &moved.resolved,
                "pause-for-update",
                json!({"force":true}),
                Some(&owner.peer),
                CONTROL_TIMEOUT,
            )
            .await
            .map_err(control_error)?;
            if reply["pausing"] != true && reply["already_stopping"] != true {
                return Err(AppError::ProfileNotOwner);
            }
            tokio::task::spawn_blocking(move || {
                let _guard = guard;
                owner
                    .peer
                    .wait_then_escalate(&runtime::runtime_root(), FORCE_GRACE)
                    .map_err(AppError::RuntimeUnavailable)
            })
            .await
            .map_err(|err| {
                AppError::Internal("恢复内核连接的任务异常结束，请重试".into()).with_raw(err)
            })?
        })
        .await
        .map_err(|err| {
            AppError::Internal("恢复内核连接的任务异常结束，请重试".into()).with_raw(err)
        })?
    }
}
