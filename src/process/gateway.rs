#[cfg(windows)]
use crate::win_console::HideConsoleWindow;
use std::collections::BTreeSet;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use fs2::FileExt;
use serde_json::Value;

use crate::process::gateway_stop::{stop_gateways, Target};
use crate::process::runtime::RuntimeInstallRecord;

const GATEWAY_PID_FILE: &str = "gateway.pid";
const GATEWAY_LOCK_FILE: &str = "gateway.lock";
const GATEWAY_STOP_HELPER_TIMEOUT: Duration = Duration::from_secs(12);
const GATEWAY_SETTLE_TIMEOUT: Duration = Duration::from_secs(6);
const GATEWAY_FORCE_SETTLE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GatewayRecordSource {
    PidFile,
    LockFile,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct GatewayRuntimeRecord {
    pid: Option<u32>,
    kind: Option<String>,
    argv: Vec<String>,
    hermes_home: Option<String>,
    start_time: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ManagedGatewayPreflightReport {
    pub stop_attempted: bool,
    pub stop_exit_code: Option<i32>,
    pub stop_timed_out: bool,
    pub force_killed_pids: Vec<u32>,
    pub stale_files_removed: usize,
    pub remaining_pids: Vec<u32>,
    pub lock_active: bool,
}

impl ManagedGatewayPreflightReport {
    pub fn summary(&self) -> String {
        format!(
            "stop_attempted={}, stop_exit_code={:?}, stop_timed_out={}, force_killed_pids={:?}, stale_files_removed={}, remaining_pids={:?}, lock_active={}",
            self.stop_attempted,
            self.stop_exit_code,
            self.stop_timed_out,
            self.force_killed_pids,
            self.stale_files_removed,
            self.remaining_pids,
            self.lock_active
        )
    }
}

fn gateway_pid_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(GATEWAY_PID_FILE)
}

fn gateway_lock_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(GATEWAY_LOCK_FILE)
}

fn normalize_path_text(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
        .to_lowercase()
}

fn text_contains_path_boundary(text: &str, needle: &str) -> bool {
    let trimmed = needle.trim_end_matches('/');
    if trimmed.is_empty() {
        return false;
    }
    let bytes = text.as_bytes();
    let mut start = 0;
    while let Some(rel) = text[start..].find(trimmed) {
        let idx = start + rel;
        let end = idx + trimmed.len();
        let left_ok = idx == 0
            || matches!(
                bytes[idx - 1],
                b' ' | b'\t' | b'"' | b'\'' | b'=' | b':' | b';'
            );
        let right_ok = end == bytes.len()
            || matches!(
                bytes[end],
                b'/' | b'\\' | b' ' | b'\t' | b'"' | b'\'' | b':' | b';'
            );
        if left_ok && right_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

fn text_contains_path(text: &str, path: &Path) -> bool {
    let normalized_text = text.replace('\\', "/").to_lowercase();
    let raw = path.to_string_lossy().replace('\\', "/").to_lowercase();
    if !raw.is_empty() && text_contains_path_boundary(&normalized_text, &raw) {
        return true;
    }
    let canonical = normalize_path_text(path);
    !canonical.is_empty() && text_contains_path_boundary(&normalized_text, &canonical)
}

fn parse_pid_value(value: &Value) -> Option<u32> {
    match value {
        Value::Number(number) => number.as_u64().and_then(|pid| u32::try_from(pid).ok()),
        Value::String(text) => text.trim().parse::<u32>().ok(),
        _ => None,
    }
}

fn parse_gateway_runtime_record(raw: &str) -> Option<GatewayRuntimeRecord> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(pid) = trimmed.parse::<u32>() {
        return Some(GatewayRuntimeRecord {
            pid: Some(pid),
            ..GatewayRuntimeRecord::default()
        });
    }

    let value = serde_json::from_str::<Value>(trimmed).ok()?;
    match value {
        Value::Number(_) | Value::String(_) => Some(GatewayRuntimeRecord {
            pid: parse_pid_value(&value),
            ..GatewayRuntimeRecord::default()
        }),
        Value::Object(map) => {
            let argv = map
                .get("argv")
                .and_then(|value| value.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(ToString::to_string))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            Some(GatewayRuntimeRecord {
                pid: map.get("pid").and_then(parse_pid_value),
                kind: map
                    .get("kind")
                    .and_then(|value| value.as_str())
                    .map(ToString::to_string),
                argv,
                hermes_home: map
                    .get("hermes_home")
                    .and_then(|value| value.as_str())
                    .map(ToString::to_string),
                start_time: map.get("start_time").and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64))
                }),
            })
        }
        _ => None,
    }
}

fn read_gateway_runtime_record(path: &Path) -> Option<GatewayRuntimeRecord> {
    let content = fs::read_to_string(path).ok()?;
    parse_gateway_runtime_record(&content)
}

