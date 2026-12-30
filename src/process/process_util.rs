//! Process birth fingerprints use gateway.status units. The OS image, not argv,
//! authorizes destructive fallback. A virtualenv interpreter outside the root
//! can still cooperate via its authenticated control socket.
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::error::AppError;
#[cfg(windows)]
use crate::win_console::HideConsoleWindow;
use std::fs;
#[cfg(windows)]
use std::process::{Child, Command, Stdio};

// Serialize the final spawn decision with UI teardown. A detached process
// already started is never registered for cleanup on desktop exit.
static EXITING: std::sync::Mutex<bool> = std::sync::Mutex::new(false);

pub(crate) fn spawn_gate() -> std::sync::MutexGuard<'static, bool> {
    EXITING.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn mark_app_exiting() {
    *spawn_gate() = true;
}

pub(crate) fn app_exiting() -> bool {
    *spawn_gate()
}

#[cfg(test)]
pub(crate) fn reset_app_exiting_for_tests() {
    *spawn_gate() = false;
}

pub(crate) fn app_exiting_error() -> AppError {
    AppError::DashboardStartup("应用正在退出，未启动内核服务".to_string())
}

/// The same directory, however it is spelled (symlinks, trailing separator).
pub(crate) fn same_path(left: &str, right: &str) -> bool {
    let left = fs::canonicalize(left).unwrap_or_else(|_| PathBuf::from(left));
    let right = fs::canonicalize(right).unwrap_or_else(|_| PathBuf::from(right));
    left == right
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Peer {
    pub pid: u32,
    pub start_time: u64,
    pub executable_path: PathBuf,
}

impl Peer {
    pub fn read(pid: u32) -> Option<Self> {
        if pid <= 1 || i32::try_from(pid).is_err() {
            return None;
        }
        let start_time = birth(pid)?;
        let executable_path = image_path(pid)?.canonicalize().ok()?;
        (start_time != 0 && birth(pid)? == start_time).then_some(Self {
            pid,
            start_time,
            executable_path,
        })
    }

    /// Python's psutil rounds a floating-point epoch to centiseconds on
    /// Windows. Keep Linux /proc ticks and macOS process births exact.
    pub fn matches_start_time(&self, recorded: u64) -> bool {
        self.start_time.abs_diff(recorded) <= u64::from(cfg!(windows))
    }

    pub fn verify(&self) -> bool {
        Self::read(self.pid).is_some_and(|live| {
            self.matches_start_time(live.start_time) && live.executable_path == self.executable_path
        })
    }

    pub fn exited(&self) -> bool {
        if birth(self.pid).is_some_and(|now| !self.matches_start_time(now)) {
            return true;
        }
        #[cfg(unix)]
        {
            pid_has_exited(self.pid)
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::{
                Foundation::{ERROR_INVALID_PARAMETER, STILL_ACTIVE},
                System::Threading::GetExitCodeProcess,
            };
            let Some(handle) = process(self.pid) else {
                // A denied query does not prove the process has gone.
                return std::io::Error::last_os_error().raw_os_error()
                    == Some(ERROR_INVALID_PARAMETER as i32);
            };
            let mut code = 0;
            // SAFETY: the process handle remains borrowed for the query.
            unsafe {
                GetExitCodeProcess(handle.as_raw_handle(), &mut code) != 0
                    && code != STILL_ACTIVE as u32
            }
        }
    }

    pub fn verify_inside(&self, root: &Path) -> Result<(), String> {
        if self.pid == std::process::id()
            || !self
                .executable_path
                .starts_with(root.canonicalize().map_err(|e| e.to_string())?)
            || !self.verify()
        {
            return Err("无法核实托管网关的进程身份，已取消停止操作".into());
        }
        Ok(())
    }

    pub fn wait(&self, budget: Duration) -> bool {
        let until = Instant::now() + budget;
        while !self.exited() {
            if Instant::now() >= until {
                return false;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        true
    }

    #[cfg(unix)]
    pub fn signal(&self, root: &Path, signal: i32) -> Result<(), String> {
        let raw_pid = libc::pid_t::try_from(self.pid).map_err(|e| e.to_string())?;
        if raw_pid <= 1 {
            return Err("拒绝向无效 PID 发送信号".into());
        }
        self.verify_inside(root)?;
        // SAFETY: validated positive pid. Only escalate to the process group
        // if the verified detached gateway is that group's leader.
        unsafe {
            if signal == libc::SIGKILL && libc::getpgid(raw_pid) == raw_pid {
                signal_process_group(self.pid, signal);
            } else if libc::kill(raw_pid, signal) != 0 && !self.exited() {
                return Err(std::io::Error::last_os_error().to_string());
            }
        }
        Ok(())
    }

    pub fn wait_then_escalate(&self, root: &Path, budget: Duration) -> Result<(), String> {
        if self.wait(budget) {
            return Ok(());
        }
        #[cfg(unix)]
        self.signal(root, libc::SIGKILL)?;
        #[cfg(windows)]
        {
            // Keep the process object pinned across the taskkill handoff.
            let _handle = process(self.pid).ok_or("无法锁定托管网关进程")?;
            self.verify_inside(root)?;
            terminate_pid_until(self.pid, true, Instant::now() + Duration::from_secs(2));
        }
        if !self.wait(Duration::from_secs(2)) {
            return Err("未确认托管网关已退出，已取消更改".into());
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn birth(pid: u32) -> Option<u64> {
    // Field 22. comm may include whitespace, closing parentheses and invalid UTF-8.
    let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
    let suffix = stat.rsplit(|b| *b == b')').next()?;
    std::str::from_utf8(suffix)
        .ok()?
        .split_ascii_whitespace()
        .nth(19)?
        .parse()
        .ok()
}

#[cfg(target_os = "linux")]
fn image_path(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(target_os = "macos")]
fn birth(pid: u32) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: assume initialization only after a full BSD info record.
    let info = unsafe {
        if libc::proc_pidinfo(
            pid.try_into().ok()?,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        ) != size
        {
            return None;
        }
        info.assume_init()
    };
    Some(
        ((info.pbi_start_tvsec as f64 + info.pbi_start_tvusec as f64 / 1e6) * 100.)
            .round_ties_even() as u64,
    )
}

#[cfg(target_os = "macos")]
fn image_path(pid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut path = [0u8; 4096];
    // SAFETY: proc_pidpath writes at most the supplied buffer length.
    let n = unsafe {
        libc::proc_pidpath(
            pid.try_into().ok()?,
            path.as_mut_ptr().cast(),
            path.len() as u32,
        )
    };
    (n > 0).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&path[..n as usize])))
}

#[cfg(windows)]
fn process(pid: u32) -> Option<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: transfer exactly one non-null handle into OwnedHandle.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        (!h.is_null()).then(|| OwnedHandle::from_raw_handle(h))
    }
}

