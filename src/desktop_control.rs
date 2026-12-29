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
    fn offline() -> Self {
        Self {
            managed_runtime_desired_state: ManagedRuntimeDesiredState::Stopped,
            ..Self::migrated_existing_install()
        }
    }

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

// A legacy v1 file has no recovery field. Only a verified stop may clear
// Stopping, and only a committed pair or explicit clear may undo Pending.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Recovery {
    Stopping,
    Stopped,
    Pending,
}

#[derive(Serialize, Deserialize)]
struct StoredControl {
    #[serde(flatten)]
    state: DesktopControlState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recovery: Option<Recovery>,
}

impl StoredControl {
    fn load(path: &Path) -> AppResult<Self> {
        let raw = match fs::read(path) {
            Ok(raw) => raw,
            Err(err)
                if err.kind() == std::io::ErrorKind::NotFound
                    && path
                        .symlink_metadata()
                        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
            {
                return Ok(Self::initial());
            }
            Err(err) => return Err(AppError::FileError(format!("无法读取桌面控制状态：{err}"))),
        };
        let stored: Self = serde_json::from_slice(&raw)
            .map_err(|err| AppError::FileError(format!("桌面控制状态损坏：{err}")))?;
        if stored.state.schema_version != CONTROL_SCHEMA_VERSION {
            return Err(AppError::FileError("不支持的桌面控制状态版本".into()));
        }
        Ok(stored)
    }

    fn initial() -> Self {
        let established = runtime::read_current_record().is_some()
            || connection::config_path().is_file()
            || connection::env_override_active();
        let state = if established {
            DesktopControlState::migrated_existing_install()
        } else {
            DesktopControlState::fresh_install()
        };
        Self {
            state,
            recovery: None,
        }
    }

    fn require_committed(&self) -> AppResult<()> {
        if matches!(self.recovery, Some(Recovery::Pending | Recovery::Stopping)) {
            return Err(AppError::RuntimeUnavailable(
                "托管策略切换未完成，请先恢复内核".into(),
            ));
        }
        Ok(())
    }

    fn require_switch_allowed(&self) -> AppResult<()> {
        self.require_committed()?;
        if self.recovery.is_some() {
            return Err(AppError::RuntimeUnavailable("内核已停止".into()));
        }
        Ok(())
    }
}

// Guide updates, migration and runtime intent all share the entire read /
// modify / replace transaction. Never lock the inode that is being replaced.
fn update<T>(edit: impl FnOnce(&mut StoredControl) -> AppResult<T>) -> AppResult<T> {
    update_control(false, edit)
}

fn update_control<T>(
    repair: bool,
    edit: impl FnOnce(&mut StoredControl) -> AppResult<T>,
) -> AppResult<T> {
    use std::io::Write;
    let path = control_path();
    let parent = path.parent().ok_or(AppError::NotReady)?;
    fs::create_dir_all(parent)?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(parent.join("desktop-control.lock"))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    let mut stored = match StoredControl::load(&path) {
        Ok(stored) => stored,
        // Only explicit host recovery can replace an invalid control file.
        // A stop without clearing the policy cannot prove the old pair safe.
        Err(_) if repair => StoredControl {
            state: DesktopControlState::offline(),
            recovery: Some(Recovery::Pending),
        },
        Err(err) => return Err(err),
    };
    let result = edit(&mut stored)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer_pretty(&mut tmp, &stored)
        .map_err(|e| AppError::FileError(e.to_string()))?;
    writeln!(tmp)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| AppError::from(e.error))?;
    Ok(result)
}

/// Re-enable only the legacy first-run prewarm. Host recovery survives a
/// cold desktop launch, including while the first-run guide is pending.
pub fn initialize() -> AppResult<DesktopControlState> {
    update(|stored| {
        if stored.recovery.is_none()
            && stored.state.guide_state == GuideState::Pending
            && stored.state.managed_runtime_desired_state == ManagedRuntimeDesiredState::Stopped
        {
            stored.state = DesktopControlState::fresh_install();
        }
        Ok(stored.state.clone())
    })
}

pub fn read() -> DesktopControlState {
    StoredControl::load(&control_path())
        .map(|stored| stored.state)
        .unwrap_or_else(|_| DesktopControlState::offline())
}

pub fn write(state: &DesktopControlState) -> AppResult<()> {
    update(|stored| {
        stored.require_committed()?;
        stored.state = state.clone();
        if state.managed_runtime_desired_state != ManagedRuntimeDesiredState::Stopped {
            stored.recovery = None;
        }
        Ok(())
    })
}

pub fn set_guide_state(guide_state: GuideState) -> AppResult<DesktopControlState> {
    update(|stored| {
        stored.state.guide_state = guide_state;
        Ok(stored.state.clone())
    })
}