pub(crate) fn command_line_looks_like_gateway(command_line: &str) -> bool {
    let normalized = command_line.replace('\\', "/").to_lowercase();
    [
        "hermes_cli.main gateway",
        "hermes_cli/main.py gateway",
        "hermes gateway",
        "hermes-gateway",
        "gateway/run.py",
        "gateway run",
    ]
    .iter()
    .any(|pattern| normalized.contains(pattern))
}

fn record_looks_like_gateway(record: &GatewayRuntimeRecord) -> bool {
    if record.kind.as_deref() == Some("hermes-gateway") {
        return true;
    }
    if record.argv.is_empty() {
        return false;
    }
    command_line_looks_like_gateway(&record.argv.join(" "))
}

#[cfg(unix)]
fn positive_pid(pid: u32) -> Option<libc::pid_t> {
    // POSIX kill(2) treats non-positive values as process groups or broadcasts.
    i32::try_from(pid).ok().filter(|pid| *pid > 0)
}

#[cfg(unix)]
fn pid_is_running(pid: u32) -> bool {
    let Some(pid) = positive_pid(pid) else {
        return false;
    };
    let rc = unsafe { libc::kill(pid, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
fn pid_is_running(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let filter = format!("PID eq {}", pid);
    let Ok(output) = Command::new("tasklist")
        .hide_console_window()
        .args(["/FI", &filter, "/FO", "CSV", "/NH"])
        .output()
    else {
        return false;
    };
    String::from_utf8_lossy(&output.stdout).contains(&pid.to_string())
}

#[cfg(not(any(unix, windows)))]
fn pid_is_running(_pid: u32) -> bool {
    false
}

#[cfg(unix)]
fn process_command_line(pid: u32) -> Option<String> {
    let output = Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "command="])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}

#[cfg(windows)]
fn process_command_line(pid: u32) -> Option<String> {
    let script = format!(
        "$p = Get-CimInstance Win32_Process -Filter \"ProcessId = {}\"; if ($p) {{ $p.CommandLine }}",
        pid
    );
    let output = Command::new("powershell")
        .hide_console_window()
        .args(["-NoProfile", "-Command", &script])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}

#[cfg(not(any(unix, windows)))]
fn process_command_line(_pid: u32) -> Option<String> {
    None
}

/// Normalize a Core-recorded macOS/Windows epoch start_time into epoch seconds.
/// Core (`gateway/status.py:512`) records `round(process_birth * 100)` (epoch
/// centiseconds, ~1.7e11); older or alternate producers may write seconds
/// (~1.7e9) or milliseconds (~1.7e12).
#[cfg(any(not(target_os = "linux"), test))]
fn normalize_recorded_epoch_seconds(rec: u64) -> u64 {
    if rec >= 1_000_000_000_000 {
        rec / 1000
    } else if rec >= 100_000_000_000 {
        rec / 100
    } else {
        rec
    }
}

/// On Linux, Core records field 22 of `/proc/<pid>/stat` (clock ticks since
/// boot). Parse the same field so we compare matching units (#7).
#[cfg(target_os = "linux")]
fn linux_proc_start_ticks(pid: u32) -> Option<u64> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let after_comm = &stat[stat.rfind(')')? + 1..];
    // Field 3 (`state`) is index 0 after ')'; field 22 (`starttime`) is index 19.
    after_comm.split_whitespace().nth(19)?.parse::<u64>().ok()
}

fn process_start_time_conflicts(pid: u32, recorded: Option<u64>) -> bool {
    let Some(rec) = recorded.filter(|v| *v > 0) else {
        return false;
    };
    #[cfg(target_os = "linux")]
    {
        if let Some(live_ticks) = linux_proc_start_ticks(pid) {
            // Same process has identical kernel boot ticks; allow a tiny margin
            // while rejecting recycled PIDs.
            live_ticks.abs_diff(rec) > 5
        } else {
            false
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
        let mut system = System::new();
        let target = Pid::from_u32(pid);
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[target]),
            true,
            ProcessRefreshKind::nothing(),
        );
        let Some(proc_info) = system.process(target) else {
            return false;
        };
        let live_secs = proc_info.start_time();
        let rec_secs = normalize_recorded_epoch_seconds(rec);
        live_secs > 0 && live_secs.abs_diff(rec_secs) > 10
    }
}

fn live_record_pid_is_gateway(
    record: &GatewayRuntimeRecord,
    _source: GatewayRecordSource,
) -> Option<u32> {
    let pid = record.pid?;
    if !pid_is_running(pid) {
        return None;
    }
    if process_start_time_conflicts(pid, record.start_time) {
        return None;
    }

    // Require positive verification of the LIVE process command line so a reused
    // PID is never misidentified from a stale JSON record (#7).
    let command_line = process_command_line(pid)?;
    command_line_looks_like_gateway(&command_line).then_some(pid)
}

