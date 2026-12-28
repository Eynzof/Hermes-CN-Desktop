// Dashboard process management.
//
// Replaces hermes-cn-ui-v1/apps/desktop/src/main/hermes-process.ts.
// Responsible for probing, spawning, and managing the hermes dashboard subprocess.

#[cfg(windows)]
use crate::win_console::HideConsoleWindow;
use std::fs;
use std::io::Write;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{
    io::{BufRead, BufReader, Read},
    thread,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::AppError;
#[cfg(unix)]
use crate::process::port_lock::process_group_kill_target;
use crate::process::port_lock::{
    claim_port_set, cleanup_stale_port_locks, pid_is_running, release_orphaned_port_locks,
    reset_local_claims, PortLock,
};
use crate::state::{DashboardHandle, DashboardJobHandle};

// A freshly installed onefile runtime can spend tens of seconds on macOS
// unpacking/importing its embedded Python payload before the dashboard process
// begins serving HTTP. Local-source dev runtimes can also cross the old 60s
// boundary on cold caches, leaving a dashboard that becomes ready just after
// bootstrap has already failed. Keep a wider production-safe margin.
const DASHBOARD_READY_TIMEOUT: Duration = Duration::from_secs(120);
const PROBE_TIMEOUT: Duration = Duration::from_millis(900);
const SESSION_TOKEN_TIMEOUT: Duration = Duration::from_secs(3);
const ATTACHED_DASHBOARD_TIMEOUT: Duration = Duration::from_secs(5);
const SHUTDOWN_HTTP_TIMEOUT: Duration = Duration::from_millis(800);
const FAST_SHUTDOWN_HTTP_TIMEOUT: Duration = Duration::from_millis(400);
const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(2500);
const FAST_GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(1200);
const FORCE_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(1200);
const FAST_FORCE_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(500);

/// Exit shutdown time budget: `Normal` for interactive quit/update, `Fast` for
/// OS session termination (`WM_ENDSESSION`, Windows 5s grace window).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutdownBudget {
    Normal,
    Fast,
}

impl ShutdownBudget {
    pub fn shutdown_http_timeout(self) -> Duration {
        match self {
            ShutdownBudget::Normal => SHUTDOWN_HTTP_TIMEOUT,
            ShutdownBudget::Fast => FAST_SHUTDOWN_HTTP_TIMEOUT,
        }
    }

    pub fn graceful_shutdown_timeout(self) -> Duration {
        match self {
            ShutdownBudget::Normal => GRACEFUL_SHUTDOWN_TIMEOUT,
            ShutdownBudget::Fast => FAST_GRACEFUL_SHUTDOWN_TIMEOUT,
        }
    }

    pub fn force_shutdown_timeout(self) -> Duration {
        match self {
            ShutdownBudget::Normal => FORCE_SHUTDOWN_TIMEOUT,
            ShutdownBudget::Fast => FAST_FORCE_SHUTDOWN_TIMEOUT,
        }
    }
}
pub(crate) const OWNERSHIP_MARKER_SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_DESKTOP_DASHBOARD_PORT: u16 = 9120;
const DASHBOARD_PORT_FALLBACK_LIMIT: u16 = 20;
/// How many spawn attempts (initial + retries on a lost bind race) before
/// giving up — bounds the damage of a crash-looping runtime, which would
/// otherwise burn the entire fallback range one kernel at a time.
const SPAWN_ATTEMPT_LIMIT: usize = 3;

/// Exit coordination for dashboard spawns (LIFE-06). `exiting` is set once
/// the app has begun exiting; `spawned` lists the dashboards this process
/// started that startup has not stopped itself. Starting a child (and writing
/// its ownership marker) happens under this lock, and the exit path sets the
/// flag under it before it looks for dashboards to stop. So a dashboard is
/// either started before the flag, and listed here for the exit path even if
/// its marker could not be written, or not started at all. Only the spawn and
/// the marker write are inside the lock; the slow gateway preflight is not.
pub(crate) struct SpawnGate {
    pub(crate) exiting: bool,
    pub(crate) spawned: Vec<UnregisteredDashboard>,
}

static SPAWN_GATE: Mutex<SpawnGate> = Mutex::new(SpawnGate {
    exiting: false,
    spawned: Vec::new(),
});

pub(crate) fn spawn_gate() -> std::sync::MutexGuard<'static, SpawnGate> {
    SPAWN_GATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Called by the app's exit path before it stops the dashboard. Waits only
/// for a spawn in progress to start its child and write its marker.
pub fn mark_app_exiting() {
    spawn_gate().exiting = true;
}

pub(crate) fn app_exiting() -> bool {
    spawn_gate().exiting
}

/// Startup stopped this child itself (failed attempt, or exit during startup).
pub(crate) fn forget_spawned(pid: u32) {
    spawn_gate().spawned.retain(|found| found.pid != pid);
}

#[cfg(test)]
pub(crate) fn reset_app_exiting_for_tests() {
    let mut gate = spawn_gate();
    gate.exiting = false;
    gate.spawned.clear();
}

pub(crate) fn app_exiting_error() -> AppError {
    AppError::DashboardStartup("应用正在退出，未启动内核服务".to_string())
}
static SESSION_TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"__HERMES_SESSION_TOKEN__="([^"]+)""#).expect("valid session token regex")
});
static PROBE_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(PROBE_TIMEOUT)
        .build()
        .expect("valid dashboard probe HTTP client")
});
static SESSION_TOKEN_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(SESSION_TOKEN_TIMEOUT)
        .build()
        .expect("valid dashboard session token HTTP client")
});
static ATTACHED_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(ATTACHED_DASHBOARD_TIMEOUT)
        .build()
        .expect("valid attached dashboard HTTP client")
});

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardOwnershipMarker {
    pub schema_version: u32,
    pub run_id: String,
    pub desktop_pid: u32,
    pub dashboard_pid: u32,
    pub api_base_url: String,
    pub hermes_home: String,
    pub runtime_root: String,
    pub gateway_runtime_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gateway_lock_dir: Option<String>,
    pub started_at_ms: u128,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_version: Option<String>,
    /// Ports this desktop instance has claimed via the shared lock file.
    /// Used to break orphaned locks when adopting a stale marker.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub claimed_ports: Vec<u16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MarkerOwnerState {
    Missing,
    LiveDesktopOwner,
    StaleDesktopOwner,
    NotThisDashboard,
}

pub fn ownership_marker_path() -> PathBuf {
    crate::process::runtime::runtime_root().join("desktop-owner.json")
}

pub fn ownership_marker_path_display() -> String {
    ownership_marker_path().to_string_lossy().to_string()
}

/// Build the base URL for a dashboard at the given host and port.
pub fn dashboard_base_url(host: &str, port: u16) -> String {
    format!("http://{}:{}", host, port)
}

fn fallback_ports(start: u16) -> Vec<u16> {
    let mut ports = Vec::new();
    for offset in 1..=DASHBOARD_PORT_FALLBACK_LIMIT {
        let Some(port) = start.checked_add(offset) else {
            break;
        };
        ports.push(port);
    }
    ports
}

/// The base satellite ports that a desktop-managed dashboard tree may bind
/// (webhook, proxy).  These are offset from ``DEFAULT_DESKTOP_DASHBOARD_PORT``
/// so that multiple Hermes instances can coexist without colliding:
///
/// ```text
///     dashboard=9120 → [9120, 8644, 8645]
///     dashboard=9121 → [9121, 8646, 8647]
///     dashboard=9122 → [9122, 8648, 8649]
///     ...
/// ```
///
/// Must be kept in sync with the Python ``_compute_well_known_ports`` in
/// ``hermes_cli/main.py``.
const SATELLITE_PORT_BASE_WEBHOOK: u16 = 8644;
const SATELLITE_PORT_BASE_PROXY: u16 = 8645;

/// Build the full set of ports to claim for a dashboard at ``dashboard_port``.
fn ports_to_claim(dashboard_port: u16) -> Vec<u16> {
    let offset = u32::from(dashboard_port.saturating_sub(DEFAULT_DESKTOP_DASHBOARD_PORT)) * 2;
    let mut ports = vec![dashboard_port];

    for base in [SATELLITE_PORT_BASE_WEBHOOK, SATELLITE_PORT_BASE_PROXY] {
        let candidate = u32::from(base) + offset;
        if let Ok(port) = u16::try_from(candidate) {
            if !ports.contains(&port) {
                ports.push(port);
            }
        }
    }

    ports
}

/// Try to claim the full port set for a candidate dashboard port.
fn try_claim_dashboard_ports(dashboard_port: u16, hermes_home: &str) -> Option<Vec<PortLock>> {
    claim_port_set(&ports_to_claim(dashboard_port), Path::new(hermes_home))
}

pub(crate) fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

pub(crate) fn read_ownership_marker() -> Option<DashboardOwnershipMarker> {
    let path = ownership_marker_path();
    let content = fs::read_to_string(path).ok()?;
    serde_json::from_str(&content).ok()
}

pub(crate) fn write_ownership_marker(marker: &DashboardOwnershipMarker) -> Result<(), String> {
    let path = ownership_marker_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(marker).map_err(|e| e.to_string())?;
    fs::write(path, format!("{}\n", json)).map_err(|e| e.to_string())
}

fn rewrite_ownership_marker_for_current_desktop(
    marker: &DashboardOwnershipMarker,
) -> Result<DashboardOwnershipMarker, String> {
    let next = DashboardOwnershipMarker {
        schema_version: OWNERSHIP_MARKER_SCHEMA_VERSION,
        run_id: format!("{}-{}", std::process::id(), now_millis()),
        desktop_pid: std::process::id(),
        dashboard_pid: marker.dashboard_pid,
        api_base_url: marker.api_base_url.clone(),
        hermes_home: marker.hermes_home.clone(),
        runtime_root: marker.runtime_root.clone(),
        gateway_runtime_dir: marker.gateway_runtime_dir.clone(),
        gateway_lock_dir: marker.gateway_lock_dir.clone(),
        started_at_ms: now_millis(),
        runtime_version: marker.runtime_version.clone(),
        claimed_ports: marker.claimed_ports.clone(),
    };
    write_ownership_marker(&next)?;
    Ok(next)
}

pub fn remove_ownership_marker_path(path: Option<&str>) {
    let marker_path = path
        .map(PathBuf::from)
        .unwrap_or_else(ownership_marker_path);
    if let Err(err) = fs::remove_file(&marker_path) {
        if err.kind() != std::io::ErrorKind::NotFound {
            log::warn!(
                "Failed to remove dashboard ownership marker {}: {}",
                marker_path.display(),
                err
            );
        }
    }
}

/// The same directory, however it is spelled (symlinks, trailing separator).
pub(crate) fn same_path(left: &str, right: &str) -> bool {
    let left = fs::canonicalize(left).unwrap_or_else(|_| PathBuf::from(left));
    let right = fs::canonicalize(right).unwrap_or_else(|_| PathBuf::from(right));
    left == right
}

fn marker_owner_state(
    marker: Option<&DashboardOwnershipMarker>,
    api_base_url: &str,
    hermes_home: &str,
) -> MarkerOwnerState {
    let Some(marker) = marker else {
        return MarkerOwnerState::Missing;
    };
    if marker.schema_version != OWNERSHIP_MARKER_SCHEMA_VERSION
        || marker.api_base_url != api_base_url
        || !same_path(&marker.hermes_home, hermes_home)
    {
        return MarkerOwnerState::NotThisDashboard;
    }
    if pid_is_running(marker.desktop_pid) {
        MarkerOwnerState::LiveDesktopOwner
    } else {
        MarkerOwnerState::StaleDesktopOwner
    }
}

// pid_is_running is imported from port_lock.rs (the single canonical
// implementation, using OpenProcess on Windows and libc::kill on Unix).

pub(crate) fn wait_for_child_exit(child: &mut Child, timeout: Duration) -> bool {
    let pid = child.id();
    let start = Instant::now();
    while start.elapsed() < timeout {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => thread::sleep(Duration::from_millis(80)),
            Err(_) => return pid_has_exited(pid),
        }
    }
    match child.try_wait() {
        Ok(Some(_)) => true,
        Ok(None) => false,
        Err(_) => pid_has_exited(pid),
    }
}

pub(crate) fn wait_for_pid_exit(pid: u32, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if pid_has_exited(pid) {
            return true;
        }
        thread::sleep(Duration::from_millis(80));
    }
    pid_has_exited(pid)
}

/// `kill(pid, 0)` also succeeds for a zombie: a child of this process that
/// has exited but is not reaped yet because its `Child` is held elsewhere (the
/// startup task waiting for the dashboard). That process has exited.
pub(crate) fn pid_has_exited(pid: u32) -> bool {
    if !pid_is_running(pid) {
        return true;
    }
    pid_is_zombie(pid)
}

#[cfg(target_os = "macos")]
fn pid_is_zombie(pid: u32) -> bool {
    // `struct kinfo_proc` from sysctl(KERN_PROC_PID), as `ps` reads it. The
    // libc crate does not define it; only `kp_proc.p_stat` is needed, at a
    // fixed offset (after p_un, p_vmspace, p_sigacts, p_flag) on 64-bit macOS.
    const KINFO_PROC_SIZE: usize = 648;
    const P_STAT_OFFSET: usize = 36;
    const SZOMB: u8 = 5; // <sys/proc.h>
    let mut buf = [0u64; KINFO_PROC_SIZE / 8];
    let mut size = KINFO_PROC_SIZE;
    let mut mib = [
        libc::CTL_KERN,
        libc::KERN_PROC,
        libc::KERN_PROC_PID,
        pid as libc::c_int,
    ];
    let rc = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            buf.as_mut_ptr() as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || size != KINFO_PROC_SIZE {
        return false;
    }
    let bytes = unsafe { std::slice::from_raw_parts(buf.as_ptr() as *const u8, KINFO_PROC_SIZE) };
    bytes[P_STAT_OFFSET] == SZOMB
}

#[cfg(target_os = "linux")]
fn pid_is_zombie(pid: u32) -> bool {
    // /proc/<pid>/stat: "pid (comm) state ..."; comm may contain spaces.
    fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| {
            let after = &stat[stat.rfind(')')? + 1..];
            after.split_whitespace().next().map(|state| state == "Z")
        })
        .unwrap_or(false)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn pid_is_zombie(_pid: u32) -> bool {
    false
}

