//! A managed Gateway outlives the desktop. Its control endpoint is the
//! authority for readiness, identity and restarts.

mod hub;
mod launch;
mod provenance;
pub(crate) use launch::ensure_with;
pub(crate) use provenance::recorded_owner_alive;
use provenance::Provenance;

use super::lifecycle::{self, Identified, LifecycleLock};
use super::managed_env::{DirectoryId, LaunchEnv, PolicySnapshot};
use super::process_util::Peer;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use crate::error::AppError;
use crate::process::gateway_control::{
    probe_gateway_tickets, GatewayControlError, GatewayTicketPurpose, NativeGatewayClient,
    TicketsProbeResult,
};
use crate::process::process_util;
use crate::process::runtime;
use crate::state::DashboardHandle;

const MANAGED_GATEWAY_READY_TIMEOUT: Duration = Duration::from_secs(120);
const MANAGED_GATEWAY_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const PLANNED_STOP_MARKER_FILENAME: &str = ".gateway-planned-stop.json";
const RUNNING: i32 = i32::MIN;
const PLANNED_DRAIN: i32 = 75;

pub struct ManagedGatewayMeta {
    pub(crate) pending: Option<Box<launch::PendingChild>>,
    pub(crate) peer: Peer,
    pub(crate) policy: PolicySnapshot,
    exit_code: Arc<AtomicI32>,
    pub gateway_home: PathBuf,
    pub host_state_dir: PathBuf,
    pub instance_id: String,
    pub native_client: Arc<NativeGatewayClient>,
}

/// A managed backend can only authenticate through native gateway tickets.
pub struct ManagedBackend {
    pub handle: DashboardHandle,
    pub native_gateway: Arc<NativeGatewayClient>,
}

impl ManagedGatewayMeta {
    pub(crate) fn planned_exit(&self) -> bool {
        self.exit_code.load(Ordering::Acquire) == PLANNED_DRAIN
    }
}

pub(crate) fn write_planned_stop_marker(home: &Path, peer: &Peer) -> Result<(), AppError> {
    lifecycle::write_record(
        &home.join(PLANNED_STOP_MARKER_FILENAME),
        &serde_json::json!({
            "target_pid": peer.pid,
            "target_start_time": peer.start_time,
            "stopper_pid": std::process::id(),
            "written_at": process_util::utc_timestamp(SystemTime::now()),
        }),
    )
}

/// Freeze Kanban dispatch and reclaim all running Kanban cards over the LIVE
/// managed Gateway using fresh single-use `X-Hermes-Gateway-Ticket` headers
/// before stopping the Gateway process, bounded by `deadline` (#10, #15).
pub fn freeze_and_reclaim_kanban_before_stop_until(
    api_base_url: &str,
    meta: &ManagedGatewayMeta,
    deadline: Instant,
) -> crate::kanban_exit::FreezeReclaimResult {
    let time_budget = deadline.saturating_duration_since(Instant::now());
    if time_budget.is_zero() {
        return crate::kanban_exit::FreezeReclaimResult {
            freeze_supported: true,
            freeze_confirmed_drained: false,
            in_flight: None,
            reclaimed: None,
        };
    }
    let session = match meta.native_client.start_sync_ticket_session(deadline) {
        Ok(session) => session,
        Err(err) => {
            log::warn!("failed to start shutdown ticket session for Kanban reclaim: {err}");
            return crate::kanban_exit::FreezeReclaimResult {
                freeze_supported: true,
                freeze_confirmed_drained: false,
                in_flight: None,
                reclaimed: None,
            };
        }
    };
    let mint = move || {
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            return Err("shutdown deadline exceeded".to_string());
        }
        session
            .mint(
                GatewayTicketPurpose::NativeHttp,
                None,
                rem.min(Duration::from_secs(2)),
            )
            .map_err(|err| err.to_string())
    };
    crate::kanban_exit::freeze_and_requeue_running_tasks_with_ticket(
        api_base_url,
        &mint,
        time_budget,
    )
}

