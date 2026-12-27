//! Desktop-supervised unified Managed Gateway lifecycle (`--profile default gateway run`).
//!
//! Replaces the legacy dual-process layout (`hermes dashboard` + detached
//! `hermes gateway run`) with a single Desktop-owned canonical Gateway child
//! process that serves all profiles (multiplexed), IM adapters, Cron, Kanban,
//! and `/api/ws` Session Authority over an isolated host-state namespace
//! (`<HERMES_GATEWAY_RUNTIME_DIR>/host-state`) while sharing cross-install IM
//! bot-credential locks (`HERMES_GATEWAY_LOCK_DIR`).
//!
//! Safety & fallback guarantees (v1.1 M2):
//! - Escape hatch: setting `HERMES_DESKTOP_LEGACY_DASHBOARD=1` restores the
//!   legacy `hermes dashboard` backend.
//! - Automatic compatibility degradation: if the installed bundled runtime is
//!   an older Core lacking `hermes gateway tickets --probe`, falls back cleanly
//!   to `dashboard::ensure_hermes_dashboard`.
//! - Single-process shutdown order: freezes Kanban dispatch & reclaims running
//!   Kanban tasks over the live Gateway (`X-Hermes-Gateway-Ticket`, originless),
//!   then writes `<gateway_home>/.gateway-planned-stop.json` + SIGTERM (POSIX),
//!   waits boundedly, and falls back to PID-verified tree cleanup.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use crate::error::AppError;
use crate::process::dashboard::{
    self, DashboardOwnershipMarker, EnsureDashboardOptions, ShutdownBudget,
};
use crate::process::gateway_control::{
    discover_local_gateway_readonly, probe_gateway_tickets, GatewayTicketPurpose,
    NativeGatewayClient,
};
use crate::process::runtime;
use crate::state::DashboardHandle;
use crate::win_console::HideConsoleWindow;

const MANAGED_GATEWAY_READY_TIMEOUT: Duration = Duration::from_secs(120);
const MANAGED_GATEWAY_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const PLANNED_STOP_MARKER_FILENAME: &str = ".gateway-planned-stop.json";
const MANAGED_GATEWAY_GRACEFUL_NORMAL: Duration = Duration::from_secs(8);
const MANAGED_GATEWAY_GRACEFUL_FAST: Duration = Duration::from_millis(1600);

/// Metadata carried by a [`DashboardHandle`] that supervises a unified managed
/// canonical Gateway child process.
#[derive(Clone)]
pub struct ManagedGatewayMeta {
    pub gateway_home: PathBuf,
    pub host_state_dir: PathBuf,
    pub instance_id: String,
    pub native_client: Arc<NativeGatewayClient>,
}

/// Result of bringing up the managed backend (either unified Managed Gateway
/// or legacy `hermes dashboard` fallback).
pub struct ManagedBackend {
    pub handle: DashboardHandle,
    pub native_gateway: Option<Arc<NativeGatewayClient>>,
}

/// Whether Desktop should launch the unified Managed Gateway (`--profile default gateway run`)
/// instead of the legacy standalone `hermes dashboard`.
///
/// Defaults to `true` in v1.1 M2; set `HERMES_DESKTOP_LEGACY_DASHBOARD=1` to
/// opt back into the legacy standalone dashboard for 1-release fallback.
pub fn managed_gateway_enabled() -> bool {
    let legacy = std::env::var("HERMES_DESKTOP_LEGACY_DASHBOARD")
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    !matches!(legacy.as_str(), "1" | "true" | "yes" | "on")
}

