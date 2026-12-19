//! F-19 诊断（只在诊断包分支 `diag/f19-mainthread` 里，不合并，不改行为）。
//!
//! 要回答的问题：窗口收进托盘后，Tauri 主线程（tao 事件循环）是不是停了、从什么时候停的；
//! 托盘点击和菜单命令有没有进到 Rust；中继转发给页面的帧有没有被拒（`FailedToSendMessage`）。
//!
//! 日志文件：`<runtime_root>/logs/desktop-diag.log`（和 `desktop-panic.log` 同一个目录，
//! 便携版、`HERMES_DESKTOP_RUNTIME_ROOT` 隔离环境都跟着 runtime root 走）。每行：
//!
//! ```text
//! 2026-12-20 03:12:45.123+08:00 +123.4s pid=4321 [main] F19 <事件> key=value ...
//! ```
//!
//! 另外把本 crate（`hermes_agent_cn*`）info 及以上的 `log` 记录也写进同一个文件，
//! 事件名为 `log`。原来的 env_logger（stderr，受 RUST_LOG 控制）照旧。

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::Write as _;
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use log::{Level, LevelFilter, Metadata, Record};
use tauri::{AppHandle, Runtime};

/// 文件超过这个大小就不再写（防止长时间运行写满磁盘）。
const MAX_LOG_BYTES: u64 = 32 * 1024 * 1024;
/// 主线程探测间隔。
const TICK: Duration = Duration::from_secs(5);
/// 最早一个没被主线程执行的探测超过这么久，记一条“主线程落后”。
const LAG_THRESHOLD: Duration = Duration::from_secs(10);
/// WM_NULL 应答超时。
#[cfg(windows)]
const WM_NULL_TIMEOUT_MS: u32 = 3000;
/// WM_NULL 应答慢于这个值时单独记一条。
const WM_NULL_SLOW_MS: u128 = 500;
/// 窗口正常显示、主线程正常时，多久记一条汇总。
const STATUS_EVERY: Duration = Duration::from_secs(60);
/// emit 连续失败时，最多每隔这么久记一条。
const EMIT_FAIL_LOG_EVERY: Duration = Duration::from_secs(10);

struct Sink {
    file: Option<File>,
    written: u64,
    capped: bool,
}

fn started() -> Instant {
    static STARTED: OnceLock<Instant> = OnceLock::new();
    *STARTED.get_or_init(Instant::now)
}

fn sink() -> &'static Mutex<Sink> {
    static SINK: OnceLock<Mutex<Sink>> = OnceLock::new();
    SINK.get_or_init(|| {
        let path = log_path();
        let file = path
            .parent()
            .map(fs::create_dir_all)
            .transpose()
            .ok()
            .and_then(|_| {
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&path)
                    .ok()
            });
        let written = file
            .as_ref()
            .and_then(|f| f.metadata().ok())
            .map(|m| m.len())
            .unwrap_or(0);
        Mutex::new(Sink {
            file,
            written,
            capped: false,
        })
    })
}

/// 诊断日志文件的位置。
pub fn log_path() -> std::path::PathBuf {
    crate::process::runtime::runtime_root()
        .join("logs")
        .join("desktop-diag.log")
}

/// 北京时间（UTC+8），精确到毫秒。
fn beijing_now() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let ms_total = now.as_millis() as i64 + 8 * 3600 * 1000;
    let ms = ms_total.rem_euclid(1000);
    let secs = ms_total.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}.{ms:03}+08:00",
        sod / 3600,
        (sod % 3600) / 60,
        sod % 60
    )
}

/// 1970-01-01 起的天数 → 公历年月日（Howard Hinnant 的算法）。
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn thread_label() -> String {
    let t = std::thread::current();
    match t.name() {
        Some(name) => name.to_string(),
        None => format!("{:?}", t.id()),
    }
}

