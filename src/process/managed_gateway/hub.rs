use super::ManagedGatewayMeta;
use crate::commands::computer_use::{self, catalog::Package, install};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

const DRIVER_ENV: &str = "HERMES_CUA_DRIVER_CMD";
const DRIVER_RECORD: &str = "managed-cua-driver.json";

pub(super) fn apply_defaults(cmd: &mut Command, home: &Path) -> Option<PathBuf> {
    apply_hub(cmd, &crate::identity::APP_IDENTITY, |k| {
        std::env::var_os(k).is_some()
    });
    let (paths, pkg) = computer_use::driver().ok()?;
    apply_driver(cmd, home, &paths, &pkg, |k| std::env::var_os(k))
}

fn child_env(cmd: &Command, key: &str) -> Option<Option<OsString>> {
    cmd.get_envs()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.map(OsString::from))
}

fn apply_driver(
    cmd: &mut Command,
    home: &Path,
    paths: &install::DriverPaths,
    pkg: &Package,
    inherited: impl Fn(&str) -> Option<OsString>,
) -> Option<PathBuf> {
    let location = paths.resolve(pkg);
    let binary = location.managed_binary_path;
    // Preserve explicit removals and empty overrides as well as custom paths.
    if let Some(value) = child_env(cmd, DRIVER_ENV).or_else(|| inherited(DRIVER_ENV).map(Some)) {
        return (value.as_deref() == Some(binary.as_os_str())).then_some(binary);
    }
    // The macOS CLI requires the Applications bundle even when Core has
    // a separate PM copy. Pre-bind it before the first Desktop install.
    #[cfg(target_os = "macos")]
    let check_pm = pkg.platform != "darwin" && !location.installed_by_desktop;
    #[cfg(not(target_os = "macos"))]
    let check_pm = !location.installed_by_desktop;
    if check_pm {
        let store = child_env(cmd, "HERMES_RUNTIME_DIR")
            .unwrap_or_else(|| inherited("HERMES_RUNTIME_DIR"))
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("tools"));
        if pm_selected(&store, pkg) {
            return None;
        }
    }
    // Core runs shutil.which on each status request, so the same child sees
    // the binary appear or disappear without a lifecycle restart.
    cmd.env(DRIVER_ENV, &binary);
    Some(binary)
}

// Core pm/install.py::_installed_location checks both the selected fact and
// previous pins. Never install, heal permissions or write to the PM store here.
fn pm_selected(store: &Path, pkg: &Package) -> bool {
    let Some(facts) = crate::store_atomic::read_regular(&store.join("facts.json"))
        .ok()
        .flatten()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    else {
        return false;
    };
    let fact = &facts["packages"]["cua-driver"];
    let target = format!("{}-{}", pkg.platform, pkg.arch);
    let prior = fact["previous"].as_array().into_iter().flatten();
    std::iter::once(fact).chain(prior).any(|row| {
        let Some(entry) = row["entry"].as_str() else {
            return false;
        };
        !matches!(entry, "" | "." | "..")
            && !entry.contains(['/', '\\', ':'])
            && row["target"] == target
            && row["version"] == pkg.version
            && row["artifacts"] == serde_json::json!([pkg.expected_sha256])
            && store.join(entry).join(pkg.binary).is_file()
    })
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq, Debug)]
struct DriverLaunch {
    pid: u32,
    start_time: u64,
    instance_id: String,
    binary: PathBuf,
}

impl DriverLaunch {
    fn new(meta: &ManagedGatewayMeta, binary: PathBuf) -> Self {
        Self {
            pid: meta.peer.pid,
            start_time: meta.peer.start_time,
            instance_id: meta.instance_id.clone(),
            binary,
        }
    }

    fn recorded(&self, host: &Path) -> bool {
        crate::store_atomic::read_regular(&host.join(DRIVER_RECORD))
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .as_ref()
            == Some(self)
    }
}

// Called only for an admitted child we actually spawned. A losing candidate
// or failed launch must never make a reattached gateway look configured.
pub(super) fn record_driver(meta: &ManagedGatewayMeta, binary: Option<PathBuf>) {
    if let Some(binary) = binary {
        if let Err(err) = crate::process::lifecycle::write_record(
            &meta.host_state_dir.join(DRIVER_RECORD),
            &DriverLaunch::new(meta, binary),
        ) {
            log::warn!("Could not record managed cua-driver environment: {err}");
        }
    }
}

impl ManagedGatewayMeta {
    pub(crate) fn has_managed_driver(&self, binary: &Path) -> bool {
        DriverLaunch::new(self, binary.to_owned()).recorded(&self.host_state_dir)
    }
}