/// Best-effort rollback if a managed Gateway stop fails after Kanban dispatch was
/// frozen: calls `POST /api/plugins/kanban/dispatch/unfreeze` so the surviving
/// Gateway is not left unable to dispatch Kanban tasks, bounded by `deadline` (#10, #15).
pub fn unfreeze_kanban_after_aborted_stop_until(
    api_base_url: &str,
    meta: &ManagedGatewayMeta,
    deadline: Instant,
) -> bool {
    let budget = deadline.saturating_duration_since(Instant::now());
    if budget.is_zero() {
        return false;
    }
    let Ok(session) = meta.native_client.start_sync_ticket_session(deadline) else {
        return false;
    };
    let mint = move || {
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            return Err("shutdown deadline exceeded".to_string());
        }
        session
            .mint(
                GatewayTicketPurpose::NativeHttp,
                None,
                rem.min(Duration::from_secs(2)),
            )
            .map_err(|err| err.to_string())
    };
    crate::kanban_exit::unfreeze_kanban_dispatch_with_ticket(api_base_url, &mint, budget)
}

/// Canonicalize a path as far as existing ancestors allow so symlinked,
/// relative, or not-yet-created directories still compare accurately (#17).
pub(super) fn canonicalize_loose(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    let mut missing = Vec::new();
    let mut cursor = path;
    while let Some(parent) = cursor.parent() {
        if let Some(name) = cursor.file_name() {
            missing.push(name.to_os_string());
        }
        if parent.exists() {
            if let Ok(mut base) = fs::canonicalize(parent) {
                for comp in missing.into_iter().rev() {
                    base.push(comp);
                }
                return base;
            }
            break;
        }
        cursor = parent;
    }
    path.to_path_buf()
}

fn parse_trimmed_env_path(raw: Option<&str>) -> Option<PathBuf> {
    let trimmed = raw?.trim();
    (!trimmed.is_empty()).then(|| PathBuf::from(trimmed))
}

/// Mirror `hermes_constants.py:73-80`: enumerate global CLI default homes across
/// POSIX (`~/.hermes<suffix>`) and Windows (`%LOCALAPPDATA%/hermes<suffix>` or
/// `~/AppData/Local/hermes<suffix>`) using literal `HERMES_DATA_DIR_SUFFIX`
/// concatenation without inserting or stripping hyphens (#17).
///
/// `env_local_app_data` mirrors Core's `os.getenv("LOCALAPPDATA", "").strip()`:
/// when unset or blank, `user_home/AppData/Local` is ALWAYS checked even if
/// `platform_data_local_dir` (e.g. `dirs::data_local_dir()`) resolves elsewhere.
pub(super) fn global_cli_home_candidates(
    user_home: Option<&Path>,
    env_local_app_data: Option<&str>,
    platform_data_local_dir: Option<&Path>,
    suffix: Option<&str>,
) -> Vec<PathBuf> {
    let literal_suffix = suffix.filter(|s| !s.is_empty());
    let trimmed_env_lad = parse_trimmed_env_path(env_local_app_data);
    let mut out = Vec::new();
    if let Some(home) = user_home {
        out.push(home.join(".hermes"));
        if let Some(sfx) = literal_suffix {
            out.push(home.join(format!(".hermes{sfx}")));
        }
        if trimmed_env_lad.is_none() {
            let fallback_lad = home.join("AppData").join("Local");
            out.push(fallback_lad.join("hermes"));
            if let Some(sfx) = literal_suffix {
                out.push(fallback_lad.join(format!("hermes{sfx}")));
            }
        }
    }
    if let Some(lad) = trimmed_env_lad {
        out.push(lad.join("hermes"));
        if let Some(sfx) = literal_suffix {
            out.push(lad.join(format!("hermes{sfx}")));
        }
    }
    if let Some(lad) = platform_data_local_dir {
        out.push(lad.join("hermes"));
        if let Some(sfx) = literal_suffix {
            out.push(lad.join(format!("hermes{sfx}")));
        }
    }
    out
}

fn is_global_cli_home_candidate(
    gateway_home: &Path,
    user_home: Option<&Path>,
    env_local_app_data: Option<&str>,
    platform_data_local_dir: Option<&Path>,
    suffix: Option<&str>,
) -> Option<PathBuf> {
    let target = canonicalize_loose(gateway_home);
    for candidate in global_cli_home_candidates(
        user_home,
        env_local_app_data,
        platform_data_local_dir,
        suffix,
    ) {
        let canon_cand = canonicalize_loose(&candidate);
        if process_util::same_path(&target.to_string_lossy(), &canon_cand.to_string_lossy()) {
            return Some(candidate);
        }
    }
    None
}

