//! An isolated home is the sole default profile. Keep the physical directory
//! identity across probes, publication and subsequent runtime operations.

use super::{registration, runtime, DirectoryId, PolicySnapshot, PolicyUpdate};
use crate::error::AppError;
use crate::process::managed_gateway::{canonicalize_loose, global_cli_home_candidates};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum ManagedGatewayScope {
    /// Serve the desktop's default and named profiles on one gateway.
    #[default]
    Shared,
    /// Serve only default in an existing, dedicated root outside the shared home.
    Isolated(PathBuf),
}

/// Register the complete launch target before starting the desktop on each
/// boot. A valid build-time policy takes precedence. This does not stop or
/// adopt a running gateway. To switch a live owner, use
/// [`crate::process::managed_policy::relaunch_managed_gateway_with_scope`].
pub fn replace_managed_gateway_scope(
    scope: ManagedGatewayScope,
    managed_dir: Option<PathBuf>,
) -> Result<(), AppError> {
    let update = PolicyUpdate::begin()?;
    let target = PolicySnapshot::prepare_scope(scope, managed_dir)?;
    update.install(&target)?;
    Ok(())
}

/// Return the registered scope, even when its required root has disappeared.
pub fn current_managed_gateway_scope() -> ManagedGatewayScope {
    match registration().isolated {
        Some(home) => ManagedGatewayScope::Isolated(home.resolved),
        None => ManagedGatewayScope::Shared,
    }
}

impl PolicySnapshot {
    pub(crate) fn prepare_scope(
        scope: ManagedGatewayScope,
        managed_dir: Option<PathBuf>,
    ) -> Result<Self, AppError> {
        let isolated = match scope {
            ManagedGatewayScope::Shared => None,
            ManagedGatewayScope::Isolated(path) => Some(DirectoryId::required(&path)?),
        };
        Self::prepare_pair(isolated, managed_dir)
    }

    pub(crate) fn isolated(&self) -> Option<&DirectoryId> {
        self.source.isolated.as_ref()
    }

    pub(crate) fn gateway_home(&self) -> PathBuf {
        self.isolated()
            .map(|id| id.resolved.clone())
            .unwrap_or_else(runtime::hermes_home_dir)
    }

    pub(crate) fn selected_profile(&self, base: &str) -> String {
        if self.isolated().is_some() {
            "default".into()
        } else {
            crate::commands::profiles::read_active_profile_sticky(base)
        }
    }
}

fn invalid_home() -> AppError {
    AppError::InvalidRequest("隔离网关需要独立且未被替换的单档案根目录".into())
}

impl DirectoryId {
    // A persisted location is only a discovery hint. Recheck every component
    // and the directory identity before opening a control socket there.
    pub(crate) fn check_location(&self) -> Result<(), AppError> {
        let root = &self.resolved;
        if Self::required(root)? != *self {
            return Err(invalid_home());
        }
        let shared = canonicalize_loose(&runtime::hermes_home_dir());
        let raw = root.to_str().ok_or_else(invalid_home)?;
        // Core expands variables and resolves --profile default relative to
        // the native home or the parent of a profiles/<name> suffix.
        if root.starts_with(&shared)
            || shared.starts_with(root)
            || root
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|p| p == "profiles")
            || raw.contains('$')
            || (cfg!(windows) && raw.contains('%'))
        {
            return Err(invalid_home());
        }
        let native = global_cli_home_candidates(
            dirs::home_dir().as_deref(),
            std::env::var("LOCALAPPDATA").ok().as_deref(),
            dirs::data_local_dir().as_deref(),
            std::env::var("HERMES_DATA_DIR_SUFFIX").ok().as_deref(),
        );
        if native.iter().any(|path| {
            let native = canonicalize_loose(path);
            root.starts_with(&native) || native.starts_with(root)
        }) {
            return Err(invalid_home());
        }
        Ok(())
    }

    pub(super) fn check_launch_home(&self) -> Result<(), AppError> {
        self.check_location()?;
        // Even a non-multiplex gateway can enumerate named homes for cron.
        let profiles = self.resolved.join("profiles");
        if exists(&profiles)? {
            Self::required(&profiles)?;
            if profiles.read_dir()?.next().is_some() {
                return Err(invalid_home());
            }
        }
        let dotenv = self.resolved.join(".env");
        if exists(&dotenv)? {
            let metadata = dotenv.symlink_metadata()?;
            if !metadata.is_file() || dotenv.canonicalize()? != dotenv {
                return Err(invalid_home());
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if metadata.nlink() != 1 {
                    return Err(invalid_home());
                }
            }
        }
        Ok(())
    }
}

fn exists(path: &Path) -> Result<bool, AppError> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::managed_env::{
        current_managed_policy_dir, replace_managed_policy_dir, TestReset,
    };
    use std::fs;

    #[test]
    #[serial_test::serial]
    fn invalid_roots_never_replace_either_part_of_the_registration() {
        let _reset = TestReset;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let valid = root.join("valid");
        let policy = root.join("policy");
        let nested = root.join("profiles/child");
        let multi = root.join("multi");
        for path in [&valid, &policy, &nested, &multi.join("profiles/named")] {
            fs::create_dir_all(path).unwrap();
        }
        let scope = ManagedGatewayScope::Isolated(valid.clone());
        replace_managed_gateway_scope(scope.clone(), Some(policy.clone())).unwrap();
        let effective = current_managed_policy_dir();
        let file = root.join("file");
        fs::write(&file, "").unwrap();
        let paths = vec![
            PathBuf::from("."),
            file,
            root.join("missing"),
            nested,
            multi,
            root.join("valid/../valid"),
            root.join("valid "),
            runtime::hermes_home_dir(),
        ];
        if cfg!(unix) {
            fs::create_dir(root.join("valid ")).unwrap();
        }
        #[cfg(unix)]
        let paths = {
            let mut paths = paths;
            use std::os::unix::fs::symlink;
            let link = root.join("link");
            symlink(&root, &link).unwrap();
            let dotenv = root.join("alias");
            fs::create_dir(&dotenv).unwrap();
            symlink(root.join("file"), dotenv.join(".env")).unwrap();
            paths.extend([link.join("valid"), link, dotenv]);
            paths
        };
        for path in paths {
            assert!(
                replace_managed_gateway_scope(ManagedGatewayScope::Isolated(path.clone()), None)
                    .is_err(),
                "{path:?}"
            );
            assert_eq!(current_managed_gateway_scope(), scope);
            assert_eq!(current_managed_policy_dir(), effective);
        }
        assert_eq!(replace_managed_policy_dir(None).unwrap(), Some(policy));
        assert_eq!(current_managed_gateway_scope(), scope);
    }
}
