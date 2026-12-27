//! Shared single-flight TTL probe cache and bounded-timeout child command runner.
//!
//! Desktop diagnostic & discovery probes (`environment_check`, `coding_agents_check`,
//! `local_gateways_discover`, `config_migration_scan`) invoke external CLIs, Keychain
//! utilities, loopback HTTP endpoints, or filesystem scans. Without caching and
//! strict child deadlines, switching workbench pages repeatedly re-spawns slow
//! subprocesses and can stall indefinitely if a CLI or Keychain call hangs.
//!
//! This module provides:
//! - [`ProbeCache`]: thread-safe, scope-keyed cache with single-flight coalescing,
//!   configurable soft/hard TTL, forced refresh, and epoch-fenced invalidation.
//! - [`run_command_with_timeout`]: spawns a child with `Stdio::piped()`, drains
//!   stdout/stderr on bounded-memory reader threads, enforces a strict wall-clock
//!   deadline, and kills + reaps timed-out children (and their process group on Unix)
//!   so zombies are never leaked.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::io::Read;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tokio::sync::watch;

/// Default maximum bytes retained per output stream (`stdout` and `stderr` separately).
/// Bytes past this cap are still drained to EOF so children never block on a full pipe.
pub const DEFAULT_MAX_OUTPUT_BYTES: usize = 64 * 1024;

/// Default wall-clock budget for CLI `--version` probes.
pub const CLI_VERSION_PROBE_TIMEOUT: Duration = Duration::from_millis(2500);

/// Default wall-clock budget for macOS `security` Keychain existence probes.
pub const KEYCHAIN_PROBE_TIMEOUT: Duration = Duration::from_millis(500);

/// Default wall-clock budget for WSL helper commands during config migration scans.
pub const WSL_PROBE_TIMEOUT: Duration = Duration::from_millis(2500);

// ── ProbeCache ───────────────────────────────────────────────────────────────

struct CacheEntry<T> {
    value: T,
    stored_at: Instant,
}

struct InFlight<T> {
    tx: watch::Sender<Option<Result<T, String>>>,
}

struct CacheInner<T> {
    global_epoch: u64,
    key_epochs: HashMap<String, u64>,
    entries: HashMap<String, CacheEntry<T>>,
    in_flight: HashMap<String, Arc<InFlight<T>>>,
}

impl<T> CacheInner<T> {
    fn new() -> Self {
        Self {
            global_epoch: 0,
            key_epochs: HashMap::new(),
            entries: HashMap::new(),
            in_flight: HashMap::new(),
        }
    }

    fn key_epoch(&self, key: &str) -> (u64, u64) {
        (
            self.global_epoch,
            self.key_epochs.get(key).copied().unwrap_or(0),
        )
    }

    fn bump_key_epoch(&mut self, key: &str) -> (u64, u64) {
        let entry = self.key_epochs.entry(key.to_string()).or_insert(0);
        *entry = entry.wrapping_add(1);
        (self.global_epoch, *entry)
    }
}

/// RAII guard ensuring an in-flight single-flight slot is always removed even if
/// the leader task is cancelled or panics before publishing a result.
struct InFlightGuard<T> {
    inner: Arc<Mutex<CacheInner<T>>>,
    key: String,
    flight: Arc<InFlight<T>>,
    completed: bool,
}

impl<T: Clone> InFlightGuard<T> {
    fn complete(mut self, result: Result<T, String>, start_epochs: (u64, u64)) {
        self.completed = true;
        {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            // Only remove our exact flight (a forced refresh or invalidation may
            // have already replaced or cleared the slot).
            if inner
                .in_flight
                .get(&self.key)
                .is_some_and(|cur| Arc::ptr_eq(cur, &self.flight))
            {
                inner.in_flight.remove(&self.key);
            }
            // Fence against stale writes and never cache transient errors.
            if let Ok(ref value) = result {
                if inner.key_epoch(&self.key) == start_epochs {
                    inner.entries.insert(
                        self.key.clone(),
                        CacheEntry {
                            value: value.clone(),
                            stored_at: Instant::now(),
                        },
                    );
                }
            }
        }
        let _ = self.flight.tx.send(Some(result));
    }
}

impl<T> Drop for InFlightGuard<T> {
    fn drop(&mut self) {
        if !self.completed {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner
                .in_flight
                .get(&self.key)
                .is_some_and(|cur| Arc::ptr_eq(cur, &self.flight))
            {
                inner.in_flight.remove(&self.key);
            }
        }
    }
}