/// Write Core's `.gateway-planned-stop.json` into `gateway_home` atomically so
/// `_run_planned_stop_watcher` initiates graceful drain (closing IM adapters,
/// flushing SQLite, releasing host & bot locks cleanly, exiting 0).
pub fn write_planned_stop_marker(gateway_home: &Path, target_pid: u32) -> Result<PathBuf, String> {
    fs::create_dir_all(gateway_home).map_err(|err| err.to_string())?;
    let marker_path = gateway_home.join(PLANNED_STOP_MARKER_FILENAME);
    let payload = serde_json::json!({
        "target_pid": target_pid,
        "target_start_time": serde_json::Value::Null,
        "stopper_pid": std::process::id(),
        "written_at": crate::gateway_watchdog::utc_timestamp(SystemTime::now()),
    });
    let bytes = serde_json::to_vec(&payload).map_err(|err| err.to_string())?;
    let tmp_path = gateway_home.join(format!(
        ".gateway-planned-stop.{}.{}.tmp",
        std::process::id(),
        dashboard::now_millis()
    ));
    fs::write(&tmp_path, bytes).map_err(|err| err.to_string())?;
    if let Err(err) = fs::rename(&tmp_path, &marker_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }
    Ok(marker_path)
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

/// Best-effort Kanban task reclaim bounded by `deadline`, used during
/// irreversible process exit when `/dispatch/freeze` could not confirm drain.
pub fn reclaim_kanban_best_effort_until(
    api_base_url: &str,
    meta: &ManagedGatewayMeta,
    deadline: Instant,
) -> Option<usize> {
    let time_budget = deadline.saturating_duration_since(Instant::now());
    if time_budget.is_zero() {
        return None;
    }
    let session = meta
        .native_client
        .start_sync_ticket_session(deadline)
        .ok()?;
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
    crate::kanban_exit::requeue_running_tasks_with_ticket(api_base_url, &mint, time_budget)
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

/// Stop a Desktop-supervised Managed Gateway cleanly within `overall_deadline`:
/// 1. Write `<gateway_home>/.gateway-planned-stop.json` targeting the live PID.
/// 2. On POSIX send `SIGTERM` so the Gateway drains immediately without waiting
///    for the watcher poll tick.
/// 3. Wait boundedly (`8s` normal, `1.6s` fast, clamped by `overall_deadline`).
/// 4. Fall back to PID-verified tree termination only if the process did not
///    exit within budget, using bounded `wait_for_child_exit` (never unbounded
///    `child.wait()`, never calls `/api/shutdown`) (#15).
pub fn stop_managed_gateway_process(
    meta: &ManagedGatewayMeta,
    child: Option<&mut Child>,
    fallback_pid: Option<u32>,
    budget: ShutdownBudget,
) -> bool {
    let default_total = match budget {
        ShutdownBudget::Normal => MANAGED_GATEWAY_GRACEFUL_NORMAL + budget.force_shutdown_timeout(),
        ShutdownBudget::Fast => MANAGED_GATEWAY_GRACEFUL_FAST + budget.force_shutdown_timeout(),
    };
    stop_managed_gateway_process_until(
        meta,
        child,
        fallback_pid,
        budget,
        Instant::now() + default_total,
    )
}

pub fn stop_managed_gateway_process_until(
    meta: &ManagedGatewayMeta,
    child: Option<&mut Child>,
    fallback_pid: Option<u32>,
    budget: ShutdownBudget,
    overall_deadline: Instant,
) -> bool {
    let max_graceful = match budget {
        ShutdownBudget::Normal => MANAGED_GATEWAY_GRACEFUL_NORMAL,
        ShutdownBudget::Fast => MANAGED_GATEWAY_GRACEFUL_FAST,
    };
    let max_force = budget.force_shutdown_timeout();
    let remaining_now = overall_deadline.saturating_duration_since(Instant::now());
    let graceful_wait = remaining_now
        .saturating_sub(max_force.min(remaining_now / 2))
        .min(max_graceful);

    if let Some(child) = child {
        let pid = child.id();
        if let Err(err) = write_planned_stop_marker(&meta.gateway_home, pid) {
            log::warn!(
                "Failed to write managed gateway planned-stop marker at {}: {}",
                meta.gateway_home.display(),
                err
            );
        }
        #[cfg(unix)]
        {
            dashboard::signal_process_group(pid, libc::SIGTERM);
        }
        if dashboard::wait_for_child_exit(child, graceful_wait) {
            return true;
        }
        log::warn!(
            "Managed gateway pid {} did not exit within {:?} after planned-stop; forcing termination",
            pid,
            graceful_wait
        );
        #[cfg(unix)]
        {
            dashboard::signal_process_group(pid, libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            dashboard::force_kill_process_tree_until(pid, overall_deadline);
        }
        let _ = child.kill();
        let force_wait = overall_deadline
            .saturating_duration_since(Instant::now())
            .min(max_force);
        return dashboard::wait_for_child_exit(child, force_wait) || dashboard::pid_has_exited(pid);
    }

    if let Some(pid) = fallback_pid {
        if let Err(err) = write_planned_stop_marker(&meta.gateway_home, pid) {
            log::warn!(
                "Failed to write managed gateway planned-stop marker for pid {}: {}",
                pid,
                err
            );
        }
        #[cfg(unix)]
        {
            dashboard::signal_process_group(pid, libc::SIGTERM);
        }
        if dashboard::wait_for_pid_exit(pid, graceful_wait) {
            return true;
        }
        #[cfg(unix)]
        {
            dashboard::signal_process_group(pid, libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            dashboard::force_kill_process_tree_until(pid, overall_deadline);
        }
        let force_wait = overall_deadline
            .saturating_duration_since(Instant::now())
            .min(max_force);
        return dashboard::wait_for_pid_exit(pid, force_wait);
    }

    true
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
        if dashboard::same_path(&target.to_string_lossy(), &canon_cand.to_string_lossy()) {
            return Some(candidate);
        }
    }
    None
}

/// Guardrail against mutating or taking over a user's global CLI home
/// (`~/.hermes`, Windows `%LOCALAPPDATA%/hermes`, or `HERMES_DATA_DIR_SUFFIX`
/// variants) when running in Desktop managed mode (#17).
fn ensure_not_global_cli_home(gateway_home: &Path) -> Result<(), AppError> {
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

/// Check whether a live process argv belongs to a long-lived Hermes backend
/// (managed Gateway or legacy Dashboard) by structured positional token matching
/// rather than substring search, rejecting short-lived helpers (`gateway stop`,
/// `gateway tickets`, `gateway attach`, `gateway status`) and unrelated commands
/// with matching argument text (`hermes chat -q dashboard`, `python -c ...`) (#7).
fn argv_looks_like_managed_backend(argv: &[String]) -> bool {
    if argv.len() < 2 {
        return false;
    }
    let tokens: Vec<String> = argv
        .iter()
        .skip(1)
        .map(|arg| arg.replace('\\', "/").to_ascii_lowercase())
        .collect();

    let mut idx = 0usize;
    while idx < tokens.len() {
        let tok = tokens[idx].as_str();
        // Python interpreter flags / module launch (`python -P -u -m gateway.run`).
        if tok == "-m" {
            let Some(module) = tokens.get(idx + 1).map(String::as_str) else {
                return false;
            };
            return matches!(module, "gateway.run" | "tui_gateway.server" | "tui_gateway");
        }
        if tok == "-c" {
            return false;
        }
        if matches!(tok, "-w" | "-x") {
            idx += 2;
            continue;
        }
        if matches!(
            tok,
            "-p" | "-u" | "-i" | "-b" | "-e" | "-s" | "-o" | "-oo" | "-q" | "-v"
        ) {
            // Disambiguate `hermes -p <profile> gateway run` vs `python -P ...`:
            // if the next token looks like a profile name followed by a hermes
            // subcommand, let the CLI global-flag skip below handle `-p <val>`.
            if tok == "-p"
                && argv[idx + 1] == "-p"
                && tokens
                    .get(idx + 2)
                    .is_some_and(|next| !next.starts_with('-'))
            {
                idx += 2;
                continue;
            }
            idx += 1;
            continue;
        }
        // Direct script invocation (`python .../gateway/run.py` or `.../tui_gateway/server.py`).
        if tok == "gateway/run.py"
            || tok.ends_with("/gateway/run.py")
            || tok == "tui_gateway/server.py"
            || tok.ends_with("/tui_gateway/server.py")
        {
            return true;
        }
        // Hermes CLI global options before subcommand (`--profile default`, `--home ...`).
        if matches!(tok, "--profile" | "--home") {
            idx += 2;
            continue;
        }
        if tok.starts_with("--profile=") || tok.starts_with("--home=") {
            idx += 1;
            continue;
        }
        // Skip wrapper/entry scripts like `.../hermes` or `.../hermes_cli/main.py`
        // when invoked via `python /path/to/hermes --profile default gateway run`.
        if tok.ends_with("/hermes")
            || tok.ends_with("/hermes.py")
            || tok.ends_with("/hermes_cli/main.py")
        {
            idx += 1;
            continue;
        }
        if tok.starts_with('-') {
            idx += 1;
            continue;
        }
        // First positional subcommand determines the process role.
        if tok == "dashboard" {
            return true;
        }
        if tok == "gateway" {
            let mut sub_idx = idx + 1;
            while sub_idx < tokens.len() {
                let sub = tokens[sub_idx].as_str();
                if matches!(sub, "--profile" | "--home") {
                    sub_idx += 2;
                    continue;
                }
                if sub.starts_with('-') {
                    sub_idx += 1;
                    continue;
                }
                return sub == "run";
            }
            return false;
        }
        return false;
    }
    false
}

/// Positively verify that `pid` is a live Hermes backend process (gateway or
/// dashboard) launched from our canonical `runtime_root` and whose start time
/// is consistent with `started_at_ms` before signaling it (#7).
fn verify_stale_managed_pid_identity(pid: u32, runtime_root: &Path, started_at_ms: u128) -> bool {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    if pid == 0 || dashboard::pid_has_exited(pid) {
        return false;
    }
    let mut system = System::new();
    let target = Pid::from_u32(pid);
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[target]),
        true,
        ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::Always)
            .with_exe(UpdateKind::Always),
    );
    let Some(process) = system.process(target) else {
        return false;
    };
    let canon_root = canonicalize_loose(runtime_root);
    let exe_matches = process
        .exe()
        .map(canonicalize_loose)
        .is_some_and(|exe| exe.starts_with(&canon_root));
    let cmd_matches = process
        .cmd()
        .first()
        .map(|arg| canonicalize_loose(Path::new(arg)))
        .is_some_and(|prog| prog.starts_with(&canon_root));
    if !exe_matches && !cmd_matches {
        return false;
    }
    let argv: Vec<String> = process
        .cmd()
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    if !argv_looks_like_managed_backend(&argv) {
        return false;
    }
    // Check process birth time symmetrically against marker timestamp to reject
    // both older unrelated processes and post-crash PID reuse (#7).
    if started_at_ms > 0 {
        let marker_secs = u64::try_from(started_at_ms / 1000).unwrap_or(u64::MAX);
        let proc_start_secs = process.start_time();
        if proc_start_secs == 0 || proc_start_secs.abs_diff(marker_secs) > 120 {
            return false;
        }
    }
    true
}

/// Clean up any dead-desktop stale ownership marker belonging exclusively to
/// OUR isolated runtime root (v1.0.x -> v1.1 migration hygiene). Never touches
/// unrelated global CLI processes or unverified/reused PIDs (#7).
fn cleanup_stale_managed_owner_before_spawn(gateway_home: &Path) {
    let Some(marker) = dashboard::read_ownership_marker() else {
        return;
    };
    let our_root = runtime::runtime_root();
    if !dashboard::same_path(
        &canonicalize_loose(Path::new(&marker.runtime_root)).to_string_lossy(),
        &canonicalize_loose(&our_root).to_string_lossy(),
    ) {
        return;
    }
    if marker.desktop_pid == std::process::id() {
        return;
    }
    if !dashboard::pid_has_exited(marker.dashboard_pid) {
        if !verify_stale_managed_pid_identity(marker.dashboard_pid, &our_root, marker.started_at_ms)
        {
            log::warn!(
                "Refusing to signal stale marker pid {} (previous desktop pid {}): live process identity did not match managed root {}",
                marker.dashboard_pid,
                marker.desktop_pid,
                our_root.display()
            );
            dashboard::remove_ownership_marker_path(None);
            return;
        }
        log::warn!(
            "Cleaning verified stale managed backend pid {} left by previous desktop pid {} before starting unified Managed Gateway",
            marker.dashboard_pid,
            marker.desktop_pid
        );
        let _ = write_planned_stop_marker(gateway_home, marker.dashboard_pid);
        let _ = dashboard::terminate_owned_dashboard_tree_with_budget(
            &marker.api_base_url,
            None,
            Some(marker.dashboard_pid),
            None,
            ShutdownBudget::Fast,
        );
    }
    dashboard::remove_ownership_marker_path(None);
}

/// Unified entry point for bringing up Desktop's managed backend:
/// - Launches a Desktop-supervised `--profile default gateway run` child
///   process with isolated `HERMES_GATEWAY_RUNTIME_DIR` (`host-state`) and
///   shared `HERMES_GATEWAY_LOCK_DIR` (IM bot-token locks).
/// - Automatically falls back to legacy `dashboard::ensure_hermes_dashboard`
///   when `HERMES_DESKTOP_LEGACY_DASHBOARD=1` is set OR the bundled Core does
///   not support `hermes gateway tickets --probe`.
pub async fn ensure_managed_backend(
    options: EnsureDashboardOptions,
) -> Result<ManagedBackend, AppError> {
    if !managed_gateway_enabled() {
        log::info!(
            "HERMES_DESKTOP_LEGACY_DASHBOARD enabled; launching legacy standalone dashboard"
        );
        let handle = dashboard::ensure_hermes_dashboard(options).await?;
        return Ok(ManagedBackend {
            handle,
            native_gateway: None,
        });
    }

    if dashboard::app_exiting() {
        return Err(dashboard::app_exiting_error());
    }

    let (program, prefix_args) = dashboard::resolve_hermes_command(options.allow_external_agent)?;
    let gateway_home = runtime::hermes_home_dir();
    ensure_not_global_cli_home(&gateway_home)?;

    let gateway_runtime_dir = runtime::gateway_runtime_dir();
    let host_state_dir = runtime::managed_host_state_dir();
    let gateway_lock_dir = runtime::gateway_lock_dir();
    let _ = fs::create_dir_all(&gateway_home);
    let _ = fs::create_dir_all(&gateway_runtime_dir);
    let _ = fs::create_dir_all(&host_state_dir);
    let _ = fs::create_dir_all(&gateway_lock_dir);

    let cli_env = managed_gateway_cli_env(&gateway_home, &gateway_runtime_dir, &gateway_lock_dir);

    // Verify bundled Core explicitly advertises Desktop-managed lifecycle v1
    // (host_state_isolation_v1 + kanban_dispatch_freeze_v1) before launching
    // unified Managed Gateway; older Core runtimes (`cn.14`) emit `protocol: 1`
    // without these fields and must fall back cleanly to legacy dashboard (#6).
    match probe_gateway_tickets(
        Path::new(&program),
        &prefix_args,
        &cli_env,
        MANAGED_GATEWAY_PROBE_TIMEOUT,
    )
    .await
    {
        Ok(probe) if probe.supports_managed_gateway_v1() => {}
        Ok(probe) => {
            log::warn!(
                "Bundled runtime lacks unified Managed Gateway lifecycle capabilities (revision={:?}, capabilities={:?}); falling back to legacy dashboard",
                probe.managed_lifecycle_revision,
                probe.managed_capabilities
            );
            let handle = dashboard::ensure_hermes_dashboard(options).await?;
            return Ok(ManagedBackend {
                handle,
                native_gateway: None,
            });
        }
        Err(err) => {
            log::warn!(
                "Bundled runtime does not support canonical gateway tickets ({err}); falling back to legacy dashboard"
            );
            let handle = dashboard::ensure_hermes_dashboard(options).await?;
            return Ok(ManagedBackend {
                handle,
                native_gateway: None,
            });
        }
    }

    // Reap stale legacy dashboard / managed gateway left by a previous crashed
    // Desktop instance under our isolated managed root.
    cleanup_stale_managed_owner_before_spawn(&gateway_home);

    // Clear stale detached gateway locks/pids under OUR managed root (never
    // touching unrelated global CLI processes).
    if let Some(record) = runtime::read_current_record() {
        if let Err(err) = crate::process::gateway::preflight_managed_gateway_restart(
            &record,
            &gateway_home.to_string_lossy(),
            &gateway_runtime_dir,
            &gateway_lock_dir,
        ) {
            log::warn!(
                "Gateway preflight before managed gateway spawn failed: {}",
                err
            );
        }
    }

    // Spawn supervised child: `<program> [prefix_args...] --profile default gateway run`
    let mut spawn_args = prefix_args.clone();
    spawn_args.extend(
        ["--profile", "default", "gateway", "run"]
            .iter()
            .map(|s| s.to_string()),
    );

    let mut cmd = Command::new(&program);
    cmd.hide_console_window();
    dashboard::set_dashboard_working_dir(&mut cmd, dirs::home_dir(), &gateway_home);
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
    cmd.args(&spawn_args)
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
            options.connection_mode.as_str(),
        );

    if let Some(webapp_dist) = crate::process::webapp_dist::current_webapp_dist_dir() {
        cmd.env("HERMES_WEBAPP_DIST", &webapp_dist);
    }
    if let Some(web_dist) = runtime::current_dashboard_web_dist_dir() {
        cmd.env("HERMES_WEB_DIST", &web_dist);
    }
    if let Some(skills_dir) = runtime::current_bundled_skills_dir() {
        cmd.env("HERMES_BUNDLED_SKILLS", &skills_dir);
    }
    if let Some(plugins_dir) = runtime::current_bundled_plugins_dir() {
        cmd.env("HERMES_BUNDLED_PLUGINS", &plugins_dir);
    }
    if let Some(node) = runtime::current_node_binary() {
        cmd.env("HERMES_NODE", &node);
    }
    if let Some(tui_dir) = runtime::current_tui_dir() {
        cmd.env("HERMES_TUI_DIR", &tui_dir);
    }

    // Security boundary (Core P-192): NEVER pass process-global HERMES_YOLO_MODE
    // into a multiplexed managed Gateway serving all profiles and IM bots.
    // Per-session YOLO is controlled via canonical `config.set(key="yolo")`.
    cmd.env_remove("HERMES_YOLO_MODE");

    if let Some(ref url) = options.remote_base_url {
        cmd.env("HERMES_DESKTOP_REMOTE_BASE_URL", url);
    }

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(target_os = "windows")]
    {
        use crate::win_console::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW};
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }

    let (mut child, child_pid, job_handle) = {
        let mut gate = dashboard::spawn_gate();
        if gate.exiting {
            return Err(dashboard::app_exiting_error());
        }
        let child = cmd
            .spawn()
            .map_err(|e| AppError::DashboardStartup(crate::spawn_error::describe(&cmd, &e)))?;
        let child_pid = child.id();
        gate.spawned
            .retain(|entry| !dashboard::pid_has_exited(entry.pid));
        gate.spawned.push(dashboard::UnregisteredDashboard {
            api_base_url: String::new(),
            pid: child_pid,
        });
        crate::path_resolver::mark_applied_to_runtime(&effective_path);

        let job_handle = {
            #[cfg(windows)]
            {
                match dashboard::create_dashboard_job(&child) {
                    Ok(job) => Some(job),
                    Err(err) => {
                        log::warn!(
                            "Failed to attach managed gateway to Windows Job Object: {}",
                            err
                        );
                        None
                    }
                }
            }
            #[cfg(not(windows))]
            {
                None
            }
        };
        (child, child_pid, job_handle)
    };

    dashboard::drain_dashboard_output(&mut child);

    // Poll read-only discovery until our managed gateway reaches `ready` (or
    // detects early child death / timeout).
    let start = Instant::now();
    let endpoint = loop {
        if dashboard::app_exiting() {
            let _ = child.kill();
            let _ = child.wait();
            dashboard::forget_spawned(child_pid);
            return Err(dashboard::app_exiting_error());
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                dashboard::forget_spawned(child_pid);
                return Err(AppError::DashboardStartup(format!(
                    "托管 Gateway 进程提前退出（{status}），请查看托管日志确认配置或环境"
                )));
            }
            Ok(None) => {}
            Err(err) => {
                dashboard::forget_spawned(child_pid);
                return Err(AppError::DashboardStartup(format!(
                    "无法检查托管 Gateway 进程状态: {err}"
                )));
            }
        }
        if let Ok(verdict) = discover_local_gateway_readonly(
            Path::new(&program),
            &prefix_args,
            &cli_env,
            MANAGED_GATEWAY_PROBE_TIMEOUT,
        )
        .await
        {
            if verdict.is_attachable() {
                if let Some(ep) = verdict.endpoint {
                    let expected_home = canonicalize_loose(&gateway_home);
                    let discovered_home = canonicalize_loose(Path::new(&ep.profile_id));
                    if ep.validate_local().is_ok()
                        && dashboard::same_path(
                            &discovered_home.to_string_lossy(),
                            &expected_home.to_string_lossy(),
                        )
                    {
                        break ep;
                    }
                }
            }
        }
        if start.elapsed() >= MANAGED_GATEWAY_READY_TIMEOUT {
            let _ = write_planned_stop_marker(&gateway_home, child_pid);
            let _ = child.kill();
            let _ = child.wait();
            dashboard::forget_spawned(child_pid);
            return Err(AppError::DashboardStartup(format!(
                "托管 Gateway 在 {} 秒内未就绪",
                MANAGED_GATEWAY_READY_TIMEOUT.as_secs()
            )));
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    };

    let api_base_url = endpoint.api_origin.clone();
    let instance_id = endpoint.instance_id.clone();

    let marker_path = dashboard::ownership_marker_path_display();
    let runtime_version = runtime::read_current_record().map(|r| r.runtime_version);
    let marker = DashboardOwnershipMarker {
        schema_version: dashboard::OWNERSHIP_MARKER_SCHEMA_VERSION,
        run_id: format!("{}-{}", std::process::id(), dashboard::now_millis()),
        desktop_pid: std::process::id(),
        dashboard_pid: child_pid,
        api_base_url: api_base_url.clone(),
        hermes_home: gateway_home.to_string_lossy().to_string(),
        runtime_root: runtime::runtime_root().to_string_lossy().to_string(),
        gateway_runtime_dir: gateway_runtime_dir.to_string_lossy().to_string(),
        gateway_lock_dir: Some(gateway_lock_dir.to_string_lossy().to_string()),
        started_at_ms: dashboard::now_millis(),
        runtime_version,
        claimed_ports: Vec::new(),
    };
    if let Err(err) = dashboard::write_ownership_marker(&marker) {
        log::warn!("Failed to write managed gateway ownership marker: {}", err);
    }

    let native_client = Arc::new(NativeGatewayClient::new(
        endpoint,
        Some(PathBuf::from(&program)),
        prefix_args.clone(),
        cli_env,
    ));

    let meta = ManagedGatewayMeta {
        gateway_home,
        host_state_dir,
        instance_id,
        native_client: Arc::clone(&native_client),
    };

    log::info!(
        "Managed Gateway ready at {} (pid {}, instance {})",
        api_base_url,
        child_pid,
        meta.instance_id
    );

    let handle = DashboardHandle {
        api_base_url,
        session_token: None,
        owns_process: true,
        command_program: Some(program),
        command_args: spawn_args,
        gateway_runtime_dir: Some(gateway_runtime_dir.to_string_lossy().to_string()),
        gateway_lock_dir: Some(gateway_lock_dir.to_string_lossy().to_string()),
        ownership_marker_path: Some(marker_path),
        ownership_state: Some("owned-managed-gateway".to_string()),
        job_handle,
        attached_pid: None,
        child: Some(child),
        port_locks: None,
        managed_gateway: Some(meta),
        drop_stop_suppressed: false,
    };

    Ok(ManagedBackend {
        handle,
        native_gateway: Some(native_client),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serial_test::serial;

    #[test]
    #[serial]
    fn managed_gateway_enabled_respects_legacy_escape_hatch() {
        std::env::remove_var("HERMES_DESKTOP_LEGACY_DASHBOARD");
        assert!(managed_gateway_enabled());

        std::env::set_var("HERMES_DESKTOP_LEGACY_DASHBOARD", "1");
        assert!(!managed_gateway_enabled());

        std::env::set_var("HERMES_DESKTOP_LEGACY_DASHBOARD", "true");
        assert!(!managed_gateway_enabled());

        std::env::set_var("HERMES_DESKTOP_LEGACY_DASHBOARD", "0");
        assert!(managed_gateway_enabled());
        std::env::remove_var("HERMES_DESKTOP_LEGACY_DASHBOARD");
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

    #[test]
    fn managed_backend_role_filter_uses_exact_argv_positions() {
        let s = |items: &[&str]| items.iter().map(|v| (*v).to_string()).collect::<Vec<_>>();
        assert!(argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "--profile",
            "default",
            "gateway",
            "run",
        ])));
        assert!(argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "-p",
            "work",
            "gateway",
            "run",
            "--replace",
        ])));
        assert!(argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "dashboard",
            "--port",
            "9120",
        ])));
        assert!(argv_looks_like_managed_backend(&s(&[
            "/runtime/python3",
            "-P",
            "-u",
            "-m",
            "gateway.run",
        ])));
        assert!(argv_looks_like_managed_backend(&s(&[
            "/runtime/python3",
            "-m",
            "tui_gateway.server",
            "--port",
            "9120",
        ])));
        assert!(argv_looks_like_managed_backend(&s(&[
            "/runtime/python3",
            "/runtime/app/gateway/run.py",
        ])));

        // Helpers & unrelated subcommands must be rejected even if they contain
        // words like `gateway` or `dashboard` as arguments.
        assert!(!argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "gateway",
            "stop",
        ])));
        assert!(!argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "gateway",
            "tickets",
            "--serve",
        ])));
        assert!(!argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "gateway",
            "attach",
            "--json",
        ])));
        assert!(!argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "gateway",
            "status",
        ])));
        assert!(!argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "chat",
            "-q",
            "dashboard",
        ])));
        assert!(!argv_looks_like_managed_backend(&s(&[
            "/runtime/hermes",
            "chat",
            "-q",
            "gateway run",
        ])));
        assert!(!argv_looks_like_managed_backend(&s(&[
            "/runtime/python3",
            "-c",
            "print('gateway run dashboard')",
        ])));
    }

    #[test]
    fn write_planned_stop_marker_emits_core_compatible_schema() {
        let dir = tempfile::TempDir::new().unwrap();
        let path = write_planned_stop_marker(dir.path(), 42424).unwrap();
        assert_eq!(path, dir.path().join(PLANNED_STOP_MARKER_FILENAME));
        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(raw["target_pid"], 42424);
        assert!(raw["target_start_time"].is_null());
        assert_eq!(raw["stopper_pid"], std::process::id());
        let written_at = raw["written_at"].as_str().unwrap();
        assert!(written_at.ends_with('Z') && written_at.contains('T'));
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn ensure_managed_backend_spawns_discovers_freezes_kanban_and_stops_cleanly() {
        use std::io::{BufRead, BufReader, Write};
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::UnixListener;

        let dir = tempfile::Builder::new()
            .prefix("hgw-m2-")
            .tempdir_in("/tmp")
            .unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", &root);
        std::env::remove_var("HERMES_DESKTOP_LEGACY_DASHBOARD");
        dashboard::reset_app_exiting_for_tests();

        let home = root.join("hermes-home");
        fs::create_dir_all(&home).unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();

        // 1. Mock HTTP Kanban server verifying freeze -> boards -> workers -> reclaim
        //    with single-use X-Hermes-Gateway-Ticket and zero Origin/Authorization headers.
        let (api_base, seen_requests) = crate::kanban_exit::tests::fake_dashboard(|req| {
            let line = req.lines().next().unwrap_or("");
            if line.starts_with("POST /api/plugins/kanban/dispatch/freeze?timeout_seconds=") {
                (
                    200,
                    r#"{"ok":true,"frozen":true,"drained":true,"in_flight":0}"#.to_string(),
                )
            } else if line.starts_with("GET /api/plugins/kanban/boards ") {
                (200, r#"{"boards":[{"slug":"default"}]}"#.to_string())
            } else if line.starts_with("GET /api/plugins/kanban/workers/active?board=default ") {
                (200, r#"{"workers":[{"task_id":"t_live_1"}]}"#.to_string())
            } else if line
                .starts_with("POST /api/plugins/kanban/tasks/t_live_1/reclaim?board=default ")
            {
                (200, r#"{"ok":true,"task_id":"t_live_1"}"#.to_string())
            } else {
                (404, "{}".to_string())
            }
        });

        // 2. Bind mock Unix control socket on a dedicated OS thread so synchronous
        //    `stop_for_app_exit` on this single-threaded test runtime never starves it.
        let sock_path = home.join("gateway.sock");
        let uds = UnixListener::bind(&sock_path).unwrap();
        fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600)).unwrap();
        let expected_home = home.to_string_lossy().to_string();
        let _uds_thread = std::thread::spawn(move || {
            for seq in 1..=8u32 {
                let Ok((mut stream, _)) = uds.accept() else {
                    break;
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    continue;
                }
                let reply = serde_json::json!({
                    "ok": true,
                    "protocol": 1,
                    "id": 1,
                    "result": {
                        "instance_id": "m2-gw-inst-1",
                        "profile_id": expected_home,
                        "ticket": format!("m2-ticket-{seq}")
                    }
                })
                .to_string();
                let _ = stream.write_all(format!("{reply}\n").as_bytes());
            }
        });

        // 3. Fake bundled `hermes` CLI script implementing tickets --probe,
        //    --profile default gateway run, and gateway attach --json.
        let bin_dir = root.join("fake-runtime");
        fs::create_dir_all(&bin_dir).unwrap();
        let fake_cli = bin_dir.join("hermes");
        let ep_json = serde_json::json!({
            "profile_id": home.to_string_lossy(),
            "instance_id": "m2-gw-inst-1",
            "authority_epoch": 1,
            "runtime_protocol": 1,
            "api_origin": api_base,
            "capabilities": ["session-authority-v1"],
            "supervisor": "desktop",
            "control_home": null,
            "code_sha": "abcdef1234",
            "transport": null
        })
        .to_string();
        let script = format!(
            r#"#!/bin/sh
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--probe" ]; then
  printf '%s\n' '{{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"windows_service_session":false,"managed_lifecycle_revision":1,"managed_capabilities":["host_state_isolation_v1","kanban_dispatch_freeze_v1"]}}'
  exit 0
fi
if [ "$1" = "gateway" ] && [ "$2" = "attach" ]; then
  if [ -f "$HERMES_HOME/.fake-gw-ready" ]; then
    printf '%s\n' '{{"state":"ready","reason_code":null,"detail":null,"endpoint":{ep_json},"client_code_sha":"abcdef1234","start_context":{{"windows_service_session":false}}}}'
    exit 0
  fi
  printf '%s\n' '{{"state":"absent","reason_code":"not_running","endpoint":null,"start_context":{{"windows_service_session":false}}}}'
  exit 5
fi
if [ "$1" = "--profile" ] && [ "$2" = "default" ] && [ "$3" = "gateway" ] && [ "$4" = "run" ]; then
  if [ -n "${{HERMES_YOLO_MODE:-}}" ]; then
    echo "HERMES_YOLO_MODE must not be set on managed gateway" >&2
    exit 9
  fi
  touch "$HERMES_HOME/.fake-gw-ready"
  trap 'rm -f "$HERMES_HOME/.fake-gw-ready"; exit 0' TERM INT
  while [ ! -f "$HERMES_HOME/.gateway-planned-stop.json" ]; do
    sleep 0.05
  done
  rm -f "$HERMES_HOME/.fake-gw-ready"
  exit 0
fi
exit 2
"#
        );
        fs::write(&fake_cli, script).unwrap();
        fs::set_permissions(&fake_cli, fs::Permissions::from_mode(0o755)).unwrap();
        runtime::write_test_current_record(&fake_cli);

        // Even if the parent process and legacy ui_store enable YOLO, the multiplexed
        // managed Gateway must strip HERMES_YOLO_MODE (Core P-192).
        std::env::set_var("HERMES_YOLO_MODE", "1");
        let _ = crate::ui_store::set_yolo_mode(&home.to_string_lossy(), true);

        let options = EnsureDashboardOptions {
            host: "127.0.0.1".to_string(),
            port: 9120,
            hermes_home: home.to_string_lossy().to_string(),
            allow_external_agent: false,
            allow_port_fallback: true,
            connection_mode: crate::connection::ConnectionMode::Managed,
            remote_base_url: None,
        };

        let mut backend = ensure_managed_backend(options)
            .await
            .expect("managed gateway boot should succeed");
        assert!(backend.native_gateway.is_some());
        assert!(backend.handle.managed_gateway.is_some());
        assert_eq!(backend.handle.api_base_url, api_base);
        assert!(backend.handle.owns_process);

        // Shut down via single-process exit path (must freeze -> reclaim -> planned-stop).
        let stopped = backend
            .handle
            .stop_for_app_exit(None, &home.to_string_lossy());
        assert!(stopped, "managed gateway must stop cleanly");
        assert!(
            home.join(PLANNED_STOP_MARKER_FILENAME).exists(),
            "planned-stop marker must be written"
        );

        let recorded: Vec<String> = {
            let guard = seen_requests.lock().unwrap_or_else(|e| e.into_inner());
            guard.clone()
        };
        assert_eq!(
            recorded.len(),
            4,
            "expected freeze + boards + workers + reclaim, got {recorded:?}"
        );
        assert!(
            recorded[0].starts_with("POST /api/plugins/kanban/dispatch/freeze?timeout_seconds=")
        );
        assert!(recorded[1].starts_with("GET /api/plugins/kanban/boards "));
        assert!(recorded[2].starts_with("GET /api/plugins/kanban/workers/active?board=default "));
        assert!(recorded[3]
            .starts_with("POST /api/plugins/kanban/tasks/t_live_1/reclaim?board=default "));
        for (idx, req) in recorded.iter().enumerate() {
            let lower = req.to_ascii_lowercase();
            assert!(
                lower.contains(&format!("x-hermes-gateway-ticket: m2-ticket-{}", idx + 1)),
                "request {idx} missing fresh single-use ticket: {req}"
            );
            assert!(
                !lower.contains("origin:") && !lower.contains("authorization:"),
                "request {idx} leaked origin/authorization: {req}"
            );
        }

        std::env::remove_var("HERMES_YOLO_MODE");
        std::env::remove_var("HERMES_DESKTOP_AGENT_COMMAND");
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn normal_process_exit_reclaims_tasks_and_suppresses_drop_even_when_freeze_not_drained() {
        use std::io::{BufRead, BufReader, Write};
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::UnixListener;

        let dir = tempfile::Builder::new()
            .prefix("hgw-m2-exit-")
            .tempdir_in("/tmp")
            .unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", &root);
        std::env::remove_var("HERMES_DESKTOP_LEGACY_DASHBOARD");
        dashboard::reset_app_exiting_for_tests();

        let home = root.join("hermes-home");
        fs::create_dir_all(&home).unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();

        let (api_base, seen_requests) = crate::kanban_exit::tests::fake_dashboard(|req| {
            let line = req.lines().next().unwrap_or("");
            if line.starts_with("POST /api/plugins/kanban/dispatch/freeze?timeout_seconds=") {
                (
                    200,
                    r#"{"ok":true,"frozen":true,"drained":false,"in_flight":1}"#.to_string(),
                )
            } else if line.starts_with("GET /api/plugins/kanban/boards ") {
                (200, r#"{"boards":[{"slug":"default"}]}"#.to_string())
            } else if line.starts_with("GET /api/plugins/kanban/workers/active?board=default ") {
                (200, r#"{"workers":[{"task_id":"t_busy_1"}]}"#.to_string())
            } else if line
                .starts_with("POST /api/plugins/kanban/tasks/t_busy_1/reclaim?board=default ")
            {
                (200, r#"{"ok":true,"task_id":"t_busy_1"}"#.to_string())
            } else {
                (404, "{}".to_string())
            }
        });

        let sock_path = home.join("gateway.sock");
        let uds = UnixListener::bind(&sock_path).unwrap();
        fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600)).unwrap();
        let expected_home = home.to_string_lossy().to_string();
        let _uds_thread = std::thread::spawn(move || {
            for seq in 1..=16u32 {
                let Ok((mut stream, _)) = uds.accept() else {
                    break;
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    continue;
                }
                let reply = serde_json::json!({
                    "ok": true,
                    "protocol": 1,
                    "id": 1,
                    "result": {
                        "instance_id": "m2-gw-exit-1",
                        "profile_id": expected_home,
                        "ticket": format!("m2-exit-ticket-{seq}")
                    }
                })
                .to_string();
                let _ = stream.write_all(format!("{reply}\n").as_bytes());
            }
        });

        let bin_dir = root.join("fake-runtime");
        fs::create_dir_all(&bin_dir).unwrap();
        let fake_cli = bin_dir.join("hermes");
        let ep_json = serde_json::json!({
            "profile_id": home.to_string_lossy(),
            "instance_id": "m2-gw-exit-1",
            "authority_epoch": 1,
            "runtime_protocol": 1,
            "api_origin": api_base,
            "capabilities": ["session-authority-v1"],
            "supervisor": "desktop",
            "control_home": null,
            "code_sha": "abcdef1234",
            "transport": null
        })
        .to_string();
        let script = format!(
            r#"#!/bin/sh
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--probe" ]; then
  printf '%s\n' '{{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"windows_service_session":false,"managed_lifecycle_revision":1,"managed_capabilities":["host_state_isolation_v1","kanban_dispatch_freeze_v1"]}}'
  exit 0
fi
if [ "$1" = "gateway" ] && [ "$2" = "attach" ]; then
  if [ -f "$HERMES_HOME/.fake-gw-ready" ]; then
    printf '%s\n' '{{"state":"ready","reason_code":null,"detail":null,"endpoint":{ep_json},"client_code_sha":"abcdef1234","start_context":{{"windows_service_session":false}}}}'
    exit 0
  fi
  printf '%s\n' '{{"state":"absent","reason_code":"not_running","endpoint":null,"start_context":{{"windows_service_session":false}}}}'
  exit 5
fi
if [ "$1" = "--profile" ] && [ "$2" = "default" ] && [ "$3" = "gateway" ] && [ "$4" = "run" ]; then
  touch "$HERMES_HOME/.fake-gw-ready"
  trap 'rm -f "$HERMES_HOME/.fake-gw-ready"; exit 0' TERM INT
  while [ ! -f "$HERMES_HOME/.gateway-planned-stop.json" ]; do
    sleep 0.05
  done
  rm -f "$HERMES_HOME/.fake-gw-ready"
  exit 0
fi
exit 2
"#
        );
        fs::write(&fake_cli, script).unwrap();
        fs::set_permissions(&fake_cli, fs::Permissions::from_mode(0o755)).unwrap();
        runtime::write_test_current_record(&fake_cli);

        let mut backend = ensure_managed_backend(EnsureDashboardOptions {
            host: "127.0.0.1".to_string(),
            port: 9120,
            hermes_home: home.to_string_lossy().to_string(),
            allow_external_agent: false,
            allow_port_fallback: true,
            connection_mode: crate::connection::ConnectionMode::Managed,
            remote_base_url: None,
        })
        .await
        .expect("managed gateway boot should succeed");

        let stopped = backend.handle.stop_for_process_exit(
            None,
            &home.to_string_lossy(),
            ShutdownBudget::Normal,
        );
        assert!(stopped, "process exit must still stop managed gateway");
        assert!(
            backend.handle.drop_stop_suppressed,
            "Drop must be suppressed after stop_for_process_exit"
        );
        drop(backend.handle);

        let recorded: Vec<String> = seen_requests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        assert!(
            recorded
                .iter()
                .any(|r| r.starts_with("POST /api/plugins/kanban/tasks/t_busy_1/reclaim?")),
            "Normal process exit must perform best-effort reclaim before stopping, saw: {recorded:?}"
        );
        assert!(
            !recorded
                .iter()
                .any(|r| r.starts_with("POST /api/plugins/kanban/dispatch/unfreeze")),
            "Process exit must not unfreeze into an unguarded Drop stop: {recorded:?}"
        );

        std::env::remove_var("HERMES_DESKTOP_AGENT_COMMAND");
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }
}
