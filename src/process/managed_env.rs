//! Environment shared by the managed gateway and its CLI helpers.

mod directory;
mod scope;

pub use scope::{
    current_managed_gateway_scope, replace_managed_gateway_scope, ManagedGatewayScope,
};

use super::runtime;
use crate::error::AppError;
pub(super) use directory::DirectoryId;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

const KEY: &str = "HERMES_MANAGED_DIR";

#[derive(Clone, PartialEq, Eq)]
enum PolicyDir {
    Unconfigured,
    Deferred(PathBuf),
    Required(PathBuf, DirectoryId),
    ExplicitlyCleared,
}

// Exercise disappearing machine directories without touching the actual
// build-time installation or mutating process-wide environment variables.
#[cfg(all(test, unix))]
tokio::task_local! {
    pub(super) static TEST_MACHINE_DIR: PathBuf;
}

impl PolicyDir {
    fn path(&self) -> Option<&Path> {
        match self {
            Self::Deferred(path) | Self::Required(path, _) => Some(path),
            _ => None,
        }
    }

    fn effective(&self) -> Option<PathBuf> {
        #[cfg(all(test, unix))]
        if let Ok(path) = TEST_MACHINE_DIR.try_with(|dir| self.resolve(dir.to_str())) {
            return path;
        }
        self.resolve(option_env!("HERMES_DESKTOP_MANAGED_DIR"))
    }

    fn resolve(&self, configured: Option<&str>) -> Option<PathBuf> {
        match self {
            Self::Required(path, _) => policy_env_for(configured, None)
                .map(|(_, p)| p)
                .or_else(|| Some(path.clone())),
            _ => policy_env_for(configured, self.path()).map(|(_, p)| p),
        }
    }
}

// Never let a launch observe the policy from one registration and the
// isolated home from another.
#[derive(Clone, PartialEq, Eq)]
struct Registration {
    policy: PolicyDir,
    isolated: Option<DirectoryId>,
    // A machine override can shadow the supplied directory. In isolated
    // mode, retain the actual choice between transactions as well.
    pinned_policy: Option<DirectoryId>,
}

const INITIAL: Registration = Registration {
    policy: PolicyDir::Unconfigured,
    isolated: None,
    pinned_policy: None,
};
static MANAGED_POLICY_DIR: RwLock<Registration> = RwLock::new(INITIAL);
static POLICY_ACCESS: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());

