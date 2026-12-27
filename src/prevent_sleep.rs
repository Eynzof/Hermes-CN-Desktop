//! Cross-platform App Nap & idle-sleep prevention controller.
//!
//! Three orthogonal guard layers:
//! 1. **App Nap guard** (macOS, default ON): holds
//!    `NSActivityUserInitiatedAllowingIdleSystemSleep` so macOS never throttles
//!    background timers/heartbeats while still allowing normal idle display &
//!    system sleep.
//! 2. **Active work RAII guard** (macOS + Windows, default ON): temporarily
//!    upgrades to preventing idle system sleep while Agent turns, Kanban tasks,
//!    or software update downloads are active, releasing immediately when work
//!    ends.
//! 3. **7×24 AC Gateway host mode** (macOS + Windows, default OFF): when enabled
//!    by the user, prevents idle system sleep while on AC power AND the IM
//!    gateway is running.
//!
//! Windows safety: `SetThreadExecutionState` is thread-local in Win32, so all
//! Windows execution-state transitions are funnelled onto a single dedicated
//! worker thread to guarantee acquire/release parity across async tasks.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SleepPolicy {
    pub prevent_app_nap: bool,
    pub prevent_sleep_during_work: bool,
    pub prevent_sleep_on_ac_gateway: bool,
}