/// Apply defaults after .env and launch policy, including explicit empty values
/// and env_remove entries. Inherited user overrides take precedence as well.
fn apply_hub(
    cmd: &mut Command,
    identity: &crate::identity::AppIdentity,
    inherited: impl Fn(&str) -> bool,
) {
    let explicit = |cmd: &Command, key: &str| {
        cmd.get_envs()
            .any(|(name, _)| name.eq_ignore_ascii_case(key))
            || inherited(key)
    };
    const CATALOG: &str = "HERMES_MODEL_CATALOG_URL";
    const ENABLED: &str = "HERMES_CN_SKILLS_REGISTRY_ENABLED";
    if !identity.model_catalog_url.is_empty() && !explicit(cmd, CATALOG) {
        cmd.env(CATALOG, identity.model_catalog_url);
    }
    if !identity.skills_registry_url.is_empty()
        && !identity.skills_registry_root_key.is_empty()
        && !explicit(cmd, ENABLED)
    {
        cmd.env(ENABLED, "1");
        for (key, value) in [
            (
                "HERMES_CN_SKILLS_REGISTRY_URL",
                identity.skills_registry_url,
            ),
            (
                "HERMES_CN_SKILLS_REGISTRY_ROOT_KEY",
                identity.skills_registry_root_key,
            ),
        ] {
            if !explicit(cmd, key) {
                cmd.env(key, value);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hub_defaults_respect_launch_overrides_and_isolation() {
        use crate::identity::{AppIdentity, APP_IDENTITY};
        use std::ffi::OsStr;

        const CATALOG: &str = "HERMES_MODEL_CATALOG_URL";
        const ENABLED: &str = "HERMES_CN_SKILLS_REGISTRY_ENABLED";
        const URL: &str = "HERMES_CN_SKILLS_REGISTRY_URL";
        const KEY: &str = "HERMES_CN_SKILLS_REGISTRY_ROOT_KEY";
        let identity = AppIdentity {
            model_catalog_url: "https://example.org/catalog",
            skills_registry_url: "https://example.org",
            skills_registry_root_key: "pin",
            ..APP_IDENTITY
        };
        let mut cmd = Command::new("gateway");
        cmd.env("NO_PROXY", "localhost").env("HTTPS_PROXY", "proxy");
        apply_hub(&mut cmd, &identity, |_| false);
        let vars = cmd.get_envs().collect::<std::collections::HashMap<_, _>>();
        for (name, value) in [
            (CATALOG, identity.model_catalog_url),
            (ENABLED, "1"),
            (URL, identity.skills_registry_url),
            (KEY, "pin"),
            ("NO_PROXY", "localhost"),
            ("HTTPS_PROXY", "proxy"),
        ] {
            assert_eq!(vars[OsStr::new(name)], Some(OsStr::new(value)));
        }

        let mut cmd = Command::new("gateway");
        cmd.env(CATALOG, "").env(ENABLED, "0");
        apply_hub(&mut cmd, &identity, |_| false);
        let vars = cmd.get_envs().collect::<std::collections::HashMap<_, _>>();
        assert_eq!(vars.len(), 2);
        assert_eq!(vars[OsStr::new(ENABLED)], Some(OsStr::new("0")));
        assert_eq!(vars[OsStr::new(CATALOG)], Some(OsStr::new("")));

        let mut cmd = Command::new("gateway");
        cmd.env(URL, "custom").env_remove(KEY);
        apply_hub(&mut cmd, &identity, |key| key == CATALOG);
        let vars = cmd.get_envs().collect::<std::collections::HashMap<_, _>>();
        assert_eq!(vars.len(), 3);
        assert_eq!(vars[OsStr::new(URL)], Some(OsStr::new("custom")));
        assert_eq!(vars[OsStr::new(KEY)], None);
        assert_eq!(vars[OsStr::new(ENABLED)], Some(OsStr::new("1")));

        for (url, key) in [("", ""), ("", "pin"), ("https://example.org", "")] {
            let mut cmd = Command::new("gateway");
            let isolated = AppIdentity {
                model_catalog_url: "",
                skills_registry_url: url,
                skills_registry_root_key: key,
                ..identity
            };
            apply_hub(&mut cmd, &isolated, |_| false);
            assert_eq!(cmd.get_envs().count(), 0);
        }
    }
    #[test]
    fn launch_receipt_is_bound_to_the_exact_owner_and_path() {
        let tmp = tempfile::tempdir().unwrap();
        let mut launch = DriverLaunch {
            pid: 12,
            start_time: 42,
            instance_id: "one".into(),
            binary: tmp.path().join("cua-driver"),
        };
        assert!(!launch.recorded(tmp.path()));
        crate::process::lifecycle::write_record(&tmp.path().join(DRIVER_RECORD), &launch).unwrap();
        assert!(launch.recorded(tmp.path()));
        launch.pid += 1;
        assert!(!launch.recorded(tmp.path()));
        launch.pid -= 1;
        launch.start_time += 1;
        assert!(!launch.recorded(tmp.path()));
        launch.start_time -= 1;
        launch.instance_id = "two".into();
        assert!(!launch.recorded(tmp.path()));
        launch.instance_id = "one".into();
        launch.binary = tmp.path().join("other");
        assert!(!launch.recorded(tmp.path()));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_uses_applications_then_legacy_and_prebinds_before_install() {
        use std::fs;
        use std::os::unix::fs::{symlink, PermissionsExt};

        let tmp = tempfile::tempdir().unwrap();
        let paths = install::DriverPaths {
            root: tmp.path().join("data"),
            applications_dir: tmp.path().join("Applications"),
        };
        fs::create_dir(&paths.applications_dir).unwrap();
        let pkg = computer_use::catalog::package("darwin", "arm64", false, None).unwrap();
        let app = paths.applications_dir.join(pkg.binary);
        let old = paths.root.join("current").join(pkg.binary);
        let launch = || {
            let mut cmd = Command::new("gateway");
            let path = apply_driver(&mut cmd, tmp.path(), &paths, &pkg, |_| None).unwrap();
            assert_eq!(child_env(&cmd, DRIVER_ENV), Some(Some(path.clone().into())));
            path
        };
        let before = launch();
        assert_eq!(before, app);
        assert!(!before.exists());
        fs::create_dir_all(old.parent().unwrap()).unwrap();
        fs::write(&old, b"old").unwrap();
        assert_eq!(launch(), old);
        fs::create_dir_all(app.parent().unwrap()).unwrap();
        symlink(&old, &app).unwrap();
        assert_eq!(launch(), old);
        fs::remove_file(&app).unwrap();
        fs::write(&app, b"new").unwrap();
        assert!(before.is_file());
        assert_eq!(launch(), app);
        fs::remove_file(app).unwrap();
        fs::remove_file(&old).unwrap();
        fs::set_permissions(&paths.applications_dir, fs::Permissions::from_mode(0o555)).unwrap();
        assert_eq!(launch(), old);
        fs::set_permissions(&paths.applications_dir, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn driver_path_is_live_and_overrides_or_pm_take_precedence() {
        use std::fs;
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let root = tmp.path().join("app data/cua-driver");
        let pkg = computer_use::catalog::package("linux", "x64", false, None).unwrap();
        let binary = root.join("current").join(pkg.binary);
        let paths = install::DriverPaths::new(&root);
        let mut fresh = Command::new("gateway");
        assert_eq!(
            apply_driver(&mut fresh, &home, &paths, &pkg, |_| None),
            Some(binary.clone())
        );
        let configured = PathBuf::from(child_env(&fresh, DRIVER_ENV).unwrap().unwrap());
        assert!(!configured.exists());
        fs::create_dir_all(binary.parent().unwrap()).unwrap();
        fs::write(&binary, b"driver").unwrap();
        assert!(configured.is_file());
        fs::remove_file(&binary).unwrap();
        assert!(!configured.exists());

        let store = home.join("tools");
        let pm_bin = store.join("cua-driver-0.52.0-linux-x64/cua-driver");
        fs::create_dir_all(pm_bin.parent().unwrap()).unwrap();
        fs::write(&pm_bin, b"pm").unwrap();
        let facts = serde_json::json!({"packages":{"cua-driver":{"entry":"old","previous":[{
            "entry":"cua-driver-0.52.0-linux-x64","version":"0.52.0","target":"linux-x64","artifacts":[pkg.expected_sha256]
        }]}}});
        fs::write(store.join("facts.json"), facts.to_string()).unwrap();
        let mut pm = Command::new("gateway");
        assert_eq!(apply_driver(&mut pm, &home, &paths, &pkg, |_| None), None);
        assert!(child_env(&pm, DRIVER_ENV).is_none());
        pm.env("HERMES_RUNTIME_DIR", &store);
        assert_eq!(
            apply_driver(&mut pm, tmp.path(), &paths, &pkg, |_| None),
            None
        );
        fs::write(&binary, b"desktop").unwrap();
        assert_eq!(
            apply_driver(&mut pm, &home, &paths, &pkg, |_| None),
            Some(binary.clone())
        );
        for value in ["", "custom"] {
            let mut cmd = Command::new("gateway");
            cmd.env(DRIVER_ENV, value);
            assert_eq!(apply_driver(&mut cmd, &home, &paths, &pkg, |_| None), None);
            assert_eq!(child_env(&cmd, DRIVER_ENV), Some(Some(value.into())));
        }
        let mut cmd = Command::new("gateway");
        assert_eq!(
            apply_driver(&mut cmd, &home, &paths, &pkg, |_| Some("external".into())),
            None
        );
        assert!(child_env(&cmd, DRIVER_ENV).is_none());
        cmd.env_remove(DRIVER_ENV);
        assert_eq!(
            apply_driver(&mut cmd, &home, &paths, &pkg, |_| Some(
                binary.clone().into()
            )),
            None
        );
        assert_eq!(child_env(&cmd, DRIVER_ENV), Some(None));
    }
}
