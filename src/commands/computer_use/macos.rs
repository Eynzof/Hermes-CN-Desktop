//! The macOS CLI launches this exact, real bundle. Only a matching receipt
//! permits Desktop to replace or uninstall an existing Applications copy.
use super::{
    binary_exists, command, directory, installed, rename_dirs, DriverPaths, Location, Package,
    Pending, BUSY, MUTATION,
};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    os::unix::fs::{symlink, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::{NamedTempFile, TempDir};

const APP: &str = "CuaDriver.app";
const RECEIPT: &str = "managed-applications.json";
const LSREGISTER: &str = "/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister";
const MISSING: &str = "未找到已安装的 CuaDriver.app";
const READ_ONLY: &str =
    "无法写入「应用程序」目录。请点击「在访达中定位」，将 CuaDriver.app 手动拖入 /Applications。";

#[derive(Serialize, Deserialize)]
struct Receipt {
    version: String,
    app_bundle_path: PathBuf,
    expected_sha256: String,
    installed_by_desktop: bool,
    #[serde(flatten)]
    identity: Identity,
}

// Start tracking the staged directory before publication. A user can replace
// the app at the same name during the probe or after installation.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(super) struct Identity {
    device: u64,
    inode: u64,
}

impl Identity {
    fn read(bundle: &Path) -> io::Result<Self> {
        let meta = fs::symlink_metadata(bundle)?;
        if !meta.is_dir() {
            return Err(io::Error::other("CuaDriver.app 不是普通目录"));
        }
        Ok(Self {
            device: meta.dev(),
            inode: meta.ino(),
        })
    }

    pub(super) fn matches(self, bundle: &Path) -> bool {
        Self::read(bundle).is_ok_and(|id| id == self)
    }
}

pub(crate) struct Prepared {
    pub app_bundle_path: PathBuf,
    pub binary_path: PathBuf,
    pub migrated_from_legacy: bool,
    pub stale_duplicates_cleaned: bool,
}

fn writable(dir: &Path) -> bool {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    if !directory(dir).unwrap_or(false) {
        return false;
    }
    let Ok(path) = CString::new(dir.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: path is a live, NUL-terminated C string for the duration of access.
    unsafe { libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) == 0 }
}

impl DriverPaths {
    pub(super) fn app_bundle(&self) -> PathBuf {
        self.applications_dir.join(APP)
    }

    fn legacy_bundle(&self) -> Option<PathBuf> {
        let current = self.root.join("current");
        let app = current.join(APP);
        let valid = [self.root.as_path(), &current, &app]
            .into_iter()
            .all(|dir| directory(dir).unwrap_or(false));
        valid.then_some(app)
    }

    pub(super) fn macos_location(&self, pkg: &Package) -> Location {
        let app = self.app_bundle();
        let app_dir = directory(&self.applications_dir).unwrap_or(false);
        let exists = app_dir && directory(&app).unwrap_or(false);
        let in_applications_dir = exists && binary_exists(self.applications_dir.clone(), pkg);
        let legacy = !in_applications_dir && installed(&self.root, pkg);
        let prebind =
            !legacy && writable(&self.applications_dir) && matches!(directory(&app), Ok(false));
        Location {
            managed_binary_path: if in_applications_dir || prebind {
                self.applications_dir.join(pkg.binary)
            } else {
                self.root.join("current").join(pkg.binary)
            },
            installed_by_desktop: if in_applications_dir {
                self.owns(&app)
            } else {
                legacy
            },
            app_bundle_path: if exists {
                Some(app)
            } else {
                self.legacy_bundle()
            },
            in_applications_dir,
            needs_applications_install: legacy && !exists,
        }
    }