impl Default for SleepPolicy {
    fn default() -> Self {
        Self {
            prevent_app_nap: true,
            prevent_sleep_during_work: true,
            prevent_sleep_on_ac_gateway: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SleepGuardStatus {
    pub app_nap_guarded: bool,
    pub idle_sleep_prevented: bool,
    pub active_work_leases: usize,
    pub external_active_tasks: usize,
    pub ac_gateway_active: bool,
    pub on_ac_power: Option<bool>,
    pub active_reasons: Vec<String>,
}

/// Pure decision function for which native sleep assertions should be active.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EffectiveAssertions {
    pub app_nap: bool,
    pub idle_sleep: bool,
    pub ac_gateway_active: bool,
    pub reasons: Vec<String>,
}

pub fn compute_effective_assertions(
    policy: SleepPolicy,
    work_reasons: &[String],
    external_active_tasks: usize,
    gateway_running: bool,
    on_ac_power: Option<bool>,
) -> EffectiveAssertions {
    let mut reasons = Vec::new();
    let has_work = !work_reasons.is_empty() || external_active_tasks > 0;
    let work_sleep = policy.prevent_sleep_during_work && has_work;
    if work_sleep {
        for reason in work_reasons {
            if !reasons.contains(reason) {
                reasons.push(reason.clone());
            }
        }
        if external_active_tasks > 0 {
            reasons.push(format!("{external_active_tasks} 个进行中后台任务"));
        }
    }
    let ac_gateway_active =
        policy.prevent_sleep_on_ac_gateway && gateway_running && on_ac_power == Some(true);
    if ac_gateway_active {
        reasons.push("插电 7×24 IM 网关保活".to_string());
    }
    let idle_sleep = work_sleep || ac_gateway_active;
    let app_nap = policy.prevent_app_nap;
    EffectiveAssertions {
        app_nap,
        idle_sleep,
        ac_gateway_active,
        reasons,
    }
}

/// Parse `pmset -g ps` output on macOS to determine whether the host is on AC power.
pub fn parse_pmset_ac_power(output: &str) -> Option<bool> {
    let first_line = output.lines().next()?.trim();
    if first_line.contains("AC Power") {
        Some(true)
    } else if first_line.contains("Battery Power") || first_line.contains("UPS Power") {
        Some(false)
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
pub fn detect_on_ac_power() -> Option<bool> {
    use crate::win_console::HideConsoleWindow;

    let out = std::process::Command::new("/usr/bin/pmset")
        .hide_console_window()
        .args(["-g", "ps"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    parse_pmset_ac_power(&text)
}

#[cfg(target_os = "windows")]
pub fn detect_on_ac_power() -> Option<bool> {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};

    let mut status = SYSTEM_POWER_STATUS {
        ACLineStatus: 255,
        BatteryFlag: 0,
        BatteryLifePercent: 255,
        SystemStatusFlag: 0,
        BatteryLifeTime: 0,
        BatteryFullLifeTime: 0,
    };
    // SAFETY: `status` is a valid out-pointer to `SYSTEM_POWER_STATUS`.
    let ok = unsafe { GetSystemPowerStatus(&mut status) };
    if ok == 0 {
        return None;
    }
    match status.ACLineStatus {
        1 => Some(true),
        0 => Some(false),
        _ => None,
    }
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
pub fn detect_on_ac_power() -> Option<bool> {
    None
}

#[cfg(target_os = "macos")]
mod platform {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_foundation::{NSActivityOptions, NSObjectProtocol, NSProcessInfo, NSString};

    pub struct NativeAssertion {
        process_info: Retained<NSProcessInfo>,
        activity_token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    }

    // SAFETY: `NSProcessInfo` and its opaque activity tokens are thread-safe to
    // retain and pass to `endActivity:` across threads per Apple documentation.
    unsafe impl Send for NativeAssertion {}

    impl NativeAssertion {
        pub fn begin_app_nap(reason: &str) -> Option<Self> {
            let process_info = NSProcessInfo::processInfo();
            let reason_str = NSString::from_str(reason);
            let options = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep;
            let token = process_info.beginActivityWithOptions_reason(options, &reason_str);
            log::debug!("[prevent-sleep] macOS App Nap guard acquired: {reason}");
            Some(Self {
                process_info,
                activity_token: token,
            })
        }

        pub fn begin_idle_sleep(reason: &str) -> Option<Self> {
            let process_info = NSProcessInfo::processInfo();
            let reason_str = NSString::from_str(reason);
            let options =
                NSActivityOptions::UserInitiated | NSActivityOptions::IdleSystemSleepDisabled;
            let token = process_info.beginActivityWithOptions_reason(options, &reason_str);
            log::debug!("[prevent-sleep] macOS idle-sleep guard acquired: {reason}");
            Some(Self {
                process_info,
                activity_token: token,
            })
        }
    }

    impl Drop for NativeAssertion {
        fn drop(&mut self) {
            unsafe {
                self.process_info.endActivity(&self.activity_token);
            }
            log::debug!("[prevent-sleep] macOS assertion released");
        }
    }

    pub struct NativeBackend {
        app_nap: Option<NativeAssertion>,
        idle_sleep: Option<NativeAssertion>,
    }

    impl NativeBackend {
        pub fn new() -> Self {
            Self {
                app_nap: None,
                idle_sleep: None,
            }
        }

        pub fn apply(&mut self, app_nap: bool, idle_sleep: bool, reason: &str) {
            match (app_nap, self.app_nap.is_some()) {
                (true, false) => {
                    self.app_nap = NativeAssertion::begin_app_nap("Hermes background daemon");
                }
                (false, true) => {
                    self.app_nap = None;
                }
                _ => {}
            }
            match (idle_sleep, self.idle_sleep.is_some()) {
                (true, false) => {
                    self.idle_sleep = NativeAssertion::begin_idle_sleep(reason);
                }
                (false, true) => {
                    self.idle_sleep = None;
                }
                _ => {}
            }
        }

        pub fn app_nap_active(&self) -> bool {
            self.app_nap.is_some()
        }

        pub fn idle_sleep_active(&self) -> bool {
            self.idle_sleep.is_some()
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::sync::mpsc;

    pub struct NativeBackend {
        tx: Option<mpsc::Sender<bool>>,
        idle_sleep: bool,
    }

    impl NativeBackend {
        pub fn new() -> Self {
            let (tx, rx) = mpsc::channel::<bool>();
            let spawned = std::thread::Builder::new()
                .name("prevent-sleep-win".into())
                .spawn(move || {
                    use windows_sys::Win32::System::Power::{
                        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
                    };
                    let mut active = false;
                    while let Ok(want_idle_guard) = rx.recv() {
                        if want_idle_guard == active {
                            continue;
                        }
                        let flags = if want_idle_guard {
                            ES_CONTINUOUS | ES_SYSTEM_REQUIRED
                        } else {
                            ES_CONTINUOUS
                        };
                        // SAFETY: Win32 thread-local power assertion updated on one dedicated thread.
                        unsafe {
                            SetThreadExecutionState(flags);
                        }
                        active = want_idle_guard;
                        log::debug!("[prevent-sleep] Windows idle-sleep guard = {active}");
                    }
                    if active {
                        unsafe {
                            SetThreadExecutionState(ES_CONTINUOUS);
                        }
                    }
                });
            match spawned {
                Ok(_) => Self {
                    tx: Some(tx),
                    idle_sleep: false,
                },
                Err(err) => {
                    log::warn!("Failed to spawn Windows prevent-sleep thread: {err}");
                    Self {
                        tx: None,
                        idle_sleep: false,
                    }
                }
            }
        }

        pub fn apply(&mut self, _app_nap: bool, idle_sleep: bool, _reason: &str) {
            if self.idle_sleep == idle_sleep {
                return;
            }
            if let Some(tx) = &self.tx {
                if tx.send(idle_sleep).is_ok() {
                    self.idle_sleep = idle_sleep;
                }
            }
        }

        pub fn app_nap_active(&self) -> bool {
            false
        }

        pub fn idle_sleep_active(&self) -> bool {
            self.idle_sleep
        }
    }
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
mod platform {
    pub struct NativeBackend {
        idle_sleep: bool,
    }

    impl NativeBackend {
        pub fn new() -> Self {
            Self { idle_sleep: false }
        }

        pub fn apply(&mut self, _app_nap: bool, idle_sleep: bool, _reason: &str) {
            self.idle_sleep = idle_sleep;
        }

        pub fn app_nap_active(&self) -> bool {
            false
        }

        pub fn idle_sleep_active(&self) -> bool {
            self.idle_sleep
        }
    }
}

struct SleepController {
    policy: SleepPolicy,
    leases: HashMap<u64, String>,
    external_active_tasks: usize,
    gateway_running: bool,
    on_ac_power: Option<bool>,
    backend: platform::NativeBackend,
}

impl SleepController {
    fn new() -> Self {
        Self {
            policy: SleepPolicy::default(),
            leases: HashMap::new(),
            external_active_tasks: 0,
            gateway_running: false,
            on_ac_power: None,
            backend: platform::NativeBackend::new(),
        }
    }

    fn work_reasons(&self) -> Vec<String> {
        let mut reasons: Vec<String> = self.leases.values().cloned().collect();
        reasons.sort();
        reasons.dedup();
        reasons
    }

    fn reconcile(&mut self) {
        let reasons = self.work_reasons();
        let eff = compute_effective_assertions(
            self.policy,
            &reasons,
            self.external_active_tasks,
            self.gateway_running,
            self.on_ac_power,
        );
        let summary = if eff.reasons.is_empty() {
            "Hermes active task".to_string()
        } else {
            eff.reasons.join(" · ")
        };
        self.backend.apply(eff.app_nap, eff.idle_sleep, &summary);
    }

    fn snapshot(&self) -> SleepGuardStatus {
        let reasons = self.work_reasons();
        let eff = compute_effective_assertions(
            self.policy,
            &reasons,
            self.external_active_tasks,
            self.gateway_running,
            self.on_ac_power,
        );
        SleepGuardStatus {
            app_nap_guarded: self.backend.app_nap_active(),
            idle_sleep_prevented: self.backend.idle_sleep_active(),
            active_work_leases: self.leases.len(),
            external_active_tasks: self.external_active_tasks,
            ac_gateway_active: eff.ac_gateway_active,
            on_ac_power: self.on_ac_power,
            active_reasons: eff.reasons,
        }
    }
}

static NEXT_LEASE_ID: AtomicU64 = AtomicU64::new(1);
static CONTROLLER: LazyLock<Mutex<SleepController>> =
    LazyLock::new(|| Mutex::new(SleepController::new()));

/// RAII guard for an active background operation (software update download,
/// agent run, etc.). Dropping the guard releases its lease and drops the OS
/// idle-sleep assertion as soon as no other lease or AC gateway mode needs it.
pub struct Guard {
    lease_id: u64,
}

impl Guard {
    pub fn new(reason: &str) -> Option<Self> {
        let lease_id = NEXT_LEASE_ID.fetch_add(1, Ordering::Relaxed);
        let mut ctrl = CONTROLLER
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ctrl.leases.insert(lease_id, reason.to_string());
        ctrl.reconcile();
        Some(Self { lease_id })
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        let mut ctrl = CONTROLLER
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ctrl.leases.remove(&self.lease_id);
        ctrl.reconcile();
    }
}

/// Apply updated power policy from user settings and reconcile assertions.
pub fn apply_policy(policy: SleepPolicy) {
    let on_ac = if policy.prevent_sleep_on_ac_gateway {
        detect_on_ac_power()
    } else {
        None
    };
    let mut ctrl = CONTROLLER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ctrl.policy = policy;
    if on_ac.is_some() || !policy.prevent_sleep_on_ac_gateway {
        ctrl.on_ac_power = on_ac;
    }
    ctrl.reconcile();
}

/// Update observed runtime activity (active turns/kanban/cron + gateway liveness).
/// Called from the watchdog poll and turn relay; only queries AC power when the
/// user has opted into 7×24 AC gateway host mode.
pub fn sync_runtime_activity(external_active_tasks: usize, gateway_running: bool) {
    let should_probe_ac = {
        let ctrl = CONTROLLER
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ctrl.policy.prevent_sleep_on_ac_gateway && gateway_running
    };
    let on_ac = if should_probe_ac {
        detect_on_ac_power()
    } else {
        None
    };
    let mut ctrl = CONTROLLER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ctrl.external_active_tasks = external_active_tasks;
    ctrl.gateway_running = gateway_running;
    if should_probe_ac {
        ctrl.on_ac_power = on_ac;
    } else if !ctrl.policy.prevent_sleep_on_ac_gateway {
        ctrl.on_ac_power = None;
    }
    ctrl.reconcile();
}

/// Release all sleep guards on app exit.
pub fn release_all() {
    let mut ctrl = CONTROLLER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ctrl.policy = SleepPolicy {
        prevent_app_nap: false,
        prevent_sleep_during_work: false,
        prevent_sleep_on_ac_gateway: false,
    };
    ctrl.leases.clear();
    ctrl.external_active_tasks = 0;
    ctrl.gateway_running = false;
    ctrl.reconcile();
}

/// Read current sleep guard status for UI display.
pub fn status() -> SleepGuardStatus {
    CONTROLLER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .snapshot()
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;

    #[test]
    fn default_policy_guards_app_nap_only_when_idle() {
        let eff = compute_effective_assertions(SleepPolicy::default(), &[], 0, true, Some(true));
        assert!(eff.app_nap);
        assert!(!eff.idle_sleep);
        assert!(!eff.ac_gateway_active);
        assert!(eff.reasons.is_empty());
    }

    #[test]
    fn work_lease_escalates_idle_sleep_when_policy_enabled() {
        let eff = compute_effective_assertions(
            SleepPolicy::default(),
            &["下载更新".into()],
            0,
            false,
            None,
        );
        assert!(eff.app_nap);
        assert!(eff.idle_sleep);
        assert_eq!(eff.reasons, vec!["下载更新".to_string()]);

        let disabled = compute_effective_assertions(
            SleepPolicy {
                prevent_sleep_during_work: false,
                ..SleepPolicy::default()
            },
            &["下载更新".into()],
            2,
            false,
            None,
        );
        assert!(!disabled.idle_sleep);
    }

    #[test]
    fn ac_gateway_mode_requires_ac_power_and_running_gateway() {
        let host_policy = SleepPolicy {
            prevent_sleep_on_ac_gateway: true,
            ..SleepPolicy::default()
        };
        let on_ac_running = compute_effective_assertions(host_policy, &[], 0, true, Some(true));
        assert!(on_ac_running.idle_sleep);
        assert!(on_ac_running.ac_gateway_active);

        let on_battery = compute_effective_assertions(host_policy, &[], 0, true, Some(false));
        assert!(!on_battery.idle_sleep);
        assert!(!on_battery.ac_gateway_active);

        let gateway_down = compute_effective_assertions(host_policy, &[], 0, false, Some(true));
        assert!(!gateway_down.idle_sleep);
        assert!(!gateway_down.ac_gateway_active);
    }

    #[test]
    fn parses_pmset_power_source_lines() {
        assert_eq!(
            parse_pmset_ac_power(
                "Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged;"
            ),
            Some(true)
        );
        assert_eq!(
            parse_pmset_ac_power(
                "Now drawing from 'Battery Power'\n -InternalBattery-0\t88%; discharging;"
            ),
            Some(false)
        );
        assert_eq!(parse_pmset_ac_power(""), None);
    }

    #[test]
    #[serial]
    fn raii_guard_acquires_and_releases_cleanly() {
        release_all();
        apply_policy(SleepPolicy::default());
        assert_eq!(status().active_work_leases, 0);
        assert!(!status().idle_sleep_prevented);

        {
            let _guard = Guard::new("软件更新下载").expect("guard created");
            let snap = status();
            assert_eq!(snap.active_work_leases, 1);
            assert!(snap.idle_sleep_prevented);
            assert!(snap.active_reasons.iter().any(|r| r == "软件更新下载"));
        }

        let after = status();
        assert_eq!(after.active_work_leases, 0);
        assert!(!after.idle_sleep_prevented);
        release_all();
    }
}
