//! Supervise a detached managed Gateway by verified control-socket identity.
//! Respect explicit stop, external connections, maintenance and crash-loop pauses.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use tauri::{Emitter, Manager};
use tokio::sync::Notify;

use crate::commands::{restart, runtime_manager};
use crate::connection::ConnectionMode;
use crate::desktop_control::ManagedRuntimeDesiredState;
use crate::process::lifecycle::{self, LifecycleLock, Probe};
use crate::process::runtime;
use crate::state::AppState;

static SUPERVISOR_WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);
static AUTO_RESTART_COUNT: AtomicU32 = AtomicU32::new(0);
static SUPERVISOR_PAUSED: AtomicBool = AtomicBool::new(false);
static MANAGED_BACKGROUND_TASKS_STARTED: AtomicBool = AtomicBool::new(false);
static SYSTEM_RESUME_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Wake the gateway supervisor immediately (e.g., on OS resume or network
/// recovery) instead of waiting for the next 5s poll tick.
pub fn trigger_wake() {
    SUPERVISOR_WAKE.notify_one();
}

/// Record that the host OS woke from sleep/suspend so the supervisor resets
/// `RestartGrace`, crash-loop timestamps, and unpromoted LKG stability timers.
pub fn note_system_resume() {
    SYSTEM_RESUME_GENERATION.fetch_add(1, Ordering::SeqCst);
}

/// Clear crash-loop pause state after a manual restart, managed start, or
/// connection switch into Managed mode succeeds, and wake the parked
/// supervisor so it resumes monitoring with a fresh retry budget.
pub fn resume_after_manual_restart() {
    reset_pause_state();
}

/// Unpark the supervisor. Its wait loop resets the consecutive failure
/// budget, while the session's cumulative restart count remains observable.
pub fn reset_pause_state() {
    if SUPERVISOR_PAUSED.swap(false, Ordering::SeqCst) {
        log::info!("Clearing gateway supervisor pause state");
        trigger_wake();
    }
}

/// Spawn the managed gateway supervisor and telemetry poller at
/// most once per desktop process. Safe to call from any bootstrap path or
/// later switch/start into Managed mode.
pub fn ensure_managed_background_tasks_started(app: &tauri::AppHandle) -> bool {
    if MANAGED_BACKGROUND_TASKS_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return false;
    }
    log::info!("Starting managed gateway supervisor and telemetry poller");
    tauri::async_runtime::spawn(supervise_managed_dashboard(app.clone()));
    tauri::async_runtime::spawn(crate::gateway_telemetry::watch_managed_gateway(app.clone()));
    true
}

/// Total number of automatic managed gateway restarts performed by the supervisor in
/// this desktop session.
pub fn auto_restart_count() -> u32 {
    AUTO_RESTART_COUNT.load(Ordering::Relaxed)
}

#[cfg(test)]
pub(crate) fn pause_for_test() {
    SUPERVISOR_PAUSED.store(true, Ordering::SeqCst);
}

/// Whether the supervisor has paused automatic restarts after hitting the
/// consecutive crash-loop cap.
pub fn is_paused() -> bool {
    SUPERVISOR_PAUSED.load(Ordering::SeqCst)
}