fn request_dashboard_shutdown(
    api_base_url: &str,
    session_token: Option<&str>,
    timeout: Duration,
) -> bool {
    let shutdown_url = format!("{}/api/shutdown", api_base_url.trim_end_matches('/'));
    let parsed = match url::Url::parse(&shutdown_url) {
        Ok(url) => url,
        Err(err) => {
            log::debug!("Invalid dashboard shutdown URL {}: {}", shutdown_url, err);
            return false;
        }
    };
    if parsed.scheme() != "http" {
        log::debug!(
            "Skipping dashboard graceful shutdown for unsupported scheme {}",
            parsed.scheme()
        );
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let port = parsed.port_or_known_default().unwrap_or(80);
    let path = match parsed.query() {
        Some(query) => format!("{}?{}", parsed.path(), query),
        None => parsed.path().to_string(),
    };

    let mut stream = match TcpStream::connect_timeout(
        &(host, port)
            .to_socket_addrs()
            .ok()
            .and_then(|mut addrs| addrs.next())
            .unwrap_or_else(|| std::net::SocketAddr::from(([127, 0, 0, 1], 0))),
        timeout,
    ) {
        Ok(stream) => stream,
        Err(err) => {
            log::debug!("Dashboard graceful shutdown endpoint unavailable: {}", err);
            return false;
        }
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let mut request = format!(
        "POST {} HTTP/1.1\r\nHost: {}:{}\r\nAccept: application/json\r\nContent-Length: 0\r\nConnection: close\r\n",
        path, host, port
    );
    if let Some(token) = session_token.filter(|token| !token.is_empty()) {
        request.push_str(&format!(
            "Authorization: Bearer {}\r\nX-Hermes-Session-Token: {}\r\n",
            token, token
        ));
    }
    request.push_str("\r\n");

    if let Err(err) = stream.write_all(request.as_bytes()) {
        log::debug!("Dashboard graceful shutdown request failed: {}", err);
        return false;
    }
    let mut response = String::new();
    if let Err(err) = stream.read_to_string(&mut response) {
        log::debug!("Dashboard graceful shutdown response failed: {}", err);
        return false;
    }
    let status = response
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(0);
    if (200..300).contains(&status) {
        true
    } else {
        if status != 404 {
            log::debug!(
                "Dashboard graceful shutdown endpoint returned HTTP {}",
                status
            );
        }
        false
    }
}

#[cfg(unix)]
pub(crate) fn signal_process_group(pid: u32, signal: libc::c_int) {
    let Some(pgid) = process_group_kill_target(pid) else {
        return;
    };
    let rc = unsafe { libc::kill(pgid, signal) };
    if rc != 0 {
        log::debug!(
            "Failed to signal dashboard process group {} with {}: {}",
            pid,
            signal,
            std::io::Error::last_os_error()
        );
    }
}

#[cfg(not(unix))]
#[allow(dead_code)]
fn signal_process_group(_pid: u32, _signal: i32) {}

#[cfg(windows)]
pub(crate) fn create_dashboard_job(child: &Child) -> Result<DashboardJobHandle, String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        return Err(std::io::Error::last_os_error().to_string());
    }

    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let set_ok = unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of_val(&info) as u32,
        )
    };
    if set_ok == 0 {
        let err = std::io::Error::last_os_error().to_string();
        unsafe { CloseHandle(job) };
        return Err(err);
    }

    let process = child.as_raw_handle() as HANDLE;
    let assign_ok = unsafe { AssignProcessToJobObject(job, process) };
    if assign_ok == 0 {
        let err = std::io::Error::last_os_error().to_string();
        unsafe { CloseHandle(job) };
        return Err(err);
    }

    Ok(unsafe { DashboardJobHandle::from_raw(job) })
}

