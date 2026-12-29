//! Environment shared by the managed gateway and its CLI helpers.

use super::runtime;
use crate::error::AppError;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

struct Registration {
    path: PathBuf,
    required: bool,
}

static MANAGED_POLICY_DIR: RwLock<Option<Registration>> = RwLock::new(None);

// Serialize writers from drain through admission without holding a synchronous
// lock across awaits. Probes, launch and provenance must all see one policy.
static POLICY_WRITER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(super) struct PolicyUpdate {
    _writer: tokio::sync::MutexGuard<'static, ()>,
}

impl PolicyUpdate {
    pub(super) fn begin() -> Result<Self, AppError> {
        let writer = POLICY_WRITER
            .try_lock()
            .map_err(|_| AppError::ProfileSwitchInFlight)?;
        Ok(Self { _writer: writer })
    }

    pub(super) fn replace(&self, dir: Option<PathBuf>) -> Result<Option<PathBuf>, AppError> {
        if let Some(path) = &dir {
            validate_policy_dir(path)?;
        }
        let mut slot = MANAGED_POLICY_DIR
            .write()
            .unwrap_or_else(|e| e.into_inner());
        let next = dir.map(|path| Registration {
            path,
            required: true,
        });
        Ok(std::mem::replace(&mut *slot, next).map(|old| old.path))
    }
}

pub(super) fn validate_policy_dir(dir: &Path) -> Result<(), AppError> {
    // The ticket CLI accepts UTF-8 strings. A lossy conversion could select
    // another directory. Strip trailing separators before checking the leaf.
    let leaf: PathBuf = dir.components().collect();
    if !dir.is_absolute()
        || dir.to_str().is_none()
        || !leaf.symlink_metadata().is_ok_and(|m| m.is_dir())
    {
        return Err(AppError::InvalidRequest(
            "托管策略目录必须是已存在的绝对目录，且不能是符号链接".into(),
        ));
    }
    Ok(())
}

/// Register a per-user policy directory before calling [`crate::run_with_extensions`].
/// The first registration wins. A later call returns its unused path.
/// Directory existence is checked at launch, so registration never creates
/// a directory and a valid build-time directory always takes precedence.
pub fn set_managed_policy_dir(dir: PathBuf) -> Result<(), PathBuf> {
    let Ok(_update) = PolicyUpdate::begin() else {
        return Err(dir);
    };
    let mut slot = MANAGED_POLICY_DIR
        .write()
        .unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        return Err(dir);
    }
    *slot = Some(Registration {
        path: dir,
        required: false,
    });
    Ok(())
}

/// Replace or clear the process registration, returning its previous value.
/// A new directory must already exist. No directories are created. An active
/// host transition rejects competing writes. This does not restart a gateway.
/// For a running gateway use [`super::managed_policy::relaunch_managed_gateway_with_policy`].
pub fn replace_managed_policy_dir(dir: Option<PathBuf>) -> Result<Option<PathBuf>, AppError> {
    PolicyUpdate::begin()?.replace(dir)
}

/// Effective child policy, including a valid build-time override. A directory
/// explicitly installed by [`replace_managed_policy_dir`] remains required even
/// if later removed. Only an explicit replacement or clear drops that path.
pub fn current_managed_policy_dir() -> Option<PathBuf> {
    policy_env().map(|(_, path)| path)
}

/// Recheck the runtime input independently of the machine override. The
/// latter retains its original absolute-directory rules (including links).
pub(super) fn check_launch_policy(expected: Option<&Path>) -> Result<(), AppError> {
    if current_managed_policy_dir().as_deref() != expected {
        return Err(AppError::ProfileSwitchFailed("托管策略目录已变化".into()));
    }
    let slot = MANAGED_POLICY_DIR.read().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = slot.as_ref().filter(|dir| dir.required) {
        validate_policy_dir(&dir.path)?;
    }
    Ok(())
}

pub(super) fn policy_env() -> Option<(&'static str, PathBuf)> {
    let slot = MANAGED_POLICY_DIR.read().unwrap_or_else(|e| e.into_inner());
    let configured = option_env!("HERMES_DESKTOP_MANAGED_DIR");
    match slot.as_ref() {
        Some(dir) if dir.required => policy_env_for(configured, None)
            .or_else(|| Some(("HERMES_MANAGED_DIR", dir.path.clone()))),
        other => policy_env_for(configured, other.map(|dir| dir.path.as_path())),
    }
}

fn policy_env_for(
    configured: Option<&str>,
    registered: Option<&Path>,
) -> Option<(&'static str, PathBuf)> {
    // The CLI and gateway can have different working directories.
    configured
        .map(str::trim)
        .map(Path::new)
        .into_iter()
        .chain(registered)
        .find(|dir| dir.is_absolute() && dir.is_dir())
        .map(|dir| ("HERMES_MANAGED_DIR", dir.to_owned()))
}

