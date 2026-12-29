//! A lifecycle transaction owns an OS file lock from the first probe through
//! publication and readiness. Never hold AppState's mutex while waiting here.
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use fs2::FileExt;
use serde_json::{json, Value};

use super::gateway_control::{
    lifecycle_request, GatewayControlError as ControlError, GatewayEndpoint,
};
use super::managed_gateway::{self, ManagedGatewayMeta};
use super::process_util::Peer;
use super::{process_util, runtime};
use crate::error::AppError;

const POLL: Duration = Duration::from_millis(250);
const CONTROL_TIMEOUT: Duration = Duration::from_secs(6);
const READY_TIMEOUT: Duration = Duration::from_secs(120);
const FORCE_GRACE: Duration = Duration::from_secs(8);
const MARKER_GRACE: Duration = Duration::from_secs(35);

#[derive(Clone)]
pub(crate) struct LifecycleLock {
    _file: Arc<File>,
    pub home: PathBuf,
    pub host: PathBuf,
}

fn io_error(err: std::io::Error) -> AppError {
    AppError::RuntimeUnavailable(err.to_string())
}

fn control_error(err: ControlError) -> AppError {
    match err {
        ControlError::RefusedOwner(reason) => reason.into(),
        other => AppError::DashboardProbe(other.to_string()),
    }
}

fn try_lock(file: &File) -> Result<bool, AppError> {
    match file.try_lock_exclusive() {
        Ok(()) => Ok(true),
        Err(e) if e.raw_os_error() == fs2::lock_contended_error().raw_os_error() => Ok(false),
        Err(e) => Err(io_error(e)),
    }
}

impl LifecycleLock {
    pub async fn acquire() -> Result<Self, AppError> {
        let home = runtime::hermes_home_dir();
        managed_gateway::ensure_not_global_cli_home(&home)?;
        Self::at(home, runtime::managed_host_state_dir()).await
    }