/// Generic thread-safe, scope-keyed single-flight probe cache.
///
/// - Repeated calls within `soft_ttl` return a cloned RAM snapshot immediately.
/// - Calls between `soft_ttl` and `hard_ttl` return the cached snapshot immediately
///   and trigger a single background refresh (stale-while-revalidate).
/// - Calls past `hard_ttl` (or on a cold key) coalesce onto one in-flight probe so
///   concurrent callers never spawn duplicate probe storms.
pub struct ProbeCache<T> {
    soft_ttl: Duration,
    hard_ttl: Duration,
    inner: Arc<Mutex<CacheInner<T>>>,
}

impl<T: Clone + Send + Sync + 'static> ProbeCache<T> {
    /// Create a cache where `soft_ttl == hard_ttl == ttl`.
    pub fn new(ttl: Duration) -> Self {
        Self::with_soft_hard_ttl(ttl, ttl)
    }

    /// Create a cache with distinct soft (fresh) and hard (max stale-while-revalidate) TTLs.
    /// If `hard_ttl < soft_ttl`, `hard_ttl` is clamped up to `soft_ttl`.
    pub fn with_soft_hard_ttl(soft_ttl: Duration, hard_ttl: Duration) -> Self {
        let hard_ttl = hard_ttl.max(soft_ttl);
        Self {
            soft_ttl,
            hard_ttl,
            inner: Arc::new(Mutex::new(CacheInner::new())),
        }
    }

    /// Look up `key` or run `producer` once across all concurrent callers for `key`.
    ///
    /// When `force_refresh` is `true`, any cached snapshot and stale in-flight
    /// probe for `key` are bypassed and a fresh single-flight probe is started.
    pub async fn get_or_probe<F, Fut>(&self, key: &str, force_refresh: bool, producer: F) -> T
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = T> + Send + 'static,
    {
        self.get_or_try_probe(
            key,
            force_refresh,
            move || async move { Ok(producer().await) },
        )
        .await
        .expect("infallible ProbeCache producer never returns Err")
    }

    /// Fallible variant of [`Self::get_or_probe`]: concurrent callers coalesce on the
    /// same in-flight probe, and `Err` outcomes are returned to callers without being
    /// cached so subsequent calls retry immediately.
    pub async fn get_or_try_probe<F, Fut>(
        &self,
        key: &str,
        force_refresh: bool,
        producer: F,
    ) -> Result<T, String>
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, String>> + Send + 'static,
    {
        let mut producer = Some(producer);
        let mut bypass = force_refresh;

        loop {
            enum Action<T> {
                Hit(T),
                StaleHitWithBgRefresh {
                    value: T,
                    flight: Arc<InFlight<T>>,
                    start_epochs: (u64, u64),
                },
                Join(watch::Receiver<Option<Result<T, String>>>),
                Lead {
                    flight: Arc<InFlight<T>>,
                    start_epochs: (u64, u64),
                },
            }

            let action = {
                let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());

                if bypass {
                    let start_epochs = inner.bump_key_epoch(key);
                    inner.entries.remove(key);
                    inner.in_flight.remove(key);
                    let (tx, _rx) = watch::channel(None);
                    let flight = Arc::new(InFlight { tx });
                    inner.in_flight.insert(key.to_string(), Arc::clone(&flight));
                    Action::Lead {
                        flight,
                        start_epochs,
                    }
                } else if let Some(entry) = inner.entries.get(key) {
                    let age = entry.stored_at.elapsed();
                    if age < self.soft_ttl {
                        Action::Hit(entry.value.clone())
                    } else if age < self.hard_ttl {
                        let stale_value = entry.value.clone();
                        if inner.in_flight.contains_key(key) {
                            Action::Hit(stale_value)
                        } else {
                            let start_epochs = inner.key_epoch(key);
                            let (tx, _rx) = watch::channel(None);
                            let flight = Arc::new(InFlight { tx });
                            inner.in_flight.insert(key.to_string(), Arc::clone(&flight));
                            Action::StaleHitWithBgRefresh {
                                value: stale_value,
                                flight,
                                start_epochs,
                            }
                        }
                    } else if let Some(existing) = inner.in_flight.get(key) {
                        Action::Join(existing.tx.subscribe())
                    } else {
                        let start_epochs = inner.key_epoch(key);
                        let (tx, _rx) = watch::channel(None);
                        let flight = Arc::new(InFlight { tx });
                        inner.in_flight.insert(key.to_string(), Arc::clone(&flight));
                        Action::Lead {
                            flight,
                            start_epochs,
                        }
                    }
                } else if let Some(existing) = inner.in_flight.get(key) {
                    Action::Join(existing.tx.subscribe())
                } else {
                    let start_epochs = inner.key_epoch(key);
                    let (tx, _rx) = watch::channel(None);
                    let flight = Arc::new(InFlight { tx });
                    inner.in_flight.insert(key.to_string(), Arc::clone(&flight));
                    Action::Lead {
                        flight,
                        start_epochs,
                    }
                }
            };

            match action {
                Action::Hit(value) => return Ok(value),
                Action::StaleHitWithBgRefresh {
                    value,
                    flight,
                    start_epochs,
                } => {
                    if let Some(make_fut) = producer.take() {
                        let guard = InFlightGuard {
                            inner: Arc::clone(&self.inner),
                            key: key.to_string(),
                            flight,
                            completed: false,
                        };
                        tokio::spawn(async move {
                            let fresh = make_fut().await;
                            guard.complete(fresh, start_epochs);
                        });
                    }
                    return Ok(value);
                }
                Action::Join(mut rx) => {
                    loop {
                        if let Some(result) = rx.borrow_and_update().clone() {
                            return result;
                        }
                        if rx.changed().await.is_err() {
                            // Leader was cancelled/panicked before sending; retry loop
                            // so this caller can take over or read a newer cache entry.
                            bypass = false;
                            break;
                        }
                    }
                }
                Action::Lead {
                    flight,
                    start_epochs,
                } => {
                    let guard = InFlightGuard {
                        inner: Arc::clone(&self.inner),
                        key: key.to_string(),
                        flight,
                        completed: false,
                    };
                    let make_fut = producer
                        .take()
                        .expect("ProbeCache producer consumed at most once");
                    let result = make_fut().await;
                    guard.complete(result.clone(), start_epochs);
                    return result;
                }
            }
        }
    }

    /// Remove the cached snapshot and detach any in-flight probe for `key`.
    /// Any in-flight probe that started before this call will not repopulate the cache.
    pub fn invalidate(&self, key: &str) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.bump_key_epoch(key);
        inner.entries.remove(key);
        inner.in_flight.remove(key);
    }

    /// Clear all cached snapshots and detach all in-flight probes.
    /// Any in-flight probe that started before this call will not repopulate the cache.
    pub fn invalidate_all(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.global_epoch = inner.global_epoch.wrapping_add(1);
        inner.entries.clear();
        inner.in_flight.clear();
    }
}