fn gateway_pid_candidates(runtime_dir: &Path) -> Vec<u32> {
    let mut pids = BTreeSet::new();
    for (path, source) in [
        (gateway_pid_path(runtime_dir), GatewayRecordSource::PidFile),
        (
            gateway_lock_path(runtime_dir),
            GatewayRecordSource::LockFile,
        ),
    ] {
        if let Some(record) = read_gateway_runtime_record(&path) {
            if let Some(pid) = live_record_pid_is_gateway(&record, source) {
                pids.insert(pid);
            }
        }
    }
    pids.into_iter().collect()
}

fn token_lock_paths(gateway_lock_dir: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let Ok(entries) = fs::read_dir(gateway_lock_dir) else {
        return paths;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|ext| ext == "lock") {
            paths.push(path);
        }
    }
    paths.sort();
    paths
}

fn token_lock_record_matches_managed_runtime(
    record: &GatewayRuntimeRecord,
    pid: u32,
    runtime_root: &Path,
) -> bool {
    if !record_looks_like_gateway(record) {
        return false;
    }
    if process_start_time_conflicts(pid, record.start_time) {
        return false;
    }
    if let Some(ref home) = record.hermes_home {
        if !text_contains_path(home, runtime_root) {
            return false;
        }
    }
    if pid_is_running(pid) {
        // When the PID is alive, require positive verification against the LIVE
        // process command line (never trust stale argv alone on a live PID) (#7).
        return process_command_line(pid)
            .as_deref()
            .is_some_and(|command_line| {
                command_line_looks_like_gateway(command_line)
                    && (text_contains_path(command_line, runtime_root)
                        || record
                            .hermes_home
                            .as_deref()
                            .is_some_and(|h| text_contains_path(h, runtime_root)))
            });
    }
    // Dead PID stale lock cleanup: match canonical recorded home or argv boundary.
    record
        .hermes_home
        .as_deref()
        .is_some_and(|h| text_contains_path(h, runtime_root))
        || (!record.argv.is_empty() && text_contains_path(&record.argv.join(" "), runtime_root))
}

fn gateway_token_lock_pid_candidates(gateway_lock_dir: &Path, runtime_root: &Path) -> Vec<u32> {
    let mut pids = BTreeSet::new();
    for path in token_lock_paths(gateway_lock_dir) {
        let Some(record) = read_gateway_runtime_record(&path) else {
            continue;
        };
        let Some(pid) = record.pid else {
            continue;
        };
        if pid_is_running(pid)
            && token_lock_record_matches_managed_runtime(&record, pid, runtime_root)
        {
            pids.insert(pid);
        }
    }
    pids.into_iter().collect()
}

fn managed_gateway_pid_candidates(
    runtime_dir: &Path,
    gateway_lock_dir: &Path,
    runtime_root: &Path,
) -> Vec<u32> {
    let mut pids = BTreeSet::new();
    pids.extend(gateway_pid_candidates(runtime_dir));
    pids.extend(gateway_token_lock_pid_candidates(
        gateway_lock_dir,
        runtime_root,
    ));
    pids.into_iter().collect()
}

fn gateway_runtime_lock_active(runtime_dir: &Path) -> bool {
    let lock_path = gateway_lock_path(runtime_dir);
    if !lock_path.exists() {
        return false;
    }
    let file = match OpenOptions::new().read(true).write(true).open(&lock_path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return false,
        Err(_) => return true,
    };
    match file.try_lock_exclusive() {
        Ok(()) => {
            let _ = file.unlock();
            false
        }
        Err(_) => true,
    }
}

pub fn cleanup_stale_gateway_runtime_files(runtime_dir: &Path) -> usize {
    if !runtime_dir.exists() {
        return 0;
    }
    if !gateway_pid_candidates(runtime_dir).is_empty() || gateway_runtime_lock_active(runtime_dir) {
        return 0;
    }

    let mut removed = 0;
    for path in [
        gateway_pid_path(runtime_dir),
        gateway_lock_path(runtime_dir),
    ] {
        match fs::remove_file(&path) {
            Ok(()) => removed += 1,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {}
        }
    }
    removed
}

fn wait_for_child_exit(child: &mut Child, timeout: Duration) -> Option<Option<i32>> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status.code()),
            Ok(None) => thread::sleep(Duration::from_millis(100)),
            Err(_) => return Some(None),
        }
    }
    None
}