/// Guardrail against mutating or taking over a user's global CLI home
/// (`~/.hermes`, Windows `%LOCALAPPDATA%/hermes`, or `HERMES_DATA_DIR_SUFFIX`
/// variants) when running in Desktop managed mode (#17).
pub(crate) fn ensure_not_global_cli_home(gateway_home: &Path) -> Result<(), AppError> {
    if std::env::var("HERMES_DESKTOP_ALLOW_GLOBAL_HOME")
        .map(|v| v == "1")
        .unwrap_or(false)
    {
        return Ok(());
    }
    let user_home = dirs::home_dir();
    let env_local_app_data = std::env::var("LOCALAPPDATA").ok();
    let platform_data_local_dir = dirs::data_local_dir();
    let suffix = std::env::var("HERMES_DATA_DIR_SUFFIX").ok();
    if let Some(matched) = is_global_cli_home_candidate(
        gateway_home,
        user_home.as_deref(),
        env_local_app_data.as_deref(),
        platform_data_local_dir.as_deref(),
        suffix.as_deref(),
    ) {
        return Err(AppError::DashboardStartup(format!(
            "内置内核不能使用命令行工具的数据目录 {}，请为桌面端选择独立的数据目录",
            matched.display()
        )));
    }
    Ok(())
}

const FLOOR: &str = "1.0.3-cn.15";

fn incompatible(reason: impl std::fmt::Display) -> AppError {
    AppError::RuntimeSmokeFailed(format!(
        "{reason}。请在「高级 → 引擎与连接 → 内核管理」更新或重装 v{FLOOR} 或更高版本。"
    ))
}

/// Published CN versions carry an ordered revision. Local source builds have
/// no release tag and must demonstrate the same capabilities at runtime.
pub(crate) fn check_release(version: &str) -> Result<(), AppError> {
    if version.starts_with("dev-local-") {
        return Ok(());
    }
    let release_tag = version
        .strip_prefix("runtime-v")
        .or_else(|| version.strip_prefix('v'))
        .unwrap_or(version);
    let release =
        semver::Version::parse(release_tag).map_err(|_| incompatible("无法识别内核版本"))?;
    let cn_rev: u64 = release
        .pre
        .as_str()
        .strip_prefix("cn.")
        .and_then(|t| t.split(['-', '.']).next()?.parse().ok())
        .ok_or_else(|| incompatible("当前内核与桌面端不兼容"))?;
    if (release.major, release.minor, release.patch, cn_rev) < (1, 0, 3, 15) {
        return Err(incompatible(format!("内核 {release} 与桌面端不兼容")));
    }
    Ok(())
}

/// The probe cannot migrate a live profile or interfere with a running owner.
pub(crate) async fn validate_candidate(program: &Path) -> Result<(), AppError> {
    let env = LaunchEnv::acquire()?;
    probe_with(program, &env).await
}

pub(crate) async fn probe_with(program: &Path, snapshot: &LaunchEnv) -> Result<(), AppError> {
    snapshot.validate()?;
    let disposable = tempfile::tempdir()?;
    let env = snapshot.cli(
        disposable.path(),
        &disposable.path().join("runtime"),
        &disposable.path().join("locks"),
    );
    let result = probe_with_retry(program, &env, snapshot)
        .await
        .map_err(|e| incompatible(crate::error::logged_error("无法确认内核是否兼容", e)))?;
    snapshot.validate()?;
    let result = result.ok_or_else(|| {
        AppError::DashboardStartup(
            "内核未能及时启动，可能正在解压或被安全软件临时占用。请稍后重试，若仍失败，请检查文件权限和安全软件的拦截记录。".into(),
        )
    })?;
    if !result.supports_managed_gateway_v1() {
        return Err(incompatible("当前内核不支持桌面端所需的功能"));
    }
    Ok(())
}

