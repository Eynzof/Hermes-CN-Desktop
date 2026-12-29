//! Effective-PATH resolution.
//!
//! GUI-launched apps inherit a minimal environment block (launchd on macOS,
//! the login-time snapshot on Windows), so the process PATH usually misses
//! Homebrew, nvm, registry edits made after login, etc. This module computes
//! the PATH a user's terminal would see, caches it, and exposes it to
//! (a) tool probing in `environment.rs` and (b) child-process spawn sites
//! (dashboard / gateway / in-app terminal), which is what makes node/npx/rg
//! visible to the managed runtime and its MCP subprocesses (#190 #196 #197).
//!
//! Deliberately never calls `std::env::set_var` — mutating the process
//! environment after threads exist is undefined behavior territory. Consumers
//! read the cached value and apply it per `Command` via `.env("PATH", ...)`.

use std::collections::HashSet;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, OnceLock, RwLock};
use std::thread;
use std::time::{Duration, Instant};

/// Upper bound for the login-shell PATH probe. Shell startup files normally
/// finish in tens of milliseconds; a hung profile must not stall bootstrap.
pub const SHELL_PROBE_TIMEOUT: Duration = Duration::from_millis(2500);

/// Throttle for non-forced refreshes: the env page auto-refetches every 60s
/// and must not spawn a login shell each time.
const MIN_REFRESH_INTERVAL: Duration = Duration::from_secs(20);

/// Marker printed right before the PATH value so profile noise (echo in
/// .zprofile etc.) cannot corrupt parsing.
#[allow(dead_code)]
const PATH_MARKER: &str = "__HERMES_PATH_MARKER__";

/// Escape hatch: set to "1" to skip the login-shell probe entirely.
#[allow(dead_code)]
const DISABLE_SHELL_PATH_ENV: &str = "HERMES_DESKTOP_DISABLE_SHELL_PATH";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathSource {
    Process,
    LoginShell,
    RegistryMachine,
    RegistryUser,
    WellKnown,
}

#[derive(Debug, Clone)]
pub enum ShellProbeOutcome {
    Ok {
        shell: String,
    },
    Timeout {
        shell: String,
    },
    Failed {
        shell: String,
        error: String,
    },
    Disabled,
    /// Windows: PATH comes from the registry, not a login shell.
    NotApplicable,
}

#[derive(Debug, Clone)]
pub struct EffectivePath {
    pub entries: Vec<(PathBuf, PathSource)>,
    pub probe: ShellProbeOutcome,
    /// Windows: PATHEXT read from the registry (machine hive), if any.
    pub pathext: Option<String>,
    /// Sources whose PATH contained a NUL character. The entries around it
    /// are kept; the environment page names the source so the user can fix it.
    pub nul_sources: Vec<PathSource>,
}

struct CacheState {
    value: Option<Arc<EffectivePath>>,
    resolved_at: Option<Instant>,
}

fn cache() -> &'static RwLock<CacheState> {
    static CACHE: OnceLock<RwLock<CacheState>> = OnceLock::new();
    CACHE.get_or_init(|| {
        RwLock::new(CacheState {
            value: None,
            resolved_at: None,
        })
    })
}

fn applied_to_runtime() -> &'static RwLock<Option<OsString>> {
    static APPLIED: OnceLock<RwLock<Option<OsString>>> = OnceLock::new();
    APPLIED.get_or_init(|| RwLock::new(None))
}

/// Resolve the effective PATH now and update the cache. Blocking for at most
/// `timeout` plus a small epsilon. Non-forced calls within
/// `MIN_REFRESH_INTERVAL` of the last resolution return the cached value.
pub fn refresh_blocking(timeout: Duration, force: bool) -> Arc<EffectivePath> {
    if !force {
        let state = cache().read().expect("path cache poisoned");
        if let (Some(value), Some(at)) = (&state.value, state.resolved_at) {
            if at.elapsed() < MIN_REFRESH_INTERVAL {
                return value.clone();
            }
        }
    }

    let resolved = Arc::new(resolve(timeout));
    let mut state = cache().write().expect("path cache poisoned");
    state.value = Some(resolved.clone());
    state.resolved_at = Some(Instant::now());
    resolved
}

/// Cached snapshot; resolves synchronously on first use.
pub fn snapshot() -> Arc<EffectivePath> {
    if let Some(value) = cache().read().expect("path cache poisoned").value.clone() {
        return value;
    }
    refresh_blocking(SHELL_PROBE_TIMEOUT, true)
}

/// Joined PATH for `cmd.env("PATH", ...)`. Falls back to the process PATH if
/// resolution ever produced nothing.
pub fn effective_path_os() -> OsString {
    join_entries(&snapshot().entries).unwrap_or_else(|| env::var_os("PATH").unwrap_or_default())
}

/// Directories to search when probing for tools.
pub fn effective_entries() -> Vec<PathBuf> {
    let snap = snapshot();
    if !snap.entries.is_empty() {
        return snap.entries.iter().map(|(p, _)| p.clone()).collect();
    }
    env::var_os("PATH")
        .map(|p| env::split_paths(&p).collect())
        .unwrap_or_default()
}