// ── Bounded-timeout child command runner ─────────────────────────────────────

/// Output captured by [`run_command_with_timeout`].
#[derive(Debug, Clone)]
pub struct CommandOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

#[derive(Debug)]
pub enum CommandTimeoutError {
    Spawn(std::io::Error),
    TimedOut(Duration),
    Wait(std::io::Error),
}

impl fmt::Display for CommandTimeoutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Spawn(err) => write!(f, "启动子进程失败: {err}"),
            Self::TimedOut(dur) => write!(f, "命令执行超时（>{}ms）", dur.as_millis()),
            Self::Wait(err) => write!(f, "等待子进程失败: {err}"),
        }
    }
}

impl std::error::Error for CommandTimeoutError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Spawn(err) | Self::Wait(err) => Some(err),
            Self::TimedOut(_) => None,
        }
    }
}

/// Spawn `cmd` with piped stdout/stderr and null stdin, enforce `timeout`,
/// kill + reap timed-out children cleanly, and cap captured stdout/stderr to
/// [`DEFAULT_MAX_OUTPUT_BYTES`] per stream.
pub fn run_command_with_timeout(
    cmd: &mut Command,
    timeout: Duration,
) -> Result<CommandOutput, CommandTimeoutError> {
    run_command_with_timeout_and_limit(cmd, timeout, DEFAULT_MAX_OUTPUT_BYTES)
}

