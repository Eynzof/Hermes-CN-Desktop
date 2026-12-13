//! Watchdog for the messaging gateway of the desktop-managed runtime.
//!
//! `supervisor.rs` keeps the dashboard process alive, but the messaging gateway
//! (Feishu, WeChat, ...) is a separate process that nothing restarted: it was
//! only started when the user saved an IM setup or clicked "重启网关". After an
//! app relaunch, a dashboard crash (the respawned dashboard comes back without a
//! gateway), or the gateway itself dying, IM stayed silent until the user
//! rescanned the QR code.
//!
//! This task polls the managed dashboard and:
//! - on every new dashboard instance (app start, supervisor respawn), starts the
//!   gateway when a messaging platform is enabled and configured;
//! - restarts a gateway that was running and exited unexpectedly, with backoff
//!   and an attempt cap;
//! - leaves a gateway alone after a planned stop (`hermes gateway stop`,
//!   `/api/gateway/stop`): the kernel then writes `gateway_state: stopped`, while
//!   an unexpected signal or a kill leaves `running` behind for a dead PID.
//!
//! It starts the gateway the same way the status-bar button does
//! (`POST /api/gateway/restart`), so the kernel keeps owning the process.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::Manager;

use crate::connection::ConnectionMode;
use crate::state::AppState;

const POLL_INTERVAL: Duration = Duration::from_secs(10);
/// A gateway that stays up this long clears the retry counter.
const STABLE_RESET: Duration = Duration::from_secs(600);
/// Wait after the n-th consecutive attempt before the next one may run.
const BACKOFF: [Duration; 5] = [
    Duration::from_secs(10),
    Duration::from_secs(30),
    Duration::from_secs(60),
    Duration::from_secs(120),
    Duration::from_secs(300),
];
pub const MAX_ATTEMPTS: u32 = BACKOFF.len() as u32;
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);
const RESTART_ACTION: &str = "gateway-restart";

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

/// Called when the app tears its runtime down, so the watchdog never revives a
/// gateway that is being stopped on purpose.
pub fn mark_shutting_down() {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
}

const LOG_FILE: &str = "gateway-watchdog.log";
const LOG_MAX_BYTES: u64 = 512 * 1024;

/// Log through `log` and append to `<runtime root>/logs/gateway-watchdog.log`.
/// The desktop logger only reaches stderr, so without the file a user could not
/// send back why their gateway was restarted; the debug bundle collects that
/// directory as `logs/desktop`.
fn record(level: log::Level, message: &str) {
    log::log!(level, "Gateway watchdog: {message}");
    let dir = crate::process::runtime::runtime_root().join("logs");
    let path = dir.join(LOG_FILE);
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > LOG_MAX_BYTES) {
        let _ = std::fs::rename(&path, dir.join(format!("{LOG_FILE}.1")));
    }
    let line = format!(
        "{} {level} {message}\n",
        utc_timestamp(std::time::SystemTime::now())
    );
    let _ = std::fs::create_dir_all(&dir).and_then(|_| {
        use std::io::Write;
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?
            .write_all(line.as_bytes())
    });
}

/// `YYYY-MM-DDTHH:MM:SSZ` without pulling in a date crate.
fn utc_timestamp(now: std::time::SystemTime) -> String {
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

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .expect("valid gateway watchdog HTTP client")
});

/// What one poll saw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Observation {
    Running,
    /// Starting, draining, or a restart action still in flight: hands off.
    Busy,
    Down {
        /// `gateway_state` from `gateway_state.json` (not the dashboard's
        /// reconciled view, which reports `stopped` for a dead PID either way).
        raw_state: Option<String>,
        exit_reason: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Idle,
    Start {
        reason: String,
        attempt: u32,
    },
    /// Backing off before the next attempt.
    Wait,
    /// Attempt cap reached; first report only.
    Paused,
    /// The gateway was stopped on request; first report only.
    PlannedStop,
}