#[cfg(windows)]
fn birth(pid: u32) -> Option<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{Foundation::FILETIME, System::Threading::GetProcessTimes};
    let (mut start, mut end, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    let handle = process(pid)?;
    // SAFETY: all out-pointers are initialized and the borrowed handle is live.
    if unsafe {
        GetProcessTimes(
            handle.as_raw_handle(),
            &mut start,
            &mut end,
            &mut kernel,
            &mut user,
        )
    } == 0
    {
        return None;
    }
    let ticks = (u64::from(start.dwHighDateTime) << 32) | u64::from(start.dwLowDateTime);
    let epoch_seconds = ticks.checked_sub(116444736000000000)? as f64 / 10_000_000.;
    Some((epoch_seconds * 100.).round_ties_even() as u64)
}

#[cfg(windows)]
fn image_path(pid: u32) -> Option<PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::System::Threading::QueryFullProcessImageNameW;
    let mut path = vec![0u16; 32768];
    let mut len = path.len() as u32;
    let handle = process(pid)?;
    // SAFETY: buffer contains len writable UTF-16 code units.
    if unsafe { QueryFullProcessImageNameW(handle.as_raw_handle(), 0, path.as_mut_ptr(), &mut len) }
        == 0
    {
        return None;
    }
    Some(std::ffi::OsString::from_wide(&path[..len as usize]).into())
}

/// Convert a `u32` PID into a strictly positive POSIX `pid_t`.
///
/// Rejects `0` and values above `libc::pid_t::MAX` so callers never pass a
/// wrapped negative value (such as `u32::MAX as pid_t == -1`) to `libc::kill`.
#[cfg(unix)]
pub(crate) fn positive_pid(pid: u32) -> Option<libc::pid_t> {
    libc::pid_t::try_from(pid).ok().filter(|&pid| pid > 0)
}

