//! Desktop-wide bootstrap and managed-runtime intent.
//!
//! This state deliberately lives beside `connection.json`, not inside
//! HERMES_HOME. It controls the desktop shell itself and must survive profile
//! switches as well as managed-runtime uninstall/reinstall cycles.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::connection;
use crate::error::{AppError, AppResult};
use crate::process::runtime;

const CONTROL_FILE: &str = "desktop-control.json";
const CONTROL_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GuideState {
    Pending,
    Deferred,
    Completed,
}

impl GuideState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Deferred => "deferred",
            Self::Completed => "completed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagedRuntimeDesiredState {
    Running,
    Stopped,
    Uninstalled,
}

impl ManagedRuntimeDesiredState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Stopped => "stopped",
            Self::Uninstalled => "uninstalled",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopControlState {
    pub schema_version: u32,
    pub guide_state: GuideState,
    pub managed_runtime_desired_state: ManagedRuntimeDesiredState,
}

impl DesktopControlState {
    fn fresh_install() -> Self {
        Self {
            schema_version: CONTROL_SCHEMA_VERSION,
            // Clean installs open the 3-step /guide while the managed runtime
            // warms up silently in the background (zero blank wait).
            guide_state: GuideState::Pending,
            managed_runtime_desired_state: ManagedRuntimeDesiredState::Running,
        }
    }

    fn migrated_existing_install() -> Self {
        Self {
            schema_version: CONTROL_SCHEMA_VERSION,
            guide_state: GuideState::Completed,
            managed_runtime_desired_state: ManagedRuntimeDesiredState::Running,
        }
    }
}

pub fn control_path() -> PathBuf {
    runtime::runtime_root().join(CONTROL_FILE)
}

fn read_from(path: &Path) -> Option<DesktopControlState> {
    let raw = fs::read_to_string(path).ok()?;
    let state = serde_json::from_str::<DesktopControlState>(&raw).ok()?;
    (state.schema_version == CONTROL_SCHEMA_VERSION).then_some(state)
}

fn write_to(path: &Path, state: &DesktopControlState) -> AppResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::FileError(format!("no parent dir for {}", path.display())))?;
    fs::create_dir_all(parent)?;
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| AppError::Internal(format!("serialize desktop control: {}", e)))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, format!("{}\n", json))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(tmp, path)?;
    Ok(())
}

/// Initialize the v1 control file without interrupting existing users. Clean
/// installs enter the 3-step `/guide` while prewarming the managed runtime in
/// the background; established installs keep `completed` without interruption,
/// and any explicit stop/uninstall/deferred choice is preserved.
pub fn initialize() -> AppResult<DesktopControlState> {
    let path = control_path();
    if let Some(state) = read_from(&path) {
        // Legacy v1 parked a clean install in pending/stopped, which could trap
        // users in the offline shell. Auto-migrate pending/stopped to
        // pending/running so the managed engine prewarms while /guide renders,
        // without overriding deferred/completed or deliberate stop/uninstall.
        if state.guide_state == GuideState::Pending
            && state.managed_runtime_desired_state == ManagedRuntimeDesiredState::Stopped
        {
            let migrated = DesktopControlState::fresh_install();
            write_to(&path, &migrated)?;
            return Ok(migrated);
        }
        return Ok(state);
    }
    let established = runtime::read_current_record().is_some()
        || connection::config_path().is_file()
        || connection::env_override_active();
    let state = if established {
        DesktopControlState::migrated_existing_install()
    } else {
        DesktopControlState::fresh_install()
    };
    write_to(&path, &state)?;
    Ok(state)
}

pub fn read() -> DesktopControlState {
    read_from(&control_path()).unwrap_or_else(|| {
        if runtime::read_current_record().is_some()
            || connection::config_path().is_file()
            || connection::env_override_active()
        {
            DesktopControlState::migrated_existing_install()
        } else {
            DesktopControlState::fresh_install()
        }
    })
}

pub fn write(state: &DesktopControlState) -> AppResult<()> {
    write_to(&control_path(), state)
}

pub fn set_guide_state(guide_state: GuideState) -> AppResult<DesktopControlState> {
    let mut state = read();
    state.guide_state = guide_state;
    write(&state)?;
    Ok(state)
}

