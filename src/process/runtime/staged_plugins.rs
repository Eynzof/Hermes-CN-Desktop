//! Optional installer-supplied packages are always published as user plugins.
//! Only a successful bootstrap is remembered, so failures retry on the next boot.

use super::{dir_ops, is_link, smoke_output, RuntimeInstallRecord, MANIFEST_FILE};
use crate::process::{lifecycle, managed_gateway::ManagedGatewayMeta};
use crate::store_atomic::{read_regular, write_atomic};
use crate::win_console::HideConsoleWindow;
use regex::Regex;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;
use tokio::process::Command;

const MANAGED: &str = ".hermes-managed-plugin.json";
const COMPLETED: &str = ".hermes-plugin-bootstrap.json";
pub(crate) const WORK_DIR: &str = ".hermes-staged-plugin-tmp";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    plugins: Vec<Plugin>,
    bootstrap: Option<Bootstrap>,
}

#[derive(Deserialize)]
struct Plugin {
    id: String,
    version: String,
    sha256: String,
    source: String,
}

#[derive(Deserialize)]
struct Bootstrap {
    module: String,
    callable: Option<String>,
    args: Vec<String>,
}

#[derive(Deserialize, serde::Serialize)]
struct Stamp {
    sha256: String,
}

fn valid_digest(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Manifest {
    fn validate(&self) -> io::Result<()> {
        static ID: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"^[a-z0-9][a-z0-9_-]{0,63}$").unwrap());
        static MODULE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$").unwrap()
        });
        let mut ids = HashSet::new();
        if self.schema_version != 1 || self.plugins.is_empty() {
            return Err(io::Error::other("unsupported plugin manifest"));
        }
        for plugin in &self.plugins {
            if !ID.is_match(&plugin.id)
                || !ids.insert(plugin.id.as_str())
                || plugin.source != format!("__payload__/{}", plugin.id)
                || plugin.version.is_empty()
                || !valid_digest(&plugin.sha256)
            {
                return Err(io::Error::other("invalid staged plugin"));
            }
        }
        if let Some(bootstrap) = &self.bootstrap {
            if !MODULE.is_match(&bootstrap.module)
                || !ids.contains(bootstrap.module.split('.').next().unwrap())
                || bootstrap
                    .callable
                    .as_deref()
                    .is_some_and(|name| name.contains('.') || !MODULE.is_match(name))
                || bootstrap.args != ["--ensure-default"]
            {
                return Err(io::Error::other("invalid plugin bootstrap"));
            }
        }
        Ok(())
    }
}

pub(super) fn plain_dir(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && !is_link(&m))
}

fn plain_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file() && !is_link(&m))
}

fn stamp(path: &Path) -> Option<String> {
    if !plain_file(path) {
        return None;
    }
    let stamp: Stamp = serde_json::from_slice(&read_regular(path).ok()??).ok()?;
    valid_digest(&stamp.sha256).then_some(stamp.sha256)
}

// Match stage-plugin-wheels.py: sorted UTF-8 relative path, NUL, raw file digest.
// Copy only ordinary files. Never follow package links, including Windows junctions.
fn copy_package(
    from: &Path,
    to: &Path,
    prefix: &str,
    files: &mut BTreeMap<String, [u8; 32]>,
) -> io::Result<()> {
    if !plain_dir(from) {
        return Err(io::Error::other("invalid plugin directory"));
    }
    fs::create_dir(to)?;
    for item in fs::read_dir(from)? {
        let item = item?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| io::ErrorKind::InvalidData)?;
        let path = item.path();
        let dest = to.join(&name);
        let key = format!("{prefix}{name}");
        if plain_dir(&path) {
            copy_package(&path, &dest, &format!("{key}/"), files)?;
        } else if plain_file(&path) && !name.eq_ignore_ascii_case(MANAGED) {
            let bytes = read_regular(&path)?.ok_or(io::ErrorKind::NotFound)?;
            files.insert(key, Sha256::digest(&bytes).into());
            fs::write(dest, bytes)?;
        } else {
            return Err(io::Error::other("invalid plugin file"));
        }
    }
    Ok(())
}

enum Install {
    Unmanaged,
    Current,
    Changed,
}

fn ensure_dir(path: &Path) -> io::Result<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists && plain_dir(path) => Ok(()),
        Err(e) => Err(e),
    }
}