/// PID 1 is a valid probe target, but never a process we may terminate.
#[cfg(unix)]
pub(crate) fn process_kill_target(pid: u32) -> Option<libc::pid_t> {
    positive_pid(pid).filter(|&pid| pid > 1)
}

/// Convert a `u32` process-group leader PID into the negative `pid_t` target
/// for `libc::kill(-pgid, sig)`.
///
/// Rejects `0`, `1` (whose negation `-1` broadcasts to every signalable process
/// in POSIX `kill(2)`), and values above `libc::pid_t::MAX` (whose cast/negation
/// would overflow `-i32::MIN` or wrap positive, e.g. `u32::MAX` → `+1`).
#[cfg(unix)]
pub(crate) fn process_group_kill_target(pid: u32) -> Option<libc::pid_t> {
    process_kill_target(pid).map(|pid| -pid)
}

/// Best-effort PID liveness check.
#[cfg(unix)]
pub fn pid_is_running(pid: u32) -> bool {
    let Some(pid) = positive_pid(pid) else {
        return false;
    };
    let rc = unsafe { libc::kill(pid, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
pub fn pid_is_running(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    use std::os::raw::c_void;

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
    const STILL_ACTIVE: u32 = 259;

    // Use raw extern because windows-sys re-exports vary by feature set.
    extern "system" {
        fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: i32, dwProcessId: u32) -> *mut c_void;
        fn GetExitCodeProcess(hProcess: *mut c_void, lpExitCode: *mut u32) -> i32;
        fn CloseHandle(hObject: *mut c_void) -> i32;
    }

    unsafe {
        let mut handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            handle = OpenProcess(PROCESS_QUERY_INFORMATION, 0, pid);
        }
        if handle.is_null() {
            return false;
        }
        let mut exit_code: u32 = 0;
        let result = GetExitCodeProcess(handle, &mut exit_code);
        CloseHandle(handle);
        if result != 0 {
            exit_code == STILL_ACTIVE
        } else {
            // Could not read exit code; be conservative.
            true
        }
    }
}

#[cfg(not(any(unix, windows)))]
pub fn pid_is_running(_pid: u32) -> bool {
    false
}

#[cfg(windows)]
pub(crate) fn wait_for_child_exit(child: &mut Child, timeout: Duration) -> bool {
    let pid = child.id();
    let start = Instant::now();
    while start.elapsed() < timeout {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => std::thread::sleep(Duration::from_millis(80)),
            Err(_) => return pid_has_exited(pid),
        }
    }
    match child.try_wait() {
        Ok(Some(_)) => true,
        Ok(None) => false,
        Err(_) => pid_has_exited(pid),
    }
}