fn write_line(event: &str, fields: &str) {
    let line = format!(
        "{} +{:.1}s pid={} [{}] F19 {} {}\n",
        beijing_now(),
        started().elapsed().as_secs_f64(),
        std::process::id(),
        thread_label(),
        event,
        fields
    );
    let Ok(mut sink) = sink().lock() else {
        return;
    };
    if sink.capped {
        return;
    }
    if sink.written + line.len() as u64 > MAX_LOG_BYTES {
        sink.capped = true;
        let note = format!(
            "{} pid={} F19 log_capped bytes={}\n",
            beijing_now(),
            std::process::id(),
            sink.written
        );
        if let Some(file) = sink.file.as_mut() {
            let _ = file.write_all(note.as_bytes());
        }
        return;
    }
    if let Some(file) = sink.file.as_mut() {
        if file.write_all(line.as_bytes()).is_ok() {
            sink.written += line.len() as u64;
        }
    }
}

/// 记一条诊断事件。
pub fn event(event: &str, fields: impl AsRef<str>) {
    write_line(event, fields.as_ref());
}

// ---------------------------------------------------------------------------
// 日志：env_logger 照旧写 stderr，本 crate 的 info+ 记录同时写进诊断文件。

struct DiagLogger {
    env: env_logger::Logger,
}

fn ours(metadata: &Metadata<'_>) -> bool {
    metadata.level() <= Level::Info && metadata.target().starts_with("hermes_agent_cn")
}

impl log::Log for DiagLogger {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        self.env.enabled(metadata) || ours(metadata)
    }

    fn log(&self, record: &Record<'_>) {
        if self.env.matches(record) {
            self.env.log(record);
        }
        if ours(record.metadata()) {
            write_line(
                "log",
                &format!("{} {}: {}", record.level(), record.target(), record.args()),
            );
        }
    }

    fn flush(&self) {
        self.env.flush();
    }
}

/// 代替 `env_logger::init()`：stderr 行为不变，另外打开诊断文件并写一行启动信息。
pub fn init_logging() {
    let _ = started();
    let env = env_logger::Builder::from_default_env().build();
    let env_level = env.filter();
    if log::set_boxed_logger(Box::new(DiagLogger { env })).is_ok() {
        log::set_max_level(env_level.max(LevelFilter::Info));
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    event(
        "start",
        format!(
            "version={} exe={:?} args={:?} runtime_root={:?} log={:?} webview2_args={:?}",
            env!("CARGO_PKG_VERSION"),
            std::env::current_exe().ok(),
            args,
            crate::process::runtime::runtime_root(),
            log_path(),
            std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok(),
        ),
    );
}

// ---------------------------------------------------------------------------
// 中继 emit 的结果。

#[derive(Default)]
struct EmitState {
    /// 当前这一串失败的开始时间、条数；None = 上一条成功。
    failing_since: Option<Instant>,
    failures_in_streak: u64,
    last_fail_log: Option<Instant>,
    unlogged_failures: u64,
}

static EMIT_OK: AtomicU64 = AtomicU64::new(0);
static EMIT_FAIL: AtomicU64 = AtomicU64::new(0);

fn emit_state() -> &'static Mutex<EmitState> {
    static STATE: OnceLock<Mutex<EmitState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(EmitState::default()))
}