    fn owns(&self, bundle: &Path) -> bool {
        if !directory(&self.root).unwrap_or(false)
            || !directory(&self.applications_dir).unwrap_or(false)
        {
            return false;
        }
        let Ok(file) = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.root.join(RECEIPT))
        else {
            return false;
        };
        if !file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() < 16384)
        {
            return false;
        }
        let Ok(receipt) = serde_json::from_reader::<_, Receipt>(file) else {
            return false;
        };
        receipt.installed_by_desktop
            && receipt.app_bundle_path.as_os_str() == self.app_bundle().as_os_str()
            && receipt.identity.matches(bundle)
            && semver::Version::parse(&receipt.version).is_ok()
            && receipt.expected_sha256.len() == 64
            && receipt
                .expected_sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
    }

    pub(super) fn write_receipt(&self, pkg: &Package, identity: Identity) -> Result<(), String> {
        let save = || -> io::Result<()> {
            if !directory(&self.root)? || !binary_exists(self.applications_dir.clone(), pkg) {
                return Err(io::Error::other("驱动目录无效"));
            }
            let app = self.app_bundle();
            if !identity.matches(&app) {
                return Err(io::Error::other("CuaDriver.app 在版本检查时已发生变化"));
            }
            let receipt = Receipt {
                version: pkg.version.into(),
                app_bundle_path: app,
                expected_sha256: pkg.expected_sha256.clone(),
                installed_by_desktop: true,
                identity,
            };
            let mut tmp = NamedTempFile::new_in(&self.root)?;
            serde_json::to_writer(&mut tmp, &receipt)?;
            tmp.as_file().sync_all()?;
            tmp.persist(self.root.join(RECEIPT))?;
            Ok(())
        };
        save().map_err(|e| format!("无法保存驱动安装收据：{e}"))
    }

    pub(super) fn ensure_replaceable(&self) -> Result<bool, String> {
        if !directory(&self.applications_dir).unwrap_or(false) {
            return Ok(false);
        }
        let app = self.app_bundle();
        let previous = directory(&app).map_err(|e| e.to_string())?;
        if previous && !self.owns(&app) {
            return Err(
                "「应用程序」中已有非桌面端安装的 CuaDriver.app，请先在访达中移走该应用。".into(),
            );
        }
        Ok(previous)
    }

    pub(super) fn app_staging(&self) -> Result<Option<TempDir>, String> {
        if !writable(&self.applications_dir) {
            return Ok(None);
        }
        match tempfile::Builder::new()
            .prefix(".staging-cua-")
            .tempdir_in(&self.applications_dir)
        {
            Ok(dir) => Ok(Some(dir)),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem
                ) =>
            {
                Ok(None)
            }
            Err(e) => Err(format!("无法创建驱动临时目录：{e}")),
        }
    }

    pub(super) fn publish_app(&self, staging: TempDir, payload: &Path) -> Result<Pending, String> {
        let previous = self.ensure_replaceable()?;
        let app = payload.join(APP);
        let identity = Identity::read(&app).map_err(|e| e.to_string())?;
        let mut pending = Pending::activate(staging, app, self.app_bundle(), previous)?;
        pending.app_identity = Some(identity);
        // Verify the old directory after the exchange too. Dropping Pending
        // reverses the swap if a manual install raced the download.
        if previous && !self.owns(&pending.payload) {
            return Err("CuaDriver.app 已被其他程序替换，请重试".into());
        }
        Ok(pending)
    }

    pub(super) fn remove_legacy_app(&self) {
        if let Some(app) = self.legacy_bundle() {
            if let Err(err) = fs::remove_dir_all(app) {
                log::warn!("Could not remove the old Desktop cua-driver bundle: {err}");
            } else {
                // Only remove an empty current directory, never its other contents.
                let _ = fs::remove_dir(self.root.join("current"));
            }
        }
    }

    pub(super) fn remove_managed_app(&self) -> io::Result<bool> {
        let app = self.app_bundle();
        let removed = self.owns(&app);
        if removed {
            // Re-check in a private directory so a replacement racing uninstall
            // cannot be recursively deleted under the public name.
            let staging = tempfile::tempdir_in(&self.applications_dir)?;
            let moved = staging.path().join(APP);
            rename_dirs(&app, &moved, false)?;
            if !self.owns(&moved) {
                if rename_dirs(&moved, &app, false).is_err() {
                    let backup = staging.keep();
                    return Err(io::Error::other(format!(
                        "应用已被替换，备份保留在 {}",
                        backup.display()
                    )));
                }
                return Err(io::Error::other("卸载时应用已被替换"));
            }
            staging.close()?;
        }
        let receipt = self.root.join(RECEIPT);
        if fs::symlink_metadata(&receipt).is_ok_and(|m| m.is_file()) {
            fs::remove_file(receipt)?;
        }
        Ok(removed)
    }

    pub(crate) async fn prepare(&self, pkg: &Package) -> Result<Prepared, String> {
        let guard = MUTATION.try_lock().map_err(|_| BUSY)?;
        let location = self.resolve(pkg);
        let migrated_from_legacy = !location.in_applications_dir;
        let (binary_path, _guard) = if migrated_from_legacy {
            if !location.needs_applications_install {
                return Err(MISSING.into());
            }
            let staging = self.app_staging()?.ok_or(READ_ONLY)?;
            let paths = self.clone();
            let (pending, guard) = tokio::task::spawn_blocking(move || {
                let app = paths.legacy_bundle().ok_or(MISSING)?;
                let payload = staging.path().to_owned();
                copy_bundle(&app, &payload.join(APP))
                    .map_err(|e| format!("无法复制旧版驱动：{e}"))?;
                paths
                    .publish_app(staging, &payload)
                    .map(|pending| (pending, guard))
            })
            .await
            .map_err(|_| "驱动迁移任务中断")??;
            (pending.finish(self, pkg).await?, guard)
        } else {
            (location.managed_binary_path, guard)
        };
        let stale_duplicates_cleaned = self.register_app(pkg).await;
        Ok(Prepared {
            app_bundle_path: self.app_bundle(),
            binary_path,
            migrated_from_legacy,
            stale_duplicates_cleaned,
        })
    }

    fn system_tool(&self, path: &'static str) -> tokio::process::Command {
        // Unit and integration tests must never invoke the host's LS, TCC or Finder.
        #[cfg(test)]
        let path = self
            .root
            .join("test-tools")
            .join(Path::new(path).file_name().unwrap());
        command(Path::new(&path))
    }

    pub(super) async fn register_app(&self, pkg: &Package) -> bool {
        if let Err(err) = run(self
            .system_tool(LSREGISTER)
            .arg("-f")
            .arg(self.app_bundle()))
        .await
        {
            log::warn!("Could not register CuaDriver.app: {err}");
        }
        self.doctor(pkg).await
    }

    async fn doctor(&self, pkg: &Package) -> bool {
        if !binary_exists(self.applications_dir.clone(), pkg) {
            return false;
        }
        let binary = self.applications_dir.join(pkg.binary);
        match run(command(&binary).args(["doctor", "--fix"])).await {
            Ok(output) => duplicates_cleaned(&output),
            Err(err) => {
                log::warn!("cua-driver doctor --fix failed: {err}");
                false
            }
        }
    }

    pub(crate) async fn reveal(&self, pkg: &Package) -> Result<PathBuf, String> {
        let app = self.resolve(pkg).app_bundle_path.ok_or(MISSING)?;
        run(self.system_tool("/usr/bin/open").arg("-R").arg(&app))
            .await
            .map_err(|e| format!("无法在访达中定位 CuaDriver.app：{e}"))?;
        Ok(app)
    }

    pub(crate) async fn reset_permissions(&self, pkg: &Package) -> Result<bool, String> {
        let _guard = MUTATION.try_lock().map_err(|_| BUSY)?;
        for service in ["Accessibility", "ScreenCapture"] {
            run(self
                .system_tool("/usr/bin/tccutil")
                .args(["reset", service, "com.trycua.driver"]))
            .await
            .map_err(|e| format!("无法重置 CuaDriver.app 的 {service} 权限：{e}"))?;
        }
        Ok(self.doctor(pkg).await)
    }
}