#[cfg(all(test, unix))]
pub(crate) fn wait_for_pid_exit(pid: u32, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if pid_has_exited(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    pid_has_exited(pid)
}

/// `kill(pid, 0)` still succeeds for an exited child awaiting reaping.
pub(crate) fn pid_has_exited(pid: u32) -> bool {
    !pid_is_running(pid) || pid_is_zombie(pid)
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
    let dir = PathBuf::from(format!("/proc/{pid}"));
    let stat = fs::read(dir.join("stat")).unwrap_or_default();
    let suffix = stat.rsplit(|&b| b == b')').next().unwrap_or_default();
    if !suffix.starts_with(b" Z ") {
        return stat.is_empty() && !pid_is_running(pid);
    }
    // A zombie leader can still have siblings holding gateway.lock.
    let Ok(mut tasks) = fs::read_dir(dir.join("task")) else {
        return !pid_is_running(pid);
    };
    matches!(tasks.next(), Some(Ok(t)) if t.file_name() == pid.to_string().as_str())
        && tasks.next().is_none()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn pid_is_zombie(_pid: u32) -> bool {
    false
}
#[cfg(unix)]
pub(crate) fn signal_process_group(pid: u32, signal: libc::c_int) {
    let Some(pgid) = process_group_kill_target(pid) else {
        return;
    };
    let rc = unsafe { libc::kill(pgid, signal) };
    if rc != 0 {
        log::debug!(
            "Failed to signal gateway process group {} with {}: {}",
            pid,
            signal,
            std::io::Error::last_os_error()
        );
    }
}
#[cfg(unix)]
pub(crate) fn terminate_pid_until(pid: u32, force: bool, _deadline: Instant) {
    let Some(pid) = process_kill_target(pid) else {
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
    if !wait_for_child_exit(&mut child, wait) {
        let _ = child.kill();
        let _ = child.try_wait();
    }
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn terminate_pid_until(_pid: u32, _force: bool, _deadline: Instant) {}
pub(crate) fn utc_timestamp(now: std::time::SystemTime) -> String {
    let secs = now
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (days, rem) = (secs / 86_400, secs % 86_400);
    // Howard Hinnant's civil_from_days.
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// `path` lies inside `dir` (case-insensitively on Windows; the canonical
/// form of `dir` counts too, for symlinked parents such as /var on macOS).
pub(crate) fn path_is_under(path: &str, dir: &Path) -> bool {
    let norm = |text: &str| {
        let text = text.replace('\\', "/");
        let text = text.trim_end_matches('/').to_string();
        if cfg!(windows) {
            text.to_lowercase()
        } else {
            text
        }
    };
    let path = norm(path);
    let mut dirs = vec![norm(&dir.to_string_lossy())];
    if let Ok(canonical) = std::fs::canonicalize(dir) {
        dirs.push(norm(&canonical.to_string_lossy()));
    }
    dirs.iter()
        .filter(|dir| !dir.is_empty())
        .any(|dir| path.starts_with(&format!("{dir}/")))
}
fn environment_var<'a>(environ: &'a [String], name: &str) -> Option<&'a str> {
    environ.iter().find_map(|entry| {
        let (key, value) = entry.split_once('=')?;
        let same = if cfg!(windows) {
            key.eq_ignore_ascii_case(name)
        } else {
            key == name
        };
        same.then_some(value)
    })
}

fn environment_has_home(environ: &[String], hermes_home: &str) -> bool {
    environment_var(environ, "HERMES_HOME").is_some_and(|home| {
        let (a, b) = (Path::new(home), Path::new(hermes_home));
        if cfg!(windows) {
            a.to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .eq_ignore_ascii_case(b.to_string_lossy().trim_end_matches(['\\', '/']))
        } else {
            // The kernel writes a home it starts a gateway for resolved
            // (`HERMES_HOME=str(home.resolve())`), and that gateway's workers
            // keep it: a root reached through a symlink is spelled otherwise.
            a == b || same_path(home, hermes_home)
        }
    })
}

const KANBAN_WORKER_MODULE: &str = "hermes_cli.kanban_worker_client";

/// Reclaim only the remaining managed workers after a committed drain.
pub(crate) fn stop_kanban_workers_until(root: &str, overall_deadline: Instant) {
    let workers = app_kanban_workers(root);
    if workers.is_empty() {
        return;
    }
    for (pid, _) in &workers {
        log::info!("Stopping managed Kanban worker (pid {pid})");
        // A worker has no SIGTERM handler: it ends at once. Windows: outright,
        // as for the gateway, bounded by overall_deadline (#15).
        terminate_pid_until(*pid, cfg!(windows), overall_deadline);
    }
    let deadline = overall_deadline.min(Instant::now() + Duration::from_secs(2));
    let mut left = live_workers(&workers);
    while !left.is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
        left = live_workers(&left);
    }
    // Checked again just before: a pid that was given to another process in
    // the meantime started later than the worker did.
    for (pid, _) in live_workers(&left) {
        terminate_pid_until(pid, true, overall_deadline);
    }
}

/// Of `workers` (pid, start time), the ones still running as that same
/// process: not a zombie, and not a pid another process got since.
fn live_workers(workers: &[(u32, u64)]) -> Vec<(u32, u64)> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};
    let wanted: Vec<Pid> = workers.iter().map(|(pid, _)| Pid::from_u32(*pid)).collect();
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&wanted),
        true,
        ProcessRefreshKind::nothing(),
    );
    workers
        .iter()
        .copied()
        .filter(|(pid, started)| {
            system.process(Pid::from_u32(*pid)).is_some_and(|process| {
                process.status() != ProcessStatus::Zombie && process.start_time() == *started
            })
        })
        .collect()
}

