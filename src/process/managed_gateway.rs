//! A managed Gateway outlives the desktop. Its control endpoint is the
//! authority for readiness, identity and restarts.

use super::lifecycle::{self, Identified, LifecycleLock};
use super::process_util::Peer;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use crate::error::AppError;
use crate::process::gateway_control::{
    probe_gateway_tickets, GatewayTicketPurpose, NativeGatewayClient,
};
use crate::process::process_util;
use crate::process::runtime;
use crate::state::DashboardHandle;

const MANAGED_GATEWAY_READY_TIMEOUT: Duration = Duration::from_secs(120);
const MANAGED_GATEWAY_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const PLANNED_STOP_MARKER_FILENAME: &str = ".gateway-planned-stop.json";
const RUNNING: i32 = i32::MIN;
const PLANNED_DRAIN: i32 = 75;

#[derive(Clone)]
pub struct ManagedGatewayMeta {
    pub(crate) peer: Peer,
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

/// Build the minimal environment vector passed to read-only CLI probes and
/// `GatewayTicketsBridge` for the isolated Desktop managed Gateway.
fn managed_gateway_cli_env(
    gateway_home: &Path,
    gateway_runtime_dir: &Path,
    gateway_lock_dir: &Path,
) -> Vec<(String, String)> {
    vec![
        (
            "HERMES_HOME".to_string(),
            gateway_home.to_string_lossy().to_string(),
        ),
        (
            "HERMES_GATEWAY_RUNTIME_DIR".to_string(),
            gateway_runtime_dir.to_string_lossy().to_string(),
        ),
        (
            "HERMES_GATEWAY_LOCK_DIR".to_string(),
            gateway_lock_dir.to_string_lossy().to_string(),
        ),
        ("HERMES_DESKTOP_MANAGED".to_string(), "1".to_string()),
        ("HERMES_DISABLE_LAZY_INSTALLS".to_string(), "1".to_string()),
        ("HERMES_NONINTERACTIVE".to_string(), "1".to_string()),
        ("PYTHONUNBUFFERED".to_string(), "1".to_string()),
    ]
}

/// Canonicalize a path as far as existing ancestors allow so symlinked,
/// relative, or not-yet-created directories still compare accurately (#17).
fn canonicalize_loose(path: &Path) -> PathBuf {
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
fn global_cli_home_candidates(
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
            "托管 Gateway 拒绝绑定全局 CLI 目录 {}，请保持独立托管或便携目录隔离",
            matched.display()
        )));
    }
    Ok(())
}

#[derive(Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
struct Provenance {
    instance_id: String,
    runtime_version: String,
    kernel_version: String,
    source_commit: Option<String>,
    artifact_sha256: Option<String>,
    local_dirty_hash: Option<String>,
    executable_path: PathBuf,
    bundled_env_hash: String,
    peer: Peer,
}

impl Provenance {
    fn current(instance_id: String, peer: Peer) -> Option<Self> {
        let record = runtime::read_current_record()?;
        let mut hash = Sha256::new();
        for (key, path) in bundled_env() {
            hash.update(key.as_bytes());
            hash.update([0]);
            if let Some(path) = path {
                hash.update(path.as_os_str().as_encoded_bytes());
            }
            hash.update([0]);
        }
        Some(Self {
            instance_id,
            runtime_version: record.runtime_version,
            kernel_version: record.kernel_version,
            source_commit: record.source_commit,
            artifact_sha256: record.artifact_sha256,
            local_dirty_hash: record.local_dirty_hash,
            executable_path: canonicalize_loose(Path::new(&record.executable_path)),
            bundled_env_hash: format!("{:x}", hash.finalize()),
            peer,
        })
    }
}

