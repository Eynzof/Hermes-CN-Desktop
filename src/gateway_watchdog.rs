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
//!   gateway when a messaging platform is enabled and configured, or when a
//!   profile is a Bot Mode agent (see below);
//! - restarts a gateway that was running and exited unexpectedly, with backoff
//!   and an attempt cap;
//! - leaves a gateway alone after a planned stop (`hermes gateway stop`,
//!   `/api/gateway/stop`): the kernel then writes `gateway_state: stopped`, while
//!   an unexpected signal or a kill leaves `running` behind for a dead PID.
//!
//! It starts the gateway the same way the status-bar button does
//! (`POST /api/gateway/restart`), so the kernel keeps owning the process.
//!
//! Kernels from v1.0 can also run a sessions-only gateway
//! (`gateway run --idle-exit --sessions-only`) that serves sessions but no
//! messaging platform. Its `gateway_state.json` reads `running` like a full
//! gateway's; only the argv in `gateway.pid` tells them apart. When the
//! messaging gateway is wanted and that slot is held by a sessions-only
//! gateway, the watchdog replaces it with `gateway run --replace` (the
//! sessions-only owner then exits cleanly). Older kernels never write that
//! flag, so this path stays inert for them.
//!
//! Bot Mode agents (profiles whose `profile.yaml` carries
//! `ui_meta['hermes-bots']`) message each other through the gateway: v1.0
//! kernels deliver `message_agent` only to the profile's authority, the gateway
//! that serves it, and answer `runtime_unavailable` when none runs. Hosted group
//! rooms also live in the gateway. So while any such profile exists the gateway
//! is kept up even with no messaging platform, and a profile that becomes a bot
//! while the kernel runs brings it up on the next poll. Users with neither keep
//! today's behaviour: no gateway is started for them.
//!
//! v1.0 kernels run one gateway per install, started from the default
//! profile's home (the runtime's HERMES root), and it serves every profile. A
//! dashboard whose HERMES_HOME is a named profile (the app was launched on
//! that profile) cannot start it: the kernel refuses a gateway of a named
//! profile's own. So the watchdog reads the gateway's files from the root and,
//! for such a dashboard, starts the gateway from the root itself.
//!
//! On such a profile `hermes gateway stop` does not stop that gateway: the
//! kernel parks the profile (writes `gateway.parked` into its home) and the
//! root gateway goes on serving the other profiles. The dashboard then reports
//! no gateway while the root's state file still says `running`, and starting
//! the root gateway again does not serve the profile. While the profile is
//! parked the watchdog reports a stop on request for it (the group list offers
//! "启动群聊服务", `start_for_named_profile`, which unparks it) and supervises
//! the root gateway from its state file instead, for the other profiles: up
//! after a launch, back after a crash, left alone after a stop on request.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant, SystemTime};

use serde_json::Value;
use tauri::Manager;
use tokio::sync::Notify;

use crate::connection::ConnectionMode;
use crate::process::gateway_stop::{
    stop_gateways, stop_gateways_with_leftover_grace, Stopped, Target,
};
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
/// How often the app itself stopped the gateway while it keeps running.
static STOPS_BY_APP: AtomicU64 = AtomicU64::new(0);
static WAKE_NOTIFY: LazyLock<Notify> = LazyLock::new(Notify::new);
static WAKE_RESET_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Wake the gateway watchdog immediately (e.g. OS resume, network online, or
/// manual reconnect click) and clear any active backoff or `Paused` lockout so
/// the messaging gateway recovers immediately instead of waiting up to 300s.
pub fn trigger_wake(reason: &str) {
    record(
        log::Level::Info,
        &format!("wake requested ({reason}); clearing backoff and probing immediately"),
    );
    WAKE_RESET_REQUESTED.store(true, Ordering::SeqCst);
    WAKE_NOTIFY.notify_one();
}

/// The app stops the gateway but keeps running: before a dashboard restart, or
/// when the dashboard then did not stop and an update was cancelled. Without
/// this the `stopped` that gateway writes reads as the user's stop, and it is
/// not brought back.
pub fn note_gateway_stopped_by_app() {
    STOPS_BY_APP.fetch_add(1, Ordering::SeqCst);
}

/// Called when the app tears its runtime down, so the watchdog never revives a
/// gateway that is being stopped on purpose.
/// What the watchdog is doing about the gateway, for the UI (the group list
/// says "群聊服务启动中" instead of showing no rooms while it comes up).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// No gateway wanted (no messaging platform, no bot profile), or no
    /// managed kernel to watch.
    Off = 0,
    /// Wanted and not seen running yet: starting, or backing off between
    /// attempts.
    Starting = 1,
    Running = 2,
    /// Gave up after the attempt cap until the gateway is started by hand.
    Paused = 3,
    /// Stopped on request; not restarted.
    Stopped = 4,
}

static PHASE: AtomicU8 = AtomicU8::new(Phase::Off as u8);

/// The phase the watchdog last published.
pub fn phase() -> Phase {
    match PHASE.load(Ordering::SeqCst) {
        1 => Phase::Starting,
        2 => Phase::Running,
        3 => Phase::Paused,
        4 => Phase::Stopped,
        _ => Phase::Off,
    }
}

fn publish(phase: Phase) {
    PHASE.store(phase as u8, Ordering::SeqCst);
}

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
    /// A sessions-only gateway holds the slot: no messaging platform runs.
    SessionsOnly {
        pid: u32,
    },
    Running,
    /// A gateway started for this app by a kernel other than the bundled
    /// one (left over from the previous version) holds the slot.
    Outdated {
        pid: u32,
    },
    /// Starting, draining, or a restart action still in flight: hands off.
    Busy,
    Down {
        /// `gateway_state` from `gateway_state.json` (not the dashboard's
        /// reconciled view, which reports `stopped` for a dead PID either way).
        raw_state: Option<String>,
        exit_reason: Option<String>,
        /// `restart_requested` from the state file: the stop was part of a restart.
        restart_requested: bool,
        /// When that file was last written.
        written: Option<SystemTime>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Idle,
    Start {
        reason: String,
        attempt: u32,
        /// Start with `gateway run --replace` instead of the dashboard's
        /// restart action: a sessions-only gateway must be taken over.
        replace: bool,
    },
    /// Backing off before the next attempt.
    Wait,
    /// Attempt cap reached; first report only.
    Paused,
    /// The gateway was stopped on request; first report only.
    PlannedStop,
    /// Stop an outdated gateway; the bundled kernel's starts after it.
    Retire {
        pid: u32,
        force: bool,
    },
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
    /// Wall-clock time of the last start request, to tell a state file the
    /// kernel rewrote after it from one left over from before.
    last_start: Option<SystemTime>,
    /// The gateway was seen stopped on request (the user's stop). Survives a
    /// new dashboard instance, so a kernel crash does not undo it; cleared
    /// once the gateway runs again.
    stopped_on_request: bool,
    /// An outdated gateway being stopped, and how many polls asked so far.
    retiring: Option<(u32, u32)>,
    /// Our last start request has not shown up as a running gateway (nor
    /// failed) yet. A gateway seen running while this is false was started
    /// by hand.
    awaiting_start: bool,
}

impl Watchdog {
    /// A new dashboard process came up: forget per-process observations.
    /// The retry budget carries over, so a crash loop still ends at the cap.
    ///
    /// Between instances the desktop itself stops the gateway (the preflight
    /// before a dashboard spawn) and that stop writes `stopped` like a user's
    /// stop would. Forget the last start request so the new instance does not
    /// read that file as a stop that came after it.
    pub fn new_instance(&mut self) {
        self.want = false;
        self.seen_running = false;
        self.running_since = None;
        self.next_allowed = None;
        self.startup_reason = None;
        self.last_start = None;
    }

    /// Whether a gateway is wanted now.
    pub fn wants(&self) -> bool {
        self.want
    }

    /// System wake or network recovery: clear long backoff (up to 300s) and
    /// recover from `Paused` so the gateway is retried immediately. Honors an
    /// explicit manual `stopped_on_request`.
    pub fn on_system_wake(&mut self) {
        if self.stopped_on_request {
            return;
        }
        self.next_allowed = None;
        if self.paused_reported || self.attempts >= MAX_ATTEMPTS {
            self.attempts = 0;
            self.paused_reported = false;
        }
    }

    pub fn phase(&self) -> Phase {
        if self.stopped_on_request {
            Phase::Stopped
        } else if self.seen_running {
            Phase::Running
        } else if !self.want {
            Phase::Off
        } else if self.paused_reported {
            Phase::Paused
        } else {
            Phase::Starting
        }
    }

    /// Messaging platforms are enabled, or a profile is a bot: bring the
    /// gateway up, unless the user stopped it.
    pub fn want_for_startup(&mut self, reason: String) {
        if self.stopped_on_request {
            return;
        }
        self.want = true;
        self.startup_reason = Some(reason);
    }