/// Windows PATHEXT from the registry, if resolved. Callers fall back to the
/// process env / built-in default themselves.
pub fn effective_pathext() -> Option<String> {
    snapshot().pathext.clone()
}

/// Record the PATH actually handed to the managed gateway at spawn time.
pub fn mark_applied_to_runtime(applied: &OsStr) {
    *applied_to_runtime().write().expect("applied path poisoned") = Some(applied.to_os_string());
}

/// True when the current effective PATH differs from what the running
/// gateway was spawned with — the env page uses this to recommend a
/// runtime restart.
pub fn runtime_path_stale() -> bool {
    let guard = applied_to_runtime().read().expect("applied path poisoned");
    let Some(applied) = guard.as_ref() else {
        return false;
    };
    *applied != effective_path_os()
}

fn join_entries(entries: &[(PathBuf, PathSource)]) -> Option<OsString> {
    if entries.is_empty() {
        return None;
    }
    env::join_paths(entries.iter().map(|(p, _)| p.clone())).ok()
}

fn process_path_entries() -> Vec<PathBuf> {
    env::var_os("PATH")
        .map(|p| env::split_paths(&p).collect())
        .unwrap_or_default()
}

#[cfg(not(target_os = "windows"))]
fn resolve(timeout: Duration) -> EffectivePath {
    let disabled = env::var(DISABLE_SHELL_PATH_ENV).is_ok_and(|v| v == "1");
    let (primary, probe) = if disabled {
        (Vec::new(), ShellProbeOutcome::Disabled)
    } else {
        let shell = login_shell();
        match probe_login_shell_path(&shell, timeout) {
            Ok(raw) => {
                let entries = env::split_paths(&raw)
                    .map(|p| (p, PathSource::LoginShell))
                    .collect();
                (entries, ShellProbeOutcome::Ok { shell })
            }
            Err(RunError::Timeout) => (Vec::new(), ShellProbeOutcome::Timeout { shell }),
            Err(RunError::Failed(error)) => {
                (Vec::new(), ShellProbeOutcome::Failed { shell, error })
            }
            Err(RunError::Unfinished(_)) => (Vec::new(), ShellProbeOutcome::Timeout { shell }),
        }
    };

    let well_known = dirs::home_dir()
        .map(|home| well_known_unix_dirs(&home))
        .unwrap_or_default();

    let process = process_path_entries();
    let nul_sources = nul_sources(&primary, &process);
    EffectivePath {
        entries: merge_path_entries(primary, process, well_known, false),
        probe,
        pathext: None,
        nul_sources,
    }
}

#[cfg(target_os = "windows")]
fn resolve(_timeout: Duration) -> EffectivePath {
    let registry = read_registry_environment();
    let lookup = |name: &str| env::var(name).ok();
    let machine = registry
        .machine_path
        .as_deref()
        .map(|v| expand_windows_placeholders(v, &lookup));
    let user = registry
        .user_path
        .as_deref()
        .map(|v| expand_windows_placeholders(v, &lookup));
    let primary = merge_windows_paths(machine.as_deref(), user.as_deref());

    let process = process_path_entries();
    let nul_sources = nul_sources(&primary, &process);
    EffectivePath {
        entries: merge_path_entries(primary, process, Vec::new(), true),
        probe: ShellProbeOutcome::NotApplicable,
        // A NUL here only separates extensions; it must not hide the rest.
        pathext: registry.machine_pathext.map(|v| v.replace('\0', ";")),
        nul_sources,
    }
}

#[cfg(not(target_os = "windows"))]
fn login_shell() -> String {
    if let Ok(shell) = env::var("SHELL") {
        let trimmed = shell.trim();
        if !trimmed.is_empty() && Path::new(trimmed).is_file() {
            return trimmed.to_string();
        }
    }
    if cfg!(target_os = "macos") {
        "/bin/zsh".to_string()
    } else {
        "/bin/sh".to_string()
    }
}

#[cfg(not(target_os = "windows"))]
fn probe_login_shell_path(shell: &str, timeout: Duration) -> Result<String, RunError> {
    let (program, args) = login_shell_invocation(shell);
    let mut cmd = Command::new(program);
    cmd.args(args);
    let output = match run_with_timeout(cmd, timeout) {
        Ok(output) => output,
        // The shell finished, but something it started still holds the pipe.
        // A complete PATH line is as good as a clean EOF.
        Err(RunError::Unfinished(output)) => {
            return complete_login_shell_path(&output).ok_or(RunError::Timeout);
        }
        Err(err) => return Err(err),
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(RunError::Failed(format!(
            "exit {}: {}",
            output.status,
            stderr.trim()
        )));
    }
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    parse_login_shell_path_output(&stdout)
        .ok_or_else(|| RunError::Failed("empty PATH output".to_string()))
}

/// The PATH from a probe whose output did not reach EOF: only when the shell
/// exited successfully and the marker's line is complete (ends in a newline;
/// `printenv` prints one).
#[cfg(any(unix, test))]
fn complete_login_shell_path(output: &std::process::Output) -> Option<String> {
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let after = &stdout[stdout.rfind(PATH_MARKER)? + PATH_MARKER.len()..];
    if !after.contains('\n') {
        return None;
    }
    parse_login_shell_path_output(&stdout)
}