async fn run(cmd: &mut tokio::process::Command) -> Result<String, String> {
    let output = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| "执行超时")?
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "{} {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

// A clean install and even a partial repair both exit 0. Only 0.52.0's
// positive, re-checked duplicate probe confirms that a repair took place.
fn duplicates_cleaned(output: &str) -> bool {
    output.lines().any(|line| {
        line.strip_prefix("[ok  ] duplicate copies: unregistered ")
            .and_then(|rest| rest.split_once(' '))
            .is_some_and(|(count, message)| {
                count.parse::<usize>().is_ok_and(|n| n > 0) && message.starts_with("other cop")
            })
    })
}

// Copy regular files without following links. The signed app also contains
// relative framework links, which must resolve within the newly staged bundle.
fn copy_bundle(source: &Path, dest: &Path) -> io::Result<()> {
    let mut dirs = vec![(source.to_owned(), dest.to_owned())];
    let mut links = Vec::new();
    while let Some((from, to)) = dirs.pop() {
        fs::create_dir(&to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            let path = to.join(entry.file_name());
            let kind = entry.file_type()?;
            if kind.is_dir() {
                dirs.push((entry.path(), path));
            } else if kind.is_file() {
                fs::copy(entry.path(), path)?;
            } else if kind.is_symlink() {
                let target = fs::read_link(entry.path())?;
                if target.is_absolute() {
                    return Err(io::Error::other("驱动包含绝对路径链接"));
                }
                symlink(target, &path)?;
                links.push(path);
            } else {
                return Err(io::Error::other("驱动包含不支持的文件类型"));
            }
        }
    }
    let app = dest.canonicalize()?;
    for link in links {
        if !link.canonicalize()?.starts_with(&app) {
            return Err(io::Error::other("驱动链接指向应用程序外部"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doctor_reports_only_confirmed_cleanup() {
        assert!(duplicates_cleaned("[ok  ] duplicate copies: unregistered 2 other copies; macOS will now only use CuaDriver.app"));
        for text in [
            "[ok  ] duplicate copies: only CuaDriver.app is registered with macOS",
            "[warn] duplicate copies: unregistered 1 of 2 other copies, but macOS still knows 1",
            "[ok  ] duplicate copies: unregistered 0 other copies",
            "         unregistered other.app",
            "",
        ] {
            assert!(!duplicates_cleaned(text));
        }
    }
}