fn bundled_env() -> [(&'static str, Option<PathBuf>); 6] {
    [
        (
            "HERMES_WEBAPP_DIST",
            crate::process::webapp_dist::current_webapp_dist_dir(),
        ),
        ("HERMES_WEB_DIST", runtime::current_dashboard_web_dist_dir()),
        (
            "HERMES_BUNDLED_SKILLS",
            runtime::current_bundled_skills_dir(),
        ),
        (
            "HERMES_BUNDLED_PLUGINS",
            runtime::current_bundled_plugins_dir(),
        ),
        ("HERMES_NODE", runtime::current_node_binary()),
        ("HERMES_TUI_DIR", runtime::current_tui_dir()),
    ]
}

const FLOOR: &str = "1.0.3-cn.15";

fn incompatible(reason: impl std::fmt::Display) -> AppError {
    AppError::RuntimeSmokeFailed(format!(
        "托管内核不兼容（{reason}）。请在「运行时管理」更新或重装 runtime-v{FLOOR} 或更高版本，需支持托管生命周期协议 managed_lifecycle_revision >= 1、宿主状态隔离和看板调度冻结。"
    ))
}

/// Published CN versions carry an ordered revision. Local source builds have
/// no release tag and must demonstrate the same capabilities at runtime.
pub(crate) fn check_release(version: &str) -> Result<(), AppError> {
    let version = version
        .trim_start_matches("runtime-v")
        .trim_start_matches('v');
    if !version.starts_with("dev-local-") {
        let release = semver::Version::parse(version).map_err(|_| incompatible(version))?;
        if !release
            .pre
            .as_str()
            .strip_prefix("cn.")
            .is_some_and(|n| n.parse::<u64>().is_ok())
            || release < semver::Version::parse(FLOOR).expect("valid runtime floor")
        {
            return Err(incompatible(version));
        }
    }
    Ok(())
}

/// The probe cannot migrate a live profile or interfere with a running owner.
pub(crate) async fn validate_candidate(program: &Path) -> Result<(), AppError> {
    let disposable = tempfile::tempdir().map_err(|e| AppError::FileError(e.to_string()))?;
    let env = managed_gateway_cli_env(
        disposable.path(),
        &disposable.path().join("runtime"),
        &disposable.path().join("locks"),
    );
    let result = probe_gateway_tickets(program, &[], &env, MANAGED_GATEWAY_PROBE_TIMEOUT)
        .await
        .map_err(|e| incompatible(format!("无法确认网关能力：{e}")))?;
    if !result.supports_managed_gateway_v1() {
        return Err(incompatible("缺少托管网关能力"));
    }
    Ok(())
}

/// Check the installed runtime without syncing resources into a live tree.
/// Raw discovery remains available for an explicitly requested drain.
pub(crate) async fn validate_current() -> Result<(), AppError> {
    let record =
        runtime::read_current_record().ok_or_else(|| incompatible("未找到托管内核记录"))?;
    check_release(&record.runtime_version)?;
    validate_candidate(Path::new(&record.executable_path)).await
}

pub(crate) async fn attach_for_boot(
    lock: &LifecycleLock,
    resources: Option<&Path>,
    install: bool,
) -> Result<Option<ManagedBackend>, AppError> {
    let Some(mut live) = attach_existing(lock).await? else {
        return Ok(None);
    };
    let state = live.handle.ownership_state.as_deref();
    let replace = install
        && std::env::var("HERMES_DESKTOP_SKIP_BUNDLED_RUNTIME").as_deref() != Ok("1")
        && runtime::bundled_replacement_needed(resources);
    if state == Some("managed-unknown") || (!replace && state != Some("managed-stale")) {
        validate_current().await?;
        return Ok(Some(live));
    }

    live.handle.ownership_state = Some("managed-stale".into());
    let staged = if replace {
        match runtime::stage_bundled(resources).await {
            Ok(next) => Some(next),
            Err(e) => {
                log::warn!("Keeping live gateway: candidate staging failed: {e}");
                validate_current().await?;
                return Ok(Some(live));
            }
        }
    } else {
        None
    };
    match &staged {
        Some(next) => next.validate_gateway().await?,
        None => validate_current().await?,
    }
    let meta = live
        .handle
        .managed_gateway
        .as_ref()
        .ok_or(AppError::NotReady)?;
    // A synchronous boot has no responsive UI to answer a drain prompt.
    // Defer a busy replacement and let the user restart from runtime settings.
    if !lifecycle::idle(meta).await {
        if staged.is_some() {
            validate_current().await?;
        }
        return Ok(Some(live));
    }
    if let Err(e) = lifecycle::drain(lock, meta, None).await {
        if meta.peer.verify() {
            log::warn!("Keeping live gateway after deferred restart: {e}");
            if staged.is_some() {
                validate_current().await?;
            }
            return Ok(Some(live));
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

pub(crate) async fn attach_existing(
    lock: &LifecycleLock,
) -> Result<Option<ManagedBackend>, AppError> {
    match lock.ready().await? {
        Some(ready) => attach(lock, ready, None).await.map(Some),
        None => Ok(None),
    }
}

async fn attach(
    lock: &LifecycleLock,
    ready: Identified,
    spawned: Option<(u32, Arc<AtomicI32>)>,
) -> Result<ManagedBackend, AppError> {
    let Identified { endpoint, peer } = ready;
    let instance_id = endpoint.instance_id.clone();
    let api_base_url = endpoint.api_origin.clone();
    let owner_path = lock.owner_path();
    let expected = Provenance::current(instance_id.clone(), peer.clone());
    let stored: Option<Provenance> = fs::read(&owner_path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok());
    let ours = spawned.filter(|(pid, _)| *pid == peer.pid);
    let ownership_state = match (&expected, &stored) {
        (Some(current), _) if ours.is_some() => {
            lifecycle::write_record(&owner_path, current)?;
            "managed-detached"
        }
        (Some(current), Some(old)) if old == current => "managed-detached",
        (Some(_), Some(old)) if old.instance_id == instance_id && old.peer == peer => {
            "managed-stale"
        }
        _ => {
            log::warn!("Managed gateway provenance unknown. Attach without replacement. Manual restart available.");
            "managed-unknown"
        }
    };
    let program = runtime::read_current_record().map(|r| r.executable_path);
    let cli_env = managed_gateway_cli_env(
        &lock.home,
        &runtime::gateway_runtime_dir(),
        &runtime::gateway_lock_dir(),
    );
    let native_client = Arc::new(NativeGatewayClient::new(
        endpoint,
        program.as_ref().map(PathBuf::from),
        vec![],
        cli_env,
    ));
    let pid = peer.pid;
    let meta = ManagedGatewayMeta {
        gateway_home: lock.home.clone(),
        host_state_dir: lock.host.clone(),
        instance_id,
        peer,
        exit_code: ours
            .map(|(_, status)| status)
            .unwrap_or_else(|| Arc::new(AtomicI32::new(RUNNING))),
        native_client: native_client.clone(),
    };
    lifecycle::recover_freeze(lock, &meta).await;
    let handle = DashboardHandle {
        api_base_url,
        session_token: None,
        ownership: crate::state::BackendOwnership::ManagedDetached,
        command_program: program,
        command_args: ["--profile", "default", "gateway", "run"]
            .map(str::to_owned)
            .to_vec(),
        gateway_runtime_dir: Some(
            runtime::gateway_runtime_dir()
                .to_string_lossy()
                .into_owned(),
        ),
        gateway_lock_dir: Some(runtime::gateway_lock_dir().to_string_lossy().into_owned()),
        ownership_marker_path: Some(owner_path.to_string_lossy().into_owned()),
        ownership_state: Some(ownership_state.into()),
        attached_pid: Some(pid),
        managed_gateway: Some(meta),
    };
    Ok(ManagedBackend {
        handle,
        native_gateway: native_client,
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
    if process_util::app_exiting() {
        return Err(process_util::app_exiting_error());
    }
    if let Some(live) = attach_existing(lock).await? {
        validate_current().await?;
        return Ok(live);
    }
    let (record, _) = runtime::current_runtime_with_cli().ok_or_else(|| {
        AppError::RuntimeUnavailable(format!(
            "未找到托管内核，请在「运行时管理」安装 runtime-v{FLOOR} 或更高版本。"
        ))
    })?;
    check_release(&record.runtime_version)?;
    let program = record.executable_path;
    validate_candidate(Path::new(&program)).await?;
    let gateway_home = runtime::hermes_home_dir();
    ensure_not_global_cli_home(&gateway_home)?;

    let gateway_runtime_dir = runtime::gateway_runtime_dir();
    let host_state_dir = runtime::managed_host_state_dir();
    let gateway_lock_dir = runtime::gateway_lock_dir();
    let _ = fs::create_dir_all(&gateway_home);
    let _ = fs::create_dir_all(&gateway_runtime_dir);
    let _ = fs::create_dir_all(&host_state_dir);
    let _ = fs::create_dir_all(&gateway_lock_dir);

    if let Some(live) = attach_existing(lock).await? {
        return Ok(live);
    }
    let spawn_args = ["--profile", "default", "gateway", "run"];
    let mut cmd = Command::new(&program);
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
        .env("GATEWAY_MULTIPLEX_PROFILES", "1")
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

    for (key, path) in bundled_env() {
        if let Some(path) = path {
            cmd.env(key, path);
        } else {
            cmd.env_remove(key);
        }
    }

    // Security boundary (Core P-192): NEVER pass process-global HERMES_YOLO_MODE
    // into a multiplexed managed Gateway serving all profiles and IM bots.
    // Per-session YOLO is controlled via canonical `config.set(key="yolo")`.
    cmd.env_remove("HERMES_YOLO_MODE");

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = {
        let gate = process_util::spawn_gate();
        if *gate {
            return Err(process_util::app_exiting_error());
        }
        spawn_detached(&mut cmd)
            .map_err(|e| AppError::DashboardStartup(crate::spawn_error::describe(&cmd, &e)))?
    };
    crate::path_resolver::mark_applied_to_runtime(&effective_path);
    let pid = child.id();
    let status = Arc::new(AtomicI32::new(RUNNING));
    let exit = status.clone();
    // Reap without coupling the gateway lifetime to Tokio shutdown or Drop.
    std::thread::spawn(move || {
        let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
        exit.store(code, Ordering::Release);
    });

    let start = Instant::now();
    let mut exited_since = None;
    loop {
        // Probe even when our launcher already exited. A competing gateway
        // may have won the Core lock or a platform launcher delegated to it.
        if let Some(ready) = lock.ready().await? {
            return attach(lock, ready, Some((pid, status))).await;
        }
        let code = status.load(Ordering::Acquire);
        if code != RUNNING
            && exited_since.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(2)
        {
            return Err(AppError::DashboardStartup(format!(
                "托管网关提前退出（{code}），请检查日志"
            )));
        }
        if start.elapsed() >= MANAGED_GATEWAY_READY_TIMEOUT {
            return Err(AppError::DashboardStartup(
                "托管网关启动超时，请检查日志".into(),
            ));
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use serial_test::serial;

    #[test]
    fn published_runtime_revision_is_numeric() {
        for old in [
            "1.0.2-cn.99",
            "runtime-v1.0.3-cn.14",
            "1.0.3-cn.9",
            "1.0.2",
            "1.0.3-cn",
            "1.0.3-cn.invalid",
        ] {
            assert!(check_release(old).is_err());
        }
        for new in [
            "1.0.3-cn.15",
            "1.0.3-cn.100",
            "1.0.4-cn.1",
            "dev-local-1.0.3-worktree",
        ] {
            check_release(new).unwrap();
        }
    }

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
    mod persistent {
        use super::*;
        use crate::state::{AppState, BackendOwnership};
        use serde_json::{json, Value};
        use std::io::{BufRead, BufReader, Write};
        use std::os::unix::{fs::PermissionsExt, net::UnixListener};

        // Run a real second process to exercise peer credentials, setsid,
        // descriptor detachment, the exit reaper and control protocol together.
        #[test]
        #[serial]
        fn mock_core() {
            let Ok(home) = std::env::var("HERMES_TEST_CORE_HOME") else {
                return;
            };
            let home = PathBuf::from(home);
            let pid = std::process::id();
            let peer = Peer::read(pid).unwrap();
            if !home.join("race").exists() {
                assert_eq!(unsafe { libc::getsid(0) }, pid as i32);
            }
            assert!(std::env::var_os("HERMES_YOLO_MODE").is_none());
            let reservation = fs::File::create(home.join("gateway.lock")).unwrap();
            fs2::FileExt::lock_exclusive(&reservation).unwrap();
            let socket = home.join("gateway.sock");
            let listener = UnixListener::bind(&socket).unwrap();
            fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).unwrap();
            let url = fs::read_to_string(home.join("origin")).unwrap();
            let watch = home.clone();
            std::thread::spawn(move || {
                for _ in 0..300 {
                    std::thread::sleep(Duration::from_millis(100));
                    if !watch.exists() {
                        std::process::exit(1);
                    }
                }
                std::process::exit(2);
            });
            let mut calls = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(home.join("calls"))
                .unwrap();
            let mut n = 0;
            let mut draining = false;
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut line = String::new();
                if BufReader::new(&stream).read_line(&mut line).unwrap_or(0) == 0 {
                    continue;
                }
                let req: Value = serde_json::from_str(&line).unwrap();
                let verb = req["verb"].as_str().unwrap();
                let force = req["params"]["force"] == true;
                writeln!(calls, "{verb} {force}").unwrap();
                n += 1;
                if draining && verb == "session-ticket" {
                    // Core revokes tickets before its control listener closes.
                    writeln!(
                        stream,
                        "{}",
                        json!({"protocol":1,"ok":false,"id":1,"error":"runtime_draining"})
                    )
                    .unwrap();
                    continue;
                }
                let busy = home.join("busy").exists();
                let work = if busy {
                    json!([{"kind":"approval"}])
                } else {
                    json!([])
                };
                let result = match verb {
                    "identify" => json!({
                        "pid":pid, "start_time":peer.start_time, "hermes_home":home,
                        "instance_id":"owner-1","runtime_protocol":1,"authority_epoch":1,
                        "api_origin":url,"state":if n == 1 {"starting"} else if draining {"draining"} else {"ready"},
                        "capabilities":if draining {json!([])} else {json!(["session-authority-v1"])}, "code_sha":null
                    }),
                    "pause-for-update" if home.join("lost-ack").exists() => continue,
                    "pause-for-update" => {
                        if !force && !busy && home.join("new-work").exists() {
                            // Admission is still open between the ACK and Core's
                            // final idle barrier. A new turn wins the race.
                            fs::write(home.join("busy"), "").unwrap();
                        } else if !draining && (force || !busy) {
                            draining = true;
                            let socket = socket.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(Duration::from_millis(100));
                                let _ = fs::remove_file(socket);
                                std::thread::sleep(Duration::from_millis(180));
                                std::process::exit(75);
                            });
                        }
                        json!({"pid":pid, "pausing":true, "drain_timeout":0,"waiting_on":work})
                    }
                    "cancel-update-pause" => json!({"pid":pid, "cancelled":true}),
                    "session-ticket" => {
                        json!({"instance_id":"owner-1","profile_id":req["params"]["profile_id"],"ticket":format!("ticket-{n}")})
                    }
                    "serve-profile" => json!({"served":req["params"]["name"]}),
                    "reconcile-platforms" => {
                        fs::write(
                            home.join("reconciled"),
                            req["params"]["home"].as_str().unwrap(),
                        )
                        .unwrap();
                        json!({"applied":true, "profile":"work"})
                    }
                    "active-work" => {
                        json!({"pid":pid,"active_work":work,"active_agents":u8::from(busy)})
                    }
                    other => panic!("unexpected verb {other}"),
                };
                writeln!(
                    stream,
                    "{}",
                    json!({"protocol":1,"ok":true,"id":1,"result":result})
                )
                .unwrap();
            }
        }

        struct Fixture {
            _root: tempfile::TempDir,
        }
        impl Drop for Fixture {
            fn drop(&mut self) {
                std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
                std::env::remove_var("HERMES_YOLO_MODE");
            }
        }
        impl Fixture {
            fn new(origin: &str) -> Self {
                let tmp = tempfile::tempdir().unwrap();
                let root = tmp.path().canonicalize().unwrap();
                std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", &root);
                std::env::set_var("HERMES_YOLO_MODE", "1");
                process_util::reset_app_exiting_for_tests();
                let home = runtime::hermes_home_dir();
                fs::create_dir_all(&home).unwrap();
                fs::write(home.join("origin"), origin).unwrap();
                let cli = root.join("versions/test/hermes");
                fs::create_dir_all(cli.parent().unwrap()).unwrap();
                fs::write(&cli,format!(r#"#!/bin/sh
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--probe" ]; then
  echo '{{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"managed_lifecycle_revision":1,"managed_capabilities":["host_state_isolation_v1","kanban_dispatch_freeze_v1"]}}'
  exit 0
fi
[ "$*" = "--profile default gateway run" ] || exit 9
export HERMES_TEST_CORE_HOME="$HERMES_HOME"
echo run >> "$HERMES_HOME/spawns"
if [ -f "$HERMES_HOME/race" ]; then
  echo $$ > "$HERMES_HOME/loser"
  '{0}' --exact process::managed_gateway::tests::persistent::mock_core --nocapture &
  exit 1
fi
exec '{0}' --exact process::managed_gateway::tests::persistent::mock_core --nocapture
"#,std::env::current_exe().unwrap().display())).unwrap();
                fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
                runtime::write_test_current_record(&cli);
                Self { _root: tmp }
            }
        }

        #[tokio::test]
        #[serial]
        async fn tray_and_im_follow_a_profile_switch_on_one_live_gateway() {
            use crate::gateway_telemetry::{self, Phase};
            use wiremock::{
                matchers::{header_exists, method, path, query_param},
                Mock, MockServer, ResponseTemplate,
            };
            let server = MockServer::start().await;
            Mock::given(method("GET"))
                .and(path("/api/status"))
                .and(query_param("profile", "work"))
                .and(header_exists("X-Hermes-Gateway-Ticket"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "gateway_running":true, "active_agents":1,
                    "gateway_platforms":{"feishu":{"state":"connected"}}
                })))
                .expect(1)
                .mount(&server)
                .await;
            let _fixture = Fixture::new(&server.uri());
            let live = ensure_managed_backend().await.unwrap();
            let meta = live.handle.managed_gateway.clone().unwrap();
            let home = &meta.gateway_home;
            let work = home.join("profiles/work");
            fs::create_dir_all(&work).unwrap();
            fs::write(work.join("gateway.parked"), "").unwrap();
            let state = AppState::new();
            {
                let mut inner = state.inner.lock().unwrap();
                inner.hermes_home = home.display().to_string();
                inner.hermes_home_base = inner.hermes_home.clone();
                inner.api_base_url = server.uri();
                inner.native_gateway = Some(live.native_gateway);
                inner.dashboard_handle = Some(live.handle);
            }
            assert!(
                crate::commands::profiles::switch_active_profile(&state, "work")
                    .unwrap()
                    .ok
            );
            assert!(
                gateway_telemetry::restart_for_messaging(&state, home.to_str().unwrap())
                    .await
                    .is_err()
            );
            gateway_telemetry::restart_for_messaging(&state, work.to_str().unwrap())
                .await
                .unwrap();
            assert_eq!(
                fs::read_to_string(home.join("reconciled")).unwrap(),
                work.to_str().unwrap()
            );
            assert!(!work.join("gateway.parked").exists());
            assert_eq!(gateway_telemetry::poll(&state).await, Some(true));
            assert_eq!(gateway_telemetry::phase(), Phase::Running);
            assert_eq!(
                gateway_telemetry::live_telemetry().connected_platform_ids(),
                ["feishu"]
            );
            assert!(meta.peer.verify());
            assert_eq!(fs::read_to_string(home.join("spawns")).unwrap(), "run\n");
            assert!(!fs::read_to_string(home.join("calls"))
                .unwrap()
                .contains("pause-for-update"));
            let lock = LifecycleLock::acquire().await.unwrap();
            crate::commands::restart::stop_current_dashboard(&state, &lock)
                .await
                .unwrap();
            assert!(meta.peer.exited());
            assert_eq!(gateway_telemetry::phase(), Phase::Off);
        }

        #[tokio::test]
        #[serial]
        async fn launcher_exit_reprobes_and_adopts_the_other_winner() {
            let (origin, _) = crate::kanban_exit::tests::fake_dashboard(|_| (404, "{}".into()));
            let _fixture = Fixture::new(&origin);
            let home = runtime::hermes_home_dir();
            fs::write(home.join("race"), "").unwrap();
            let owner = ensure_managed_backend().await.unwrap();
            let loser: u32 = fs::read_to_string(home.join("loser"))
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            assert_ne!(owner.handle.attached_pid, Some(loser));
            assert_eq!(
                owner.handle.ownership_state.as_deref(),
                Some("managed-unknown")
            );
            let lock = LifecycleLock::acquire().await.unwrap();
            assert!(
                !lock.owner_path().exists(),
                "do not invent provenance for the winner"
            );
            lifecycle::drain(&lock, owner.handle.managed_gateway.as_ref().unwrap(), None)
                .await
                .unwrap();
        }

        #[tokio::test]
        #[serial]
        async fn failed_shell_update_revives_only_the_detached_core_and_preserves_remote_ui() {
            use crate::commands::{app_update, restart};
            use crate::connection::ConnectionMode;
            let _fixture = Fixture::new("http://127.0.0.1:9120");
            let state = AppState::new();
            {
                let mut inner = state.inner.lock().unwrap();
                inner.connection_mode = ConnectionMode::Remote;
                inner.api_base_url = "https://remote.example".into();
                inner.dashboard_handle =
                    Some(DashboardHandle::remote_oauth(inner.api_base_url.clone()));
            }
            let lock = LifecycleLock::acquire().await.unwrap();
            let drained = restart::drain_detached(&state, &lock).await.unwrap();
            assert!(!drained);
            assert!(
                app_update::recover_after_failure(&state, &lock, false, drained)
                    .await
                    .is_none()
            );
            assert!(!lock.home.join("spawns").exists());

            let owner = ensure_locked(&lock).await.unwrap();
            let old = owner.handle.managed_gateway.as_ref().unwrap().peer.clone();
            drop(owner);
            let drained = restart::drain_detached(&state, &lock).await.unwrap();
            assert!(drained && old.exited());
            app_update::recover_after_failure(&state, &lock, false, drained)
                .await
                .unwrap()
                .unwrap();
            let live = lock.ready().await.unwrap().unwrap();
            assert_ne!(live.peer, old);
            assert_eq!(
                fs::read_to_string(lock.home.join("spawns")).unwrap(),
                "run\nrun\n"
            );
            {
                let inner = state.inner.lock().unwrap();
                assert_eq!(inner.connection_mode, ConnectionMode::Remote);
                assert_eq!(inner.api_base_url, "https://remote.example");
                assert!(!inner.dashboard_handle.as_ref().unwrap().is_managed());
            }
            assert!(restart::drain_detached(&state, &lock).await.unwrap());
        }

        #[tokio::test]
        #[serial]
        async fn incompatible_rollback_and_local_update_leave_the_live_owner_and_record_intact() {
            use crate::commands::runtime_manager::{replace_runtime, Replacement};
            let _fixture = Fixture::new("http://127.0.0.1:9120");
            let previous = runtime::runtime_root().join("versions/1.0.3-cn.15");
            fs::create_dir_all(&previous).unwrap();
            let legacy = previous.join("hermes-agent-cn-runtime");
            fs::write(&legacy, "#!/bin/sh\n[ \"$*\" = 'gateway --help' ]\n").unwrap();
            fs::set_permissions(&legacy, fs::Permissions::from_mode(0o755)).unwrap();
            let mut record = runtime::read_current_record().unwrap();
            record.previous_runtime_version = Some("1.0.3-cn.15".into());
            fs::write(
                runtime::current_record_path_display(),
                serde_json::to_vec(&record).unwrap(),
            )
            .unwrap();
            let owner = ensure_managed_backend().await.unwrap();
            let peer = owner.handle.managed_gateway.as_ref().unwrap().peer.clone();
            let state = AppState::new();
            state.inner.lock().unwrap().dashboard_handle = Some(owner.handle);
            let lock = LifecycleLock::acquire().await.unwrap();
            let target = runtime::stage_rollback().await.unwrap();
            let update = Replacement::LocalSource(target.clone());
            assert!(replace_runtime(&state, &lock, update, false).await.is_err());
            assert!(peer.verify());
            let err = replace_runtime(&state, &lock, Replacement::Rollback(target), false)
                .await
                .unwrap_err();
            assert!(err.to_string().contains("runtime-v1.0.3-cn.15"));
            assert!(peer.verify());
            assert_eq!(
                runtime::read_current_record().unwrap().runtime_version,
                record.runtime_version
            );
            assert!(!fs::read_to_string(lock.home.join("calls"))
                .unwrap()
                .contains("pause-for-update"));
            crate::commands::restart::drain_detached(&state, &lock)
                .await
                .unwrap();
        }

        #[tokio::test]
        #[serial]
        async fn old_release_never_launches_and_reattach_requires_the_managed_probe() {
            let _fixture = Fixture::new("http://127.0.0.1:9120");
            let mut record = runtime::read_current_record().unwrap();
            let original = record.clone();
            record.runtime_version = "1.0.3-cn.14".into();
            let pointer = runtime::current_record_path_display();
            fs::write(&pointer, serde_json::to_vec(&record).unwrap()).unwrap();
            let error = ensure_managed_backend().await.err().unwrap().to_string();
            assert!(error.contains("runtime-v1.0.3-cn.15") && error.contains("更新"));
            assert!(!runtime::hermes_home_dir().join("spawns").exists());

            fs::write(&pointer, serde_json::to_vec(&original).unwrap()).unwrap();
            let owner = ensure_managed_backend().await.unwrap();
            fs::write(&record.executable_path, "#!/bin/sh\nexit 1\n").unwrap();
            let lock = LifecycleLock::acquire().await.unwrap();
            for result in [
                attach_for_boot(&lock, None, false).await,
                ensure_locked(&lock).await.map(Some),
            ] {
                assert!(result
                    .err()
                    .unwrap()
                    .to_string()
                    .contains("managed_lifecycle_revision"));
            }
            let meta = owner.handle.managed_gateway.unwrap();
            assert!(meta.peer.verify());
            assert_eq!(
                fs::read_to_string(lock.home.join("spawns")).unwrap(),
                "run\n"
            );
            lifecycle::drain(&lock, &meta, None).await.unwrap();
        }

        #[tokio::test]
        #[serial]
        async fn missing_revision_or_failed_probe_only_runs_the_probe() {
            let _fixture = Fixture::new("http://127.0.0.1:9120");
            let cli = runtime::read_current_record().unwrap().executable_path;
            for probe in [
                r#"echo '{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"]}'"#,
                "exit 2",
            ] {
                fs::write(
                    &cli,
                    format!("#!/bin/sh\necho \"$*\" >> \"$0.calls\"\n{probe}\n"),
                )
                .unwrap();
                let error = ensure_managed_backend().await.err().unwrap().to_string();
                assert!(
                    error.contains("runtime-v1.0.3-cn.15") && error.contains("更新"),
                    "{error}"
                );
                assert_eq!(
                    fs::read_to_string(format!("{cli}.calls")).unwrap(),
                    "gateway tickets --probe\n"
                );
                fs::remove_file(format!("{cli}.calls")).unwrap();
            }
        }

        #[tokio::test]
        #[serial]
        async fn idle_cutover_allows_an_external_virtualenv_interpreter_to_exit_without_force() {
            let (origin, requests) =
                crate::kanban_exit::tests::fake_dashboard(|_| (503, "{}".into()));
            let _fixture = Fixture::new(&origin);
            let mut record = runtime::read_current_record().unwrap();
            let bin = PathBuf::from(&record.path).join("venv/bin");
            fs::create_dir_all(&bin).unwrap();
            let launcher = bin.join("hermes");
            let interpreter = bin.join("python");
            let exe = std::env::current_exe().unwrap();
            std::os::unix::fs::symlink(&exe, &interpreter).unwrap();
            let script = fs::read_to_string(&record.executable_path)
                .unwrap()
                .replace(exe.to_str().unwrap(), interpreter.to_str().unwrap());
            fs::write(&launcher, script).unwrap();
            fs::set_permissions(&launcher, fs::Permissions::from_mode(0o755)).unwrap();
            record.source = "local-source".into();
            record.executable_path = launcher.display().to_string();
            fs::write(
                runtime::current_record_path_display(),
                serde_json::to_vec(&record).unwrap(),
            )
            .unwrap();
            let owner = ensure_managed_backend().await.unwrap();
            let meta = owner.handle.managed_gateway.as_ref().unwrap();
            assert!(meta.peer.verify_inside(&runtime::runtime_root()).is_err());
            let lock = LifecycleLock::acquire().await.unwrap();
            lifecycle::drain(&lock, meta, None).await.unwrap();
            assert!(meta.peer.exited());
            tokio::time::timeout(Duration::from_secs(2), async {
                while !meta.planned_exit() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("cooperative exit must be reaped as 75");
            let calls = fs::read_to_string(lock.home.join("calls")).unwrap();
            assert!(calls.contains("pause-for-update false"));
            assert!(!calls.contains("pause-for-update true"));
            assert!(!calls.contains("session-ticket"));
            assert!(requests.lock().unwrap().is_empty());
            assert!(!lock.home.join(PLANNED_STOP_MARKER_FILENAME).exists());
        }

        #[tokio::test]
        #[serial]
        async fn new_work_after_idle_ack_keeps_the_pause_cancellable() {
            let (origin, requests) =
                crate::kanban_exit::tests::fake_dashboard(|_| (404, "{}".into()));
            let _fixture = Fixture::new(&origin);
            let owner = ensure_managed_backend().await.unwrap();
            let meta = owner.handle.managed_gateway.as_ref().unwrap();
            let lock = LifecycleLock::acquire().await.unwrap();
            fs::write(lock.home.join("new-work"), "").unwrap();
            assert!(lifecycle::drain(&lock, meta, None).await.is_err());
            let calls = fs::read_to_string(lock.home.join("calls")).unwrap();
            assert!(calls.contains("active-work"));
            assert!(calls.contains("cancel-update-pause"));
            assert!(!calls.contains("pause-for-update true"));
            assert!(requests.lock().unwrap().is_empty());
            assert!(meta.peer.verify());
        }

        #[tokio::test]
        #[serial]
        async fn lost_pause_ack_and_failed_freeze_never_authorize_a_kill() {
            let (origin, requests) = crate::kanban_exit::tests::fake_dashboard(|line| {
                if line.contains("/dispatch/freeze") {
                    (
                        200,
                        json!({"frozen":true,"drained":false,"in_flight":1}).to_string(),
                    )
                } else {
                    (200, json!({"ok":true}).to_string())
                }
            });
            let _fixture = Fixture::new(&origin);
            let owner = ensure_managed_backend().await.unwrap();
            let meta = owner.handle.managed_gateway.as_ref().unwrap();
            let home = &meta.gateway_home;
            let lock = LifecycleLock::acquire().await.unwrap();
            fs::write(home.join("lost-ack"), "").unwrap();
            assert!(lifecycle::drain(&lock, meta, None).await.is_err());
            assert!(requests.lock().unwrap().is_empty());
            assert!(meta.peer.verify());
            assert!(!home.join(PLANNED_STOP_MARKER_FILENAME).exists());

            fs::remove_file(home.join("lost-ack")).unwrap();
            fs::write(home.join("busy"), "").unwrap();
            assert!(
                lifecycle::drain_with(&lock, meta, |_| async { lifecycle::Decision::Force })
                    .await
                    .is_err()
            );
            assert!(meta.peer.verify());
            let calls = fs::read_to_string(home.join("calls")).unwrap();
            assert!(!calls.contains("pause-for-update true"));
            assert!(calls.contains("cancel-update-pause"));
            assert!(!lock.host.join("managed-kanban-freeze.json").exists());
            let seen = requests.lock().unwrap();
            assert!(seen[0].contains("dispatch/freeze"));
            assert!(seen[1].contains("dispatch/unfreeze"));
            // The fixture exits on its own when its temporary home goes away.
        }

        #[tokio::test]
        #[serial]
        async fn detached_quit_switch_relaunch_cancel_and_verified_drain() {
            let (origin, requests) = crate::kanban_exit::tests::fake_dashboard(|line| {
                let body = if line.contains("/dispatch/freeze") {
                    json!({"frozen":true,"drained":true,"in_flight":0})
                } else if line.contains("/boards") {
                    json!({"boards":[{"slug":"default"}]})
                } else if line.contains("/workers/active") {
                    json!({"workers":[{"task_id":"task1"}]})
                } else {
                    json!({"ok":true})
                };
                (200, body.to_string())
            });
            let _fixture = Fixture::new(&origin);
            let live = ensure_managed_backend().await.unwrap();
            let meta = live.handle.managed_gateway.clone().unwrap();
            let home = &meta.gateway_home;
            assert_eq!(live.handle.ownership, BackendOwnership::ManagedDetached);
            let state = AppState::new();
            state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
            state.detach_for_exit();
            assert!(state.inner.lock().unwrap().dashboard_handle.is_none());
            assert!(meta.peer.verify());

            let syncs = std::sync::atomic::AtomicUsize::new(0);
            let live = crate::bootstrap::acquire_or_attach(None, true, || async {
                syncs.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await
            .unwrap();
            assert_eq!(syncs.load(Ordering::SeqCst), 0);
            assert_eq!(live.handle.attached_pid, Some(meta.peer.pid));
            let lock = LifecycleLock::acquire().await.unwrap();
            let record: Value =
                serde_json::from_slice(&fs::read(lock.owner_path()).unwrap()).unwrap();
            for key in [
                "instance_id",
                "runtime_version",
                "kernel_version",
                "artifact_sha256",
                "source_commit",
                "local_dirty_hash",
                "executable_path",
                "bundled_env_hash",
            ] {
                assert!(record.get(key).is_some(), "{key}");
            }
            assert_eq!(
                live.handle.ownership_state.as_deref(),
                Some("managed-detached")
            );
            state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
            crate::commands::connection::detach_current_backend(&state)
                .await
                .unwrap();
            assert!(meta.peer.verify());
            assert!(requests.lock().unwrap().is_empty());
            assert!(!home.join(PLANNED_STOP_MARKER_FILENAME).exists());
            // A mismatching generation is unknown. The same generation with
            // different build metadata is known drift.
            let mut changed = record.clone();
            changed["kernel_version"] = json!("different");
            lifecycle::write_record(&lock.owner_path(), &changed).unwrap();
            let stale = attach_existing(&lock).await.unwrap().unwrap();
            assert_eq!(
                stale.handle.ownership_state.as_deref(),
                Some("managed-stale")
            );
            drop(stale);
            fs::remove_file(lock.owner_path()).unwrap();
            let other = attach_for_boot(&lock, None, true).await.unwrap().unwrap();
            assert_eq!(
                other.handle.ownership_state.as_deref(),
                Some("managed-unknown")
            );
            assert_eq!(fs::read_to_string(home.join("spawns")).unwrap(), "run\n");
            drop(other);

            fs::write(home.join("busy"), "").unwrap();
            let calls = || fs::read_to_string(home.join("calls")).unwrap();
            let result = lifecycle::drain(&lock, &meta, None).await;
            assert!(result.unwrap_err().to_string().contains("取消"));
            assert!(calls().contains("cancel-update-pause"));
            assert!(!calls().contains("pause-for-update true"));
            assert!(
                requests.lock().unwrap().is_empty(),
                "idle wait must not freeze"
            );
            assert!(meta.peer.verify());

            // Recover a freeze left by a previous interrupted committed stop.
            let freeze = lock.host.join("managed-kanban-freeze.json");
            fs::write(
                &freeze,
                json!({"instance_id":meta.instance_id,"peer":meta.peer}).to_string(),
            )
            .unwrap();
            assert!(lifecycle::drain(&lock, &meta, None).await.is_err());
            assert!(!freeze.exists());
            assert!(requests.lock().unwrap()[0].contains("dispatch/unfreeze"));

            let mut wrong = meta.clone();
            wrong.instance_id = "replacement".into();
            let before = calls().matches("pause-for-update").count();
            assert!(lifecycle::drain(&lock, &wrong, None).await.is_err());
            assert_eq!(before, calls().matches("pause-for-update").count());
            assert!(meta.peer.verify());

            lifecycle::drain_with(&lock, &meta, |count| async move {
                assert_eq!(count, Some(1));
                lifecycle::Decision::Force
            })
            .await
            .unwrap();
            assert!(meta.peer.exited());
            assert!(calls().contains("pause-for-update false"));
            assert!(calls().contains("pause-for-update true"));
            for _ in 0..50 {
                if meta.planned_exit() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            assert!(meta.planned_exit());
            let seen = requests.lock().unwrap();
            assert!(seen[1].contains("dispatch/freeze"));
            assert!(seen.iter().any(|r| r.contains("/task1/reclaim")));
            for req in seen.iter() {
                let lower = req.to_lowercase();
                assert!(lower.contains("x-hermes-gateway-ticket: ticket-"));
                assert!(!lower.contains("authorization:") && !lower.contains("origin:"));
            }
        }
    }
}