/// Only a protocol reply can establish incompatibility. No reply means
/// the executable was unavailable, even if the OS returned an exit code.
async fn probe_with_retry(
    program: &Path,
    env: &[(String, String)],
    snapshot: &LaunchEnv,
) -> Result<Option<TicketsProbeResult>, GatewayControlError> {
    use GatewayControlError::{Io, ProcessFailed, Protocol};
    let delays = [0, 150, 350, 700].map(Duration::from_millis);
    // Slow failures share one execution budget across all attempts.
    let deadline = Instant::now() + MANAGED_GATEWAY_PROBE_TIMEOUT + delays.iter().sum::<Duration>();
    for delay in delays {
        if Instant::now() + delay >= deadline {
            break;
        }
        if !delay.is_zero() {
            tokio::time::sleep(delay).await;
        }
        // The caller revalidates the snapshot and propagates policy errors.
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() || snapshot.validate().is_err() {
            break;
        }
        let timeout = remaining.min(MANAGED_GATEWAY_PROBE_TIMEOUT);
        match probe_gateway_tickets(program, &[], env, timeout).await {
            Ok(reply) => return Ok(Some(reply)),
            Err(err @ Protocol(_)) => return Err(err),
            Err(err) => {
                log::warn!("Gateway capability probe failed: {err}");
                if !matches!(err, ProcessFailed(_) | Io(_)) {
                    break;
                }
            }
        }
    }
    Ok(None)
}

/// Check the installed runtime without syncing resources into a live tree.
/// Raw discovery remains available for an explicitly requested drain.
pub(crate) async fn validate_current() -> Result<(), AppError> {
    let env = LaunchEnv::acquire()?;
    validate_current_with(&env).await
}

pub(crate) async fn validate_current_with(env: &LaunchEnv) -> Result<(), AppError> {
    let record =
        runtime::read_current_record().ok_or_else(|| incompatible("未找到内置内核记录"))?;
    check_release(&record.runtime_version)?;
    probe_with(Path::new(&record.executable_path), env).await
}

