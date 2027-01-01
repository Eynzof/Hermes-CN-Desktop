//! One cold start per desktop process. Only elapsed phase times freeze at
//! the terminal milestone. Each WebView read gets a fresh monotonic anchor.
use std::collections::BTreeMap;
use std::path::Path;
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum LaunchKind {
    ColdStart,
    UpgradeInstall,
    WarmAttach,
    Failed,
}

// This is also the diagnostic allowlist. Never include status messages here.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupWaterfall {
    phase: Phase,
    launch_kind: LaunchKind,
    elapsed_ms: u64,
    stage_elapsed_ms: u64,
    rust_env_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    rust_install_ms: Option<u64>,
    rust_core_ms: u64,
    phase_ms: BTreeMap<Phase, u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupStatus {
    #[serde(flatten)]
    pub(crate) waterfall: StartupWaterfall,
    message: String,
    first_launch_after_update: bool,
    anchor_rust_ms: u64,
    anchor_now_ms: u64,
}

pub(crate) struct Startup {
    started: Instant,
    changed_ms: u64,
    phase: Phase,
    completed: BTreeMap<Phase, u64>,
    message: String,
    first_launch_after_update: bool,
    claimed: bool,
    trace: bool,
}

impl Default for Startup {
    fn default() -> Self {
        Self {
            started: Instant::now(),
            changed_ms: 0,
            phase: Phase::CheckingEnv,
            completed: BTreeMap::new(),
            message: String::new(),
            first_launch_after_update: false,
            claimed: false,
            trace: std::env::var_os("HERMES_STARTUP_TRACE").as_deref() == Some("1".as_ref()),
        }
    }
}

impl Startup {
    // Called only after acquiring the instance guard. A focus-only second
    // instance and AppState fixtures must never consume the update marker.
    pub(crate) fn begin_process(&mut self, started: Instant, root: &Path) {
        self.started = started;
        let marker = root.join("last-desktop-version");
        let version = env!("CARGO_PKG_VERSION");
        let previous = std::fs::read_to_string(&marker).ok();
        if previous.as_deref() != Some(version) {
            self.first_launch_after_update = previous.is_some_and(|s| !s.trim().is_empty());
            let _ = std::fs::create_dir_all(root).and_then(|_| std::fs::write(marker, version));
        }
    }

    pub(crate) fn claim_sample(&mut self) -> bool {
        !std::mem::replace(&mut self.claimed, true)
    }

    fn advance(&mut self, phase: Phase, message: &str, now: Instant) -> Option<StartupStatus> {
        if self.phase.terminal() || phase < self.phase {
            return None;
        }
        let elapsed = now.duration_since(self.started).as_millis() as u64;
        let stage = elapsed - self.changed_ms;
        if self.trace {
            // At a transition stage_ms is the duration just completed.
            let name = serde_json::json!(phase);
            eprintln!(
                "[hermes-startup] phase={} elapsed_ms={elapsed} stage_ms={stage}",
                name.as_str().unwrap_or_default()
            );
        }
        if phase != self.phase {
            self.completed.insert(self.phase, stage);
            self.changed_ms = elapsed;
        }
        self.phase = phase;
        self.message = message.to_owned();
        Some(self.at(now))
    }