const POLL_INTERVAL: Duration = Duration::from_secs(5);
/// A respawn is "consecutive" (part of a crash loop) when the previous one was
/// more recent than this. A gateway that stays up longer resets the counter.
const HEALTHY_WINDOW: Duration = Duration::from_secs(60);
/// Give up auto-restarting after this many back-to-back crash-loop restarts.
const MAX_CONSECUTIVE_RESTARTS: u32 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HandleLiveness {
    Missing,
    Unowned,
    OwnedAlive,
    OwnedExited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProbeDecision {
    HealthyOrSkip,
    NeedsRespawn,
}

fn decide_probe_action(
    mode: ConnectionMode,
    desired_state: ManagedRuntimeDesiredState,
    restart_in_flight: bool,
    handle: HandleLiveness,
) -> ProbeDecision {
    if mode != ConnectionMode::Managed
        || desired_state != ManagedRuntimeDesiredState::Running
        || restart_in_flight
    {
        return ProbeDecision::HealthyOrSkip;
    }
    match handle {
        HandleLiveness::OwnedExited | HandleLiveness::Missing => ProbeDecision::NeedsRespawn,
        HandleLiveness::Unowned | HandleLiveness::OwnedAlive => ProbeDecision::HealthyOrSkip,
    }
}

#[derive(Debug, Default)]
struct CrashLoopTracker {
    consecutive: u32,
    last_restart: Option<Instant>,
    /// Prevents infinite rollback ping-pong if an auto-rolled-back LKG itself
    /// crash-loops before surviving [`HEALTHY_WINDOW`].
    auto_rollback_used: bool,
}

impl CrashLoopTracker {
    fn next_attempt(&mut self, now: Instant) -> Option<u32> {
        let next = match self.last_restart {
            Some(prev) if now.duration_since(prev) < HEALTHY_WINDOW => self.consecutive + 1,
            _ => 1,
        };
        if next > MAX_CONSECUTIVE_RESTARTS {
            self.consecutive = next;
            return None;
        }
        self.consecutive = next;
        self.last_restart = Some(now);
        Some(next)
    }

    fn can_auto_rollback(&self) -> bool {
        !self.auto_rollback_used
    }

    fn record_auto_rollback(&mut self) {
        self.consecutive = 0;
        self.last_restart = None;
        self.auto_rollback_used = true;
    }

    fn clear_auto_rollback_budget(&mut self) {
        self.auto_rollback_used = false;
    }

    fn on_system_resume(&mut self) {
        self.consecutive = 0;
        self.last_restart = None;
    }

    fn reset(&mut self) {
        self.consecutive = 0;
        self.last_restart = None;
        self.auto_rollback_used = false;
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum CrashLoopRecovery {
    AutoRollback {
        crashing_version: String,
        lkg_version: String,
    },
    Pause {
        reason: String,
    },
}

fn decide_crash_loop_recovery(
    tracker: &CrashLoopTracker,
    lkg_candidate: Result<(String, String), String>,
) -> CrashLoopRecovery {
    if !tracker.can_auto_rollback() {
        return CrashLoopRecovery::Pause {
            reason: "已执行过自动回退但内核仍连续异常退出，停止重复回退".to_string(),
        };
    }
    match lkg_candidate {
        Ok((crashing_version, lkg_version)) => CrashLoopRecovery::AutoRollback {
            crashing_version,
            lkg_version,
        },
        Err(reason) => CrashLoopRecovery::Pause { reason },
    }
}

/// Maximum elapsed gap between two healthy supervisor ticks that counts toward
/// [`HEALTHY_WINDOW`]. Larger gaps indicate OS sleep/suspend or host stalls
/// (notably on Windows where `Instant` can advance across suspend), so the
/// unpromoted stability accumulator resets rather than crediting sleep time.
const MAX_HEALTHY_TICK_GAP: Duration = Duration::from_secs(15);

/// Promotes the active managed runtime to verified LKG only after a single
/// gateway instance accumulates [`HEALTHY_WINDOW`] (60s) of awake healthy ticks
/// AND disk persistence succeeds via [`Self::mark_promoted`].
#[derive(Debug, Default)]
struct LkgStabilityTracker {
    instance_id: Option<String>,
    last_healthy: Option<Instant>,
    accumulated_awake: Duration,
    promoted: bool,
}

impl LkgStabilityTracker {
    /// Observe a healthy probe for `instance_id` at `now`. Returns `true` when
    /// the instance has accumulated at least [`HEALTHY_WINDOW`] of awake ticks
    /// and has not yet been marked promoted (allowing retries after transient I/O errors).
    fn observe_healthy(&mut self, instance_id: &str, now: Instant) -> bool {
        if self.instance_id.as_deref() != Some(instance_id) {
            self.instance_id = Some(instance_id.to_owned());
            self.last_healthy = Some(now);
            self.accumulated_awake = Duration::ZERO;
            self.promoted = false;
            return false;
        }
        if self.promoted {
            self.last_healthy = Some(now);
            return false;
        }
        let delta = self
            .last_healthy
            .map(|prev| now.saturating_duration_since(prev))
            .unwrap_or(Duration::ZERO);
        self.last_healthy = Some(now);
        if delta > MAX_HEALTHY_TICK_GAP {
            self.accumulated_awake = Duration::ZERO;
            return false;
        }
        self.accumulated_awake = self.accumulated_awake.saturating_add(delta);
        self.accumulated_awake >= HEALTHY_WINDOW
    }

    fn mark_promoted(&mut self) {
        self.promoted = true;
    }

    fn on_system_resume(&mut self, now: Instant) {
        if !self.promoted && self.instance_id.is_some() {
            self.accumulated_awake = Duration::ZERO;
            self.last_healthy = Some(now);
        }
    }

    fn reset(&mut self) {
        self.instance_id = None;
        self.last_healthy = None;
        self.accumulated_awake = Duration::ZERO;
        self.promoted = false;
    }
}

async fn wait_while_paused() {
    while SUPERVISOR_PAUSED.load(Ordering::SeqCst) {
        SUPERVISOR_WAKE.notified().await;
    }
}

/// Give Core's own restart launcher time to bind its replacement socket.
#[derive(Default)]
struct RestartGrace(Option<(String, Instant)>);

impl RestartGrace {
    fn expired(&mut self, instance: &str, now: Instant) -> bool {
        if let Some((id, since)) = &self.0 {
            if id == instance {
                return now.duration_since(*since) >= Duration::from_secs(12);
            }
        }
        self.0 = Some((instance.to_owned(), now));
        false
    }

    fn reset(&mut self) {
        self.0 = None;
    }
}

fn apply_system_resume_if_needed(
    last_seen: &mut u64,
    current: u64,
    grace: &mut RestartGrace,
    tracker: &mut CrashLoopTracker,
    stability: &mut LkgStabilityTracker,
    now: Instant,
) -> bool {
    if current == *last_seen {
        return false;
    }
    *last_seen = current;
    grace.reset();
    tracker.on_system_resume();
    stability.on_system_resume(now);
    true
}

pub(crate) fn observe_gateway_exit(
    state: &AppState,
    generation: u64,
    meta: &crate::process::managed_gateway::ManagedGatewayMeta,
) -> bool {
    if meta.planned_exit() {
        return true;
    }
    // An old child can be reaped after a mode switch or a new admission.
    // Publish only while this probe still belongs to the active backend.
    if let Some(code) = meta.unexpected_exit_code() {
        if let Ok(inner) = state.inner.lock() {
            if inner.backend_generation == generation
                && inner.connection_mode == ConnectionMode::Managed
                && !inner.dashboard_restart_in_flight
            {
                crate::state::set_runtime_exit_code(Some(code));
            }
        }
    }
    false
}

async fn recover(
    state: &AppState,
    home: &str,
) -> Result<restart::RespawnResult, crate::error::AppError> {
    let lock = LifecycleLock::acquire().await?;
    // A new owner may have won while Desktop waited. Never send it a stop.
    restart::detach_dashboard(state)?;
    restart::resume_locked(state, &lock, home, home).await
}

pub async fn supervise_managed_dashboard(app: tauri::AppHandle) {
    let mut ticker = tokio::time::interval(POLL_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let mut grace = RestartGrace::default();
    let mut tracker = CrashLoopTracker::default();
    let mut stability = LkgStabilityTracker::default();
    let mut seen_resume_gen = SYSTEM_RESUME_GENERATION.load(Ordering::SeqCst);
    SUPERVISOR_PAUSED.store(false, Ordering::SeqCst);

    loop {
        tokio::select! {
            _ = ticker.tick() => {}
            _ = SUPERVISOR_WAKE.notified() => {
                log::info!("Gateway supervisor woken early for immediate liveness probe");
            }
        }
        if apply_system_resume_if_needed(
            &mut seen_resume_gen,
            SYSTEM_RESUME_GENERATION.load(Ordering::SeqCst),
            &mut grace,
            &mut tracker,
            &mut stability,
            Instant::now(),
        ) {
            log::info!(
                "System resume observed by supervisor; deferred restart grace and reset crash-loop window"
            );
        }
        let state = app.state::<AppState>();

        // Read desired state from disk BEFORE acquiring `AppState::inner` mutex (#16).
        let desired_state = crate::desktop_control::read().managed_runtime_desired_state;

        let snapshot = {
            let Ok(inner) = state.inner.lock() else {
                continue;
            };
            if inner.connection_mode != ConnectionMode::Managed
                || inner.dashboard_restart_in_flight
                || desired_state != ManagedRuntimeDesiredState::Running
            {
                continue;
            }
            inner
                .dashboard_handle
                .as_ref()
                .and_then(|h| h.managed_gateway.clone())
                .map(|meta| (inner.backend_generation, meta))
        };
        let mut planned = false;
        if let Some((generation, meta)) = &snapshot {
            match lifecycle::probe(&meta.gateway_home).await {
                Ok(Probe::Ready(owner))
                    if owner.endpoint.instance_id == meta.instance_id
                        && owner.peer == meta.peer =>
                {
                    grace.reset();
                    if stability.observe_healthy(&meta.instance_id, Instant::now()) {
                        match tokio::task::spawn_blocking(runtime::promote_current_runtime_to_lkg)
                            .await
                        {
                            Ok(Ok(Some(lkg))) => {
                                stability.mark_promoted();
                                tracker.clear_auto_rollback_budget();
                                log::info!(
                                    "Promoted managed runtime {} to verified LKG after {}s healthy window",
                                    lkg.runtime_version,
                                    HEALTHY_WINDOW.as_secs()
                                );
                            }
                            Ok(Ok(None)) => {}
                            Ok(Err(err)) => {
                                log::warn!(
                                    "Failed to promote managed runtime to LKG (will retry): {err}"
                                );
                            }
                            Err(err) => {
                                log::warn!("LKG promotion task failed (will retry): {err}");
                            }
                        }
                    }
                    continue;
                }
                Ok(Probe::Ready(_)) => {
                    stability.reset();
                    planned = true;
                }
                Ok(Probe::InTransition) => continue,
                Ok(Probe::Absent) => {
                    planned = observe_gateway_exit(&state, *generation, meta);
                    if !grace.expired(&meta.instance_id, Instant::now()) {
                        continue;
                    }
                    stability.reset();
                }
                Err(error) => {
                    stability.reset();
                    let refused = matches!(error, crate::error::AppError::GatewayOwnerRefused(_));
                    if let Ok(mut inner) = state.inner.lock() {
                        if inner.backend_generation != *generation
                            || inner.dashboard_restart_in_flight
                        {
                            continue;
                        }
                        inner.last_runtime_error = Some(error.to_string());
                        if refused {
                            SUPERVISOR_PAUSED.store(true, Ordering::SeqCst);
                        }
                    }
                    if refused {
                        let _ = app.emit("managed-runtime-changed", ());
                        wait_while_paused().await;
                        tracker.reset();
                        stability.reset();
                    }
                    continue;
                }
            }
        }

        // Decide under the lock, then drop it before the async respawn. On a
        // detected unexpected death we claim the restart guard here so a manual
        // restart / profile switch can't race us on `dashboard_handle`.
        let target_home = {
            let mut inner = match state.inner.lock() {
                Ok(guard) => guard,
                Err(_) => continue,
            };
            if snapshot
                .as_ref()
                .is_some_and(|(generation, _)| inner.backend_generation != *generation)
            {
                continue;
            }
            let liveness = match inner.dashboard_handle.as_ref() {
                None => HandleLiveness::Missing,
                Some(handle) if !handle.is_managed() => HandleLiveness::Unowned,
                Some(_) if snapshot.is_some() => HandleLiveness::OwnedExited,
                // The managed handle was only just installed. Probe it next tick.
                Some(_) => HandleLiveness::OwnedAlive,
            };
            if decide_probe_action(
                inner.connection_mode,
                desired_state,
                inner.dashboard_restart_in_flight,
                liveness,
            ) == ProbeDecision::HealthyOrSkip
            {
                // Healthy (or intentionally skipped). The crash-loop counter is
                // reset by the HEALTHY_WINDOW check below whenever the next
                // real restart is far enough out.
                continue;
            }
            inner.dashboard_restart_in_flight = true;
            inner.hermes_home.clone()
        };

        // Re-read desired state AFTER claiming `dashboard_restart_in_flight` so
        // a manual `managed_runtime_stop` / uninstall that finished between our
        // initial disk read and acquiring the mutex can never be overridden by
        // a stale `Running` snapshot (#16).
        let rechecked_desired = crate::desktop_control::read().managed_runtime_desired_state;
        if rechecked_desired != ManagedRuntimeDesiredState::Running {
            restart::end_restart(&state);
            continue;
        }

        let now = Instant::now();
        let attempt = if planned {
            Some(0)
        } else {
            tracker.next_attempt(now)
        };
        let Some(attempt) = attempt else {
            let lkg_candidate = tokio::task::spawn_blocking(|| {
                runtime::verified_lkg_rollback_candidate()
                    .map(|(cur, lkg)| (cur.runtime_version, lkg.runtime_version))
            })
            .await
            .unwrap_or_else(|err| Err(crate::error::logged_error("无法检查上一稳定内核版本", err)));
            let pause_error = match decide_crash_loop_recovery(&tracker, lkg_candidate) {
                CrashLoopRecovery::AutoRollback {
                    crashing_version,
                    lkg_version,
                } => {
                    log::warn!(
                        "Managed gateway {} crashed {} times in a row; attempting automatic LKG rollback to {}.",
                        crashing_version,
                        tracker.consecutive.saturating_sub(1),
                        lkg_version
                    );
                    grace.reset();
                    stability.reset();
                    match runtime_manager::auto_rollback_to_verified_lkg(&state).await {
                        Ok(outcome) => {
                            restart::end_restart(&state);
                            tracker.record_auto_rollback();
                            let notice_body = format!(
                                "内核版本 {} 连续异常退出，已自动隔离并回退至上一稳定版本 {} 恢复运行。",
                                outcome.crashing_version, outcome.restored_version
                            );
                            log::info!(
                                "Managed gateway auto-rolled back from {} to verified LKG {}",
                                outcome.crashing_version,
                                outcome.restored_version
                            );
                            let _ = app.emit("managed-runtime-changed", ());
                            crate::commands::notify::notify_background_system(
                                &app,
                                "内置内核已自动回退恢复",
                                &notice_body,
                                true,
                            );
                            crate::tray::sync_menu_from_runtime(&app);
                            continue;
                        }
                        Err(err) => {
                            log::error!(
                                "Automatic LKG rollback from {} to {} failed: {}; pausing auto-restart.",
                                crashing_version,
                                lkg_version,
                                err
                            );
                            format!(
                                "内核版本 {} 多次启动失败，自动回退至 {} 也未成功（{}），已暂停自动重启。请手动重启，或检查配置 / 杀毒软件是否拦截。",
                                crashing_version, lkg_version, err
                            )
                        }
                    }
                }
                CrashLoopRecovery::Pause { reason } => {
                    log::error!(
                        "Managed gateway crashed {} times in a row ({}); pausing auto-restart.",
                        tracker.consecutive.saturating_sub(1),
                        reason
                    );
                    if tracker.can_auto_rollback() {
                        "网关多次启动失败，已暂停自动重启。请手动重启，或检查配置 / 杀毒软件是否拦截。"
                            .to_string()
                    } else {
                        "自动回退到上一稳定内核后仍多次异常退出，已暂停自动重启。请手动重启，或检查配置 / 杀毒软件是否拦截。"
                            .to_string()
                    }
                }
            };

            SUPERVISOR_PAUSED.store(true, Ordering::SeqCst);
            if let Ok(mut inner) = state.inner.lock() {
                inner.dashboard_restart_in_flight = false;
                inner.last_runtime_error = Some(pause_error);
            }
            let _ = app.emit("managed-runtime-changed", ());
            crate::commands::notify::notify_background_system(
                &app,
                "内置内核多次异常退出",
                "已达到自动重启上限并暂停重启，请进入维护模式，在「高级 → 引擎与连接 → 内核管理」检查运行状态、回退版本或手动重启。",
                true,
            );
            crate::tray::sync_menu_from_runtime(&app);
            // Stay alive and wait until a manual restart / managed start clears
            // `SUPERVISOR_PAUSED` via `resume_after_manual_restart()`.
            wait_while_paused().await;
            tracker.reset();
            stability.reset();
            log::info!("Gateway supervisor resumed after manual restart.");
            crate::tray::sync_menu_from_runtime(&app);
            continue;
        };

        if planned {
            log::info!("Reattaching after planned Core restart");
        } else {
            log::warn!("Managed gateway exited unexpectedly; auto-restarting (attempt {attempt}/{MAX_CONSECUTIVE_RESTARTS}).");
            AUTO_RESTART_COUNT.fetch_add(1, Ordering::Relaxed);
        }
        grace.reset();
        stability.reset();
        let result = recover(&state, &target_home).await;
        let refused = matches!(&result, Err(crate::error::AppError::GatewayOwnerRefused(_)));
        if refused {
            SUPERVISOR_PAUSED.store(true, Ordering::SeqCst);
        }
        if let Err(ref e) = result {
            if let Ok(mut inner) = state.inner.lock() {
                inner.last_runtime_error = Some(e.to_string());
            }
        }
        restart::end_restart(&state);
        // The WebView may already have switched to OfflineShell while the
        // process was down. Notify it after adoption so it refreshes the new
        // readiness, gateway URL without a manual reload.
        let _ = app.emit("managed-runtime-changed", ());
        crate::tray::sync_menu_from_runtime(&app);

        if refused {
            wait_while_paused().await;
            tracker.reset();
            continue;
        }
        match result {
            Ok(res) => match res.outcome {
                restart::RespawnOutcome::Spawned => {
                    log::info!("Managed gateway auto-restarted.");
                }
                restart::RespawnOutcome::Recovered { error } => {
                    log::warn!(
                        "Managed gateway auto-restart recovered after error: {}",
                        error
                    );
                }
                restart::RespawnOutcome::Down {
                    error,
                    recovery_error,
                } => {
                    log::error!(
                        "Managed gateway auto-restart failed: {} / {}",
                        error,
                        recovery_error
                    );
                }
            },
            Err(e) => log::error!("Managed gateway auto-restart errored: {}", e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;

    #[test]
    fn restart_grace_is_per_instance_and_does_not_extend_on_poll() {
        let mut grace = RestartGrace::default();
        let now = Instant::now();
        assert!(!grace.expired("a", now));
        assert!(!grace.expired("a", now + Duration::from_secs(11)));
        assert!(grace.expired("a", now + Duration::from_secs(12)));
        assert!(!grace.expired("b", now + Duration::from_secs(13)));
    }

    #[test]
    fn probe_decision_skips_non_managed_and_non_running_states() {
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Remote,
                ManagedRuntimeDesiredState::Running,
                false,
                HandleLiveness::Missing,
            ),
            ProbeDecision::HealthyOrSkip
        );
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Local,
                ManagedRuntimeDesiredState::Running,
                false,
                HandleLiveness::OwnedExited,
            ),
            ProbeDecision::HealthyOrSkip
        );
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Managed,
                ManagedRuntimeDesiredState::Stopped,
                false,
                HandleLiveness::Missing,
            ),
            ProbeDecision::HealthyOrSkip
        );
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Managed,
                ManagedRuntimeDesiredState::Uninstalled,
                false,
                HandleLiveness::Missing,
            ),
            ProbeDecision::HealthyOrSkip
        );
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Managed,
                ManagedRuntimeDesiredState::Running,
                true,
                HandleLiveness::Missing,
            ),
            ProbeDecision::HealthyOrSkip
        );
    }

    #[test]
    fn probe_decision_handles_handle_liveness_variants() {
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Managed,
                ManagedRuntimeDesiredState::Running,
                false,
                HandleLiveness::Unowned,
            ),
            ProbeDecision::HealthyOrSkip
        );
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Managed,
                ManagedRuntimeDesiredState::Running,
                false,
                HandleLiveness::OwnedAlive,
            ),
            ProbeDecision::HealthyOrSkip
        );
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Managed,
                ManagedRuntimeDesiredState::Running,
                false,
                HandleLiveness::OwnedExited,
            ),
            ProbeDecision::NeedsRespawn
        );
        // After a failed manual restart or failed respawn, dashboard_handle is
        // None while desired_state is still Running: supervisor must recover
        // (bounded by MAX_CONSECUTIVE_RESTARTS) rather than silently treating
        // None as healthy.
        assert_eq!(
            decide_probe_action(
                ConnectionMode::Managed,
                ManagedRuntimeDesiredState::Running,
                false,
                HandleLiveness::Missing,
            ),
            ProbeDecision::NeedsRespawn
        );
    }

    #[test]
    fn crash_loop_tracker_pauses_after_cap_and_resets_after_healthy_window_or_manual_reset() {
        let mut tracker = CrashLoopTracker::default();
        let start = Instant::now();

        for expected in 1..=MAX_CONSECUTIVE_RESTARTS {
            assert_eq!(
                tracker.next_attempt(start + Duration::from_secs(u64::from(expected))),
                Some(expected)
            );
        }
        // Exceeding the cap returns None to pause auto-restart.
        assert_eq!(
            tracker
                .next_attempt(start + Duration::from_secs(u64::from(MAX_CONSECUTIVE_RESTARTS + 1))),
            None
        );

        // Manual restart reset restores the full retry budget.
        tracker.reset();
        assert_eq!(
            tracker.next_attempt(start + Duration::from_secs(10)),
            Some(1)
        );

        // Staying up past HEALTHY_WINDOW also resets the consecutive count to 1.
        assert_eq!(
            tracker.next_attempt(start + Duration::from_secs(10) + HEALTHY_WINDOW),
            Some(1)
        );
    }

    #[tokio::test]
    #[serial]
    async fn pause_wait_resumes_only_after_manual_restart() {
        SUPERVISOR_PAUSED.store(true, Ordering::SeqCst);
        assert!(is_paused());

        let waiter = tokio::spawn(async {
            wait_while_paused().await;
        });

        // A plain trigger_wake() while still paused must NOT exit the pause loop.
        trigger_wake();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished());
        assert!(is_paused());

        // resume_after_manual_restart() clears the pause flag and wakes the waiter.
        resume_after_manual_restart();
        assert!(!is_paused());
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("waiter should wake after manual restart")
            .expect("waiter task should not panic");
    }

    #[test]
    fn lkg_stability_tracker_promotes_once_after_healthy_window_and_defers_across_sleep() {
        let mut stability = LkgStabilityTracker::default();
        let mut t = Instant::now();

        assert!(!stability.observe_healthy("inst-1", t));
        // Accumulate 55s across regular 5s ticks (below 60s threshold).
        for _ in 0..11 {
            t += Duration::from_secs(5);
            assert!(!stability.observe_healthy("inst-1", t));
        }

        // Large single-tick jump (>15s, e.g. Windows suspend advancing Instant before
        // system-resume fires) must reset the unpromoted accumulator instead of crediting sleep.
        t += Duration::from_secs(30);
        assert!(!stability.observe_healthy("inst-1", t));

        // Explicit sleep/wake mid-window also resets accumulated awake time.
        t += Duration::from_secs(10);
        assert!(!stability.observe_healthy("inst-1", t));
        stability.on_system_resume(t);

        // Accumulate a clean 60s across 12 x 5s awake ticks.
        for _ in 0..11 {
            t += Duration::from_secs(5);
            assert!(!stability.observe_healthy("inst-1", t));
        }
        t += Duration::from_secs(5);
        assert!(stability.observe_healthy("inst-1", t));

        // Transient I/O failure: without mark_promoted(), the next healthy tick retries.
        t += Duration::from_secs(5);
        assert!(stability.observe_healthy("inst-1", t));

        // Once persistence succeeds and mark_promoted() is called, further ticks are no-ops.
        stability.mark_promoted();
        t += Duration::from_secs(5);
        assert!(!stability.observe_healthy("inst-1", t));

        // A new gateway instance must earn its own 60s awake window.
        t += Duration::from_secs(5);
        assert!(!stability.observe_healthy("inst-2", t));
        for _ in 0..11 {
            t += Duration::from_secs(5);
            assert!(!stability.observe_healthy("inst-2", t));
        }
        t += Duration::from_secs(5);
        assert!(stability.observe_healthy("inst-2", t));
    }

    #[test]
    fn crash_loop_recovery_triggers_lkg_rollback_once_and_stops_ping_pong() {
        let mut tracker = CrashLoopTracker::default();
        let t0 = Instant::now();

        // Hit the consecutive crash cap on crashing version v17.
        for i in 1..=MAX_CONSECUTIVE_RESTARTS {
            assert_eq!(
                tracker.next_attempt(t0 + Duration::from_secs(u64::from(i))),
                Some(i)
            );
        }
        assert_eq!(
            tracker.next_attempt(t0 + Duration::from_secs(u64::from(MAX_CONSECUTIVE_RESTARTS + 1))),
            None
        );

        // No LKG -> pause immediately.
        assert!(matches!(
            decide_crash_loop_recovery(&tracker, Err("No verified last-good runtime".into())),
            CrashLoopRecovery::Pause { .. }
        ));

        // Valid verified LKG -> trigger auto-rollback once.
        assert_eq!(
            decide_crash_loop_recovery(&tracker, Ok(("1.0.3-cn.17".into(), "1.0.3-cn.16".into()))),
            CrashLoopRecovery::AutoRollback {
                crashing_version: "1.0.3-cn.17".into(),
                lkg_version: "1.0.3-cn.16".into(),
            }
        );

        // Record auto-rollback: resets crash counter once, but consumes rollback budget.
        tracker.record_auto_rollback();
        assert!(!tracker.can_auto_rollback());
        for i in 1..=MAX_CONSECUTIVE_RESTARTS {
            assert_eq!(
                tracker.next_attempt(t0 + Duration::from_secs(20 + u64::from(i))),
                Some(i)
            );
        }
        assert_eq!(
            tracker.next_attempt(
                t0 + Duration::from_secs(20 + u64::from(MAX_CONSECUTIVE_RESTARTS + 1))
            ),
            None
        );

        // If the rolled-back LKG itself crash-loops, stop with Pause (no ping-pong!).
        assert!(matches!(
            decide_crash_loop_recovery(&tracker, Ok(("1.0.3-cn.16".into(), "1.0.3-cn.15".into()))),
            CrashLoopRecovery::Pause { .. }
        ));

        // Staying healthy for 60s restores the rollback budget for future updates.
        tracker.clear_auto_rollback_budget();
        assert!(tracker.can_auto_rollback());
    }

    #[test]
    #[serial]
    fn system_resume_resets_restart_grace_and_crash_window_preventing_false_rollback() {
        let mut grace = RestartGrace::default();
        let mut tracker = CrashLoopTracker::default();
        let mut stability = LkgStabilityTracker::default();
        let t0 = Instant::now();

        // Simulate 4 crashes and an almost-expired RestartGrace right before sleep.
        for i in 1..=4 {
            assert_eq!(
                tracker.next_attempt(t0 + Duration::from_secs(u64::from(i))),
                Some(i)
            );
        }
        assert!(!grace.expired("inst-sleep", t0 + Duration::from_secs(5)));
        assert!(!stability.observe_healthy("inst-sleep", t0 + Duration::from_secs(5)));

        let mut seen = SYSTEM_RESUME_GENERATION.load(Ordering::SeqCst);
        note_system_resume();
        let wake_at = t0 + Duration::from_secs(30);
        assert!(apply_system_resume_if_needed(
            &mut seen,
            SYSTEM_RESUME_GENERATION.load(Ordering::SeqCst),
            &mut grace,
            &mut tracker,
            &mut stability,
            wake_at,
        ));
        // Duplicate check with no new wake event is a no-op.
        assert!(!apply_system_resume_if_needed(
            &mut seen,
            SYSTEM_RESUME_GENERATION.load(Ordering::SeqCst),
            &mut grace,
            &mut tracker,
            &mut stability,
            wake_at + Duration::from_secs(1),
        ));

        // After wake, RestartGrace starts fresh (not immediately expired despite >12s gap).
        assert!(!grace.expired("inst-sleep", wake_at + Duration::from_secs(1)));
        assert!(!grace.expired("inst-sleep", wake_at + Duration::from_secs(12)));
        assert!(grace.expired("inst-sleep", wake_at + Duration::from_secs(13)));

        // Crash counter was reset on wake: a post-wake restart is attempt 1, NOT 5/rollback.
        assert_eq!(
            tracker.next_attempt(wake_at + Duration::from_secs(2)),
            Some(1)
        );
    }

    #[tokio::test]
    #[serial]
    async fn auto_rollback_preserves_u4c_isolated_scope_and_fails_closed_when_root_missing() {
        use crate::process::managed_env::{
            replace_managed_gateway_scope, ManagedGatewayScope, TestReset,
        };
        let _reset = TestReset;
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let runtime_dir = root.join("runtime");
        let isolated_dir = root.join("isolated-home");
        std::fs::create_dir_all(&runtime_dir).unwrap();
        std::fs::create_dir_all(&isolated_dir).unwrap();

        let prev_root = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, &runtime_dir);
        crate::desktop_control::set_managed_runtime_desired_state(
            ManagedRuntimeDesiredState::Running,
        )
        .unwrap();
        replace_managed_gateway_scope(ManagedGatewayScope::Isolated(isolated_dir.clone()), None)
            .unwrap();

        // Remove the isolated home to violate the U4-c scope invariant.
        std::fs::remove_dir(&isolated_dir).unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = ConnectionMode::Managed;
            inner.dashboard_restart_in_flight = true;
        }
        let err = runtime_manager::auto_rollback_to_verified_lkg(&state)
            .await
            .expect_err("auto rollback must fail closed when U4-c isolated root disappears");
        assert!(
            !runtime::bad_versions_path().exists(),
            "failed U4-c preflight must not mutate quarantine state: {err}"
        );

        // Also verify recovery stop marker blocks auto-rollback (even with stale Running state).
        std::fs::create_dir_all(&isolated_dir).unwrap();
        crate::desktop_control::begin_recovery().unwrap();
        crate::desktop_control::confirm_recovery_stop(false).unwrap();
        assert!(runtime_manager::auto_rollback_to_verified_lkg(&state)
            .await
            .is_err());
        assert_eq!(
            crate::desktop_control::read().managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Stopped
        );

        match prev_root {
            Some(v) => std::env::set_var(runtime::RUNTIME_ROOT_ENV, v),
            None => std::env::remove_var(runtime::RUNTIME_ROOT_ENV),
        }
    }
}