/// Login shell, non-interactive: `-l -c`. Never `-i` — interactive shells can
/// block on prompts (powerlevel10k instant prompt, mesg, ...). `printenv`
/// reads the exported variable through an external binary, which sidesteps
/// fish's list-typed `$PATH` expansion.
#[allow(dead_code)]
fn login_shell_invocation(shell: &str) -> (String, Vec<String>) {
    (
        shell.to_string(),
        vec![
            "-l".to_string(),
            "-c".to_string(),
            format!("printf \"%s\" \"{PATH_MARKER}\"; printenv PATH"),
        ],
    )
}

/// Extract the PATH from the probe stdout: everything on the marker's line
/// after its LAST occurrence (profile noise printed before the command runs
/// is discarded; the marker itself is printed without a trailing newline).
#[allow(dead_code)]
fn parse_login_shell_path_output(stdout: &str) -> Option<String> {
    let idx = stdout.rfind(PATH_MARKER)?;
    let after = &stdout[idx + PATH_MARKER.len()..];
    let line = after.lines().next()?.trim();
    if line.is_empty() {
        None
    } else {
        Some(line.to_string())
    }
}

#[derive(Debug)]
#[allow(dead_code)]
enum RunError {
    Timeout,
    Failed(String),
    /// The command exited, but its output did not reach EOF by the deadline
    /// (a descendant outside its process group still holds a pipe). Carries
    /// what was read so far.
    Unfinished(std::process::Output),
}

/// Run a command with stdin detached; nothing here waits past the deadline.
/// Output is read on background threads: a process the shell's profile
/// started in the background can keep the pipes open after the shell exits,
/// and reading to EOF would then wait for it. The command gets its own session
/// (so its own process group, and no controlling terminal: a profile touching
/// `/dev/tty` gets an error instead of stopping on SIGTTIN/SIGTTOU when the app
/// runs from a terminal). At the deadline that group is killed, which takes
/// such descendants with it. One that left the group (its own `setsid`) keeps
/// its reader thread blocked until it closes the pipe: at most two threads per
/// probe, and only when a profile leaves such a process behind.
#[allow(dead_code)]
fn run_with_timeout(mut cmd: Command, timeout: Duration) -> Result<std::process::Output, RunError> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: setsid is async-signal-safe and touches no Rust state.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    let mut child = cmd.spawn().map_err(|e| RunError::Failed(e.to_string()))?;
    let pid = child.id();
    let deadline = Instant::now() + timeout;
    let stdout = PipeCapture::start(child.stdout.take());
    let stderr = PipeCapture::start(child.stderr.take());

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_process_group(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(RunError::Timeout);
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(e) => {
                kill_process_group(pid);
                let _ = child.kill();
                let _ = child.wait();
                return Err(RunError::Failed(e.to_string()));
            }
        }
    };

    let mut finished = stdout.wait_until(deadline) && stderr.wait_until(deadline);
    if !finished {
        // The shell is done; whatever still holds its pipes is a leftover.
        kill_process_group(pid);
        let grace = Instant::now() + Duration::from_millis(500);
        finished = stdout.wait_until(grace) && stderr.wait_until(grace);
    }
    let output = std::process::Output {
        status,
        stdout: stdout.snapshot(),
        stderr: stderr.snapshot(),
    };
    if finished {
        Ok(output)
    } else {
        Err(RunError::Unfinished(output))
    }
}

/// A pipe read to EOF on a background thread, its bytes visible as they come.
struct PipeCapture {
    buf: Arc<std::sync::Mutex<Vec<u8>>>,
    done: mpsc::Receiver<()>,
    finished: std::cell::Cell<bool>,
}