    fn at(&self, now: Instant) -> StartupStatus {
        let anchor = now.duration_since(self.started).as_millis() as u64;
        let elapsed_ms = if self.phase.terminal() {
            self.changed_ms
        } else {
            anchor
        };
        let stage_elapsed_ms = elapsed_ms - self.changed_ms;
        let mut phase_ms = self.completed.clone();
        if !self.phase.terminal() {
            phase_ms.insert(self.phase, stage_elapsed_ms);
        }
        let duration = |p| phase_ms.get(&p).copied().unwrap_or_default();
        let launch_kind = match self.phase {
            Phase::ReadyOffline | Phase::Error => LaunchKind::Failed,
            _ if phase_ms.contains_key(&Phase::Installing) => LaunchKind::UpgradeInstall,
            Phase::Ready
                if !phase_ms.contains_key(&Phase::StartingDashboard)
                    && !phase_ms.contains_key(&Phase::WaitingGateway) =>
            {
                LaunchKind::WarmAttach
            }
            _ => LaunchKind::ColdStart,
        };
        StartupStatus {
            waterfall: StartupWaterfall {
                phase: self.phase,
                launch_kind,
                elapsed_ms,
                stage_elapsed_ms,
                rust_env_ms: duration(Phase::CheckingEnv) + duration(Phase::PreparingRuntime),
                rust_install_ms: phase_ms.get(&Phase::Installing).copied(),
                rust_core_ms: duration(Phase::StartingDashboard) + duration(Phase::WaitingGateway),
                phase_ms,
            },
            message: self.message.clone(),
            first_launch_after_update: self.first_launch_after_update,
            anchor_rust_ms: anchor,
            anchor_now_ms: anchor,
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
        log::info!(
            "Startup {:?} +{}ms",
            status.waterfall.phase,
            status.waterfall.elapsed_ms
        );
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
        for (ms, phase) in [
            (10, Phase::CheckingEnv),
            (25, Phase::PreparingRuntime),
            (52, Phase::Installing),
            (2200, Phase::StartingDashboard),
            (2610, Phase::WaitingGateway),
        ] {
            let event = boot.advance(phase, "detail", at(ms)).unwrap();
            assert_eq!(event.waterfall.elapsed_ms, ms);
            assert_eq!(event.waterfall.phase, phase);
        }
        assert!(boot.advance(Phase::Installing, "stale", at(2900)).is_none());
        let snapshot = serde_json::to_value(boot.at(at(3300))).unwrap();
        assert_eq!(
            snapshot,
            serde_json::json!({
                "phase":"waiting-gateway", "message":"detail", "elapsedMs":3300, "stageElapsedMs":690,
                "launchKind":"upgrade_install","rustEnvMs":52,"rustInstallMs":2148,"rustCoreMs":1100,
                "anchorRustMs":3300,"anchorNowMs":3300,"firstLaunchAfterUpdate":false,
                "phaseMs":{"checking-env":25,"preparing-runtime":27,"installing":2148,
                           "starting-dashboard":410,"waiting-gateway":690}
            })
        );
        boot.advance(Phase::Ready, "", at(3800)).unwrap();
        let late = boot.at(at(60000));
        assert_eq!(late.anchor_now_ms, 60000);
        assert_eq!(late.waterfall.elapsed_ms, 3800);
        assert_eq!(late.waterfall.rust_core_ms, 1600);
        assert_eq!(late.waterfall.launch_kind, LaunchKind::UpgradeInstall);
        assert!(boot.advance(Phase::Error, "late", at(61000)).is_none());
    }

    #[test]
    fn offline_failure_and_fast_attach_do_not_invent_intermediate_steps() {
        for (stage, phase, expected) in [
            (None, Phase::Ready, LaunchKind::WarmAttach),
            (
                Some(Phase::WaitingGateway),
                Phase::Ready,
                LaunchKind::ColdStart,
            ),
            (
                Some(Phase::StartingDashboard),
                Phase::Ready,
                LaunchKind::ColdStart,
            ),
            (Some(Phase::Installing), Phase::Error, LaunchKind::Failed),
            (None, Phase::ReadyOffline, LaunchKind::Failed),
        ] {
            let mut boot = Startup::default();
            if let Some(stage) = stage {
                boot.advance(stage, "", boot.started).unwrap();
            }
            boot.advance(phase, "status", Instant::now()).unwrap();
            assert!(boot
                .advance(Phase::CheckingEnv, "", Instant::now())
                .is_none());
            let snapshot = boot.snapshot();
            assert_eq!(snapshot.waterfall.phase, phase);
            assert_eq!(snapshot.waterfall.launch_kind, expected);
            assert_eq!(
                snapshot.waterfall.rust_install_ms.is_some(),
                stage == Some(Phase::Installing)
            );
            assert_eq!(snapshot.message, "status");
            assert!(boot.claim_sample());
            assert!(!boot.claim_sample());
        }
    }

    #[test]
    #[serial_test::serial]
    fn update_marker_is_consumed_once_and_trace_is_opt_in() {
        let dir = tempfile::tempdir().unwrap();
        let old = std::env::var_os("HERMES_STARTUP_TRACE");
        std::env::set_var("HERMES_STARTUP_TRACE", "1");
        let mut boot = Startup::default();
        std::env::remove_var("HERMES_STARTUP_TRACE");
        let mut next = Startup::default();
        if let Some(value) = old {
            std::env::set_var("HERMES_STARTUP_TRACE", value);
        }
        assert!(boot.trace && !next.trace);
        std::fs::write(dir.path().join("last-desktop-version"), "previous").unwrap();
        boot.begin_process(Instant::now(), dir.path());
        assert!(
            boot.advance(Phase::Ready, "", Instant::now())
                .unwrap()
                .first_launch_after_update
        );
        next.begin_process(Instant::now(), dir.path());
        assert!(!next.snapshot().first_launch_after_update);
    }
}
