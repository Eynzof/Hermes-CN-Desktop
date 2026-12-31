//! Full quit is already confirmed. Share the running Core's two-phase
//! pause protocol without a second UI prompt or a cancellation on exit.

use super::*;
use crate::process::managed_env::LaunchEnv;

pub(crate) async fn drain_for_quit(
    lock: &LifecycleLock,
    env: &Arc<LaunchEnv>,
    cached: Option<ManagedGatewayMeta>,
) -> Result<(), AppError> {
    // Discovery and pause share the cooperative budget. Keep the rest of
    // the outer 8s for verified tree termination and worker cleanup.
    let deadline = Instant::now() + Duration::from_secs(4);
    let meta = match cached {
        Some(meta) => Some(meta),
        None => managed_gateway::discover_for_quit(lock, env, deadline).await?,
    };
    if let Some(meta) = meta {
        env.validate()?;
        if meta.gateway_home != env.policy.gateway_home() || !meta.recorded_owner(lock) {
            return Err(AppError::ProfileNotOwner);
        }
        lock.verify_home(&meta)?;
        let idle = wait_for_idle(&meta, |_| async { Decision::Force }, DrainIntent::FullQuit);
        match tokio::time::timeout_at(deadline.into(), idle).await {
            Ok(Ok(Stop::Exited)) => {}
            Ok(Ok(Stop::Force)) => {
                // The committed force path already reclaims workers.
                force_stop(lock, &meta, Some(deadline)).await?;
                return lock.confirm_stopped_for_quit().await;
            }
            Ok(Err(error)) => return Err(error),
            Ok(Ok(Stop::Draining)) | Err(_) => {
                let guard = lock.clone();
                tokio::task::spawn_blocking(move || wait_for_exit(&guard, &meta, deadline))
                    .await
                    .map_err(|err| {
                        AppError::Internal("停止内核的任务异常结束，请重试".into()).with_raw(err)
                    })??;
            }
        }
    }
    lock.confirm_stopped_for_quit().await?;
    env.validate()?;
    let home = env.policy.gateway_home();
    let guard = lock.clone();
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        process_util::stop_kanban_workers_until(
            &home.to_string_lossy(),
            Instant::now() + Duration::from_secs(2),
        );
    })
    .await
    .map_err(|err| AppError::Internal("停止内核的任务异常结束，请重试".into()).with_raw(err))
}

// Losing the listener can precede SessionDB close. Wait for the process
// itself, then recheck the exact launch and containment before escalation.
pub(super) fn wait_for_exit(
    lock: &LifecycleLock,
    meta: &ManagedGatewayMeta,
    deadline: Instant,
) -> Result<(), AppError> {
    if meta
        .peer
        .wait(deadline.saturating_duration_since(Instant::now()))
    {
        return Ok(());
    }
    if !meta.recorded_owner(lock) {
        return Err(AppError::ProfileNotOwner);
    }
    lock.verify_home(meta)?;
    log::warn!(
        "Gateway {} did not exit within the full quit budget",
        meta.peer.pid
    );
    meta.peer
        .wait_then_escalate(&runtime::runtime_root().join("versions"), Duration::ZERO)
        .map_err(AppError::RuntimeUnavailable)
}
