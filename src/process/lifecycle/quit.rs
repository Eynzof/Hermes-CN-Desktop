//! Full quit is already confirmed. Share the running Core's two-phase
//! pause protocol without a second UI prompt or a cancellation on exit.

use super::*;

pub(crate) async fn drain_for_quit(
    lock: &LifecycleLock,
    meta: &ManagedGatewayMeta,
) -> Result<(), AppError> {
    lock.verify_home(meta)?;
    // Reserve the rest of the outer 8s for a verified tree stop and reaping.
    let deadline = Instant::now() + Duration::from_secs(4);
    let idle = wait_for_idle(meta, |_| async { Decision::Force }, DrainIntent::FullQuit);
    match tokio::time::timeout_at(deadline.into(), idle).await {
        Ok(Ok(Stop::Exited)) => {}
        Ok(Ok(Stop::Force)) => force_stop(lock, meta, Some(deadline)).await?,
        Ok(Err(error)) => return Err(error),
        Ok(Ok(Stop::Draining)) | Err(_) => {
            let guard = lock.clone();
            let meta = meta.clone();
            tokio::task::spawn_blocking(move || wait_for_exit(&guard, &meta, deadline))
                .await
                .map_err(|err| AppError::Internal(err.to_string()))??;
        }
    }
    lock.confirm_stopped().await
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