/// Discovery is sufficient for a verified drain, but protocol 1 also exists
/// on cn.14. Only admit() may turn a discovery into a desktop connection.
struct LiveOwner {
    env: Arc<LaunchEnv>,
    meta: ManagedGatewayMeta,
    binary: Option<Provenance>,
    source: OwnerSource,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum OwnerSource {
    Launched,
    Current,
    Stale,
    Unknown,
}

struct Launched {
    pid: u32,
    exit_code: Arc<AtomicI32>,
    record: runtime::RuntimeInstallRecord,
}

impl LiveOwner {
    async fn admit(self, lock: &LifecycleLock) -> Result<ManagedBackend, AppError> {
        if self.meta.gateway_home != self.env.policy.gateway_home() {
            return Err(AppError::ProfileNotOwner);
        }
        let binary = self
            .binary
            .ok_or_else(|| incompatible("无法核实正在运行的内核版本，请手动重启内核"))?;
        // Only our own child has already passed the probe under this lock.
        // A competing starter and every deferred replacement must pass here.
        if self.source != OwnerSource::Launched {
            check_release(&binary.runtime_version)?;
            if self.env.policy.explicit() && self.source != OwnerSource::Current {
                return Err(AppError::ProfileNotOwner);
            }
            probe_with(&binary.executable_path, &self.env).await?;
            let identity = lifecycle::checked_identity(&self.meta)
                .await
                .map_err(|e| AppError::DashboardProbe(e.to_string()))?;
            if identity["state"] != "ready" {
                return Err(AppError::NotReady);
            }
        }
        self.env.validate()?;
        if self.source != OwnerSource::Launched {
            runtime::prepare_attached_plugins(&self.meta, &self.env, None).await;
            self.env.validate()?;
        }
        let native_gateway = self.meta.native_client.clone();
        let handle = DashboardHandle {
            api_base_url: native_gateway.endpoint().api_origin.clone(),
            session_token: None,
            ownership: crate::state::BackendOwnership::ManagedDetached,
            command_program: Some(binary.executable_path.to_string_lossy().into_owned()),
            command_args: ["--profile", "default", "gateway", "run"]
                .map(str::to_owned)
                .to_vec(),
            gateway_runtime_dir: Some(
                runtime::gateway_runtime_dir()
                    .to_string_lossy()
                    .into_owned(),
            ),
            gateway_lock_dir: Some(runtime::gateway_lock_dir().to_string_lossy().into_owned()),
            ownership_marker_path: Some(lock.owner_path().to_string_lossy().into_owned()),
            ownership_state: Some(
                match self.source {
                    OwnerSource::Launched | OwnerSource::Current => "managed-detached",
                    OwnerSource::Stale => "managed-stale",
                    OwnerSource::Unknown => "managed-unknown",
                }
                .into(),
            ),
            attached_pid: Some(self.meta.peer.pid),
            managed_gateway: Some(self.meta),
        };
        Ok(ManagedBackend {
            handle,
            native_gateway,
        })
    }
}

#[cfg(all(test, unix))]
async fn attach_for_boot(
    lock: &LifecycleLock,
    resources: Option<&Path>,
    install: bool,
) -> Result<Option<ManagedBackend>, AppError> {
    let env = LaunchEnv::acquire()?;
    attach_for_boot_with(lock, resources, install, &env).await
}

pub(crate) async fn attach_for_boot_with(
    lock: &LifecycleLock,
    resources: Option<&Path>,
    install: bool,
    env: &Arc<LaunchEnv>,
) -> Result<Option<ManagedBackend>, AppError> {
    let Some(mut live) = discover_with(lock, env).await? else {
        return Ok(None);
    };
    let replace = install
        && std::env::var("HERMES_DESKTOP_SKIP_BUNDLED_RUNTIME").as_deref() != Ok("1")
        && runtime::bundled_replacement_needed(resources);
    // Preserve a healthy unknown owner. An incompatible installation may
    // still be repaired from a validated bundle if the owner is idle.
    if (!replace && live.source != OwnerSource::Stale)
        || (live.source == OwnerSource::Unknown && validate_current_with(env).await.is_ok())
    {
        return live.admit(lock).await.map(Some);
    }

    if live.source != OwnerSource::Unknown {
        live.source = OwnerSource::Stale;
    }
    let staged = if replace {
        match runtime::stage_bundled(resources).await {
            Ok(next) => {
                next.validate_gateway().await?;
                Some(next)
            }
            Err(e) => {
                log::warn!("Deferring bundled replacement: {e}");
                return live.admit(lock).await.map(Some);
            }
        }
    } else {
        validate_current_with(env).await?;
        None
    };
    // Boot has no responsive UI to answer a drain prompt. Only a compatible
    // live owner may continue serving the desktop while replacement waits.
    if !lifecycle::idle(&live.meta).await {
        return live.admit(lock).await.map(Some);
    }
    env.validate()?;
    if let Err(e) = lifecycle::drain(lock, &live.meta, None).await {
        if live.meta.peer.verify() {
            log::warn!("Deferring gateway replacement after drain failure: {e}");
            return live.admit(lock).await.map(Some);
        }
        return Err(e);
    }
    if let Some(next) = staged {
        if let Some(e) = next.publish().error {
            return Err(AppError::RuntimeInstallFailed(e));
        }
    }
    Ok(None)
}

pub(crate) async fn discover_for_drain(
    lock: &LifecycleLock,
) -> Result<Option<ManagedGatewayMeta>, AppError> {
    Ok(discover_existing(lock).await?.map(|owner| owner.meta))
}

pub(crate) async fn discover_for_quit(
    lock: &LifecycleLock,
    env: &Arc<LaunchEnv>,
    deadline: Instant,
) -> Result<Option<ManagedGatewayMeta>, AppError> {
    let Some(ready) = lock.ready_for_quit(env, deadline).await? else {
        return Ok(None);
    };
    Ok(Some(discover(lock, ready, None, env).await?.meta))
}

async fn discover_existing(lock: &LifecycleLock) -> Result<Option<LiveOwner>, AppError> {
    match lock.ready().await? {
        Some(ready) => discover(lock, ready, None, &LaunchEnv::for_drain())
            .await
            .map(Some),
        None => Ok(None),
    }
}

async fn discover_with(
    lock: &LifecycleLock,
    env: &Arc<LaunchEnv>,
) -> Result<Option<LiveOwner>, AppError> {
    match lock.ready().await? {
        Some(ready) if ready.home != env.policy.gateway_home() => Err(AppError::ProfileNotOwner),
        Some(ready) => discover(lock, ready, None, env).await.map(Some),
        None => Ok(None),
    }
}

async fn discover(
    lock: &LifecycleLock,
    ready: Identified,
    launched: Option<Launched>,
    env: &Arc<LaunchEnv>,
) -> Result<LiveOwner, AppError> {
    let Identified {
        home,
        endpoint,
        peer,
    } = ready;
    let instance_id = endpoint.instance_id.clone();
    let owner_path = lock.owner_path();
    let (source, binary, exit_code) = if let Some(child) = launched.filter(|c| c.pid == peer.pid) {
        // Record exactly the release we probed and launched, even if the
        // current pointer changed while the new gateway was starting.
        let launched = Provenance::with_env(child.record, instance_id.clone(), peer.clone(), env);
        lifecycle::write_record(&owner_path, &launched)?;
        (OwnerSource::Launched, Some(launched), child.exit_code)
    } else {
        let current = runtime::read_current_record()
            .map(|r| Provenance::with_env(r, instance_id.clone(), peer.clone(), env));
        let stored = Provenance::read(&owner_path)
            .filter(|old| old.instance_id == instance_id && old.peer == peer);
        let (source, proof) = if let Some(old) = stored {
            let source = if current.as_ref() == Some(&old) {
                OwnerSource::Current
            } else {
                OwnerSource::Stale
            };
            (source, Some(old))
        } else {
            // With no launch record, current.json only describes the live
            // binary when its canonical path matches the OS peer image.
            let matched = current.filter(|record| record.executable_path == peer.executable_path
                && !matches!((&record.source_commit, &endpoint.code_sha), (Some(a),Some(b)) if a != b));
            (OwnerSource::Unknown, matched)
        };
        // A persisted launch record must never turn into an arbitrary CLI
        // command. Only use the original executable in the managed tree.
        let versions = canonicalize_loose(&runtime::runtime_root()).join("versions");
        let binary = proof.filter(|proof| {
            proof.executable_path.starts_with(&versions)
                && proof
                    .executable_path
                    .canonicalize()
                    .is_ok_and(|path| path == proof.executable_path)
        });
        (source, binary, Arc::new(AtomicI32::new(RUNNING)))
    };
    let native_client = Arc::new(NativeGatewayClient::new(
        endpoint,
        // Never start a CLI helper with another gateway's policy when a
        // cold recovery finds the old owner in a different scope.
        binary
            .as_ref()
            .filter(|_| home == env.policy.gateway_home())
            .map(|record| record.executable_path.clone()),
        vec![],
        env.cli(
            &home,
            &runtime::gateway_runtime_dir(),
            &runtime::gateway_lock_dir(),
        ),
    ));
    let meta = ManagedGatewayMeta {
        pending: None,
        policy: env.policy.clone(),
        gateway_home: home,
        host_state_dir: lock.host.clone(),
        instance_id,
        peer,
        exit_code,
        native_client,
    };
    lifecycle::recover_freeze(lock, &meta).await;
    Ok(LiveOwner {
        env: env.clone(),
        meta,
        binary,
        source,
    })
}

#[cfg(unix)]
fn spawn_detached(cmd: &mut Command) -> std::io::Result<Child> {
    use std::os::unix::process::CommandExt;
    // SAFETY: setsid is async-signal-safe and no allocation is performed between fork and exec.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    cmd.spawn()
}

#[cfg(windows)]
fn spawn_detached(cmd: &mut Command) -> std::io::Result<Child> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::{
        Foundation::ERROR_ACCESS_DENIED,
        System::Threading::{
            CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW,
        },
    };
    let flags = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW;
    match cmd
        .creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB)
        .spawn()
    {
        Err(err) if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
            log::warn!("Managed Gateway job breakaway denied. Persistence degraded.");
            cmd.creation_flags(flags).spawn()
        }
        outcome => outcome,
    }
}