/// Build the minimal environment vector passed to read-only CLI probes and
/// `GatewayTicketsBridge` for the isolated Desktop managed Gateway.
pub(super) fn managed_gateway_cli_env(
    gateway_home: &Path,
    gateway_runtime_dir: &Path,
    gateway_lock_dir: &Path,
) -> Vec<(String, String)> {
    let mut env = vec![
        (
            "HERMES_HOME".to_string(),
            gateway_home.to_string_lossy().to_string(),
        ),
        (
            "HERMES_GATEWAY_RUNTIME_DIR".to_string(),
            gateway_runtime_dir.to_string_lossy().to_string(),
        ),
        (
            "HERMES_GATEWAY_LOCK_DIR".to_string(),
            gateway_lock_dir.to_string_lossy().to_string(),
        ),
        ("HERMES_DESKTOP_MANAGED".to_string(), "1".to_string()),
        ("HERMES_DISABLE_LAZY_INSTALLS".to_string(), "1".to_string()),
        ("HERMES_NONINTERACTIVE".to_string(), "1".to_string()),
        ("PYTHONUNBUFFERED".to_string(), "1".to_string()),
    ];
    if let Some((key, dir)) = policy_env() {
        env.push((key.into(), dir.to_string_lossy().into_owned()));
    }
    env
}