fn registration() -> Registration {
    MANAGED_POLICY_DIR
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

pub(crate) fn fallback_home() -> Result<PathBuf, AppError> {
    Ok(isolated_home()?.unwrap_or_else(runtime::hermes_home_dir))
}

/// Resolve only the registered home. An offline desktop may still need to
/// repair its policy, but must never substitute the shared tree.
pub(crate) fn isolated_home() -> Result<Option<PathBuf>, AppError> {
    registered_home()
        .map(|home| {
            home.check_launch_home()?;
            Ok(home.resolved)
        })
        .transpose()
}

// Disk-only helpers also serve external local connections. Restrict only
// the registered single-profile tree when no AppState is available.
pub(crate) fn is_isolated_base(base: &Path) -> bool {
    registered_home().is_some_and(|id| id.resolved == base)
}

pub(super) fn registered_home() -> Option<DirectoryId> {
    registration().isolated
}

pub(super) struct PolicyUpdate {
    _writer: tokio::sync::RwLockWriteGuard<'static, ()>,
}

impl PolicyUpdate {
    pub(super) fn begin() -> Result<Self, AppError> {
        let writer = POLICY_ACCESS
            .try_write()
            .map_err(|_| AppError::ProfileSwitchInFlight)?;
        Ok(Self { _writer: writer })
    }

    pub(super) fn replace(&self, dir: Option<PathBuf>) -> Result<Option<PathBuf>, AppError> {
        if dir.is_some() {
            return self.install(&PolicySnapshot::prepare(dir)?);
        }
        // Clearing a policy is also a recovery operation. Keep the original
        // directory identity pinned even if it cannot currently be opened.
        let mut slot = MANAGED_POLICY_DIR
            .write()
            .unwrap_or_else(|e| e.into_inner());
        let cleared = PolicyDir::ExplicitlyCleared;
        slot.pinned_policy = if slot.isolated.is_some() {
            cleared
                .effective()
                .as_deref()
                .map(DirectoryId::resolve)
                .transpose()?
        } else {
            None
        };
        Ok(std::mem::replace(&mut slot.policy, cleared)
            .path()
            .map(Path::to_owned))
    }

    fn install(&self, target: &PolicySnapshot) -> Result<Option<PathBuf>, AppError> {
        target.recheck_target()?;
        let mut slot = MANAGED_POLICY_DIR
            .write()
            .unwrap_or_else(|e| e.into_inner());
        Ok(std::mem::replace(&mut *slot, target.source.clone())
            .policy
            .path()
            .map(Path::to_owned))
    }

    // Only a host transaction may launch while the new pair is uncommitted.
    pub(super) fn install_for_launch(
        &self,
        target: PolicySnapshot,
    ) -> Result<Arc<LaunchEnv>, AppError> {
        self.install(&target)?;
        Ok(LaunchEnv::new(target, None))
    }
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
    if slot.isolated.is_some() || slot.policy.path().is_some() {
        return Err(dir);
    }
    slot.policy = PolicyDir::Deferred(dir);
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
    registration().policy.effective()
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct PolicySnapshot {
    source: Registration,
    path: Option<PathBuf>,
    identity: Option<DirectoryId>,
}

impl PolicySnapshot {
    pub(super) fn prepare(dir: Option<PathBuf>) -> Result<Self, AppError> {
        Self::prepare_pair(registration().isolated, dir)
    }

    fn prepare_pair(isolated: Option<DirectoryId>, dir: Option<PathBuf>) -> Result<Self, AppError> {
        let policy = match dir {
            Some(path) => {
                let id = DirectoryId::required(&path)?;
                PolicyDir::Required(path, id)
            }
            None => PolicyDir::ExplicitlyCleared,
        };
        let pinned_policy = if isolated.is_some() {
            policy
                .effective()
                .as_deref()
                .map(DirectoryId::resolve)
                .transpose()?
        } else {
            None
        };
        Self::resolve(Registration {
            policy,
            isolated,
            pinned_policy,
        })
    }

    pub(crate) fn capture() -> Result<Self, AppError> {
        Self::resolve(registration())
    }

    fn resolve(source: Registration) -> Result<Self, AppError> {
        if let Some(home) = &source.isolated {
            home.check_launch_home()?;
        }
        let path = source.policy.effective();
        if let PolicyDir::Required(dir, registered) = &source.policy {
            if DirectoryId::required(dir)? != *registered {
                return Err(changed());
            }
        }
        // Keep the legacy one-shot path deferred. Explicit host transactions
        // also pin the effective build-time override, if one exists.
        let identity = if matches!(
            source.policy,
            PolicyDir::Required(..) | PolicyDir::ExplicitlyCleared
        ) {
            path.as_deref().map(DirectoryId::resolve).transpose()?
        } else {
            None
        };
        if source.isolated.is_some() && source.pinned_policy != identity {
            return Err(changed());
        }
        Ok(Self {
            source,
            path,
            identity,
        })
    }

    pub(super) fn recheck_target(&self) -> Result<(), AppError> {
        if *self != Self::resolve(self.source.clone())? {
            return Err(changed());
        }
        Ok(())
    }

    pub(super) fn file_id(&self) -> Option<(u64, u64)> {
        self.identity.as_ref().map(|id| id.file)
    }

    pub(crate) fn check(&self) -> Result<(), AppError> {
        if *self != Self::capture()? {
            return Err(changed());
        }
        Ok(())
    }

    pub(super) fn explicit(&self) -> bool {
        matches!(
            self.source.policy,
            PolicyDir::Required(..) | PolicyDir::ExplicitlyCleared
        )
    }

    fn entry(&self) -> Option<(&'static str, Option<PathBuf>)> {
        if self.explicit() || self.path.is_some() {
            Some((KEY, self.path.clone()))
        } else {
            None
        }
    }
}

fn changed() -> AppError {
    AppError::ProfileSwitchFailed("托管策略目录已变化".into())
}

pub(crate) fn check_current_policy() -> Result<(), AppError> {
    PolicySnapshot::capture().map(|_| ())
}

/// Retain the read reservation until admission. The host path already holds
/// the exclusive reservation. A drain must remain possible even if a required
/// directory or its old installation has disappeared.
pub(crate) struct LaunchEnv {
    pub(crate) policy: PolicySnapshot,
    pub(super) entries: Vec<(&'static str, Option<PathBuf>)>,
    pub(super) hash: String,
    reader: Option<Arc<tokio::sync::RwLockReadGuard<'static, ()>>>,
}

// Staging invokes the runtime's infallible Command::envs adapter. Carry the
// same preflight through that async call without setting process variables.
tokio::task_local! {
    static STAGING: Arc<LaunchEnv>;
}

impl LaunchEnv {
    pub(crate) fn acquire() -> Result<Arc<Self>, AppError> {
        if let Ok(saved) = STAGING.try_with(Arc::clone) {
            saved.validate()?;
            return Ok(saved);
        }
        let guard = POLICY_ACCESS
            .try_read()
            .map_err(|_| AppError::ProfileSwitchInFlight)?;
        crate::desktop_control::require_committed_policy()?;
        Ok(Self::new(PolicySnapshot::capture()?, Some(Arc::new(guard))))
    }

    pub(crate) async fn stage<F: std::future::Future>(self: &Arc<Self>, work: F) -> F::Output {
        STAGING.scope(self.clone(), work).await
    }

    // Ordinary launches must still have a committed pair after any await.
    // An exclusive host switch is itself the operation committing the pair.
    pub(crate) fn validate(&self) -> Result<(), AppError> {
        if self.reader.is_some() {
            crate::desktop_control::require_committed_policy()?;
        }
        self.policy.check()
    }

    // Only installed resource paths may change. Retain the original lease.
    pub(crate) fn after_install(&self) -> Result<Arc<Self>, AppError> {
        self.validate()?;
        Ok(Self::new(self.policy.clone(), self.reader.clone()))
    }

    pub(super) fn for_drain() -> Arc<Self> {
        let source = registration();
        let path = source.policy.effective();
        let policy = PolicySnapshot::capture().unwrap_or(PolicySnapshot {
            source,
            path,
            identity: None,
        });
        Self::new(policy, None)
    }

    fn new(
        policy: PolicySnapshot,
        reader: Option<Arc<tokio::sync::RwLockReadGuard<'static, ()>>>,
    ) -> Arc<Self> {
        let entries: Vec<_> = bundled_env().chain(policy.entry()).collect();
        let mut hash = Sha256::new();
        for (key, path) in &entries {
            hash.update(key.as_bytes());
            hash.update([0]);
            if let Some(path) = path {
                hash.update(path.as_os_str().as_encoded_bytes());
            }
            hash.update([0]);
        }
        Arc::new(Self {
            policy,
            entries,
            hash: format!("{:x}", hash.finalize()),
            reader,
        })
    }

    pub(super) fn cli(&self, home: &Path, runtime: &Path, locks: &Path) -> Vec<(String, String)> {
        let mut env = managed_gateway_cli_env(home, runtime, locks);
        if self.policy.isolated().is_some() {
            env.push(("GATEWAY_MULTIPLEX_PROFILES".into(), "0".into()));
        }
        // The CLI bridge accepts only key/value pairs. Empty means no
        // override to Core, shielding it from the inherited parent value.
        if let Some((key, dir)) = self.policy.entry() {
            env.push((
                key.into(),
                dir.unwrap_or_default().to_string_lossy().into_owned(),
            ));
        }
        env
    }
}

// Only the installer's disposable --help command uses this infallible
// Command::envs adapter. If a required directory disappears after staging
// preflight, omission would still execute Core. A NUL is unrepresentable in
// both native environments, so Command rejects the spawn before execution.
pub(super) fn policy_env() -> Option<(&'static str, PathBuf)> {
    let policy = STAGING
        .try_with(|env| env.validate().map(|_| env.policy.clone()))
        .unwrap_or_else(|_| {
            crate::desktop_control::require_committed_policy()
                .and_then(|_| PolicySnapshot::capture())
        });
    match policy {
        Ok(policy) => policy
            .entry()
            .map(|(key, value)| (key, value.unwrap_or_default())),
        Err(err) => {
            log::error!("Refusing runtime smoke probe: {err}");
            Some((KEY, PathBuf::from("\0")))
        }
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
fn managed_gateway_cli_env(
    gateway_home: &Path,
    gateway_runtime_dir: &Path,
    gateway_lock_dir: &Path,
) -> Vec<(String, String)> {
    vec![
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
    ]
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
}

#[cfg(test)]
pub(crate) struct TestReset;

#[cfg(test)]
impl Drop for TestReset {
    fn drop(&mut self) {
        *MANAGED_POLICY_DIR
            .write()
            .unwrap_or_else(|e| e.into_inner()) = INITIAL;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;
    use std::process::Command;

    fn assert_child_policy(root: &Path, expected: Option<&Path>) {
        assert_eq!(current_managed_policy_dir().as_deref(), expected);
        let snapshot = LaunchEnv::for_drain();
        let cli = snapshot.cli(root, root, root);
        let probe_path = cli
            .iter()
            .find(|(key, _)| key == "HERMES_MANAGED_DIR")
            .filter(|(_, value)| !value.is_empty())
            .map(|(_, value)| Path::new(value));
        let gateway_entry = snapshot
            .entries
            .iter()
            .find(|(key, _)| *key == KEY)
            .and_then(|(_, value)| value.as_deref());
        assert_eq!(probe_path, expected);
        assert_eq!(gateway_entry, expected);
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
        let _reset = TestReset;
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
        let _reset = TestReset;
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
        let _reset = TestReset;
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