// Serialize sync through bootstrap across app processes. Core's CLI walks
// one level inside every directory in plugins/, including hidden names.
fn workspace(path: &Path) -> io::Result<fs::File> {
    ensure_dir(path)?;
    let lock = path.join("sync.lock");
    if lock.symlink_metadata().is_ok() && !plain_file(&lock) {
        return Err(io::Error::other("invalid plugin sync lock"));
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock)?;
    fs2::FileExt::try_lock_exclusive(&file)?;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !entry.file_name().to_string_lossy().starts_with("swap-") || !plain_dir(&dir) {
                continue;
            }
            // Never reap a retained rollback copy. A failed restore may
            // have left the only usable version here.
            if dir
                .join("previous")
                .symlink_metadata()
                .is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
            {
                if let Err(e) = fs::remove_dir_all(&dir) {
                    log::warn!("Could not clean stale plugin staging: {e}");
                }
            }
        }
    }
    Ok(file)
}

fn install(plugin: &Plugin, staged: &Path, plugins: &Path, work: &Path) -> io::Result<Install> {
    let target = plugins.join(&plugin.id);
    let previous = match target.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
        Ok(meta) if meta.is_dir() && !is_link(&meta) => {
            let Some(old) = stamp(&target.join(MANAGED)) else {
                return Ok(Install::Unmanaged);
            };
            if old == plugin.sha256 {
                return Ok(Install::Current);
            }
            Some(old)
        }
        Ok(_) => return Ok(Install::Unmanaged),
    };

    let temp = tempfile::Builder::new().prefix("swap-").tempdir_in(work)?;
    let fresh = temp.path().join("new");
    let backup = temp.path().join("previous");
    let mut files = BTreeMap::new();
    copy_package(&staged.join(&plugin.source), &fresh, "", &mut files)?;
    let mut hash = Sha256::new();
    for (name, digest) in files {
        hash.update(name.as_bytes());
        hash.update([0]);
        hash.update(digest);
    }
    if format!("{:x}", hash.finalize()) != plugin.sha256 {
        return Err(io::Error::other("staged plugin digest mismatch"));
    }
    fs::write(
        fresh.join(MANAGED),
        serde_json::to_vec(&Stamp {
            sha256: plugin.sha256.clone(),
        })?,
    )?;
    if previous.is_some() {
        if !plain_dir(&target) || stamp(&target.join(MANAGED)) != previous {
            return Ok(Install::Unmanaged);
        }
        dir_ops::rename(&target, &backup)?;
    } else if target.symlink_metadata().is_ok() {
        return Ok(Install::Unmanaged);
    }
    if let Err(err) = dir_ops::rename(&fresh, &target) {
        if previous.is_some() && dir_ops::rename(&backup, &target).is_err() {
            log::warn!(
                "Unable to restore plugin, backup retained in {}",
                temp.keep().display()
            );
        }
        return Err(err);
    }
    Ok(Install::Changed)
}

struct Synced {
    _lease: fs::File,
    changed: bool,
    pending: Option<(Bootstrap, Stamp)>,
}

fn sync(staged: &Path, home: &Path) -> io::Result<Synced> {
    let manifest = staged.join(MANIFEST_FILE);
    if !plain_dir(staged)
        || !plain_dir(&staged.join("__payload__"))
        || !plain_file(&manifest)
        || !plain_dir(home)
    {
        return Err(io::Error::other("unsafe plugin staging or home"));
    }
    let bytes = read_regular(&manifest)?.ok_or(io::ErrorKind::NotFound)?;
    let manifest: Manifest = serde_json::from_slice(&bytes)?;
    manifest.validate()?;
    let plugins = home.join("plugins");
    ensure_dir(&plugins)?;
    let work = home.join(WORK_DIR);
    let mut result = Synced {
        _lease: workspace(&work)?,
        changed: false,
        pending: None,
    };
    let mut managed = true;
    for plugin in &manifest.plugins {
        match install(plugin, staged, &plugins, &work)? {
            Install::Unmanaged => managed = false,
            Install::Changed => result.changed = true,
            Install::Current => {}
        }
    }
    // Never execute a user-owned replacement, or activate half of a pair.
    let Some(bootstrap) = manifest.bootstrap.filter(|_| managed) else {
        return Ok(result);
    };
    let sha256 = format!("{:x}", Sha256::digest(bytes));
    if stamp(&plugins.join(COMPLETED)).as_ref() != Some(&sha256) {
        result.pending = Some((bootstrap, Stamp { sha256 }));
    }
    Ok(result)
}