#[allow(dead_code)]
impl PipeCapture {
    fn start<R>(pipe: Option<R>) -> Self
    where
        R: std::io::Read + Send + 'static,
    {
        let buf = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (tx, done) = mpsc::channel();
        let sink = Arc::clone(&buf);
        thread::spawn(move || {
            if let Some(mut pipe) = pipe {
                let mut chunk = [0u8; 4096];
                loop {
                    match pipe.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => sink
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .extend_from_slice(&chunk[..n]),
                    }
                }
            }
            let _ = tx.send(());
        });
        Self {
            buf,
            done,
            finished: std::cell::Cell::new(false),
        }
    }

    /// Whether the pipe reached EOF by `deadline`.
    fn wait_until(&self, deadline: Instant) -> bool {
        if !self.finished.get() {
            let wait = deadline.saturating_duration_since(Instant::now());
            self.finished.set(self.done.recv_timeout(wait).is_ok());
        }
        self.finished.get()
    }

    fn snapshot(&self) -> Vec<u8> {
        self.buf.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

#[cfg(unix)]
#[allow(dead_code)]
fn kill_process_group(pid: u32) {
    let Some(pgid) = crate::process::process_util::process_group_kill_target(pid) else {
        return;
    };
    unsafe {
        libc::kill(pgid, libc::SIGKILL);
    }
}

#[cfg(not(unix))]
#[allow(dead_code)]
fn kill_process_group(_pid: u32) {}

/// The PATH sources holding a NUL character, each listed once.
fn nul_sources(primary: &[(PathBuf, PathSource)], process: &[PathBuf]) -> Vec<PathSource> {
    let mut out: Vec<PathSource> = Vec::new();
    let process = process.iter().map(|path| (path, PathSource::Process));
    for (path, source) in primary
        .iter()
        .map(|(path, source)| (path, *source))
        .chain(process)
    {
        if path.to_string_lossy().contains('\0') && !out.contains(&source) {
            log::warn!("PATH from {source:?} contains a NUL character; splitting the entry there");
            out.push(source);
        }
    }
    out
}

/// Split a PATH entry at NUL characters. Windows lets a registry string carry
/// one in the middle (a program wrote the value with its terminator and then
/// something was appended), and `winreg` only trims trailing ones. `Command`
/// refuses to spawn with a NUL in any environment value, so a single such
/// entry used to stop the kernel from starting at all.
fn split_at_nul(path: PathBuf) -> Vec<PathBuf> {
    let text = path.to_string_lossy();
    if !text.contains('\0') {
        return vec![path];
    }
    text.split('\0')
        .map(|piece| piece.trim().trim_matches('"'))
        .filter(|piece| !piece.is_empty())
        .map(PathBuf::from)
        .collect()
}

/// Merge PATH entry lists, deduping while keeping the first occurrence.
/// Order: `primary` (login shell / registry — matches what the user's
/// terminal resolves), then process-PATH extras, then existing well-known
/// dirs as a safety net. The desktop never resolves `hermes` from PATH and
/// the in-app terminal prepends its shim dir explicitly, so demoting the
/// process PATH cannot re-enable a global hermes install.
fn merge_path_entries(
    primary: Vec<(PathBuf, PathSource)>,
    process: Vec<PathBuf>,
    well_known: Vec<PathBuf>,
    case_insensitive: bool,
) -> Vec<(PathBuf, PathSource)> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<(PathBuf, PathSource)> = Vec::new();
    let mut push = |path: PathBuf, source: PathSource, out: &mut Vec<(PathBuf, PathSource)>| {
        // Drop relative / empty entries before they reach a spawned child. A
        // `.` or `./bin` inherited from a user's shell profile would resolve
        // node/npx/rg against the desktop's GUI-launched working directory
        // instead of a trusted install dir — a hijack vector once that PATH is
        // injected into the dashboard / gateway / MCP subprocess tree.
        if !path.is_absolute() {
            return;
        }
        let key = dedupe_key(&path, case_insensitive);
        if key.is_empty() || !seen.insert(key) {
            return;
        }
        out.push((path, source));
    };
    for (path, source) in primary {
        for path in split_at_nul(path) {
            push(path, source, &mut out);
        }
    }
    for path in process {
        for path in split_at_nul(path) {
            push(path, PathSource::Process, &mut out);
        }
    }
    for path in well_known {
        push(path, PathSource::WellKnown, &mut out);
    }
    out
}

fn dedupe_key(path: &Path, case_insensitive: bool) -> String {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim().trim_end_matches(['/', '\\']);
    // Keep filesystem roots ("/", "C:\") that trimming would erase.
    let kept = if trimmed.is_empty() {
        raw.trim()
    } else {
        trimmed
    };
    if case_insensitive {
        kept.to_lowercase()
    } else {
        kept.to_string()
    }
}

/// Common install locations GUI processes routinely miss. Only existing
/// directories are returned. `home` is injected for testability.
#[allow(dead_code)]
fn well_known_unix_dirs(home: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        home.join(".local").join("bin"),
        home.join(".cargo").join("bin"),
        home.join(".volta").join("bin"),
        home.join(".bun").join("bin"),
    ];
    if let Some(nvm_bin) = nvm_current_bin(&home.join(".nvm")) {
        candidates.push(nvm_bin);
    }
    candidates.into_iter().filter(|d| d.is_dir()).collect()
}

/// Resolve nvm's active node bin dir: the `alias/default` target when it
/// exists, otherwise the highest installed version.
#[allow(dead_code)]
fn nvm_current_bin(nvm_dir: &Path) -> Option<PathBuf> {
    let versions = nvm_dir.join("versions").join("node");
    if let Ok(alias) = fs::read_to_string(nvm_dir.join("alias").join("default")) {
        let alias = alias.trim();
        if !alias.is_empty() {
            let direct = versions.join(alias).join("bin");
            if direct.is_dir() {
                return Some(direct);
            }
            let want = alias.trim_start_matches('v');
            if let Some(found) = best_version_bin(&versions, Some(want)) {
                return Some(found);
            }
        }
    }
    best_version_bin(&versions, None)
}

#[allow(dead_code)]
fn best_version_bin(versions: &Path, prefix: Option<&str>) -> Option<PathBuf> {
    let mut best: Option<(Vec<u64>, PathBuf)> = None;
    for entry in fs::read_dir(versions).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let normalized = name.trim_start_matches('v');
        if let Some(prefix) = prefix {
            if !normalized.starts_with(prefix) {
                continue;
            }
        }
        let Some(parsed) = parse_version(normalized) else {
            continue;
        };
        let bin = entry.path().join("bin");
        if !bin.is_dir() {
            continue;
        }
        if best.as_ref().is_none_or(|(v, _)| parsed > *v) {
            best = Some((parsed, bin));
        }
    }
    best.map(|(_, bin)| bin)
}