#[derive(Debug, Default)]
pub struct Watchdog {
    /// The gateway should be running.
    want: bool,
    /// Seen running since the last start attempt (or instance change).
    seen_running: bool,
    running_since: Option<Instant>,
    attempts: u32,
    next_allowed: Option<Instant>,
    paused_reported: bool,
    startup_reason: Option<String>,
}

impl Watchdog {
    /// A new dashboard process came up: forget per-process observations.
    /// The retry budget carries over, so a crash loop still ends at the cap.
    pub fn new_instance(&mut self) {
        self.want = false;
        self.seen_running = false;
        self.running_since = None;
        self.next_allowed = None;
        self.startup_reason = None;
    }

    /// Messaging platforms are enabled for this instance: bring the gateway up.
    pub fn want_for_startup(&mut self, reason: String) {
        self.want = true;
        self.startup_reason = Some(reason);
    }

    pub fn observe(&mut self, obs: &Observation, now: Instant) -> Decision {
        match obs {
            Observation::Running => {
                // Running means somebody wants it, including a manual start.
                self.want = true;
                self.startup_reason = None;
                if !self.seen_running {
                    self.seen_running = true;
                    self.running_since = Some(now);
                }
                if self
                    .running_since
                    .is_some_and(|since| now.duration_since(since) >= STABLE_RESET)
                {
                    self.attempts = 0;
                    self.next_allowed = None;
                    self.paused_reported = false;
                }
                Decision::Idle
            }
            Observation::Busy => Decision::Idle,
            Observation::Down {
                raw_state,
                exit_reason,
            } => {
                self.running_since = None;
                if !self.want {
                    return Decision::Idle;
                }
                if self.seen_running && raw_state.as_deref() == Some("stopped") {
                    self.want = false;
                    self.seen_running = false;
                    return Decision::PlannedStop;
                }
                let was_running = std::mem::replace(&mut self.seen_running, false);
                if self.attempts >= MAX_ATTEMPTS {
                    if self.paused_reported {
                        return Decision::Wait;
                    }
                    self.paused_reported = true;
                    return Decision::Paused;
                }
                if self.next_allowed.is_some_and(|at| now < at) {
                    return Decision::Wait;
                }
                let reason = match self.startup_reason.take() {
                    Some(reason) => reason,
                    None => down_reason(was_running, raw_state.as_deref(), exit_reason.as_deref()),
                };
                self.attempts += 1;
                self.next_allowed = Some(now + BACKOFF[(self.attempts - 1) as usize]);
                Decision::Start {
                    reason,
                    attempt: self.attempts,
                }
            }
        }
    }
}

fn down_reason(was_running: bool, raw_state: Option<&str>, exit_reason: Option<&str>) -> String {
    let state = raw_state.unwrap_or("unknown");
    let exit = exit_reason.unwrap_or("none recorded");
    if was_running {
        format!("gateway exited unexpectedly (state file: {state}, exit reason: {exit}; killed, crashed or signalled)")
    } else {
        format!("gateway is still not running after the last start (state file: {state}, exit reason: {exit})")
    }
}

/// Classify `/api/status` plus the raw state file.
pub fn classify(status: &Value, restart_action_running: bool, raw: Option<&Value>) -> Observation {
    if status.get("gateway_running").and_then(Value::as_bool) == Some(true) {
        return Observation::Running;
    }
    let state = status.get("gateway_state").and_then(Value::as_str);
    if restart_action_running || matches!(state, Some("starting" | "draining" | "stopping")) {
        return Observation::Busy;
    }
    let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_string);
    let exit_reason = text(status.get("gateway_exit_reason"))
        .or_else(|| text(raw.and_then(|r| r.get("exit_reason"))));
    Observation::Down {
        raw_state: text(raw.and_then(|r| r.get("gateway_state"))),
        exit_reason,
    }
}