// Frozen releases expose Python via Core's __run-script worker. PyInstaller
// ignores PYTHONPATH. Append the plugin directory explicitly, after the managed
// runtime's libraries. Use isolated startup for the local venv for the same
// reason (in particular, don't import a profile's sitecustomize at startup).
const RUN_MODULE: &[u8] = br#"import importlib.util, os, runpy, sys
sys.dont_write_bytecode = True
plugins = os.path.join(sys.argv[-1], 'plugins')
sys.path.append(plugins)
module, _, function = sys.argv.pop(1).partition(':')
package = module.partition('.')[0]
spec = importlib.util.find_spec(package)
if not spec or not spec.origin or not os.path.samefile(spec.origin, os.path.join(plugins, package, '__init__.py')):
    raise ImportError('bootstrap package resolved outside the managed install')
if function:
    sys.argv[0] = module
    raise SystemExit(getattr(importlib.import_module(module), function)())
runpy.run_module(module, run_name='__main__', alter_sys=True)
"#;

async fn run(
    record: &RuntimeInstallRecord,
    home: &Path,
    bootstrap: Bootstrap,
    entries: &[(&str, Option<PathBuf>)],
    timeout: Duration,
) -> io::Result<()> {
    let work = tempfile::tempdir()?;
    let script = work.path().join("bootstrap.py");
    fs::write(&script, RUN_MODULE)?;
    let venv = Path::new(&record.path).join("venv");
    let python = if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    };
    let mut command = if record.source == "local-source" {
        let mut cmd = Command::new(python);
        cmd.args(["-I", "-B"]);
        cmd
    } else {
        let mut cmd = Command::new(&record.executable_path);
        cmd.arg("__run-script");
        cmd
    };
    for (key, value) in entries {
        if let Some(value) = value {
            command.env(key, value);
        } else {
            command.env_remove(key);
        }
    }
    let entry = match bootstrap.callable {
        Some(function) => format!("{}:{function}", bootstrap.module),
        None => bootstrap.module,
    };
    let child = command
        .hide_console_window()
        .current_dir(work.path())
        .arg(script)
        .arg(entry)
        .args(bootstrap.args)
        .arg("--hermes-home")
        .arg(home)
        .env("PYTHONPATH", home.join("plugins"))
        .env("HERMES_HOME", home)
        .env("HERMES_DESKTOP_MANAGED", "1")
        .env("HERMES_DISABLE_LAZY_INSTALLS", "1")
        .env("HERMES_NONINTERACTIVE", "1")
        .env_remove("HERMES_PROFILE")
        .env_remove("HERMES_PROFILE_NAME")
        .env_remove("HERMES_YOLO_MODE")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    smoke_output::wait_for_plugin(child, timeout).await
}

// Core caches discovery per profile and can serve a new home before the
// switch. Retry a missed refresh without repeating a successful bootstrap.
async fn refresh(home: &Path, live: Option<&ManagedGatewayMeta>, changed: bool) {
    let pending = home.join(WORK_DIR).join("reload-pending");
    let retry = plain_file(&pending);
    if let Some(meta) = live.filter(|_| changed || retry) {
        let reply =
            lifecycle::checked_request(meta, "reload-plugins", serde_json::json!({"home":home}))
                .await;
        if !matches!(reply, Ok(ref value) if value["reloaded"] == true && value["home"].as_str().map(Path::new) == Some(home))
        {
            log::warn!("Could not refresh user plugins in the running gateway");
            if !retry {
                let _ = fs::File::create_new(pending);
            }
            return;
        }
    }
    // A cold launch discovers the installed packages itself.
    if retry {
        let _ = fs::remove_file(pending);
    }
}

pub(super) async fn prepare(
    record: &RuntimeInstallRecord,
    home: &Path,
    staged: &Path,
    entries: &[(&str, Option<PathBuf>)],
    timeout: Duration,
    live: Option<&ManagedGatewayMeta>,
) {
    let result = async {
        let root = staged.to_owned();
        let profile = home.to_owned();
        let mut synced = tokio::task::spawn_blocking(move || sync(&root, &profile)).await??;
        if let Some((bootstrap, stamp)) = synced.pending {
            run(record, home, bootstrap, entries, timeout).await?;
            write_atomic(
                &home.join("plugins").join(COMPLETED),
                &serde_json::to_vec(&stamp)?,
            )?;
            synced.changed = true;
        }
        refresh(home, live, synced.changed).await;
        io::Result::Ok(())
    }
    .await;
    if let Err(err) = result {
        log::warn!("Optional user plugin setup skipped: {err}");
    }
}