    pub fn observe(&mut self, obs: &Observation, now: Instant) -> Decision {
        match obs {
            Observation::Running => {
                // Running means somebody wants it, including a manual start.
                self.want = true;
                self.stopped_on_request = false;
                self.retiring = None;
                self.startup_reason = None;
                if !self.seen_running {
                    self.seen_running = true;
                    self.running_since = Some(now);
                    // Started by hand (we were not waiting for our own start,
                    // or we had given up): the user gets a fresh budget.
                    let by_hand = !self.awaiting_start || self.attempts >= MAX_ATTEMPTS;
                    self.awaiting_start = false;
                    if by_hand && self.attempts > 0 {
                        self.attempts = 0;
                        self.next_allowed = None;
                        self.paused_reported = false;
                    }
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
            Observation::Outdated { pid } => {
                // Its stop writes `stopped` like a user's would: forget our
                // last start so that is not read as a stop on request.
                self.seen_running = false;
                self.running_since = None;
                self.last_start = None;
                let polls = match self.retiring {
                    Some((retiring, polls)) if retiring == *pid => polls + 1,
                    _ => 1,
                };
                self.retiring = Some((*pid, polls));
                Decision::Retire {
                    pid: *pid,
                    force: polls > RETIRE_GRACE_POLLS,
                }
            }
            Observation::SessionsOnly { pid } => {
                // Not the messaging gateway: it neither counts as running nor
                // creates the wish for one.
                self.running_since = None;
                self.seen_running = false;
                if !self.want {
                    return Decision::Idle;
                }
                let reason = match self.startup_reason.clone() {
                    Some(reason) => format!("{reason}; a sessions-only gateway (pid {pid}) holds the gateway slot"),
                    None => format!("a sessions-only gateway (pid {pid}) holds the gateway slot, so no messaging platform is connected"),
                };
                self.start(reason, true, now)
            }
            Observation::Down {
                raw_state,
                exit_reason,
                restart_requested,
                written,
            } => {
                self.running_since = None;
                // Whatever our last request did, it is over.
                self.awaiting_start = false;
                if !self.want {
                    return Decision::Idle;
                }
                // The kernel writes `stopped` only for a planned stop (a failed
                // start writes `startup_failed`). It counts when we saw the
                // gateway run, or when the file was rewritten after our last
                // start request: a stop that came before the next poll.
                let rewritten_since_start = matches!(
                    (written, self.last_start),
                    (Some(written), Some(start)) if *written > start
                );
                if (self.seen_running || rewritten_since_start)
                    && is_planned_stop(
                        raw_state.as_deref(),
                        exit_reason.as_deref(),
                        *restart_requested,
                    )
                {
                    self.want = false;
                    self.seen_running = false;
                    self.stopped_on_request = true;
                    return Decision::PlannedStop;
                }
                let was_running = std::mem::replace(&mut self.seen_running, false);
                let reason = match self.startup_reason.clone() {
                    Some(reason) => reason,
                    None => down_reason(was_running, raw_state.as_deref(), exit_reason.as_deref()),
                };
                self.start(reason, false, now)
            }
        }
    }

    /// The start just decided is not needed: no messaging platform is enabled
    /// and no profile is a bot (the gateway that went away was one a scheduled
    /// task started on demand, which the kernel starts again when the next task
    /// fires). Give the attempt back and stop wanting a gateway.
    pub fn stand_down(&mut self) {
        self.want = false;
        self.seen_running = false;
        self.running_since = None;
        self.attempts = self.attempts.saturating_sub(1);
        self.next_allowed = None;
    }

    /// Spend one attempt from the budget, honouring backoff and the cap.
    fn start(&mut self, reason: String, replace: bool, now: Instant) -> Decision {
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
        self.startup_reason = None;
        self.last_start = Some(SystemTime::now());
        self.awaiting_start = true;
        self.attempts += 1;
        self.next_allowed = Some(now + BACKOFF[(self.attempts - 1) as usize]);
        Decision::Start {
            reason,
            attempt: self.attempts,
            replace,
        }
    }
}

/// `stopped` is a planned stop. So is a stop whose drain wedged: v1.0 kernels
/// then force the exit after 60 s and write `degraded` with exit reason
/// `shutdown_watchdog` (seen when a stop lands while a platform is still
/// connecting). A wedged restart drain records `restart_requested` and is not
/// a stop.
fn is_planned_stop(
    raw_state: Option<&str>,
    exit_reason: Option<&str>,
    restart_requested: bool,
) -> bool {
    match raw_state {
        Some("stopped") => true,
        Some("degraded") => exit_reason == Some("shutdown_watchdog") && !restart_requested,
        _ => false,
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

/// Classify `/api/status` plus the raw state file. `sessions_only` is the pid
/// of a live sessions-only gateway, if `gateway.pid` names one.
pub fn classify(
    status: &Value,
    restart_action_running: bool,
    raw: Option<&Value>,
    raw_written: Option<SystemTime>,
    sessions_only: Option<u32>,
) -> Observation {
    if status.get("gateway_running").and_then(Value::as_bool) == Some(true) {
        let reported = status
            .get("gateway_pid")
            .and_then(Value::as_u64)
            .and_then(|pid| u32::try_from(pid).ok());
        return match sessions_only {
            Some(pid) if reported.is_none_or(|reported| reported == pid) => {
                Observation::SessionsOnly { pid }
            }
            _ => Observation::Running,
        };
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
        restart_requested: raw
            .and_then(|r| r.get("restart_requested"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        exit_reason,
        written: raw_written,
    }
}

/// What the root gateway is doing, from its state file alone: the dashboard of
/// a parked named profile reports no gateway whatever the root gateway does
/// (see the module docs). `pid_alive`: the process the file names still runs.
pub fn root_observation(
    raw: Option<&Value>,
    raw_written: Option<SystemTime>,
    pid_alive: bool,
) -> Observation {
    let state = raw
        .and_then(|r| r.get("gateway_state"))
        .and_then(Value::as_str);
    if pid_alive {
        match state {
            Some("running" | "degraded") => return Observation::Running,
            Some("starting" | "draining" | "stopping") => return Observation::Busy,
            _ => {}
        }
    }
    classify(&Value::Null, false, raw, raw_written, None)
}

/// Polls an outdated gateway gets to exit on SIGTERM before it is killed.
const RETIRE_GRACE_POLLS: u32 = 3;

/// A running gateway (`Running`) is `Outdated` when the reported pid is the
/// outdated gateway found for this app.
pub fn mark_outdated(
    observation: Observation,
    status: &Value,
    outdated: Option<u32>,
) -> Observation {
    let reported = status
        .get("gateway_pid")
        .and_then(Value::as_u64)
        .and_then(|pid| u32::try_from(pid).ok());
    match (observation, outdated) {
        (Observation::Running, Some(pid)) if reported.is_none_or(|reported| reported == pid) => {
            Observation::Outdated { pid }
        }
        (observation, _) => observation,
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

/// `profile.yaml` key that marks a profile as a Bot Mode agent
/// (`ui_meta['hermes-bots']`, a mapping), as the kernel's `bots/roster_probe.py`
/// reads it.
const BOT_META_KEY: &str = "hermes-bots";

/// Where `profile delete` records deleted profiles, under `profiles/`
/// (the kernel's `_DELETED_PROFILES_DIR`).
const DELETED_PROFILES_DIR: &str = ".deleted";

/// The file `hermes -p <name> gateway stop` writes into a named profile's home
/// to park it (the kernel's `parked_marker_path`); `gateway start` removes it.
const PARKED_MARKER: &str = "gateway.parked";

/// The runtime's HERMES root: where v1.0 kernels run the one gateway that
/// serves every profile, and where it writes its files.
pub fn gateway_home() -> String {
    crate::process::runtime::hermes_home_dir()
        .to_string_lossy()
        .to_string()
}

/// `hermes_home` is a named profile under `root` (`<root>/profiles/<name>`),
/// not the root itself.
pub fn is_named_profile_home(hermes_home: &str, root: &str) -> bool {
    let home = Path::new(hermes_home);
    home.file_name().is_some()
        && home.parent().is_some_and(|parent| {
            crate::process::dashboard::same_path(
                &parent.to_string_lossy(),
                &Path::new(root).join("profiles").to_string_lossy(),
            )
        })
}

/// The named profile at `hermes_home` is parked (see the module docs).
pub fn profile_is_parked(hermes_home: &str) -> bool {
    Path::new(hermes_home).join(PARKED_MARKER).exists()
}

/// The home a `gateway stop` before a dashboard spawn must run as, so that it
/// stops the gateway instead of parking the profile: the named profile's own
/// home only while a gateway of its own runs for it (older kernels, or one
/// left from them), else the root.
pub fn stop_home_for<'a>(hermes_home: &'a str, root: &'a str, has_own_gateway: bool) -> &'a str {
    if has_own_gateway || !is_named_profile_home(hermes_home, root) {
        hermes_home
    } else {
        root
    }
}

/// Homes whose app-started gateways go away with the app: the dashboard's and,
/// for a named profile, the root's (where v1.0 kernels run the gateway).
pub fn exit_cleanup_homes(hermes_home: &str, root: &str) -> Vec<String> {
    let mut homes = vec![hermes_home.to_string()];
    if !crate::process::dashboard::same_path(hermes_home, root) {
        homes.push(root.to_string());
    }
    homes
}

/// How long app exit waits for the gateways it signalled to end before the
/// last sweep of kanban workers (a gateway drains its adapters first). On
/// Windows one still running then is ended outright.
const GATEWAY_EXIT_WAIT: Duration = Duration::from_secs(5);
/// Fast OS-shutdown (`WM_ENDSESSION`) wait cap so total shutdown stays <= 3.5s.
const GATEWAY_FAST_EXIT_WAIT: Duration = Duration::from_millis(1200);
const GATEWAY_FAST_LEFTOVER_GRACE: Duration = Duration::from_millis(200);
/// Windows: how long an outdated gateway, or one in the way of a new kernel,
/// gets to shut down. Nobody is waiting for the app to close here.
pub(crate) const GATEWAY_REPLACE_WAIT: Duration = Duration::from_secs(10);

pub(crate) fn record_gateway_stop(what: &str, stopped: &Stopped) {
    let how = if stopped.graceful {
        "shut down"
    } else {
        "did not shut down and was ended"
    };
    record(
        log::Level::Info,
        &format!(
            "{what}: gateway pid {} {how} after {} ms",
            stopped.pid,
            stopped.took.as_millis()
        ),
    );
}

/// Fast OS-shutdown (`WM_ENDSESSION`) gateway teardown with a <= 1.5s budget.
pub fn stop_app_gateways_for_fast_exit(hermes_home: &str) {
    let root = gateway_home();
    let homes = exit_cleanup_homes(hermes_home, &root);
    if cfg!(windows) {
        let targets = detached_gateway_targets(&homes);
        for one in stop_gateways_with_leftover_grace(
            &targets,
            GATEWAY_FAST_EXIT_WAIT,
            GATEWAY_FAST_LEFTOVER_GRACE,
            &|| stop_kanban_workers(&root),
        ) {
            record_gateway_stop("fast app exit", &one);
        }
    } else {
        stop_kanban_workers(&root);
        let mut signalled = Vec::new();
        for home in &homes {
            signalled.extend(stop_detached_gateway(home));
        }
        wait_for_exit(&signalled, GATEWAY_FAST_EXIT_WAIT);
    }
    for home in &homes {
        remove_launchd_jobs(home);
    }
}

/// App exit: stop the gateways this app started (see `stop_detached_gateway`)
/// and remove its launchd jobs, for `hermes_home` and, when that is a named
/// profile, for the root too. The kernel's kanban workers go first, and once
/// more after the gateways have ended (see `stop_kanban_workers`): a worker
/// that loses its gateway starts a new one by itself.
pub fn stop_app_gateways_for_exit(hermes_home: &str) {
    stop_app_gateways_for_exit_with(hermes_home, &|| {});
}

/// `stop_app_gateways_for_exit`, running `after_gateways` once the gateways
/// have ended and before the last sweep (the dashboard's exit puts the tasks a
/// dispatcher started in the meantime back in the queue there, see
/// `DashboardHandle::stop_for_app_exit`).
pub fn stop_app_gateways_for_exit_with(hermes_home: &str, after_gateways: &dyn Fn()) {
    let root = gateway_home();
    let homes = exit_cleanup_homes(hermes_home, &root);
    let mut signalled = Vec::new();
    if cfg!(windows) {
        let targets = detached_gateway_targets(&homes);
        // Asked before the workers go: the gateway then books their tasks as
        // stopped with it, not as crashed.
        for one in stop_gateways(&targets, GATEWAY_EXIT_WAIT, &|| stop_kanban_workers(&root)) {
            record_gateway_stop("app exit", &one);
            signalled.push(one.pid);
        }
    } else {
        stop_kanban_workers(&root);
        for home in &homes {
            signalled.extend(stop_detached_gateway(home));
        }
        // A gateway's dispatcher tick that was running when the signal came
        // runs to its end (cn.4 `gateway/kanban_watchers.py`) and may start a
        // worker after the signal; once the gateways are gone nothing
        // dispatches any more.
        wait_for_exit(&signalled, GATEWAY_EXIT_WAIT);
    }
    after_gateways();
    stop_kanban_workers(&root);
    // A worker that got to its reconnect before that sweep may have started a
    // gateway again. (One still draining has had its signal.)
    for home in &homes {
        stop_detached_gateway_skipping(home, &signalled);
    }
    for home in &homes {
        remove_launchd_jobs(home);
    }
}

/// Windows, before the app stops a dashboard it is about to replace or leave
/// (kernel restart, profile switch, another connection): let this app's
/// gateways shut down. They live in the dashboard's job object (the kernel asks
/// to break away, and that job does not allow it), so closing the job ends them
/// outright, and the kanban tasks they run count as crashed.
///
/// The workers are left alone until the gateway is gone: it has to record that
/// it stopped them before its dispatcher can find one dead. No
/// `kanban_exit::requeue_running_tasks` here: that record puts the tasks back
/// in the queue (kernel cn.6, `hermes_cli/kanban_host_stop.py`).
///
/// Elsewhere this does nothing: the gateway is no part of the dashboard's
/// process group, and the preflight before the next dashboard stops it with
/// SIGTERM.
pub fn stop_app_gateways_for_restart(hermes_home: &str) {
    if !cfg!(windows) {
        return;
    }
    let root = gateway_home();
    let targets = detached_gateway_targets(&exit_cleanup_homes(hermes_home, &root));
    if targets.is_empty() {
        return;
    }
    note_gateway_stopped_by_app();
    for one in stop_gateways(&targets, GATEWAY_EXIT_WAIT, &|| {}) {
        record_gateway_stop("kernel restart", &one);
    }
    // One that got to its reconnect would start a gateway again.
    stop_kanban_workers(&root);
}

fn detached_gateway_targets(homes: &[String]) -> Vec<Target> {
    homes
        .iter()
        .flat_map(|home| {
            detached_gateways(home).into_iter().map(|(pid, _)| Target {
                home: home.clone(),
                pid,
            })
        })
        .collect()
}

/// Wait up to `limit` for `pids` to end (a zombie has ended).
fn wait_for_exit(pids: &[u32], limit: Duration) {
    let deadline = Instant::now() + limit;
    let mut left = live_pids(pids);
    while !left.is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
        left = live_pids(&left);
    }
}

/// The module the kernel's kanban dispatcher runs each task's worker as
/// (`[python, "-P", "-m", "hermes_cli.kanban_worker_client"]`, cn.4
/// `hermes_cli/kanban_db_dispatch.py`; the frozen runtime takes the same
/// command line).
const KANBAN_WORKER_MODULE: &str = "hermes_cli.kanban_worker_client";

/// App exit (and 停止内核): stop the kernel's kanban workers for this app's
/// runtime, before and right after its gateway stop.
///
/// A worker only hands its task to the gateway and waits for the result. The
/// dispatcher that claimed the task starts it in a session of its own: the
/// gateway's dispatcher, or the dashboard's `/dispatch`, which the kanban page
/// calls after every change. So neither the dashboard tree stop nor the gateway
/// stop reaches it. A worker whose gateway goes away reconnects within a second
/// or two, and that reconnect starts a full gateway (`gateway run --quiet
/// --idle-exit`; on macOS a one-off launchd job) after the app is gone: IM bots
/// back online, scheduled and kanban tasks running. It idles out after ten
/// minutes only with no bot, no scheduled task and no kanban work, and never
/// when the worker carried the app's marker (a task for the default profile).
///
/// A worker stopped here ends its task's run as when the gateway stops under
/// it: the kernel books it as crashed (cn.4 `kanban_db_dispatch._dead_worker`),
/// and three at once trip its breaker for all of them. So the dashboard's exit
/// first hands the running tasks back through the kernel's reclaim, which
/// stops their workers without that (`DashboardHandle::stop_for_app_exit`);
/// this sweep stops what is left.
pub fn stop_kanban_workers(root: &str) {
    stop_kanban_workers_until(root, Instant::now() + Duration::from_secs(2));
}

/// Bounded variant of [`stop_kanban_workers`] that never sleeps past
/// `overall_deadline` (used by Fast OS-shutdown exit paths, #15).
pub fn stop_kanban_workers_until(root: &str, overall_deadline: Instant) {
    let workers = app_kanban_workers(root);
    if workers.is_empty() {
        return;
    }
    for (pid, _) in &workers {
        record(
            log::Level::Info,
            &format!("app exit: stopping a kanban worker (pid {pid})"),
        );
        // A worker has no SIGTERM handler: it ends at once. Windows: outright,
        // as for the gateway, bounded by overall_deadline (#15).
        crate::process::gateway::terminate_pid_until(*pid, cfg!(windows), overall_deadline);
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
        crate::process::gateway::terminate_pid_until(pid, true, overall_deadline);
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

/// The pids in `pids` still running (a zombie has ended).
fn live_pids(pids: &[u32]) -> Vec<u32> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};
    let wanted: Vec<Pid> = pids.iter().map(|pid| Pid::from_u32(*pid)).collect();
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&wanted),
        true,
        ProcessRefreshKind::nothing(),
    );
    wanted
        .into_iter()
        .filter(|pid| {
            system
                .process(*pid)
                .is_some_and(|process| process.status() != ProcessStatus::Zombie)
        })
        .map(|pid| pid.as_u32())
        .collect()
}

/// Bot Mode profiles under the runtime's HERMES root: `default` (the root's own
/// `profile.yaml`) and every live named profile under `profiles/` whose name is
/// a valid profile id. Unreadable or malformed files count as not a bot.
///
/// Live as the kernel's `named_profile_is_live` has it: `profile delete` first
/// records the profile in `profiles/.deleted/<name>` and only then removes its
/// directory, so a directory with that record is gone (or going), even with
/// its `profile.yaml` still there. (The kernel also wants one of its identity
/// files; `profile.yaml`, which a bot needs anyway, is one.)
pub fn bot_profiles(root: &Path) -> Vec<String> {
    let mut bots = Vec::new();
    if is_bot_profile(root) {
        bots.push("default".to_string());
    }
    let profiles = root.join("profiles");
    let Ok(entries) = std::fs::read_dir(&profiles) else {
        return bots;
    };
    let deleted = profiles.join(DELETED_PROFILES_DIR);
    let mut named: Vec<(String, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_string();
            (name != "default"
                && is_profile_id(&name)
                && entry.path().is_dir()
                && !deleted.join(&name).exists())
            .then(|| (name, entry.path()))
        })
        .collect();
    named.sort();
    bots.extend(
        named
            .into_iter()
            .filter(|(_, dir)| is_bot_profile(dir))
            .map(|(name, _)| name),
    );
    bots
}

/// `^[a-z0-9][a-z0-9_-]{0,63}$`, the kernel's `PROFILE_ID_RE`.
fn is_profile_id(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

fn is_bot_profile(dir: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(dir.join("profile.yaml")) else {
        return false;
    };
    let Ok(data) = serde_yaml::from_str::<serde_yaml::Value>(&text) else {
        return false;
    };
    data.get("ui_meta")
        .and_then(|meta| meta.get(BOT_META_KEY))
        .is_some_and(serde_yaml::Value::is_mapping)
}

/// Whether any non-disbanded hosted group chat room exists under the HERMES root.
///
/// Current kernels store hosted rooms in `<root>/shared-state.db`; older builds
/// used `<root>/state.db`. Opening read-only avoids creating files or colliding
/// with live writers. Missing files, missing tables, or unreadable DBs count as
/// having no active rooms.
pub fn has_active_group_rooms(root: &Path) -> bool {
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    for filename in ["shared-state.db", "state.db"] {
        let path = root.join(filename);
        if !path.is_file() {
            continue;
        }
        let Ok(conn) = rusqlite::Connection::open_with_flags(&path, flags) else {
            continue;
        };
        let _ = conn.busy_timeout(Duration::from_millis(50));
        let has_room = conn
            .query_row(
                "SELECT 1 FROM hosted_rooms WHERE disbanded_at IS NULL LIMIT 1",
                [],
                |_| Ok(()),
            )
            .is_ok();
        if has_room {
            return true;
        }
    }
    false
}

/// Why the gateway should run, if it should:
/// 1. Enabled messaging platforms (IM bots);
/// 2. Active hosted group chat rooms (even with a single bot profile);
/// 3. Two or more bot profiles (agents message each other through the gateway).
///
/// A single standalone bot with no IM platforms and no group rooms chats 1v1
/// over the dashboard's `/api/ws` and does not need a background `hermes gateway`
/// process (~150–250 MB).
pub fn gateway_wanted_reason(
    platforms: &[String],
    bots: &[String],
    has_group_rooms: bool,
) -> Option<String> {
    if !platforms.is_empty() {
        Some(format!("enabled messaging platforms {platforms:?}"))
    } else if has_group_rooms {
        Some(format!("active group chat rooms (bots: {bots:?})"))
    } else if bots.len() >= 2 {
        Some(format!(
            "bot profiles {bots:?} (agents message each other and keep group rooms through the gateway)"
        ))
    } else {
        None
    }
}

/// The kernel's own `gateway_state.json`. Kernels up to 0.21 (Desktop 0.9.7 and
/// earlier) write it to the Desktop gateway runtime dir, 0.23+ to HERMES_HOME;
/// read whichever was written last so one Desktop works with either kernel.
fn read_state_file(hermes_home: &str) -> Option<(SystemTime, Value)> {
    newest_state_file(&[
        Path::new(hermes_home).join("gateway_state.json"),
        crate::process::runtime::gateway_runtime_dir().join("gateway_state.json"),
    ])
}

/// The kernel's `gateway.pid` record (`{"pid", "kind", "argv", ...}`), from the
/// same two places as the state file.
fn read_pid_record(hermes_home: &str) -> Option<Value> {
    newest_state_file(&[
        Path::new(hermes_home).join("gateway.pid"),
        crate::process::runtime::gateway_runtime_dir().join("gateway.pid"),
    ])
    .map(|(_, value)| value)
}

const SESSIONS_ONLY_FLAG: &str = "--sessions-only";

/// The pid a `gateway.pid` record names when its argv is a sessions-only
/// gateway's. Kernels before v1.0 have no such flag and never match.
pub fn sessions_only_pid(record: &Value) -> Option<u32> {
    let argv = record.get("argv")?.as_array()?;
    if !argv
        .iter()
        .any(|arg| arg.as_str() == Some(SESSIONS_ONLY_FLAG))
    {
        return None;
    }
    let pid = u32::try_from(record.get("pid")?.as_u64()?).ok()?;
    (pid != 0).then_some(pid)
}

/// The record's pid is alive and its command line still carries the flag, so
/// a recycled pid is never mistaken for (or signalled as) the gateway.
fn live_sessions_only_pid(record: &Value) -> Option<u32> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let pid = sessions_only_pid(record)?;
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
        true,
        ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always),
    );
    let process = system.process(Pid::from_u32(pid))?;
    process
        .cmd()
        .iter()
        .any(|arg| arg.to_str() == Some(SESSIONS_ONLY_FLAG))
        .then_some(pid)
}

/// App exit: stop a gateway that runs detached from the app's process tree,
/// which the dashboard tree stop misses. Two kinds are left behind otherwise:
/// - a sessions-only gateway, until its idle exit (up to ten minutes);
/// - a full gateway the kernel started on demand when a scheduled task fired
///   with no gateway running (`gateway run --quiet --idle-exit`). On macOS it
///   runs under launchd and never idles out, because it inherits
///   `HERMES_DESKTOP_MANAGED`; it would keep running scheduled tasks until the
///   next launch, logout or reboot. Desktop 0.9.7 left nothing behind.
///
/// Only the live `gateway run` process that this home's `gateway.pid` names is
/// touched, and only when its environment shows it belongs to this app
/// (`HERMES_DESKTOP_MANAGED=1` and this `HERMES_HOME`), so a gateway the user
/// runs outside the app is left alone.
pub fn stop_detached_gateway(hermes_home: &str) -> Vec<u32> {
    stop_detached_gateway_skipping(hermes_home, &[])
}

/// `stop_detached_gateway`, leaving the pids in `skip` alone; returns the
/// pids it signalled.
fn stop_detached_gateway_skipping(hermes_home: &str, skip: &[u32]) -> Vec<u32> {
    let mut signalled = Vec::new();
    let stops = detached_gateways(hermes_home);
    for (pid, what) in stops.into_iter().filter(|(pid, _)| !skip.contains(pid)) {
        record(
            log::Level::Info,
            &format!("app exit: stopping {what} (pid {pid})"),
        );
        // SIGTERM on unix (the gateway exits cleanly on it). On Windows only a
        // gateway that came up while the others were stopping gets here, with
        // no work of its own yet: end it outright.
        crate::process::gateway::terminate_pid(pid, cfg!(windows));
        signalled.push(pid);
    }
    signalled
}

/// The gateways of `hermes_home` that app exit stops: (pid, what it is).
fn detached_gateways(hermes_home: &str) -> Vec<(u32, &'static str)> {
    let sessions_only = read_pid_record(hermes_home)
        .as_ref()
        .and_then(live_sessions_only_pid);
    sessions_only
        .map(|pid| (pid, "the sessions-only gateway"))
        .into_iter()
        .chain(
            app_gateway_pids(hermes_home)
                .into_iter()
                .filter(|pid| Some(*pid) != sessions_only)
                .map(|pid| (pid, "the gateway the kernel started outside the app")),
        )
        .collect()
}

/// Live gateways started for this app (see `is_app_gateway`) that this
/// home's runtime files name. `gateway.pid` is not enough: a gateway that
/// `gateway restart` brought up after a stop is named only by
/// `gateway.lock` and `gateway_state.json`.
pub(crate) fn app_gateway_pids(hermes_home: &str) -> Vec<u32> {
    app_gateway_processes(hermes_home)
        .into_iter()
        .map(|(pid, _)| pid)
        .collect()
}

/// A gateway started for this app by a kernel other than the bundled one:
/// its program is not under the current runtime's install directory (a
/// 0.9.x gateway left running across an in-place upgrade). (pid, program)
pub(crate) fn outdated_app_gateway(hermes_home: &str) -> Option<(u32, String)> {
    let current = crate::process::runtime::read_current_record()?;
    let current_dir = Path::new(&current.path);
    app_gateway_processes(hermes_home)
        .into_iter()
        .find(|(_, program)| !program.is_empty() && !path_is_under(program, current_dir))
}

/// `app_gateway_pids` with each gateway's program path.
fn app_gateway_processes(hermes_home: &str) -> Vec<(u32, String)> {
    let home = Path::new(hermes_home);
    let runtime_root = crate::process::runtime::runtime_root();
    let mut found: Vec<(u32, String)> = Vec::new();
    for path in [
        home.join("gateway.pid"),
        home.join("gateway.lock"),
        home.join("gateway_state.json"),
        crate::process::runtime::gateway_runtime_dir().join("gateway.pid"),
    ] {
        let pid = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| value.get("pid")?.as_u64())
            .and_then(|pid| u32::try_from(pid).ok());
        if let Some(pid) = pid {
            if found.iter().any(|(known, _)| *known == pid) {
                continue;
            }
            if let Some(program) = live_app_gateway_program(pid, hermes_home, &runtime_root) {
                found.push((pid, program));
            }
        }
    }
    found
}

/// The program of the live gateway process `pid`, when it was started for
/// this app.
fn live_app_gateway_program(pid: u32, hermes_home: &str, runtime_root: &Path) -> Option<String> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    if pid == 0 || pid == std::process::id() {
        return None;
    }
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
        true,
        ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::Always)
            .with_environ(UpdateKind::Always),
    );
    let process = system.process(Pid::from_u32(pid))?;
    let text = |items: &[std::ffi::OsString]| -> Vec<String> {
        items
            .iter()
            .map(|item| item.to_string_lossy().into_owned())
            .collect()
    };
    let cmd = text(process.cmd());
    if !is_app_gateway(&cmd, &text(process.environ()), hermes_home, runtime_root) {
        return None;
    }
    Some(
        cmd.first()
            .cloned()
            .filter(|program| !program.is_empty())
            .or_else(|| process.exe().map(|exe| exe.to_string_lossy().into_owned()))
            .unwrap_or_default(),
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

/// A `gateway run` (or `restart` / `start`, whose process stays on as the
/// gateway) command line for this `HERMES_HOME` that the app started: its
/// environment carries the app's marker, or its program is one of the app's
/// own runtimes (a gateway an earlier version of the app started). An
/// unreadable environment never matches.
fn is_app_gateway(
    cmd: &[String],
    environ: &[String],
    hermes_home: &str,
    runtime_root: &Path,
) -> bool {
    let runs_gateway = cmd.windows(2).any(|pair| {
        pair[0] == "gateway" && matches!(pair[1].as_str(), "run" | "restart" | "start")
    });
    let apps_runtime = cmd
        .first()
        .is_some_and(|program| path_is_under(program, &runtime_root.join("versions")));
    runs_gateway
        && environment_has_home(environ, hermes_home)
        && (environment_var(environ, "HERMES_DESKTOP_MANAGED") == Some("1") || apps_runtime)
}

/// `KEY=VALUE` entries carrying this app's marker (`HERMES_DESKTOP_MANAGED=1`)
/// and this `HERMES_HOME`. Only the launchd job check (macOS) needs both.
#[cfg(any(target_os = "macos", test))]
fn environment_is_this_app(environ: &[String], hermes_home: &str) -> bool {
    environment_var(environ, "HERMES_DESKTOP_MANAGED") == Some("1")
        && environment_has_home(environ, hermes_home)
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
            a == b || crate::process::dashboard::same_path(home, hermes_home)
        }
    })
}