#[cfg(windows)]
pub(crate) fn force_kill_process_tree_until(pid: u32, deadline: Instant) {
    if pid == 0 {
        return;
    }
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return;
    }
    let pid_arg = pid.to_string();
    let Ok(mut child) = Command::new("taskkill")
        .hide_console_window()
        .args(["/PID", &pid_arg, "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    let wait = remaining.min(Duration::from_millis(800));
    if !wait_for_child_exit(&mut child, wait) {
        let _ = child.kill();
        let _ = child.try_wait();
    }
}

#[cfg(windows)]
pub(crate) fn force_kill_process_tree(pid: u32) {
    force_kill_process_tree_until(pid, Instant::now() + Duration::from_secs(2));
}

/// Whether the dashboard we adopted (by PID, without a `Child`) is still
/// running: the PID is alive and, when its program can be read, it is a
/// runtime under `runtime_root` rather than an unrelated process that reused
/// the PID.
pub(crate) fn adopted_dashboard_alive(pid: u32, runtime_root: &Path) -> bool {
    match process_program(pid) {
        ProcessProgram::Gone => false,
        ProcessProgram::Unknown => true,
        ProcessProgram::Path(program) => {
            crate::gateway_watchdog::path_is_under(&program, runtime_root)
        }
    }
}

enum ProcessProgram {
    Gone,
    Unknown,
    Path(String),
}

fn process_program(pid: u32) -> ProcessProgram {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    if pid == 0 || !pid_is_running(pid) {
        return ProcessProgram::Gone;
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
        return ProcessProgram::Unknown;
    };
    let program = process
        .cmd()
        .first()
        .map(|arg| arg.to_string_lossy().to_string())
        .filter(|arg| !arg.is_empty())
        .or_else(|| process.exe().map(|exe| exe.to_string_lossy().to_string()));
    program.map_or(ProcessProgram::Unknown, ProcessProgram::Path)
}

/// A dashboard this desktop process spawned but has not registered as its
/// handle yet (the app quit while startup was still waiting for it), or one a
/// restart spawned after the old handle was taken. The ownership marker is
/// written right after spawn and names this process as its owner; the spawn
/// gate keeps the same in memory.
#[derive(Debug, Clone)]
pub struct UnregisteredDashboard {
    pub api_base_url: String,
    pub pid: u32,
}

/// Look for such dashboards, in the ownership marker and in the spawn gate.
/// `registered_pid` is the PID of the handle the app is about to stop, which
/// is not "unregistered". Call after [`mark_app_exiting`].
pub fn own_unregistered_dashboards(registered_pid: Option<u32>) -> Vec<UnregisteredDashboard> {
    let runtime_root = crate::process::runtime::runtime_root();
    let mut found: Vec<UnregisteredDashboard> = Vec::new();
    if let Some(marker) = read_ownership_marker() {
        if let Some(entry) = unregistered_from_marker(&marker, std::process::id(), registered_pid)
            .filter(|entry| adopted_dashboard_alive(entry.pid, Path::new(&marker.runtime_root)))
        {
            found.push(entry);
        }
    }
    for entry in spawn_gate().spawned.iter() {
        if Some(entry.pid) != registered_pid
            && !found.iter().any(|known| known.pid == entry.pid)
            && !pid_has_exited(entry.pid)
            && adopted_dashboard_alive(entry.pid, &runtime_root)
        {
            found.push(entry.clone());
        }
    }
    found
}

fn unregistered_from_marker(
    marker: &DashboardOwnershipMarker,
    desktop_pid: u32,
    registered_pid: Option<u32>,
) -> Option<UnregisteredDashboard> {
    (marker.desktop_pid == desktop_pid
        && marker.dashboard_pid != 0
        && Some(marker.dashboard_pid) != registered_pid)
        .then(|| UnregisteredDashboard {
            api_base_url: marker.api_base_url.clone(),
            pid: marker.dashboard_pid,
        })
}

/// Stop a dashboard found by [`own_unregistered_dashboards`] and drop its
/// marker. No session token is known yet, so this goes straight to signals.
pub fn stop_unregistered_dashboard(found: &UnregisteredDashboard) -> bool {
    stop_unregistered_dashboard_with_budget(found, ShutdownBudget::Normal)
}

/// Budget-aware variant of [`stop_unregistered_dashboard`] so OS-shutdown fast
/// exits never spend Normal teardown timeouts on a still-booting child (#15).
pub fn stop_unregistered_dashboard_with_budget(
    found: &UnregisteredDashboard,
    budget: ShutdownBudget,
) -> bool {
    let stopped = terminate_owned_dashboard_tree_with_budget(
        &found.api_base_url,
        None,
        Some(found.pid),
        None,
        budget,
    );
    if stopped {
        forget_spawned(found.pid);
        if let Some(marker) = read_ownership_marker() {
            if marker.dashboard_pid == found.pid {
                remove_ownership_marker_path(None);
            }
        }
    }
    stopped
}

/// A dashboard a previous desktop left on a port other than the one this
/// launch uses (for example one started while that desktop was quitting,
/// LIFE-06) is never adopted: adoption only looks at the primary port. Stop it
/// only when the ownership marker proves it is ours: same runtime root and
/// HERMES_HOME, the desktop that wrote the marker is gone, and the PID still
/// runs a program under our runtime root as `dashboard --port <marker port>`.
fn stop_orphan_dashboard_on_other_port(api_base_url: &str, hermes_home: &str) {
    let Some(marker) = read_ownership_marker() else {
        return;
    };
    if !orphan_marker_on_other_port(&marker, api_base_url, hermes_home) {
        return;
    }
    let Some(port) = url_port(&marker.api_base_url) else {
        return;
    };
    if !process_is_runtime_dashboard(marker.dashboard_pid, Path::new(&marker.runtime_root), port) {
        return;
    }
    log::warn!(
        "Stopping the dashboard a previous desktop (pid {}) left at {} (pid {})",
        marker.desktop_pid,
        marker.api_base_url,
        marker.dashboard_pid
    );
    if terminate_owned_dashboard_tree(&marker.api_base_url, None, Some(marker.dashboard_pid), None)
    {
        release_orphaned_port_locks(&marker.claimed_ports, Path::new(hermes_home));
        remove_ownership_marker_path(None);
    } else {
        log::warn!(
            "Dashboard pid {} left by a previous desktop did not stop",
            marker.dashboard_pid
        );
    }
}

fn orphan_marker_on_other_port(
    marker: &DashboardOwnershipMarker,
    api_base_url: &str,
    hermes_home: &str,
) -> bool {
    marker.schema_version == OWNERSHIP_MARKER_SCHEMA_VERSION
        && marker.api_base_url != api_base_url
        && marker.dashboard_pid != 0
        && marker.desktop_pid != std::process::id()
        && !pid_is_running(marker.desktop_pid)
        && same_path(&marker.hermes_home, hermes_home)
        && same_path(
            &marker.runtime_root,
            &crate::process::runtime::runtime_root().to_string_lossy(),
        )
}

fn url_port(api_base_url: &str) -> Option<u16> {
    url::Url::parse(api_base_url).ok()?.port()
}

/// The PID runs a program under `runtime_root` with `dashboard` and
/// `--port <port>` among its arguments. Unreadable means no.
fn process_is_runtime_dashboard(pid: u32, runtime_root: &Path, port: u16) -> bool {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    if pid == 0 || pid_has_exited(pid) {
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
    let args: Vec<String> = process
        .cmd()
        .iter()
        .map(|arg| arg.to_string_lossy().to_string())
        .collect();
    dashboard_command_matches(&args, runtime_root, port)
}

fn dashboard_command_matches(args: &[String], runtime_root: &Path, port: u16) -> bool {
    let Some(program) = args.first() else {
        return false;
    };
    let port = port.to_string();
    crate::gateway_watchdog::path_is_under(program, runtime_root)
        && args.iter().skip(1).any(|arg| arg == "dashboard")
        && args
            .windows(2)
            .any(|pair| pair[0] == "--port" && pair[1] == port)
}

pub fn terminate_owned_dashboard_tree(
    api_base_url: &str,
    child: Option<&mut Child>,
    fallback_pid: Option<u32>,
    session_token: Option<&str>,
) -> bool {
    terminate_owned_dashboard_tree_with_budget(
        api_base_url,
        child,
        fallback_pid,
        session_token,
        ShutdownBudget::Normal,
    )
}

pub fn terminate_owned_dashboard_tree_with_budget(
    api_base_url: &str,
    child: Option<&mut Child>,
    fallback_pid: Option<u32>,
    session_token: Option<&str>,
    budget: ShutdownBudget,
) -> bool {
    let shutdown_accepted =
        request_dashboard_shutdown(api_base_url, session_token, budget.shutdown_http_timeout());
    let graceful_wait = budget.graceful_shutdown_timeout();
    let force_wait = budget.force_shutdown_timeout();

    if let Some(child) = child {
        // When Core acknowledged POST /api/shutdown (HTTP 2xx), give it the
        // full graceful budget (2.5s normal / 1.2s fast) to flush SQLite and
        // exit cleanly. When the endpoint returned 404/unreachable (older Core),
        // skip the idle wait on Windows so we never waste 3.0s doing nothing.
        if shutdown_accepted && wait_for_child_exit(child, graceful_wait) {
            return true;
        }
        let pid = child.id();
        #[cfg(unix)]
        {
            signal_process_group(pid, libc::SIGTERM);
            let term_wait = if shutdown_accepted {
                force_wait
            } else {
                graceful_wait
            };
            if wait_for_child_exit(child, term_wait) {
                return true;
            }
            signal_process_group(pid, libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            force_kill_process_tree(pid);
        }
        let _ = child.kill();
        return child.wait().is_ok() || wait_for_pid_exit(pid, force_wait);
    }

    if let Some(pid) = fallback_pid {
        if shutdown_accepted && wait_for_pid_exit(pid, graceful_wait) {
            return true;
        }
        #[cfg(unix)]
        {
            signal_process_group(pid, libc::SIGTERM);
            let term_wait = if shutdown_accepted {
                force_wait
            } else {
                graceful_wait
            };
            if wait_for_pid_exit(pid, term_wait) {
                return true;
            }
            if pid_is_running(pid) {
                signal_process_group(pid, libc::SIGKILL);
            }
        }
        #[cfg(windows)]
        {
            force_kill_process_tree(pid);
        }
        return wait_for_pid_exit(pid, force_wait);
    }

    true
}

fn probe_dashboard_port(api_base_url: &str) -> bool {
    let parsed = match url::Url::parse(api_base_url) {
        Ok(url) => url,
        Err(err) => {
            log::debug!("Invalid dashboard probe URL {}: {}", api_base_url, err);
            return false;
        }
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let port = parsed.port_or_known_default().unwrap_or(80);
    let Some(addr) = (host, port)
        .to_socket_addrs()
        .ok()
        .and_then(|mut addrs| addrs.next())
    else {
        return false;
    };
    TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).is_ok()
}

/// Check if a compatible dashboard status endpoint is reachable at the given
/// base URL. Returns true if /api/status responds with 2xx or 401.
pub async fn probe_dashboard(api_base_url: &str) -> bool {
    let url = format!("{}/api/status", api_base_url);

    match PROBE_HTTP_CLIENT
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(res) => res.status().is_success() || res.status().as_u16() == 401,
        Err(_) => false,
    }
}

/// More tolerant probe for an already-running local/remote dashboard we do not
/// own. The normal readiness probe is intentionally short so managed startup
/// loops remain responsive, but a user CLI dashboard can briefly spend more
/// than 900ms in `/api/status` while spawning TUI sidecars or loading plugins.
/// Treat that as transient instead of reporting "9119 unreachable".
pub async fn probe_attached_dashboard(api_base_url: &str) -> bool {
    let url = format!("{}/api/status", api_base_url);

    for attempt in 0..3 {
        match ATTACHED_HTTP_CLIENT
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await
        {
            Ok(res) if res.status().is_success() || res.status().as_u16() == 401 => {
                return true;
            }
            Ok(res) => {
                log::debug!(
                    "Attached dashboard probe at {} returned HTTP {}",
                    api_base_url,
                    res.status()
                );
            }
            Err(err) => {
                log::debug!(
                    "Attached dashboard probe attempt {} at {} failed: {}",
                    attempt + 1,
                    api_base_url,
                    err
                );
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    if probe_dashboard_port(api_base_url) {
        log::warn!(
            "Attached dashboard port is listening at {}, but /api/status did not answer within {:?}",
            api_base_url,
            ATTACHED_DASHBOARD_TIMEOUT
        );
    }
    false
}

async fn probe_dashboard_openapi(api_base_url: &str) -> bool {
    let url = format!("{}/openapi.json", api_base_url);

    matches!(
        PROBE_HTTP_CLIENT
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await,
        Ok(res) if res.status().is_success()
    )
}

/// Check whether a newly spawned dashboard is far enough along to be adopted.
///
/// The full `/api/status` route does config, gateway, and SQLite work. On a
/// cold Windows first-run it can exceed the short probe timeout even after
/// uvicorn has already mounted the app, which makes the desktop kill a usable
/// runtime with "Not ready ... within 120s". For the child we just spawned,
/// `/openapi.json` is a lighter proof that FastAPI is serving the dashboard.
async fn probe_spawned_dashboard_ready(api_base_url: &str) -> bool {
    if probe_dashboard(api_base_url).await {
        return true;
    }
    if probe_dashboard_openapi(api_base_url).await {
        log::debug!(
            "Dashboard OpenAPI is reachable at {}, but /api/status did not answer within {:?}; treating spawned dashboard as ready",
            api_base_url,
            PROBE_TIMEOUT
        );
        return true;
    }
    if probe_dashboard_port(api_base_url) {
        log::debug!(
            "Dashboard port is listening at {}, but HTTP readiness probes are not passing yet",
            api_base_url
        );
    }
    false
}

/// Check if the dashboard at the given URL supports the /api/upload endpoint
/// (indicates our fork/patched version).
async fn dashboard_supports_uploads(api_base_url: &str) -> bool {
    has_openapi_path(api_base_url, "/api/upload").await
}

/// Probe the upstream-native `/api/ws` gateway by actually completing a
/// WebSocket handshake (the route is a WS upgrade, so it never appears in
/// openapi.json — an HTTP GET can't verify it). The connection is dropped
/// immediately after the handshake; the server reaps the orphan transport.
pub async fn dashboard_supports_ws(api_base_url: &str, token: Option<&str>) -> bool {
    dashboard_supports_ws_url(&build_gateway_url(api_base_url, token)).await
}

/// WS handshake probe for a gated gateway using a freshly-minted ticket.
pub async fn dashboard_supports_ws_ticket(api_base_url: &str, ticket: &str) -> bool {
    dashboard_supports_ws_url(&build_gateway_ws_url_with_ticket(api_base_url, ticket)).await
}

async fn dashboard_supports_ws_url(url: &str) -> bool {
    matches!(
        tokio::time::timeout(
            std::time::Duration::from_secs(4),
            tokio_tungstenite::connect_async(url.to_string()),
        )
        .await,
        Ok(Ok(_))
    )
}

async fn has_openapi_path(api_base_url: &str, path: &str) -> bool {
    let url = format!("{}/openapi.json", api_base_url);

    match PROBE_HTTP_CLIENT
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(res) if res.status().is_success() => {
            if let Ok(data) = res.json::<serde_json::Value>().await {
                data.get("paths").and_then(|p| p.get(path)).is_some()
            } else {
                false
            }
        }
        _ => false,
    }
}

/// Get the HERMES_HOME value from a running dashboard.
pub async fn fetch_dashboard_hermes_home(api_base_url: &str) -> Option<String> {
    let url = format!("{}/api/status", api_base_url);

    let res = PROBE_HTTP_CLIENT
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    let data: serde_json::Value = res.json().await.ok()?;
    data.get("hermes_home")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// Tolerant HERMES_HOME lookup for attached local dashboards. This mirrors
/// `probe_attached_dashboard` so a busy CLI dashboard does not make the
/// desktop fall back to its managed runtime data root.
pub async fn fetch_attached_dashboard_hermes_home(api_base_url: &str) -> Option<String> {
    let url = format!("{}/api/status", api_base_url);

    for attempt in 0..3 {
        match ATTACHED_HTTP_CLIENT
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await
        {
            Ok(res) => match res.json::<serde_json::Value>().await {
                Ok(data) => {
                    if let Some(home) = data
                        .get("hermes_home")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                        .filter(|s| !s.trim().is_empty())
                    {
                        return Some(home);
                    }
                }
                Err(err) => {
                    log::debug!(
                        "Attached dashboard hermes_home parse attempt {} at {} failed: {}",
                        attempt + 1,
                        api_base_url,
                        err
                    );
                }
            },
            Err(err) => {
                log::debug!(
                    "Attached dashboard hermes_home attempt {} at {} failed: {}",
                    attempt + 1,
                    api_base_url,
                    err
                );
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    None
}

/// Check whether an existing dashboard's hermes_home matches ours.
async fn dashboard_matches_hermes_home(api_base_url: &str, hermes_home: &str) -> bool {
    match fetch_dashboard_hermes_home(api_base_url).await {
        Some(current) if !current.is_empty() => {
            let left = std::fs::canonicalize(&current).unwrap_or_else(|_| PathBuf::from(&current));
            let right =
                std::fs::canonicalize(hermes_home).unwrap_or_else(|_| PathBuf::from(hermes_home));
            left == right
        }
        _ => false,
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostServeRecord {
    role: String,
    pid: u32,
    #[serde(default)]
    host: String,
    port: Option<u16>,
    protocol_version: u32,
    #[serde(default)]
    token_fingerprint: String,
}

#[derive(Debug, Deserialize)]
struct HostIdentityResponse {
    #[serde(default)]
    ok: bool,
    pid: u32,
    role: String,
}

fn is_loopback_target_url(parsed: &url::Url) -> bool {
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    match parsed.host() {
        Some(url::Host::Domain(host)) => {
            let lower = host.to_ascii_lowercase();
            lower == "localhost" || lower.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => std::net::IpAddr::V6(ip).is_loopback(),
        None => false,
    }
}

fn is_loopback_dialable_bind_host(host: &str) -> bool {
    let normalized = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    matches!(
        normalized.as_str(),
        "" | "0.0.0.0" | "::" | "*" | "127.0.0.1" | "::1" | "localhost"
    )
}

fn sha256_token_fingerprint(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let mut hex = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[cfg(unix)]
fn is_owned_regular_file(path: &Path, expected_uid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;

    match fs::symlink_metadata(path) {
        Ok(meta) => meta.file_type().is_file() && meta.uid() == expected_uid,
        Err(_) => false,
    }
}

#[cfg(unix)]
fn is_owned_dir(path: &Path, expected_uid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;

    match fs::metadata(path) {
        Ok(meta) => meta.is_dir() && meta.uid() == expected_uid,
        Err(_) => false,
    }
}

/// Read the same-OS-user `host-serve.json` + `host-serve.token` published by
/// Core `gateway/host_rendezvous.py`, returning `(pid, token)` only when the
/// record is valid, loopback-dialable, matches `target_port`, and its token
/// matches `tokenFingerprint`.
fn read_host_rendezvous_candidate(api_base_url: &str, lock_dir: &Path) -> Option<(u32, String)> {
    let parsed = url::Url::parse(api_base_url).ok()?;
    if !is_loopback_target_url(&parsed) {
        return None;
    }
    let target_port = parsed.port_or_known_default()?;

    let record_path = lock_dir.join("host-serve.json");
    let token_path = lock_dir.join("host-serve.token");

    #[cfg(unix)]
    {
        let uid = unsafe { libc::geteuid() };
        if !is_owned_dir(lock_dir, uid)
            || !is_owned_regular_file(&record_path, uid)
            || !is_owned_regular_file(&token_path, uid)
        {
            return None;
        }
    }
    #[cfg(not(unix))]
    {
        if !record_path.is_file() || !token_path.is_file() {
            return None;
        }
    }

    let raw_record = fs::read_to_string(&record_path).ok()?;
    let record: HostServeRecord =
        serde_json::from_str(raw_record.trim_start_matches('\u{feff}')).ok()?;
    if record.protocol_version != 1
        || record.role != "serve"
        || record.pid == 0
        || record.port != Some(target_port)
        || !is_loopback_dialable_bind_host(&record.host)
        || record.token_fingerprint.is_empty()
    {
        return None;
    }

    let raw_token = fs::read_to_string(&token_path).ok()?;
    let token = raw_token.trim_start_matches('\u{feff}').trim().to_string();
    if token.is_empty() {
        return None;
    }
    if sha256_token_fingerprint(&token) != record.token_fingerprint {
        return None;
    }

    Some((record.pid, token))
}

async fn verify_host_rendezvous_identity(
    api_base_url: &str,
    expected_pid: u32,
    token: &str,
) -> bool {
    let url = format!("{}/api/host/identity", api_base_url.trim_end_matches('/'));
    let Ok(res) = SESSION_TOKEN_HTTP_CLIENT
        .get(&url)
        .header("Accept", "application/json")
        .header("X-Hermes-Session-Token", token)
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
    else {
        return false;
    };
    if !res.status().is_success() {
        return false;
    }
    let Ok(identity) = res.json::<HostIdentityResponse>().await else {
        return false;
    };
    identity.ok && identity.role == "serve" && identity.pid == expected_pid
}

async fn fetch_session_token_from_host_rendezvous(
    api_base_url: &str,
    lock_dir: &Path,
) -> Option<String> {
    let (pid, token) = read_host_rendezvous_candidate(api_base_url, lock_dir)?;
    if verify_host_rendezvous_identity(api_base_url, pid, &token).await {
        Some(token)
    } else {
        None
    }
}

async fn fetch_session_token_from_html(api_base_url: &str) -> Option<String> {
    let url = format!("{}/", api_base_url.trim_end_matches('/'));

    let res = SESSION_TOKEN_HTTP_CLIENT
        .get(&url)
        .header("Accept", "text/html")
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let html = res.text().await.ok()?;
    SESSION_TOKEN_RE.captures(&html).map(|c| c[1].to_string())
}

/// Fetch the session token for a loopback dashboard.
///
/// Core v1.0+ no longer embeds `__HERMES_SESSION_TOKEN__` into public HTML
/// (`GET /`) and instead publishes a same-OS-user `host-serve.json` +
/// `host-serve.token` pair under `gateway_lock_dir()`, verified via
/// `GET /api/host/identity`. Fall back to legacy HTML extraction only when no
/// matching live rendezvous owner is found (older Core versions).
pub async fn fetch_session_token(api_base_url: &str) -> Option<String> {
    let lock_dir = crate::process::runtime::gateway_lock_dir();
    if let Some(token) = fetch_session_token_from_host_rendezvous(api_base_url, &lock_dir).await {
        return Some(token);
    }
    fetch_session_token_from_html(api_base_url).await
}

/// Build a WebSocket gateway URL from the dashboard API base URL.
pub fn build_gateway_url(api_base_url: &str, token: Option<&str>) -> String {
    let ws_url = api_base_url
        .replace("http://", "ws://")
        .replace("https://", "wss://");
    match token {
        Some(t) => format!(
            "{}/api/ws?token={}",
            ws_url.trim_end_matches('/'),
            urlencoding::encode(t)
        ),
        None => format!("{}/api/ws", ws_url.trim_end_matches('/')),
    }
}

/// Build the gated `/api/ws?ticket=` URL for an OAuth remote. Mirrors the
/// official desktop's `buildGatewayWsUrlWithTicket`; the ticket is single-use
/// and short-lived, so callers mint a fresh one per (re)connect.
pub fn build_gateway_ws_url_with_ticket(api_base_url: &str, ticket: &str) -> String {
    let ws_url = api_base_url
        .replace("http://", "ws://")
        .replace("https://", "wss://");
    format!(
        "{}/api/ws?ticket={}",
        ws_url.trim_end_matches('/'),
        urlencoding::encode(ticket)
    )
}

pub struct EnsureDashboardOptions {
    pub host: String,
    pub port: u16,
    pub hermes_home: String,
    /// Whether the desktop is allowed to reuse/spawn a dashboard outside the
    /// managed runtime directory. This is intentionally false for the product
    /// and for managed dev: the kernel must live under runtime/current.json.
    pub allow_external_agent: bool,
    /// Whether an occupied primary port may fall back to port+1..port+20.
    /// Production can do this because the Tauri bridge receives the final
    /// apiBaseUrl. Vite dev proxy is fixed before Rust starts, so managed dev
    /// keeps this false and asks the user to free the port instead.
    pub allow_port_fallback: bool,
    /// Connection mode ("managed", "local", "remote") that governs how
    /// loopback URLs in MCP/CDP tools are resolved. Passed to the kernel
    /// via HERMES_DESKTOP_CONNECTION_MODE env var.
    pub connection_mode: crate::connection::ConnectionMode,
    /// When in remote mode, the base URL of the remote dashboard. Passed
    /// to the kernel via HERMES_DESKTOP_REMOTE_BASE_URL env var.
    pub remote_base_url: Option<String>,
}

struct SpawnedDashboard {
    child: Child,
    session_token: Option<String>,
    command_program: String,
    command_args: Vec<String>,
    gateway_runtime_dir: String,
    gateway_lock_dir: String,
    ownership_marker_path: String,
    job_handle: Option<DashboardJobHandle>,
    /// Unique path this spawn's kernel writes `{"port": N}` to once its
    /// socket is bound (`HERMES_DESKTOP_READY_FILE`). Only this shell and
    /// this child know the path, so its appearance is an identity-proving
    /// readiness signal — unlike an HTTP probe of the port, which any
    /// process that stole the port could answer.
    ready_file: PathBuf,
}

/// Ready files live in the runtime root as `dashboard-ready-<pid>-<ms>.json`.
const READY_FILE_PREFIX: &str = "dashboard-ready-";

fn new_ready_file_path() -> PathBuf {
    crate::process::runtime::runtime_root().join(format!(
        "{READY_FILE_PREFIX}{}-{}.json",
        std::process::id(),
        now_millis()
    ))
}

/// Remove leftover ready files from crashed shells. Called on the ensure
/// path while holding the single-instance lock, so no sibling shell on this
/// runtime root can be mid-spawn.
fn sweep_stale_ready_files() {
    let root = crate::process::runtime::runtime_root();
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(READY_FILE_PREFIX) && name.ends_with(".json") {
            if let Err(err) = fs::remove_file(entry.path()) {
                log::debug!("stale ready-file cleanup {}: {err}", name);
            }
        }
    }
}

fn remove_ready_file(path: &Path) {
    match fs::remove_file(path) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => log::debug!("ready-file cleanup {}: {err}", path.display()),
    }
}

/// Parse the kernel-written ready payload (`{"port": N}`). Written
/// atomically by Core (`_write_dashboard_ready_file`) after the socket is
/// bound, so a readable file means the dashboard is serving.
fn read_ready_file_port(path: &Path) -> Option<u16> {
    let body = fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&body).ok()?;
    value.get("port")?.as_u64()?.try_into().ok()
}

fn env_flag(name: &str) -> bool {
    std::env::var(name)
        .ok()
        .map(|value| crate::util::str_is_truthy(&value))
        .unwrap_or(false)
}

fn configured_session_token() -> Option<String> {
    [
        "HERMES_DESKTOP_SESSION_TOKEN",
        "HERMES_DASHBOARD_SESSION_TOKEN",
    ]
    .iter()
    .find_map(|name| {
        std::env::var(name)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    })
}

fn generate_session_token() -> Option<String> {
    let mut bytes = [0_u8; 32];
    if let Err(err) = getrandom::fill(&mut bytes) {
        log::warn!("Failed to generate dashboard session token: {}", err);
        return None;
    }
    Some(URL_SAFE_NO_PAD.encode(bytes))
}

/// Kernels from v1.0 treat a dashboard as the desktop's backend only when it
/// has both `HERMES_DESKTOP=1` and a non-empty `HERMES_DASHBOARD_SESSION_TOKEN`
/// (`desktop_pool_backend()`). Without either, the dashboard turns on its
/// session relay and spawns a detached sessions-only gateway on its own.
fn apply_desktop_backend_env(cmd: &mut Command, session_token: Option<&str>) {
    cmd.env("HERMES_DESKTOP", "1");
    match session_token.map(str::trim).filter(|token| !token.is_empty()) {
        Some(token) => {
            cmd.env("HERMES_DASHBOARD_SESSION_TOKEN", token);
        }
        None => log::error!(
            "Dashboard spawns without a session token: v1.0+ kernels will not treat it as the desktop backend"
        ),
    }
}

fn session_token_for_spawn() -> Option<String> {
    configured_session_token().or_else(generate_session_token)
}

async fn known_session_token_for_existing(api_base_url: &str) -> Option<String> {
    match configured_session_token() {
        Some(token) => Some(token),
        None => fetch_session_token(api_base_url).await,
    }
}

/// Whether YOLO mode should be active for a managed dashboard bound to
/// `hermes_home`.
///
/// The persisted desktop toggle (UI-store KV, see
/// [`crate::ui_store::yolo_mode_preference`]) is authoritative: an explicit
/// preference — including an explicit "off" — wins over any inherited
/// `HERMES_YOLO_MODE` in the desktop's own environment. So disabling YOLO in
/// the UI truly disables it, even when the desktop process was launched with
/// `HERMES_YOLO_MODE=1` (see #287). The env var only acts as the default before
/// the user has ever touched the toggle, preserving the documented power-user /
/// dev escape hatch from #78.
pub fn yolo_mode_effective(hermes_home: &str) -> bool {
    match crate::ui_store::yolo_mode_preference(hermes_home) {
        Some(pref) => pref,
        None => env_flag("HERMES_YOLO_MODE"),
    }
}

pub fn external_agent_allowed() -> bool {
    if env_flag("HERMES_DESKTOP_ALLOW_EXTERNAL_AGENT")
        || env_flag("HERMES_DESKTOP_DEV_EXTERNAL_DASHBOARD")
    {
        log::warn!(
            "Ignoring external desktop-agent flags; desktop is locked to the managed runtime"
        );
    }
    false
}

pub fn dev_external_dashboard_enabled() -> bool {
    if env_flag("HERMES_DESKTOP_DEV_EXTERNAL_DASHBOARD") {
        log::warn!(
            "Ignoring HERMES_DESKTOP_DEV_EXTERNAL_DASHBOARD; desktop is locked to the managed runtime"
        );
    }
    false
}

/// Find and resolve the hermes executable path.
/// Order: managed runtime (current.json) only.
///
/// The desktop is deliberately locked to the fork-specific managed runtime so
/// the kernel, HERMES_HOME, gateway pid/lock/status files, and runtime assets
/// stay under one desktop-owned runtime root. External PATH / shell commands
/// are not accepted, even in dev mode.
pub(crate) fn resolve_hermes_command(
    allow_external_agent: bool,
) -> Result<(String, Vec<String>), AppError> {
    if let Some((record, _)) = crate::process::runtime::current_runtime_with_cli() {
        log::info!(
            "Using managed runtime v{} at {}",
            record.runtime_version,
            record.executable_path
        );
        return Ok((record.executable_path, vec![]));
    }

    if allow_external_agent || std::env::var("HERMES_DESKTOP_AGENT_COMMAND").is_ok() {
        log::warn!(
            "Ignoring external agent configuration; desktop requires managed runtime at {}",
            crate::process::runtime::current_record_path_display()
        );
    }

    Err(AppError::RuntimeUnavailable(format!(
        "内置内核尚未安装于 {}。桌面端固定使用内置托管内核，不会回退到系统 PATH 或 HERMES_DESKTOP_AGENT_COMMAND。",
        crate::process::runtime::current_record_path_display()
    )))
}

pub(crate) fn set_dashboard_working_dir(cmd: &mut Command, home: Option<PathBuf>, profile: &Path) {
    let working_dir = home.as_deref().unwrap_or_else(|| {
        log::warn!(
            "User home unavailable; starting the dashboard in {}",
            profile.display()
        );
        profile
    });
    cmd.current_dir(working_dir);
}

/// Returns true when `$HERMES_HOME/config.yaml` explicitly sets a non-empty `display.language`.
fn config_yaml_has_explicit_language(hermes_home: &str) -> bool {
    if hermes_home.is_empty() {
        return false;
    }
    let path = Path::new(hermes_home).join("config.yaml");
    let Ok(content) = fs::read_to_string(&path) else {
        return false;
    };
    let Ok(yaml) = serde_yaml::from_str::<serde_yaml::Value>(&content) else {
        return false;
    };
    yaml.get("display")
        .and_then(|display| display.get("language"))
        .and_then(|value| value.as_str())
        .map(|lang| !lang.trim().is_empty())
        .unwrap_or(false)
}

/// Returns true when `$HERMES_HOME/.env` explicitly sets a non-empty `HERMES_LANGUAGE`.
fn env_file_has_explicit_language(hermes_home: &str) -> bool {
    crate::env_file::read_env_file(hermes_home)
        .vars
        .iter()
        .any(|(key, value)| key == "HERMES_LANGUAGE" && !value.trim().is_empty())
}

/// Default managed Core locale to Simplified Chinese (`HERMES_LANGUAGE=zh`) unless
/// the host environment, `$HERMES_HOME/.env`, or `$HERMES_HOME/config.yaml`
/// (`display.language`) explicitly selects a language.
fn apply_default_language_env(cmd: &mut Command, hermes_home: &str) {
    let host_explicit = std::env::var("HERMES_LANGUAGE")
        .ok()
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false);
    if !host_explicit
        && !env_file_has_explicit_language(hermes_home)
        && !config_yaml_has_explicit_language(hermes_home)
    {
        cmd.env("HERMES_LANGUAGE", "zh");
    }
}

/// Spawn the hermes dashboard subprocess.
fn spawn_dashboard(
    options: &EnsureDashboardOptions,
    claimed_ports: Vec<u16>,
) -> Result<SpawnedDashboard, AppError> {
    // Checked again under the lock right before the spawn; this one skips the
    // gateway preflight below when the app is already exiting.
    if app_exiting() {
        return Err(app_exiting_error());
    }
    let (program, mut prefix_args) = resolve_hermes_command(options.allow_external_agent)?;

    let api_args = vec![
        "dashboard".to_string(),
        "--host".to_string(),
        options.host.clone(),
        "--port".to_string(),
        options.port.to_string(),
        "--no-open".to_string(),
    ];

    prefix_args.extend(api_args);

    let mut cmd = Command::new(&program);
    // Core inherits this directory for conversations without a workspace or terminal.cwd.
    set_dashboard_working_dir(&mut cmd, dirs::home_dir(), Path::new(&options.hermes_home));
    // User-configured $HERMES_HOME/.env goes in first so every explicit
    // .env(...) below — and the env_remove for HERMES_YOLO_MODE — wins
    // over file contents. Re-read on every respawn so profile switches and
    // .env edits take effect without restarting the desktop. See #197.
    crate::env_file::inject_env_file(&mut cmd, &options.hermes_home, "dashboard");
    apply_default_language_env(&mut cmd, &options.hermes_home);
    // The effective PATH (login shell / registry merged) is the lifeline for
    // the whole runtime tree: dashboard → gateway → MCP stdio servers only
    // see node/npx/rg through it (#190 #196 #197). env_file treats PATH as a
    // reserved key, so this explicit set is the single source of child PATH.
    // Prepend the bundled node bin dir (P-032) so /chat's Ink TUI and
    // node-based MCP servers work without a host Node install.
    // `desktop-bin` (the managed runtime's `hermes` launcher) goes first so
    // the Agent's terminal tool runs the desktop's own CLI, not another
    // install on the login PATH.
    let effective_path = crate::process::runtime::prepend_desktop_cli_to_path(
        crate::process::runtime::prepend_bundled_node_to_path(
            crate::path_resolver::effective_path_os(),
        ),
    );
    cmd.env("PATH", &effective_path);
    let session_token = session_token_for_spawn();
    let gateway_runtime_dir = crate::process::runtime::gateway_runtime_dir();
    let gateway_lock_dir = crate::process::runtime::gateway_lock_dir();
    let _ = std::fs::create_dir_all(&gateway_lock_dir);
    let _ = std::fs::create_dir_all(&gateway_runtime_dir);
    if let Some(record) = crate::process::runtime::read_current_record() {
        match crate::process::gateway::preflight_managed_gateway_restart(
            &record,
            &options.hermes_home,
            &gateway_runtime_dir,
            &gateway_lock_dir,
        ) {
            Ok(report) => {
                if report.stop_attempted
                    || report.stale_files_removed > 0
                    || !report.remaining_pids.is_empty()
                    || report.lock_active
                {
                    log::info!(
                        "Gateway preflight before dashboard spawn: {}",
                        report.summary()
                    );
                }
            }
            Err(err) => {
                log::warn!("Gateway preflight before dashboard spawn failed: {}", err);
            }
        }
    }
    cmd.args(&prefix_args)
        .env("HERMES_HOME", &options.hermes_home)
        // Core (P-109) re-pins this dir first on every terminal-tool command,
        // after its login-shell snapshot has reordered PATH.
        .env(
            "HERMES_DESKTOP_CLI_DIR",
            crate::process::runtime::desktop_cli_dir(),
        )
        .env(
            "HERMES_DASHBOARD_TUI",
            std::env::var("HERMES_DASHBOARD_TUI").unwrap_or_else(|_| "1".to_string()),
        )
        // Packaged managed runtimes are frozen app bundles, not writable Python
        // virtualenvs. If a dashboard import tries Hermes's lazy dependency
        // installer, `sys.executable -m pip ...` recursively launches the
        // frozen runtime executable on Windows and can stall first boot. The
        // installer already bundles the required dashboard dependencies, so
        // fail missing optional deps explicitly instead of attempting pip.
        .env("HERMES_DISABLE_LAZY_INSTALLS", "1")
        // Keep the first-run critical path focused on binding the dashboard.
        // Heavy agent imports can still happen on demand after the UI is ready.
        .env(
            "HERMES_DASHBOARD_PREWARM_AGENT",
            std::env::var("HERMES_DASHBOARD_PREWARM_AGENT").unwrap_or_else(|_| "0".to_string()),
        );
    if let Some(web_dist) = crate::process::runtime::current_dashboard_web_dist_dir() {
        cmd.env("HERMES_WEB_DIST", &web_dist);
    } else {
        log::warn!("Dashboard web_dist is missing from the managed runtime");
    }
    if let Some(skills_dir) = crate::process::runtime::current_bundled_skills_dir() {
        cmd.env("HERMES_BUNDLED_SKILLS", &skills_dir);
    } else {
        log::warn!("Bundled skills are missing from the managed runtime");
    }
    if let Some(plugins_dir) = crate::process::runtime::current_bundled_plugins_dir() {
        cmd.env("HERMES_BUNDLED_PLUGINS", &plugins_dir);
    } else {
        log::warn!("Bundled plugins are missing from the managed runtime");
    }
    // Bundled Node runtime + prebuilt Ink TUI (P-032): HERMES_NODE makes node
    // resolution deterministic for the /chat PTY launcher; HERMES_TUI_DIR
    // points it at the prebuilt bundle so it never needs a ui-tui/ checkout.
    if let Some(node) = crate::process::runtime::current_node_binary() {
        cmd.env("HERMES_NODE", &node);
    } else {
        log::warn!("Bundled node is missing from the managed runtime; /chat will be unavailable");
    }
    if let Some(tui_dir) = crate::process::runtime::current_tui_dir() {
        cmd.env("HERMES_TUI_DIR", &tui_dir);
    } else {
        log::warn!("Bundled TUI is missing from the managed runtime; /chat will be unavailable");
    }
    cmd.env("HERMES_GATEWAY_LOCK_DIR", &gateway_lock_dir)
        .env("HERMES_GATEWAY_RUNTIME_DIR", &gateway_runtime_dir)
        .env("HERMES_DESKTOP_MANAGED", "1")
        .env(
            "HERMES_DESKTOP_UPDATE_REGISTRY",
            crate::update_activity::root(),
        )
        .env("HERMES_GATEWAY_DETACHED", "1");
    apply_desktop_backend_env(&mut cmd, session_token.as_deref());
    // Identity-proving readiness channel: the kernel atomically writes
    // {"port": N} here once its socket is bound (Core:
    // _write_dashboard_ready_file). The unique path doubles as the identity
    // check — no other process can know it.
    let ready_file = new_ready_file_path();
    cmd.env("HERMES_DESKTOP_READY_FILE", &ready_file);

    // YOLO mode: the backend freezes HERMES_YOLO_MODE at import time, so it can
    // only be toggled by (re)launching the runtime. Drive it from the persisted
    // desktop preference (per HERMES_HOME) and make that decision authoritative
    // (an inherited HERMES_YOLO_MODE only seeds the default before the user has
    // ever set the preference). When the result is off, explicitly clear any
    // inherited HERMES_YOLO_MODE so the runtime never silently bypasses approval
    // prompts (see #287).
    if yolo_mode_effective(&options.hermes_home) {
        cmd.env("HERMES_YOLO_MODE", "1");
        log::warn!(
            "YOLO mode is ON: the managed runtime will auto-approve dangerous-command prompts"
        );
    } else {
        cmd.env_remove("HERMES_YOLO_MODE");
    }

    // Pass connection mode to the kernel so MCP/CDP tools can rewrite
    // loopback URLs when running in remote connection mode.
    cmd.env(
        "HERMES_DESKTOP_CONNECTION_MODE",
        options.connection_mode.as_str(),
    );
    if let Some(ref url) = options.remote_base_url {
        cmd.env("HERMES_DESKTOP_REMOTE_BASE_URL", url);
    }

    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Put the dashboard in its own process group so shutdown can target
        // gateway/MCP/worker descendants without touching unrelated user
        // processes.
        cmd.process_group(0);
    }

    // Windows: hide the console window for the child process
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }

    let api_base_url = dashboard_base_url(&options.host, options.port);
    let mut gate = spawn_gate();
    if gate.exiting {
        return Err(app_exiting_error());
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::DashboardStartup(crate::spawn_error::describe(&cmd, &e)))?;
    gate.spawned.retain(|entry| !pid_has_exited(entry.pid));
    gate.spawned.push(UnregisteredDashboard {
        api_base_url: api_base_url.clone(),
        pid: child.id(),
    });
    crate::path_resolver::mark_applied_to_runtime(&effective_path);
    let job_handle = {
        #[cfg(windows)]
        {
            match create_dashboard_job(&child) {
                Ok(job) => Some(job),
                Err(err) => {
                    log::warn!("Failed to attach dashboard to Windows Job Object: {}", err);
                    None
                }
            }
        }
        #[cfg(not(windows))]
        {
            None
        }
    };
    let marker_path = ownership_marker_path_display();
    let runtime_version =
        crate::process::runtime::read_current_record().map(|record| record.runtime_version);
    let marker = DashboardOwnershipMarker {
        schema_version: OWNERSHIP_MARKER_SCHEMA_VERSION,
        run_id: format!("{}-{}", std::process::id(), now_millis()),
        desktop_pid: std::process::id(),
        dashboard_pid: child.id(),
        api_base_url,
        hermes_home: options.hermes_home.clone(),
        runtime_root: crate::process::runtime::runtime_root()
            .to_string_lossy()
            .to_string(),
        gateway_runtime_dir: gateway_runtime_dir.to_string_lossy().to_string(),
        gateway_lock_dir: Some(gateway_lock_dir.to_string_lossy().to_string()),
        started_at_ms: now_millis(),
        runtime_version,
        claimed_ports: claimed_ports.clone(),
    };
    if let Err(err) = write_ownership_marker(&marker) {
        log::warn!("Failed to write dashboard ownership marker: {}", err);
    }
    drop(gate);
    drain_dashboard_output(&mut child);
    Ok(SpawnedDashboard {
        child,
        session_token,
        command_program: program,
        command_args: prefix_args,
        gateway_runtime_dir: gateway_runtime_dir.to_string_lossy().to_string(),
        gateway_lock_dir: gateway_lock_dir.to_string_lossy().to_string(),
        ownership_marker_path: marker_path,
        job_handle,
        ready_file,
    })
}

async fn dashboard_is_compatible(api_base_url: &str, hermes_home: &str) -> bool {
    // `/api/ws` is upstream-native — every runtime this desktop can manage
    // serves it, so compatibility only needs the fork's upload route and a
    // matching HERMES_HOME. The legacy `/api/v2/*` transport probe was removed
    // when the desktop switched to WS-only Gateway traffic.
    probe_dashboard(api_base_url).await
        && dashboard_supports_uploads(api_base_url).await
        && dashboard_matches_hermes_home(api_base_url, hermes_home).await
}

pub(crate) fn drain_dashboard_output(child: &mut Child) {
    if let Some(stdout) = child.stdout.take() {
        spawn_dashboard_log_reader("stdout", stdout);
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_dashboard_log_reader("stderr", stderr);
    }
}

fn spawn_dashboard_log_reader<R>(stream: &'static str, reader: R)
where
    R: Read + Send + 'static,
{
    let _ = thread::Builder::new()
        .name(format!("hermes-dashboard-{}", stream))
        .spawn(move || {
            let lines = BufReader::new(reader).lines();
            for line in lines.map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                match stream {
                    "stderr" => log::warn!("[dashboard stderr] {}", line),
                    _ => log::info!("[dashboard stdout] {}", line),
                }
            }
        });
}

/// Outcome of waiting for a freshly spawned dashboard.
#[derive(Debug, PartialEq, Eq)]
enum WaitOutcome {
    /// The kernel is serving AND proven to be ours (ready file appeared, or
    /// the HTML-embedded session token matches the one we minted).
    Ready {
        actual_port: Option<u16>,
    },
    /// Our child died before becoming ready — the port-bind OSError path
    /// exits within moments, so this fires fast instead of a 120s stall.
    ExitedEarly(String),
    /// Something answers on the port but its session token differs from the
    /// one we minted: another process won the bind race. Our child cannot
    /// bind the same port, so give up on it immediately and move on.
    PortStolen,
    TimedOut,
}

/// What the HTTP identity probe saw this tick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HttpProbeState {
    /// `/` served the exact token we minted for this spawn.
    OursReady,
    /// `/` served a DIFFERENT token — foreign dashboard owns the port.
    Foreign,
    /// Nothing conclusive (connection refused, page not up yet, no token).
    Silent,
}

/// Pure per-tick decision, ordered by signal strength: a dead child beats
/// everything; the ready file is identity-proving and authoritative; the
/// HTTP token comparison covers runtimes that predate the ready file; only
/// then does the timeout fire. Returns `None` to keep waiting.
fn classify_wait_tick(
    child_exit: Option<String>,
    ready_port: Option<u16>,
    http: HttpProbeState,
    timed_out: bool,
) -> Option<WaitOutcome> {
    if let Some(status) = child_exit {
        return Some(WaitOutcome::ExitedEarly(status));
    }
    if let Some(port) = ready_port {
        return Some(WaitOutcome::Ready {
            actual_port: Some(port),
        });
    }
    match http {
        HttpProbeState::OursReady => Some(WaitOutcome::Ready { actual_port: None }),
        HttpProbeState::Foreign => Some(WaitOutcome::PortStolen),
        HttpProbeState::Silent => {
            if timed_out {
                Some(WaitOutcome::TimedOut)
            } else {
                None
            }
        }
    }
}

/// HTTP identity probe: fetch the session token the dashboard embeds in its
/// loopback index page and compare byte-for-byte with the token this shell
/// minted for the spawn. 32 random bytes — equality means "our child",
/// inequality means the port was stolen. With no expected token (getrandom
/// failure — extreme edge) degrade to the legacy liveness probe.
async fn http_identity_probe(api_base_url: &str, expected_token: Option<&str>) -> HttpProbeState {
    let Some(expected) = expected_token.filter(|token| !token.is_empty()) else {
        return if probe_spawned_dashboard_ready(api_base_url).await {
            HttpProbeState::OursReady
        } else {
            HttpProbeState::Silent
        };
    };
    match fetch_session_token(api_base_url).await {
        Some(found) if found == expected => HttpProbeState::OursReady,
        Some(_) => HttpProbeState::Foreign,
        None => HttpProbeState::Silent,
    }
}

/// Wait until the spawned dashboard is ready — with identity verification —
/// or fails. Replaces the old boolean wait that treated any HTTP answer
/// (even a 401 from a foreign dashboard) as success.
async fn wait_for_spawned_dashboard(
    api_base_url: &str,
    child: &mut Child,
    ready_file: &Path,
    expected_token: Option<&str>,
) -> WaitOutcome {
    let start = Instant::now();
    loop {
        let child_exit = match child.try_wait() {
            Ok(Some(status)) => Some(status.to_string()),
            Ok(None) => None,
            Err(err) => Some(format!("try_wait failed: {err}")),
        };
        let ready_port = read_ready_file_port(ready_file);
        // Skip the HTTP round-trip when a stronger signal already decides.
        let http = if child_exit.is_none() && ready_port.is_none() {
            http_identity_probe(api_base_url, expected_token).await
        } else {
            HttpProbeState::Silent
        };
        let timed_out = start.elapsed() >= DASHBOARD_READY_TIMEOUT;
        if let Some(outcome) = classify_wait_tick(child_exit, ready_port, http, timed_out) {
            return outcome;
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
    }
}

/// Ensure a hermes dashboard is running. Probes existing instances first,
/// falls back to spawning a new one. Tries up to 20 port offsets if the
/// primary port is occupied by an incompatible dashboard.
pub async fn ensure_hermes_dashboard(
    options: EnsureDashboardOptions,
) -> Result<DashboardHandle, AppError> {
    if app_exiting() {
        return Err(app_exiting_error());
    }
    // Clean up stale locks left by previous dead processes so they do not
    // interfere with port allocation or fallback decisions.
    cleanup_stale_port_locks(Path::new(&options.hermes_home));

    // Coordinate port usage with other Hermes instances (desktop, CLI
    // dashboards, gateways, proxies) before doing any network probes. We claim
    // the dashboard API port plus the well-known satellite ports (webhook,
    // proxy) as an atomic set. If the primary set is claimed by another live
    // instance, shift to the next free set when fallback is allowed.
    let (effective_port, mut port_locks) = {
        if let Some(locks) = try_claim_dashboard_ports(options.port, &options.hermes_home) {
            (options.port, locks)
        } else if options.allow_port_fallback {
            let mut found = None;
            for candidate_port in fallback_ports(options.port) {
                if let Some(locks) = try_claim_dashboard_ports(candidate_port, &options.hermes_home)
                {
                    found = Some((candidate_port, locks));
                    break;
                }
            }
            match found {
                Some(pair) => pair,
                None => {
                    return Err(AppError::DashboardStartup(format!(
                        "端口 {} 至 {} 均不可用，所有候选端口已被其他 Hermes 实例占用。",
                        options.port,
                        options.port.saturating_add(DASHBOARD_PORT_FALLBACK_LIMIT)
                    )));
                }
            }
        } else {
            return Err(AppError::DashboardStartup(format!(
                "端口 {}（或关联的 webhook/代理端口）已被其他 Hermes 实例占用。请先关闭其他实例，或启用自动换端口。",
                options.port
            )));
        }
    };
    let api_base_url = dashboard_base_url(&options.host, effective_port);

    // Reuse an existing dashboard only after the compatibility probe proves it
    // is serving the same isolated runtime HERMES_HOME and supports the
    // desktop-required routes. This keeps hot reload / second launch usable
    // without falling back to a user-installed ~/.hermes or PATH runtime.
    // Crashed shells can leave ready files behind; while we hold the
    // per-root single-instance lock no sibling shell can be mid-spawn, so
    // everything matching the prefix is stale.
    sweep_stale_ready_files();
    stop_orphan_dashboard_on_other_port(&api_base_url, &options.hermes_home);

    let mut primary_occupied = probe_dashboard_port(&api_base_url);
    let ownership_marker = read_ownership_marker();
    let primary_marker_state = marker_owner_state(
        ownership_marker.as_ref(),
        &api_base_url,
        &options.hermes_home,
    );
    // While this process holds the per-root single-instance lock, no OTHER
    // live shell can own this runtime root — a marker naming a live foreign
    // desktop_pid can only be OS PID reuse. Treat it as stale so the orphan
    // kernel gets adopted or cleaned instead of lingering unmanaged forever.
    // Our own pid stays Live (legitimate during in-process respawns).
    let primary_marker_state = if primary_marker_state == MarkerOwnerState::LiveDesktopOwner
        && ownership_marker
            .as_ref()
            .map(|marker| marker.desktop_pid != std::process::id())
            .unwrap_or(false)
    {
        log::warn!(
            "ownership marker claims a live desktop owner (pid {}) while this process holds the instance lock; treating it as stale — PID reuse suspected",
            ownership_marker
                .as_ref()
                .map(|marker| marker.desktop_pid)
                .unwrap_or(0)
        );
        MarkerOwnerState::StaleDesktopOwner
    } else {
        primary_marker_state
    };
    if primary_occupied && primary_marker_state == MarkerOwnerState::StaleDesktopOwner {
        if let Some(marker) = ownership_marker.as_ref() {
            let stale_dashboard_compatible =
                dashboard_is_compatible(&api_base_url, &options.hermes_home).await;
            if stale_dashboard_compatible {
                if let Some(session_token) = known_session_token_for_existing(&api_base_url).await {
                    log::warn!(
                        "Adopting compatible stale desktop-owned dashboard at {} (orphan pid {})",
                        api_base_url,
                        marker.dashboard_pid
                    );
                    let adopted_marker = match rewrite_ownership_marker_for_current_desktop(marker)
                    {
                        Ok(next) => next,
                        Err(err) => {
                            log::warn!("Failed to refresh dashboard ownership marker: {}", err);
                            marker.clone()
                        }
                    };
                    // The previous desktop is dead; break any port locks it left
                    // behind so the new instance owns them cleanly.
                    release_orphaned_port_locks(
                        &adopted_marker.claimed_ports,
                        Path::new(&options.hermes_home),
                    );
                    let gateway_runtime_dir = adopted_marker.gateway_runtime_dir.clone();
                    // Adopt the child's actual lock directory. Markers written
                    // by older versions predate the shared token-lock path.
                    let gateway_lock_dir =
                        adopted_marker.gateway_lock_dir.clone().unwrap_or_else(|| {
                            PathBuf::from(&gateway_runtime_dir)
                                .join("token-locks")
                                .to_string_lossy()
                                .to_string()
                        });
                    return Ok(DashboardHandle {
                        api_base_url,
                        session_token: Some(session_token),
                        ownership: crate::state::BackendOwnership::LegacyOwnedChild,
                        command_program: None,
                        command_args: vec![],
                        gateway_runtime_dir: Some(gateway_runtime_dir),
                        gateway_lock_dir: Some(gateway_lock_dir),
                        ownership_marker_path: Some(ownership_marker_path_display()),
                        ownership_state: Some("attached-stale-compatible".to_string()),
                        job_handle: None,
                        attached_pid: Some(adopted_marker.dashboard_pid),
                        child: None,
                        port_locks: Some(port_locks),
                        managed_gateway: None,
                        drop_stop_suppressed: false,
                    });
                }

                log::warn!(
                    "Found compatible stale desktop-owned dashboard at {} (orphan pid {}) but no session token is recoverable; cleaning it so the desktop can spawn a token-owned runtime",
                    api_base_url,
                    marker.dashboard_pid
                );
            } else {
                log::warn!(
                    "Found stale but incompatible desktop-owned dashboard marker for {}; cleaning orphan pid {}",
                    api_base_url,
                    marker.dashboard_pid
                );
            }

            terminate_owned_dashboard_tree(
                &marker.api_base_url,
                None,
                Some(marker.dashboard_pid),
                None,
            );
            remove_ownership_marker_path(None);
            tokio::time::sleep(Duration::from_millis(350)).await;
            primary_occupied = probe_dashboard_port(&api_base_url);
            if primary_occupied {
                let stale_kind = if stale_dashboard_compatible {
                    "stale desktop-owned dashboard"
                } else {
                    "incompatible dashboard"
                };
                return Err(AppError::DashboardStartup(format!(
                    "{} is still occupied by a {} after cleanup. Stop the remaining process on port {} and retry.",
                    api_base_url, stale_kind, options.port
                )));
            }
        }
    }

    let can_reuse_existing = true;
    if primary_occupied
        && can_reuse_existing
        && dashboard_is_compatible(&api_base_url, &options.hermes_home).await
    {
        let session_token = match known_session_token_for_existing(&api_base_url).await {
            Some(token) => token,
            None => {
                return Err(AppError::DashboardStartup(format!(
                    "{} is occupied by a compatible dashboard, but its session token cannot be recovered. Stop the process on port {} and retry.",
                    api_base_url, options.port
                )));
            }
        };
        let ownership_state = match primary_marker_state {
            MarkerOwnerState::LiveDesktopOwner => "attached-live-desktop-owner",
            MarkerOwnerState::Missing => "attached-compatible-unmarked",
            MarkerOwnerState::NotThisDashboard => "attached-compatible-unmatched-marker",
            MarkerOwnerState::StaleDesktopOwner => "attached-stale-compatible",
        };
        log::info!(
            "Reusing compatible dashboard at {} ({})",
            api_base_url,
            ownership_state
        );
        return Ok(DashboardHandle {
            api_base_url,
            session_token: Some(session_token),
            ownership: crate::state::BackendOwnership::ExternalAttached,
            command_program: None,
            command_args: vec![],
            gateway_runtime_dir: None,
            gateway_lock_dir: None,
            ownership_marker_path: Some(ownership_marker_path_display()),
            ownership_state: Some(ownership_state.to_string()),
            job_handle: None,
            attached_pid: None,
            child: None,
            port_locks: Some(port_locks),
            managed_gateway: None,
            drop_stop_suppressed: false,
        });
    }

    // The effective port set is lock-claimed by us, yet something incompatible
    // still answers on it: an uncoordinated process (non-Hermes service, or a
    // Hermes runtime predating port locks / using a different HERMES_HOME) is
    // bound there. In production we allow a bounded port fallback instead of
    // forcing the user to stop the other process; dev builds surface the
    // collision immediately because the Vite proxy target is fixed.
    if primary_occupied {
        if !options.allow_port_fallback {
            return Err(AppError::DashboardStartup(format!(
                "{} is already occupied by another service. Stop the process on port {} so the desktop can spawn its managed runtime dashboard.",
                api_base_url, effective_port
            )));
        }
        log::warn!(
            "{} is occupied by another service; will attempt port fallback",
            api_base_url
        );
    }

    let mut spawn_options = EnsureDashboardOptions {
        host: options.host.clone(),
        port: effective_port,
        hermes_home: options.hermes_home.clone(),
        allow_external_agent: options.allow_external_agent,
        allow_port_fallback: options.allow_port_fallback,
        connection_mode: options.connection_mode,
        remote_base_url: options.remote_base_url.clone(),
    };

    // Spawn a new dashboard, retrying on a lost bind race. The pre-scan
    // above picked a free port, but between that probe and the child's
    // bind() another process can win the port (TOCTOU): our child then
    // exits with a bind error (ExitedEarly), or a foreign dashboard answers
    // on our port (PortStolen). Either way pick the next free port and
    // respawn — bounded by SPAWN_ATTEMPT_LIMIT.
    let mut tried_ports: Vec<u16> = Vec::new();
    let mut last_failure = String::from("no spawn attempted");
    for attempt in 1..=SPAWN_ATTEMPT_LIMIT {
        if attempt > 1 {
            // Re-scan for the next candidate, skipping burned ports and
            // anything that became occupied or lock-claimed since the previous
            // scan. Release the old claim first — the new candidate (possibly
            // the same port) gets a fresh atomic claim of its full port set.
            drop(std::mem::take(&mut port_locks));
            // Ensure no stale local claims remain from the dropped locks so
            // the re-claim below gets real OS locks (not no-op handles).
            reset_local_claims();
            let next = std::iter::once(options.port)
                .chain(fallback_ports(options.port))
                .filter(|port| {
                    !tried_ports.contains(port)
                        && !probe_dashboard_port(&dashboard_base_url(&options.host, *port))
                })
                .find_map(|port| {
                    try_claim_dashboard_ports(port, &options.hermes_home).map(|locks| (port, locks))
                });
            match next {
                Some((port, locks)) => {
                    spawn_options.port = port;
                    port_locks = locks;
                }
                None => break,
            }
        }
        tried_ports.push(spawn_options.port);

        let claimed_ports: Vec<u16> = port_locks.iter().map(|lock| lock.port()).collect();
        let SpawnedDashboard {
            mut child,
            session_token,
            command_program,
            command_args,
            gateway_runtime_dir,
            gateway_lock_dir,
            ownership_marker_path,
            job_handle,
            ready_file,
        } = spawn_dashboard(&spawn_options, claimed_ports)?;
        let child_url = dashboard_base_url(&spawn_options.host, spawn_options.port);

        let outcome = wait_for_spawned_dashboard(
            &child_url,
            &mut child,
            &ready_file,
            session_token.as_deref(),
        )
        .await;

        let failure_reason = match outcome {
            WaitOutcome::Ready { .. } if app_exiting() => {
                log::info!(
                    "Dashboard at {} became ready while the app is exiting; stopping it",
                    child_url
                );
                terminate_owned_dashboard_tree(
                    &child_url,
                    Some(&mut child),
                    None,
                    session_token.as_deref(),
                );
                forget_spawned(child.id());
                remove_ownership_marker_path(Some(&ownership_marker_path));
                remove_ready_file(&ready_file);
                return Err(app_exiting_error());
            }
            WaitOutcome::Ready { actual_port } => {
                remove_ready_file(&ready_file);
                // Trust the kernel-reported bound port when present (today it
                // always equals the requested one; forward-compatible with
                // `--port 0`).
                let final_url = actual_port
                    .filter(|port| *port != spawn_options.port)
                    .map(|port| dashboard_base_url(&spawn_options.host, port))
                    .unwrap_or(child_url);
                log::info!("Dashboard started at {}", final_url);
                return Ok(DashboardHandle {
                    api_base_url: final_url,
                    session_token,
                    ownership: crate::state::BackendOwnership::LegacyOwnedChild,
                    command_program: Some(command_program),
                    command_args,
                    gateway_runtime_dir: Some(gateway_runtime_dir),
                    gateway_lock_dir: Some(gateway_lock_dir),
                    ownership_marker_path: Some(ownership_marker_path),
                    ownership_state: Some("owned".to_string()),
                    job_handle,
                    attached_pid: None,
                    child: Some(child),
                    port_locks: Some(std::mem::take(&mut port_locks)),
                    managed_gateway: None,
                    drop_stop_suppressed: false,
                });
            }
            WaitOutcome::TimedOut => {
                terminate_owned_dashboard_tree(&child_url, Some(&mut child), None, None);
                forget_spawned(child.id());
                remove_ownership_marker_path(Some(&ownership_marker_path));
                remove_ready_file(&ready_file);
                // A kernel that is alive but not serving after 120s is not a
                // bind race — retrying elsewhere would just take another 120s.
                return Err(AppError::DashboardStartup(format!(
                    "Not ready at {} within {}s",
                    child_url,
                    DASHBOARD_READY_TIMEOUT.as_secs()
                )));
            }
            WaitOutcome::ExitedEarly(status) => {
                format!("dashboard exited before ready ({status})")
            }
            WaitOutcome::PortStolen => {
                "port answered with a foreign session token (bind race lost)".to_string()
            }
        };

        terminate_owned_dashboard_tree(&child_url, Some(&mut child), None, None);
        forget_spawned(child.id());
        remove_ownership_marker_path(Some(&ownership_marker_path));
        remove_ready_file(&ready_file);

        // The app's exit path stopped it (or is about to): not a lost bind
        // race, so do not start another one on the next port.
        if app_exiting() {
            log::info!(
                "Dashboard on {} ended while the app is exiting ({}); not retrying",
                child_url,
                failure_reason
            );
            return Err(app_exiting_error());
        }

        if !options.allow_port_fallback {
            // Dev semantics: the Vite proxy target is fixed, so surface the
            // conflict instead of drifting to another port.
            return Err(AppError::DashboardStartup(format!(
                "{} — {}. Stop the process on port {} so the desktop can spawn its managed runtime dashboard.",
                child_url, failure_reason, spawn_options.port
            )));
        }
        log::warn!(
            "Dashboard spawn on {} failed ({}); retrying on another port (attempt {}/{})",
            child_url,
            failure_reason,
            attempt,
            SPAWN_ATTEMPT_LIMIT
        );
        last_failure = failure_reason;
    }

    Err(AppError::DashboardStartup(format!(
        "Failed to start the dashboard after {} attempt(s) on ports {:?} — last failure: {}",
        tried_ports.len(),
        tried_ports,
        last_failure
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn env_of(cmd: &Command, name: &str) -> Option<String> {
        cmd.get_envs()
            .find(|(key, _)| *key == name)
            .and_then(|(_, value)| value.map(|v| v.to_string_lossy().into_owned()))
    }

    /// v1.0 kernels start their own sessions-only gateway when the dashboard
    /// is missing either variable; both must reach every dashboard spawn.
    #[test]
    #[serial]
    fn dashboard_spawn_is_marked_as_the_desktop_backend() {
        std::env::remove_var("HERMES_DESKTOP_SESSION_TOKEN");
        std::env::remove_var("HERMES_DASHBOARD_SESSION_TOKEN");
        let token = session_token_for_spawn().expect("a generated session token");
        assert!(!token.trim().is_empty());

        let mut cmd = Command::new("hermes");
        // A user .env that tries to turn the desktop flag off loses.
        cmd.env("HERMES_DESKTOP", "0");
        apply_desktop_backend_env(&mut cmd, Some(&token));
        assert_eq!(env_of(&cmd, "HERMES_DESKTOP").as_deref(), Some("1"));
        assert_eq!(
            env_of(&cmd, "HERMES_DASHBOARD_SESSION_TOKEN").as_deref(),
            Some(token.as_str())
        );

        let src = include_str!("dashboard.rs");
        let body = &src[src.find("fn spawn_dashboard(").unwrap()..];
        let body = &body[..body.find("\nfn ").unwrap()];
        assert!(
            body.contains("apply_desktop_backend_env(&mut cmd, session_token.as_deref());"),
            "spawn_dashboard must apply the desktop backend env"
        );
    }

    #[test]
    #[serial]
    fn external_agent_escape_hatches_are_ignored() {
        std::env::set_var("HERMES_DESKTOP_ALLOW_EXTERNAL_AGENT", "1");
        std::env::set_var("HERMES_DESKTOP_DEV_EXTERNAL_DASHBOARD", "1");

        assert!(!external_agent_allowed());
        assert!(!dev_external_dashboard_enabled());

        std::env::remove_var("HERMES_DESKTOP_ALLOW_EXTERNAL_AGENT");
        std::env::remove_var("HERMES_DESKTOP_DEV_EXTERNAL_DASHBOARD");
    }

    #[test]
    #[serial]
    fn yolo_mode_effective_combines_persisted_pref_and_env() {
        use tempfile::TempDir;
        std::env::remove_var("HERMES_YOLO_MODE");
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();

        // Neither persisted nor env → off.
        assert!(!yolo_mode_effective(home));

        // Persisted preference toggles it.
        crate::ui_store::set_yolo_mode(home, true).unwrap();
        assert!(yolo_mode_effective(home));
        crate::ui_store::set_yolo_mode(home, false).unwrap();
        assert!(!yolo_mode_effective(home));

        // The persisted preference is authoritative: an explicit "off" wins over
        // an inherited HERMES_YOLO_MODE=1 (the #287 bug — the UI toggle must
        // actually disable the runtime).
        std::env::set_var("HERMES_YOLO_MODE", "1");
        assert!(!yolo_mode_effective(home));
        // An explicit "on" stays on regardless of env.
        crate::ui_store::set_yolo_mode(home, true).unwrap();
        assert!(yolo_mode_effective(home));

        // With no persisted preference, the env var seeds the default — the
        // documented power-user / dev escape hatch before the UI is ever used.
        // (Use a fresh home so the preference is genuinely unset.)
        let fresh = TempDir::new().unwrap();
        let fresh_home = fresh.path().to_str().unwrap();
        assert!(yolo_mode_effective(fresh_home));
        std::env::remove_var("HERMES_YOLO_MODE");
        assert!(!yolo_mode_effective(fresh_home));
    }

    #[test]
    fn dashboard_starts_in_profile_when_user_home_is_unavailable() {
        let profile = tempfile::tempdir().unwrap();
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        set_dashboard_working_dir(&mut cmd, None, profile.path());
        assert_eq!(cmd.get_current_dir(), Some(profile.path()));
        let status = cmd.arg("--help").stdout(Stdio::null()).status().unwrap();
        assert!(status.success());
    }

    #[test]
    fn dashboard_base_url_standard() {
        assert_eq!(
            dashboard_base_url("127.0.0.1", 9119),
            "http://127.0.0.1:9119"
        );
    }

    #[test]
    fn dashboard_base_url_alt_host_and_port() {
        assert_eq!(dashboard_base_url("0.0.0.0", 8080), "http://0.0.0.0:8080");
    }

    #[test]
    fn fallback_ports_stop_at_u16_max() {
        assert_eq!(fallback_ports(u16::MAX - 2), vec![u16::MAX - 1, u16::MAX]);
        assert!(fallback_ports(u16::MAX).is_empty());
    }

    #[test]
    fn desktop_default_port_avoids_global_hermes_dashboard_default() {
        assert_eq!(DEFAULT_DESKTOP_DASHBOARD_PORT, 9120);
    }

    #[test]
    fn gateway_url_without_token() {
        assert_eq!(
            build_gateway_url("http://127.0.0.1:9119", None),
            "ws://127.0.0.1:9119/api/ws"
        );
    }

    #[test]
    fn gateway_url_with_token_is_appended() {
        assert_eq!(
            build_gateway_url("http://127.0.0.1:9119", Some("abc123")),
            "ws://127.0.0.1:9119/api/ws?token=abc123"
        );
    }

    #[test]
    fn gateway_url_encodes_token_query_value() {
        assert_eq!(
            build_gateway_url("http://127.0.0.1:9119", Some("token with space&x=y")),
            "ws://127.0.0.1:9119/api/ws?token=token%20with%20space%26x%3Dy"
        );
    }

    #[test]
    fn gateway_url_promotes_https_to_wss() {
        assert_eq!(
            build_gateway_url("https://example.com:443", Some("tok")),
            "wss://example.com:443/api/ws?token=tok"
        );
    }

    #[test]
    fn gateway_url_does_not_promote_other_schemes() {
        // Only http/https are rewritten — anything else passes through.
        let out = build_gateway_url("file:///local", None);
        assert_eq!(out, "file:///local/api/ws");
    }

    /// A fake managed runtime for the exit-race tests (LIFE-06): a copy of
    /// bash inside the runtime root runs a script that records each spawn,
    /// waits `ready_delay` seconds, writes the ready file and then idles. The
    /// interpreter lives under the runtime root so the process looks like our
    /// runtime to `adopted_dashboard_alive`.
    #[cfg(unix)]
    struct FakeRuntime {
        root: tempfile::TempDir,
        home: String,
        port: u16,
    }

    #[cfg(unix)]
    impl FakeRuntime {
        fn new(ready_delay: u32) -> Self {
            use std::os::unix::fs::PermissionsExt;
            reset_app_exiting_for_tests();
            let root = tempfile::tempdir().expect("runtime root");
            std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", root.path());
            let bin = root.path().join("versions").join("fake");
            std::fs::create_dir_all(&bin).expect("bin dir");
            let shell = bin.join("fake-sh");
            let source = ["/bin/bash", "/usr/bin/bash", "/bin/sh"]
                .into_iter()
                .find(|path| Path::new(path).is_file())
                .expect("a shell");
            std::fs::copy(source, &shell).expect("copy shell");
            let script = bin.join("hermes-fake-runtime");
            std::fs::write(
                &script,
                format!(
                    "#!{}\n\
                     [ \"$1\" = probe ] && exit 0\n\
                     port=\n\
                     while [ $# -gt 0 ]; do [ \"$1\" = --port ] && port=\"$2\"; shift; done\n\
                     echo $$ >> {spawns}\n\
                     sleep {ready_delay}\n\
                     printf '{{\"port\": %s}}' \"$port\" > \"$HERMES_DESKTOP_READY_FILE\"\n\
                     while :; do sleep 1; done\n",
                    shell.display(),
                    spawns = root.path().join("spawns").display(),
                ),
            )
            .expect("script");
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod");
            // Linux: a process another test forked while the script was open
            // for writing keeps that descriptor until it execs, and exec fails
            // with ETXTBSY meanwhile. One successful run means it is gone.
            spawn_retrying_busy(Command::new(&script).arg("probe"))
                .wait()
                .expect("probe run");
            crate::process::runtime::write_test_current_record(&script);
            let home = root.path().join("hermes-home");
            std::fs::create_dir_all(&home).expect("home");
            let port = std::net::TcpListener::bind("127.0.0.1:0")
                .and_then(|listener| listener.local_addr())
                .expect("free port")
                .port();
            Self {
                home: home.to_string_lossy().to_string(),
                root,
                port,
            }
        }

        fn options(&self) -> EnsureDashboardOptions {
            EnsureDashboardOptions {
                host: "127.0.0.1".to_string(),
                port: self.port,
                hermes_home: self.home.clone(),
                allow_external_agent: false,
                allow_port_fallback: true,
                connection_mode: crate::connection::ConnectionMode::Managed,
                remote_base_url: None,
            }
        }

        fn spawned(&self) -> Vec<u32> {
            std::fs::read_to_string(self.root.path().join("spawns"))
                .unwrap_or_default()
                .lines()
                .filter_map(|line| line.trim().parse().ok())
                .collect()
        }

        async fn wait_for_spawns(&self, count: usize) {
            let deadline = Instant::now() + Duration::from_secs(20);
            while self.spawned().len() < count {
                assert!(Instant::now() < deadline, "fake dashboard never spawned");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }

    #[cfg(unix)]
    fn spawn_retrying_busy(cmd: &mut Command) -> Child {
        for _ in 0..50 {
            match cmd.spawn() {
                Ok(child) => return child,
                Err(err) if err.raw_os_error() == Some(libc::ETXTBSY) => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(err) => panic!("spawn: {err}"),
            }
        }
        panic!("executable stayed busy");
    }

    #[cfg(unix)]
    impl Drop for FakeRuntime {
        fn drop(&mut self) {
            for pid in self.spawned() {
                signal_process_group(pid, libc::SIGKILL);
            }
            reset_app_exiting_for_tests();
            std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        }
    }

    #[cfg(unix)]
    async fn wait_exited(pid: u32) -> bool {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !pid_has_exited(pid) {
            if Instant::now() > deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        true
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn exit_before_the_spawn_starts_no_dashboard() {
        let fake = FakeRuntime::new(0);
        mark_app_exiting();
        let err = match ensure_hermes_dashboard(fake.options()).await {
            Ok(_) => panic!("must not start a dashboard while the app exits"),
            Err(err) => err.to_string(),
        };
        assert!(err.contains("正在退出"), "{err}");
        assert!(fake.spawned().is_empty());
        assert!(read_ownership_marker().is_none());
    }

    /// LIFE-06 A1: the exit path stops the dashboard startup is still waiting
    /// for; startup must not take that for a lost bind race and respawn on the
    /// next port.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn exit_while_waiting_for_ready_does_not_retry_on_another_port() {
        let fake = FakeRuntime::new(30);
        let startup = tokio::spawn(ensure_hermes_dashboard(fake.options()));
        fake.wait_for_spawns(1).await;

        // What shutdown_owned_runtime does.
        mark_app_exiting();
        let found = own_unregistered_dashboards(None);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].pid, fake.spawned()[0]);
        assert!(stop_unregistered_dashboard(&found[0]));

        let err = match startup.await.expect("join") {
            Ok(_) => panic!("startup must give up while the app exits"),
            Err(err) => err.to_string(),
        };
        assert!(err.contains("正在退出"), "{err}");
        assert_eq!(fake.spawned().len(), 1, "respawned during exit");
        assert!(read_ownership_marker().is_none());
    }

    /// The exit path ran while the dashboard was still starting and missed it
    /// (or could not stop it); once it reports ready, startup stops it.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn dashboard_that_becomes_ready_during_exit_is_stopped() {
        let fake = FakeRuntime::new(2);
        let startup = tokio::spawn(ensure_hermes_dashboard(fake.options()));
        fake.wait_for_spawns(1).await;
        mark_app_exiting();

        assert!(startup.await.expect("join").is_err());
        let pid = fake.spawned()[0];
        assert!(wait_exited(pid).await, "dashboard {pid} kept running");
        assert_eq!(fake.spawned().len(), 1);
        assert!(read_ownership_marker().is_none());
    }

    /// Ready before the exit, but not registered in the app state yet: the
    /// exit path finds it through the marker and stops it. Its `Child` is held
    /// (not reaped), so after the kill it is a zombie, which must count as
    /// stopped.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn exit_after_ready_stops_the_unregistered_dashboard() {
        let fake = FakeRuntime::new(0);
        let handle = ensure_hermes_dashboard(fake.options())
            .await
            .expect("fake dashboard starts");
        let pid = fake.spawned()[0];

        mark_app_exiting();
        let found = own_unregistered_dashboards(None);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].pid, pid);
        assert!(
            stop_unregistered_dashboard(&found[0]),
            "zombie counted as running"
        );
        assert!(pid_has_exited(pid));
        drop(handle);
    }

    /// The marker could not be written: the exit path still finds the child
    /// through the spawn gate.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn exit_finds_a_starting_dashboard_whose_marker_was_not_written() {
        let fake = FakeRuntime::new(30);
        std::fs::create_dir_all(ownership_marker_path()).expect("block the marker path");
        let startup = tokio::spawn(ensure_hermes_dashboard(fake.options()));
        fake.wait_for_spawns(1).await;
        assert!(read_ownership_marker().is_none());

        mark_app_exiting();
        let found = own_unregistered_dashboards(None);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].pid, fake.spawned()[0]);
        assert!(stop_unregistered_dashboard(&found[0]));
        assert!(startup.await.expect("join").is_err());
        assert_eq!(fake.spawned().len(), 1);
    }

    /// The exit path arriving at different moments around the spawn: whatever
    /// startup managed to start, the exit path finds and stops it, and nothing
    /// is started after it.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn exit_at_any_moment_around_the_spawn_leaves_no_dashboard() {
        for delay_ms in [0u64, 2, 5, 10, 25, 60] {
            let fake = FakeRuntime::new(30);
            let startup = tokio::spawn(ensure_hermes_dashboard(fake.options()));
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;

            mark_app_exiting();
            for found in own_unregistered_dashboards(None) {
                assert!(
                    stop_unregistered_dashboard(&found),
                    "pid {} survived",
                    found.pid
                );
            }
            let _ = startup.await.expect("join");
            let spawned = fake.spawned();
            assert!(spawned.len() <= 1, "respawned during exit: {spawned:?}");
            for pid in spawned {
                assert!(
                    wait_exited(pid).await,
                    "dashboard {pid} left running ({delay_ms} ms)"
                );
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_zombie_child_has_exited() {
        let mut child = Command::new("/bin/sh")
            .args(["-c", "exit 0"])
            .spawn()
            .expect("spawn");
        let pid = child.id();
        // Not reaped: kill(pid, 0) keeps seeing it once it has exited.
        let deadline = Instant::now() + Duration::from_secs(5);
        while !pid_has_exited(pid) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(pid_has_exited(pid));
        assert!(pid_is_running(pid), "kill(pid, 0) still sees the zombie");
        let _ = child.wait();

        let mut live = Command::new("sleep").arg("5").spawn().expect("spawn");
        assert!(!pid_is_zombie(live.id()));
        assert!(!pid_has_exited(live.id()));
        let _ = live.kill();
        let _ = live.wait();
    }

    #[cfg(unix)]
    fn dead_pid() -> u32 {
        let mut child = Command::new("/bin/sh")
            .args(["-c", "exit 0"])
            .spawn()
            .expect("spawn");
        let pid = child.id();
        let _ = child.wait();
        pid
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn launch_stops_our_orphan_dashboard_on_another_port() {
        use std::os::unix::process::CommandExt;
        let fake = FakeRuntime::new(0);
        let script = fake
            .root
            .path()
            .join("versions")
            .join("fake")
            .join("hermes-fake-runtime");
        let orphan_port = fake.port.wrapping_add(1);
        let ready = fake.root.path().join("orphan-ready.json");
        let mut orphan_cmd = Command::new(&script);
        orphan_cmd
            .args(["dashboard", "--host", "127.0.0.1", "--port"])
            .arg(orphan_port.to_string())
            .arg("--no-open")
            .env("HERMES_DESKTOP_READY_FILE", &ready)
            .process_group(0);
        let mut orphan = spawn_retrying_busy(&mut orphan_cmd);
        fake.wait_for_spawns(1).await;
        let orphan_url = dashboard_base_url("127.0.0.1", orphan_port);
        let marker = DashboardOwnershipMarker {
            dashboard_pid: orphan.id(),
            runtime_root: fake.root.path().to_string_lossy().to_string(),
            ..test_marker(dead_pid(), &orphan_url, &fake.home)
        };
        write_ownership_marker(&marker).expect("marker");

        let primary = dashboard_base_url("127.0.0.1", fake.port);
        stop_orphan_dashboard_on_other_port(&primary, &fake.home);

        assert!(wait_exited(orphan.id()).await, "orphan kept running");
        assert!(read_ownership_marker().is_none());
        let _ = orphan.wait();
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    #[serial]
    async fn launch_leaves_a_dashboard_whose_command_does_not_match() {
        use std::os::unix::process::CommandExt;
        let fake = FakeRuntime::new(0);
        let script = fake
            .root
            .path()
            .join("versions")
            .join("fake")
            .join("hermes-fake-runtime");
        let orphan_port = fake.port.wrapping_add(1);
        let mut other_cmd = Command::new(&script);
        other_cmd
            .args(["dashboard", "--host", "127.0.0.1", "--port"])
            .arg(orphan_port.wrapping_add(1).to_string())
            .env("HERMES_DESKTOP_READY_FILE", fake.root.path().join("r.json"))
            .process_group(0);
        let mut other = spawn_retrying_busy(&mut other_cmd);
        fake.wait_for_spawns(1).await;
        let marker = DashboardOwnershipMarker {
            dashboard_pid: other.id(),
            runtime_root: fake.root.path().to_string_lossy().to_string(),
            ..test_marker(
                dead_pid(),
                &dashboard_base_url("127.0.0.1", orphan_port),
                &fake.home,
            )
        };
        write_ownership_marker(&marker).expect("marker");

        stop_orphan_dashboard_on_other_port(
            &dashboard_base_url("127.0.0.1", fake.port),
            &fake.home,
        );

        assert!(
            !pid_has_exited(other.id()),
            "stopped a process on another port"
        );
        assert!(read_ownership_marker().is_some());
        let _ = other.kill();
        let _ = other.wait();
    }

    #[cfg(unix)]
    #[test]
    #[serial]
    fn orphan_marker_needs_another_port_and_a_gone_desktop() {
        let home = std::env::temp_dir().to_string_lossy().to_string();
        let runtime_root = crate::process::runtime::runtime_root()
            .to_string_lossy()
            .to_string();
        let marker = |desktop_pid, url: &str| DashboardOwnershipMarker {
            dashboard_pid: 4242,
            runtime_root: runtime_root.clone(),
            ..test_marker(desktop_pid, url, &home)
        };
        let primary = "http://127.0.0.1:9120";
        let other = "http://127.0.0.1:9121";
        let gone = dead_pid();

        assert!(orphan_marker_on_other_port(
            &marker(gone, other),
            primary,
            &home
        ));
        // The primary port is the adoption path's business.
        assert!(!orphan_marker_on_other_port(
            &marker(gone, primary),
            primary,
            &home
        ));
        // Ours (a restart in this process) or a desktop that is still running.
        assert!(!orphan_marker_on_other_port(
            &marker(std::process::id(), other),
            primary,
            &home
        ));
        assert!(!orphan_marker_on_other_port(
            &marker(1, other),
            primary,
            &home
        ));
        // Another HERMES_HOME.
        assert!(!orphan_marker_on_other_port(
            &marker(gone, other),
            primary,
            "/nonexistent/other-home"
        ));
    }

    #[test]
    fn dashboard_command_match_needs_our_runtime_and_the_marker_port() {
        let root = Path::new("/opt/hermes-rt");
        let args = |program: &str, port: &str| -> Vec<String> {
            [
                program,
                "dashboard",
                "--host",
                "127.0.0.1",
                "--port",
                port,
                "--no-open",
            ]
            .iter()
            .map(|s| s.to_string())
            .collect()
        };
        assert!(dashboard_command_matches(
            &args("/opt/hermes-rt/versions/1/hermes", "9121"),
            root,
            9121
        ));
        assert!(!dashboard_command_matches(
            &args("/opt/hermes-rt/versions/1/hermes", "9122"),
            root,
            9121
        ));
        assert!(!dashboard_command_matches(
            &args("/usr/local/bin/hermes", "9121"),
            root,
            9121
        ));
        let mut gateway = args("/opt/hermes-rt/versions/1/hermes", "9121");
        gateway[1] = "gateway".to_string();
        assert!(!dashboard_command_matches(&gateway, root, 9121));
        assert!(!dashboard_command_matches(&[], root, 9121));
    }

    fn test_marker(
        desktop_pid: u32,
        api_base_url: &str,
        hermes_home: &str,
    ) -> DashboardOwnershipMarker {
        DashboardOwnershipMarker {
            gateway_lock_dir: None,
            schema_version: OWNERSHIP_MARKER_SCHEMA_VERSION,
            run_id: "test-run".to_string(),
            desktop_pid,
            dashboard_pid: 0,
            api_base_url: api_base_url.to_string(),
            hermes_home: hermes_home.to_string(),
            runtime_root: "/tmp/hermes-runtime-test".to_string(),
            gateway_runtime_dir: "/tmp/hermes-runtime-test/gateway".to_string(),
            started_at_ms: 1,
            runtime_version: Some("test".to_string()),
            claimed_ports: vec![],
        }
    }

    #[test]
    fn unregistered_dashboard_is_ours_and_not_the_registered_one() {
        let mut marker = test_marker(4242, "http://127.0.0.1:19120", "/home");
        marker.dashboard_pid = 777;
        let found = unregistered_from_marker(&marker, 4242, None).expect("ours, no handle yet");
        assert_eq!(
            (found.pid, found.api_base_url.as_str()),
            (777, "http://127.0.0.1:19120")
        );
        // Another desktop process wrote it.
        assert!(unregistered_from_marker(&marker, 4243, None).is_none());
        // It is the handle the app is about to stop anyway.
        assert!(unregistered_from_marker(&marker, 4242, Some(777)).is_none());
        // A restart spawned a new one after the old handle was taken.
        assert!(unregistered_from_marker(&marker, 4242, Some(778)).is_some());
        marker.dashboard_pid = 0;
        assert!(unregistered_from_marker(&marker, 4242, None).is_none());
    }

    #[test]
    fn adopted_dashboard_alive_checks_pid_and_program() {
        let exe = std::env::current_exe().expect("test exe");
        let dir = exe.parent().expect("exe dir");
        // This test process runs a program under `dir`.
        assert!(adopted_dashboard_alive(std::process::id(), dir));
        // Same PID, but its program is not under the runtime root: PID reuse.
        assert!(!adopted_dashboard_alive(
            std::process::id(),
            Path::new("/nonexistent-hermes-runtime-root")
        ));
        // Exited.
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
            .args(if cfg!(windows) {
                &["/C", "exit"][..]
            } else {
                &[][..]
            })
            .spawn()
            .expect("spawn");
        let pid = child.id();
        child.wait().expect("wait");
        assert!(!adopted_dashboard_alive(pid, dir));
        assert!(!adopted_dashboard_alive(0, dir));
    }

    fn host_port_from_uri(uri: &str) -> (String, u16) {
        let parsed = url::Url::parse(uri).expect("mock server uri");
        (
            parsed.host_str().expect("mock host").to_string(),
            parsed.port().expect("mock port"),
        )
    }

    async fn mount_dashboard_mock(
        server: &MockServer,
        hermes_home: &str,
        include_required_routes: bool,
    ) {
        Mock::given(method("GET"))
            .and(path("/"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"<script>window.__HERMES_SESSION_TOKEN__="test-session-token"</script>"#,
            ))
            .mount(server)
            .await;

        Mock::given(method("GET"))
            .and(path("/api/status"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "hermes_home": hermes_home,
            })))
            .mount(server)
            .await;

        // Compatibility now hinges on the fork's `/api/upload` route alone —
        // `/api/ws` is upstream-native and never appears in openapi.json. An
        // "incompatible" dashboard is one missing the fork route (e.g. a stock
        // upstream build adopted by accident).
        let paths = if include_required_routes {
            serde_json::json!({
                "/api/upload": {},
            })
        } else {
            serde_json::json!({
                "/api/status": {},
            })
        };
        Mock::given(method("GET"))
            .and(path("/openapi.json"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "openapi": "3.1.0",
                "paths": paths,
            })))
            .mount(server)
            .await;
    }

    #[test]
    fn marker_owner_state_detects_live_and_stale_desktop_owner() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = temp.path().join("home");
        std::fs::create_dir_all(&home).expect("home");
        let home = home.to_string_lossy().to_string();
        let api_base_url = "http://127.0.0.1:9120";

        let live = test_marker(std::process::id(), api_base_url, &home);
        assert_eq!(
            marker_owner_state(Some(&live), api_base_url, &home),
            MarkerOwnerState::LiveDesktopOwner
        );

        let stale = test_marker(0, api_base_url, &home);
        assert_eq!(
            marker_owner_state(Some(&stale), api_base_url, &home),
            MarkerOwnerState::StaleDesktopOwner
        );
    }

    #[test]
    fn marker_owner_state_rejects_unmatched_dashboard_scope() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = temp.path().join("home");
        let other_home = temp.path().join("other-home");
        std::fs::create_dir_all(&home).expect("home");
        std::fs::create_dir_all(&other_home).expect("other");
        let home = home.to_string_lossy().to_string();
        let other_home = other_home.to_string_lossy().to_string();
        let marker = test_marker(std::process::id(), "http://127.0.0.1:9120", &home);

        assert_eq!(
            marker_owner_state(Some(&marker), "http://127.0.0.1:9121", &home),
            MarkerOwnerState::NotThisDashboard
        );
        assert_eq!(
            marker_owner_state(Some(&marker), "http://127.0.0.1:9120", &other_home),
            MarkerOwnerState::NotThisDashboard
        );
    }

    #[tokio::test]
    #[serial]
    async fn stale_desktop_owned_compatible_dashboard_is_adopted_before_cleanup() {
        let runtime = tempfile::tempdir().expect("runtime root");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", runtime.path());
        let home = runtime.path().join("hermes-home");
        std::fs::create_dir_all(&home).expect("home");
        let home = home.to_string_lossy().to_string();

        let server = MockServer::start().await;
        mount_dashboard_mock(&server, &home, true).await;
        let (host, port) = host_port_from_uri(&server.uri());
        let api_base_url = dashboard_base_url(&host, port);

        let marker = DashboardOwnershipMarker {
            gateway_lock_dir: None,
            dashboard_pid: 0,
            gateway_runtime_dir: runtime
                .path()
                .join("gateway-runtime")
                .to_string_lossy()
                .to_string(),
            ..test_marker(0, &api_base_url, &home)
        };
        write_ownership_marker(&marker).expect("write stale marker");

        let handle = ensure_hermes_dashboard(EnsureDashboardOptions {
            host,
            port,
            hermes_home: home,
            allow_external_agent: false,
            allow_port_fallback: false,
            connection_mode: crate::connection::ConnectionMode::Managed,
            remote_base_url: None,
        })
        .await
        .expect("compatible stale dashboard should be adopted");

        assert_eq!(handle.api_base_url, api_base_url);
        assert_eq!(handle.session_token.as_deref(), Some("test-session-token"));
        assert!(handle.is_managed());
        assert_eq!(handle.attached_pid, Some(0));
        assert_eq!(
            handle.ownership_state.as_deref(),
            Some("attached-stale-compatible")
        );
        let refreshed = read_ownership_marker().expect("refreshed marker");
        assert_eq!(refreshed.desktop_pid, std::process::id());
        assert_eq!(refreshed.api_base_url, api_base_url);

        drop(handle);
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[tokio::test]
    #[serial]
    async fn stale_desktop_owned_incompatible_dashboard_is_not_reused() {
        let runtime = tempfile::tempdir().expect("runtime root");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", runtime.path());
        let home = runtime.path().join("hermes-home");
        std::fs::create_dir_all(&home).expect("home");
        let home = home.to_string_lossy().to_string();

        let server = MockServer::start().await;
        mount_dashboard_mock(&server, &home, false).await;
        let (host, port) = host_port_from_uri(&server.uri());
        let api_base_url = dashboard_base_url(&host, port);

        let marker = DashboardOwnershipMarker {
            gateway_lock_dir: None,
            dashboard_pid: 0,
            gateway_runtime_dir: runtime
                .path()
                .join("gateway-runtime")
                .to_string_lossy()
                .to_string(),
            ..test_marker(0, &api_base_url, &home)
        };
        write_ownership_marker(&marker).expect("write stale marker");

        let result = ensure_hermes_dashboard(EnsureDashboardOptions {
            host,
            port,
            hermes_home: home,
            allow_external_agent: false,
            allow_port_fallback: false,
            connection_mode: crate::connection::ConnectionMode::Managed,
            remote_base_url: None,
        })
        .await;
        let err = match result {
            Ok(_) => panic!("incompatible stale dashboard must not be reused"),
            Err(err) => err.to_string(),
        };

        assert!(err.contains("incompatible dashboard"));
        assert!(read_ownership_marker().is_none());
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[test]
    fn classify_wait_tick_child_exit_beats_everything() {
        let out = classify_wait_tick(
            Some("exit status: 1".into()),
            Some(9121),
            HttpProbeState::OursReady,
            true,
        );
        assert_eq!(out, Some(WaitOutcome::ExitedEarly("exit status: 1".into())));
    }

    #[test]
    fn classify_wait_tick_ready_file_is_authoritative() {
        let out = classify_wait_tick(None, Some(9121), HttpProbeState::Foreign, false);
        assert_eq!(
            out,
            Some(WaitOutcome::Ready {
                actual_port: Some(9121)
            })
        );
    }

    #[test]
    fn classify_wait_tick_http_token_decides_identity() {
        assert_eq!(
            classify_wait_tick(None, None, HttpProbeState::OursReady, false),
            Some(WaitOutcome::Ready { actual_port: None })
        );
        assert_eq!(
            classify_wait_tick(None, None, HttpProbeState::Foreign, false),
            Some(WaitOutcome::PortStolen)
        );
    }

    #[test]
    fn classify_wait_tick_silent_keeps_waiting_until_timeout() {
        assert_eq!(
            classify_wait_tick(None, None, HttpProbeState::Silent, false),
            None
        );
        assert_eq!(
            classify_wait_tick(None, None, HttpProbeState::Silent, true),
            Some(WaitOutcome::TimedOut)
        );
    }

    #[tokio::test]
    async fn http_identity_probe_accepts_our_token_and_rejects_foreign() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(
                    r#"<script>window.__HERMES_SESSION_TOKEN__="token-A"</script>"#,
                ),
            )
            .mount(&server)
            .await;
        let url = server.uri();

        assert_eq!(
            http_identity_probe(&url, Some("token-A")).await,
            HttpProbeState::OursReady
        );
        assert_eq!(
            http_identity_probe(&url, Some("token-B")).await,
            HttpProbeState::Foreign
        );
    }

    #[tokio::test]
    async fn http_identity_probe_is_silent_when_no_token_served() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/"))
            .respond_with(ResponseTemplate::new(200).set_body_string("<html>booting</html>"))
            .mount(&server)
            .await;
        assert_eq!(
            http_identity_probe(&server.uri(), Some("token-A")).await,
            HttpProbeState::Silent
        );
    }

    #[test]
    #[serial]
    fn ready_file_roundtrip_and_sweep() {
        let runtime = tempfile::tempdir().expect("runtime root");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", runtime.path());

        let path = new_ready_file_path();
        std::fs::write(&path, r#"{"port": 9123}"#).expect("write ready file");
        assert_eq!(read_ready_file_port(&path), Some(9123));

        // Torn / invalid payloads read as "not ready", never panic.
        std::fs::write(&path, "{\"po").expect("write torn file");
        assert_eq!(read_ready_file_port(&path), None);

        std::fs::write(&path, r#"{"port": 9123}"#).expect("rewrite");
        sweep_stale_ready_files();
        assert!(!path.exists(), "sweep must remove stale ready files");

        remove_ready_file(&path); // idempotent on missing files
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    /// A marker naming a live pid that is NOT this process must be treated
    /// as stale while the single-instance lock is held (PID reuse): the
    /// compatible orphan gets adopted instead of being attached as if a
    /// sibling desktop owned it.
    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn live_foreign_marker_is_collapsed_to_stale_and_adopted() {
        let runtime = tempfile::tempdir().expect("runtime root");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", runtime.path());
        let home = runtime.path().join("hermes-home");
        std::fs::create_dir_all(&home).expect("home");
        let home = home.to_string_lossy().to_string();

        let server = MockServer::start().await;
        mount_dashboard_mock(&server, &home, true).await;
        let (host, port) = host_port_from_uri(&server.uri());
        let api_base_url = dashboard_base_url(&host, port);

        // pid 1 (launchd/init) is always alive and never this process.
        let marker = test_marker(1, &api_base_url, &home);
        write_ownership_marker(&marker).expect("write live-foreign marker");

        let handle = ensure_hermes_dashboard(EnsureDashboardOptions {
            host,
            port,
            hermes_home: home,
            allow_external_agent: false,
            allow_port_fallback: false,
            connection_mode: crate::connection::ConnectionMode::Managed,
            remote_base_url: None,
        })
        .await
        .expect("compatible orphan must be adopted");

        assert_eq!(
            handle.ownership_state.as_deref(),
            Some("attached-stale-compatible"),
            "live-foreign marker must collapse to stale adoption, not live attach"
        );
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    // ── Bug 2: Satellite port offset ─────────────────────────────────

    #[test]
    fn ports_to_claim_offsets_satellite_ports() {
        // dashboard=9120 → [9120, 8644, 8645]
        let ports = ports_to_claim(9120);
        assert_eq!(ports, vec![9120, 8644, 8645]);

        // dashboard=9121 → [9121, 8646, 8647]
        let ports = ports_to_claim(9121);
        assert_eq!(ports, vec![9121, 8646, 8647]);

        // dashboard=9130 → [9130, 8664, 8665]
        let ports = ports_to_claim(9130);
        assert_eq!(ports, vec![9130, 8664, 8665]);
    }

    #[test]
    fn ports_to_claim_omits_satellites_outside_u16_range() {
        assert_eq!(ports_to_claim(u16::MAX), vec![u16::MAX]);
    }

    #[test]
    #[serial_test::serial]
    fn default_language_env_injects_zh_when_unconfigured() {
        let prev = std::env::var_os("HERMES_LANGUAGE");
        std::env::remove_var("HERMES_LANGUAGE");

        let home = tempfile::tempdir().expect("tempdir");
        let home_str = home.path().to_string_lossy().to_string();
        let mut cmd = Command::new("true");
        apply_default_language_env(&mut cmd, &home_str);

        let lang = cmd
            .get_envs()
            .find(|(k, _)| *k == std::ffi::OsStr::new("HERMES_LANGUAGE"))
            .and_then(|(_, v)| v)
            .and_then(|v| v.to_str());
        assert_eq!(lang, Some("zh"));

        if let Some(val) = prev {
            std::env::set_var("HERMES_LANGUAGE", val);
        }
    }

    #[test]
    #[serial_test::serial]
    fn default_language_env_respects_host_env_dotenv_and_config_yaml() {
        let prev = std::env::var_os("HERMES_LANGUAGE");

        // 1. Explicit host HERMES_LANGUAGE wins (not overwritten).
        std::env::set_var("HERMES_LANGUAGE", "en");
        let home_empty = tempfile::tempdir().expect("tempdir");
        let mut cmd_host = Command::new("true");
        apply_default_language_env(&mut cmd_host, &home_empty.path().to_string_lossy());
        assert!(
            cmd_host
                .get_envs()
                .all(|(k, _)| k != std::ffi::OsStr::new("HERMES_LANGUAGE")),
            "host HERMES_LANGUAGE must not be overridden"
        );
        std::env::remove_var("HERMES_LANGUAGE");

        // 2. Explicit $HERMES_HOME/.env HERMES_LANGUAGE wins.
        let home_dotenv = tempfile::tempdir().expect("tempdir");
        std::fs::write(home_dotenv.path().join(".env"), "HERMES_LANGUAGE=ja\n").expect("write");
        let mut cmd_dotenv = Command::new("true");
        crate::env_file::inject_env_file(
            &mut cmd_dotenv,
            &home_dotenv.path().to_string_lossy(),
            "test",
        );
        apply_default_language_env(&mut cmd_dotenv, &home_dotenv.path().to_string_lossy());
        let dotenv_lang = cmd_dotenv
            .get_envs()
            .find(|(k, _)| *k == std::ffi::OsStr::new("HERMES_LANGUAGE"))
            .and_then(|(_, v)| v)
            .and_then(|v| v.to_str());
        assert_eq!(dotenv_lang, Some("ja"));

        // 3. Explicit $HERMES_HOME/config.yaml display.language wins.
        let home_cfg = tempfile::tempdir().expect("tempdir");
        std::fs::write(
            home_cfg.path().join("config.yaml"),
            "display:\n  language: en\n",
        )
        .expect("write");
        let mut cmd_cfg = Command::new("true");
        apply_default_language_env(&mut cmd_cfg, &home_cfg.path().to_string_lossy());
        assert!(
            cmd_cfg
                .get_envs()
                .all(|(k, _)| k != std::ffi::OsStr::new("HERMES_LANGUAGE")),
            "config.yaml display.language must not be overridden"
        );

        // 4. Empty display.language still falls back to zh.
        let home_blank = tempfile::tempdir().expect("tempdir");
        std::fs::write(
            home_blank.path().join("config.yaml"),
            "display:\n  language: \"\"\n",
        )
        .expect("write");
        let mut cmd_blank = Command::new("true");
        apply_default_language_env(&mut cmd_blank, &home_blank.path().to_string_lossy());
        let blank_lang = cmd_blank
            .get_envs()
            .find(|(k, _)| *k == std::ffi::OsStr::new("HERMES_LANGUAGE"))
            .and_then(|(_, v)| v)
            .and_then(|v| v.to_str());
        assert_eq!(blank_lang, Some("zh"));

        if let Some(val) = prev {
            std::env::set_var("HERMES_LANGUAGE", val);
        }
    }

    #[test]
    fn fallback_ports_each_have_unique_satellite_ports() {
        use std::collections::HashSet;

        let mut all_ports: HashSet<u16> = HashSet::new();
        for offset in 0..=20 {
            let dashboard_port = DEFAULT_DESKTOP_DASHBOARD_PORT + offset;
            for p in ports_to_claim(dashboard_port) {
                assert!(
                    all_ports.insert(p),
                    "port {} collides between offset {} and another",
                    p,
                    offset
                );
            }
        }
    }

    #[test]
    fn shutdown_budgets_keep_fast_mode_under_windows_end_session_cap() {
        assert_eq!(
            ShutdownBudget::Normal.graceful_shutdown_timeout(),
            Duration::from_millis(2500)
        );
        assert!(
            ShutdownBudget::Fast.shutdown_http_timeout()
                + ShutdownBudget::Fast.graceful_shutdown_timeout()
                + ShutdownBudget::Fast.force_shutdown_timeout()
                <= Duration::from_millis(2200)
        );
    }

    #[test]
    fn request_dashboard_shutdown_distinguishes_200_and_404() {
        let (ok_base, _seen_ok) =
            crate::kanban_exit::tests::fake_dashboard(|_| (200, r#"{"ok":true}"#.to_string()));
        assert!(request_dashboard_shutdown(
            &ok_base,
            Some("tok"),
            Duration::from_millis(500)
        ));

        let (missing_base, _seen_404) = crate::kanban_exit::tests::fake_dashboard(|_| {
            (404, r#"{"detail":"not found"}"#.to_string())
        });
        assert!(!request_dashboard_shutdown(
            &missing_base,
            Some("tok"),
            Duration::from_millis(500)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn signal_process_group_ignores_zero_one_and_out_of_range_pids() {
        for pid in [0, 1, 0x8000_0000, u32::MAX] {
            assert_eq!(process_group_kill_target(pid), None);
            // Must return without overflowing `-i32::MIN`, signaling group 0,
            // broadcasting `-1`, or wrapping `u32::MAX` to PID 1.
            signal_process_group(pid, libc::SIGKILL);
        }
    }
}