/// The kanban workers (see `is_app_kanban_worker`) of the homes under `root`,
/// as (pid, start time).
fn app_kanban_workers(root: &str) -> Vec<(u32, u64)> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let text = |items: &[std::ffi::OsString]| -> Vec<String> {
        items
            .iter()
            .map(|item| item.to_string_lossy().into_owned())
            .collect()
    };
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always),
    );
    let candidates: Vec<sysinfo::Pid> = system
        .processes()
        .iter()
        .filter(|(pid, process)| {
            pid.as_u32() != std::process::id()
                && process
                    .cmd()
                    .iter()
                    .any(|arg| arg.to_str() == Some(KANBAN_WORKER_MODULE))
        })
        .map(|(pid, _)| *pid)
        .collect();
    if candidates.is_empty() {
        return Vec::new();
    }
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&candidates),
        true,
        ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::Always)
            .with_environ(UpdateKind::Always),
    );
    let runtime_root = crate::process::runtime::runtime_root();
    candidates
        .into_iter()
        .filter_map(|pid| {
            let process = system.process(pid)?;
            is_app_kanban_worker(
                &text(process.cmd()),
                &text(process.environ()),
                root,
                &runtime_root,
            )
            .then(|| (pid.as_u32(), process.start_time()))
        })
        .collect()
}