/// Label prefix of the one-off launchd job the kernel starts an on-demand
/// gateway in on macOS (`hermes_cli/gateway_launchd_runtime.py`; the suffix is
/// random, so the job's environment is what ties it to a home).
#[cfg(any(target_os = "macos", test))]
const LAUNCHD_JOB_PREFIX: &str = "com.nousresearch.hermes.runtime.";

/// macOS: the kernel runs a gateway it starts on its own (a scheduled task or
/// a kanban worker with no gateway up) as a one-off launchd job, and the job
/// stays listed after the gateway is gone. On app exit, remove this home's
/// jobs (see `launchd_jobs_to_remove`); anyone else's are left alone. A job
/// still running gets a few seconds to finish the SIGTERM its gateway was just
/// sent, so `launchctl remove` does not cut its shutdown short.
#[cfg(target_os = "macos")]
pub fn remove_launchd_jobs(hermes_home: &str) {
    let uid = unsafe { libc::getuid() };
    let jobs: Vec<(String, bool)> = launchd_jobs()
        .into_iter()
        .filter_map(|(label, _)| {
            let printed = launchctl(&["print", &format!("gui/{uid}/{label}")])?;
            let environ = launchd_job_environment(&printed);
            environment_has_home(&environ, hermes_home)
                .then(|| (label, environment_is_this_app(&environ, hermes_home)))
        })
        .collect();
    if jobs.is_empty() {
        return;
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    let running = || -> Vec<String> {
        launchd_jobs()
            .into_iter()
            .filter(|(label, running)| *running && jobs.iter().any(|(job, _)| job == label))
            .map(|(label, _)| label)
            .collect()
    };
    let mut live = running();
    while !live.is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(200));
        live = running();
    }
    for label in launchd_jobs_to_remove(&jobs, &live) {
        record(
            log::Level::Info,
            &format!("app exit: removing the kernel's launchd job {label}"),
        );
        let _ = launchctl(&["remove", &label]);
    }
}