#[allow(dead_code)]
fn parse_version(value: &str) -> Option<Vec<u64>> {
    let parts: Vec<u64> = value
        .split('.')
        .map(|part| part.parse::<u64>())
        .collect::<Result<_, _>>()
        .ok()?;
    if parts.is_empty() {
        None
    } else {
        Some(parts)
    }
}

/// Expand `%VAR%` placeholders the way REG_EXPAND_SZ values are expanded.
/// Unknown variables are kept literally; `%%` collapses to `%`. Pure and
/// cfg-free so it is testable on any OS.
#[allow(dead_code)]
fn expand_windows_placeholders(value: &str, lookup: &dyn Fn(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let name = &after[..end];
                if name.is_empty() {
                    out.push('%');
                } else if let Some(resolved) = lookup(name) {
                    out.push_str(&resolved);
                } else {
                    out.push('%');
                    out.push_str(name);
                    out.push('%');
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Merge Windows registry PATH sources in OS semantics order: machine, then
/// user. Process-only extras are appended by the caller through
/// `merge_path_entries`. Pure and cfg-free for tests.
#[allow(dead_code)]
fn merge_windows_paths(machine: Option<&str>, user: Option<&str>) -> Vec<(PathBuf, PathSource)> {
    let mut out = Vec::new();
    for (value, source) in [
        (machine, PathSource::RegistryMachine),
        (user, PathSource::RegistryUser),
    ] {
        let Some(value) = value else { continue };
        for piece in value.split(';') {
            let trimmed = piece.trim().trim_matches('"');
            if !trimmed.is_empty() {
                out.push((PathBuf::from(trimmed), source));
            }
        }
    }
    out
}

#[cfg(target_os = "windows")]
struct RegistryEnvironment {
    machine_path: Option<String>,
    user_path: Option<String>,
    machine_pathext: Option<String>,
}

/// Read PATH/PATHEXT from the registry so changes made after login (setx,
/// installers) are visible without relaunching the app. Each value is
/// independently optional — restricted hives just fall back to the process
/// environment.
#[cfg(target_os = "windows")]
fn read_registry_environment() -> RegistryEnvironment {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    const MACHINE_ENV: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
    RegistryEnvironment {
        machine_path: read_registry_string(HKEY_LOCAL_MACHINE, MACHINE_ENV, "Path"),
        user_path: read_registry_string(HKEY_CURRENT_USER, "Environment", "Path"),
        machine_pathext: read_registry_string(HKEY_LOCAL_MACHINE, MACHINE_ENV, "PATHEXT"),
    }
}

#[cfg(target_os = "windows")]
fn read_registry_string(hive: winreg::HKEY, subkey: &str, name: &str) -> Option<String> {
    winreg::RegKey::predef(hive)
        .open_subkey(subkey)
        .ok()?
        .get_value::<String, _>(name)
        .ok()
        .filter(|v| !v.trim().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn p(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    // Uses POSIX-absolute fixtures; `is_absolute()` in merge_path_entries is
    // platform-specific, so these run on Unix only.
    #[cfg(unix)]
    #[test]
    fn merge_dedupes_keeping_first_occurrence() {
        let merged = merge_path_entries(
            vec![
                (p("/opt/homebrew/bin"), PathSource::LoginShell),
                (p("/usr/bin"), PathSource::LoginShell),
            ],
            vec![p("/usr/bin"), p("/sbin")],
            vec![p("/opt/homebrew/bin/")],
            false,
        );
        assert_eq!(
            merged,
            vec![
                (p("/opt/homebrew/bin"), PathSource::LoginShell),
                (p("/usr/bin"), PathSource::LoginShell),
                (p("/sbin"), PathSource::Process),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn merge_orders_shell_then_process_then_well_known() {
        let merged = merge_path_entries(
            vec![(p("/shell"), PathSource::LoginShell)],
            vec![p("/process")],
            vec![p("/well-known")],
            false,
        );
        assert_eq!(
            merged.iter().map(|(_, s)| *s).collect::<Vec<_>>(),
            vec![
                PathSource::LoginShell,
                PathSource::Process,
                PathSource::WellKnown
            ]
        );
    }

    // A relative entry (`.`, `./bin`) from a user's shell profile must never
    // be forwarded to a spawned child: it would resolve tools against the
    // desktop's working directory rather than a trusted install dir.
    #[cfg(unix)]
    #[test]
    fn merge_drops_relative_entries() {
        let merged = merge_path_entries(
            vec![
                (p("."), PathSource::LoginShell),
                (p("./bin"), PathSource::LoginShell),
                (p("/usr/bin"), PathSource::LoginShell),
            ],
            vec![p("relative/dir"), p("/sbin")],
            vec![],
            false,
        );
        assert_eq!(
            merged,
            vec![
                (p("/usr/bin"), PathSource::LoginShell),
                (p("/sbin"), PathSource::Process),
            ]
        );
    }

    #[test]
    fn merge_skips_empty_entries() {
        let merged = merge_path_entries(
            vec![(p(""), PathSource::LoginShell)],
            vec![p("  ")],
            vec![],
            false,
        );
        assert_eq!(merged, vec![]);
    }

    #[test]
    fn dedupe_key_is_case_insensitive_on_demand() {
        assert_eq!(
            dedupe_key(Path::new(r"C:\Tools\Bin\"), true),
            dedupe_key(Path::new(r"c:\tools\bin"), true)
        );
        assert_ne!(
            dedupe_key(Path::new("/Tools"), false),
            dedupe_key(Path::new("/tools"), false)
        );
    }

    #[test]
    fn parse_login_shell_output_takes_text_after_last_marker() {
        let noisy = format!(
            "profile says hi\n{PATH_MARKER}ignored-earlier\nmore noise {PATH_MARKER}/usr/bin:/opt/homebrew/bin\ntrailing"
        );
        assert_eq!(
            parse_login_shell_path_output(&noisy),
            Some("/usr/bin:/opt/homebrew/bin".to_string())
        );
    }

    #[test]
    fn parse_login_shell_output_rejects_empty_or_missing_marker() {
        assert_eq!(parse_login_shell_path_output("no marker here"), None);
        assert_eq!(
            parse_login_shell_path_output(&format!("{PATH_MARKER}\n/late/line")),
            None
        );
    }

    #[test]
    fn login_shell_invocation_uses_l_c_and_printenv() {
        let (program, args) = login_shell_invocation("/bin/zsh");
        assert_eq!(program, "/bin/zsh");
        assert_eq!(args.len(), 3);
        assert_eq!(args[0], "-l");
        assert_eq!(args[1], "-c");
        assert!(args[2].contains("printenv PATH"));
        assert!(!args.contains(&"-i".to_string()));
    }

    #[test]
    fn well_known_unix_dirs_only_includes_existing() {
        let home = tempfile::TempDir::new().unwrap();
        let cargo_bin = home.path().join(".cargo").join("bin");
        fs::create_dir_all(&cargo_bin).unwrap();

        let dirs = well_known_unix_dirs(home.path());
        let home_dirs: Vec<&PathBuf> = dirs.iter().filter(|d| d.starts_with(home.path())).collect();
        assert_eq!(home_dirs, vec![&cargo_bin]);
    }

    #[test]
    fn nvm_bin_prefers_default_alias() {
        let home = tempfile::TempDir::new().unwrap();
        let nvm = home.path().join(".nvm");
        let v20 = nvm.join("versions/node/v20.1.0/bin");
        let v22 = nvm.join("versions/node/v22.2.0/bin");
        fs::create_dir_all(&v20).unwrap();
        fs::create_dir_all(&v22).unwrap();
        fs::create_dir_all(nvm.join("alias")).unwrap();
        fs::write(nvm.join("alias/default"), "v20.1.0\n").unwrap();

        assert_eq!(nvm_current_bin(&nvm), Some(v20));
    }

    #[test]
    fn nvm_bin_falls_back_to_newest_version() {
        let home = tempfile::TempDir::new().unwrap();
        let nvm = home.path().join(".nvm");
        let v20 = nvm.join("versions/node/v20.10.0/bin");
        let v22 = nvm.join("versions/node/v22.2.0/bin");
        fs::create_dir_all(&v20).unwrap();
        fs::create_dir_all(&v22).unwrap();

        assert_eq!(nvm_current_bin(&nvm), Some(v22));
    }

    #[test]
    fn expand_windows_placeholders_resolves_known_and_keeps_unknown() {
        let lookup = |name: &str| match name {
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            _ => None,
        };
        assert_eq!(
            expand_windows_placeholders(r"%SystemRoot%\bin;%NOPE%\x;100%%", &lookup),
            r"C:\Windows\bin;%NOPE%\x;100%"
        );
    }

    #[test]
    fn merge_windows_paths_machine_then_user() {
        let merged = merge_windows_paths(
            Some(r"C:\Windows;C:\Windows\System32"),
            Some(r#"C:\Users\me\bin; ;"C:\Quoted""#),
        );
        assert_eq!(
            merged,
            vec![
                (p(r"C:\Windows"), PathSource::RegistryMachine),
                (p(r"C:\Windows\System32"), PathSource::RegistryMachine),
                (p(r"C:\Users\me\bin"), PathSource::RegistryUser),
                (p(r"C:\Quoted"), PathSource::RegistryUser),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn run_with_timeout_kills_hung_child() {
        let mut cmd = Command::new("sleep");
        cmd.arg("30");
        let started = Instant::now();
        let result = run_with_timeout(cmd, Duration::from_millis(100));
        assert!(matches!(result, Err(RunError::Timeout)));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn run_with_timeout_does_not_wait_for_a_background_process_holding_the_pipes() {
        // The shell prints and exits at once, but leaves a child holding its
        // stdout: reading to EOF used to wait the full 30 s.
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 30 & printf hi"]);
        let started = Instant::now();
        let output = run_with_timeout(cmd, Duration::from_millis(500)).expect("output");
        assert_eq!(String::from_utf8_lossy(&output.stdout), "hi");
        assert!(output.status.success());
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
    }

    #[cfg(unix)]
    #[test]
    fn run_with_timeout_kills_the_whole_process_group_at_the_deadline() {
        let dir = tempfile::tempdir().expect("tempdir");
        let pid_file = dir.path().join("pid");
        let mut cmd = Command::new("/bin/sh");
        cmd.args([
            "-c",
            &format!("sleep 30 & echo $! > {}; wait", pid_file.display()),
        ]);
        let started = Instant::now();
        let result = run_with_timeout(cmd, Duration::from_millis(300));
        assert!(matches!(result, Err(RunError::Timeout)));
        assert!(started.elapsed() < Duration::from_secs(3));
        let pid: i32 = std::fs::read_to_string(&pid_file)
            .expect("pid file")
            .trim()
            .parse()
            .expect("pid");
        let deadline = Instant::now() + Duration::from_secs(2);
        while unsafe { libc::kill(pid, 0) } == 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert_ne!(
            unsafe { libc::kill(pid, 0) },
            0,
            "background sleep survived"
        );
    }

    /// A profile that leaves a process in its own session holding stdout:
    /// killing the group cannot reach it, but the shell already printed the
    /// whole PATH line, which is used.
    #[cfg(unix)]
    #[test]
    fn probe_keeps_a_complete_path_when_a_detached_process_holds_the_pipe() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let holder = dir.path().join("holder.pid");
        let shell = dir.path().join("fake-shell");
        std::fs::write(
            &shell,
            format!(
                "#!/bin/sh\n\
                 perl -MPOSIX -e 'POSIX::setsid(); sleep 30' &\n\
                 echo $! > {}\n\
                 printf '%s' '{}'; echo /opt/a/bin:/usr/bin\n",
                holder.display(),
                PATH_MARKER
            ),
        )
        .expect("script");
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).expect("chmod");

        let started = Instant::now();
        let path = probe_login_shell_path(&shell.to_string_lossy(), Duration::from_millis(400));
        let elapsed = started.elapsed();
        if let Ok(pid) = std::fs::read_to_string(&holder) {
            if let Ok(pid) = pid.trim().parse::<i32>() {
                unsafe {
                    libc::kill(pid, libc::SIGKILL);
                }
            }
        }
        assert_eq!(path.ok().as_deref(), Some("/opt/a/bin:/usr/bin"));
        assert!(elapsed < Duration::from_secs(3), "{elapsed:?}");
    }

    #[test]
    fn unfinished_output_needs_a_whole_path_line() {
        let output = |stdout: &str, ok: bool| std::process::Output {
            status: exit_status(ok),
            stdout: stdout.as_bytes().to_vec(),
            stderr: Vec::new(),
        };
        let line = format!("noise\n{PATH_MARKER}/a:/b\n");
        assert_eq!(
            complete_login_shell_path(&output(&line, true)).as_deref(),
            Some("/a:/b")
        );
        let cut = format!("{PATH_MARKER}/a:/b");
        assert_eq!(complete_login_shell_path(&output(&cut, true)), None);
        assert_eq!(complete_login_shell_path(&output(&line, false)), None);
        assert_eq!(complete_login_shell_path(&output("/a:/b\n", true)), None);
    }

    #[cfg(unix)]
    fn exit_status(ok: bool) -> std::process::ExitStatus {
        use std::os::unix::process::ExitStatusExt;
        std::process::ExitStatus::from_raw(if ok { 0 } else { 1 << 8 })
    }

    #[cfg(windows)]
    fn exit_status(ok: bool) -> std::process::ExitStatus {
        use std::os::windows::process::ExitStatusExt;
        std::process::ExitStatus::from_raw(if ok { 0 } else { 1 })
    }

    /// From a terminal the probe must not stop on SIGTTIN: it has no
    /// controlling terminal, so opening /dev/tty fails at once.
    #[cfg(unix)]
    #[test]
    fn probe_shell_has_no_controlling_terminal() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "read x < /dev/tty; printf done"]);
        let started = Instant::now();
        let output = run_with_timeout(cmd, Duration::from_secs(2)).expect("output");
        assert_eq!(String::from_utf8_lossy(&output.stdout), "done");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    /// A trivial child given `path` as its PATH, like the kernel spawn does.
    fn spawn_with_path(path: &OsStr) -> std::io::Result<std::process::ExitStatus> {
        #[cfg(windows)]
        let mut cmd = {
            let mut cmd = Command::new(r"C:\Windows\System32\cmd.exe");
            cmd.args(["/C", "exit 0"]);
            cmd
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", "exit 0"]);
            cmd
        };
        cmd.env("PATH", path).status()
    }

    #[cfg(windows)]
    const TAINTED_PATH: &str = "C:\\Windows;C:\\Tools\\bin\0;C:\\Other\0C:\\Third;\0";
    #[cfg(windows)]
    const TAINTED_DIRS: &[&str] = &[r"C:\Windows", r"C:\Tools\bin", r"C:\Other", r"C:\Third"];
    #[cfg(not(windows))]
    const TAINTED_PATH: &str = "/usr/bin;/opt/tools/bin\0;/opt/other\0/opt/third;\0";
    #[cfg(not(windows))]
    const TAINTED_DIRS: &[&str] = &["/usr/bin", "/opt/tools/bin", "/opt/other", "/opt/third"];

    /// 0.9.7: a NUL in the registry PATH stopped the kernel from starting with
    /// "nul byte found in provided data".
    #[test]
    fn nul_in_the_registry_path_does_not_stop_a_spawn() {
        let err = spawn_with_path(OsStr::new(TAINTED_PATH)).unwrap_err();
        assert_eq!(err.to_string(), "nul byte found in provided data");

        let primary = merge_windows_paths(None, Some(TAINTED_PATH));
        assert_eq!(nul_sources(&primary, &[]), vec![PathSource::RegistryUser]);
        let merged = merge_path_entries(primary, Vec::new(), Vec::new(), true);
        assert_eq!(
            merged,
            TAINTED_DIRS
                .iter()
                .map(|dir| (p(dir), PathSource::RegistryUser))
                .collect::<Vec<_>>()
        );
        let joined = join_entries(&merged).expect("joined PATH");
        assert!(spawn_with_path(&joined).expect("spawn").success());
    }

    #[test]
    fn text_after_a_nul_is_kept_only_as_an_absolute_directory() {
        let dir = TAINTED_DIRS[0];
        let merged = merge_path_entries(
            vec![(
                p(&format!("{dir}\0junk\0./bin")),
                PathSource::RegistryMachine,
            )],
            vec![p(dir)],
            vec![],
            true,
        );
        assert_eq!(merged, vec![(p(dir), PathSource::RegistryMachine)]);
    }

    #[test]
    fn a_clean_path_reports_no_nul_source() {
        let primary = merge_windows_paths(Some(TAINTED_DIRS[0]), Some(TAINTED_DIRS[1]));
        assert_eq!(nul_sources(&primary, &[p(TAINTED_DIRS[2])]), vec![]);
    }

    /// The real registry round trip, in a throwaway key: `winreg` hands the
    /// middle NULs through. Never touches the runner's own PATH.
    #[cfg(windows)]
    #[test]
    fn registry_value_with_middle_nuls_is_read_and_made_spawnable() {
        use winreg::enums::{HKEY_CURRENT_USER, REG_EXPAND_SZ};
        use winreg::{RegKey, RegValue};

        let subkey = format!(r"Software\HermesDesktopTest-{}", std::process::id());
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = user.create_subkey(&subkey).expect("create key");
        let bytes: Vec<u8> = TAINTED_PATH
            .encode_utf16()
            .chain(std::iter::once(0))
            .flat_map(u16::to_le_bytes)
            .collect();
        let written = key.set_raw_value(
            "Path",
            &RegValue {
                bytes: bytes.into(),
                vtype: REG_EXPAND_SZ,
            },
        );
        let value = read_registry_string(HKEY_CURRENT_USER, &subkey, "Path");
        user.delete_subkey_all(&subkey).expect("delete key");
        written.expect("write value");

        let value = value.expect("read value");
        assert!(value.contains('\0'), "the middle NULs reach us");
        let merged = merge_path_entries(
            merge_windows_paths(None, Some(&value)),
            Vec::new(),
            Vec::new(),
            true,
        );
        assert_eq!(merged.len(), TAINTED_DIRS.len());
        let joined = join_entries(&merged).expect("joined PATH");
        assert!(spawn_with_path(&joined).expect("spawn").success());
    }

    #[test]
    fn join_entries_empty_is_none() {
        assert_eq!(join_entries(&[]), None);
        let joined = join_entries(&[(p("/usr/bin"), PathSource::Process)]).unwrap();
        assert_eq!(joined, OsString::from("/usr/bin"));
    }

    #[test]
    #[serial_test::serial]
    fn refresh_is_throttled_then_forced() {
        let first = refresh_blocking(Duration::from_millis(500), true);
        let second = refresh_blocking(Duration::from_millis(500), false);
        assert!(
            Arc::ptr_eq(&first, &second),
            "throttled call must reuse cache"
        );
        let third = refresh_blocking(Duration::from_millis(500), true);
        assert!(!Arc::ptr_eq(&second, &third), "forced call must re-resolve");
    }

    #[test]
    #[serial_test::serial]
    fn runtime_path_stale_flips_on_mark() {
        let current = effective_path_os();
        mark_applied_to_runtime(&current);
        assert!(!runtime_path_stale());
        mark_applied_to_runtime(OsStr::new("/definitely/not/the/current/path"));
        assert!(runtime_path_stale());
        // Reset so other tests see a clean slate.
        mark_applied_to_runtime(&current);
    }

    #[cfg(unix)]
    #[test]
    fn kill_process_group_ignores_zero_one_and_out_of_range_pids() {
        for pid in [0, 1, 0x8000_0000, u32::MAX] {
            // Must return early without overflowing `-i32::MIN`, signaling
            // group 0, broadcasting `-1`, or wrapping `u32::MAX` to PID 1.
            kill_process_group(pid);
        }
    }
}
