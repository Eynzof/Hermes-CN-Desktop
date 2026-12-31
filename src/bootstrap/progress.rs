//! One cold start per desktop process. A renderer arriving late reads the
//! same milestone that was sent to live listeners, with fresh elapsed times.
use std::time::Instant;

use serde::Serialize;
use tauri::{Emitter, Manager};

use crate::state::AppState;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Phase {
    CheckingEnv,
    PreparingRuntime,
    Installing,
    StartingDashboard,
    WaitingGateway,
    Ready,
    ReadyOffline,
    Error,
}

impl Phase {
    fn terminal(self) -> bool {
        matches!(self, Self::Ready | Self::ReadyOffline | Self::Error)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupStatus {
    phase: Phase,
    message: String,
    elapsed_ms: u64,
    stage_elapsed_ms: u64,
}

pub(crate) struct Startup {
    started: Instant,
    changed: Instant,
    phase: Phase,
    message: String,
}

impl Default for Startup {
    fn default() -> Self {
        let started = Instant::now();
        Self {
            started,
            changed: started,
            phase: Phase::CheckingEnv,
            message: String::new(),
        }
    }
}

impl Startup {
    fn advance(&mut self, phase: Phase, message: &str, now: Instant) -> Option<StartupStatus> {
        if self.phase.terminal() || phase < self.phase {
            return None;
        }
        if phase != self.phase {
            self.changed = now;
        }
        self.phase = phase;
        self.message = message.to_owned();
        Some(self.at(now))
    }

    fn at(&self, now: Instant) -> StartupStatus {
        // Reloading a running WebView must not count the entire session.
        let now = if self.phase.terminal() {
            self.changed
        } else {
            now
        };
        StartupStatus {
            phase: self.phase,
            message: self.message.clone(),
            elapsed_ms: now.duration_since(self.started).as_millis() as u64,
            stage_elapsed_ms: now.duration_since(self.changed).as_millis() as u64,
        }
    }

    pub(crate) fn snapshot(&self) -> StartupStatus {
        self.at(Instant::now())
    }
}

pub(super) fn emit_runtime_status(app: &tauri::AppHandle, phase: Phase, message: &str) {
    let state = app.state::<AppState>();
    let status = state
        .startup
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .advance(phase, message, Instant::now());
    if let Some(status) = status {
        log::info!("Startup {:?} +{}ms", status.phase, status.elapsed_ms);
        let _ = app.emit("runtime-status", status);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn live_events_and_late_snapshots_share_the_same_monotonic_clock() {
        let mut boot = Startup::default();
        let start = boot.started;
        let at = |millis| start + Duration::from_millis(millis);
        let mut events = Vec::new();
        for (ms, phase) in [
            (10, Phase::CheckingEnv),
            (25, Phase::PreparingRuntime),
            (52, Phase::Installing),
            (2200, Phase::StartingDashboard),
            (2610, Phase::WaitingGateway),
        ] {
            let event = boot.advance(phase, "detail", at(ms)).unwrap();
            assert_eq!(event.elapsed_ms, ms);
            events.push(serde_json::to_value(event).unwrap()["phase"].clone());
        }
        assert_eq!(
            events,
            [
                "checking-env",
                "preparing-runtime",
                "installing",
                "starting-dashboard",
                "waiting-gateway"
            ]
        );
        assert!(boot.advance(Phase::Installing, "stale", at(2900)).is_none());
        let snapshot = serde_json::to_value(boot.at(at(3300))).unwrap();
        assert_eq!(
            snapshot,
            serde_json::json!({
                "phase":"waiting-gateway", "message":"detail", "elapsedMs":3300, "stageElapsedMs":690
            })
        );
        boot.advance(Phase::Ready, "", at(3800)).unwrap();
        assert_eq!(boot.at(at(60000)).elapsed_ms, 3800);
        assert!(boot.advance(Phase::Error, "late", at(61000)).is_none());
    }

    #[test]
    fn offline_failure_and_fast_attach_do_not_invent_intermediate_steps() {
        for phase in [Phase::ReadyOffline, Phase::Error, Phase::Ready] {
            let mut boot = Startup::default();
            boot.advance(phase, "status", Instant::now()).unwrap();
            assert!(boot
                .advance(Phase::CheckingEnv, "", Instant::now())
                .is_none());
            assert_eq!(boot.snapshot().phase, phase);
            assert_eq!(boot.snapshot().message, "status");
        }
    }
}