#[cfg(not(target_os = "macos"))]
pub fn remove_launchd_jobs(_hermes_home: &str) {}

/// Which of a home's launchd jobs, (label, carries the app's marker), app exit
/// removes; `running`: those with a live process. A job with the marker always
/// goes. One without it goes once it has finished: a kanban worker for a named
/// profile starts its gateway with host plumbing only, no marker, and a job
/// still running without one may be a gateway the user started on this home.
#[cfg(any(target_os = "macos", test))]
fn launchd_jobs_to_remove(jobs: &[(String, bool)], running: &[String]) -> Vec<String> {
    jobs.iter()
        .filter(|(label, marked)| *marked || !running.contains(label))
        .map(|(label, _)| label.clone())
        .collect()
}

/// The kernel's gateway jobs in `launchctl list`: (label, has a live process).
#[cfg(target_os = "macos")]
fn launchd_jobs() -> Vec<(String, bool)> {
    launchctl(&["list"])
        .map(|listed| parse_launchd_list(&listed))
        .unwrap_or_default()
}

#[cfg(any(target_os = "macos", test))]
fn parse_launchd_list(listed: &str) -> Vec<(String, bool)> {
    listed
        .lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            match fields.as_slice() {
                [pid, _, label] if label.starts_with(LAUNCHD_JOB_PREFIX) => {
                    Some((label.to_string(), *pid != "-"))
                }
                _ => None,
            }
        })
        .collect()
}

/// The job's own `environment = { KEY => VALUE }` block from `launchctl
/// print`, as `KEY=VALUE` entries (not the inherited or default blocks).
#[cfg(any(target_os = "macos", test))]
fn launchd_job_environment(printed: &str) -> Vec<String> {
    let mut lines = printed.lines();
    let mut found = Vec::new();
    if lines.by_ref().any(|line| line.trim() == "environment = {") {
        for line in lines {
            let line = line.trim();
            if line == "}" {
                break;
            }
            if let Some((key, value)) = line.split_once(" => ") {
                found.push(format!("{key}={value}"));
            }
        }
    }
    found
}

#[cfg(target_os = "macos")]
fn launchctl(args: &[&str]) -> Option<String> {
    let mut child = std::process::Command::new("/bin/launchctl")
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut out = String::new();
                std::io::Read::read_to_string(child.stdout.as_mut()?, &mut out).ok()?;
                return status.success().then_some(out);
            }
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn newest_state_file(candidates: &[std::path::PathBuf]) -> Option<(SystemTime, Value)> {
    candidates
        .iter()
        .filter_map(|path| {
            let modified = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
            let value = serde_json::from_str::<Value>(&std::fs::read_to_string(path).ok()?).ok()?;
            Some((modified, value))
        })
        .max_by_key(|(modified, _)| *modified)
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

async fn get_json_native(
    api_base: &str,
    path: &str,
    native: &crate::process::gateway_control::NativeGatewayClient,
) -> Result<Value, String> {
    let ticket = native
        .mint_ticket(
            crate::process::gateway_control::GatewayTicketPurpose::NativeHttp,
            None,
            Duration::from_secs(3),
        )
        .await
        .map_err(|err| err.to_string())?;
    let url = format!("{}{}", api_base.trim_end_matches('/'), path);
    let resp = CLIENT
        .get(url)
        .header("X-Hermes-Gateway-Ticket", ticket)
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
    native_gateway: Option<std::sync::Arc<crate::process::gateway_control::NativeGatewayClient>>,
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
    let native_gateway = inner.native_gateway.clone();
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
        native_gateway,
    })
}