pub fn set_managed_runtime_desired_state(
    desired: ManagedRuntimeDesiredState,
) -> AppResult<DesktopControlState> {
    update(|stored| {
        if desired == ManagedRuntimeDesiredState::Running {
            stored.require_committed()?;
            crate::process::managed_env::check_current_policy()?;
            stored.recovery = None;
        }
        stored.state.managed_runtime_desired_state = desired;
        Ok(stored.state.clone())
    })
}

pub(crate) fn require_committed_policy() -> AppResult<()> {
    StoredControl::load(&control_path())?.require_committed()
}

/// A recovery marker takes precedence even over a stale Running value.
pub(crate) fn control_for_start() -> AppResult<DesktopControlState> {
    let stored = StoredControl::load(&control_path())?;
    stored.require_switch_allowed()?;
    Ok(stored.state)
}

/// A user may switch back after an ordinary stop or uninstall. Do not
/// change the saved intent until the managed connection has been adopted.
pub(crate) fn require_explicit_switch_allowed() -> AppResult<()> {
    control_for_start()?;
    crate::process::managed_env::check_current_policy()
}

pub(crate) fn commit_explicit_switch() -> AppResult<()> {
    update(|stored| {
        stored.require_switch_allowed()?;
        crate::process::managed_env::check_current_policy()?;
        stored.state.managed_runtime_desired_state = ManagedRuntimeDesiredState::Running;
        Ok(())
    })
}

pub(crate) struct RuntimeObservation {
    pub control: DesktopControlState,
    pub running: bool,
    pub lifecycle: &'static str,
    pub error: Option<String>,
}

/// An unattached owner can still serve requests. During a failed stop only
/// a verified peer proves liveness, and missing proof never proves exit.
pub(crate) fn observe_runtime(installed: bool, attached: bool) -> RuntimeObservation {
    let (control, stopping, mut error) = match StoredControl::load(&control_path()) {
        Ok(stored) => (
            stored.state,
            stored.recovery == Some(Recovery::Stopping),
            None,
        ),
        Err(err) => (DesktopControlState::offline(), false, Some(err.to_string())),
    };
    let running =
        (attached && !stopping) || crate::process::managed_gateway::recorded_owner_alive();
    let lifecycle = if error.is_some() || (stopping && !running) {
        "error"
    } else {
        managed_runtime_lifecycle_state(installed, running)
    };
    if stopping {
        error = Some("托管网关尚未确认退出".into());
    }
    RuntimeObservation {
        control,
        running,
        lifecycle,
        error,
    }
}

pub(crate) fn begin_recovery() -> AppResult<bool> {
    update_control(true, |stored| {
        let pending = stored.require_committed().is_err();
        stored.state.managed_runtime_desired_state = ManagedRuntimeDesiredState::Stopped;
        stored.recovery = Some(Recovery::Stopping);
        Ok(pending)
    })
}

pub(crate) fn confirm_recovery_stop(pending: bool) -> AppResult<()> {
    update(|stored| {
        stored.recovery = Some(if pending {
            Recovery::Pending
        } else {
            Recovery::Stopped
        });
        Ok(())
    })
}

pub(crate) fn commit_policy() -> AppResult<()> {
    update_control(true, |stored| {
        stored.recovery = None;
        stored.state.managed_runtime_desired_state = ManagedRuntimeDesiredState::Running;
        Ok(())
    })
}

/// Decide whether bootstrap may install/start the managed runtime. Clean
/// installs default to running; explicit stop/uninstall intent still keeps the
/// recovery shell offline.
pub fn should_start_managed_runtime(state: &DesktopControlState) -> bool {
    state.managed_runtime_desired_state == ManagedRuntimeDesiredState::Running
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
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, root.path());
        let state = initialize().expect("initialize");
        assert_eq!(state.guide_state, GuideState::Pending);
        assert_eq!(
            state.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Running
        );
        assert!(control_path().is_file());
        assert!(should_start_managed_runtime(&state));
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial]
    fn pending_stopped_first_run_migrates_to_pending_running() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, root.path());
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
        assert!(should_start_managed_runtime(&state));
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial]
    fn saved_connection_migrates_existing_user_without_forced_guide() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, root.path());
        connection::write_config(&connection::ConnectionConfig::default())
            .expect("write connection config");
        let state = initialize().expect("initialize");
        assert_eq!(state.guide_state, GuideState::Completed);
        assert_eq!(
            state.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Running
        );
        assert!(should_start_managed_runtime(&state));
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial]
    fn existing_completed_and_explicit_stop_states_are_preserved() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, root.path());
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
        assert!(!should_start_managed_runtime(&state));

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
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial]
    fn guide_and_runtime_intent_round_trip() {
        let root = TempDir::new().expect("tempdir");
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, root.path());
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
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    fn lifecycle_uses_actual_installation_before_desired_intent() {
        assert_eq!(managed_runtime_lifecycle_state(false, false), "uninstalled");
        assert_eq!(managed_runtime_lifecycle_state(true, false), "stopped");
        assert_eq!(managed_runtime_lifecycle_state(true, true), "running");
    }
}