pub fn set_managed_runtime_desired_state(
    desired: ManagedRuntimeDesiredState,
) -> AppResult<DesktopControlState> {
    let mut state = read();
    state.managed_runtime_desired_state = desired;
    write(&state)?;
    Ok(state)
}

/// Decide whether bootstrap may install/start the managed runtime. Clean
/// installs default to running; explicit stop/uninstall intent still keeps the
/// recovery shell offline, while dev's external-dashboard escape hatch keeps
/// its existing behavior.
pub fn should_start_managed_runtime(
    state: &DesktopControlState,
    external_dev_dashboard: bool,
) -> bool {
    external_dev_dashboard
        || state.managed_runtime_desired_state == ManagedRuntimeDesiredState::Running
}

/// Report the actual managed-runtime lifecycle from files/process state.
/// Desired state is intent only: when no valid runtime record exists, the
/// runtime is uninstalled even if a previous control file still says stopped
/// or running.
pub fn managed_runtime_lifecycle_state(installed: bool, running: bool) -> &'static str {
    if running {
        "running"
    } else if installed {
        "stopped"
    } else {
        "uninstalled"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serial_test::serial;
    use tempfile::TempDir;

    #[test]
    #[serial]
    fn clean_install_opens_guide_while_prewarming_managed_runtime() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", root.path());
        let state = initialize().expect("initialize");
        assert_eq!(state.guide_state, GuideState::Pending);
        assert_eq!(
            state.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Running
        );
        assert!(control_path().is_file());
        assert!(should_start_managed_runtime(&state, false));
        assert!(should_start_managed_runtime(&state, true));
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[test]
    #[serial]
    fn pending_stopped_first_run_migrates_to_pending_running() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", root.path());
        write(&DesktopControlState {
            schema_version: CONTROL_SCHEMA_VERSION,
            guide_state: GuideState::Pending,
            managed_runtime_desired_state: ManagedRuntimeDesiredState::Stopped,
        })
        .expect("write legacy first-run state");

        let state = initialize().expect("migrate legacy first-run state");

        assert_eq!(state.guide_state, GuideState::Pending);
        assert_eq!(
            state.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Running
        );
        assert!(should_start_managed_runtime(&state, false));
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[test]
    #[serial]
    fn saved_connection_migrates_existing_user_without_forced_guide() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", root.path());
        connection::write_config(&connection::ConnectionConfig::default())
            .expect("write connection config");
        let state = initialize().expect("initialize");
        assert_eq!(state.guide_state, GuideState::Completed);
        assert_eq!(
            state.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Running
        );
        assert!(should_start_managed_runtime(&state, false));
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[test]
    #[serial]
    fn existing_completed_and_explicit_stop_states_are_preserved() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", root.path());
        write(&DesktopControlState {
            schema_version: CONTROL_SCHEMA_VERSION,
            guide_state: GuideState::Completed,
            managed_runtime_desired_state: ManagedRuntimeDesiredState::Stopped,
        })
        .expect("write completed stopped state");

        let state = initialize().expect("preserve existing completed state");
        assert_eq!(state.guide_state, GuideState::Completed);
        assert_eq!(
            state.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Stopped
        );
        assert!(!should_start_managed_runtime(&state, false));

        write(&DesktopControlState {
            schema_version: CONTROL_SCHEMA_VERSION,
            guide_state: GuideState::Deferred,
            managed_runtime_desired_state: ManagedRuntimeDesiredState::Running,
        })
        .expect("write deferred state");

        let deferred = initialize().expect("preserve deferred state");
        assert_eq!(deferred.guide_state, GuideState::Deferred);
        assert_eq!(
            deferred.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Running
        );
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[test]
    #[serial]
    fn guide_and_runtime_intent_round_trip() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", root.path());
        initialize().expect("initialize");
        set_guide_state(GuideState::Deferred).expect("defer guide");
        set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Uninstalled)
            .expect("set desired state");
        let state = read();
        assert_eq!(state.guide_state, GuideState::Deferred);
        assert_eq!(
            state.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Uninstalled
        );
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }

    #[test]
    fn lifecycle_uses_actual_installation_before_desired_intent() {
        assert_eq!(managed_runtime_lifecycle_state(false, false), "uninstalled");
        assert_eq!(managed_runtime_lifecycle_state(true, false), "stopped");
        assert_eq!(managed_runtime_lifecycle_state(true, true), "running");
    }
}