fn wait_for_gateway_runtime_to_settle(
    runtime_dir: &Path,
    gateway_lock_dir: &Path,
    runtime_root: &Path,
    timeout: Duration,
) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        let _ = cleanup_stale_gateway_runtime_files(runtime_dir);
        if managed_gateway_pid_candidates(runtime_dir, gateway_lock_dir, runtime_root).is_empty()
            && !gateway_runtime_lock_active(runtime_dir)
        {
            return true;
        }
        thread::sleep(Duration::from_millis(200));
    }
    false
}

fn apply_managed_gateway_env(
    cmd: &mut Command,
    hermes_home: &str,
    gateway_runtime_dir: &Path,
    gateway_lock_dir: &Path,
) {
    // User .env first; the explicit desktop wiring below must win.
    crate::env_file::inject_env_file(cmd, hermes_home, "gateway helper");
    cmd.env("HERMES_HOME", hermes_home)
        .env("HERMES_GATEWAY_RUNTIME_DIR", gateway_runtime_dir)
        .env("HERMES_GATEWAY_LOCK_DIR", gateway_lock_dir)
        .env("HERMES_DESKTOP_MANAGED", "1")
        .env("HERMES_DESKTOP", "1")
        .env("HERMES_GATEWAY_DETACHED", "1")
        .env("HERMES_NONINTERACTIVE", "1")
        .env("PYTHONUNBUFFERED", "1")
        // Prepend the bundled node bin dir (P-032) so gateway-spawned
        // node-based MCP stdio servers resolve node/npx without a host install.
        .env(
            "PATH",
            crate::process::runtime::prepend_bundled_node_to_path(
                crate::path_resolver::effective_path_os(),
            ),
        );
    if let Some(node) = crate::process::runtime::current_node_binary() {
        cmd.env("HERMES_NODE", node);
    }
}

/// `hermes gateway <verb>` as `hermes_home`, with the app's gateway wiring,
/// in its own process group and without a console window.
fn gateway_helper_command(
    record: &RuntimeInstallRecord,
    verb: &str,
    hermes_home: &str,
    gateway_runtime_dir: &Path,
    gateway_lock_dir: &Path,
) -> Command {
    let mut cmd = Command::new(&record.executable_path);
    cmd.args(["gateway", verb])
        .current_dir(&record.path)
        .stdin(Stdio::null());
    apply_managed_gateway_env(&mut cmd, hermes_home, gateway_runtime_dir, gateway_lock_dir);

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    cmd
}

fn spawn_gateway_stop_helper(
    record: &RuntimeInstallRecord,
    hermes_home: &str,
    gateway_runtime_dir: &Path,
    gateway_lock_dir: &Path,
) -> Result<Child, String> {
    gateway_helper_command(
        record,
        "stop",
        hermes_home,
        gateway_runtime_dir,
        gateway_lock_dir,
    )
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .spawn()
    .map_err(|err| format!("无法启动 Gateway stop helper：{err}"))
}

/// `gateway start` on a parked profile follows the root gateway's answer for
/// up to 30 s (the kernel's `SETTLE_SECONDS`).
const UNPARK_TIMEOUT: Duration = Duration::from_secs(45);

/// `hermes gateway start` as the parked named profile at `hermes_home`: the
/// kernel removes the park record and has the running root gateway serve the
/// profile again. Blocking; the error is for the user.
pub fn unpark_profile(hermes_home: &str) -> Result<(), String> {
    use std::io::Read;

    let record = crate::process::runtime::read_current_record()
        .ok_or_else(|| "内置内核没有安装，无法启动群聊服务。".to_string())?;
    let gateway_runtime_dir = crate::process::runtime::gateway_runtime_dir();
    let gateway_lock_dir = crate::process::runtime::gateway_lock_dir();
    let mut child = gateway_helper_command(
        &record,
        "start",
        hermes_home,
        &gateway_runtime_dir,
        &gateway_lock_dir,
    )
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|err| format!("没能恢复当前档案的群聊服务：{err}"))?;
    let Some(code) = wait_for_child_exit(&mut child, UNPARK_TIMEOUT) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("恢复当前档案的群聊服务超时，请稍后再试。".to_string());
    };
    let mut output = String::new();
    if let Some(mut out) = child.stdout.take() {
        let _ = out.read_to_string(&mut output);
    }
    if let Some(mut err) = child.stderr.take() {
        let _ = err.read_to_string(&mut output);
    }
    log::info!(
        "gateway start as {hermes_home} exited with {code:?}: {}",
        output.trim()
    );
    if code == Some(0) {
        return Ok(());
    }
    let last = output
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or("内核没有说明原因");
    Err(format!("没能恢复当前档案的群聊服务：{last}"))
}

#[cfg(unix)]
pub(crate) fn terminate_pid_until(pid: u32, force: bool, _deadline: Instant) {
    let Some(pid) = positive_pid(pid) else {
        return;
    };
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    let _ = unsafe { libc::kill(pid, signal) };
}