/// Enabled and configured messaging platforms from `/api/messaging/platforms`.
pub fn enabled_platforms(body: &Value) -> Vec<String> {
    body.get("platforms")
        .and_then(Value::as_array)
        .map(|platforms| {
            platforms
                .iter()
                .filter(|p| {
                    p.get("enabled").and_then(Value::as_bool) == Some(true)
                        && p.get("configured").and_then(Value::as_bool) == Some(true)
                })
                .filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// The kernel's own `gateway_state.json`. Kernels up to 0.21 (Desktop 0.9.7 and
/// earlier) write it to the Desktop gateway runtime dir, 0.23+ to HERMES_HOME;
/// read whichever was written last so one Desktop works with either kernel.
fn read_state_file(hermes_home: &str) -> Option<Value> {
    newest_state_file(&[
        Path::new(hermes_home).join("gateway_state.json"),
        crate::process::runtime::gateway_runtime_dir().join("gateway_state.json"),
    ])
}

fn newest_state_file(candidates: &[std::path::PathBuf]) -> Option<Value> {
    candidates
        .iter()
        .filter_map(|path| {
            let modified = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
            let value = serde_json::from_str::<Value>(&std::fs::read_to_string(path).ok()?).ok()?;
            Some((modified, value))
        })
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, value)| value)
}

fn request(
    method: reqwest::Method,
    api_base: &str,
    path: &str,
    token: Option<&str>,
) -> reqwest::RequestBuilder {
    let url = format!("{}{}", api_base.trim_end_matches('/'), path);
    let mut req = CLIENT.request(method, url);
    if let Some(token) = token {
        req = req
            .header("Authorization", format!("Bearer {token}"))
            .header("X-Hermes-Session-Token", token);
    }
    req
}

async fn get_json(api_base: &str, path: &str, token: Option<&str>) -> Result<Value, String> {
    let resp = request(reqwest::Method::GET, api_base, path, token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("{path} -> HTTP {}", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

struct Snapshot {
    api_base: String,
    token: Option<String>,
    hermes_home: String,
    instance: (String, u32),
}

fn snapshot(state: &AppState) -> Option<Snapshot> {
    let mut inner = state.inner.lock().ok()?;
    if inner.connection_mode != ConnectionMode::Managed
        || inner.dashboard_restart_in_flight
        || inner.app_update_in_flight
        || inner.api_base_url.trim().is_empty()
    {
        return None;
    }
    if crate::desktop_control::read().managed_runtime_desired_state
        != crate::desktop_control::ManagedRuntimeDesiredState::Running
    {
        return None;
    }
    let api_base = inner.api_base_url.clone();
    let token = inner.session_token.clone();
    let hermes_home = inner.hermes_home.clone();
    let handle = inner.dashboard_handle.as_mut()?;
    if !handle.owns_process {
        return None;
    }
    let pid = handle
        .child
        .as_ref()
        .map(|child| child.id())
        .or(handle.attached_pid)
        .unwrap_or(0);
    Some(Snapshot {
        instance: (api_base.clone(), pid),
        api_base,
        token,
        hermes_home,
    })
}

pub async fn watch_managed_gateway(app: tauri::AppHandle) {
    let mut ticker = tokio::time::interval(POLL_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut watchdog = Watchdog::default();
    let mut instance: Option<(String, u32)> = None;
    let mut startup_checked = false;

    loop {
        ticker.tick().await;
        if SHUTTING_DOWN.load(Ordering::SeqCst) {
            return;
        }
        let Some(snap) = snapshot(&app.state::<AppState>()) else {
            continue;
        };
        if instance.as_ref() != Some(&snap.instance) {
            instance = Some(snap.instance.clone());
            watchdog.new_instance();
            startup_checked = false;
        }
        let token = snap.token.as_deref();
        // Fails while the dashboard is still booting; try again next tick.
        let Ok(status) = get_json(&snap.api_base, "/api/status", token).await else {
            continue;
        };

        if !startup_checked {
            match get_json(&snap.api_base, "/api/messaging/platforms", token).await {
                Ok(body) => {
                    startup_checked = true;
                    let enabled = enabled_platforms(&body);
                    if !enabled.is_empty() {
                        watchdog.want_for_startup(format!(
                            "kernel started with enabled messaging platforms {enabled:?} and no gateway"
                        ));
                    }
                }
                Err(e) => {
                    log::debug!("Gateway watchdog: platform list not ready: {e}");
                    continue;
                }
            }
        }

        let gateway_running = status.get("gateway_running").and_then(Value::as_bool) == Some(true);
        let action_running = if gateway_running {
            false
        } else {
            get_json(
                &snap.api_base,
                &format!("/api/actions/{RESTART_ACTION}/status?lines=0"),
                token,
            )
            .await
            .ok()
            .and_then(|v| v.get("running").and_then(Value::as_bool))
            .unwrap_or(false)
        };
        let raw = if gateway_running {
            None
        } else {
            read_state_file(&snap.hermes_home)
        };
        let observation = classify(&status, action_running, raw.as_ref());

        match watchdog.observe(&observation, Instant::now()) {
            Decision::Start { reason, attempt } => {
                if SHUTTING_DOWN.load(Ordering::SeqCst) {
                    return;
                }
                record(
                    log::Level::Warn,
                    &format!("{reason}; starting gateway (attempt {attempt}/{MAX_ATTEMPTS})"),
                );
                match request(reqwest::Method::POST, &snap.api_base, "/api/gateway/restart", token)
                    .json(&serde_json::json!({}))
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => {
                        record(log::Level::Info, "start requested");
                    }
                    Ok(resp) => record(
                        log::Level::Warn,
                        &format!("start request returned HTTP {}", resp.status()),
                    ),
                    Err(e) => record(log::Level::Warn, &format!("start request failed: {e}")),
                }
            }
            Decision::Paused => record(
                log::Level::Error,
                &format!("gateway failed to stay up after {MAX_ATTEMPTS} attempts; pausing automatic restarts until it runs again"),
            ),
            Decision::PlannedStop => record(
                log::Level::Info,
                "gateway was stopped on request; not restarting it",
            ),
            Decision::Idle | Decision::Wait => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn down(raw: Option<&str>) -> Observation {
        Observation::Down {
            raw_state: raw.map(str::to_string),
            exit_reason: None,
        }
    }

    #[test]
    fn idle_without_enabled_platforms() {
        let mut wd = Watchdog::default();
        assert_eq!(wd.observe(&down(None), Instant::now()), Decision::Idle);
    }

    #[test]
    fn starts_on_startup_when_platforms_enabled() {
        let mut wd = Watchdog::default();
        wd.want_for_startup("platforms [feishu]".into());
        match wd.observe(&down(Some("stopped")), Instant::now()) {
            Decision::Start { reason, attempt } => {
                assert_eq!(attempt, 1);
                assert!(reason.contains("feishu"));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn restarts_after_unexpected_exit() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        assert_eq!(wd.observe(&Observation::Running, t), Decision::Idle);
        match wd.observe(&down(Some("running")), t) {
            Decision::Start { reason, attempt: 1 } => assert!(reason.contains("unexpectedly")),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn respects_planned_stop_until_running_again() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.observe(&Observation::Running, t);
        assert_eq!(wd.observe(&down(Some("stopped")), t), Decision::PlannedStop);
        assert_eq!(
            wd.observe(&down(Some("stopped")), t + Duration::from_secs(60)),
            Decision::Idle
        );
        // A manual start re-arms the watchdog.
        wd.observe(&Observation::Running, t + Duration::from_secs(70));
        assert!(matches!(
            wd.observe(&down(Some("running")), t + Duration::from_secs(80)),
            Decision::Start { .. }
        ));
    }

    #[test]
    fn failed_start_is_retried_not_treated_as_planned_stop() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.want_for_startup("x".into());
        assert!(matches!(
            wd.observe(&down(Some("stopped")), t),
            Decision::Start { attempt: 1, .. }
        ));
        // Never seen running since the attempt: "stopped" is the old file, retry.
        assert_eq!(
            wd.observe(&down(Some("stopped")), t + Duration::from_secs(5)),
            Decision::Wait
        );
        assert!(matches!(
            wd.observe(&down(Some("stopped")), t + Duration::from_secs(11)),
            Decision::Start { attempt: 2, .. }
        ));
    }

    #[test]
    fn backs_off_and_pauses_at_cap() {
        let mut wd = Watchdog::default();
        let mut t = Instant::now();
        wd.want_for_startup("x".into());
        let mut starts = 0;
        for _ in 0..200 {
            match wd.observe(&down(Some("startup_failed")), t) {
                Decision::Start { attempt, .. } => {
                    starts += 1;
                    assert_eq!(attempt, starts);
                }
                Decision::Paused => break,
                _ => {}
            }
            t += Duration::from_secs(10);
        }
        assert_eq!(starts, MAX_ATTEMPTS);
        assert_eq!(
            wd.observe(&down(Some("startup_failed")), t + Duration::from_secs(3600)),
            Decision::Wait
        );
    }

    #[test]
    fn stable_run_resets_counter() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.observe(&Observation::Running, t);
        for i in 0..MAX_ATTEMPTS {
            let at = t + Duration::from_secs(1000 * u64::from(i + 1));
            assert!(matches!(
                wd.observe(&down(Some("running")), at),
                Decision::Start { .. }
            ));
            wd.observe(&Observation::Running, at + Duration::from_secs(1));
        }
        let later = t + Duration::from_secs(1000 * u64::from(MAX_ATTEMPTS + 1));
        wd.observe(&Observation::Running, later);
        wd.observe(&Observation::Running, later + STABLE_RESET);
        assert!(matches!(
            wd.observe(
                &down(Some("running")),
                later + STABLE_RESET + Duration::from_secs(1)
            ),
            Decision::Start { attempt: 1, .. }
        ));
    }

    #[test]
    fn busy_states_are_left_alone() {
        let mut wd = Watchdog::default();
        wd.want_for_startup("x".into());
        let status = json!({"gateway_running": false, "gateway_state": "starting"});
        let obs = classify(&status, false, None);
        assert_eq!(obs, Observation::Busy);
        assert_eq!(wd.observe(&obs, Instant::now()), Decision::Idle);
        let obs = classify(
            &json!({"gateway_running": false, "gateway_state": "stopped"}),
            true,
            None,
        );
        assert_eq!(obs, Observation::Busy);
    }

    #[test]
    fn classify_reads_raw_state_file() {
        let status = json!({"gateway_running": false, "gateway_state": "stopped", "gateway_exit_reason": null});
        let raw = json!({"gateway_state": "running", "exit_reason": "boom"});
        assert_eq!(
            classify(&status, false, Some(&raw)),
            Observation::Down {
                raw_state: Some("running".into()),
                exit_reason: Some("boom".into())
            }
        );
        assert_eq!(
            classify(&json!({"gateway_running": true}), false, None),
            Observation::Running
        );
    }

    #[test]
    fn newest_state_file_wins_across_kernel_layouts() {
        let dir = std::env::temp_dir().join(format!("gw-watchdog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("old.json");
        let new = dir.join("new.json");
        std::fs::write(&old, r#"{"gateway_state":"stopped"}"#).unwrap();
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&new, r#"{"gateway_state":"running"}"#).unwrap();
        let missing = dir.join("missing.json");
        let got = newest_state_file(&[old.clone(), missing, new.clone()]).unwrap();
        assert_eq!(got["gateway_state"], "running");
        assert!(newest_state_file(&[dir.join("nope.json")]).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn utc_timestamp_formats_known_instants() {
        let at = |secs| utc_timestamp(std::time::UNIX_EPOCH + Duration::from_secs(secs));
        assert_eq!(at(0), "1970-01-01T00:00:00Z");
        assert_eq!(at(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(at(1_797_163_323), "2026-12-13T12:02:03Z");
    }

    #[test]
    fn enabled_platforms_needs_enabled_and_configured() {
        let body = json!({"platforms": [
            {"id": "feishu", "enabled": true, "configured": true},
            {"id": "weixin", "enabled": true, "configured": false},
            {"id": "telegram", "enabled": false, "configured": true},
        ]});
        assert_eq!(enabled_platforms(&body), vec!["feishu".to_string()]);
        assert!(enabled_platforms(&json!({})).is_empty());
    }
}