/// Same as [`run_command_with_timeout`] with an explicit per-stream byte cap.
pub fn run_command_with_timeout_and_limit(
    cmd: &mut Command,
    timeout: Duration,
    max_output_bytes: usize,
) -> Result<CommandOutput, CommandTimeoutError> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Put the child in its own process group so killing on timeout takes
        // any wrapper-spawned descendants with it instead of leaking processes
        // or leaving pipes open.
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(CommandTimeoutError::Spawn)?;
    let pid = child.id();
    let deadline = Instant::now() + timeout;

    let stdout_pipe = CappedPipeCapture::start(child.stdout.take(), max_output_bytes);
    let stderr_pipe = CappedPipeCapture::start(child.stderr.take(), max_output_bytes);

    let mut poll_step = Duration::from_millis(2);
    let max_poll_step = Duration::from_millis(10);

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    kill_and_reap(&mut child, pid);
                    return Err(CommandTimeoutError::TimedOut(timeout));
                }
                let remaining = deadline.saturating_duration_since(now);
                thread::sleep(poll_step.min(remaining));
                poll_step = (poll_step * 2).min(max_poll_step);
            }
            Err(err) => {
                kill_and_reap(&mut child, pid);
                return Err(CommandTimeoutError::Wait(err));
            }
        }
    };

    // Wait briefly for reader threads to drain any buffered bytes after exit.
    let pipe_deadline = deadline.max(Instant::now() + Duration::from_millis(50));
    let drained = stdout_pipe.wait_until(pipe_deadline) && stderr_pipe.wait_until(pipe_deadline);
    if !drained {
        // The child exited, but a descendant in its process group still holds a pipe open.
        kill_process_group(pid);
        let grace = Instant::now() + Duration::from_millis(100);
        let _ = stdout_pipe.wait_until(grace);
        let _ = stderr_pipe.wait_until(grace);
    }

    let (stdout, stdout_truncated) = stdout_pipe.snapshot();
    let (stderr, stderr_truncated) = stderr_pipe.snapshot();

    Ok(CommandOutput {
        status,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
    })
}