pub async fn ensure_managed_backend() -> Result<ManagedBackend, AppError> {
    let lock = LifecycleLock::acquire().await?;
    ensure_locked(&lock).await
}

pub(crate) async fn ensure_locked(lock: &LifecycleLock) -> Result<ManagedBackend, AppError> {
    let env = LaunchEnv::acquire()?;
    ensure_with(lock, &env, Ok).await
}

pub(crate) async fn acquire_pending(
    lock: &LifecycleLock,
    env: &Arc<LaunchEnv>,
    on_spawn: impl FnOnce(),
) -> Result<ManagedBackend, AppError> {
    env.validate()?;
    if process_util::app_exiting() {
        return Err(process_util::app_exiting_error());
    }
    if let Some(live) = discover_with(lock, env).await? {
        return live.admit(lock).await;
    }
    let (record, _) = runtime::current_runtime_with_cli().ok_or_else(|| {
        AppError::RuntimeUnavailable(format!(
            "未找到内置内核，请在「高级 → 引擎与连接 → 内核管理」安装 v{FLOOR} 或更高版本。"
        ))
    })?;
    check_release(&record.runtime_version)?;
    probe_with(Path::new(&record.executable_path), env).await?;
    let gateway_home = env.policy.gateway_home();
    ensure_not_global_cli_home(&gateway_home)?;

    let gateway_runtime_dir = runtime::gateway_runtime_dir();
    let host_state_dir = runtime::managed_host_state_dir();
    let gateway_lock_dir = runtime::gateway_lock_dir();
    let isolated = env.policy.isolated().is_some();
    if !isolated {
        let _ = fs::create_dir_all(&gateway_home);
    }
    let _ = fs::create_dir_all(&gateway_runtime_dir);
    let _ = fs::create_dir_all(&host_state_dir);
    let _ = fs::create_dir_all(&gateway_lock_dir);

    if let Some(live) = discover_with(lock, env).await? {
        return live.admit(lock).await;
    }
    env.validate()?;
    runtime::prepare_user_plugins(&record, &gateway_home, env).await;
    let spawn_args = ["--profile", "default", "gateway", "run"];
    let mut cmd = Command::new(&record.executable_path);
    use crate::win_console::HideConsoleWindow;
    cmd.hide_console_window();
    cmd.current_dir(dirs::home_dir().as_deref().unwrap_or(&gateway_home));
    // Load user .env from canonical managed root first so explicit managed env
    // vars below always take precedence, while excluding Web Access Basic Auth
    // keys so Core loads them via `load_hermes_dotenv` with `.env` provenance
    // rather than seeing them as OS-inherited overrides (#14).
    crate::env_file::inject_env_file_excluding(
        &mut cmd,
        &gateway_home.to_string_lossy(),
        "managed-gateway",
        crate::env_file::WEBAPP_AUTH_DOTENV_KEYS,
    );

    let effective_path = runtime::prepend_desktop_cli_to_path(
        runtime::prepend_bundled_node_to_path(crate::path_resolver::effective_path_os()),
    );
    cmd.args(spawn_args)
        .env("PATH", &effective_path)
        .env("HERMES_HOME", &gateway_home)
        .env("HERMES_GATEWAY_RUNTIME_DIR", &gateway_runtime_dir)
        .env("HERMES_GATEWAY_LOCK_DIR", &gateway_lock_dir)
        .env("HERMES_DESKTOP_MANAGED", "1")
        .env("HERMES_DESKTOP", "1")
        .env("HERMES_NONINTERACTIVE", "1")
        .env("PYTHONUNBUFFERED", "1")
        .env(
            "GATEWAY_MULTIPLEX_PROFILES",
            if isolated { "0" } else { "1" },
        )
        .env("HERMES_DISABLE_LAZY_INSTALLS", "1")
        .env("HERMES_DESKTOP_CLI_DIR", runtime::desktop_cli_dir())
        .env(
            "HERMES_DESKTOP_UPDATE_REGISTRY",
            crate::update_activity::root(),
        )
        .env(
            "HERMES_DESKTOP_CONNECTION_MODE",
            crate::connection::ConnectionMode::Managed.as_str(),
        );

    for (key, path) in &env.entries {
        if let Some(path) = path {
            cmd.env(key, path);
        } else {
            cmd.env_remove(key);
        }
    }

    let driver = hub::apply_defaults(&mut cmd, &gateway_home);

    // Security boundary (Core P-192): NEVER pass process-global HERMES_YOLO_MODE
    // into a multiplexed managed Gateway serving all profiles and IM bots.
    // Per-session YOLO is controlled via canonical `config.set(key="yolo")`.
    cmd.env_remove("HERMES_YOLO_MODE")
        .env_remove("HERMES_PROFILE")
        .env_remove("HERMES_PROFILE_NAME");

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let proxy =
        crate::network_proxy::gateway::prepare(&mut cmd, &gateway_home).map_err(|code| {
            AppError::RuntimeUnavailable(crate::network_proxy::describe_error(code).into())
        })?;
    let backend =
        launch::spawn_for_admission(lock, env, record, cmd, &effective_path, on_spawn).await?;
    // Only pending proves this is our exact child, not a competing owner.
    if let Some(meta) = backend
        .handle
        .managed_gateway
        .as_ref()
        .filter(|m| m.pending.is_some())
    {
        crate::network_proxy::gateway::record(meta, &proxy);
        hub::record_driver(meta, driver);
    }
    Ok(backend)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use serial_test::serial;

    #[test]
    fn global_cli_home_guard_catches_posix_windows_and_suffix_variants() {
        let tmp = tempfile::TempDir::new().unwrap();
        let home = tmp.path().join("user");
        let lad = tmp.path().join("localappdata");
        let alt_platform_lad = tmp.path().join("platform-data-local");
        fs::create_dir_all(home.join(".hermes")).unwrap();
        fs::create_dir_all(home.join(".hermesdev")).unwrap();
        fs::create_dir_all(home.join(".hermes-dev")).unwrap();
        fs::create_dir_all(lad.join("hermes")).unwrap();
        fs::create_dir_all(lad.join("hermesdev")).unwrap();
        fs::create_dir_all(lad.join("hermes-dev")).unwrap();
        fs::create_dir_all(home.join("AppData").join("Local").join("hermesdev")).unwrap();
        let managed = tmp.path().join("desktop-runtime").join("hermes-home");
        fs::create_dir_all(&managed).unwrap();

        let lad_str = lad.to_string_lossy().to_string();
        let padded_lad = format!("  {lad_str}  ");

        assert!(is_global_cli_home_candidate(
            &home.join(".hermes"),
            Some(&home),
            Some(&lad_str),
            None,
            None
        )
        .is_some());
        // Whitespace-padded LOCALAPPDATA matches Core's `.strip()` (#17).
        assert!(is_global_cli_home_candidate(
            &lad.join("hermes"),
            Some(&home),
            Some(&padded_lad),
            None,
            None
        )
        .is_some());
        // Literal suffix without leading hyphen matches Core (`hermes_constants.py:73-80`) (#17).
        assert!(is_global_cli_home_candidate(
            &home.join(".hermesdev"),
            Some(&home),
            Some(&lad_str),
            None,
            Some("dev")
        )
        .is_some());
        assert!(is_global_cli_home_candidate(
            &lad.join("hermesdev"),
            Some(&home),
            Some(&padded_lad),
            None,
            Some("dev")
        )
        .is_some());
        // Blank LOCALAPPDATA must STILL check ~/AppData/Local even when
        // platform `dirs::data_local_dir()` resolves somewhere else (#17).
        assert!(is_global_cli_home_candidate(
            &home.join("AppData").join("Local").join("hermesdev"),
            Some(&home),
            Some("   "),
            Some(&alt_platform_lad),
            Some("dev")
        )
        .is_some());
        // Literal suffix WITH leading hyphen also matches verbatim.
        assert!(is_global_cli_home_candidate(
            &lad.join("hermes-dev"),
            Some(&home),
            Some(&lad_str),
            None,
            Some("-dev")
        )
        .is_some());
        assert!(is_global_cli_home_candidate(
            &managed,
            Some(&home),
            Some(&lad_str),
            Some(&alt_platform_lad),
            Some("dev")
        )
        .is_none());
    }

    #[cfg(unix)]
    mod persistent;
    mod probe;
}
