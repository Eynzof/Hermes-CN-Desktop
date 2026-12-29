//! Native OS sleep/wake detector that emits `"system-resume"` to the WebView
//! and wakes backend supervisors / IM gateway self-healing immediately.
//!
//! WebView JS timers (`setInterval`) are aggressively throttled when the window
//! is minimized to the tray on macOS/Windows, so JS-side clock-skew watchdogs
//! cannot distinguish tray throttling from actual OS sleep (F-19). A tiny native
//! OS thread sleeps on the kernel scheduler instead: tray minimization does NOT
//! throttle a Rust thread, whereas OS sleep freezes the entire process so wall
//! time jumps far ahead of the 2-second sleep interval upon wake.

use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager};

const TICK_INTERVAL: Duration = Duration::from_secs(2);
/// Wall-clock jump on a 2s native sleep that indicates OS suspend/resume.
const RESUME_GAP_THRESHOLD: Duration = Duration::from_secs(12);

pub fn is_resume_gap(wall_gap: Option<Duration>) -> bool {
    wall_gap.is_some_and(|gap| gap >= RESUME_GAP_THRESHOLD)
}

/// Trigger immediate backend self-healing on OS resume, network online, or
/// manual user request from the `/background` page.
pub fn trigger_backend_wake(app: &AppHandle, reason: &'static str, respect_setting: bool) {
    if reason == "system_resume" {
        crate::supervisor::note_system_resume();
    }
    if respect_setting {
        let hermes_home = app
            .state::<crate::state::AppState>()
            .inner
            .lock()
            .map(|inner| inner.hermes_home.clone())
            .unwrap_or_default();
        if !crate::background::read_settings(&hermes_home).wake_reconnect_enabled {
            log::info!("Skipping automatic wake reconnect ({reason}): disabled by user setting");
            return;
        }
    }

    crate::gateway_telemetry::note_wake_event(reason);
    crate::supervisor::trigger_wake();
    crate::gateway_telemetry::trigger_wake(reason);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = crate::background::call_core_gateway_wake(&app_handle).await;
    });
}

/// Spawn a lightweight daemon thread that emits `"system-resume"` after OS sleep
/// and triggers immediate supervisor / gateway watchdog recovery.
pub fn spawn(app: AppHandle) {
    let result = std::thread::Builder::new()
        .name("system-resume-watch".into())
        .spawn(move || {
            let mut last_wall = SystemTime::now();
            loop {
                std::thread::sleep(TICK_INTERVAL);
                let now_wall = SystemTime::now();
                let gap = now_wall.duration_since(last_wall).ok();
                last_wall = now_wall;
                if is_resume_gap(gap) {
                    if let Some(d) = gap {
                        log::info!(
                            "system resume detected (wall gap {}ms), emitting system-resume and waking supervisors",
                            d.as_millis()
                        );
                    }
                    crate::supervisor::note_system_resume();
                    let _ = app.emit("system-resume", ());
                    trigger_backend_wake(&app, "system_resume", true);
                }
            }
        });
    if let Err(err) = result {
        log::warn!("failed to spawn system-resume watcher thread: {}", err);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normal_tick_does_not_trigger_resume() {
        assert!(!is_resume_gap(Some(Duration::from_secs(2))));
        assert!(!is_resume_gap(Some(Duration::from_secs(5))));
        assert!(!is_resume_gap(Some(Duration::from_secs(11))));
    }

    #[test]
    fn backwards_clock_jump_does_not_trigger_resume() {
        assert!(!is_resume_gap(None));
    }

    #[test]
    fn sleep_gap_triggers_resume() {
        assert!(is_resume_gap(Some(Duration::from_secs(12))));
        assert!(is_resume_gap(Some(Duration::from_secs(60))));
    }
}