fn kill_and_reap(child: &mut std::process::Child, pid: u32) {
    kill_process_group(pid);
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
fn kill_process_group(pid: u32) {
    if let Ok(pgid) = libc::pid_t::try_from(pid) {
        if pgid > 0 {
            // SAFETY: `pgid` is the child's own process group created via `process_group(0)`.
            unsafe {
                libc::killpg(pgid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(not(unix))]
fn kill_process_group(_pid: u32) {}

struct PipeBuffer {
    bytes: Vec<u8>,
    truncated: bool,
}

struct CappedPipeCapture {
    buf: Arc<Mutex<PipeBuffer>>,
    done: mpsc::Receiver<()>,
}

impl CappedPipeCapture {
    fn start<R>(pipe: Option<R>, max_bytes: usize) -> Self
    where
        R: Read + Send + 'static,
    {
        let buf = Arc::new(Mutex::new(PipeBuffer {
            bytes: Vec::new(),
            truncated: false,
        }));
        let (tx, done) = mpsc::channel();
        let sink = Arc::clone(&buf);
        thread::spawn(move || {
            if let Some(mut pipe) = pipe {
                let mut chunk = [0u8; 4096];
                loop {
                    match pipe.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let mut guard = sink.lock().unwrap_or_else(|e| e.into_inner());
                            let remaining = max_bytes.saturating_sub(guard.bytes.len());
                            if remaining > 0 {
                                let copy_len = n.min(remaining);
                                guard.bytes.extend_from_slice(&chunk[..copy_len]);
                                if n > copy_len {
                                    guard.truncated = true;
                                }
                            } else {
                                guard.truncated = true;
                            }
                        }
                    }
                }
            }
            let _ = tx.send(());
        });
        Self { buf, done }
    }

    fn wait_until(&self, deadline: Instant) -> bool {
        let wait = deadline.saturating_duration_since(Instant::now());
        self.done.recv_timeout(wait).is_ok()
    }

    fn snapshot(&self) -> (Vec<u8>, bool) {
        let guard = self.buf.lock().unwrap_or_else(|e| e.into_inner());
        (guard.bytes.clone(), guard.truncated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn single_flight_coalesces_ten_concurrent_callers() {
        let cache = Arc::new(ProbeCache::<String>::new(Duration::from_secs(30)));
        let runs = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();
        for _ in 0..10 {
            let cache = Arc::clone(&cache);
            let runs = Arc::clone(&runs);
            handles.push(tokio::spawn(async move {
                cache
                    .get_or_probe("profile:default", false, move || async move {
                        let n = runs.fetch_add(1, Ordering::SeqCst) + 1;
                        tokio::time::sleep(Duration::from_millis(60)).await;
                        format!("snapshot-{n}")
                    })
                    .await
            }));
        }

        let mut results = Vec::new();
        for handle in handles {
            results.push(handle.await.unwrap());
        }

        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert!(results.iter().all(|v| v == "snapshot-1"));
    }

    #[tokio::test]
    async fn ttl_hit_returns_cached_value_under_two_milliseconds() {
        let cache = ProbeCache::<u64>::new(Duration::from_secs(20));
        let runs = Arc::new(AtomicUsize::new(0));

        let r1 = Arc::clone(&runs);
        let first = cache
            .get_or_probe("global", false, move || async move {
                r1.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(25)).await;
                42
            })
            .await;
        assert_eq!(first, 42);
        assert_eq!(runs.load(Ordering::SeqCst), 1);

        let r2 = Arc::clone(&runs);
        let started = Instant::now();
        let second = cache
            .get_or_probe("global", false, move || async move {
                r2.fetch_add(1, Ordering::SeqCst);
                99
            })
            .await;
        let elapsed = started.elapsed();

        assert_eq!(second, 42);
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert!(
            elapsed < Duration::from_millis(2),
            "warm cache hit took {:?}, expected < 2ms",
            elapsed
        );
    }

    #[tokio::test]
    async fn ttl_expiry_reexecutes_producer() {
        let cache = ProbeCache::<usize>::new(Duration::from_millis(40));
        let runs = Arc::new(AtomicUsize::new(0));

        let r1 = Arc::clone(&runs);
        let first = cache
            .get_or_probe("k", false, move || async move {
                r1.fetch_add(1, Ordering::SeqCst) + 1
            })
            .await;
        assert_eq!(first, 1);

        tokio::time::sleep(Duration::from_millis(60)).await;

        let r2 = Arc::clone(&runs);
        let second = cache
            .get_or_probe("k", false, move || async move {
                r2.fetch_add(1, Ordering::SeqCst) + 1
            })
            .await;
        assert_eq!(second, 2);
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn soft_hard_ttl_serves_stale_and_refreshes_in_background() {
        let cache = ProbeCache::<usize>::with_soft_hard_ttl(
            Duration::from_millis(30),
            Duration::from_millis(500),
        );
        let runs = Arc::new(AtomicUsize::new(0));

        let r1 = Arc::clone(&runs);
        assert_eq!(
            cache
                .get_or_probe("swr", false, move || async move {
                    r1.fetch_add(1, Ordering::SeqCst) + 1
                })
                .await,
            1
        );

        tokio::time::sleep(Duration::from_millis(45)).await;

        // Within [soft_ttl, hard_ttl): returns stale value immediately and
        // spawns a single background refresh.
        let r2 = Arc::clone(&runs);
        let started = Instant::now();
        let stale = cache
            .get_or_probe("swr", false, move || async move {
                tokio::time::sleep(Duration::from_millis(30)).await;
                r2.fetch_add(1, Ordering::SeqCst) + 1
            })
            .await;
        assert_eq!(stale, 1);
        assert!(
            started.elapsed() < Duration::from_millis(5),
            "SWR hit should return stale immediately"
        );

        tokio::time::sleep(Duration::from_millis(60)).await;

        let r3 = Arc::clone(&runs);
        let refreshed = cache
            .get_or_probe("swr", false, move || async move {
                r3.fetch_add(1, Ordering::SeqCst) + 1
            })
            .await;
        assert_eq!(refreshed, 2);
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn invalidate_and_invalidate_all_clear_entries_and_fence_stale_inflight() {
        let cache = Arc::new(ProbeCache::<String>::new(Duration::from_secs(30)));
        let runs = Arc::new(AtomicUsize::new(0));

        // Seed two keys.
        let r1 = Arc::clone(&runs);
        cache
            .get_or_probe("a", false, move || async move {
                r1.fetch_add(1, Ordering::SeqCst);
                "a-1".to_string()
            })
            .await;
        let r2 = Arc::clone(&runs);
        cache
            .get_or_probe("b", false, move || async move {
                r2.fetch_add(1, Ordering::SeqCst);
                "b-1".to_string()
            })
            .await;

        // Invalidating "a" must leave "b" warm.
        cache.invalidate("a");
        let r3 = Arc::clone(&runs);
        assert_eq!(
            cache
                .get_or_probe("b", false, move || async move {
                    r3.fetch_add(1, Ordering::SeqCst);
                    "b-2".to_string()
                })
                .await,
            "b-1"
        );
        assert_eq!(runs.load(Ordering::SeqCst), 2);

        // Start a slow in-flight probe on "a", invalidate while it is running,
        // and verify its stale result does not populate the cache.
        let started_tx = Arc::new(tokio::sync::Notify::new());
        let started_rx = Arc::clone(&started_tx);
        let cache_bg = Arc::clone(&cache);
        let slow_handle = tokio::spawn(async move {
            cache_bg
                .get_or_probe("a", false, move || async move {
                    started_tx.notify_one();
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    "a-stale".to_string()
                })
                .await
        });

        started_rx.notified().await;
        cache.invalidate("a");
        assert_eq!(slow_handle.await.unwrap(), "a-stale");

        // Next lookup must run a fresh producer instead of reading "a-stale".
        let fresh = cache
            .get_or_probe("a", false, || async { "a-fresh".to_string() })
            .await;
        assert_eq!(fresh, "a-fresh");

        // invalidate_all clears every key.
        cache.invalidate_all();
        assert_eq!(
            cache
                .get_or_probe("b", false, || async { "b-fresh".to_string() })
                .await,
            "b-fresh"
        );
    }

    #[tokio::test]
    async fn force_refresh_bypasses_warm_cache() {
        let cache = ProbeCache::<usize>::new(Duration::from_secs(30));
        assert_eq!(cache.get_or_probe("k", false, || async { 1 }).await, 1);
        assert_eq!(cache.get_or_probe("k", true, || async { 2 }).await, 2);
        assert_eq!(cache.get_or_probe("k", false, || async { 3 }).await, 2);
    }

    #[tokio::test]
    async fn scope_keys_are_isolated() {
        let cache = ProbeCache::<String>::new(Duration::from_secs(30));
        let a = cache
            .get_or_probe("profile:alpha", false, || async { "alpha-val".to_string() })
            .await;
        let b = cache
            .get_or_probe("profile:beta", false, || async { "beta-val".to_string() })
            .await;
        assert_eq!(a, "alpha-val");
        assert_eq!(b, "beta-val");
    }

    #[tokio::test]
    async fn try_probe_does_not_cache_errors_and_retries_cleanly() {
        let cache = ProbeCache::<usize>::new(Duration::from_secs(30));
        let runs = Arc::new(AtomicUsize::new(0));

        let r1 = Arc::clone(&runs);
        let err = cache
            .get_or_try_probe("fallible", false, move || async move {
                r1.fetch_add(1, Ordering::SeqCst);
                Err("transient failure".to_string())
            })
            .await;
        assert_eq!(err, Err("transient failure".to_string()));

        let r2 = Arc::clone(&runs);
        let ok = cache
            .get_or_try_probe("fallible", false, move || async move {
                r2.fetch_add(1, Ordering::SeqCst);
                Ok(7)
            })
            .await;
        assert_eq!(ok, Ok(7));
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }

    #[cfg(unix)]
    #[test]
    fn run_command_with_timeout_kills_and_reaps_slow_child() {
        let mut cmd = Command::new("/bin/sleep");
        cmd.arg("5");

        let started = Instant::now();
        let result = run_command_with_timeout(&mut cmd, Duration::from_millis(80));
        let elapsed = started.elapsed();

        assert!(
            matches!(result, Err(CommandTimeoutError::TimedOut(_))),
            "expected TimedOut error, got {:?}",
            result
        );
        assert!(
            elapsed < Duration::from_millis(300),
            "slow child took {:?} to time out and reap, expected < 300ms",
            elapsed
        );
    }

    #[cfg(unix)]
    #[test]
    fn run_command_with_timeout_caps_large_stdout_without_deadlock() {
        let mut cmd = Command::new("/bin/sh");
        // Emit 32 KiB of stdout while capping capture to 1 KiB.
        cmd.args(["-c", "head -c 32768 /dev/zero | tr '\\0' 'A'"]);

        let output =
            run_command_with_timeout_and_limit(&mut cmd, Duration::from_secs(2), 1024).unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout.len(), 1024);
        assert!(output.stdout_truncated);
        assert!(!output.stderr_truncated);
        assert!(output.stdout.iter().all(|b| *b == b'A'));
    }

    #[cfg(unix)]
    #[test]
    fn run_command_with_timeout_captures_normal_output() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "printf 'hello-out'; printf 'hello-err' >&2"]);

        let output = run_command_with_timeout(&mut cmd, Duration::from_secs(2)).unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout), "hello-out");
        assert_eq!(String::from_utf8_lossy(&output.stderr), "hello-err");
        assert!(!output.stdout_truncated);
        assert!(!output.stderr_truncated);
    }
}