    async fn at(home: PathBuf, host: PathBuf) -> Result<Self, AppError> {
        fs::create_dir_all(&host).map_err(io_error)?;
        // NSIS locks this same inode in the edition-specific host directory.
        // Keep this inode even across uninstall. Waiting is cancellable.
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(host.join("lifecycle.lock"))
            .map_err(io_error)?;
        let deadline = Instant::now() + READY_TIMEOUT;
        while !try_lock(&file)? {
            if Instant::now() >= deadline {
                return Err(AppError::RuntimeUnavailable(
                    "另一个内核操作仍在进行".into(),
                ));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(Self {
            _file: Arc::new(file),
            home,
            host,
        })
    }

    pub fn owner_path(&self) -> PathBuf {
        self.host.join("managed-gateway-owner.json")
    }

    /// Covers the startup interval after Core claims its lock but before
    /// gateway.sock is bound, and teardown after it closes the listener.
    fn gateway_locked(&self) -> Result<bool, AppError> {
        // ProfileOwnership.reserve locks the profile home even when
        // HERMES_GATEWAY_RUNTIME_DIR relocates gateway.pid.
        let path = self.home.join("gateway.lock");
        match OpenOptions::new().read(true).write(true).open(path) {
            Ok(file) => Ok(!try_lock(&file)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(io_error(e)),
        }
    }

    // A missing socket alone is not proof of exit. This also covers a
    // removed lock file and a gateway already releasing its runtime lock.
    fn owner_alive(&self) -> bool {
        #[derive(serde::Deserialize)]
        struct Record {
            peer: Peer,
        }
        fs::read(self.owner_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Record>(&bytes).ok())
            .is_some_and(|record| !record.peer.exited() && record.peer.verify())
    }

    pub async fn ready(&self) -> Result<Option<Identified>, AppError> {
        let deadline = Instant::now() + READY_TIMEOUT;
        loop {
            match probe(&self.home).await? {
                Probe::Ready(owner) => return Ok(Some(*owner)),
                Probe::Absent if !self.gateway_locked()? && !self.owner_alive() => return Ok(None),
                Probe::Absent | Probe::InTransition => {}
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
        if !matches!(probe(&self.home).await?, Probe::Absent)
            || self.gateway_locked()?
            || self.owner_alive()
        {
            return Err(AppError::RuntimeUnavailable(
                "检测到另一个网关，已取消更改".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug)]
pub(crate) struct Identified {
    pub endpoint: GatewayEndpoint,
    pub peer: Peer,
}

pub(crate) enum Probe {
    Absent,
    InTransition,
    Ready(Box<Identified>),
}

fn unavailable(err: &ControlError) -> bool {
    matches!(
        err,
        ControlError::ControlSocketMissing(_) | ControlError::Timeout(_) | ControlError::Io(_)
    ) || matches!(err, ControlError::StaleOwner(msg) if msg == "gateway pipe absent")
}

pub(crate) async fn probe(home: &Path) -> Result<Probe, AppError> {
    if !home.try_exists().map_err(io_error)? {
        return Ok(Probe::Absent);
    }
    let (value, pid) =
        match lifecycle_request(home, "identify", json!({}), None, Duration::from_secs(2)).await {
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
    decode_probe(home, value, pid)
}

fn matches_birth(peer: &Peer, value: &Value) -> bool {
    value.is_null() || value.as_u64().is_some_and(|v| peer.matches_start_time(v))
}

fn decode_probe(home: &Path, mut value: Value, pid: u32) -> Result<Probe, AppError> {
    let home_str = value["hermes_home"]
        .as_str()
        .ok_or(AppError::ProfileNotOwner)?
        .to_owned();
    if !process_util::same_path(
        &home.canonicalize().map_err(io_error)?.to_string_lossy(),
        &Path::new(&home_str)
            .canonicalize()
            .map_err(io_error)?
            .to_string_lossy(),
    ) {
        return Err(AppError::ProfileNotOwner);
    }
    if value
        .get("sessions_only")
        .is_some_and(|value| value != false)
    {
        return Err(AppError::DashboardProbe(
            "此网关仅提供会话服务，无法接管 IM 和定时任务".into(),
        ));
    }
    match value["state"].as_str() {
        Some("starting" | "draining") => return Ok(Probe::InTransition),
        Some("ready") => {}
        _ => return Err(AppError::DashboardProbe("无法识别托管网关状态".into())),
    }
    value["profile_id"] = Value::String(home_str);
    value["control_home"] = Value::Null;
    let peer = Peer::read(pid).ok_or(AppError::ProfileNotOwner)?;
    if !matches_birth(&peer, &value["start_time"]) {
        return Err(AppError::ProfileNotOwner);
    }
    let endpoint: GatewayEndpoint =
        serde_json::from_value(value).map_err(|e| AppError::DashboardProbe(e.to_string()))?;
    endpoint.validate_local().map_err(control_error)?;
    Ok(Probe::Ready(Box::new(Identified { endpoint, peer })))
}

pub(crate) fn write_record(path: &Path, value: &impl serde::Serialize) -> Result<(), AppError> {
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or(AppError::NotReady)?)
        .map_err(io_error)?;
    serde_json::to_writer(&mut temp, value).map_err(|e| AppError::FileError(e.to_string()))?;
    temp.as_file().sync_all().map_err(io_error)?;
    temp.persist(path).map_err(|e| io_error(e.error))?;
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Decision {
    Wait,
    Cancel,
    Force,
}

async fn ask(app: Option<&tauri::AppHandle>, count: Option<usize>) -> Decision {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
    let Some(app) = app else {
        return Decision::Cancel;
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    let ui = app.clone();
    let _ = app.run_on_main_thread(move || {
        let detail = match count {
            Some(n) => format!("仍有 {n} 项工作正在运行或等待答复。继续等待可返回对话处理请求。"),
            None => "内核未响应，无法确认是否还有工作在运行。".to_owned(),
        };
        ui.dialog()
            .message(format!("{detail}强制停止会中断正在运行的工作。"))
            .title("等待内核空闲")
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                "继续等待".into(),
                "强制停止".into(),
                "取消操作".into(),
            ))
            .show_with_result(move |result| {
                let _ = tx.send(result);
            });
    });
    match rx.await {
        Ok(MessageDialogResult::Custom(s)) if s == "强制停止" => Decision::Force,
        Ok(MessageDialogResult::Custom(s)) if s == "继续等待" => Decision::Wait,
        Ok(MessageDialogResult::Yes) => Decision::Wait,
        Ok(MessageDialogResult::No) => Decision::Force,
        _ => Decision::Cancel,
    }
}

pub(super) async fn checked_identity(meta: &ManagedGatewayMeta) -> Result<Value, ControlError> {
    let peer = &meta.peer;
    let (identity, _) = lifecycle_request(
        &meta.gateway_home,
        "identify",
        json!({}),
        Some(peer),
        CONTROL_TIMEOUT,
    )
    .await?;
    if identity["instance_id"] != meta.instance_id
        || identity["runtime_protocol"] != 1
        || identity
            .get("sessions_only")
            .is_some_and(|value| value != false)
        || !matches_birth(peer, &identity["start_time"])
        || identity["hermes_home"]
            .as_str()
            .and_then(|p| Path::new(p).canonicalize().ok())
            != meta.gateway_home.canonicalize().ok()
    {
        return Err(ControlError::StaleOwner("gateway identity changed".into()));
    }
    Ok(identity)
}

pub(crate) async fn checked_request(
    meta: &ManagedGatewayMeta,
    verb: &str,
    params: Value,
) -> Result<Value, ControlError> {
    checked_identity(meta).await?;
    lifecycle_request(
        &meta.gateway_home,
        verb,
        params,
        Some(&meta.peer),
        // Core waits up to 10s for the adapter before returning pending.
        if verb == "reconcile-platforms" {
            Duration::from_secs(13)
        } else {
            CONTROL_TIMEOUT
        },
    )
    .await
    .map(|(v, _)| v)
}

pub(crate) async fn idle(meta: &ManagedGatewayMeta) -> bool {
    checked_request(meta, "active-work", json!({}))
        .await
        .is_ok_and(|v| {
            v["active_agents"] == 0 && v["active_work"].as_array().is_some_and(Vec::is_empty)
        })
}

async fn cancel(meta: &ManagedGatewayMeta) -> Result<(), AppError> {
    let result = checked_request(meta, "cancel-update-pause", json!({}))
        .await
        .map_err(control_error)?;
    if result["cancelled"] != true && result["plan_restored"] != true {
        return Err(AppError::RuntimeUnavailable(
            "内核已进入退出阶段，无法取消".into(),
        ));
    }
    Ok(())
}

/// Core's drain_timeout is only a warning interval. Keep the UI attached so
/// users can answer pending approvals while the runner still admits work.
pub(crate) async fn drain(
    lock: &LifecycleLock,
    meta: &ManagedGatewayMeta,
    app: Option<&tauri::AppHandle>,
) -> Result<(), AppError> {
    drain_with(lock, meta, |count| ask(app, count)).await
}

pub(super) async fn drain_with<F: std::future::Future<Output = Decision>>(
    lock: &LifecycleLock,
    meta: &ManagedGatewayMeta,
    choose: impl Fn(Option<usize>) -> F,
) -> Result<(), AppError> {
    let mut pending = PendingPause {
        lock,
        meta,
        armed: true,
    };
    let result = wait_for_idle(meta, choose).await;
    pending.armed = false;
    match result {
        Ok(Stop::Exited) => {}
        Ok(Stop::Draining) => {
            // Core has closed admission and may already have revoked tickets
            // and torn down HTTP. Its interpreter may live outside our root.
            // wait_then_escalate checks containment only AFTER the grace period.
            let peer = meta.peer.clone();
            let guard = lock.clone();
            tokio::task::spawn_blocking(move || {
                let _guard = guard;
                peer.wait_then_escalate(&runtime::runtime_root(), MARKER_GRACE)
            })
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?
            .map_err(AppError::RuntimeUnavailable)?;
        }
        Ok(Stop::Force) => force_stop(lock, meta).await?,
        Err(error) => {
            if !meta.peer.exited() {
                recover_freeze(lock, meta).await;
            }
            return Err(error);
        }
    }
    lock.confirm_stopped().await
}

enum Stop {
    Exited,
    Draining,
    Force,
}

// The IPC request can also be abandoned while an idle prompt is displayed.
// Keep the OS lock until the cancellation attempt completes.
struct PendingPause<'a> {
    lock: &'a LifecycleLock,
    meta: &'a ManagedGatewayMeta,
    armed: bool,
}

impl Drop for PendingPause<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let guard = self.lock.clone();
        let meta = self.meta.clone();
        tokio::spawn(async move {
            let _ = cancel(&meta).await;
            recover_freeze(&guard, &meta).await;
        });
    }
}

async fn wait_for_idle<F: std::future::Future<Output = Decision>>(
    meta: &ManagedGatewayMeta,
    choose: impl Fn(Option<usize>) -> F,
) -> Result<Stop, AppError> {
    if meta.peer.exited() {
        return Ok(Stop::Exited);
    }
    // No ACK means unknown work, even when identify succeeded recently.
    // A lost response must not start a deadline or authorize escalation.
    let mut pending = loop {
        let failure = match checked_request(meta, "pause-for-update", json!({"force":false})).await
        {
            Ok(reply) if reply["pausing"] == true || reply["already_stopping"] == true => {
                if let Some(work) = reply["waiting_on"].as_array() {
                    break work.len();
                }
                AppError::DashboardProbe("无法核实网关待处理任务".into())
            }
            Ok(_) => return Err(AppError::RuntimeUnavailable("网关拒绝暂停".into())),
            Err(_) if meta.peer.exited() => return Ok(Stop::Exited),
            Err(error) if unavailable(&error) => control_error(error),
            Err(error) => return Err(control_error(error)),
        };
        if meta.peer.exited() {
            return Ok(Stop::Exited);
        }
        if process_util::app_exiting() {
            let _ = cancel(meta).await;
            return Err(process_util::app_exiting_error());
        }
        match choose(None).await {
            Decision::Wait => tokio::time::sleep(Duration::from_secs(2)).await,
            Decision::Force => return Ok(Stop::Force),
            Decision::Cancel => {
                let _ = cancel(meta).await;
                return Err(failure);
            }
        }
    };
    // An empty waiting_on is only a snapshot. Core settles ingress and
    // checks for new work before its idle cutover. Stay in the same pause
    // while it reports ready so cancel can still restore an adopted restart.
    let mut prompt_after = Instant::now();
    let mut idle_since = Instant::now();
    loop {
        if meta.peer.exited() {
            return Ok(Stop::Exited);
        }
        if process_util::app_exiting() {
            cancel(meta).await?;
            return Err(process_util::app_exiting_error());
        }
        let now = Instant::now();
        if pending > 0 {
            idle_since = now;
        }
        if now >= prompt_after && (pending > 0 || idle_since.elapsed() >= MARKER_GRACE) {
            match choose((pending > 0).then_some(pending)).await {
                Decision::Cancel => {
                    cancel(meta).await?;
                    return Err(AppError::RuntimeUnavailable("已取消停止内核".into()));
                }
                Decision::Force => return Ok(Stop::Force),
                Decision::Wait => prompt_after = Instant::now() + Duration::from_secs(15),
            }
        }
        if pending > 0 {
            tokio::time::sleep(Duration::from_millis(750)).await;
        }
        match pause_progress(meta).await {
            Ok(None) => return Ok(Stop::Draining),
            Ok(Some(count)) => pending = count,
            Err(_) if meta.peer.exited() => return Ok(Stop::Exited),
            // The listener can disappear before the process exits. A lost
            // response alone never commits a stop or permits escalation.
            Err(e) if unavailable(&e) => {}
            Err(e) => {
                let _ = cancel(meta).await;
                return Err(control_error(e));
            }
        }
        if pending == 0 {
            tokio::time::sleep(POLL).await;
        }
    }
}

/// None means Core has committed the stop. A restart_wait descriptor
/// still accepts responses to open prompts and must remain cancellable.
async fn pause_progress(meta: &ManagedGatewayMeta) -> Result<Option<usize>, ControlError> {
    let identity = checked_identity(meta).await?;
    match identity["state"].as_str() {
        Some("draining") if identity["drain_reason"] != "restart_wait" => return Ok(None),
        Some("ready" | "draining") => {}
        _ => {
            return Err(ControlError::Protocol(
                "unexpected gateway state during pause".into(),
            ))
        }
    }
    let (work, _) = lifecycle_request(
        &meta.gateway_home,
        "active-work",
        json!({}),
        Some(&meta.peer),
        CONTROL_TIMEOUT,
    )
    .await?;
    let units = work["active_work"]
        .as_array()
        .ok_or_else(|| ControlError::Protocol("missing active_work".into()))?;
    Ok(Some(
        units
            .len()
            .max(work["active_agents"].as_u64().unwrap_or(0) as usize),
    ))
}

const FREEZE: &str = "managed-kanban-freeze.json";

pub(crate) async fn recover_freeze(lock: &LifecycleLock, meta: &ManagedGatewayMeta) {
    if !lock.host.join(FREEZE).exists() {
        return;
    }
    let meta = meta.clone();
    let guard = lock.clone();
    let _ = tokio::task::spawn_blocking(move || recover_freeze_blocking(&guard, &meta)).await;
}

fn recover_freeze_blocking(lock: &LifecycleLock, meta: &ManagedGatewayMeta) {
    let path = lock.host.join(FREEZE);
    let Ok(raw) = fs::read(&path) else {
        return;
    };
    let owned = serde_json::from_slice::<Value>(&raw)
        .is_ok_and(|v| v["instance_id"] == meta.instance_id && v["peer"] == json!(meta.peer));
    if !owned {
        // Dispatch freezes are process-local. Never unfreeze a different owner's gate.
        let _ = fs::remove_file(path);
        return;
    }
    if managed_gateway::unfreeze_kanban_after_aborted_stop_until(
        &meta.native_client.endpoint().api_origin,
        meta,
        Instant::now() + Duration::from_secs(3),
    ) {
        let _ = fs::remove_file(path);
    }
}

async fn force_stop(lock: &LifecycleLock, meta: &ManagedGatewayMeta) -> Result<(), AppError> {
    let meta = meta.clone();
    let guard = lock.clone();
    // Keep the file lock and the unfreeze obligation alive even if the caller
    // drops its future during bounded teardown.
    tokio::task::spawn_blocking(move || {
        let rt = tokio::runtime::Handle::current();
        let freeze = guard.host.join(FREEZE);
        if meta.peer.exited() {
            return Ok(());
        }
        if !meta.peer.verify() {
            return Err(AppError::ProfileNotOwner);
        }
        write_record(
            &freeze,
            &json!({"instance_id":meta.instance_id,"peer":meta.peer}),
        )?;
        let outcome = stop_committed(&rt, &meta);
        if outcome.is_ok() || meta.peer.exited() {
            let _ = fs::remove_file(freeze);
            process_util::stop_kanban_workers_until(
                &meta.gateway_home.to_string_lossy(),
                Instant::now() + Duration::from_secs(2),
            );
        } else {
            let _ = rt.block_on(cancel(&meta));
            recover_freeze_blocking(&guard, &meta);
        }
        outcome
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

fn stop_committed(rt: &tokio::runtime::Handle, meta: &ManagedGatewayMeta) -> Result<(), AppError> {
    let api = &meta.native_client.endpoint().api_origin;
    let freeze = managed_gateway::freeze_and_reclaim_kanban_before_stop_until(
        api,
        meta,
        Instant::now() + crate::kanban_exit::FIRST_PASS_BUDGET,
    );
    if meta.peer.exited() {
        return Ok(());
    }
    if freeze.freeze_supported && !freeze.freeze_confirmed_drained && freeze.in_flight.is_some() {
        return Err(AppError::RuntimeUnavailable(
            "无法确认看板派发已暂停，已取消停止内核".into(),
        ));
    }
    let root = runtime::runtime_root();
    let request = rt.block_on(checked_request(
        meta,
        "pause-for-update",
        json!({"force":true}),
    ));
    match request {
        Ok(reply) if reply["pausing"] == true || reply["already_stopping"] == true => {}
        Ok(_) => return Err(AppError::RuntimeUnavailable("网关未确认停止".into())),
        Err(_) if meta.peer.exited() => return Ok(()),
        Err(error) if unavailable(&error) => {
            meta.peer
                .verify_inside(&root)
                .map_err(AppError::RuntimeUnavailable)?;
            managed_gateway::write_planned_stop_marker(&meta.gateway_home, &meta.peer)?;
            #[cfg(unix)]
            meta.peer
                .signal(&root, libc::SIGTERM)
                .map_err(AppError::RuntimeUnavailable)?;
        }
        Err(error) => return Err(control_error(error)),
    }
    if freeze.freeze_supported && !freeze.freeze_confirmed_drained {
        log::warn!("Kanban freeze unavailable during committed teardown, checking process exit");
    }
    meta.peer
        .wait_then_escalate(&root, FORCE_GRACE)
        .map_err(AppError::RuntimeUnavailable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[serial_test::serial]
    fn check_lock_from_another_process() {
        if let Some(path) = std::env::var_os("HERMES_TEST_LIFECYCLE_LOCK") {
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .open(path)
                .unwrap();
            assert!(!try_lock(&file).unwrap());
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn lifecycle_transactions_serialize_and_keep_the_lock_inode() {
        process_util::reset_app_exiting_for_tests();
        let tmp = tempfile::tempdir().unwrap();
        let host = tmp.path().join("host-state");
        let home = tmp.path().join("home");
        let first = LifecycleLock::at(home.clone(), host.clone()).await.unwrap();
        let competitor = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "process::lifecycle::tests::check_lock_from_another_process",
            ])
            .env("HERMES_TEST_LIFECYCLE_LOCK", host.join("lifecycle.lock"))
            .output()
            .unwrap();
        assert!(
            competitor.status.success(),
            "{}",
            String::from_utf8_lossy(&competitor.stdout)
        );
        let second = LifecycleLock::at(home.clone(), host.clone());
        tokio::pin!(second);
        assert!(
            tokio::time::timeout(Duration::from_millis(130), &mut second)
                .await
                .is_err()
        );
        assert!(!try_lock(&File::open(host.join("lifecycle.lock")).unwrap()).unwrap());
        drop(first);
        let next = tokio::time::timeout(Duration::from_secs(2), second)
            .await
            .unwrap()
            .unwrap();
        fs::create_dir_all(&home).unwrap();
        let core = File::create(home.join("gateway.lock")).unwrap();
        core.lock_exclusive().unwrap();
        assert!(next.gateway_locked().unwrap());
        assert!(next.confirm_stopped().await.is_err());
        assert!(
            tokio::time::timeout(Duration::from_millis(75), next.ready())
                .await
                .is_err()
        );
        drop(core);
        assert!(!next.gateway_locked().unwrap());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn initial_identify_retries_an_empty_pipe_reply() {
        use crate::process::gateway_control_windows::windows_pipe_name;
        use tokio::io::{AsyncBufReadExt, BufReader};
        use tokio::net::windows::named_pipe::ServerOptions;

        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let server = ServerOptions::new()
            .first_pipe_instance(true)
            .create(windows_pipe_name(home.to_str().unwrap()))
            .unwrap();
        let close = async move {
            server.connect().await.unwrap();
            let mut request = String::new();
            BufReader::new(server)
                .read_line(&mut request)
                .await
                .unwrap();
            assert!(request.contains("identify"));
        };
        let (reply, ()) = tokio::join!(probe(&home), close);
        assert!(matches!(reply, Ok(Probe::InTransition)));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn probe_retries_eof_but_rejects_unsafe_paths() {
        use std::os::unix::fs::PermissionsExt;
        use tokio::io::AsyncBufReadExt;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let socket = home.join("gateway.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).unwrap();
        let close = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut request = String::new();
            tokio::io::BufReader::new(stream)
                .read_line(&mut request)
                .await
                .unwrap();
            assert!(request.contains("identify"));
        };
        let (reply, ()) = tokio::join!(probe(&home), close);
        assert!(matches!(reply, Ok(Probe::InTransition)));
        drop(listener);
        fs::remove_file(&socket).unwrap();
        fs::write(socket, b"not a socket").unwrap();
        assert!(probe(&home).await.is_err());
    }

    #[test]
    fn refuses_session_only_wrong_home_and_invalid_endpoint_before_adoption() {
        let dir = tempfile::tempdir().unwrap();
        let pid = std::process::id();
        let peer = Peer::read(pid).unwrap();
        let mut reply = json!({"hermes_home":dir.path(),"pid":pid,"start_time":peer.start_time,
            "api_origin":"http://127.0.0.1:9120","state":"ready","runtime_protocol":1,"instance_id":"a",
            "capabilities":["session-authority-v1"]});
        assert!(matches!(
            decode_probe(dir.path(), reply.clone(), pid),
            Ok(Probe::Ready(_))
        ));
        for state in ["starting", "draining"] {
            reply["state"] = json!(state);
            assert!(matches!(
                decode_probe(dir.path(), reply.clone(), pid),
                Ok(Probe::InTransition)
            ));
        }
        reply["state"] = json!("ready");
        for (field, value) in [
            ("sessions_only", json!(true)),
            ("hermes_home", json!(dir.path().parent())),
            ("api_origin", json!("http://evil.example")),
            ("runtime_protocol", json!(2)),
            ("capabilities", json!([])),
            ("start_time", json!(peer.start_time + 2)),
            ("start_time", json!("bad")),
        ] {
            let mut invalid = reply.clone();
            invalid[field] = value;
            assert!(decode_probe(dir.path(), invalid, pid).is_err(), "{field}");
        }
        reply["start_time"] = json!(peer.start_time + 1);
        assert_eq!(decode_probe(dir.path(), reply, pid).is_ok(), cfg!(windows));
        for (owner, code) in [
            (
                super::super::gateway_control_windows::RefusedOwner::GatewayElevated,
                "gateway_elevated",
            ),
            (
                super::super::gateway_control_windows::RefusedOwner::GatewayOtherSession,
                "gateway_other_session",
            ),
        ] {
            assert_eq!(
                control_error(ControlError::RefusedOwner(owner)).code(),
                code
            );
        }
        managed_gateway::write_planned_stop_marker(dir.path(), &peer).unwrap();
        let marker: Value = serde_json::from_slice(
            &fs::read(dir.path().join(".gateway-planned-stop.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(marker["target_pid"], pid);
        assert_eq!(marker["target_start_time"], peer.start_time);
        assert!(marker["written_at"].as_str().unwrap().ends_with('Z'));
    }
}
