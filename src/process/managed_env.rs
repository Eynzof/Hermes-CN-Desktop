//! Environment shared by the managed gateway and its CLI helpers.

use super::runtime;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static MANAGED_POLICY_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Register a per-user policy directory before calling [`crate::run_with_extensions`].
/// The first registration wins. A later call returns its unused path.
/// Directory existence is checked at launch, so registration never creates
/// a directory and a valid build-time directory always takes precedence.
pub fn set_managed_policy_dir(dir: PathBuf) -> Result<(), PathBuf> {
    MANAGED_POLICY_DIR.set(dir)
}

pub(super) fn policy_env() -> Option<(&'static str, PathBuf)> {
    policy_env_for(
        option_env!("HERMES_DESKTOP_MANAGED_DIR"),
        MANAGED_POLICY_DIR.get().map(PathBuf::as_path),
    )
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
        // Isolate the one-time registration from the rest of the test binary.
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
