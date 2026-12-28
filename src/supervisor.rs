//! Supervise a detached managed Gateway by verified control-socket identity.
//! Respect explicit stop, external connections, maintenance and crash-loop pauses.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use tauri::{Emitter, Manager};
use tokio::sync::Notify;

use crate::commands::restart;
use crate::connection::ConnectionMode;
use crate::desktop_control::ManagedRuntimeDesiredState;
use crate::process::lifecycle::{self, LifecycleLock, Probe};
use crate::state::AppState;

static SUPERVISOR_WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);
static AUTO_RESTART_COUNT: AtomicU32 = AtomicU32::new(0);
static SUPERVISOR_PAUSED: AtomicBool = AtomicBool::new(false);
static MANAGED_BACKGROUND_TASKS_STARTED: AtomicBool = AtomicBool::new(false);

/// Wake the gateway supervisor immediately (e.g., on OS resume or network
/// recovery) instead of waiting for the next 5s poll tick.
pub fn trigger_wake() {
    SUPERVISOR_WAKE.notify_one();
}

/// Clear crash-loop pause state after a manual restart, managed start, or
/// connection switch into Managed mode succeeds, and wake the parked
/// supervisor so it resumes monitoring with a fresh retry budget.
pub fn resume_after_manual_restart() {
    if SUPERVISOR_PAUSED.swap(false, Ordering::SeqCst) {
        log::info!("Clearing gateway supervisor pause state after manual restart");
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

#[cfg(all(test, unix))]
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

    fn reset(&mut self) {
        self.consecutive = 0;
        self.last_restart = None;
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
    SUPERVISOR_PAUSED.store(false, Ordering::SeqCst);

    loop {
        tokio::select! {
            _ = ticker.tick() => {}
            _ = SUPERVISOR_WAKE.notified() => {
                log::info!("Gateway supervisor woken early for immediate liveness probe");
            }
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
                    grace.0 = None;
                    continue;
                }
                Ok(Probe::Ready(_)) => planned = true,
                Ok(Probe::InTransition) => continue,
                Ok(Probe::Absent) => {
                    if !grace.expired(&meta.instance_id, Instant::now()) {
                        continue;
                    }
                    planned = meta.planned_exit();
                }
                Err(error) => {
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
            log::error!(
                "Managed gateway crashed {} times in a row; pausing auto-restart.",
                tracker.consecutive.saturating_sub(1)
            );
            SUPERVISOR_PAUSED.store(true, Ordering::SeqCst);
            if let Ok(mut inner) = state.inner.lock() {
                inner.dashboard_restart_in_flight = false;
                inner.last_runtime_error = Some(
                    "网关多次启动失败，已暂停自动重启。请手动重启，或检查配置 / 杀毒软件是否拦截。"
                        .to_string(),
                );
            }
            crate::commands::notify::notify_background_system(
                &app,
                "内置内核多次异常退出",
                "已达到自动重启上限并暂停重启，请打开「后台服务」检查运行状态或手动重启。",
                true,
            );
            crate::tray::sync_menu_from_runtime(&app);
            // Stay alive and wait until a manual restart / managed start clears
            // `SUPERVISOR_PAUSED` via `resume_after_manual_restart()`.
            wait_while_paused().await;
            tracker.reset();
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
        grace.0 = None;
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
}
