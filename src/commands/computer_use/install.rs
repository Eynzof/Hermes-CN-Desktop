#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod macos;

use super::{
    archive,
    catalog::Package,
    download::{self, Progress},
};
use crate::win_console::HideConsoleWindow;
use reqwest::Client;
use serde::Serialize;
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tempfile::TempDir;
use tokio::sync::Mutex;

static MUTATION: Mutex<()> = Mutex::const_new(());
const BUSY: &str = "电脑操控驱动正在安装或卸载，请稍后再试";

#[derive(Clone)]
pub(crate) struct DriverPaths {
    pub root: PathBuf,
    #[cfg(target_os = "macos")]
    pub applications_dir: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Location {
    pub managed_binary_path: PathBuf,
    pub installed_by_desktop: bool,
    pub app_bundle_path: Option<PathBuf>,
    pub in_applications_dir: bool,
    pub needs_applications_install: bool,
}

impl DriverPaths {
    pub(crate) fn new(root: impl Into<PathBuf>) -> Self {
        let root = root.into();
        Self {
            #[cfg(all(target_os = "macos", not(test)))]
            applications_dir: PathBuf::from("/Applications"),
            #[cfg(all(target_os = "macos", test))]
            applications_dir: root.join("Applications"),
            root,
        }
    }

    pub(crate) fn resolve(&self, pkg: &Package) -> Location {
        #[cfg(target_os = "macos")]
        if pkg.platform == "darwin" {
            return self.macos_location(pkg);
        }
        Location {
            managed_binary_path: self.root.join("current").join(pkg.binary),
            installed_by_desktop: installed(&self.root, pkg),
            app_bundle_path: None,
            in_applications_dir: true,
            needs_applications_install: false,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Installed {
    pub ok: bool,
    pub binary_path: PathBuf,
    pub version: &'static str,
    pub source: &'static str,
    pub sha256_verified: bool,
}

fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

// Never follow a redirected driver root, current directory or executable.
fn directory(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() && !link(&meta) => Ok(true),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "驱动目录不是普通目录",
        )),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

fn installed(root: &Path, pkg: &Package) -> bool {
    directory(root).unwrap_or(false) && binary_exists(root.join("current"), pkg)
}

fn binary_exists(mut path: PathBuf, pkg: &Package) -> bool {
    if !directory(&path).unwrap_or(false) {
        return false;
    }
    for component in Path::new(pkg.binary) {
        path.push(component);
        if !fs::symlink_metadata(&path).is_ok_and(|meta| !link(&meta)) {
            return false;
        }
    }
    path.is_file()
}

pub(super) fn uninstall(paths: &DriverPaths) -> Result<bool, String> {
    let root = &paths.root;
    let _guard = MUTATION.try_lock().map_err(|_| BUSY)?;
    let remove = || -> io::Result<bool> {
        if !directory(root)? {
            return Ok(false);
        }
        let current = root.join("current");
        let removed = directory(&current)?;
        if removed {
            fs::remove_dir_all(current)?;
        }
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            if entry.file_name().to_string_lossy().starts_with(".staging-")
                && directory(&entry.path())?
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
        #[cfg(target_os = "macos")]
        let removed = paths.remove_managed_app()? || removed;
        Ok(removed)
    };
    remove().map_err(|err| format!("无法卸载电脑操控驱动：{err}"))
}

fn command(binary: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(binary);
    cmd.hide_console_window()
        .env_clear()
        .env("CUA_DRIVER_RS_TELEMETRY_ENABLED", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    for key in [
        "HOME",
        "USERPROFILE",
        "SYSTEMROOT",
        "WINDIR",
        "TMP",
        "TEMP",
        "TMPDIR",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd
}

async fn check(binary: &Path, version: &str) -> Result<(), String> {
    let output = tokio::time::timeout(
        Duration::from_secs(10),
        command(binary).arg("--version").output(),
    )
    .await
    .map_err(|_| "电脑操控驱动版本检查超时")?
    .map_err(|e| format!("无法启动电脑操控驱动：{e}"))?;
    if !output.status.success()
        || !String::from_utf8_lossy(&output.stdout)
            .split_whitespace()
            .any(|s| s.trim_start_matches('v') == version)
    {
        return Err("电脑操控驱动版本检查失败".into());
    }
    Ok(())
}

// Exchange nonempty directories without a missing-current window on macOS
// and Linux. Both names are within the same private filesystem.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rename_dirs(a: &Path, b: &Path, swap: bool) -> io::Result<()> {
    #[cfg(target_os = "linux")]
    if !swap {
        return fs::rename(a, b);
    }
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let a = CString::new(a.as_os_str().as_bytes())?;
    let b = CString::new(b.as_os_str().as_bytes())?;
    // SAFETY: both NUL-terminated strings outlive this synchronous call.
    let rc = unsafe {
        #[cfg(target_os = "macos")]
        {
            let flags = if swap {
                libc::RENAME_SWAP
            } else {
                libc::RENAME_EXCL
            };
            libc::renamex_np(a.as_ptr(), b.as_ptr(), flags)
        }
        #[cfg(target_os = "linux")]
        {
            libc::syscall(
                libc::SYS_renameat2,
                libc::AT_FDCWD,
                a.as_ptr(),
                libc::AT_FDCWD,
                b.as_ptr(),
                libc::RENAME_EXCHANGE,
            )
        }
    };
    if rc == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

struct Pending {
    staging: Option<TempDir>,
    current: PathBuf,
    payload: PathBuf,
    previous: bool,
    #[cfg(target_os = "macos")]
    app_identity: Option<macos::Identity>,
}

impl Pending {
    fn publish(paths: &DriverPaths, bytes: &[u8], pkg: &Package) -> Result<Self, String> {
        let root = &paths.root;
        fs::create_dir_all(root).map_err(|e| e.to_string())?;
        directory(root).map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        if pkg.platform == "darwin" {
            if let Some(staging) = paths.app_staging()? {
                let payload = archive::extract(bytes, &staging.path().join("payload"), pkg)
                    .map_err(|e| format!("驱动包解压失败：{e}"))?;
                return paths.publish_app(staging, &payload);
            }
        }
        let staging = tempfile::Builder::new()
            .prefix(&format!(".staging-{}", uuid::Uuid::new_v4()))
            .rand_bytes(0)
            .tempdir_in(root)
            .map_err(|e| e.to_string())?;
        let payload = archive::extract(bytes, &staging.path().join("payload"), pkg)
            .map_err(|e| format!("驱动包解压失败：{e}"))?;
        let current = root.join("current");
        let previous = directory(&current).map_err(|e| e.to_string())?;
        Self::activate(staging, payload, current, previous)
    }

    fn activate(
        staging: TempDir,
        payload: PathBuf,
        current: PathBuf,
        previous: bool,
    ) -> Result<Self, String> {
        let mut pending = Self {
            current,
            payload,
            previous,
            staging: Some(staging),
            #[cfg(target_os = "macos")]
            app_identity: None,
        };
        if let Err(e) = pending.switch(false) {
            // A failed publish does not need a second, reverse exchange.
            drop(pending.staging.take());
            return Err(format!("无法切换电脑操控驱动：{e}"));
        }
        Ok(pending)
    }

    async fn finish(mut self, paths: &DriverPaths, pkg: &Package) -> Result<PathBuf, String> {
        let base = paths.root.join("current");
        #[cfg(target_os = "macos")]
        let base = if let Some(identity) = self.app_identity {
            if !identity.matches(&self.current)
                || !binary_exists(paths.applications_dir.clone(), pkg)
            {
                return Err("CuaDriver.app 在版本检查前已发生变化".into());
            }
            paths.applications_dir.clone()
        } else {
            base
        };
        let binary = base.join(pkg.binary);
        let result = check(&binary, pkg.version).await;
        #[cfg(target_os = "macos")]
        let result = result.and_then(|()| {
            if let Some(identity) = self.app_identity {
                paths.write_receipt(pkg, identity)?;
            }
            Ok(())
        });
        if let Err(err) = result {
            self.rollback().map_err(|e| format!("{err}，{e}"))?;
            return Err(err);
        }
        drop(self.staging.take());
        #[cfg(target_os = "macos")]
        if self.app_identity.is_some() {
            paths.remove_legacy_app();
        }
        Ok(binary)
    }

    fn switch(&mut self, undo: bool) -> io::Result<()> {
        let (from, to) = if undo {
            (&self.current, &self.payload)
        } else {
            (&self.payload, &self.current)
        };
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        return rename_dirs(from, to, self.previous);
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            if !self.previous {
                return fs::rename(from, to);
            }
            // Windows cannot replace a nonempty directory. Keep the previous
            // tree until both renames and the version check succeed.
            let backup = self.staging.as_ref().unwrap().path().join(if undo {
                "failed"
            } else {
                "previous"
            });
            fs::rename(&self.current, &backup)?;
            if let Err(err) = fs::rename(&self.payload, &self.current) {
                if fs::rename(&backup, &self.current).is_err() {
                    return Err(self.keep_backup());
                }
                return Err(err);
            }
            if !undo {
                self.payload = backup;
            }
            Ok(())
        }
    }

    fn keep_backup(&mut self) -> io::Error {
        let dir = self.staging.take().unwrap().keep();
        io::Error::other(format!("回滚失败，已保留备份 {}", dir.display()))
    }

    fn rollback(&mut self) -> io::Result<()> {
        // Do not move a third party's replacement into staging on cancellation.
        #[cfg(target_os = "macos")]
        if self
            .app_identity
            .is_some_and(|id| !id.matches(&self.current))
        {
            if self.previous {
                return Err(self.keep_backup());
            }
            drop(self.staging.take());
            return Ok(());
        }
        if let Err(err) = self.switch(true) {
            if self.staging.is_some() {
                return Err(self.keep_backup());
            }
            return Err(err);
        }
        drop(self.staging.take());
        Ok(())
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        // Also cover cancellation while the smoke check is running.
        if self.staging.is_some() {
            if let Err(err) = self.rollback() {
                log::error!("{err}");
            }
        }
    }
}

pub(super) async fn install(
    client: &Client,
    pkg: &Package,
    paths: &DriverPaths,
    force: bool,
    emit: impl Fn(&Progress),
) -> Result<Installed, String> {
    // Only the active installer owns the global progress stream.
    let guard = MUTATION.try_lock().map_err(|_| BUSY)?;
    let mut progress = Progress::new(pkg);
    let result = async {
        #[cfg(target_os = "macos")]
        if pkg.platform == "darwin" {
            paths.ensure_replaceable()?;
        }
        if !force && paths.resolve(pkg).installed_by_desktop {
            return Err("驱动已安装，如需覆盖请使用重新安装".to_string());
        }
        let bytes = download::fetch(client, pkg, &mut progress, &emit).await?;
        progress.send(&emit, "extracting", "正在解压电脑操控驱动");
        let dest = paths.clone();
        let package = pkg.clone();
        let (pending, _guard) = tokio::task::spawn_blocking(move || {
            Pending::publish(&dest, &bytes, &package).map(|pending| (pending, guard))
        })
        .await
        .map_err(|_| "驱动安装任务中断")??;
        progress.send(&emit, "checking", "正在检查驱动版本");
        let binary_path = pending.finish(paths, pkg).await?;
        #[cfg(target_os = "macos")]
        if pkg.platform == "darwin" && binary_path == paths.applications_dir.join(pkg.binary) {
            paths.register_app(pkg).await;
        }
        progress.send(&emit, "done", "电脑操控驱动已安装");
        Ok(Installed {
            ok: true,
            binary_path,
            version: pkg.version,
            source: progress.source,
            sha256_verified: true,
        })
    }
    .await;
    if let Err(err) = &result {
        progress.send(&emit, "error", err);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[tokio::test]
    #[serial_test::serial]
    async fn busy_install_does_not_emit_progress() {
        let dir = TempDir::new().unwrap();
        let pkg = super::super::catalog::package("win32", "x64", false, None).unwrap();
        let _active = MUTATION.try_lock().unwrap();
        let stages = std::cell::RefCell::new(Vec::new());
        let result = install(
            &Client::new(),
            &pkg,
            &DriverPaths::new(dir.path()),
            true,
            |event| {
                stages.borrow_mut().push(event.stage);
            },
        )
        .await;
        assert_eq!(result.unwrap_err(), BUSY);
        assert!(stages.borrow().is_empty(), "{stages:?}");
    }
}