pub(super) fn bundled_env() -> impl Iterator<Item = (&'static str, Option<PathBuf>)> {
    [
        (
            "HERMES_WEBAPP_DIST",
            crate::process::webapp_dist::current_webapp_dist_dir(),
        ),
        ("HERMES_WEB_DIST", runtime::current_dashboard_web_dist_dir()),
        (
            "HERMES_BUNDLED_SKILLS",
            runtime::current_bundled_skills_dir(),
        ),
        (
            "HERMES_BUNDLED_PLUGINS",
            runtime::current_bundled_plugins_dir(),
        ),
        ("HERMES_NODE", runtime::current_node_binary()),
        ("HERMES_TUI_DIR", runtime::current_tui_dir()),
    ]
    .into_iter()
    // The detached gateway's provenance hashes these same entries. Omit
    // the key entirely when absent so existing owner records stay current.
    .chain(policy_env().map(|(key, dir)| (key, Some(dir))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;
    use std::process::Command;

    fn assert_child_policy(root: &Path, expected: Option<&Path>) {
        assert_eq!(current_managed_policy_dir().as_deref(), expected);
        let cli = managed_gateway_cli_env(root, root, root);
        let probe_path = cli
            .iter()
            .find(|(key, _)| key == "HERMES_MANAGED_DIR")
            .map(|(_, value)| Path::new(value));
        let gateway_entry = bundled_env().find(|(key, _)| *key == "HERMES_MANAGED_DIR");
        assert_eq!(probe_path, expected);
        assert_eq!(
            gateway_entry,
            expected.map(|path| ("HERMES_MANAGED_DIR", Some(path.into())))
        );
    }

    #[test]
    #[serial_test::serial]
    fn registered_policy_reaches_gateway_and_ticket_helpers() {
        // Isolate process-wide registration from the rest of the test binary.
        const CHILD: &str = "HERMES_TEST_POLICY_CHILD";
        if std::env::var_os(CHILD).is_none() {
            let child = Command::new(std::env::current_exe().unwrap())
                .arg("--exact")
                .arg("process::managed_env::tests::registered_policy_reaches_gateway_and_ticket_helpers")
                .env(CHILD, "1")
                .output()
                .unwrap();
            let stdout = String::from_utf8_lossy(&child.stdout);
            assert!(
                child.status.success() && stdout.contains("1 passed"),
                "{stdout}"
            );
            return;
        }

        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let dir = root.join("user policy");
        let machine = policy_env_for(option_env!("HERMES_DESKTOP_MANAGED_DIR"), None);
        let machine = machine.as_ref().map(|(_, dir)| dir.as_path());
        assert_child_policy(root, machine);
        set_managed_policy_dir(dir.clone()).unwrap();
        assert_eq!(set_managed_policy_dir(root.into()), Err(root.into()));
        assert_child_policy(root, machine);
        assert!(!dir.exists());
        std::fs::create_dir(&dir).unwrap();
        assert_child_policy(root, machine.or(Some(&dir)));
        std::fs::remove_dir(&dir).unwrap();
        assert_child_policy(root, machine);
    }

    #[test]
    #[serial_test::serial]
    fn replacement_validates_before_mutation_and_updates_both_environments() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let machine =
            policy_env_for(option_env!("HERMES_DESKTOP_MANAGED_DIR"), None).map(|(_, path)| path);
        let first = root.join("first");
        let second = root.join("second policy");
        let file = root.join("file");
        let missing = root.join("missing");
        std::fs::create_dir(&first).unwrap();
        std::fs::create_dir(&second).unwrap();
        std::fs::write(&file, "").unwrap();
        set_managed_policy_dir(first.clone()).unwrap();
        assert_eq!(set_managed_policy_dir(second.clone()), Err(second.clone()));
        for invalid in [Path::new("."), &missing, &file] {
            assert!(replace_managed_policy_dir(Some(invalid.into())).is_err());
            assert_child_policy(root, machine.as_deref().or(Some(&first)));
        }
        assert!(!missing.exists());
        #[cfg(unix)]
        {
            let link = root.join("link");
            std::os::unix::fs::symlink(&second, &link).unwrap();
            assert!(replace_managed_policy_dir(Some(link.clone())).is_err());
            assert!(replace_managed_policy_dir(Some(link.join(""))).is_err());
        }
        assert_eq!(
            replace_managed_policy_dir(Some(second.clone())).unwrap(),
            Some(first)
        );
        assert_child_policy(root, machine.as_deref().or(Some(&second)));
        // Removing a required policy mid-launch must never omit the variable.
        std::fs::remove_dir(&second).unwrap();
        assert_child_policy(root, machine.as_deref().or(Some(&second)));
        assert_eq!(replace_managed_policy_dir(None).unwrap(), Some(second));
        assert_child_policy(root, machine.as_deref());
        set_managed_policy_dir(missing.clone()).unwrap();
        assert_eq!(replace_managed_policy_dir(None).unwrap(), Some(missing));
    }

    #[test]
    #[serial_test::serial]
    fn launch_reserves_writes_without_blocking_policy_reads() {
        let temp = tempfile::tempdir().unwrap();
        let update = PolicyUpdate::begin().unwrap();
        let dir = temp.path().to_owned();
        update.replace(Some(dir.clone())).unwrap();
        assert!(matches!(
            replace_managed_policy_dir(None),
            Err(AppError::ProfileSwitchInFlight)
        ));
        assert!(current_managed_policy_dir().is_some());
        drop(update);
        assert_eq!(replace_managed_policy_dir(None).unwrap(), Some(dir));
    }

    #[test]
    #[serial_test::serial]
    fn poisoned_registration_still_allows_reads_and_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().to_owned();
        let _ = std::panic::catch_unwind(|| {
            let _write = MANAGED_POLICY_DIR.write().unwrap();
            panic!("interrupted registration");
        });
        set_managed_policy_dir(dir.clone()).unwrap();
        assert!(current_managed_policy_dir().is_some());
        assert_eq!(replace_managed_policy_dir(None).unwrap(), Some(dir));
        MANAGED_POLICY_DIR.clear_poison();
    }

    #[test]
    fn no_policy_override_for_missing_or_invalid_directories() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("file");
        std::fs::write(&file, "").unwrap();
        let missing = root.path().join("missing");
        for path in [
            None,
            Some(Path::new("  ")),
            Some(Path::new(".")),
            Some(&file),
            Some(&missing),
        ] {
            for policy in [
                policy_env_for(path.and_then(Path::to_str), None),
                policy_env_for(None, path),
            ] {
                let mut cmd = Command::new("test");
                cmd.envs(policy);
                assert_eq!(cmd.get_envs().count(), 0);
            }
        }
        assert!(!missing.exists());
    }

    #[test]
    fn existing_policy_directory_is_passed_as_one_environment_value() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("managed policy");
        std::fs::create_dir(&dir).unwrap();
        let mut cmd = Command::new("test");
        cmd.envs(policy_env_for(dir.to_str(), None));
        assert_eq!(
            cmd.get_envs().collect::<Vec<_>>(),
            vec![(OsStr::new("HERMES_MANAGED_DIR"), Some(dir.as_os_str()))]
        );
    }

    #[test]
    fn existing_machine_policy_wins_and_missing_machine_policy_falls_back() {
        let root = tempfile::tempdir().unwrap();
        let user = root.path().join("user");
        let machine = root.path().join("machine");
        std::fs::create_dir(&user).unwrap();
        let configured = format!("  {}  ", machine.display());
        let resolve = || policy_env_for(Some(&configured), Some(&user));
        assert_eq!(resolve(), Some(("HERMES_MANAGED_DIR", user.clone())));
        assert!(!machine.exists());
        std::fs::create_dir(&machine).unwrap();
        assert_eq!(resolve(), Some(("HERMES_MANAGED_DIR", machine.clone())));
        std::fs::remove_dir(&machine).unwrap();
        assert_eq!(resolve(), Some(("HERMES_MANAGED_DIR", user)));
    }
}