#[cfg(windows)]
pub(crate) fn terminate_pid_until(pid: u32, force: bool, deadline: Instant) {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return;
    }
    let pid_arg = pid.to_string();
    let mut args = vec!["/PID", pid_arg.as_str(), "/T"];
    if force {
        args.push("/F");
    }
    let Ok(mut child) = Command::new("taskkill")
        .hide_console_window()
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    let wait = remaining.min(Duration::from_millis(800));
    if !crate::process::dashboard::wait_for_child_exit(&mut child, wait) {
        let _ = child.kill();
        let _ = child.try_wait();
    }
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn terminate_pid_until(_pid: u32, _force: bool, _deadline: Instant) {}

pub(crate) fn terminate_pid(pid: u32, force: bool) {
    terminate_pid_until(pid, force, Instant::now() + Duration::from_secs(2));
}

fn wait_for_pid_exit(pid: u32, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while pid_is_running(pid) {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    true
}

pub fn preflight_managed_gateway_restart(
    record: &RuntimeInstallRecord,
    hermes_home: &str,
    gateway_runtime_dir: &Path,
    gateway_lock_dir: &Path,
) -> Result<ManagedGatewayPreflightReport, String> {
    fs::create_dir_all(gateway_runtime_dir)
        .map_err(|err| format!("无法创建 Gateway runtime 目录：{err}"))?;
    fs::create_dir_all(gateway_lock_dir)
        .map_err(|err| format!("无法创建 Gateway lock 目录：{err}"))?;

    let mut report = ManagedGatewayPreflightReport::default();
    let runtime_root = crate::process::runtime::runtime_root();
    // Never directly unlink shared `HERMES_GATEWAY_LOCK_DIR/*.lock` files from
    // Rust: Core's `.mutex`-serialized `acquire_scoped_lock` owns stale shared
    // lock recovery so concurrent external gateways cannot lose a freshly
    // recreated lock (#8).
    let runtime_files_exist = gateway_pid_path(gateway_runtime_dir).exists()
        || gateway_lock_path(gateway_runtime_dir).exists();
    // v1 kernels run one gateway, from the root, for every profile. Run as a
    // named profile with no gateway of its own, `gateway stop` does not stop
    // it but parks the profile (the root gateway then stops serving it until
    // `gateway start`; see gateway_watchdog), so the stop runs as the root.
    let root = crate::gateway_watchdog::gateway_home();
    if cfg!(windows) {
        // Ask before running `gateway stop`: that refuses while a turn or a
        // kanban task is running, and what follows it here ends a Windows
        // process outright.
        let own = crate::gateway_watchdog::app_gateway_pids(hermes_home);
        let home = crate::gateway_watchdog::stop_home_for(hermes_home, &root, !own.is_empty());
        let targets: Vec<Target> = crate::gateway_watchdog::app_gateway_pids(home)
            .into_iter()
            .map(|pid| Target {
                home: home.to_string(),
                pid,
            })
            .collect();
        for one in stop_gateways(
            &targets,
            crate::gateway_watchdog::GATEWAY_REPLACE_WAIT,
            &|| {},
        ) {
            crate::gateway_watchdog::record_gateway_stop("before a kernel start", &one);
            report.stop_attempted = true;
            if !one.graceful {
                report.force_killed_pids.push(one.pid);
            }
        }
    }
    let own_gateways = crate::gateway_watchdog::app_gateway_pids(hermes_home);
    let stop_home =
        crate::gateway_watchdog::stop_home_for(hermes_home, &root, !own_gateways.is_empty());
    // v1 kernels record the gateway in `HERMES_HOME/gateway.pid`, not in the
    // runtime dir above; one started for this app is ours to stop too.
    let app_gateways = if stop_home == hermes_home {
        own_gateways
    } else {
        crate::gateway_watchdog::app_gateway_pids(stop_home)
    };

    if runtime_files_exist
        || !app_gateways.is_empty()
        || !managed_gateway_pid_candidates(gateway_runtime_dir, gateway_lock_dir, &runtime_root)
            .is_empty()
        || gateway_runtime_lock_active(gateway_runtime_dir)
    {
        report.stop_attempted = true;
        match spawn_gateway_stop_helper(record, stop_home, gateway_runtime_dir, gateway_lock_dir) {
            Ok(mut child) => match wait_for_child_exit(&mut child, GATEWAY_STOP_HELPER_TIMEOUT) {
                Some(code) => report.stop_exit_code = code,
                None => {
                    report.stop_timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                }
            },
            Err(err) => {
                log::warn!("{}", err);
            }
        }
        let _ = wait_for_gateway_runtime_to_settle(
            gateway_runtime_dir,
            gateway_lock_dir,
            &runtime_root,
            GATEWAY_SETTLE_TIMEOUT,
        );
    }

    report.stale_files_removed += cleanup_stale_gateway_runtime_files(gateway_runtime_dir);

    let remaining =
        managed_gateway_pid_candidates(gateway_runtime_dir, gateway_lock_dir, &runtime_root);
    if !remaining.is_empty() {
        for pid in &remaining {
            terminate_pid(*pid, false);
        }
        if !wait_for_gateway_runtime_to_settle(
            gateway_runtime_dir,
            gateway_lock_dir,
            &runtime_root,
            GATEWAY_FORCE_SETTLE_TIMEOUT,
        ) {
            for pid in
                managed_gateway_pid_candidates(gateway_runtime_dir, gateway_lock_dir, &runtime_root)
            {
                terminate_pid(pid, true);
                report.force_killed_pids.push(pid);
            }
            let _ = wait_for_gateway_runtime_to_settle(
                gateway_runtime_dir,
                gateway_lock_dir,
                &runtime_root,
                GATEWAY_FORCE_SETTLE_TIMEOUT,
            );
        }
    }

    for pid in crate::gateway_watchdog::app_gateway_pids(hermes_home) {
        // The stop helper did not end it.
        terminate_pid(pid, false);
        if !wait_for_pid_exit(pid, GATEWAY_FORCE_SETTLE_TIMEOUT) {
            terminate_pid(pid, true);
            report.force_killed_pids.push(pid);
            let _ = wait_for_pid_exit(pid, GATEWAY_FORCE_SETTLE_TIMEOUT);
        }
    }

    report.stale_files_removed += cleanup_stale_gateway_runtime_files(gateway_runtime_dir);
    report.remaining_pids =
        managed_gateway_pid_candidates(gateway_runtime_dir, gateway_lock_dir, &runtime_root);
    for pid in crate::gateway_watchdog::app_gateway_pids(hermes_home) {
        if !report.remaining_pids.contains(&pid) {
            report.remaining_pids.push(pid);
        }
    }
    report.lock_active = gateway_runtime_lock_active(gateway_runtime_dir)
        || !gateway_token_lock_pid_candidates(gateway_lock_dir, &runtime_root).is_empty();
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    /// F-02: a gateway the kernel restarted for this app (`gateway restart
    /// --interrupt`) is recorded only in `HERMES_HOME/gateway.pid`; the
    /// preflight before a dashboard spawn must still stop it.
    #[cfg(unix)]
    #[test]
    fn preflight_stops_this_apps_gateway_named_only_by_its_lock() {
        use std::os::unix::process::CommandExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let home = dir.path().join("hermes-home");
        let runtime_dir = dir.path().join("gateway-runtime");
        let lock_dir = dir.path().join("locks");
        fs::create_dir_all(&home).expect("home");
        // Block in the shell itself so stopping its PID cannot orphan a sleep child.
        let mut gateway = Command::new("/bin/sh")
            .stdin(Stdio::piped())
            .args(["-c", "read -r line", "gateway", "restart", "--interrupt"])
            .env("HERMES_HOME", &home)
            .env("HERMES_DESKTOP_MANAGED", "1")
            .process_group(0)
            .spawn()
            .expect("spawn");
        let pid = gateway.id();
        thread::sleep(Duration::from_millis(200));
        // After a stop, `gateway restart` leaves no gateway.pid: only the
        // lock and the state file name the gateway.
        fs::write(
            home.join("gateway.lock"),
            serde_json::json!({"pid": pid, "kind": "hermes-gateway",
                "argv": ["hermes", "gateway", "restart", "--interrupt"]})
            .to_string(),
        )
        .expect("lock file");
        fs::write(
            home.join("gateway_state.json"),
            serde_json::json!({"pid": pid, "gateway_state": "running"}).to_string(),
        )
        .expect("state file");
        let record: RuntimeInstallRecord = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1, "runtimeVersion": "test", "kernelVersion": "test",
            "runtimeFlavor": "test", "runtimeRevision": 0, "platform": "test",
            "arch": "test", "path": "/", "executablePath": "/usr/bin/false",
            "source": "test", "installedAt": "test"
        }))
        .expect("record");

        let report = preflight_managed_gateway_restart(
            &record,
            home.to_str().unwrap(),
            &runtime_dir,
            &lock_dir,
        )
        .expect("preflight");

        let mut exited = false;
        for _ in 0..30 {
            if gateway.try_wait().expect("wait").is_some() {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        if !exited {
            let _ = gateway.kill();
            let _ = gateway.wait();
        }
        assert!(report.stop_attempted);
        assert!(exited, "the app's gateway outlived the preflight");
        assert!(report.remaining_pids.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn kill_only_accepts_positive_representable_pids() {
        for pid in [0, i32::MAX as u32 + 1, u32::MAX] {
            assert_eq!(positive_pid(pid), None);
            assert!(!pid_is_running(pid));
        }
        assert_eq!(positive_pid(1), Some(1));
        assert_eq!(positive_pid(i32::MAX as u32), Some(i32::MAX));
    }

    #[test]
    fn parse_gateway_runtime_record_accepts_plain_pid() {
        assert_eq!(
            parse_gateway_runtime_record("1234").unwrap().pid,
            Some(1234)
        );
    }

    #[test]
    fn parse_gateway_runtime_record_accepts_json_record() {
        let record = parse_gateway_runtime_record(
            r#"{"pid":1234,"kind":"hermes-gateway","argv":["hermes","gateway","run"]}"#,
        )
        .unwrap();
        assert_eq!(record.pid, Some(1234));
        assert!(record_looks_like_gateway(&record));
    }

    #[test]
    fn record_looks_like_gateway_matches_windows_paths() {
        let record = GatewayRuntimeRecord {
            pid: Some(42),
            kind: None,
            argv: vec![
                r"C:\Program Files\Hermes\hermes.exe".to_string(),
                "gateway".to_string(),
                "run".to_string(),
            ],
            hermes_home: None,
            start_time: None,
        };
        assert!(record_looks_like_gateway(&record));
    }

    #[test]
    fn cleanup_stale_gateway_runtime_files_removes_dead_records() {
        let temp = tempfile::tempdir().expect("tempdir");
        let pid_path = gateway_pid_path(temp.path());
        let lock_path = gateway_lock_path(temp.path());
        fs::write(&pid_path, "0").expect("pid");
        fs::write(&lock_path, r#"{"pid":0,"kind":"hermes-gateway"}"#).expect("lock");

        let removed = cleanup_stale_gateway_runtime_files(temp.path());

        assert_eq!(removed, 2);
        assert!(!pid_path.exists());
        assert!(!lock_path.exists());
    }

    #[test]
    fn cleanup_stale_gateway_runtime_files_keeps_active_lock() {
        let temp = tempfile::tempdir().expect("tempdir");
        let lock_path = gateway_lock_path(temp.path());
        fs::write(&lock_path, r#"{"pid":0,"kind":"hermes-gateway"}"#).expect("lock");
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&lock_path)
            .expect("open lock");
        file.lock_exclusive().expect("hold lock");

        let removed = cleanup_stale_gateway_runtime_files(temp.path());

        assert_eq!(removed, 0);
        assert!(lock_path.exists());
        file.unlock().expect("unlock");
    }

    #[test]
    fn process_start_time_conflicts_handles_core_platform_units() {
        let pid = std::process::id();
        assert_eq!(
            normalize_recorded_epoch_seconds(179_841_313_400),
            1_798_413_134
        );
        assert_eq!(
            normalize_recorded_epoch_seconds(1_798_413_134),
            1_798_413_134
        );
        assert_eq!(
            normalize_recorded_epoch_seconds(1_798_413_134_000),
            1_798_413_134
        );

        #[cfg(target_os = "linux")]
        {
            let ticks = linux_proc_start_ticks(pid).expect("linux /proc/<pid>/stat starttime");
            assert!(!process_start_time_conflicts(pid, Some(ticks)));
            assert!(process_start_time_conflicts(
                pid,
                Some(ticks.saturating_add(500))
            ));
        }

        #[cfg(not(target_os = "linux"))]
        {
            use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
            let mut system = System::new();
            let target = Pid::from_u32(pid);
            system.refresh_processes_specifics(
                ProcessesToUpdate::Some(&[target]),
                true,
                ProcessRefreshKind::nothing(),
            );
            let live_secs = system.process(target).expect("self process").start_time();
            assert!(live_secs > 0);
            // Core records epoch centiseconds on macOS/Windows (`round(birth * 100)`).
            assert!(
                !process_start_time_conflicts(pid, Some(live_secs * 100)),
                "same process centiseconds must not conflict"
            );
            assert!(
                process_start_time_conflicts(pid, Some((live_secs.saturating_sub(60)) * 100)),
                "reused PID centiseconds must conflict"
            );
        }
    }

    #[test]
    fn preflight_does_not_unlink_shared_token_lock_files_directly() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = temp.path().join("home");
        let runtime_dir = temp.path().join("gateway-runtime");
        let lock_dir = temp.path().join("token-locks");
        fs::create_dir_all(&home).expect("home");
        fs::create_dir_all(&runtime_dir).expect("runtime_dir");
        fs::create_dir_all(&lock_dir).expect("lock_dir");
        let lock_path = lock_dir.join("weixin.lock");
        fs::write(
            &lock_path,
            serde_json::json!({"pid": 0, "kind": "hermes-gateway",
                "argv": [temp.path().join("versions/old/hermes"), "gateway", "run"]})
            .to_string(),
        )
        .expect("lock");
        let record: RuntimeInstallRecord = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1, "runtimeVersion": "test", "kernelVersion": "test",
            "runtimeFlavor": "test", "runtimeRevision": 0, "platform": "test",
            "arch": "test", "path": "/", "executablePath": "/usr/bin/false",
            "source": "test", "installedAt": "test"
        }))
        .expect("record");

        let report = preflight_managed_gateway_restart(
            &record,
            home.to_str().unwrap(),
            &runtime_dir,
            &lock_dir,
        )
        .expect("preflight");

        // Shared token lock file is preserved for Core's mutex-serialized recovery (#8).
        assert!(lock_path.exists());
        assert!(!report.lock_active);
    }

    #[test]
    fn gateway_token_lock_pid_candidates_rejects_reused_non_gateway_pid() {
        let temp = tempfile::tempdir().expect("tempdir");
        let runtime_root = temp.path().join("runtime");
        fs::create_dir_all(&runtime_root).expect("runtime");
        let lock_dir = temp.path().join("token-locks");
        fs::create_dir_all(&lock_dir).expect("locks");
        // Test runner PID is live, but its real command line is NOT a Hermes gateway (#7).
        let pid = std::process::id();
        fs::write(
            lock_dir.join("weixin.lock"),
            serde_json::json!({"pid": pid, "kind": "hermes-gateway",
                "argv": [runtime_root.join("versions/old/hermes"), "gateway", "run", "--replace"]})
            .to_string(),
        )
        .expect("lock");

        assert!(
            gateway_token_lock_pid_candidates(&lock_dir, &runtime_root).is_empty(),
            "reused non-gateway PID must never be selected for termination"
        );
    }

    #[cfg(unix)]
    #[test]
    fn gateway_token_lock_pid_candidates_accepts_live_managed_gateway_and_enforces_path_boundary() {
        let temp = tempfile::tempdir().expect("tempdir");
        let runtime_root = temp.path().join("runtime");
        let sibling_root = temp.path().join("runtime-other");
        fs::create_dir_all(&runtime_root).expect("runtime");
        fs::create_dir_all(&sibling_root).expect("sibling");
        let lock_dir = temp.path().join("token-locks");
        fs::create_dir_all(&lock_dir).expect("locks");

        let fake_exe = runtime_root.join("versions/old/hermes");
        let mut child = Command::new("/bin/sh")
            .stdin(Stdio::piped())
            .args([
                "-c",
                "read -r line",
                &fake_exe.to_string_lossy(),
                "gateway",
                "run",
                "--replace",
            ])
            .spawn()
            .expect("spawn dummy gateway");
        let pid = child.id();
        // Wait briefly for `/bin/sh` execve to publish its argv to `ps` on macOS.
        for _ in 0..20 {
            if process_command_line(pid)
                .as_deref()
                .is_some_and(|cmd| cmd.contains("gateway"))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        fs::write(
            lock_dir.join("weixin.lock"),
            serde_json::json!({"pid": pid, "kind": "hermes-gateway",
                "argv": [&fake_exe, "gateway", "run", "--replace"]})
            .to_string(),
        )
        .expect("lock");

        let matched = gateway_token_lock_pid_candidates(&lock_dir, &runtime_root);
        // Sibling path sharing a string prefix (`runtime` vs `runtime-other`) must NOT match.
        let sibling_fake = sibling_root.join("versions/old/hermes");
        assert!(!text_contains_path(
            &sibling_fake.to_string_lossy(),
            &runtime_root
        ));
        assert!(text_contains_path(
            &fake_exe.to_string_lossy(),
            &runtime_root
        ));

        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(matched, vec![pid]);
    }

    #[test]
    fn gateway_token_lock_pid_candidates_rejects_unrelated_runtime_path() {
        let temp = tempfile::tempdir().expect("tempdir");
        let runtime_root = temp.path().join("runtime");
        let other_root = temp.path().join("other-runtime");
        fs::create_dir_all(&runtime_root).expect("runtime");
        fs::create_dir_all(&other_root).expect("other");
        let lock_dir = temp.path().join("token-locks");
        fs::create_dir_all(&lock_dir).expect("locks");
        fs::write(
            lock_dir.join("weixin.lock"),
            // Not by hand: a Windows path needs its backslashes escaped.
            serde_json::json!({"pid": std::process::id(), "kind": "hermes-gateway",
                "argv": [other_root.join("versions/old/hermes"), "gateway", "run", "--replace"]})
            .to_string(),
        )
        .expect("lock");

        assert!(gateway_token_lock_pid_candidates(&lock_dir, &runtime_root).is_empty());
    }
}