pub async fn watch_managed_gateway(app: tauri::AppHandle) {
    let mut ticker = tokio::time::interval(POLL_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut watchdog = Watchdog::default();
    let mut instance: Option<(String, u32)> = None;
    let mut startup_checked = false;
    let mut stops_seen = 0;
    // The launch profile was parked at the last poll (logged on change).
    let mut was_parked = false;

    loop {
        tokio::select! {
            _ = ticker.tick() => {}
            _ = WAKE_NOTIFY.notified() => {}
        }
        if SHUTTING_DOWN.load(Ordering::SeqCst) {
            return;
        }
        if WAKE_RESET_REQUESTED.swap(false, Ordering::SeqCst) {
            watchdog.on_system_wake();
        }
        let Some(snap) = snapshot(&app.state::<AppState>()) else {
            continue;
        };
        let stops = STOPS_BY_APP.load(Ordering::SeqCst);
        if stops != stops_seen {
            stops_seen = stops;
            instance = None;
        }
        if instance.as_ref() != Some(&snap.instance) {
            instance = Some(snap.instance.clone());
            watchdog.new_instance();
            startup_checked = false;
        }
        // Unified Managed Gateway (v1.1 M2): the Desktop-supervised child IS the
        // gateway (`supervisor.rs` owns its restart lifecycle). Poll `/api/status`
        // via originless `X-Hermes-Gateway-Ticket` for tray/background telemetry
        // and never spawn a second detached gateway process.
        if let Some(native) = snap.native_gateway.as_ref() {
            if let Ok(status) = get_json_native(&snap.api_base, "/api/status", native).await {
                crate::background::update_from_status(&app, &status);
                publish(Phase::Running);
            }
            continue;
        }

        let root = crate::process::runtime::hermes_home_dir();
        // Where the gateway runs and writes its files: the root (see above).
        let gateway_home = root.to_string_lossy().to_string();
        let named_launch = !crate::process::dashboard::same_path(&snap.hermes_home, &gateway_home);
        let token = snap.token.as_deref();
        // Fails while the dashboard is still booting; try again next tick.
        let Ok(status) = get_json(&snap.api_base, "/api/status", token).await else {
            continue;
        };
        crate::background::update_from_status(&app, &status);

        if !startup_checked {
            match get_json(&snap.api_base, "/api/messaging/platforms", token).await {
                Ok(body) => {
                    startup_checked = true;
                    let enabled = enabled_platforms(&body);
                    let bots = bot_profiles(&root);
                    let has_rooms = has_active_group_rooms(&root);
                    if let Some(why) = gateway_wanted_reason(&enabled, &bots, has_rooms) {
                        watchdog
                            .want_for_startup(format!("kernel started with {why} and no gateway"));
                    }
                }
                Err(e) => {
                    log::debug!("Gateway watchdog: platform list not ready: {e}");
                    continue;
                }
            }
        }

        // A second bot or a newly created group room while this kernel runs
        // needs the gateway too. Cheap: a directory listing, a few small YAML
        // files, and a read-only SQLite probe, only while no gateway is wanted.
        if !watchdog.wants() && watchdog.phase() != Phase::Stopped {
            let bots = bot_profiles(&root);
            let has_rooms = has_active_group_rooms(&root);
            if let Some(why) = gateway_wanted_reason(&[], &bots, has_rooms) {
                watchdog.want_for_startup(why);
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
            read_state_file(&gateway_home)
        };
        let sessions_only = if gateway_running {
            read_pid_record(&gateway_home)
                .as_ref()
                .and_then(live_sessions_only_pid)
        } else {
            None
        };
        // A named profile that `gateway stop` parked: the root gateway may well
        // run (its state file says so), it just does not serve this profile,
        // and starting it again would not either (see the module docs). It
        // still serves the other profiles: watch it from its state file.
        let parked = named_launch && !gateway_running && profile_is_parked(&snap.hermes_home);
        if parked != was_parked {
            was_parked = parked;
            record(
                log::Level::Info,
                if parked {
                    "this profile is parked (hermes gateway stop on a named profile): it is not served until \"启动群聊服务\"; the root gateway is still watched for the other profiles"
                } else {
                    "this profile is no longer parked"
                },
            );
        }
        let observation = if parked {
            let pid_alive = raw
                .as_ref()
                .and_then(|(_, value)| value.get("pid"))
                .and_then(Value::as_u64)
                .and_then(|pid| u32::try_from(pid).ok())
                .is_some_and(crate::process::port_lock::pid_is_running);
            root_observation(
                raw.as_ref().map(|(_, value)| value),
                raw.as_ref().map(|(written, _)| *written),
                pid_alive,
            )
        } else {
            classify(
                &status,
                action_running,
                raw.as_ref().map(|(_, value)| value),
                raw.as_ref().map(|(written, _)| *written),
                sessions_only,
            )
        };

        // A gateway an earlier version's kernel started (kept running across
        // an in-place upgrade) is not this kernel's: retire it.
        let outdated = if gateway_running && sessions_only.is_none() {
            outdated_app_gateway(&gateway_home)
        } else {
            None
        };
        let observation =
            mark_outdated(observation, &status, outdated.as_ref().map(|(pid, _)| *pid));

        if STOPS_BY_APP.load(Ordering::SeqCst) != stops_seen {
            // Stopped by the app while this poll was asking around.
            continue;
        }
        let mut decision = watchdog.observe(&observation, Instant::now());
        if matches!(decision, Decision::Start { .. }) {
            // Only a gateway that serves messaging platforms or bots is worth
            // bringing back. If the list cannot be read, start as before.
            if let Ok(body) = get_json(&snap.api_base, "/api/messaging/platforms", token).await {
                if gateway_wanted_reason(
                    &enabled_platforms(&body),
                    &bot_profiles(&root),
                    has_active_group_rooms(&root),
                )
                .is_none()
                {
                    watchdog.stand_down();
                    record(
                        log::Level::Info,
                        "gateway is down but no messaging platform is enabled, no active group rooms exist, and fewer than 2 bot profiles exist; not starting one",
                    );
                    decision = Decision::Idle;
                }
            }
        }
        // Parked: this profile is stopped on request, whatever the root does.
        publish(if parked {
            Phase::Stopped
        } else {
            watchdog.phase()
        });
        crate::tray::sync_menu_from_runtime(&app);
        match decision {
            Decision::Start {
                reason,
                attempt,
                replace,
            } => {
                if SHUTTING_DOWN.load(Ordering::SeqCst) {
                    return;
                }
                if replace || named_launch {
                    let how = if replace {
                        "replacing it with the full gateway"
                    } else {
                        "starting the gateway from the default profile's home (the kernel refuses one of a named profile's own)"
                    };
                    record(
                        log::Level::Warn,
                        &format!("{reason}; {how} (attempt {attempt}/{MAX_ATTEMPTS})"),
                    );
                    let home = gateway_home.clone();
                    match tokio::task::spawn_blocking(move || {
                        crate::commands::im_onboarding::spawn_managed_gateway_process(&home)
                    })
                    .await
                    {
                        Ok(Ok((pid, _log))) => {
                            record(
                                log::Level::Info,
                                &format!("gateway run --replace started (pid {pid})"),
                            );
                        }
                        Ok(Err(e)) => record(
                            log::Level::Warn,
                            &format!("gateway run --replace failed: {e}"),
                        ),
                        Err(e) => record(
                            log::Level::Warn,
                            &format!("gateway run --replace failed: {e}"),
                        ),
                    }
                    continue;
                }
                record(
                    log::Level::Warn,
                    &format!("{reason}; starting gateway (attempt {attempt}/{MAX_ATTEMPTS})"),
                );
                match request(
                    reqwest::Method::POST,
                    &snap.api_base,
                    "/api/gateway/restart",
                    token,
                )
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
            Decision::Paused => {
                record(
                    log::Level::Error,
                    &format!("gateway failed to stay up after {MAX_ATTEMPTS} attempts; pausing automatic restarts until the gateway is started by hand"),
                );
                crate::commands::notify::notify_background_system(
                    &app,
                    "消息网关自动重连已暂停",
                    "消息网关连续多次重连失败，已暂停自动重试。请打开「后台服务」查看状态或手动重启网关。",
                    true,
                );
            }
            Decision::PlannedStop => record(
                log::Level::Info,
                "gateway was stopped on request; not restarting it",
            ),
            Decision::Retire { pid, force } => {
                let program = outdated
                    .as_ref()
                    .map(|(_, program)| program.as_str())
                    .unwrap_or("?");
                record(
                    log::Level::Warn,
                    &format!(
                        "gateway pid {pid} runs {program}, not the bundled kernel; {} it so the bundled kernel's gateway takes over",
                        if force { "killing" } else { "stopping" }
                    ),
                );
                if cfg!(windows) {
                    let target = Target {
                        home: gateway_home.clone(),
                        pid,
                    };
                    let stopped = tokio::task::spawn_blocking(move || {
                        stop_gateways(&[target], GATEWAY_REPLACE_WAIT, &|| {})
                    })
                    .await;
                    for one in stopped.into_iter().flatten() {
                        record_gateway_stop("outdated", &one);
                    }
                } else {
                    crate::process::gateway::terminate_pid(pid, force);
                }
            }
            Decision::Idle | Decision::Wait => {}
        }
    }
}

/// `gateway_state` of a gateway this app started from `root` that is up (or
/// coming up), or `None` when none runs there.
fn live_root_gateway_state(root: &str) -> Option<String> {
    let (_, state) = read_state_file(root)?;
    let pid = u32::try_from(state.get("pid")?.as_u64()?).ok()?;
    let gateway_state = state.get("gateway_state").and_then(Value::as_str)?;
    (matches!(gateway_state, "running" | "degraded" | "starting")
        && app_gateway_pids(root).contains(&pid))
    .then(|| gateway_state.to_string())
}

/// Restart the gateway after the IM page saved a platform's settings
/// (`im_onboarding::restart_gateway`). Blocking; the error is for the user.
///
/// On a named profile this goes the way the watchdog and
/// `start_for_named_profile` go: v1.0 kernels refuse a gateway of the
/// profile's own (and the stop before it, run as the root, stops the root
/// gateway), so `gateway run --replace` runs from the root, with the root's
/// `.env`. The kernel reads each profile's credentials from that profile's own
/// `.env` (its secret scope), never from the process environment, which holds
/// the default profile's. A park is dropped first: the user just saved this
/// profile's messaging settings to have it served.
pub fn restart_for_messaging(hermes_home: &str) -> Result<(u32, PathBuf), String> {
    let root = gateway_home();
    let home = messaging_restart_home(hermes_home, &root)?;
    if home != hermes_home {
        record(
            log::Level::Info,
            "messaging settings saved on this profile: restarting the gateway from the default profile's home",
        );
    }
    crate::commands::im_onboarding::spawn_managed_gateway_process(home)
}

/// The home `restart_for_messaging` runs the gateway from: the root for a
/// named profile, whose park it drops; `hermes_home` itself otherwise.
fn messaging_restart_home<'a>(hermes_home: &'a str, root: &'a str) -> Result<&'a str, String> {
    if !is_named_profile_home(hermes_home, root) {
        return Ok(hermes_home);
    }
    drop_park_marker(hermes_home)?;
    Ok(root)
}

/// Remove the park record (`gateway start` does this when no gateway runs).
fn drop_park_marker(hermes_home: &str) -> Result<(), String> {
    let marker = Path::new(hermes_home).join(PARKED_MARKER);
    std::fs::remove_file(&marker)
        .or_else(|e| match e.kind() {
            std::io::ErrorKind::NotFound => Ok(()),
            _ => Err(e),
        })
        .map_err(|e| format!("没能恢复当前档案的群聊服务：{e}"))
}

/// "启动群聊服务" while the app runs on the named profile at `hermes_home`,
/// whose dashboard cannot start the gateway (its restart action is refused):
/// what the watchdog does for it, plus undoing a park. Blocking; the error is
/// for the user.
///
/// - The root gateway runs: the profile can only be parked; unpark it with the
///   kernel's own `gateway start` (it is served again at once).
/// - None runs: drop the park record first, as `gateway start` does when no
///   gateway runs, then start the gateway from the root; it serves the
///   profile once up. The watchdog sees it running on its next poll and
///   supervises it again.
pub fn start_for_named_profile(hermes_home: &str) -> Result<(), String> {
    let root = gateway_home();
    let parked = profile_is_parked(hermes_home);
    if let Some(state) = live_root_gateway_state(&root) {
        if !parked && state == "starting" {
            // Already coming up (a click right after the last one): it serves
            // this profile once up.
            return Ok(());
        }
        if !parked {
            return Err(format!(
                "群聊服务在运行（{state}），但没有接入当前档案。可以重启 Hermes 后再试。"
            ));
        }
        record(
            log::Level::Info,
            "start requested from the app: unparking this profile (gateway start)",
        );
        return crate::process::gateway::unpark_profile(hermes_home);
    }
    if parked {
        drop_park_marker(hermes_home)?;
    }
    record(
        log::Level::Info,
        "start requested from the app: starting the gateway from the default profile's home",
    );
    crate::commands::im_onboarding::spawn_managed_gateway_process(&root).map(|(pid, _log)| {
        record(
            log::Level::Info,
            &format!("gateway run --replace started (pid {pid})"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn down(raw: Option<&str>) -> Observation {
        Observation::Down {
            raw_state: raw.map(str::to_string),
            exit_reason: None,
            restart_requested: false,
            written: None,
        }
    }

    fn down_written(raw: &str, written: SystemTime) -> Observation {
        Observation::Down {
            raw_state: Some(raw.to_string()),
            exit_reason: None,
            restart_requested: false,
            written: Some(written),
        }
    }

    fn wedged(restart_requested: bool) -> Observation {
        Observation::Down {
            raw_state: Some("degraded".into()),
            exit_reason: Some("shutdown_watchdog".into()),
            restart_requested,
            written: None,
        }
    }

    #[test]
    fn a_stop_whose_drain_wedged_is_still_planned() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        assert_eq!(wd.observe(&Observation::Running, t), Decision::Idle);
        assert_eq!(wd.observe(&wedged(false), t), Decision::PlannedStop);
        assert_eq!(wd.observe(&wedged(false), t), Decision::Idle);
    }

    #[test]
    fn a_wedged_restart_drain_is_restarted() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        assert_eq!(wd.observe(&Observation::Running, t), Decision::Idle);
        assert!(matches!(
            wd.observe(&wedged(true), t),
            Decision::Start { .. }
        ));
        let mut wd = Watchdog::default();
        assert_eq!(wd.observe(&Observation::Running, t), Decision::Idle);
        let other = Observation::Down {
            raw_state: Some("degraded".into()),
            exit_reason: Some("loop_stalled".into()),
            restart_requested: false,
            written: None,
        };
        assert!(matches!(wd.observe(&other, t), Decision::Start { .. }));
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
            Decision::Start {
                reason, attempt, ..
            } => {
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
            Decision::Start {
                reason, attempt: 1, ..
            } => assert!(reason.contains("unexpectedly")),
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
    fn desktop_stop_between_instances_is_not_a_users_stop() {
        // F-04: the watchdog started the gateway, the kernel crashed, and the
        // preflight before the new dashboard stopped the gateway cleanly
        // (`stopped`, written after our start request).
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.want_for_startup("platforms [webhook]".into());
        assert!(matches!(
            wd.observe(&down(Some("stopped")), t),
            Decision::Start { attempt: 1, .. }
        ));
        wd.observe(&Observation::Running, t + Duration::from_secs(5));
        wd.new_instance();
        wd.want_for_startup("platforms [webhook]".into());
        let preflight = SystemTime::now() + Duration::from_secs(1);
        assert!(matches!(
            wd.observe(
                &down_written("stopped", preflight),
                t + Duration::from_secs(30)
            ),
            Decision::Start { attempt: 2, .. }
        ));
    }

    #[test]
    fn users_stop_survives_a_kernel_crash() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.want_for_startup("platforms [webhook]".into());
        wd.observe(&Observation::Running, t);
        assert_eq!(wd.observe(&down(Some("stopped")), t), Decision::PlannedStop);
        wd.new_instance();
        wd.want_for_startup("platforms [webhook]".into());
        let later = SystemTime::now() + Duration::from_secs(1);
        assert_eq!(
            wd.observe(&down_written("stopped", later), t + Duration::from_secs(30)),
            Decision::Idle
        );
        // Started again by hand: the watchdog looks after it once more.
        wd.observe(&Observation::Running, t + Duration::from_secs(40));
        assert!(matches!(
            wd.observe(&down(Some("running")), t + Duration::from_secs(50)),
            Decision::Start { .. }
        ));
    }

    #[test]
    fn stop_written_after_our_start_is_planned_even_if_never_seen_running() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.want_for_startup("x".into());
        assert!(matches!(
            wd.observe(&down(Some("stopped")), t),
            Decision::Start { attempt: 1, .. }
        ));
        // The gateway came up and the user stopped it before the next poll:
        // the kernel rewrote the file with `stopped` after our request.
        let after = SystemTime::now() + Duration::from_secs(1);
        assert_eq!(
            wd.observe(&down_written("stopped", after), t + Duration::from_secs(10)),
            Decision::PlannedStop
        );
        // A `stopped` file older than the request is the leftover: retry.
        let mut wd = Watchdog::default();
        wd.want_for_startup("x".into());
        let before = SystemTime::now() - Duration::from_secs(60);
        wd.observe(&down_written("stopped", before), t);
        assert!(matches!(
            wd.observe(
                &down_written("stopped", before),
                t + Duration::from_secs(11)
            ),
            Decision::Start { attempt: 2, .. }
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
    fn a_start_by_hand_resets_the_budget() {
        // F-08: the budget ran out; the user starts the gateway by hand.
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.observe(&Observation::Running, t);
        let mut at = t;
        for _ in 0..MAX_ATTEMPTS {
            at += Duration::from_secs(1000);
            assert!(matches!(
                wd.observe(&down(Some("running")), at),
                Decision::Start { .. }
            ));
        }
        at += Duration::from_secs(1000);
        assert_eq!(wd.observe(&down(Some("running")), at), Decision::Paused);
        wd.observe(&Observation::Running, at + Duration::from_secs(5));
        assert!(matches!(
            wd.observe(&down(Some("running")), at + Duration::from_secs(65)),
            Decision::Start { attempt: 1, .. }
        ));

        // Not paused: a gateway we did not start is a start by hand too.
        let mut wd = Watchdog::default();
        wd.observe(&Observation::Running, t);
        assert!(matches!(
            wd.observe(&down(Some("running")), t),
            Decision::Start { attempt: 1, .. }
        ));
        // Our start failed; the user then restarts it by hand.
        wd.observe(&down(Some("running")), t + Duration::from_secs(1));
        wd.observe(&Observation::Running, t + Duration::from_secs(30));
        assert!(matches!(
            wd.observe(&down(Some("running")), t + Duration::from_secs(90)),
            Decision::Start { attempt: 1, .. }
        ));

        // Our own start coming up does not reset it.
        let mut wd = Watchdog::default();
        wd.observe(&Observation::Running, t);
        assert!(matches!(
            wd.observe(&down(Some("running")), t),
            Decision::Start { attempt: 1, .. }
        ));
        wd.observe(&Observation::Running, t + Duration::from_secs(5));
        assert!(matches!(
            wd.observe(&down(Some("running")), t + Duration::from_secs(60)),
            Decision::Start { attempt: 2, .. }
        ));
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
        let obs = classify(&status, false, None, None, None);
        assert_eq!(obs, Observation::Busy);
        assert_eq!(wd.observe(&obs, Instant::now()), Decision::Idle);
        let obs = classify(
            &json!({"gateway_running": false, "gateway_state": "stopped"}),
            true,
            None,
            None,
            None,
        );
        assert_eq!(obs, Observation::Busy);
    }

    #[test]
    fn classify_reads_raw_state_file() {
        let status = json!({"gateway_running": false, "gateway_state": "stopped", "gateway_exit_reason": null});
        let raw = json!({"gateway_state": "running", "exit_reason": "boom"});
        assert_eq!(
            classify(&status, false, Some(&raw), None, None),
            Observation::Down {
                raw_state: Some("running".into()),
                exit_reason: Some("boom".into()),
                restart_requested: false,
                written: None,
            }
        );
        assert_eq!(
            classify(&json!({"gateway_running": true}), false, None, None, None),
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
        assert_eq!(got.1["gateway_state"], "running");
        assert!(newest_state_file(&[dir.join("nope.json")]).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sessions_only_gateway_is_replaced_when_platforms_are_wanted() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        let held = Observation::SessionsOnly { pid: 4242 };
        // No platform wanted: leave it alone, and it does not create the wish.
        assert_eq!(wd.observe(&held, t), Decision::Idle);
        assert_eq!(wd.observe(&down(Some("stopped")), t), Decision::Idle);

        wd.want_for_startup("platforms [feishu]".into());
        match wd.observe(&held, t) {
            Decision::Start {
                reason,
                attempt: 1,
                replace: true,
            } => {
                assert!(reason.contains("feishu"));
                assert!(reason.contains("sessions-only"));
            }
            other => panic!("expected a replacing start, got {other:?}"),
        }
        // Still held during backoff: wait, then retry with --replace.
        assert_eq!(
            wd.observe(&held, t + Duration::from_secs(1)),
            Decision::Wait
        );
        assert!(matches!(
            wd.observe(&held, t + Duration::from_secs(11)),
            Decision::Start {
                attempt: 2,
                replace: true,
                ..
            }
        ));
    }

    #[test]
    fn sessions_only_idle_exit_is_not_a_planned_stop() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.observe(&Observation::Running, t);
        wd.observe(&Observation::SessionsOnly { pid: 7 }, t);
        // It idle-exits and writes `stopped`; the messaging gateway is still wanted.
        assert!(matches!(
            wd.observe(&down(Some("stopped")), t + Duration::from_secs(20)),
            Decision::Start { replace: false, .. }
        ));
    }

    #[test]
    fn classify_spots_a_sessions_only_gateway() {
        let status = json!({"gateway_running": true, "gateway_pid": 4242});
        assert_eq!(
            classify(&status, false, None, None, Some(4242)),
            Observation::SessionsOnly { pid: 4242 }
        );
        // The dashboard reports a different gateway: the record is stale.
        assert_eq!(
            classify(&status, false, None, None, Some(99)),
            Observation::Running
        );
        assert_eq!(
            classify(
                &json!({"gateway_running": true}),
                false,
                None,
                None,
                Some(4242)
            ),
            Observation::SessionsOnly { pid: 4242 }
        );
        assert_eq!(
            classify(&status, false, None, None, None),
            Observation::Running
        );
    }

    #[test]
    fn stand_down_forgets_the_wish_and_refunds_the_attempt() {
        let mut wd = Watchdog::default();
        let t0 = Instant::now();
        wd.observe(&Observation::Running, t0);
        let decision = wd.observe(&down(Some("running")), t0);
        assert!(matches!(decision, Decision::Start { attempt: 1, .. }));
        wd.stand_down();
        // The gateway stays down: nothing more is wanted from it.
        assert_eq!(wd.observe(&down(Some("running")), t0), Decision::Idle);
        // A later run (say the IM gateway) is wanted again, with a full budget.
        wd.observe(&Observation::Running, t0);
        assert!(matches!(
            wd.observe(&down(Some("running")), t0),
            Decision::Start { attempt: 1, .. }
        ));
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

    /// Regression (1.0.4-qa.1): a kanban worker left running when the app
    /// quit started a new gateway 1.5 s after the app stopped its own, and that
    /// gateway ran on for ten minutes. Exit now stops the app's workers; a
    /// process that is not one of them is left alone.
    #[cfg(unix)]
    #[test]
    fn app_exit_stops_this_apps_kanban_workers_only() {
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

        stop_kanban_workers(&root.to_string_lossy());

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

    /// Windows: app exit lets this home's gateway shut down by itself, and
    /// leaves a gateway of another home alone.
    #[cfg(windows)]
    #[test]
    #[serial_test::serial]
    fn app_exit_asks_this_homes_gateway_to_shut_down() {
        use crate::process::gateway_stop::tests::spawn_fake;
        let dir = tempfile::TempDir::new().unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());
        let home = dir.path().join("hermes-home");
        let other = dir.path().join("other-home");
        let mut gateways = [&home, &other].map(|home| {
            std::fs::create_dir_all(home).unwrap();
            spawn_fake(&home.to_string_lossy(), "answers")
        });
        // The other gateway is named here too, as a stale file would.
        for (file, gateway) in ["gateway.pid", "gateway.lock"].iter().zip(&gateways) {
            std::fs::write(home.join(file), json!({"pid": gateway.id()}).to_string()).unwrap();
        }

        let begun = Instant::now();
        stop_app_gateways_for_exit(&home.to_string_lossy());
        println!("app exit took {:?}", begun.elapsed());

        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        let other_alive = gateways[1].try_wait().unwrap().is_none();
        let _ = gateways[1].kill();
        let _ = gateways[1].wait();
        assert!(other_alive, "another home's gateway was stopped");
        assert!(gateways[0].wait().unwrap().success());
        assert!(home.join("drained").exists());
    }

    #[test]
    fn launchd_jobs_without_the_marker_go_once_finished() {
        let jobs = vec![
            ("marked-running".to_string(), true),
            ("marked-done".to_string(), true),
            ("unmarked-running".to_string(), false),
            ("unmarked-done".to_string(), false),
        ];
        let running = vec!["marked-running".to_string(), "unmarked-running".to_string()];
        assert_eq!(
            launchd_jobs_to_remove(&jobs, &running),
            vec!["marked-running", "marked-done", "unmarked-done"]
        );
    }

    #[test]
    fn launchd_job_is_matched_by_its_own_environment() {
        let listed = "PID\tStatus\tLabel\n\
            -\t0\tcom.nousresearch.hermes.runtime.cc527c45060a\n\
            812\t0\tcom.nousresearch.hermes.runtime.0123456789ab\n\
            -\t0\tai.hermes.gateway\n\
            433\t0\tcom.apple.something\n";
        assert_eq!(
            parse_launchd_list(listed),
            vec![
                (
                    "com.nousresearch.hermes.runtime.cc527c45060a".to_string(),
                    false
                ),
                (
                    "com.nousresearch.hermes.runtime.0123456789ab".to_string(),
                    true
                ),
            ]
        );

        let printed = "gui/501/com.nousresearch.hermes.runtime.cc527c45060a = {\n\
            \tinherited environment = {\n\
            \t\tHERMES_HOME => /elsewhere\n\
            \t}\n\
            \tdefault environment = {\n\
            \t\tPATH => /usr/bin:/bin\n\
            \t}\n\
            \tenvironment = {\n\
            \t\tHERMES_DESKTOP_MANAGED => 1\n\
            \t\tHERMES_HOME => /Users/me/Library/Hermes CN/home\n\
            \t\tXPC_SERVICE_NAME => com.nousresearch.hermes.runtime.cc527c45060a\n\
            \t}\n\
            \tstate = not running\n\
            }\n";
        let environ = launchd_job_environment(printed);
        assert!(environment_is_this_app(
            &environ,
            "/Users/me/Library/Hermes CN/home"
        ));
        assert!(!environment_is_this_app(&environ, "/elsewhere"));
        assert!(launchd_job_environment("gui/501/x = {\n\tstate = not running\n}\n").is_empty());
    }

    #[test]
    fn app_gateway_needs_the_marker_and_this_home() {
        let cmd: Vec<String> = ["/x/hermes", "gateway", "run", "--quiet", "--idle-exit"]
            .map(String::from)
            .to_vec();
        let env = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let ours = env(&["HERMES_HOME=/a/hermes-home", "HERMES_DESKTOP_MANAGED=1"]);
        assert!(is_app_gateway(
            &cmd,
            &ours,
            "/a/hermes-home",
            Path::new("/rt")
        ));
        assert!(is_app_gateway(
            &cmd,
            &ours,
            "/a/hermes-home/",
            Path::new("/rt")
        ));
        // After /api/gateway/restart the restart process stays on as the gateway.
        let restarted: Vec<String> = ["/x/hermes", "gateway", "restart", "--interrupt"]
            .map(String::from)
            .to_vec();
        assert!(is_app_gateway(
            &restarted,
            &ours,
            "/a/hermes-home",
            Path::new("/rt")
        ));
        // Another home, no marker, an unreadable environment, not a gateway run.
        assert!(!is_app_gateway(
            &cmd,
            &ours,
            "/b/hermes-home",
            Path::new("/rt")
        ));
        assert!(!is_app_gateway(
            &cmd,
            &env(&["HERMES_HOME=/a/hermes-home"]),
            "/a/hermes-home",
            Path::new("/rt")
        ));
        assert!(!is_app_gateway(
            &cmd,
            &[],
            "/a/hermes-home",
            Path::new("/rt")
        ));
        let dashboard: Vec<String> = ["/x/hermes", "dashboard", "--port", "1"]
            .map(String::from)
            .to_vec();
        assert!(!is_app_gateway(
            &dashboard,
            &ours,
            "/a/hermes-home",
            Path::new("/rt")
        ));
    }

    #[test]
    fn app_gateway_from_an_earlier_runtime_needs_no_marker() {
        // 0.9.x gateways ran from the app's own runtime dir; the marker is the
        // only thing an upgrade may not carry over.
        let old: Vec<String> = [
            "/rt/versions/0.21.0-cn.27/hermes-agent-cn-runtime/hermes-agent-cn-runtime",
            "gateway",
            "run",
            "--replace",
        ]
        .map(String::from)
        .to_vec();
        let home_only = vec!["HERMES_HOME=/a/hermes-home".to_string()];
        assert!(is_app_gateway(
            &old,
            &home_only,
            "/a/hermes-home",
            Path::new("/rt")
        ));
        // Not this home, or a program outside the app's runtimes: not ours.
        assert!(!is_app_gateway(
            &old,
            &home_only,
            "/b/hermes-home",
            Path::new("/rt")
        ));
        let elsewhere: Vec<String> = ["/usr/local/bin/hermes", "gateway", "run"]
            .map(String::from)
            .to_vec();
        assert!(!is_app_gateway(
            &elsewhere,
            &home_only,
            "/a/hermes-home",
            Path::new("/rt")
        ));
        assert!(!is_app_gateway(
            &old,
            &[],
            "/a/hermes-home",
            Path::new("/rt")
        ));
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
    fn outdated_gateway_is_retired_then_replaced() {
        let status = json!({"gateway_running": true, "gateway_pid": 43237});
        assert_eq!(
            mark_outdated(Observation::Running, &status, Some(43237)),
            Observation::Outdated { pid: 43237 }
        );
        assert_eq!(
            mark_outdated(Observation::Running, &status, Some(7)),
            Observation::Running
        );
        assert_eq!(
            mark_outdated(Observation::Running, &status, None),
            Observation::Running
        );

        let mut wd = Watchdog::default();
        let t = Instant::now();
        wd.want_for_startup("platforms [webhook]".into());
        let outdated = Observation::Outdated { pid: 43237 };
        for poll in 1..=RETIRE_GRACE_POLLS {
            assert_eq!(
                wd.observe(&outdated, t + Duration::from_secs(u64::from(poll))),
                Decision::Retire {
                    pid: 43237,
                    force: false
                }
            );
        }
        assert_eq!(
            wd.observe(&outdated, t + Duration::from_secs(10)),
            Decision::Retire {
                pid: 43237,
                force: true
            }
        );
        // Its clean exit wrote `stopped`: not a stop on request.
        let stopped_now = SystemTime::now() + Duration::from_secs(1);
        assert!(matches!(
            wd.observe(
                &down_written("stopped", stopped_now),
                t + Duration::from_secs(12)
            ),
            Decision::Start { attempt: 1, .. }
        ));
    }

    #[test]
    fn sessions_only_pid_reads_the_argv_flag() {
        let record = |argv: Value| json!({"pid": 4242, "kind": "hermes-gateway", "argv": argv});
        assert_eq!(
            sessions_only_pid(&record(json!([
                "hermes",
                "gateway",
                "run",
                "--quiet",
                "--idle-exit",
                "--sessions-only"
            ]))),
            Some(4242)
        );
        // A full gateway, an older kernel's record, or a malformed one.
        assert_eq!(
            sessions_only_pid(&record(json!(["hermes", "gateway", "run", "--replace"]))),
            None
        );
        assert_eq!(sessions_only_pid(&json!({"pid": 4242})), None);
        assert_eq!(
            sessions_only_pid(&json!({"argv": ["--sessions-only"]})),
            None
        );
        assert_eq!(
            sessions_only_pid(&json!({"pid": 0, "argv": ["--sessions-only"]})),
            None
        );
    }

    #[test]
    fn live_check_rejects_a_pid_without_the_flag() {
        // Our own pid is alive but is not a sessions-only gateway.
        let record =
            json!({"pid": std::process::id(), "argv": ["gateway", "run", "--sessions-only"]});
        assert_eq!(live_sessions_only_pid(&record), None);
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

    fn write_profile_yaml(dir: &Path, text: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("profile.yaml"), text).unwrap();
    }

    const BOT_YAML: &str = "ui_meta:\n  hermes-bots:\n    title: 研究员\n";

    #[test]
    fn bot_profiles_follow_the_kernels_rule() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let profiles = root.join("profiles");
        write_profile_yaml(root, BOT_YAML);
        write_profile_yaml(&profiles.join("alice"), BOT_YAML);
        write_profile_yaml(
            &profiles.join("bob-2"),
            "display_name: Bob\nui_meta:\n  hermes-bots: {}\n",
        );
        // Not bots: the key is not a mapping, another ui_meta key, no file,
        // malformed YAML, a name that is not a profile id, a deleted profile.
        write_profile_yaml(&profiles.join("carol"), "ui_meta:\n  hermes-bots: true\n");
        write_profile_yaml(&profiles.join("dave"), "ui_meta:\n  other: {}\n");
        std::fs::create_dir_all(profiles.join("erin")).unwrap();
        write_profile_yaml(&profiles.join("frank"), "ui_meta: [unclosed\n");
        write_profile_yaml(&profiles.join("Grace"), BOT_YAML);
        write_profile_yaml(&profiles.join(".deleted").join("heidi"), BOT_YAML);
        write_profile_yaml(&profiles.join("default"), BOT_YAML);
        std::fs::write(profiles.join("ivan"), BOT_YAML).unwrap();
        // Deleted, or being deleted: `profile delete` records the name in
        // `profiles/.deleted/` before it removes the directory.
        write_profile_yaml(&profiles.join("judy"), BOT_YAML);
        std::fs::write(profiles.join(".deleted").join("judy"), b"incomplete\n").unwrap();

        assert_eq!(bot_profiles(root), vec!["default", "alice", "bob-2"]);
    }

    #[test]
    fn messaging_settings_saved_on_a_named_profile_restart_the_root_gateway() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("hermes-home");
        let alice = root.join("profiles").join("alice");
        std::fs::create_dir_all(&alice).unwrap();
        let (root, alice) = (
            root.to_string_lossy().to_string(),
            alice.to_string_lossy().to_string(),
        );
        std::fs::write(Path::new(&alice).join("gateway.parked"), b"").unwrap();

        assert_eq!(messaging_restart_home(&alice, &root).unwrap(), root);
        // Saved to be served: the park is gone.
        assert!(!profile_is_parked(&alice));
        assert_eq!(messaging_restart_home(&alice, &root).unwrap(), root);
        // The default profile restarts its own, as before.
        assert_eq!(messaging_restart_home(&root, &root).unwrap(), root);
    }

    #[test]
    fn a_parked_profiles_root_gateway_is_read_from_its_state_file() {
        let t = SystemTime::now();
        let running = json!({"gateway_state": "running", "pid": 42});
        assert_eq!(
            root_observation(Some(&running), Some(t), true),
            Observation::Running
        );
        let degraded = json!({"gateway_state": "degraded", "pid": 42});
        assert_eq!(
            root_observation(Some(&degraded), Some(t), true),
            Observation::Running
        );
        let starting = json!({"gateway_state": "starting", "pid": 42});
        assert_eq!(
            root_observation(Some(&starting), Some(t), true),
            Observation::Busy
        );
        // Says running, but the process is gone: a crash.
        assert!(matches!(
            root_observation(Some(&running), Some(t), false),
            Observation::Down { raw_state: Some(ref s), .. } if s == "running"
        ));
        let stopped = json!({"gateway_state": "stopped", "pid": 42});
        assert!(matches!(
            root_observation(Some(&stopped), Some(t), false),
            Observation::Down { raw_state: Some(ref s), .. } if s == "stopped"
        ));
        assert!(matches!(
            root_observation(None, None, false),
            Observation::Down {
                raw_state: None,
                ..
            }
        ));
    }

    #[test]
    fn a_parked_profile_still_gets_the_root_gateway_watched() {
        let t = Instant::now();
        let mut wd = Watchdog::default();
        wd.want_for_startup("bot profiles [\"alice\", \"bob\"]".into());
        // App launched on parked alice: the preflight before the dashboard
        // stopped the root gateway (`stopped`, before any start of ours).
        // Bob still needs it: start it.
        assert!(matches!(
            wd.observe(&down(Some("stopped")), t),
            Decision::Start { .. }
        ));
        assert_eq!(wd.observe(&Observation::Running, t), Decision::Idle);
        // The root gateway crashed (its file still says running): back up.
        assert!(matches!(
            wd.observe(&down(Some("running")), t + Duration::from_secs(60)),
            Decision::Start { .. }
        ));
        assert_eq!(
            wd.observe(&Observation::Running, t + Duration::from_secs(70)),
            Decision::Idle
        );
        // Stopped on request as the root (`hermes gateway stop`): left alone.
        assert_eq!(
            wd.observe(&down(Some("stopped")), t + Duration::from_secs(80)),
            Decision::PlannedStop
        );
        assert_eq!(wd.phase(), Phase::Stopped);
    }

    #[test]
    fn a_named_profiles_gateway_stop_runs_as_the_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("hermes-home");
        let alice = root.join("profiles").join("alice");
        std::fs::create_dir_all(&alice).unwrap();
        let root = root.to_string_lossy().to_string();
        let alice = alice.to_string_lossy().to_string();

        assert!(is_named_profile_home(&alice, &root));
        assert!(!is_named_profile_home(&root, &root));
        assert_eq!(stop_home_for(&alice, &root, false), root);
        // A gateway of the profile's own (older kernels) is stopped as the profile.
        assert_eq!(stop_home_for(&alice, &root, true), alice);
        assert_eq!(stop_home_for(&root, &root, false), root);
        // A home that is not one of this root's profiles stays as it is.
        let elsewhere = dir.path().join("elsewhere").to_string_lossy().to_string();
        assert_eq!(stop_home_for(&elsewhere, &root, false), elsewhere);

        assert_eq!(
            exit_cleanup_homes(&alice, &root),
            vec![alice.clone(), root.clone()]
        );
        assert_eq!(exit_cleanup_homes(&root, &root), vec![root.clone()]);

        assert!(!profile_is_parked(&alice));
        std::fs::write(Path::new(&alice).join("gateway.parked"), b"").unwrap();
        assert!(profile_is_parked(&alice));
    }

    #[test]
    fn no_bot_profiles_without_profile_files() {
        let root = tempfile::tempdir().unwrap();
        assert!(bot_profiles(root.path()).is_empty());
        assert!(bot_profiles(&root.path().join("missing")).is_empty());
    }

    #[test]
    fn profile_ids_match_the_kernel() {
        for ok in ["a", "0", "work", "my_bot-2", &"a".repeat(64)] {
            assert!(is_profile_id(ok), "{ok}");
        }
        for bad in [
            "",
            "Work",
            "-a",
            "_a",
            ".deleted",
            "a b",
            "名字",
            &"a".repeat(65),
        ] {
            assert!(!is_profile_id(bad), "{bad}");
        }
    }

    #[test]
    fn gateway_is_wanted_for_platforms_group_rooms_or_two_plus_bots() {
        let feishu = vec!["feishu".to_string()];
        let one_bot = vec!["chief-of-staff".to_string()];
        let two_bots = vec!["chief-of-staff".to_string(), "researcher".to_string()];

        // No platforms, no rooms, 0 or 1 bot -> do NOT spawn gateway.
        assert!(gateway_wanted_reason(&[], &[], false).is_none());
        assert!(gateway_wanted_reason(&[], &one_bot, false).is_none());

        // 2+ bots without IM or rooms -> spawn gateway for inter-agent messaging.
        let two_reason = gateway_wanted_reason(&[], &two_bots, false).unwrap();
        assert!(two_reason.contains("chief-of-staff"));
        assert!(two_reason.contains("researcher"));

        // Single bot + active group room -> spawn gateway.
        let room_reason = gateway_wanted_reason(&[], &one_bot, true).unwrap();
        assert!(room_reason.contains("group chat rooms"));

        // Single bot + enabled IM platform -> spawn gateway.
        let im_reason = gateway_wanted_reason(&feishu, &one_bot, false).unwrap();
        assert!(im_reason.contains("feishu"));

        // Enabled IM platform alone -> spawn gateway.
        assert!(gateway_wanted_reason(&feishu, &[], false)
            .unwrap()
            .contains("feishu"));
    }

    #[test]
    fn has_active_group_rooms_reads_shared_state_db_and_ignores_disbanded() {
        let root = tempfile::tempdir().unwrap();
        assert!(!has_active_group_rooms(root.path()));

        let db_path = root.path().join("shared-state.db");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute(
            "CREATE TABLE hosted_rooms (room_id TEXT PRIMARY KEY, disbanded_at REAL)",
            [],
        )
        .unwrap();
        // Empty table -> false
        assert!(!has_active_group_rooms(root.path()));

        // Only a disbanded room -> false
        conn.execute(
            "INSERT INTO hosted_rooms (room_id, disbanded_at) VALUES ('r-old', 1700000000.0)",
            [],
        )
        .unwrap();
        assert!(!has_active_group_rooms(root.path()));

        // An active room (disbanded_at IS NULL) -> true
        conn.execute(
            "INSERT INTO hosted_rooms (room_id, disbanded_at) VALUES ('r-live', NULL)",
            [],
        )
        .unwrap();
        assert!(has_active_group_rooms(root.path()));
    }

    #[test]
    fn phase_follows_the_watchdog() {
        let mut wd = Watchdog::default();
        let t = Instant::now();
        assert_eq!(wd.phase(), Phase::Off);
        wd.want_for_startup("bot profiles [\"alice\"]".into());
        assert_eq!(wd.phase(), Phase::Starting);
        assert!(matches!(wd.observe(&down(None), t), Decision::Start { .. }));
        assert_eq!(wd.phase(), Phase::Starting);
        assert_eq!(wd.observe(&Observation::Running, t), Decision::Idle);
        assert_eq!(wd.phase(), Phase::Running);
        assert_eq!(wd.observe(&down(Some("stopped")), t), Decision::PlannedStop);
        assert_eq!(wd.phase(), Phase::Stopped);
        // A stopped gateway stays stopped for a new instance with bots.
        wd.new_instance();
        wd.want_for_startup("bot profiles [\"alice\"]".into());
        assert_eq!(wd.phase(), Phase::Stopped);
        assert_eq!(wd.observe(&down(Some("stopped")), t), Decision::Idle);
        // Started by hand: running again.
        assert_eq!(wd.observe(&Observation::Running, t), Decision::Idle);
        assert_eq!(wd.phase(), Phase::Running);
    }

    #[test]
    fn phase_reports_paused_after_the_cap_and_off_after_standing_down() {
        let mut wd = Watchdog::default();
        wd.want_for_startup("x".into());
        let mut at = Instant::now();
        loop {
            match wd.observe(&down(Some("running")), at) {
                Decision::Paused => break,
                Decision::Start { .. } | Decision::Wait => at += Duration::from_secs(301),
                other => panic!("unexpected {other:?}"),
            }
        }
        assert_eq!(wd.phase(), Phase::Paused);

        let mut wd = Watchdog::default();
        wd.want_for_startup("x".into());
        assert!(matches!(
            wd.observe(&down(None), Instant::now()),
            Decision::Start { .. }
        ));
        wd.stand_down();
        assert_eq!(wd.phase(), Phase::Off);
        assert!(!wd.wants());
    }

    #[test]
    fn system_wake_clears_long_backoff_and_paused_but_respects_planned_stop() {
        let mut wd = Watchdog::default();
        wd.want_for_startup("platforms [feishu]".into());
        let mut at = Instant::now();
        // Exhaust attempts to reach Paused (300s backoff cap).
        loop {
            match wd.observe(&down(Some("running")), at) {
                Decision::Paused => break,
                Decision::Start { .. } | Decision::Wait => at += Duration::from_secs(301),
                other => panic!("unexpected {other:?}"),
            }
        }
        assert_eq!(wd.phase(), Phase::Paused);

        // System wake clears backoff and Paused lockout immediately.
        wd.on_system_wake();
        assert_eq!(wd.phase(), Phase::Starting);
        assert!(matches!(
            wd.observe(&down(Some("running")), at),
            Decision::Start { attempt: 1, .. }
        ));

        // Planned stop must still be honored after wake.
        assert_eq!(wd.observe(&Observation::Running, at), Decision::Idle);
        assert_eq!(
            wd.observe(&down(Some("stopped")), at),
            Decision::PlannedStop
        );
        wd.on_system_wake();
        assert_eq!(wd.phase(), Phase::Stopped);
        assert_eq!(wd.observe(&down(Some("stopped")), at), Decision::Idle);
    }
}