/// `-m hermes_cli.kanban_worker_client` for `root` or a profile under it, that
/// this app's kernel started: its program is one of the app's runtimes, or its
/// environment carries the app's marker. A worker for a named profile has
/// neither the marker nor most of its environment (the kernel hands it host
/// plumbing only), so the program is what ties it to the app.
fn is_app_kanban_worker(
    cmd: &[String],
    environ: &[String],
    root: &str,
    runtime_root: &Path,
) -> bool {
    let runs_worker = cmd
        .windows(2)
        .any(|pair| pair[0] == "-m" && pair[1] == KANBAN_WORKER_MODULE);
    let apps_runtime = cmd
        .first()
        .is_some_and(|program| path_is_under(program, &runtime_root.join("versions")));
    let ours = environment_has_home(environ, root)
        || environment_var(environ, "HERMES_HOME")
            .is_some_and(|home| path_is_under(home, Path::new(root)));
    runs_worker
        && ours
        && (apps_runtime || environment_var(environ, "HERMES_DESKTOP_MANAGED") == Some("1"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn escalation_requires_a_live_matching_image_and_respects_deadline() {
        use std::os::unix::process::CommandExt;
        let tmp = tempfile::tempdir().unwrap();
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("10")
            .process_group(0)
            .spawn()
            .unwrap();
        let peer = Peer::read(child.id()).unwrap();
        let root = peer.executable_path.parent().unwrap();
        assert!(peer.wait_then_escalate(tmp.path(), Duration::ZERO).is_err());
        assert!(peer.verify());
        let mut wrong = peer.clone();
        wrong.executable_path = tmp.path().join("wrong");
        assert!(wrong
            .wait_then_escalate(tmp.path(), Duration::ZERO)
            .is_err());
        assert!(peer.verify());
        let start = Instant::now();
        peer.wait_then_escalate(root, Duration::from_millis(100))
            .unwrap();
        assert!(start.elapsed() >= Duration::from_millis(100));
        assert!(!child.wait().unwrap().success());
    }

    #[test]
    fn verifies_image_and_birth_and_refuses_reused_pid() {
        for p in [0, 1, u32::MAX] {
            assert!(Peer::read(p).is_none());
        }
        let mut peer = Peer::read(std::process::id()).unwrap();
        assert!(peer.verify());
        assert_eq!(
            peer.executable_path,
            std::env::current_exe().unwrap().canonicalize().unwrap()
        );
        assert_eq!(peer.matches_start_time(peer.start_time + 1), cfg!(windows));
        assert_eq!(peer.matches_start_time(peer.start_time - 1), cfg!(windows));
        peer.start_time += 2;
        assert!(!peer.verify());
        assert!(peer.exited());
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
    #[test]
    fn pid_is_running_consistency_matrix() {
        assert!(!pid_is_running(0)); // PID 0
        assert!(pid_is_running(std::process::id())); // ourselves
        assert!(!pid_is_running(99999999)); // nonexistent
                                            // SYSTEM PID (4) — should not crash
        let _system = pid_is_running(4);
    }

    #[cfg(unix)]
    #[test]
    fn unix_pid_guards_reject_zero_and_out_of_range_pids() {
        for pid in [0, 0x8000_0000, u32::MAX] {
            assert_eq!(positive_pid(pid), None);
            assert_eq!(process_group_kill_target(pid), None);
            assert!(!pid_is_running(pid));
        }

        // PID 1 is a valid positive PID for kill(1, 0), but must not negate to
        // -1 (which broadcasts to every signalable process under POSIX kill(2)).
        assert_eq!(positive_pid(1), Some(1));
        assert_eq!(process_group_kill_target(1), None);

        assert_eq!(positive_pid(2), Some(2));
        assert_eq!(process_group_kill_target(2), Some(-2));
        assert_eq!(positive_pid(i32::MAX as u32), Some(i32::MAX));
        assert_eq!(process_group_kill_target(i32::MAX as u32), Some(-i32::MAX));
    }

    #[cfg(unix)]
    #[test]
    fn destructive_targets_exclude_init_for_individual_and_group_signals() {
        assert_eq!(positive_pid(1), Some(1));
        for pid in [0, 1, i32::MAX as u32 + 1, u32::MAX] {
            assert_eq!(process_kill_target(pid), None);
            assert_eq!(process_group_kill_target(pid), None);
        }
        for pid in [2, i32::MAX] {
            assert_eq!(process_kill_target(pid as u32), Some(pid));
            assert_eq!(process_group_kill_target(pid as u32), Some(-pid));
        }
    }

    /// Review of #804 (L2): the kernel starts a gateway with the home resolved,
    /// and the default profile's workers keep that spelling; a root reached
    /// through a symlink is still theirs.
    #[cfg(unix)]
    #[test]
    fn kanban_worker_with_the_resolved_root_as_its_home_is_this_apps() {
        let dir = tempfile::TempDir::new().unwrap();
        let real = dir.path().join("real-home");
        std::fs::create_dir_all(&real).unwrap();
        let link = dir.path().join("hermes-home");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let resolved = real.canonicalize().unwrap();
        let worker: Vec<String> = ["/usr/bin/python3", "-P", "-m", KANBAN_WORKER_MODULE]
            .map(String::from)
            .to_vec();
        let environ = vec![
            "HERMES_DESKTOP_MANAGED=1".to_string(),
            format!("HERMES_HOME={}", resolved.display()),
        ];
        assert!(is_app_kanban_worker(
            &worker,
            &environ,
            link.to_str().unwrap(),
            Path::new("/nowhere"),
        ));
        // Another directory still is not.
        let other = dir.path().join("other");
        std::fs::create_dir_all(&other).unwrap();
        assert!(!is_app_kanban_worker(
            &worker,
            &environ,
            other.to_str().unwrap(),
            Path::new("/nowhere"),
        ));
    }

    #[test]
    fn kanban_worker_is_this_apps_by_its_runtime_or_the_marker() {
        let runtime_root = Path::new("/rt");
        let root = "/rt/hermes-home";
        let worker = |program: &str| -> Vec<String> {
            [program, "-P", "-m", KANBAN_WORKER_MODULE]
                .map(String::from)
                .to_vec()
        };
        let env = |pairs: &[&str]| -> Vec<String> { pairs.iter().map(|p| p.to_string()).collect() };
        let bundled = worker("/rt/versions/1.0.3-cn.4/hermes/hermes");

        // A named profile's worker: host plumbing only, no marker.
        assert!(is_app_kanban_worker(
            &bundled,
            &env(&["PATH=/usr/bin", "HERMES_HOME=/rt/hermes-home/profiles/kw"]),
            root,
            runtime_root,
        ));
        // The default profile's worker keeps the dashboard's marker.
        assert!(is_app_kanban_worker(
            &worker("/usr/bin/python3"),
            &env(&["HERMES_DESKTOP_MANAGED=1", "HERMES_HOME=/rt/hermes-home"]),
            root,
            runtime_root,
        ));
        // Another install's worker, a home elsewhere, or not a worker at all.
        assert!(!is_app_kanban_worker(
            &worker("/usr/bin/python3"),
            &env(&["HERMES_HOME=/rt/hermes-home/profiles/kw"]),
            root,
            runtime_root,
        ));
        assert!(!is_app_kanban_worker(
            &bundled,
            &env(&["HERMES_DESKTOP_MANAGED=1", "HERMES_HOME=/Users/me/.hermes"]),
            root,
            runtime_root,
        ));
        assert!(!is_app_kanban_worker(
            &bundled,
            &env(&[
                "HERMES_DESKTOP_MANAGED=1",
                "HERMES_HOME=/rt/hermes-home-old/profiles/kw"
            ]),
            root,
            runtime_root,
        ));
        assert!(!is_app_kanban_worker(
            &[
                "/rt/versions/1.0.3-cn.4/hermes/hermes",
                "gateway",
                "run",
                "--quiet",
                "--idle-exit"
            ]
            .map(String::from),
            &env(&["HERMES_DESKTOP_MANAGED=1", "HERMES_HOME=/rt/hermes-home"]),
            root,
            runtime_root,
        ));
        assert!(!is_app_kanban_worker(
            &bundled,
            &env(&["HERMES_DESKTOP_MANAGED=1"]),
            root,
            runtime_root,
        ));
    }

    #[cfg(unix)]
    #[test]
    fn committed_drain_stops_this_apps_kanban_workers_only() {
        use std::os::unix::process::CommandExt;
        let dir = tempfile::TempDir::new().unwrap();
        let root = dir.path().join("hermes-home");
        std::fs::create_dir_all(root.join("profiles").join("kw")).unwrap();
        let spawn = |args: &[&str], home: &Path| {
            std::process::Command::new("/bin/sh")
                .args(["-c", "sleep 30; true"])
                .args(args)
                .env("HERMES_DESKTOP_MANAGED", "1")
                .env("HERMES_HOME", home)
                .process_group(0)
                .spawn()
                .unwrap()
        };
        let worker_args = ["-P", "-m", KANBAN_WORKER_MODULE];
        let mut ours = spawn(&worker_args, &root.join("profiles").join("kw"));
        let mut elsewhere = spawn(&worker_args, &dir.path().join("other-home"));
        let mut not_a_worker = spawn(&["gateway", "run"], &root);
        std::thread::sleep(Duration::from_millis(200));

        stop_kanban_workers_until(
            &root.to_string_lossy(),
            Instant::now() + Duration::from_secs(2),
        );

        let mut stopped = false;
        for _ in 0..30 {
            if ours.try_wait().unwrap().is_some() {
                stopped = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let elsewhere_alive = elsewhere.try_wait().unwrap().is_none();
        let other_alive = not_a_worker.try_wait().unwrap().is_none();
        for child in [&mut ours, &mut elsewhere, &mut not_a_worker] {
            unsafe { libc::killpg(child.id() as i32, libc::SIGKILL) };
            let _ = child.wait();
        }
        assert!(stopped, "the app's kanban worker should be stopped");
        assert!(
            elsewhere_alive,
            "a worker for another home is not the app's"
        );
        assert!(other_alive, "only kanban workers are stopped here");
    }
    #[test]
    fn path_is_under_needs_a_whole_component() {
        assert!(path_is_under(
            "/rt/versions/1.0.3-cn.2/bin/hermes",
            Path::new("/rt/versions/1.0.3-cn.2")
        ));
        assert!(path_is_under(
            "/rt/versions/1.0.3-cn.2/bin/hermes",
            Path::new("/rt/versions/1.0.3-cn.2/")
        ));
        assert!(!path_is_under(
            "/rt/versions/1.0.3-cn.20/bin/hermes",
            Path::new("/rt/versions/1.0.3-cn.2")
        ));
        assert!(!path_is_under(
            "/rt/versions/0.21.0-cn.27/bin/hermes",
            Path::new("/rt/versions/1.0.3-cn.2")
        ));
        assert!(!path_is_under(
            "/rt/versions/1.0.3-cn.2",
            Path::new("/rt/versions/1.0.3-cn.2")
        ));
    }
    #[test]
    fn utc_timestamp_formats_known_instants() {
        let at = |secs| utc_timestamp(std::time::UNIX_EPOCH + Duration::from_secs(secs));
        assert_eq!(at(0), "1970-01-01T00:00:00Z");
        assert_eq!(at(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(at(1_797_163_323), "2026-12-13T12:02:03Z");
    }
}