/// 中继 `app.emit` 的结果：失败时限频记日志（能看到 `FailedToSendMessage`），恢复时记一条。
pub fn relay_emit_result(event_name: &str, result: &tauri::Result<()>) {
    let now = Instant::now();
    match result {
        Ok(()) => {
            EMIT_OK.fetch_add(1, Ordering::Relaxed);
            let Ok(mut st) = emit_state().lock() else {
                return;
            };
            if let Some(since) = st.failing_since.take() {
                let n = st.failures_in_streak;
                st.failures_in_streak = 0;
                st.unlogged_failures = 0;
                st.last_fail_log = None;
                drop(st);
                event(
                    "relay_emit_recovered",
                    format!(
                        "event={event_name} failed_in_streak={n} streak_secs={:.1}",
                        now.duration_since(since).as_secs_f64()
                    ),
                );
            }
        }
        Err(err) => {
            EMIT_FAIL.fetch_add(1, Ordering::Relaxed);
            let Ok(mut st) = emit_state().lock() else {
                return;
            };
            st.failing_since.get_or_insert(now);
            st.failures_in_streak += 1;
            st.unlogged_failures += 1;
            let due = st
                .last_fail_log
                .is_none_or(|t| now.duration_since(t) >= EMIT_FAIL_LOG_EVERY);
            if due {
                let streak = st.failures_in_streak;
                let since_last = st.unlogged_failures;
                st.unlogged_failures = 0;
                st.last_fail_log = Some(now);
                drop(st);
                event(
                    "relay_emit_failed",
                    format!(
                        "event={event_name} err={err:?} failed_since_last_line={since_last} failed_in_streak={streak} hidden_to_tray={}",
                        crate::tray::main_window_hidden_to_tray()
                    ),
                );
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 主线程探测。

static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);
static ACKED_SEQ: AtomicU64 = AtomicU64::new(0);
static LAST_ACK_LATENCY_MS: AtomicU64 = AtomicU64::new(0);

/// 记下主窗口的 HWND（在主线程建窗口后调用一次；之后的探测不再经过主线程取它）。
pub fn set_main_hwnd(hwnd: isize) {
    MAIN_HWND.store(hwnd, Ordering::Relaxed);
    event("main_hwnd", format!("hwnd=0x{hwnd:x}"));
}

#[derive(Debug, Clone, Copy)]
struct WmNullProbe {
    answered: bool,
    ms: u128,
    hung: bool,
    last_error: u32,
}

impl WmNullProbe {
    fn describe(&self) -> String {
        format!(
            "wm_null_answered={} wm_null_ms={} is_hung={} wm_null_err={}",
            self.answered, self.ms, self.hung, self.last_error
        )
    }
}

#[cfg(windows)]
fn probe_wm_null() -> Option<WmNullProbe> {
    use windows_sys::Win32::Foundation::{GetLastError, HWND};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsHungAppWindow, SendMessageTimeoutW, SMTO_NORMAL, WM_NULL,
    };
    let raw = MAIN_HWND.load(Ordering::Relaxed);
    if raw == 0 {
        return None;
    }
    let hwnd = raw as HWND;
    let mut result: usize = 0;
    let t0 = Instant::now();
    // SAFETY: 只读探测；WM_NULL 什么都不做。窗口已销毁时调用失败，返回 0。
    let answered = unsafe {
        SendMessageTimeoutW(
            hwnd,
            WM_NULL,
            0,
            0,
            SMTO_NORMAL,
            WM_NULL_TIMEOUT_MS,
            &mut result,
        )
    } != 0;
    let ms = t0.elapsed().as_millis();
    let last_error = if answered {
        0
    } else {
        unsafe { GetLastError() }
    };
    let hung = unsafe { IsHungAppWindow(hwnd) } != 0;
    Some(WmNullProbe {
        answered,
        ms,
        hung,
        last_error,
    })
}

#[cfg(not(windows))]
fn probe_wm_null() -> Option<WmNullProbe> {
    None
}

/// 起一个后台线程：每 5 秒经 `run_on_main_thread` 往主线程投一个时间戳，
/// 最早一个没被执行的超过 10 秒记 `main_thread_lag`，全部执行完记 `main_thread_recovered`；
/// 同时对主窗口发 `SendMessageTimeout(WM_NULL)`。窗口收在托盘里或主线程落后时每 5 秒记一条
/// `tick`，否则每 60 秒记一条 `status`。
pub fn start_main_thread_watchdog<R: Runtime>(app: AppHandle<R>) {
    let spawned = std::thread::Builder::new()
        .name("f19-diag-watchdog".into())
        .spawn(move || watchdog_loop(app));
    match spawned {
        Ok(_) => event(
            "watchdog_started",
            format!(
                "tick_s={} lag_threshold_s={}",
                TICK.as_secs(),
                LAG_THRESHOLD.as_secs()
            ),
        ),
        Err(err) => event("watchdog_spawn_failed", format!("err={err}")),
    }
}

fn watchdog_loop<R: Runtime>(app: AppHandle<R>) {
    let mut seq: u64 = 0;
    let mut pending: VecDeque<(u64, Instant)> = VecDeque::new();
    let mut lag_since: Option<Instant> = None;
    let mut last_status = Instant::now();
    let mut last_schedule_err_log: Option<Instant> = None;
    let mut emit_ok_mark = EMIT_OK.load(Ordering::Relaxed);
    let mut emit_fail_mark = EMIT_FAIL.load(Ordering::Relaxed);
    loop {
        std::thread::sleep(TICK);

        // 先看之前投出去的探测有没有被主线程执行（本轮的还没投，不算）。
        let now = Instant::now();
        let acked = ACKED_SEQ.load(Ordering::Relaxed);
        while pending.front().is_some_and(|(p, _)| *p <= acked) {
            pending.pop_front();
        }
        let oldest_age = pending.front().map(|(_, t)| now.duration_since(*t));
        let lagging_now = oldest_age.is_some_and(|age| age >= LAG_THRESHOLD);
        let hidden = crate::tray::main_window_hidden_to_tray();
        let latency = LAST_ACK_LATENCY_MS.load(Ordering::Relaxed);
        let probe = probe_wm_null();
        let probe_text = probe
            .map(|p| p.describe())
            .unwrap_or_else(|| "wm_null=n/a".to_string());

        match (lag_since, lagging_now) {
            (None, true) => {
                lag_since = pending.front().map(|(_, t)| *t);
                event(
                    "main_thread_lag",
                    format!(
                        "oldest_unanswered_s={:.1} pending={} last_answered_seq={acked} hidden_to_tray={hidden} {probe_text}",
                        oldest_age.unwrap_or_default().as_secs_f64(),
                        pending.len()
                    ),
                );
            }
            (Some(since), false) => {
                lag_since = None;
                event(
                    "main_thread_recovered",
                    format!(
                        "stalled_s={:.1} last_ack_latency_ms={latency} pending={} hidden_to_tray={hidden} {probe_text}",
                        now.duration_since(since).as_secs_f64(),
                        pending.len()
                    ),
                );
            }
            _ => {}
        }

        let emit_ok = EMIT_OK.load(Ordering::Relaxed);
        let emit_fail = EMIT_FAIL.load(Ordering::Relaxed);
        let probe_slow = probe.is_some_and(|p| !p.answered || p.hung || p.ms >= WM_NULL_SLOW_MS);
        let detailed = hidden || lag_since.is_some() || probe_slow;
        if detailed || now.duration_since(last_status) >= STATUS_EVERY {
            event(
                if detailed { "tick" } else { "status" },
                format!(
                    "seq={seq} pending={} oldest_unanswered_s={:.1} last_ack_latency_ms={latency} hidden_to_tray={hidden} relay_emit_ok+={} relay_emit_fail+={} {probe_text}",
                    pending.len(),
                    oldest_age.map(|a| a.as_secs_f64()).unwrap_or(0.0),
                    emit_ok - emit_ok_mark,
                    emit_fail - emit_fail_mark,
                ),
            );
            emit_ok_mark = emit_ok;
            emit_fail_mark = emit_fail;
            last_status = now;
        }

        // 投下一个探测：主线程执行时记下从投出到执行花了多久。
        seq += 1;
        let s = seq;
        let sent = Instant::now();
        let scheduled = app.run_on_main_thread(move || {
            LAST_ACK_LATENCY_MS.store(sent.elapsed().as_millis() as u64, Ordering::Relaxed);
            ACKED_SEQ.fetch_max(s, Ordering::Relaxed);
        });
        match scheduled {
            Ok(()) => pending.push_back((s, sent)),
            Err(err) => {
                let due = last_schedule_err_log
                    .is_none_or(|t| sent.duration_since(t) >= EMIT_FAIL_LOG_EVERY);
                if due {
                    last_schedule_err_log = Some(sent);
                    event(
                        "run_on_main_thread_failed",
                        format!("seq={s} err={err:?} pending={}", pending.len()),
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        // 2026-12-20 = 20807 days after the epoch.
        assert_eq!(civil_from_days(20_807), (2026, 12, 20));
        assert_eq!(civil_from_days(11_016), (2000, 2, 29));
    }
}
