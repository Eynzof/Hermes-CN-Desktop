// Managed runtime install/update/rollback logic.
//
// Replaces hermes-cn-ui-v1/apps/desktop/src/main/runtime-manager.ts.
// Handles finding bundled runtimes, checking for updates, downloading,
// verifying signatures, extracting, smoke-testing, and installing.

pub(super) mod dir_ops;
pub(crate) mod smoke_output;
mod staged_plugins;
pub(crate) use staged_plugins::WORK_DIR as PLUGIN_WORK_DIR;

use crate::error::logged_error;
use crate::win_console::HideConsoleWindow;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command as StdCommand;
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::process::Command;

const RUNTIME_BASENAME: &str = "hermes-agent-cn-runtime";
/// Managed runtime tree used by release / packaged installs.
const RUNTIME_SUBDIR_RELEASE: &str = "runtime";
/// Isolated tree for `tauri dev` and debug builds so dev-local kernels never
/// poison the packaged app's `current.json`.
const RUNTIME_SUBDIR_DEV: &str = "dev-runtime";
const LOCAL_SOURCE_ARCHIVE_FILE: &str = "current.json.local-source.bak";
/// Marker file shipped inside the portable zip, next to the executable (next
/// to the `.app` bundle on macOS — it cannot live inside the bundle without
/// breaking code signing). Its presence — not its content — switches the app
/// into portable mode: the whole runtime tree anchors to `<anchor>/data`.
const PORTABLE_MARKER_FILE: &str = "portable.marker";
const CURRENT_FILE: &str = "current.json";
const BAD_VERSIONS_FILE: &str = "runtime-bad-versions.json";
const LAST_GOOD_FILE: &str = "runtime-last-good.json";
pub(crate) const LKG_STATE_SCHEMA_VERSION: u32 = 1;
const MAX_BAD_VERSIONS: usize = 32;
const MANIFEST_FILE: &str = "manifest.json";
const DEFAULT_CHANNEL: &str = "stable";
pub(crate) const MANIFEST_SCHEMA_VERSION: u32 = 2;
const DASHBOARD_RESOURCE_DIR: &str = "dashboard";
const DASHBOARD_WEB_DIST_DIR: &str = "web_dist";
const BUNDLED_SKILLS_RESOURCE_DIR: &str = "bundled-skills";
const CURATED_SKILLS_RESOURCE_DIR: &str = "bundled-curated-skills";
const CURATED_SKILLS_OVERRIDE: &str = "HERMES_DESKTOP_BUNDLED_CURATED_SKILLS_DIR";
const BUNDLED_SKILLS_DIR: &str = "skills";
const BUNDLED_PLUGINS_RESOURCE_DIR: &str = "bundled-plugins";
const BUNDLED_PLUGINS_DIR: &str = "plugins";
const STAGED_USER_PLUGINS: &str = "_staged_user_plugins";
const RUNTIME_HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const RUNTIME_MANIFEST_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const RUNTIME_ARTIFACT_HTTP_TIMEOUT: Duration = Duration::from_secs(15 * 60);
// The release runtime is a PyInstaller-built frozen binary. On a cold launch
// (first exec after extraction) it has to boot the frozen interpreter and load
// the whole bundled payload before argparse can even print `gateway --help`;
// the smaller macOS arm64 artifacts already routinely took ~18s on the first
// run, and the runtime payload has since grown much heavier (Python 3.14 since
// runtime-v0.19.0-cn.*, plus bundled Node 22 / TUI / more SDKs — a ~130MB zip
// / ~57MB exe). On slower machines with real-time antivirus scanning the
// freshly-extracted tree, the first `gateway --help` can take well over 60s.
// Keep the smoke check long enough for that cold path (install/update runs in
// the background, so the longer cap only delays the error, not the user) and
// let normal launches stay fast via the runtime's own cache. The cap can be
// tuned per environment with HERMES_RUNTIME_SMOKE_TIMEOUT_SECS.
const SMOKE_TIMEOUT: Duration = Duration::from_secs(180);

/// Effective smoke-check timeout: `HERMES_RUNTIME_SMOKE_TIMEOUT_SECS` env
/// override when set to a sane value (>= 10s, clamped at 10min), otherwise
/// [`SMOKE_TIMEOUT`]. Env override lets slow/AV-scanned first-run machines opt
/// out of the default budget without a rebuild.
fn smoke_timeout() -> Duration {
    if let Ok(raw) = std::env::var("HERMES_RUNTIME_SMOKE_TIMEOUT_SECS") {
        if let Ok(secs) = raw.trim().parse::<u64>() {
            let clamped = secs.clamp(10, 10 * 60);
            return Duration::from_secs(clamped);
        }
    }
    SMOKE_TIMEOUT
}
// Spawning a just-written/just-extracted executable can transiently fail with
// ETXTBSY ("Text file busy"): a concurrent fork in another thread may have
// inherited a write fd to the file, so exec sees it as still open for writing.
// A few short retries let that inherited fd close (the racing child execs or
// exits). This hardens both the real post-install path and the smoke-check test
// under cargo's multi-threaded runner.
const SMOKE_SPAWN_RETRIES: u32 = 5;
pub(crate) fn update_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(RUNTIME_HTTP_CONNECT_TIMEOUT)
        .user_agent("hermes-agent-cn-desktop-update-check")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInstallRecord {
    pub schema_version: u32,
    pub runtime_version: String,
    pub kernel_version: String,
    pub runtime_flavor: String,
    pub runtime_revision: u32,
    pub platform: String,
    pub arch: String,
    pub path: String,
    pub executable_path: String,
    pub source: String,
    pub installed_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_repo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_dirty_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_runtime_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyRuntimeInstallRecord {
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub path: String,
    pub executable_path: String,
    pub source: String,
    pub installed_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_repo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_dirty_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_version: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeUpdateManifest {
    pub schema_version: u32,
    pub channel: String,
    pub runtime_version: String,
    pub kernel_version: String,
    pub runtime_flavor: String,
    pub runtime_revision: u32,
    pub platform: String,
    pub arch: String,
    pub artifact_url: String,
    pub sha256: String,
    pub signature: String,
    pub source_repo: String,
    pub source_commit: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_app_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub mode: String,
    pub packaged: bool,
    pub platform: String,
    pub arch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<RuntimeInstallRecord>,
    pub runtime_root: String,
    pub current_record_path: String,
    pub versions_dir: String,
    pub downloads_dir: String,
    pub gateway_runtime_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update_manifest_url: Option<String>,
    pub updates_configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executable_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<RuntimeSourceInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process: Option<RuntimeProcessInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_good: Option<LastGoodRuntimeRecord>,
    #[serde(default)]
    pub bad_versions: Vec<BadRuntimeVersionEntry>,
    #[serde(default)]
    pub supervisor_paused: bool,
    #[serde(default)]
    pub auto_restart_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_exit_code: Option<i32>,
    pub guide_state: String,
    pub managed_runtime_desired_state: String,
    pub managed_runtime_lifecycle_state: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSourceInfo {
    pub repo: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_short_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dirty: Option<bool>,
    pub recent_commits: Vec<RuntimeSourceCommit>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSourceCommit {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeProcessInfo {
    pub api_base_url: String,
    pub gateway_url: String,
    pub hermes_home: String,
    pub hermes_home_base: String,
    pub current_profile: String,
    pub owns_process: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command_program: Option<String>,
    pub command_args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command_line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gateway_runtime_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gateway_lock_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ownership_marker_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ownership_state: Option<String>,
    pub session_token_present: bool,
    /// True while the Rust /api/ws relay (fallback socket path) is connected.
    pub gateway_ws_relay_active: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeUpdateCheckResult {
    pub ok: bool,
    pub update_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_runtime_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest: Option<RuntimeUpdateManifest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BadRuntimeVersionEntry {
    pub runtime_version: String,
    pub quarantined_at: String,
    pub reason: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BadRuntimeVersions {
    pub schema_version: u32,
    #[serde(default)]
    pub versions: Vec<BadRuntimeVersionEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastGoodRuntimeRecord {
    pub schema_version: u32,
    pub runtime_version: String,
    pub kernel_version: String,
    pub runtime_flavor: String,
    pub runtime_revision: u32,
    pub platform: String,
    pub arch: String,
    pub promoted_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_sha256: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInstallUpdateResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed: Option<RuntimeInstallRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous: Option<RuntimeInstallRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub(crate) fn current_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

pub(crate) fn current_arch() -> &'static str {
    if cfg!(target_arch = "x86_64") {
        "x64"
    } else if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        std::env::consts::ARCH
    }
}

fn executable_extension() -> &'static str {
    if cfg!(target_os = "windows") {
        ".exe"
    } else {
        ""
    }
}

pub(crate) fn runtime_binary_names() -> Vec<String> {
    let ext = executable_extension();
    vec![
        format!(
            "{}-{}-{}{}",
            RUNTIME_BASENAME,
            current_platform(),
            current_arch(),
            ext
        ),
        format!("{}{}", RUNTIME_BASENAME, ext),
    ]
}

/// Build with `HERMES_DESKTOP_RUNTIME_ROOT_ENV` to select a different variable
/// for the runtime root. At launch only that variable is consulted.
pub const RUNTIME_ROOT_ENV: &str = crate::identity::APP_IDENTITY.runtime_root_env;

fn runtime_root_override(name: &str) -> Option<PathBuf> {
    let value = std::env::var(name).ok()?;
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| PathBuf::from(trimmed))
}

/// Get the runtime root directory.
///
/// This is the single containment root for the desktop-managed Hermes
/// environment: installed agent runtime versions, downloads, gateway runtime
/// files, and the isolated HERMES_HOME all live under this directory.
/// [`RUNTIME_ROOT_ENV`] may move the whole tree, but individual
/// subdirectories are intentionally not independently overridable.
///
/// On a fresh Windows release install the root is anchored under the
/// user-chosen install directory (`data` for Community) so that picking another
/// drive (e.g. D:\) at install time actually keeps the growing data off C:.
/// Existing installs (whose data already lives under the legacy AppData root)
/// and every non-Windows / debug build keep the legacy `dirs::data_dir()`
/// anchor — there is no migration and no surprise relocation.
pub fn runtime_root() -> PathBuf {
    // Explicit override always wins (dev / tests / power users / escape hatch).
    // Read fresh on every call so tooling can redirect the whole tree at will.
    runtime_root_override(RUNTIME_ROOT_ENV).unwrap_or_else(|| NON_OVERRIDE_RUNTIME_ROOT.clone())
}

/// Resolved (non-override) runtime root, computed once. The probing it does
/// (current_exe + writability + legacy-data check) touches the filesystem, and
/// `runtime_root()` is called from many hot paths, so memoize the result.
static NON_OVERRIDE_RUNTIME_ROOT: LazyLock<PathBuf> =
    LazyLock::new(|| resolve_non_override_runtime_root(cfg!(all(windows, not(debug_assertions)))));

/// Portable anchor, resolved once per process: `Some(unzip dir)` when the
/// portable marker file sits next to the executable / app bundle. Probing
/// touches current_exe + the filesystem, so memoize it like
/// `NON_OVERRIDE_RUNTIME_ROOT` (adding/removing the marker needs a restart,
/// consistent with the root itself being fixed for the process lifetime).
static PORTABLE_ANCHOR: LazyLock<Option<PathBuf>> = LazyLock::new(|| {
    let exe = std::env::current_exe().ok()?;
    let anchor = portable_anchor_dir_from_exe(&exe)?;
    anchor
        .join(PORTABLE_MARKER_FILE)
        .is_file()
        .then_some(anchor)
});

/// Whether this process runs as the portable (unzip-and-run) distribution.
pub fn portable_mode_active() -> bool {
    PORTABLE_ANCHOR.is_some()
}

/// Directory the portable marker (and the `data` tree) is expected in: the
/// folder the user unzipped. On macOS the executable lives inside
/// `<unzip dir>/<name>.app/Contents/MacOS/`, so the anchor is the `.app`'s
/// parent; everywhere else it is simply the executable's own directory.
fn portable_anchor_dir_from_exe(exe: &Path) -> Option<PathBuf> {
    for ancestor in exe.ancestors() {
        if ancestor
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
        {
            return ancestor.parent().map(Path::to_path_buf);
        }
    }
    exe.parent().map(Path::to_path_buf)
}

/// The historical anchor: `<OS data dir>/<runtime_dir_name>/<runtime>`.
/// Used for existing Windows installs, all non-Windows platforms, and dev.
fn legacy_appdata_runtime_root() -> PathBuf {
    let base =
        resolve_runtime_data_base(dirs::data_dir(), dirs::home_dir()).unwrap_or_else(|err| {
            panic!(
                "无法确定可写的数据目录：{err}。\
                请设置环境变量 {RUNTIME_ROOT_ENV} 指向一个可写目录后重试。"
            )
        });
    crate::identity::APP_IDENTITY.runtime_path(&base, runtime_subdir_name())
}

/// Gather the real inputs (legacy root, install dir, writability) and delegate
/// the branch policy to the pure `decide_non_override_root` so the decision is
/// unit testable without touching the real filesystem or executable path.
fn resolve_non_override_runtime_root(win_release: bool) -> PathBuf {
    let legacy_root = legacy_appdata_runtime_root();

    // Portable distribution (marker next to the executable / .app): anchor the
    // whole tree to `<unzip dir>/data` on every platform, debug builds
    // included, so a portable unzip never touches the installed copy's data.
    // Without the marker this is zero-side-effect.
    let portable_data_root: Option<PathBuf> = PORTABLE_ANCHOR
        .as_deref()
        .map(|anchor| crate::identity::APP_IDENTITY.install_data_path(anchor));
    let portable_writable = portable_data_root
        .as_deref()
        .map(dir_is_writable)
        .unwrap_or(false);
    if let (Some(root), false) = (portable_data_root.as_deref(), portable_writable) {
        // Read-only media (e.g. running from a mounted archive): portable
        // intent cannot be honored — fall through to the regular policy.
        log::warn!(
            "portable.marker found but portable data dir is not writable, \
             falling back to the default data location: {}",
            root.display()
        );
    }

    // Off the Windows-release path there is nothing to anchor to the install
    // directory — keep the legacy root and avoid any filesystem side effects
    // (byte-for-byte the historic behavior on macOS / Linux / dev).
    if !win_release && portable_data_root.is_none() {
        return legacy_root;
    }

    // Existing-install guard: if the legacy AppData tree already holds data,
    // keep using it so in-place upgrades never strand sessions/config (we do
    // not migrate). `current.json` exists once a runtime is installed;
    // `hermes-home` covers the seeded-but-not-yet-installed case.
    let legacy_has_data =
        legacy_root.join(CURRENT_FILE).exists() || legacy_root.join("hermes-home").exists();

    // Fresh install: anchor under `<install dir>\data` when it is writable.
    let install_data_root = std::env::current_exe()
        .ok()
        .as_deref()
        .and_then(Path::parent)
        .map(|install_dir| crate::identity::APP_IDENTITY.install_data_path(install_dir));
    let install_writable = install_data_root
        .as_deref()
        .map(dir_is_writable)
        .unwrap_or(false);

    decide_non_override_root(
        win_release,
        portable_data_root.as_deref(),
        portable_writable,
        legacy_has_data,
        install_data_root.as_deref(),
        install_writable,
        legacy_root,
    )
}

/// Pure runtime-root policy (no I/O). A writable portable anchor wins
/// unconditionally (explicit opt-in via marker file, every platform, even over
/// an existing legacy tree — the portable copy must never be diverted to the
/// installed copy's data). Otherwise anchor under the install directory only
/// for a fresh Windows-release install whose target dir is writable; otherwise
/// fall back to the legacy AppData root. Cross-platform & fully unit tested.
fn decide_non_override_root(
    win_release: bool,
    portable_data_root: Option<&Path>,
    portable_writable: bool,
    legacy_has_data: bool,
    install_data_root: Option<&Path>,
    install_writable: bool,
    legacy_root: PathBuf,
) -> PathBuf {
    if portable_writable {
        if let Some(root) = portable_data_root {
            return root.to_path_buf();
        }
    }
    if win_release && !legacy_has_data && install_writable {
        if let Some(root) = install_data_root {
            return root.to_path_buf();
        }
    }
    legacy_root
}

/// Best-effort writability probe: the directory is usable if we can create it
/// and then create+remove a probe file inside. Rejects read-only or
/// permission-locked install locations (e.g. an admin-only Program Files) so
/// the caller can fall back to AppData instead.
fn dir_is_writable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".hermes-write-probe");
    match fs::File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn runtime_subdir_name() -> &'static str {
    if cfg!(debug_assertions) {
        RUNTIME_SUBDIR_DEV
    } else {
        RUNTIME_SUBDIR_RELEASE
    }
}

/// Whether a `local-source` dev runtime pointer should block bundled install.
/// Debug builds and explicit opt-in preserve it; release builds migrate away.
fn preserve_local_source_runtime() -> bool {
    match std::env::var("HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME") {
        Ok(value) => matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes"
        ),
        Err(_) => cfg!(debug_assertions),
    }
}

fn archive_local_source_record(current: &RuntimeInstallRecord) -> Result<(), String> {
    let archive_path = runtime_root().join(LOCAL_SOURCE_ARCHIVE_FILE);
    write_json_file(&archive_path, current).map_err(|e| logged_error("无法存档本地内核版本记录", e))
}

/// Resolve the base directory under which the managed runtime tree lives,
/// without ever silently falling back to the current working directory (which
/// for a packaged app may be read-only, a network path, or otherwise
/// unexpected — writing the runtime/downloads/HERMES_HOME there causes
/// permission and data-isolation problems). Prefer the OS data dir, then a
/// well-known location under the user's home, and otherwise return an
/// actionable error. Pure/injectable so it can be unit tested. (#53)
fn resolve_runtime_data_base(
    data_dir: Option<PathBuf>,
    home_dir: Option<PathBuf>,
) -> Result<PathBuf, String> {
    if let Some(dir) = data_dir {
        return Ok(dir);
    }
    if let Some(home) = home_dir {
        return Ok(home.join(".local").join("share"));
    }
    Err("系统数据目录与用户主目录都不可用".to_string())
}

pub fn hermes_home_dir() -> PathBuf {
    runtime_root().join("hermes-home")
}

fn versions_root() -> PathBuf {
    runtime_root().join("versions")
}

pub(crate) fn downloads_root() -> PathBuf {
    runtime_root().join("downloads")
}

const RUNTIME_STAGING_PREFIX: &str = ".installing-";
const STAGING_SUFFIX_LEN: usize = 6;

// Payload, smoke-test home and rollback quarantine can coexist. Each owns
// a shared lock through cleanup. Only a process with exclusive
// access can reclaim leftovers, including after an unclean shutdown.
pub(super) struct StagingDir {
    dir: PathBuf,
    cleanup_on_drop: bool,
    _lease: fs::File,
}

impl StagingDir {
    pub(super) fn path(&self) -> &Path {
        &self.dir
    }

    fn keep(mut self) {
        self.cleanup_on_drop = false;
    }

    pub(super) fn create(versions: &Path, prefix: &str) -> Result<Self, String> {
        let lease = staging_lock(versions)?;
        reap_orphans(&lease, versions, prefix);
        fs2::FileExt::lock_shared(&lease).map_err(|e| logged_error("无法访问安装临时目录", e))?;
        let dir = tempfile::Builder::new()
            .prefix(prefix)
            .rand_bytes(STAGING_SUFFIX_LEN)
            .tempdir_in(versions)
            .map_err(|e| logged_error("无法创建安装临时目录，请检查写入权限", e))?;
        // Take over cleanup from TempDir: its destructor silently ignores locks.
        Ok(Self {
            dir: dir.keep(),
            cleanup_on_drop: true,
            _lease: lease,
        })
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        if !self.cleanup_on_drop {
            return;
        }
        if let Err(err) = dir_ops::remove_dir_all(self.path()) {
            // The UI installer also moves its staging tree on success.
            if err.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Failed to clean staging dir {}: {err}", self.dir.display());
            }
        }
    }
}

pub(crate) fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Also exclude directory junctions and other reparse points.
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn staging_lock(versions: &Path) -> Result<fs::File, String> {
    let root = runtime_root();
    if fs::symlink_metadata(&root).is_ok_and(|metadata| is_link(&metadata)) {
        return Err(format!("安装临时目录位置不安全：{}", root.display()));
    }
    let lock_path = versions.join(".staging.lock");
    let relative = lock_path
        .strip_prefix(&root)
        .map_err(|e| logged_error("无法访问安装临时目录", e))?;
    let mut path = root;
    for component in relative.components() {
        path.push(component);
        match fs::symlink_metadata(&path) {
            Ok(m) if is_link(&m) || (path == lock_path && !m.is_file()) => {
                return Err(format!("安装临时路径不安全：{}", path.display()));
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(logged_error("无法访问安装临时目录", e))
            }
            _ => {}
        }
    }
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)
        .map_err(|e| logged_error("无法访问安装临时目录", e))
}

fn reap_orphans(lease: &fs::File, versions: &Path, prefix: &str) {
    if fs2::FileExt::try_lock_exclusive(lease).is_err() {
        return;
    }
    if let Ok(entries) = fs::read_dir(versions) {
        for entry in entries.flatten() {
            // Only tempfile's random suffix, never a version, a file or
            // the other installer's namespace.
            let name = entry.file_name();
            let Some(suffix) = name.to_str().and_then(|s| s.strip_prefix(prefix)) else {
                continue;
            };
            if suffix.len() != STAGING_SUFFIX_LEN
                || !suffix.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                continue;
            }
            let path = entry.path();
            // A failed swap may have intentionally kept the only copy of
            // the previous runtime for manual recovery.
            if fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir() && !is_link(&m))
                && matches!(fs::symlink_metadata(path.join("previous")), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
            {
                if let Err(e) = dir_ops::remove_dir_all(&path) {
                    log::warn!(
                        "Failed to remove orphan staging dir {}: {e}",
                        path.display()
                    );
                }
            }
        }
    }
    let _ = fs2::FileExt::unlock(lease);
}

pub(crate) fn cleanup_staging_dirs() {
    for (versions, prefix) in [
        (versions_root(), RUNTIME_STAGING_PREFIX),
        (
            super::ui_update::ui_versions_root(),
            super::ui_update::UI_STAGING_PREFIX,
        ),
    ] {
        if let Ok(lease) = staging_lock(&versions) {
            reap_orphans(&lease, &versions, prefix);
        }
    }
}

fn create_runtime_staging_dir() -> Result<StagingDir, String> {
    let versions = versions_root();
    ensure_managed_subdir(&versions, "版本")?;
    StagingDir::create(&versions, RUNTIME_STAGING_PREFIX)
}

pub fn gateway_runtime_dir() -> PathBuf {
    runtime_root().join("gateway-runtime")
}

/// Managed host-ownership records and locks (`host-*.json`, `host-*.lock`,
/// `host-*.token`), isolated under `gateway_runtime_dir()` so Desktop managed
/// mode and Portable Mode do not collide with a source CLI's host lock while
/// IM bot-credential locks stay shared in `gateway_lock_dir()`.
/// Mirrors Core `[CN-fork] P-192` (`gateway/host_rendezvous.py::host_state_dir`).
pub fn managed_host_state_dir() -> PathBuf {
    gateway_runtime_dir().join("host-state")
}

/// IM credentials can only have one consumer per host. All desktop editions and
/// the source CLI must use this same directory, independent of AppIdentity.
/// Match Core gateway.status._get_lock_dir; process ownership files remain
/// under the Desktop runtime directory.
pub fn gateway_lock_dir() -> PathBuf {
    resolve_gateway_lock_dir(
        std::env::var_os("HERMES_GATEWAY_LOCK_DIR"),
        std::env::var_os("XDG_STATE_HOME").map(PathBuf::from),
        dirs::home_dir(),
    )
}

fn resolve_gateway_lock_dir(
    explicit: Option<std::ffi::OsString>,
    state_home: Option<PathBuf>,
    home: Option<PathBuf>,
) -> PathBuf {
    if let Some(path) = explicit.filter(|path| !path.is_empty()) {
        return PathBuf::from(path);
    }
    state_home
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| {
            home.expect("无法确定用户主目录，请设置 HERMES_GATEWAY_LOCK_DIR")
                .join(".local/state")
        })
        .join("hermes/gateway-locks")
}

pub(crate) fn current_record_path() -> PathBuf {
    runtime_root().join(CURRENT_FILE)
}

/// Path to the quarantined (crash-looping) runtime versions file, strictly
/// anchored inside the scoped managed runtime root.
pub fn bad_versions_path() -> PathBuf {
    runtime_root().join(BAD_VERSIONS_FILE)
}

/// Path to the verified last-known-good (LKG) runtime marker file, strictly
/// anchored inside the scoped managed runtime root.
pub fn last_good_record_path() -> PathBuf {
    runtime_root().join(LAST_GOOD_FILE)
}

fn state_write_error(error: impl std::fmt::Display) -> String {
    logged_error("无法保存内核状态", error)
}

fn write_scoped_runtime_json<T: Serialize>(file_name: &str, data: &T) -> Result<PathBuf, String> {
    let root = runtime_root();
    if fs::symlink_metadata(&root).is_ok_and(|metadata| is_link(&metadata)) {
        return Err(format!("内核目录位置不安全：{}", root.display()));
    }
    fs::create_dir_all(&root).map_err(state_write_error)?;
    let target = root.join(file_name);
    if fs::symlink_metadata(&target).is_ok_and(|metadata| is_link(&metadata) || !metadata.is_file())
    {
        return Err(format!("内核状态文件位置不安全：{}", target.display()));
    }
    let json = serde_json::to_string_pretty(data).map_err(state_write_error)?;
    let mut temp = tempfile::NamedTempFile::new_in(&root).map_err(state_write_error)?;
    std::io::Write::write_all(&mut temp, format!("{json}\n").as_bytes())
        .map_err(state_write_error)?;
    temp.as_file().sync_all().map_err(state_write_error)?;
    temp.persist(&target).map_err(state_write_error)?;
    Ok(target)
}

pub fn read_bad_versions() -> BadRuntimeVersions {
    match read_json_file::<BadRuntimeVersions>(&bad_versions_path()) {
        Some(record) if record.schema_version == LKG_STATE_SCHEMA_VERSION => record,
        _ => BadRuntimeVersions {
            schema_version: LKG_STATE_SCHEMA_VERSION,
            versions: Vec::new(),
        },
    }
}

pub fn is_version_quarantined(runtime_version: &str) -> bool {
    let trimmed = runtime_version.trim();
    !trimmed.is_empty()
        && read_bad_versions()
            .versions
            .iter()
            .any(|entry| entry.runtime_version == trimmed)
}

pub fn quarantine_runtime_version(
    runtime_version: &str,
    reason: &str,
) -> Result<BadRuntimeVersions, String> {
    let version = runtime_version.trim();
    if version.is_empty() {
        return Err("无法隔离版本号为空的内核".to_string());
    }
    let mut bad = read_bad_versions();
    bad.schema_version = LKG_STATE_SCHEMA_VERSION;
    bad.versions
        .retain(|entry| entry.runtime_version != version);
    bad.versions.push(BadRuntimeVersionEntry {
        runtime_version: version.to_string(),
        quarantined_at: chrono_now(),
        reason: reason.to_string(),
    });
    if bad.versions.len() > MAX_BAD_VERSIONS {
        let drop_count = bad.versions.len() - MAX_BAD_VERSIONS;
        bad.versions.drain(0..drop_count);
    }
    write_scoped_runtime_json(BAD_VERSIONS_FILE, &bad)?;
    Ok(bad)
}

pub fn clear_quarantined_version(runtime_version: &str) -> Result<(), String> {
    let version = runtime_version.trim();
    if version.is_empty() || !bad_versions_path().exists() {
        return Ok(());
    }
    let mut bad = read_bad_versions();
    let before = bad.versions.len();
    bad.versions
        .retain(|entry| entry.runtime_version != version);
    if bad.versions.len() != before {
        write_scoped_runtime_json(BAD_VERSIONS_FILE, &bad)?;
    }
    Ok(())
}

pub fn read_last_good_record() -> Option<LastGoodRuntimeRecord> {
    let record: LastGoodRuntimeRecord = read_json_file(&last_good_record_path())?;
    if record.schema_version != LKG_STATE_SCHEMA_VERSION {
        return None;
    }
    if record.platform != current_platform() || record.arch != current_arch() {
        return None;
    }
    if record.runtime_version.trim().is_empty() {
        return None;
    }
    Some(record)
}

/// Promote the currently installed runtime to verified LKG (`runtime-last-good.json`)
/// after it has survived the supervisor's stability window (`HEALTHY_WINDOW = 60s`).
/// Also removes the version from `runtime-bad-versions.json` if it was previously
/// quarantined.
///
/// Refuses to promote dev `local-source` runtimes, records whose paths escape
/// `versions_root()`, or records that disagree with a live `managed-gateway-owner.json`
/// provenance file.
pub fn promote_current_runtime_to_lkg() -> Result<Option<LastGoodRuntimeRecord>, String> {
    let Some(current) = read_current_record() else {
        return Ok(None);
    };
    if current.source == "local-source" {
        log::debug!(
            "Skipping LKG promotion for local-source dev runtime {}",
            current.runtime_version
        );
        return Ok(None);
    }
    let managed_versions = ensure_managed_subdir(&versions_root(), "版本")?;
    let canonical_path = Path::new(&current.path)
        .canonicalize()
        .map_err(|e| logged_error("无法确认稳定版本的内核目录", e))?;
    let canonical_exe = Path::new(&current.executable_path)
        .canonicalize()
        .map_err(|e| logged_error("无法确认稳定版本的内核程序路径", e))?;
    if !canonical_path.starts_with(&managed_versions) || !canonical_exe.starts_with(&canonical_path)
    {
        log::warn!(
            "Skipping LKG promotion: runtime {} path {} is outside managed versions dir {}",
            current.runtime_version,
            canonical_path.display(),
            managed_versions.display()
        );
        return Ok(None);
    }
    let owner_path = managed_host_state_dir().join("managed-gateway-owner.json");
    if let Some(owner) = read_json_file::<serde_json::Value>(&owner_path) {
        if let Some(owner_version) = owner
            .get("runtime_version")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            if owner_version != current.runtime_version {
                log::warn!(
                    "Skipping LKG promotion: active gateway owner version {} differs from current.json {}",
                    owner_version,
                    current.runtime_version
                );
                return Ok(None);
            }
        }
    }
    let _ = clear_quarantined_version(&current.runtime_version);
    if let Some(existing) = read_last_good_record() {
        if existing.runtime_version == current.runtime_version
            && existing.artifact_sha256 == current.artifact_sha256
        {
            return Ok(Some(existing));
        }
    }
    let record = LastGoodRuntimeRecord {
        schema_version: LKG_STATE_SCHEMA_VERSION,
        runtime_version: current.runtime_version,
        kernel_version: current.kernel_version,
        runtime_flavor: current.runtime_flavor,
        runtime_revision: current.runtime_revision,
        platform: current.platform,
        arch: current.arch,
        promoted_at: chrono_now(),
        artifact_sha256: current.artifact_sha256,
    };
    write_scoped_runtime_json(LAST_GOOD_FILE, &record)?;
    Ok(Some(record))
}

/// Point the current runtime record at the test gateway executable.
#[cfg(test)]
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn write_test_current_record(executable: &Path) {
    let record = RuntimeInstallRecord {
        schema_version: MANIFEST_SCHEMA_VERSION,
        runtime_version: "1.0.3-cn.16".to_string(),
        kernel_version: "1.0.3".to_string(),
        runtime_flavor: "cn".to_string(),
        runtime_revision: 16,
        platform: current_platform().to_string(),
        arch: current_arch().to_string(),
        path: executable
            .parent()
            .unwrap_or(executable)
            .to_string_lossy()
            .to_string(),
        executable_path: executable.to_string_lossy().to_string(),
        source: "test".to_string(),
        installed_at: "1970-01-01T00:00:00Z".to_string(),
        source_repo: None,
        source_commit: None,
        local_dirty_hash: None,
        artifact_sha256: None,
        previous_runtime_version: None,
    };
    write_json_file(&current_record_path(), &record).expect("write test runtime record");
}

pub fn current_record_path_display() -> String {
    current_record_path().to_string_lossy().to_string()
}

fn versions_dir_display() -> String {
    versions_root().to_string_lossy().to_string()
}

fn downloads_dir_display() -> String {
    downloads_root().to_string_lossy().to_string()
}

fn read_json_file<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let content = fs::read_to_string(path).ok()?;
    serde_json::from_str(&content).ok()
}

fn version_write_error(error: impl std::fmt::Display) -> String {
    logged_error("无法保存版本信息", error)
}

fn write_json_file<T: Serialize>(path: &Path, data: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(version_write_error)?;
    }
    let json = serde_json::to_string_pretty(data).map_err(version_write_error)?;
    fs::write(path, format!("{}\n", json)).map_err(version_write_error)
}

#[cfg(windows)]
const CLI_ENTRYPOINTS: &[&str] = &["hermes.cmd", "hermes.bat"];
#[cfg(not(windows))]
const CLI_ENTRYPOINTS: &[&str] = &["hermes"];

/// `dir` is `<runtime root>/desktop-bin`. The app's own terminals and the dashboard pass
/// HERMES_HOME; a shell outside the app does not, and the kernel would then use (and migrate)
/// the data directory of an official Hermes install. Fall back to the desktop's own data.
fn cli_script(dir: &Path, executable: &Path) -> String {
    let root = dir.parent().unwrap_or(dir);
    let home = root.join("hermes-home");
    let gateway = root.join("gateway-runtime");
    #[cfg(windows)]
    {
        let quote = |path: &Path| path.to_string_lossy().replace('%', "%%");
        let (path, home, gateway) = (quote(executable), quote(&home), quote(&gateway));
        format!(
            "@echo off\r\nsetlocal\r\nif defined HERMES_HOME goto run\r\nset \"HERMES_HOME={home}\"\r\nset \"HERMES_GATEWAY_RUNTIME_DIR={gateway}\"\r\n:run\r\n\"{path}\" %*\r\n"
        )
    }
    #[cfg(not(windows))]
    {
        let quote = |path: &Path| path.to_string_lossy().replace('\'', "'\\''");
        let (path, home, gateway) = (quote(executable), quote(&home), quote(&gateway));
        format!(
            "#!/bin/sh\nif [ -z \"$HERMES_HOME\" ]; then\n  export HERMES_HOME='{home}'\n  export HERMES_GATEWAY_RUNTIME_DIR='{gateway}'\nfi\nexec '{path}' \"$@\"\n"
        )
    }
}

fn entrypoint_status(path: &Path, expected: &[u8]) -> &'static str {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return "missing",
        Err(_) => return "unreadable",
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if file
            .metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0o111)
        {
            return "outdated";
        }
    }
    let mut content = Vec::new();
    match file
        .take(expected.len() as u64 + 1)
        .read_to_end(&mut content)
    {
        Err(_) => "unreadable",
        Ok(_) if content == expected => "current",
        Ok(_) => "outdated",
    }
}

pub(crate) fn cli_entrypoint_status(
    dir: &Path,
    executable: &Path,
) -> std::collections::BTreeMap<&'static str, &'static str> {
    let script = cli_script(dir, executable);
    CLI_ENTRYPOINTS
        .iter()
        .map(|&name| (name, entrypoint_status(&dir.join(name), script.as_bytes())))
        .collect()
}

fn ensure_hermes_shim(dir: &Path, executable: &Path) -> Result<(), String> {
    use std::io::Write;
    fs::create_dir_all(dir).map_err(|e| logged_error("无法创建 Hermes 命令目录", e))?;
    let script = cli_script(dir, executable);
    let mut errors = Vec::new();
    for &name in CLI_ENTRYPOINTS {
        let path = dir.join(name);
        if entrypoint_status(&path, script.as_bytes()) == "current" {
            continue;
        }
        let replace = || -> std::io::Result<()> {
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(script.as_bytes())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                tmp.as_file()
                    .set_permissions(fs::Permissions::from_mode(0o755))?;
            }
            tmp.persist(&path)?;
            Ok(())
        };
        if let Err(error) = replace() {
            errors.push(format!("无法更新 {name}：{error}"));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("；"))
    }
}

// Terminal creation and dashboard startup may overlap a runtime activation.
// Read the active record and refresh its entrypoints in the same critical section.
static CLI_REFRESH: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn refresh_managed_cli(record: &RuntimeInstallRecord) -> Result<(), String> {
    let dir = runtime_root().join("desktop-bin");
    let result = ensure_hermes_shim(&dir, Path::new(&record.executable_path));
    if let Err(error) = &result {
        log::warn!("Hermes CLI may still point to the previous runtime: {error}");
    }
    result
}

pub(crate) fn current_runtime_with_cli() -> Option<(RuntimeInstallRecord, Result<(), String>)> {
    let _guard = CLI_REFRESH.lock().unwrap_or_else(|e| e.into_inner());
    let record = read_current_record()?;
    let cli = refresh_managed_cli(&record);
    Some((record, cli))
}

mod checkpoint;

// A publication can include a multi-second SQLite checkpoint. Keep the
// entire swap off the async worker, including rollback and staging cleanup.
pub(crate) async fn publish_blocking(
    publish: impl FnOnce() -> RuntimeInstallUpdateResult + Send + 'static,
) -> RuntimeInstallUpdateResult {
    tokio::task::spawn_blocking(publish)
        .await
        .unwrap_or_else(|err| {
            RuntimeInstallUpdateResult::failed(logged_error("无法切换内核，请重试", err))
        })
}

fn publish_current_record(record: &RuntimeInstallRecord) -> Result<(), String> {
    publish_current_record_with(record, checkpoint::before_switch)
}

fn publish_current_record_with(
    record: &RuntimeInstallRecord,
    before_switch: impl FnOnce(&Path, Option<&RuntimeInstallRecord>, &RuntimeInstallRecord),
) -> Result<(), String> {
    // Serialize writers across the checkpoint. CLI readers only take
    // CLI_REFRESH, so they can still use the previous record during the copy.
    static PUBLICATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _writer = PUBLICATION.lock().unwrap_or_else(|e| e.into_inner());
    let previous = {
        let _guard = CLI_REFRESH.lock().unwrap_or_else(|e| e.into_inner());
        // The previous executable may already have been moved.
        read_json_file::<RuntimeInstallRecord>(&current_record_path())
    };
    before_switch(&runtime_root(), previous.as_ref(), record);
    let _guard = CLI_REFRESH.lock().unwrap_or_else(|e| e.into_inner());
    write_json_file(&current_record_path(), record)?;
    let _ = refresh_managed_cli(record);
    Ok(())
}

fn find_executable_in(dir: &Path, max_depth: u32) -> Option<PathBuf> {
    let names = runtime_binary_names();

    // Direct file check
    if dir.is_file() {
        if let Some(name) = dir.file_name().and_then(|n| n.to_str()) {
            if names.contains(&name.to_string()) {
                return Some(dir.to_path_buf());
            }
        }
        return None;
    }

    if !dir.is_dir() {
        return None;
    }

    // Check direct children and bin/ subdirectory
    for name in &names {
        let direct = dir.join(name);
        if direct.is_file() {
            return Some(direct);
        }
        let bin = dir.join("bin").join(name);
        if bin.is_file() {
            return Some(bin);
        }
    }

    if max_depth == 0 {
        return None;
    }

    // Recurse into subdirectories
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                if let Some(found) = find_executable_in(&entry.path(), max_depth - 1) {
                    return Some(found);
                }
            }
        }
    }

    None
}

fn infer_kernel_version_from_runtime_version(runtime_version: &str) -> String {
    if let Some(rest) = runtime_version.strip_prefix("dev-local-") {
        if let Some((kernel, _)) = rest.split_once('-') {
            if !kernel.is_empty() {
                return kernel.to_string();
            }
        }
    }
    if let Some((kernel, _)) = runtime_version.split_once("-cn") {
        if !kernel.is_empty() {
            return kernel.to_string();
        }
    }
    runtime_version.to_string()
}

fn infer_kernel_version_from_local_manifest(runtime_dir: &Path, runtime_version: &str) -> String {
    let manifest: Option<serde_json::Value> = read_json_file(&runtime_dir.join(MANIFEST_FILE));
    manifest
        .as_ref()
        .and_then(|value| {
            value
                .get("kernelVersion")
                .or_else(|| value.get("projectVersion"))
                .and_then(|v| v.as_str())
        })
        .map(ToString::to_string)
        .unwrap_or_else(|| infer_kernel_version_from_runtime_version(runtime_version))
}

fn read_legacy_current_record(path: &Path) -> Option<RuntimeInstallRecord> {
    let legacy: LegacyRuntimeInstallRecord = read_json_file(path)?;
    let runtime_dir = PathBuf::from(&legacy.path);
    let kernel_version = infer_kernel_version_from_local_manifest(&runtime_dir, &legacy.version);
    Some(RuntimeInstallRecord {
        schema_version: MANIFEST_SCHEMA_VERSION,
        runtime_version: legacy.version,
        kernel_version,
        runtime_flavor: if legacy.source == "local-source" {
            "cn-local".to_string()
        } else {
            "cn".to_string()
        },
        runtime_revision: 0,
        platform: legacy.platform,
        arch: legacy.arch,
        path: legacy.path,
        executable_path: legacy.executable_path,
        source: legacy.source,
        installed_at: legacy.installed_at,
        source_repo: legacy.upstream_repo,
        source_commit: legacy.upstream_commit,
        local_dirty_hash: legacy.local_dirty_hash,
        artifact_sha256: legacy.artifact_sha256,
        previous_runtime_version: legacy.previous_version,
    })
}

pub fn read_current_record() -> Option<RuntimeInstallRecord> {
    let path = current_record_path();
    let (record, migrated) = if let Some(record) = read_json_file::<RuntimeInstallRecord>(&path) {
        (record, false)
    } else {
        (read_legacy_current_record(&path)?, true)
    };
    if record.schema_version != MANIFEST_SCHEMA_VERSION {
        return None;
    }
    if record.platform != current_platform() || record.arch != current_arch() {
        return None;
    }
    if !Path::new(&record.executable_path).is_file() {
        return None;
    }
    if migrated {
        let _ = write_json_file(&path, &record);
    }
    Some(record)
}

// Identity supplies the build-time base URL and trust key. Runtime env
// overrides and the user-selected manifest retain their existing priority.
const BAKED_MANIFEST_CHANNEL: Option<&str> = option_env!("HERMES_RUNTIME_UPDATE_CHANNEL_DEFAULT");

/// Runtime manifest URL from the user-editable `update-config.json` layer.
/// Two forms, highest first:
///
/// 1. `runtimeManifestUrl` — fully-formed URL, used verbatim.
/// 2. `runtimeBaseUrl` + `channel` — constructed with the same
///    `${base}/${channel}-${platform}-${arch}.json` pattern as the env path.
///
/// Returns `None` when the config file is absent/unparsable or resolves to
/// neither URL — callers then fall through to the legacy env/baked cascade.
fn configured_manifest_url_from_update_config() -> Option<String> {
    let cfg = crate::update_config::load_optional()?;
    let runtime_manifest_url = cfg.runtime_manifest_url.trim().to_string();
    if !runtime_manifest_url.is_empty() {
        return Some(runtime_manifest_url);
    }
    let base = cfg.runtime_base_url.trim().to_string();
    if base.is_empty() {
        return None;
    }
    let channel = cfg.channel.trim().to_string();
    if channel.is_empty() {
        return None;
    }
    let base = if base.ends_with('/') {
        base.trim_end_matches('/').to_string()
    } else {
        base
    };
    Some(format!(
        "{}/{}-{}-{}.json",
        base,
        channel,
        current_platform(),
        current_arch()
    ))
}

pub(crate) fn configured_manifest_url() -> Option<String> {
    // 1. Fully-formed URL via runtime env (highest precedence)
    if let Ok(explicit) = std::env::var("HERMES_RUNTIME_UPDATE_MANIFEST_URL") {
        let trimmed = explicit.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }

    // 1b. User-editable `update-config.json` layer (new, unified flow):
    //     `runtimeManifestUrl` verbatim, or `runtimeBaseUrl`+`channel`
    //     constructed. Active only when the file exists and parses, so the
    //     legacy env cascade below keeps working untouched until a user
    //     actually writes a config.
    if let Some(url) = configured_manifest_url_from_update_config() {
        return Some(url);
    }

    // 2. Preserve legacy explicit overrides, then use the same fresh-install
    //    defaults as the software-update page, before a config file is saved.
    let defaults = crate::update_config::load().config;
    if !defaults.runtime_manifest_url.trim().is_empty() {
        return Some(defaults.runtime_manifest_url.trim().to_string());
    }
    let base = std::env::var("HERMES_RUNTIME_UPDATE_BASE_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(defaults.runtime_base_url);
    let base = base.trim();
    if base.is_empty() {
        return None;
    }
    let channel = std::env::var("HERMES_RUNTIME_UPDATE_CHANNEL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| BAKED_MANIFEST_CHANNEL.map(|s| s.to_string()))
        .unwrap_or(defaults.channel);
    // URL pattern: ${base}/${channel}-${platform}-${arch}.json
    // Flat (no path segments after base) so GitHub Releases hosting works
    // out of the box — Releases assets share a single directory per tag.
    // Static site hosting (Pages / Cloudflare) can still serve this by
    // arranging filenames the same way.
    let base = if base.ends_with('/') {
        base.trim_end_matches('/').to_string()
    } else {
        base.to_string()
    };
    Some(format!(
        "{}/{}-{}-{}.json",
        base,
        channel,
        current_platform(),
        current_arch()
    ))
}

/// A user-selected download source must never select its own signing key.
/// Only process environment overrides and the build identity are trusted.
pub(crate) fn configured_public_key() -> Option<String> {
    // Each override replaces the entire trust set. Missing files and invalid
    // overrides must never silently restore the built-in keys.
    let pem = if let Some(direct) = std::env::var_os("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM") {
        direct.into_string().ok()?
    } else if let Some(path) = std::env::var_os("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_FILE") {
        let path = Path::new(&path);
        if !path.is_file() {
            return None;
        }
        fs::read_to_string(path).ok()?
    } else {
        let app = crate::identity::APP_IDENTITY;
        format!(
            "{}\n{}",
            app.runtime_public_key_pem, app.runtime_legacy_public_key_pem
        )
    };
    let pem = pem.replace("\\n", "\n");
    (!pem.trim().is_empty()).then(|| pem.trim().to_owned())
}

/// Startup only needs the install decision. Full diagnostics also calculate
/// the executable SHA-256 for display; that digest is never an admission check.
pub(crate) fn updates_configured() -> bool {
    configured_manifest_url().is_some() && configured_public_key().is_some()
}

/// Get current runtime information.
pub fn get_runtime_info(last_error: Option<String>) -> RuntimeInfo {
    let current = read_current_record();
    let mode = if current.is_some() {
        "managed"
    } else {
        "managed-pending"
    };

    let manifest_url = configured_manifest_url();
    let executable_sha256 = current
        .as_ref()
        .and_then(|record| file_sha256(Path::new(&record.executable_path)));
    let source = current.as_ref().and_then(runtime_source_info);
    let control = crate::desktop_control::read();
    let lifecycle =
        crate::desktop_control::managed_runtime_lifecycle_state(current.is_some(), false);
    RuntimeInfo {
        mode: mode.to_string(),
        packaged: false, // Tauri's `is_packaged` equivalent checked at runtime
        platform: current_platform().to_string(),
        arch: current_arch().to_string(),
        current,
        runtime_root: runtime_root().to_string_lossy().to_string(),
        current_record_path: current_record_path_display(),
        versions_dir: versions_dir_display(),
        downloads_dir: downloads_dir_display(),
        gateway_runtime_dir: gateway_runtime_dir().to_string_lossy().to_string(),
        update_manifest_url: manifest_url.clone(),
        updates_configured: manifest_url.is_some() && configured_public_key().is_some(),
        executable_sha256,
        source,
        process: None,
        last_error,
        last_good: read_last_good_record(),
        bad_versions: read_bad_versions().versions,
        supervisor_paused: false,
        auto_restart_count: 0,
        last_exit_code: None,
        guide_state: control.guide_state.as_str().to_string(),
        managed_runtime_desired_state: control.managed_runtime_desired_state.as_str().to_string(),
        managed_runtime_lifecycle_state: lifecycle.to_string(),
    }
}

pub(crate) fn file_sha256(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(format!("{:x}", hasher.finalize()))
}

fn bundled_runtime_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Ok(override_path) = std::env::var("HERMES_DESKTOP_BUNDLED_RUNTIME_DIR") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }

    resource_dir.map(|dir| dir.join("bundled-runtime"))
}

fn bundled_dashboard_web_dist_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Ok(override_path) = std::env::var("HERMES_DESKTOP_DASHBOARD_WEB_DIST_DIR") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }

    resource_dir.map(|dir| {
        dir.join(DASHBOARD_RESOURCE_DIR)
            .join(DASHBOARD_WEB_DIST_DIR)
    })
}

fn bundled_skills_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let packaged = resource_dir.map(|dir| dir.join(BUNDLED_SKILLS_RESOURCE_DIR));
    let Some(source) = runtime_root_override("HERMES_DESKTOP_BUNDLED_SKILLS_DIR") else {
        return packaged;
    };
    // A misconfigured development override must not turn the entire resource
    // directory (or a symlink to the ledger bundle) into a Core skills source.
    let reserved = resource_dir.map(|dir| dir.join(CURATED_SKILLS_RESOURCE_DIR));
    for curated in [reserved, runtime_root_override(CURATED_SKILLS_OVERRIDE)]
        .into_iter()
        .flatten()
    {
        if let (Ok(core), Ok(bundle)) = (source.canonicalize(), curated.canonicalize()) {
            if core.starts_with(&bundle) || bundle.starts_with(&core) {
                log::warn!(
                    "Ignoring Core skills override overlapping curated skills: {}",
                    source.display()
                );
                return packaged;
            }
        }
    }
    Some(source)
}

/// Desktop ledger input only. Never sync this tree into the runtime's
/// _internal/skills: Core recursively seeds everything exported from there.
pub fn bundled_curated_skills_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let source = runtime_root_override(CURATED_SKILLS_OVERRIDE)
        .or_else(|| resource_dir.map(|dir| dir.join(CURATED_SKILLS_RESOURCE_DIR)))?;
    let manifest = source.join(MANIFEST_FILE);
    match fs::symlink_metadata(&manifest) {
        Ok(meta) if meta.is_file() => Some(source),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        _ => {
            log::warn!("Cannot use curated skills manifest {}", manifest.display());
            None
        }
    }
}

fn bundled_plugins_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Ok(override_path) = std::env::var("HERMES_DESKTOP_BUNDLED_PLUGINS_DIR") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }

    resource_dir.map(|dir| dir.join(BUNDLED_PLUGINS_RESOURCE_DIR))
}

fn runtime_dashboard_web_dist_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir
        .join("_internal")
        .join("hermes_cli")
        .join(DASHBOARD_WEB_DIST_DIR)
}

fn runtime_bundled_skills_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("_internal").join(BUNDLED_SKILLS_DIR)
}

/// The kernel's own plugin tree. Archives may contain a named PyInstaller
/// directory inside the version directory, and plugins frozen into the runtime
/// only exist in that directory's `_internal`. Syncing to (and exporting
/// `HERMES_BUNDLED_PLUGINS` from) any other place hides them from the kernel.
fn runtime_bundled_plugins_dir(runtime_dir: &Path) -> PathBuf {
    let payload = find_executable_in(runtime_dir, 2)
        .and_then(|executable| executable.parent().map(Path::to_path_buf))
        .filter(|dir| dir.join("_internal").is_dir())
        .unwrap_or_else(|| runtime_dir.to_path_buf());
    payload.join("_internal").join(BUNDLED_PLUGINS_DIR)
}

pub fn current_dashboard_web_dist_dir() -> Option<PathBuf> {
    let current = read_current_record()?;
    let dist = runtime_dashboard_web_dist_dir(Path::new(&current.path));
    if dist.join("index.html").is_file() {
        Some(dist)
    } else {
        None
    }
}

#[derive(Debug, Clone, Default)]
pub struct RuntimeResourceSyncResult {
    pub dashboard_web_dist: Option<PathBuf>,
    pub bundled_skills: Option<PathBuf>,
    pub bundled_plugins: Option<PathBuf>,
}

pub fn sync_runtime_resources_if_available(
    resource_dir: Option<&Path>,
) -> Result<RuntimeResourceSyncResult, String> {
    let Some(current) = read_current_record() else {
        return Ok(RuntimeResourceSyncResult::default());
    };

    // Bootstrap calls this again after bundled installation. If the bundled
    // runtime is quarantined while a healthy fallback version is active, keep
    // that fallback tree's resources intact instead of mixing in quarantined
    // bundled resources.
    if current.source != "local-source" {
        if let Some(manifest) = bundled_runtime_dir(resource_dir)
            .and_then(|dir| read_json_file::<RuntimeUpdateManifest>(&bundled_manifest_path(&dir)))
        {
            if bundled_runtime_would_downgrade(&current, &manifest) {
                return Ok(RuntimeResourceSyncResult::default());
            }
        }
    }

    sync_available_runtime_resources_from_resource(resource_dir, Path::new(&current.path))
}

pub fn current_bundled_skills_dir() -> Option<PathBuf> {
    let current = read_current_record()?;
    let dir = runtime_bundled_skills_dir(Path::new(&current.path));
    if contains_skill_markdown(&dir) {
        Some(dir)
    } else {
        None
    }
}

pub fn current_bundled_plugins_dir() -> Option<PathBuf> {
    let current = read_current_record()?;
    let dir = runtime_bundled_plugins_dir(Path::new(&current.path));
    if validate_bundled_plugins_tree(&dir).is_ok() {
        Some(dir)
    } else {
        None
    }
}

// --- Bundled Node.js runtime + prebuilt Ink TUI (P-032) -------------------
// release-runtime.yml stages a full Node LTS dist and the prebuilt TUI into
// the runtime payload. Layout (relative to the installed runtime root, i.e.
// the install record `path`):
//   POSIX:   node/bin/{node,npm,npx} + node/lib/node_modules/npm
//   Windows: node/{node.exe,npm.cmd,npx.cmd} + node/node_modules/npm
//   TUI:     tui/dist/entry.js
fn runtime_node_bin_dir(runtime_dir: &Path) -> PathBuf {
    let node = runtime_dir.join("node");
    if cfg!(target_os = "windows") {
        node
    } else {
        node.join("bin")
    }
}

fn runtime_node_binary(runtime_dir: &Path) -> PathBuf {
    let bin = runtime_node_bin_dir(runtime_dir);
    if cfg!(target_os = "windows") {
        bin.join("node.exe")
    } else {
        bin.join("node")
    }
}

fn runtime_tui_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("tui")
}

fn node_bin_dir_if_present(runtime_dir: &Path) -> Option<PathBuf> {
    runtime_node_binary(runtime_dir)
        .is_file()
        .then(|| runtime_node_bin_dir(runtime_dir))
}

fn node_binary_if_present(runtime_dir: &Path) -> Option<PathBuf> {
    let node = runtime_node_binary(runtime_dir);
    node.is_file().then_some(node)
}

fn tui_dir_if_present(runtime_dir: &Path) -> Option<PathBuf> {
    let tui = runtime_tui_dir(runtime_dir);
    tui.join("dist").join("entry.js").is_file().then_some(tui)
}

fn node_override_if_present(raw: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let node = PathBuf::from(raw?);
    node.is_file().then_some(node)
}

fn tui_override_if_present(raw: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let tui = PathBuf::from(raw?);
    tui.join("dist").join("entry.js").is_file().then_some(tui)
}

fn installed_payload_resource(
    record: &RuntimeInstallRecord,
    find: fn(&Path) -> Option<PathBuf>,
) -> Option<PathBuf> {
    // Archives may contain a named PyInstaller directory inside the version
    // directory. Node and the TUI remain beside that directory's executable.
    find(Path::new(&record.path)).or_else(|| find(Path::new(&record.executable_path).parent()?))
}

/// Directory holding the bundled `node`/`npm`/`npx`, when the current managed
/// runtime ships one. Prepend to a spawned child's PATH so `shutil.which`
/// (TUI launch, node-based MCP servers, playwright, `npx tsc`) resolves them
/// without a host Node install. See FORK_NOTES P-032.
pub fn current_node_bin_dir() -> Option<PathBuf> {
    if let Some(node) = node_override_if_present(std::env::var_os("HERMES_DESKTOP_NODE_BINARY")) {
        return node.parent().map(Path::to_path_buf);
    }
    installed_payload_resource(&read_current_record()?, node_bin_dir_if_present)
}

/// Absolute path to the bundled `node` executable, for the `HERMES_NODE` env
/// var the frozen runtime prefers when launching the Ink TUI (P-032).
pub fn current_node_binary() -> Option<PathBuf> {
    if let Some(node) = node_override_if_present(std::env::var_os("HERMES_DESKTOP_NODE_BINARY")) {
        return Some(node);
    }
    installed_payload_resource(&read_current_record()?, node_binary_if_present)
}

/// Directory holding the prebuilt Ink TUI bundle (`tui/dist/entry.js`), for
/// `HERMES_TUI_DIR` so the frozen runtime launches /chat without a ui-tui/
/// source checkout (P-032).
pub fn current_tui_dir() -> Option<PathBuf> {
    if let Some(tui) = tui_override_if_present(std::env::var_os("HERMES_DESKTOP_TUI_DIR")) {
        return Some(tui);
    }
    installed_payload_resource(&read_current_record()?, tui_dir_if_present)
}

/// Prepend the bundled node `bin/` dir (when present) to `base`, so a spawned
/// child resolves the runtime's `node`/`npm`/`npx` via PATH — for the Ink TUI,
/// node-based MCP stdio servers, playwright, and `npx tsc`. Returns `base`
/// unchanged when no bundled node is installed. See FORK_NOTES P-032.
/// Directory holding the `hermes` launcher (`hermes` / `hermes.cmd`) that
/// always points at the active managed runtime. Refreshed by
/// `current_runtime_with_cli()` before each managed gateway launch.
pub fn desktop_cli_dir() -> PathBuf {
    runtime_root().join("desktop-bin")
}

/// Put `desktop-bin` first on a spawned child's PATH, so `hermes` typed by the
/// Agent in its terminal tool runs the desktop's own runtime against the
/// desktop's HERMES_HOME — not some other install that happens to be on the
/// login PATH (e.g. `~/.local/bin/hermes` from the official installer, which
/// reads and writes `~/.hermes`). Found by the agent self-audit: the skill told
/// it to `hermes config set ...` and the change landed in the wrong home.
pub fn prepend_desktop_cli_to_path(base: std::ffi::OsString) -> std::ffi::OsString {
    prepend_dir_to_path(&desktop_cli_dir(), base)
}

/// Prepend `dir` (when it exists) and drop later duplicates of it.
pub(crate) fn prepend_dir_to_path(dir: &Path, base: std::ffi::OsString) -> std::ffi::OsString {
    if !dir.is_dir() {
        return base;
    }
    let mut dirs = vec![dir.to_path_buf()];
    dirs.extend(std::env::split_paths(&base).filter(|p| p.as_path() != dir));
    std::env::join_paths(dirs).unwrap_or(base)
}

pub fn prepend_bundled_node_to_path(base: std::ffi::OsString) -> std::ffi::OsString {
    let Some(node_bin) = current_node_bin_dir() else {
        return base;
    };
    let mut dirs = vec![node_bin];
    dirs.extend(std::env::split_paths(&base));
    std::env::join_paths(dirs).unwrap_or(base)
}

fn resource_error(error: impl std::fmt::Display) -> String {
    logged_error("无法同步内置资源", error)
}

fn sync_dashboard_web_dist_from_resource(
    resource_dir: Option<&Path>,
    runtime_dir: &Path,
) -> Result<Option<PathBuf>, String> {
    let source = bundled_dashboard_web_dist_dir(resource_dir)
        .ok_or_else(|| "找不到随附的控制台资源目录".to_string())?;
    if !source.join("index.html").is_file() {
        return Err(format!("控制台资源缺少首页文件：{}", source.display()));
    }

    let target = runtime_dashboard_web_dist_dir(runtime_dir);
    if target.exists() {
        fs::remove_dir_all(&target).map_err(resource_error)?;
    }
    copy_dir_all(&source, &target)?;
    Ok(Some(target))
}

fn sync_bundled_skills_from_resource(
    resource_dir: Option<&Path>,
    runtime_dir: &Path,
) -> Result<Option<PathBuf>, String> {
    let source =
        bundled_skills_dir(resource_dir).ok_or_else(|| "找不到内置技能目录".to_string())?;
    if !contains_skill_markdown(&source) {
        return Err(format!("内置技能缺少 SKILL.md 文件：{}", source.display()));
    }

    let target = runtime_bundled_skills_dir(runtime_dir);
    if target.exists() {
        fs::remove_dir_all(&target).map_err(resource_error)?;
    }
    copy_dir_all(&source, &target)?;
    Ok(Some(target))
}

fn sync_bundled_plugins_from_resource(
    resource_dir: Option<&Path>,
    runtime_dir: &Path,
) -> Result<Option<PathBuf>, String> {
    let source =
        bundled_plugins_dir(resource_dir).ok_or_else(|| "找不到内置插件目录".to_string())?;
    validate_bundled_plugins_tree(&source)?;

    let target = runtime_bundled_plugins_dir(runtime_dir);
    if target.exists() {
        remove_replaced_plugins(&source, &target)?;
    }
    copy_dir_except(&source, &target, Some(STAGED_USER_PLUGINS))?;
    // An incomplete optional payload must not invalidate the core runtime.
    let extra = source.join(STAGED_USER_PLUGINS);
    let dest = target.join(STAGED_USER_PLUGINS);
    if staged_plugins::plain_dir(&extra)
        && dest
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    {
        if let Err(err) = copy_dir_all(&extra, &dest) {
            log::warn!("Could not stage optional user plugins: {err}");
            let _ = fs::remove_dir_all(dest);
        }
    }
    Ok(Some(target))
}

// The installer is independent of the online runtime revision. This path
// belongs to the running app, including policy launches without an AppHandle.
static PLUGIN_RESOURCES: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub(crate) fn register_plugin_resources(resources: &Path) {
    let _ = PLUGIN_RESOURCES.set(resources.to_path_buf());
}

fn user_plugin_source(
    resources: Option<&Path>,
    env: &super::managed_env::LaunchEnv,
) -> Option<PathBuf> {
    // An app with no extra wheels must never revive a stale runtime payload.
    let bundled = resources
        .map(|dir| dir.join(BUNDLED_PLUGINS_RESOURCE_DIR))
        .or_else(|| {
            env.entries
                .iter()
                .find(|(key, _)| *key == "HERMES_BUNDLED_PLUGINS")?
                .1
                .clone()
        })?;
    let staged = bundled.join(STAGED_USER_PLUGINS);
    staged.join(MANIFEST_FILE).is_file().then_some(staged)
}

/// A multiplexer scans secondary homes while starting, before Desktop
/// commits the target profile. The sticky selection may still be the old one.
pub(super) async fn prepare_user_plugins(
    record: &RuntimeInstallRecord,
    base: &Path,
    env: &super::managed_env::LaunchEnv,
) {
    if let Some(source) = user_plugin_source(PLUGIN_RESOURCES.get().map(PathBuf::as_path), env) {
        prepare_plugin_homes(record, base, env, &source, None, None).await;
    }
}

/// Only reconfirmed managed owners can receive a refresh. A profile switch
/// and a restore supply the exact home, whereas reattachment covers all homes.
pub(super) async fn prepare_attached_plugins(
    meta: &super::managed_gateway::ManagedGatewayMeta,
    env: &super::managed_env::LaunchEnv,
    home: Option<&Path>,
) {
    let Some(source) = user_plugin_source(PLUGIN_RESOURCES.get().map(PathBuf::as_path), env) else {
        return;
    };
    if meta.policy != env.policy
        || meta.gateway_home != env.policy.gateway_home()
        || super::managed_gateway::ensure_not_global_cli_home(&meta.gateway_home).is_err()
    {
        return;
    }
    if let Some(record) = read_current_record() {
        prepare_plugin_homes(&record, &meta.gateway_home, env, &source, home, Some(meta)).await;
    }
}

pub(crate) async fn prepare_live_profile(
    meta: &super::managed_gateway::ManagedGatewayMeta,
    home: &Path,
) {
    if let Some(root) = PLUGIN_RESOURCES.get() {
        if !root
            .join(BUNDLED_PLUGINS_RESOURCE_DIR)
            .join(STAGED_USER_PLUGINS)
            .join(MANIFEST_FILE)
            .is_file()
        {
            return;
        }
    }
    if let Ok(env) = super::managed_env::LaunchEnv::acquire() {
        prepare_attached_plugins(meta, &env, Some(home)).await;
    }
}

async fn prepare_plugin_homes(
    record: &RuntimeInstallRecord,
    base: &Path,
    env: &super::managed_env::LaunchEnv,
    staged: &Path,
    target: Option<&Path>,
    live: Option<&super::managed_gateway::ManagedGatewayMeta>,
) {
    use futures_util::StreamExt;

    if !staged_plugins::plain_dir(base) {
        return;
    }
    let profiles = base.join("profiles");
    let mut homes = vec![target.unwrap_or(base).to_owned()];
    if target.is_none() && env.policy.isolated().is_none() && staged_plugins::plain_dir(&profiles) {
        if let Ok(entries) = fs::read_dir(&profiles) {
            homes.extend(entries.flatten().map(|e| e.path()));
        }
    }
    futures_util::stream::iter(homes)
        .for_each_concurrent(4, |home| {
            let profiles = &profiles;
            async move {
                let named = home != base;
                if (named && (env.policy.isolated().is_some() || home.parent() != Some(profiles)))
                    || !crate::environment::live_managed_home(&home, named)
                    || env.validate().is_err()
                {
                    return;
                }
                staged_plugins::prepare(
                    record,
                    &home,
                    staged,
                    &env.entries,
                    Duration::from_secs(15),
                    live,
                )
                .await;
            }
        })
        .await;
}

/// Clear `target` for a fresh copy of `source`, but keep plugins that only the
/// runtime ships. Since Core 0.23 the Feishu, WeCom, WeChat… adapters and the
/// external memory providers are added while the runtime is frozen and are not
/// in the Core `plugins/` tree this resource is staged from; wiping the whole
/// directory would remove them from the desktop.
fn remove_replaced_plugins(source: &Path, target: &Path) -> Result<(), String> {
    for entry in fs::read_dir(target).map_err(resource_error)? {
        let entry = entry.map_err(resource_error)?;
        let path = entry.path();
        if entry.file_name() == STAGED_USER_PLUGINS {
            // Do not merge into a locked or linked remnant, and never let
            // its cleanup break publication of unrelated Core plugins.
            let removal = if staged_plugins::plain_dir(&path) {
                dir_ops::remove_dir_all(&path)
            } else {
                fs::remove_file(&path)
            };
            if let Err(err) = removal {
                log::warn!("Could not clean optional plugin resources: {err}");
            }
            continue;
        }
        if !entry.file_type().map_err(resource_error)?.is_dir() {
            fs::remove_file(&path).map_err(resource_error)?;
            continue;
        }
        let replacement = source.join(entry.file_name());
        if replacement.is_dir() {
            remove_replaced_plugins(&replacement, &path)?;
        } else if !contains_plugin_manifest(&path) {
            fs::remove_dir_all(&path).map_err(resource_error)?;
        }
    }
    Ok(())
}

fn sync_runtime_resources_from_resource(
    resource_dir: Option<&Path>,
    runtime_dir: &Path,
) -> Result<(), String> {
    sync_dashboard_web_dist_from_resource(resource_dir, runtime_dir)?;
    sync_bundled_skills_from_resource(resource_dir, runtime_dir)?;
    if let Some(source) = bundled_plugins_dir(resource_dir) {
        if contains_plugin_manifest(&source) {
            sync_bundled_plugins_from_resource(resource_dir, runtime_dir)?;
        }
    }
    Ok(())
}

fn sync_available_runtime_resources_from_resource(
    resource_dir: Option<&Path>,
    runtime_dir: &Path,
) -> Result<RuntimeResourceSyncResult, String> {
    let mut result = RuntimeResourceSyncResult::default();

    if let Some(source) = bundled_dashboard_web_dist_dir(resource_dir) {
        if source.join("index.html").is_file() {
            result.dashboard_web_dist =
                sync_dashboard_web_dist_from_resource(resource_dir, runtime_dir)?;
        }
    }

    if let Some(source) = bundled_skills_dir(resource_dir) {
        if contains_skill_markdown(&source) {
            result.bundled_skills = sync_bundled_skills_from_resource(resource_dir, runtime_dir)?;
        }
    }

    if let Some(source) = bundled_plugins_dir(resource_dir) {
        if contains_plugin_manifest(&source) {
            result.bundled_plugins = sync_bundled_plugins_from_resource(resource_dir, runtime_dir)?;
        }
    }

    Ok(result)
}

fn bundled_manifest_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(format!(
        "{}-{}-{}.json",
        DEFAULT_CHANNEL,
        current_platform(),
        current_arch()
    ))
}

fn bundled_artifact_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(format!(
        "{}-{}-{}.zip",
        RUNTIME_BASENAME,
        current_platform(),
        current_arch()
    ))
}

fn bundled_expanded_runtime_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(format!(
        "{}-{}-{}",
        RUNTIME_BASENAME,
        current_platform(),
        current_arch()
    ))
}

pub fn bundled_runtime_available(resource_dir: Option<&Path>) -> bool {
    let Some(runtime_dir) = bundled_runtime_dir(resource_dir) else {
        return false;
    };
    bundled_manifest_path(&runtime_dir).is_file()
        && (bundled_artifact_path(&runtime_dir).is_file()
            || bundled_expanded_runtime_dir(&runtime_dir).is_dir())
}

fn validate_manifest_for_current_platform(
    manifest: &RuntimeUpdateManifest,
) -> Result<String, String> {
    if manifest.schema_version != MANIFEST_SCHEMA_VERSION {
        return Err(format!(
            "内核更新清单格式不兼容，收到版本 {}，需要版本 {}",
            manifest.schema_version, MANIFEST_SCHEMA_VERSION
        ));
    }
    if manifest.platform != current_platform() || manifest.arch != current_arch() {
        return Err(format!(
            "内核更新包与当前平台不兼容，适用于 {}-{}，当前为 {}-{}",
            manifest.platform,
            manifest.arch,
            current_platform(),
            current_arch()
        ));
    }
    safe_version_segment(&manifest.runtime_version)
}

fn validate_manifest_for_desktop_compatibility(
    manifest: &RuntimeUpdateManifest,
) -> Result<(), String> {
    validate_manifest_for_shell(env!("CARGO_PKG_VERSION"), manifest)
}

fn validate_manifest_for_shell(
    desktop_version: &str,
    manifest: &RuntimeUpdateManifest,
) -> Result<(), String> {
    let matrix = crate::version_compatibility::CompatibilityMatrix::parse_embedded()?;
    matrix.check(desktop_version, &manifest.kernel_version)?;
    matrix.check(desktop_version, &manifest.runtime_version)?;
    let rule = matrix
        .rule_for_desktop(desktop_version)
        .ok_or_else(|| format!("缺少桌面端 {desktop_version} 的内核兼容信息"))?;
    if !rule.runtime_manifest_schemas.is_empty()
        && !rule
            .runtime_manifest_schemas
            .contains(&manifest.schema_version)
    {
        return Err(format!(
            "桌面端 {} 与内核更新清单格式 {} 不兼容",
            desktop_version, manifest.schema_version
        ));
    }
    Ok(())
}

/// Whether the currently installed runtime should be preserved rather than
/// converging to the desktop installer's bundled runtime.
///
/// Lockstep rule (H318): the bundled runtime shipped inside the desktop
/// installer is the single authoritative runtime. Higher standalone revision
/// numbers no longer block converging back to the bundled runtime. Only two
/// exceptions preserve an existing runtime:
/// 1. Development `local-source` runtime when preservation is enabled.
/// 2. Fault-recovery quarantine: the bundled runtime version is quarantined
///    while the currently installed runtime exists on disk and is healthy.
fn bundled_runtime_would_downgrade(
    current: &RuntimeInstallRecord,
    bundled: &RuntimeUpdateManifest,
) -> bool {
    if current.source == "local-source" {
        return preserve_local_source_runtime();
    }
    Path::new(&current.executable_path).is_file()
        && !is_version_quarantined(&current.runtime_version)
        && is_version_quarantined(&bundled.runtime_version)
}

fn runtime_matches_bundled(
    current: &RuntimeInstallRecord,
    bundled: &RuntimeUpdateManifest,
) -> bool {
    current.runtime_version == bundled.runtime_version
        && current.source == "bundled"
        && current
            .artifact_sha256
            .as_deref()
            .is_some_and(|hash| hash.eq_ignore_ascii_case(&bundled.sha256))
        && Path::new(&current.executable_path).is_file()
}

fn runtime_source_info(record: &RuntimeInstallRecord) -> Option<RuntimeSourceInfo> {
    let repo = record.source_repo.as_ref()?;
    let repo_path = Path::new(repo);
    if !repo_path.exists() {
        return Some(RuntimeSourceInfo {
            repo: repo.clone(),
            head_commit: None,
            head_short_commit: None,
            dirty: None,
            recent_commits: vec![],
        });
    }

    let head_commit = git_capture(repo_path, &["rev-parse", "HEAD"]);
    let head_short_commit = git_capture(repo_path, &["rev-parse", "--short=12", "HEAD"]);
    let dirty =
        git_capture(repo_path, &["status", "--porcelain=v1"]).map(|out| !out.trim().is_empty());
    let recent_commits = git_recent_commits(repo_path);

    Some(RuntimeSourceInfo {
        repo: repo.clone(),
        head_commit,
        head_short_commit,
        dirty,
        recent_commits,
    })
}

fn git_capture(repo: &Path, args: &[&str]) -> Option<String> {
    let output = StdCommand::new("git")
        .hide_console_window()
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    Some(text.trim().to_string()).filter(|s| !s.is_empty())
}

fn git_recent_commits(repo: &Path) -> Vec<RuntimeSourceCommit> {
    let Some(out) = git_capture(
        repo,
        &[
            "log",
            "-n",
            "5",
            "--pretty=format:%H%x1f%h%x1f%an%x1f%ad%x1f%s",
            "--date=iso-strict",
        ],
    ) else {
        return vec![];
    };

    out.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() != 5 {
                return None;
            }
            Some(RuntimeSourceCommit {
                hash: parts[0].to_string(),
                short_hash: parts[1].to_string(),
                author: parts[2].to_string(),
                date: parts[3].to_string(),
                subject: parts[4].to_string(),
            })
        })
        .collect()
}

/// Check for a runtime update by fetching the remote manifest.
pub async fn check_runtime_update() -> RuntimeUpdateCheckResult {
    let url = match configured_manifest_url() {
        Some(u) => u,
        None => {
            return RuntimeUpdateCheckResult {
                ok: false,
                update_available: false,
                current_runtime_version: None,
                manifest: None,
                error: Some("尚未配置内置内核更新清单地址".to_string()),
            };
        }
    };

    let pool = match crate::network_proxy::current() {
        Ok(pool) => pool,
        Err(code) => {
            return RuntimeUpdateCheckResult {
                ok: false,
                update_available: false,
                current_runtime_version: None,
                manifest: None,
                error: Some(crate::network_proxy::describe_error(code).into()),
            }
        }
    };
    match pool
        .clients
        .runtime
        .get(&url)
        .header("X-Hermes-Desktop-Version", env!("CARGO_PKG_VERSION"))
        .header(reqwest::header::ACCEPT, "application/json")
        .timeout(RUNTIME_MANIFEST_HTTP_TIMEOUT)
        .send()
        .await
    {
        Ok(res) if res.status() == reqwest::StatusCode::NO_CONTENT => RuntimeUpdateCheckResult {
            ok: true,
            update_available: false,
            current_runtime_version: read_current_record().map(|r| r.runtime_version),
            manifest: None,
            error: None,
        },
        Ok(res) if res.status().is_success() => match res.json::<RuntimeUpdateManifest>().await {
            Ok(manifest) => {
                if manifest.schema_version != MANIFEST_SCHEMA_VERSION {
                    return RuntimeUpdateCheckResult {
                        ok: false,
                        update_available: false,
                        current_runtime_version: None,
                        manifest: None,
                        error: Some(format!(
                            "内核更新清单格式不兼容，收到版本 {}，需要版本 {}",
                            manifest.schema_version, MANIFEST_SCHEMA_VERSION
                        )),
                    };
                }
                if manifest.platform != current_platform() || manifest.arch != current_arch() {
                    return RuntimeUpdateCheckResult {
                        ok: false,
                        update_available: false,
                        current_runtime_version: None,
                        manifest: None,
                        error: Some(format!(
                            "内核更新包与当前平台不兼容，适用于 {}-{}，当前为 {}-{}",
                            manifest.platform,
                            manifest.arch,
                            current_platform(),
                            current_arch()
                        )),
                    };
                }
                if let Err(error) = validate_manifest_for_desktop_compatibility(&manifest)
                    .and_then(|_| verify_signature(&manifest))
                    .and_then(|_| {
                        super::managed_gateway::check_release(&manifest.runtime_version)
                            .map_err(|e| e.to_string())
                    })
                {
                    return RuntimeUpdateCheckResult {
                        ok: false,
                        update_available: false,
                        current_runtime_version: None,
                        manifest: None,
                        error: Some(error),
                    };
                }
                let current = read_current_record();
                let update_available = runtime_candidate_is_newer(&manifest);
                RuntimeUpdateCheckResult {
                    ok: true,
                    update_available,
                    current_runtime_version: current.map(|c| c.runtime_version),
                    manifest: Some(manifest),
                    error: None,
                }
            }
            Err(e) => RuntimeUpdateCheckResult {
                ok: false,
                update_available: false,
                current_runtime_version: None,
                manifest: None,
                error: Some(logged_error(
                    "无法解析内核更新清单，请稍后重试",
                    e.without_url(),
                )),
            },
        },
        Ok(res) => RuntimeUpdateCheckResult {
            ok: false,
            update_available: false,
            current_runtime_version: None,
            manifest: None,
            error: Some(format!(
                "获取内核更新清单失败（HTTP {}）",
                res.status().as_u16()
            )),
        },
        Err(e) => RuntimeUpdateCheckResult {
            ok: false,
            update_available: false,
            current_runtime_version: None,
            manifest: None,
            error: Some(logged_error(
                "获取内核更新清单失败，请检查网络或代理设置",
                e.without_url(),
            )),
        },
    }
}

#[cfg(test)]
fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    format!("{:x}", hasher.finalize())
}

fn signature_payload(manifest: &RuntimeUpdateManifest) -> Vec<u8> {
    format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        manifest.schema_version,
        manifest.channel,
        manifest.runtime_version,
        manifest.kernel_version,
        manifest.runtime_flavor,
        manifest.runtime_revision,
        manifest.platform,
        manifest.arch,
        manifest.artifact_url,
        manifest.sha256,
        manifest.source_repo,
        manifest.source_commit,
    )
    .into_bytes()
}

fn verify_signature(manifest: &RuntimeUpdateManifest) -> Result<(), String> {
    let public_key_pem = configured_public_key().ok_or("尚未配置内置内核更新公钥")?;
    verify_signature_with_key(manifest, &public_key_pem)
}

/// UI and remote configuration have their own single-key trust domains.
pub(crate) fn verify_payload_signature(
    payload: &[u8],
    signature_b64: &str,
    public_key_pem: &str,
) -> Result<(), String> {
    verify_payload_with_keys(payload, signature_b64, std::iter::once(public_key_pem))
}

fn verify_payload_with_keys<'a>(
    payload: &[u8],
    signature_b64: &str,
    pems: impl Iterator<Item = &'a str>,
) -> Result<(), String> {
    use base64::Engine;
    use ed25519_dalek::pkcs8::DecodePublicKey;
    use ed25519_dalek::{Signature, VerifyingKey};

    // Parse the entire set first so malformed trailing blocks cannot be ignored.
    let keys = pems
        .map(|pem| {
            let pem = pem.trim();
            if !pem.starts_with("-----BEGIN PUBLIC KEY-----") {
                return Err("更新签名公钥格式无效".to_string());
            }
            VerifyingKey::from_public_key_pem(pem)
                .map_err(|e| logged_error("更新签名公钥格式无效", e))
        })
        .collect::<Result<Vec<_>, _>>()?;

    let sig_bytes = base64::engine::general_purpose::STANDARD
        .decode(signature_b64)
        .map_err(|e| logged_error("更新签名编码无效", e))?;

    let signature =
        Signature::from_slice(&sig_bytes).map_err(|e| logged_error("更新签名格式无效", e))?;

    if keys
        .iter()
        .any(|key| key.verify_strict(payload, &signature).is_ok())
    {
        Ok(())
    } else {
        Err("更新包签名校验失败".to_string())
    }
}

fn verify_signature_with_key(
    manifest: &RuntimeUpdateManifest,
    public_key_pem: &str,
) -> Result<(), String> {
    verify_payload_with_keys(
        &signature_payload(manifest),
        &manifest.signature,
        public_key_pem
            .trim()
            .split_inclusive("-----END PUBLIC KEY-----"),
    )
}

pub(crate) fn safe_version_segment(version: &str) -> Result<String, String> {
    const MAX_VERSION_SEGMENT_LEN: usize = 120;

    if version.is_empty() {
        return Err("版本号不能为空".to_string());
    }
    if version == "." || version == ".." {
        return Err("版本号不能包含路径".to_owned());
    }
    if version.len() > MAX_VERSION_SEGMENT_LEN {
        return Err(format!("版本号不能超过 {MAX_VERSION_SEGMENT_LEN} 字节"));
    }
    if !version
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
    {
        return Err("版本号只能包含英文字母、数字、点、下划线、加号和连字符".to_string());
    }

    Ok(version.to_string())
}

fn ensure_managed_subdir(path: &Path, label: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(path)
        .map_err(|error| logged_error(&format!("无法创建内核{label}目录"), error))?;
    let canonical_root = runtime_root()
        .canonicalize()
        .map_err(|error| logged_error("无法检查内核目录", error))?;
    let canonical_path = path
        .canonicalize()
        .map_err(|error| logged_error(&format!("无法检查内核{label}目录"), error))?;
    if canonical_path == canonical_root || !canonical_path.starts_with(&canonical_root) {
        return Err(format!(
            "{label}目录超出内核目录范围：{}",
            canonical_path.display()
        ));
    }
    Ok(canonical_path)
}

fn prepare_runtime_cache_target(target: &Path) -> Result<(), String> {
    ensure_managed_subdir(&downloads_root(), "下载")?;
    match fs::symlink_metadata(target) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(format!(
            "内核缓存文件是符号链接，无法覆盖：{}",
            target.display()
        )),
        Ok(metadata) if !metadata.is_file() => {
            Err(format!("内核缓存路径未指向普通文件：{}", target.display()))
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(logged_error("无法检查内核缓存文件", error)),
    }
}

fn validate_runtime_target(target: &Path) -> Result<(), String> {
    let metadata = match fs::symlink_metadata(target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(logged_error("无法检查内核目录", error));
        }
    };
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "内核目录是符号链接，无法替换：{}",
            target.display()
        ));
    }
    if !metadata.is_dir() {
        return Err(format!("内核安装路径未指向目录：{}", target.display()));
    }

    let versions = ensure_managed_subdir(&versions_root(), "版本")?;
    let canonical_target = target
        .canonicalize()
        .map_err(|error| logged_error("无法检查内核目录", error))?;
    if canonical_target == versions || !canonical_target.starts_with(&versions) {
        return Err(format!(
            "无法删除内核版本目录以外的文件：{}",
            canonical_target.display()
        ));
    }

    Ok(())
}

async fn wait_for_smoke_child(
    mut child: tokio::process::Child,
    timeout: Duration,
) -> Result<(), String> {
    match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => Err(match status.code() {
            Some(code) => format!("内置内核启动验证失败（退出码 {code}）"),
            None => "内置内核启动验证失败，进程被信号终止".into(),
        }),
        Ok(Err(e)) => Err(logged_error("无法获取内置内核启动验证结果", e)),
        Err(_) => {
            let _ = child.kill().await;
            Err(format!("内置内核启动验证超时（{} 秒）", timeout.as_secs()))
        }
    }
}

async fn smoke_check_runtime(executable_path: &Path) -> Result<(), String> {
    smoke_output::clear_last_failure();
    // Even `--help` makes the kernel seed its data directory and migrate an existing
    // config.yaml. Give this run a disposable one: without HERMES_HOME it would be the
    // official install's (~/.hermes, %LOCALAPPDATA%\hermes), and the desktop's own must
    // not be migrated by a runtime that has not passed this check yet.
    let smoke_home = create_runtime_staging_dir()?;
    let workdir = executable_path.parent().unwrap_or_else(|| Path::new("."));
    let executable_display = executable_path.display().to_string();
    let workdir_display = workdir.display().to_string();
    let cwd_display = std::env::current_dir()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|e| format!("<unavailable: {}>", e));
    let size = fs::metadata(executable_path)
        .map(|metadata| metadata.len().to_string())
        .unwrap_or_else(|e| format!("<unavailable: {}>", e));

    let mut attempt = 0;
    let child = loop {
        match Command::new(executable_path)
            .hide_console_window()
            .current_dir(workdir)
            .args(["gateway", "--help"])
            .env("HERMES_HOME", smoke_home.path())
            .envs(super::managed_env::policy_env())
            .env("HERMES_DISABLE_LAZY_INSTALLS", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(child) => break child,
            Err(e) if is_text_file_busy(&e) && attempt < SMOKE_SPAWN_RETRIES => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(50 * u64::from(attempt))).await;
            }
            Err(e) => {
                let hint = if cfg!(windows) {
                    windows_smoke_policy_hint(e.raw_os_error())
                } else {
                    ""
                };
                log::warn!(
                    "Smoke check spawn failed for {} (exists={}, file_size={}, cwd={}, workdir={}): {}",
                    executable_display,
                    executable_path.is_file(),
                    size,
                    cwd_display,
                    workdir_display,
                    e
                );
                return Err(if hint.is_empty() {
                    "无法启动内置内核进行验证，请检查文件和运行权限".into()
                } else {
                    format!(
                        "{hint}文件：{executable_display}，错误码：{}",
                        e.raw_os_error().unwrap_or_default()
                    )
                });
            }
        }
    };

    smoke_output::wait(child, smoke_timeout()).await
}

fn windows_smoke_policy_hint(code: Option<i32>) -> &'static str {
    match code {
        Some(786 | 1260) => "Windows 软件限制策略已阻止内置内核运行。请将以下文件路径和错误码交给管理员，核对 SRP 或 AppLocker 规则，并按需批准该内核。\n",
        _ => "",
    }
}

/// True when the spawn error is ETXTBSY ("Text file busy"), which can briefly
/// occur right after writing/extracting an executable. Unix-only; the kind has
/// no Windows equivalent here.
fn is_text_file_busy(e: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        e.raw_os_error() == Some(libc::ETXTBSY)
    }
    #[cfg(not(unix))]
    {
        let _ = e;
        false
    }
}

fn install_record_from_manifest(
    resolved: &RuntimeUpdateManifest,
    target: &Path,
    target_executable: &Path,
    source: &str,
    previous: Option<&RuntimeInstallRecord>,
) -> RuntimeInstallRecord {
    RuntimeInstallRecord {
        schema_version: MANIFEST_SCHEMA_VERSION,
        runtime_version: resolved.runtime_version.clone(),
        kernel_version: resolved.kernel_version.clone(),
        runtime_flavor: resolved.runtime_flavor.clone(),
        runtime_revision: resolved.runtime_revision,
        platform: current_platform().to_string(),
        arch: current_arch().to_string(),
        path: target.to_string_lossy().to_string(),
        executable_path: target_executable.to_string_lossy().to_string(),
        source: source.to_string(),
        installed_at: chrono_now(),
        source_repo: Some(resolved.source_repo.clone()),
        source_commit: Some(resolved.source_commit.clone()),
        local_dirty_hash: None,
        artifact_sha256: Some(resolved.sha256.clone()),
        previous_runtime_version: previous.map(|p| p.runtime_version.clone()),
    }
}

/// Fully extracted, smoke-tested candidate. Until publish(), current.json
/// and the active version (including same-version reinstalls) are untouched.
pub(crate) struct StagedRuntime {
    staging: StagingDir,
    target: PathBuf,
    executable: PathBuf,
    manifest: RuntimeUpdateManifest,
    source: &'static str,
}

impl RuntimeInstallUpdateResult {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            ok: false,
            installed: None,
            previous: read_current_record(),
            error: Some(error),
        }
    }
}

impl StagedRuntime {
    pub async fn validate_gateway(&self) -> Result<(), crate::error::AppError> {
        super::managed_gateway::check_release(&self.manifest.runtime_version)?;
        super::managed_gateway::validate_candidate(&self.executable()).await
    }

    async fn install(self) -> RuntimeInstallUpdateResult {
        if let Err(err) = self.validate_gateway().await {
            return RuntimeInstallUpdateResult::failed(err.to_string());
        }
        publish_blocking(move || self.publish()).await
    }

    pub fn executable(&self) -> PathBuf {
        self.staging.path().join(&self.executable)
    }

    #[cfg(all(test, unix))]
    pub fn stage_resources(&self, resources: Option<&Path>) -> Result<(), String> {
        sync_available_runtime_resources_from_resource(resources, self.staging.path()).map(|_| ())
    }

    pub fn publish(self) -> RuntimeInstallUpdateResult {
        match self.swap() {
            Ok(result) => result,
            Err(e) => RuntimeInstallUpdateResult::failed(e),
        }
    }

    fn swap(self) -> Result<RuntimeInstallUpdateResult, String> {
        validate_runtime_target(&self.target)?;
        let previous = read_current_record();
        let mut installed = install_record_from_manifest(
            &self.manifest,
            &self.target,
            &self.target.join(self.executable),
            self.source,
            previous.as_ref(),
        );
        if let Some(old) = previous
            .as_ref()
            .filter(|r| r.runtime_version == installed.runtime_version)
        {
            installed
                .previous_runtime_version
                .clone_from(&old.previous_runtime_version);
        }
        // All directories live on the versions volume. Keep the old tree
        // intact until the new pointer is committed.
        let quarantine = create_runtime_staging_dir()?;
        let backup = quarantine.path().join("previous");
        let replaced = self.target.exists();
        if replaced {
            dir_ops::rename(&self.target, &backup)
                .map_err(|e| logged_error("无法备份原内核目录，请检查文件占用和目录权限", e))?;
        }
        let moved = dir_ops::rename(self.staging.path(), &self.target);
        let moved_into_place = moved.is_ok();
        let publish = moved
            .map_err(|e| logged_error("无法移入新内核目录，请检查文件占用和目录权限", e))
            .and_then(|_| {
                publish_current_record(&installed)
                    .map_err(|e| logged_error("无法写入内核记录 current.json", e))
            });
        if let Err(mut error) = publish {
            // A target that appeared after a failed rename isn't ours to move.
            if moved_into_place {
                if let Err(rollback) = dir_ops::rename(&self.target, self.staging.path()) {
                    log::warn!("无法移出新内核目录：{rollback}");
                    error.push_str("；无法移出新内核目录");
                }
            }
            if replaced {
                if let Err(rollback) = dir_ops::rename(&backup, &self.target) {
                    log::warn!("无法恢复原内核目录：{rollback}");
                    quarantine.keep();
                    return Err(format!(
                        "{error}；无法恢复原内核，原版本保留于 {}",
                        backup.display()
                    ));
                }
            }
            return Err(error);
        }
        self.staging.keep();
        Ok(RuntimeInstallUpdateResult {
            ok: true,
            installed: Some(installed),
            previous,
            error: None,
        })
    }
}

async fn stage_payload(
    manifest: RuntimeUpdateManifest,
    payload: &Path,
    source: &'static str,
) -> Result<StagedRuntime, String> {
    let segment = validate_manifest_for_current_platform(&manifest)?;
    validate_manifest_for_desktop_compatibility(&manifest)?;
    verify_signature(&manifest)?;
    super::managed_gateway::check_release(&manifest.runtime_version).map_err(|e| e.to_string())?;
    let target = versions_root().join(&segment);
    let staging = create_runtime_staging_dir()?;
    validate_runtime_target(&target)?;
    if source == "bundled" && payload.is_dir() {
        let name = payload.file_name().ok_or("内置内核目录结构无效")?;
        copy_dir_all(payload, &staging.path().join(name))?;
    } else {
        let cache = downloads_root().join(format!("{segment}.zip"));
        prepare_runtime_cache_target(&cache)?;
        if payload != cache {
            fs::copy(payload, &cache).map_err(|e| logged_error("无法准备内核安装文件", e))?;
        }
        if file_sha256(&cache).as_deref() != Some(&manifest.sha256.to_lowercase()) {
            return Err("内核更新包完整性校验未通过，请重新下载".into());
        }
        extract_zip_with_limit(&cache, staging.path(), MAX_RUNTIME_ZIP_TOTAL_BYTES)?;
    }
    let executable = find_executable_in(staging.path(), 2).ok_or("找不到内核程序，请重新安装")?;
    smoke_check_runtime(&executable).await?;
    let executable = executable
        .strip_prefix(staging.path())
        .map_err(|e| logged_error("无法准备内核安装文件", e))?
        .to_owned();
    write_json_file(&staging.path().join(MANIFEST_FILE), &manifest)?;
    Ok(StagedRuntime {
        staging,
        target,
        executable,
        manifest,
        source,
    })
}

fn bundled_manifest(resources: Option<&Path>) -> Option<RuntimeUpdateManifest> {
    read_json_file(&bundled_manifest_path(&bundled_runtime_dir(resources)?))
}

pub(crate) fn bundled_runtime_version(resources: Option<&Path>) -> Option<String> {
    bundled_manifest(resources).map(|manifest| manifest.runtime_version)
}

pub(crate) fn bundled_replacement_needed(resources: Option<&Path>) -> bool {
    let (Some(current), Some(bundle)) = (read_current_record(), bundled_manifest(resources)) else {
        return false;
    };
    if bundled_runtime_would_downgrade(&current, &bundle) {
        if current.source != "local-source" {
            log::warn!(
                "Skipping bundled runtime {} because it is quarantined in runtime-bad-versions.json while current {} is healthy",
                bundle.runtime_version,
                current.runtime_version
            );
        }
        return false;
    }
    !runtime_matches_bundled(&current, &bundle)
}

pub(crate) async fn stage_bundled(resources: Option<&Path>) -> Result<StagedRuntime, String> {
    let dir = bundled_runtime_dir(resources).ok_or("找不到内置内核目录")?;
    let manifest = bundled_manifest(resources).ok_or("无法读取内置内核清单")?;
    let tree = bundled_expanded_runtime_dir(&dir);
    let payload = if tree.is_dir() {
        tree
    } else {
        bundled_artifact_path(&dir)
    };
    let staged = stage_payload(manifest, &payload, "bundled").await?;
    sync_runtime_resources_from_resource(resources, staged.staging.path())?;
    Ok(staged)
}

#[cfg(all(test, unix))]
pub(crate) async fn stage_update(
    candidate: Option<RuntimeUpdateManifest>,
    reinstall: bool,
) -> Result<StagedRuntime, String> {
    let manifest = if let Some(pinned) = candidate {
        pinned
    } else {
        let check = check_runtime_update().await;
        let next = check
            .manifest
            .filter(|_| check.ok && (reinstall || check.update_available))
            .ok_or_else(|| check.error.unwrap_or_else(|| "没有可用的内核更新".into()))?;
        prepare_update(&next, reinstall).await?;
        next
    };
    let segment = validate_manifest_for_current_platform(&manifest)?;
    if !reinstall && !runtime_candidate_is_newer(&manifest) {
        return Err("当前内核已经是此版本或更新版本".into());
    }
    stage_payload(
        manifest,
        &downloads_root().join(format!("{segment}.zip")),
        "update",
    )
    .await
}

/// Install the runtime bundled inside the desktop installer, if present.
///
/// This is used for packaged builds that should work without a first-run
/// network download. Windows and macOS both stage the upstream zip directly.
/// On macOS the upstream runtime release is already Developer-ID signed and
/// zipped with framework symlinks preserved; keeping the zip opaque avoids
/// Tauri's resource copy dereferencing `Python.framework` symlinks before
/// notarization.
pub async fn install_bundled_runtime_if_needed(
    resource_dir: Option<&Path>,
) -> RuntimeInstallUpdateResult {
    install_bundled_runtime_with_progress(resource_dir, |_| {}).await
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BundledInstallStep {
    Installing,
    ResourcesSynced,
}

pub(crate) async fn install_bundled_runtime_with_progress(
    resource_dir: Option<&Path>,
    mut progress: impl FnMut(BundledInstallStep),
) -> RuntimeInstallUpdateResult {
    let Some(runtime_dir) = bundled_runtime_dir(resource_dir) else {
        return RuntimeInstallUpdateResult {
            ok: true,
            installed: None,
            previous: None,
            error: None,
        };
    };
    let manifest_path = bundled_manifest_path(&runtime_dir);
    if !manifest_path.is_file() {
        return RuntimeInstallUpdateResult {
            ok: true,
            installed: None,
            previous: None,
            error: None,
        };
    }
    let artifact_path = bundled_artifact_path(&runtime_dir);
    let expanded_runtime_dir = bundled_expanded_runtime_dir(&runtime_dir);
    let has_zip_artifact = artifact_path.is_file();
    let has_expanded_runtime = expanded_runtime_dir.is_dir();
    if !has_zip_artifact && !has_expanded_runtime {
        return RuntimeInstallUpdateResult {
            ok: false,
            installed: None,
            previous: None,
            error: Some(format!(
                "内置内核安装文件缺失，已检查 {} 和 {}",
                artifact_path.display(),
                expanded_runtime_dir.display()
            )),
        };
    }

    let manifest: RuntimeUpdateManifest = match read_json_file(&manifest_path) {
        Some(manifest) => manifest,
        None => {
            return RuntimeInstallUpdateResult {
                ok: false,
                installed: None,
                previous: None,
                error: Some(format!("无法解析内置内核清单：{}", manifest_path.display())),
            };
        }
    };

    if let Err(e) = validate_manifest_for_current_platform(&manifest) {
        return RuntimeInstallUpdateResult {
            ok: false,
            installed: None,
            previous: None,
            error: Some(e),
        };
    }

    let compatibility_error = validate_manifest_for_desktop_compatibility(&manifest).err();
    if let Some(current) = read_current_record() {
        // Dev/debug builds keep `local-source` runtimes (see dev-runtime tree).
        // Release builds archive the stale pointer and fall through to bundled
        // install so packaged launches never stick on an old dev-local kernel.
        if current.source == "local-source" {
            if preserve_local_source_runtime() {
                return RuntimeInstallUpdateResult {
                    ok: true,
                    installed: None,
                    previous: Some(current),
                    error: None,
                };
            }
            if let Some(error) = compatibility_error.as_ref() {
                return RuntimeInstallUpdateResult {
                    ok: false,
                    installed: None,
                    previous: Some(current),
                    error: Some(error.clone()),
                };
            }
            log::info!(
                "Release build migrating away from local-source runtime {} to bundled {}",
                current.runtime_version,
                manifest.runtime_version
            );
            if let Err(e) = archive_local_source_record(&current) {
                return RuntimeInstallUpdateResult {
                    ok: false,
                    installed: None,
                    previous: Some(current),
                    error: Some(e),
                };
            }
            // Publish the new pointer only after staging and smoke checks succeed.
        } else {
            if let Some(error) = compatibility_error.as_ref() {
                return RuntimeInstallUpdateResult {
                    ok: false,
                    installed: None,
                    previous: Some(current),
                    error: Some(error.clone()),
                };
            }
            if runtime_matches_bundled(&current, &manifest) {
                if let Err(e) =
                    sync_runtime_resources_from_resource(resource_dir, Path::new(&current.path))
                {
                    return RuntimeInstallUpdateResult {
                        ok: false,
                        installed: None,
                        previous: Some(current),
                        error: Some(format!("同步内置内核资源失败：{}", e)),
                    };
                }
                progress(BundledInstallStep::ResourcesSynced);
                return RuntimeInstallUpdateResult {
                    ok: true,
                    installed: None,
                    previous: Some(current),
                    error: None,
                };
            }
            if bundled_runtime_would_downgrade(&current, &manifest) {
                log::warn!(
                    "Preserving active runtime {} and skipping quarantined bundled runtime {}",
                    current.runtime_version,
                    manifest.runtime_version,
                );
                return RuntimeInstallUpdateResult {
                    ok: true,
                    installed: None,
                    previous: Some(current),
                    error: None,
                };
            }
        }
    }

    if let Some(error) = compatibility_error {
        return RuntimeInstallUpdateResult {
            ok: false,
            installed: None,
            previous: None,
            error: Some(error),
        };
    }

    if let Err(e) = verify_signature(&manifest) {
        return RuntimeInstallUpdateResult {
            ok: false,
            installed: None,
            previous: None,
            error: Some(format!("内置内核签名校验失败：{}", e)),
        };
    }

    progress(BundledInstallStep::Installing);
    match stage_bundled(resource_dir).await {
        Ok(staged) => {
            // stage_bundled synced all mandatory resources before publication.
            let result = staged.install().await;
            if result.ok {
                progress(BundledInstallStep::ResourcesSynced);
            }
            result
        }
        Err(e) => RuntimeInstallUpdateResult::failed(e),
    }
}

/// Cache and verify a pinned candidate without changing the active runtime.
pub async fn prepare_runtime_update(resolved: &RuntimeUpdateManifest) -> Result<(), String> {
    prepare_update(resolved, false).await
}

async fn prepare_update(resolved: &RuntimeUpdateManifest, reinstall: bool) -> Result<(), String> {
    verify_signature(resolved)?;
    let version = validate_manifest_for_current_platform(resolved)?;
    validate_manifest_for_desktop_compatibility(resolved)?;
    super::managed_gateway::check_release(&resolved.runtime_version).map_err(|e| e.to_string())?;
    if !reinstall && !runtime_candidate_is_newer(resolved) {
        return Err("当前内核已经是此版本或更新版本".into());
    }
    let url = url::Url::parse(&resolved.artifact_url)
        .map_err(|e| logged_error("更新包下载地址无效", e))?;
    if url.scheme() != "https" {
        return Err("更新包下载地址必须使用 HTTPS".into());
    }
    let path = downloads_root().join(format!("{version}.zip"));
    if file_sha256(&path).as_deref() == Some(&resolved.sha256.to_lowercase()) {
        return Ok(());
    }
    let response = crate::network_proxy::current()
        .map_err(crate::network_proxy::describe_error)?
        .clients
        .runtime
        .get(url)
        .timeout(RUNTIME_ARTIFACT_HTTP_TIMEOUT)
        .send()
        .await
        .map_err(|e| logged_error("下载内核更新包失败，请检查网络或代理设置", e.without_url()))?
        .error_for_status()
        .map_err(|e| logged_error("下载内核更新包失败，请检查网络或代理设置", e.without_url()))?;
    let bytes = crate::update_operation::response_bytes(response).await?;
    prepare_runtime_cache_target(&path)?;
    fs::write(&path, bytes)
        .map_err(|e| logged_error("无法保存更新包，请检查磁盘空间和写入权限", e))?;
    if file_sha256(&path).as_deref() != Some(&resolved.sha256.to_lowercase()) {
        return Err("内核更新包完整性校验未通过，请重新下载".into());
    }
    Ok(())
}

pub fn runtime_candidate_is_newer(manifest: &RuntimeUpdateManifest) -> bool {
    if is_version_quarantined(&manifest.runtime_version) {
        log::warn!(
            "Skipping quarantined runtime update candidate {}",
            manifest.runtime_version
        );
        return false;
    }
    let Some(current) = read_current_record() else {
        return true;
    };
    match (
        semver::Version::parse(&manifest.kernel_version),
        semver::Version::parse(&current.kernel_version),
    ) {
        (Ok(next), Ok(installed)) => {
            next > installed
                || (next == installed && manifest.runtime_revision > current.runtime_revision)
        }
        _ => false,
    }
}

/// Apply only the already verified archive; never silently download a different candidate.
pub async fn apply_prepared_runtime(resolved: RuntimeUpdateManifest) -> RuntimeInstallUpdateResult {
    let validation = verify_signature(&resolved)
        .and_then(|_| validate_manifest_for_desktop_compatibility(&resolved))
        .and_then(|_| validate_manifest_for_current_platform(&resolved));
    let version = match validation {
        Ok(version) if runtime_candidate_is_newer(&resolved) => version,
        Ok(_) => {
            return RuntimeInstallUpdateResult {
                ok: false,
                installed: None,
                previous: None,
                error: Some("当前内核已经是此版本或更新版本".into()),
            }
        }
        Err(error) => {
            return RuntimeInstallUpdateResult {
                ok: false,
                installed: None,
                previous: None,
                error: Some(error),
            }
        }
    };
    let path = downloads_root().join(format!("{version}.zip"));
    match stage_payload(resolved, &path, "update").await {
        Ok(staged) => staged.install().await,
        Err(e) => RuntimeInstallUpdateResult::failed(e),
    }
}

/// Compatibility entrypoint for existing callers.
pub async fn install_runtime_update(
    manifest: Option<RuntimeUpdateManifest>,
) -> RuntimeInstallUpdateResult {
    let resolved = match manifest {
        Some(manifest) => manifest,
        None => {
            let check = check_runtime_update().await;
            match check
                .manifest
                .filter(|_| check.ok && check.update_available)
            {
                Some(manifest) => manifest,
                None => {
                    return RuntimeInstallUpdateResult {
                        ok: false,
                        installed: None,
                        previous: None,
                        error: Some(check.error.unwrap_or_else(|| "没有可用的内核更新".into())),
                    }
                }
            }
        }
    };
    if let Err(error) = prepare_runtime_update(&resolved).await {
        return RuntimeInstallUpdateResult {
            ok: false,
            installed: None,
            previous: None,
            error: Some(error),
        };
    }
    apply_prepared_runtime(resolved).await
}

fn rollback_candidate_for_version(
    current: &RuntimeInstallRecord,
    target_runtime_version: &str,
) -> Result<RuntimeInstallRecord, String> {
    let target_version_segment = safe_version_segment(target_runtime_version)
        .map_err(|error| format!("上一版本内核的版本号无效：{error}"))?;
    ensure_managed_subdir(&versions_root(), "版本")?;
    let target_path = versions_root().join(target_version_segment);
    let executable = find_executable_in(&target_path, 2)
        .ok_or_else(|| format!("找不到上一版本的内核程序：{}", target_path.display()))?;
    let target_manifest: Option<RuntimeUpdateManifest> =
        read_json_file(&target_path.join(MANIFEST_FILE));

    Ok(RuntimeInstallRecord {
        schema_version: MANIFEST_SCHEMA_VERSION,
        runtime_version: target_runtime_version.to_string(),
        kernel_version: target_manifest
            .as_ref()
            .map(|m| m.kernel_version.clone())
            .unwrap_or_else(|| current.kernel_version.clone()),
        runtime_flavor: target_manifest
            .as_ref()
            .map(|m| m.runtime_flavor.clone())
            .unwrap_or_else(|| current.runtime_flavor.clone()),
        runtime_revision: target_manifest
            .as_ref()
            .map(|m| m.runtime_revision)
            .unwrap_or(current.runtime_revision),
        platform: current_platform().to_string(),
        arch: current_arch().to_string(),
        path: target_path.to_string_lossy().to_string(),
        executable_path: executable.to_string_lossy().to_string(),
        source: "update".to_string(),
        installed_at: chrono_now(),
        source_repo: target_manifest.as_ref().map(|m| m.source_repo.clone()),
        source_commit: target_manifest.as_ref().map(|m| m.source_commit.clone()),
        local_dirty_hash: None,
        artifact_sha256: target_manifest.as_ref().map(|m| m.sha256.clone()),
        previous_runtime_version: Some(current.runtime_version.clone()),
    })
}

/// Rollback to the previous runtime version.
fn rollback_candidate() -> RuntimeInstallUpdateResult {
    let current = match read_current_record() {
        Some(c) => c,
        None => {
            return RuntimeInstallUpdateResult {
                ok: false,
                installed: None,
                previous: None,
                error: Some("找不到当前内核的安装记录".to_string()),
            };
        }
    };

    let prev_runtime_version = match &current.previous_runtime_version {
        Some(v) => v.clone(),
        None => {
            return RuntimeInstallUpdateResult {
                ok: false,
                installed: None,
                previous: None,
                error: Some("没有可回退的上一版本内置内核".to_string()),
            };
        }
    };

    if is_version_quarantined(&prev_runtime_version) {
        return RuntimeInstallUpdateResult {
            ok: false,
            installed: None,
            previous: Some(current),
            error: Some(format!(
                "上一版本内核 {} 因多次异常退出已被隔离，无法回退",
                prev_runtime_version
            )),
        };
    }

    match rollback_candidate_for_version(&current, &prev_runtime_version) {
        Ok(installed) => RuntimeInstallUpdateResult {
            ok: true,
            installed: Some(installed),
            previous: Some(current),
            error: None,
        },
        Err(error) => RuntimeInstallUpdateResult {
            ok: false,
            installed: None,
            previous: Some(current),
            error: Some(error),
        },
    }
}

/// Locate a verified LKG rollback target that differs from the currently
/// crashing runtime and has not been quarantined in `runtime-bad-versions.json`.
pub(crate) fn verified_lkg_rollback_candidate(
) -> Result<(RuntimeInstallRecord, RuntimeInstallRecord), String> {
    let current = read_current_record().ok_or_else(|| "找不到当前内核的安装记录".to_string())?;
    let lkg = read_last_good_record().ok_or_else(|| "没有通过验证的稳定内核版本".to_string())?;
    if lkg.runtime_version == current.runtime_version {
        return Err(format!(
            "上次验证可用的内核 {} 与当前异常的版本相同",
            lkg.runtime_version
        ));
    }
    if is_version_quarantined(&lkg.runtime_version) {
        return Err(format!(
            "上次验证可用的内核 {} 已被隔离",
            lkg.runtime_version
        ));
    }
    let mut target = rollback_candidate_for_version(&current, &lkg.runtime_version)?;
    // Clear previous_runtime_version on auto-rollback so manual rollback never
    // points back to the crash-looping version we just evacuated from.
    target.previous_runtime_version = None;
    Ok((current, target))
}

async fn validate_rollback_record(
    record: RuntimeInstallRecord,
) -> Result<RuntimeInstallRecord, String> {
    let executable = Path::new(&record.executable_path);
    if !executable
        .canonicalize()
        .map_err(|e| logged_error("找不到可回退的内核程序", e))?
        .starts_with(ensure_managed_subdir(&versions_root(), "版本")?)
    {
        return Err("回退目标不在内核安装目录内".into());
    }
    // Old local installs may lack a manifest. An unreadable or malformed
    // manifest must not be treated as a manifest-free installation.
    let manifest_path = Path::new(&record.path).join(MANIFEST_FILE);
    if manifest_path
        .try_exists()
        .map_err(|e| logged_error("无法读取回退版本的内核清单", e))?
    {
        let manifest = read_json_file::<RuntimeUpdateManifest>(&manifest_path)
            .ok_or("无法解析回退版本的内核清单")?;
        validate_manifest_for_current_platform(&manifest)?;
        validate_manifest_for_desktop_compatibility(&manifest)?;
        verify_signature(&manifest)?;
    }
    super::managed_gateway::check_release(&record.runtime_version).map_err(|e| e.to_string())?;
    smoke_check_runtime(executable).await?;
    Ok(record)
}

// The optional fallback is the previous installation, never another
// attempt to start the same failed executable.
fn manual_rollback_target(offline: bool) -> Result<(RuntimeInstallRecord, bool), String> {
    if offline {
        if let Ok((current, target)) = verified_lkg_rollback_candidate() {
            let has_fallback = current
                .previous_runtime_version
                .as_ref()
                .is_some_and(|previous| previous != &target.runtime_version);
            return Ok((target, has_fallback));
        }
    }
    let result = rollback_candidate();
    result
        .installed
        .map(|target| (target, false))
        .ok_or_else(|| result.error.unwrap_or_default())
}

pub(crate) async fn stage_rollback() -> Result<RuntimeInstallRecord, String> {
    let (previous, _) = manual_rollback_target(false)?;
    validate_rollback_record(previous).await
}

pub(crate) async fn stage_manual_rollback(offline: bool) -> Result<RuntimeInstallRecord, String> {
    let (target, has_fallback) = manual_rollback_target(offline)?;
    match validate_rollback_record(target).await {
        Err(_) if has_fallback => stage_rollback().await,
        result => result,
    }
}

pub(crate) async fn stage_lkg_rollback(
) -> Result<(RuntimeInstallRecord, RuntimeInstallRecord), String> {
    let (current, target) = verified_lkg_rollback_candidate()?;
    let validated = validate_rollback_record(target).await?;
    Ok((current, validated))
}

pub(crate) fn publish_record(record: RuntimeInstallRecord) -> RuntimeInstallUpdateResult {
    let previous = read_current_record();
    match publish_current_record(&record) {
        Ok(()) => RuntimeInstallUpdateResult {
            ok: true,
            installed: Some(record),
            previous,
            error: None,
        },
        Err(e) => RuntimeInstallUpdateResult::failed(e),
    }
}

const MAX_ZIP_ENTRIES: usize = 24_000;
// cn.20's Windows payload (Python, Node, TUI, built-in tools, third-party
// notices, and LGPL python-telegram-bot .py modules) exceeds 10,000 regular
// files (~10,048). Keep a bounded allowance with headroom while retaining the
// 2 GiB unpacked size and zip-slip guards.
const MAX_ZIP_FILES: usize = 18_000;
const MAX_ZIP_TOTAL_BYTES: u64 = 500 * 1024 * 1024; // 500 MB

// The v0.21 runtime with local voice dependencies expands to over 500 MiB.
// Runtime bundles need more room than the separately updated UI bundle.
const MAX_RUNTIME_ZIP_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;

fn extract_error(error: impl std::fmt::Display) -> String {
    logged_error(
        "无法解压更新包，请检查文件是否完整以及磁盘空间是否充足",
        error,
    )
}

fn validate_zip_entry_counts(
    archive: &mut zip::ZipArchive<fs::File>,
) -> Result<(usize, usize), String> {
    let entry_count = archive.len();
    if entry_count > MAX_ZIP_ENTRIES {
        return Err(format!(
            "压缩包有 {} 个条目，超过上限 {}",
            entry_count, MAX_ZIP_ENTRIES
        ));
    }

    // ZipArchive::len() includes explicit directory records. The file limit
    // protects payload-bearing files and symlinks; directories remain bounded
    // separately by MAX_ZIP_ENTRIES. Counting both as files rejected the valid
    // cn.7 runtime (4011 files + 996 directory records).
    let mut file_count = 0usize;
    for index in 0..entry_count {
        let entry = archive.by_index(index).map_err(extract_error)?;
        if !entry.is_dir() {
            file_count += 1;
        }
    }

    if file_count > MAX_ZIP_FILES {
        return Err(format!(
            "压缩包有 {} 个文件，超过上限 {}",
            file_count, MAX_ZIP_FILES
        ));
    }

    Ok((entry_count, file_count))
}

/// Returns true when a symlink whose target is `target`, living in directory
/// `link_parent`, resolves to a path that stays inside `dest`. The target is
/// resolved purely lexically (no filesystem access, so it works before the
/// target exists): `.` is ignored and `..` pops the last real segment. Absolute
/// targets, and relative targets that climb above `dest`, are rejected. This
/// permits the `..`-into-subtree links shipped by Node.js (`bin/corepack` ->
/// `../lib/node_modules/...`) while still blocking zip-slip via symlink.
#[cfg(unix)]
fn symlink_target_within(dest: &Path, link_parent: &Path, target: &Path) -> bool {
    use std::path::Component;

    if target.is_absolute() {
        return false;
    }

    let mut resolved: Vec<Component> = link_parent.components().collect();
    for component in target.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match resolved.last() {
                // Only collapse against a real path segment; never climb past
                // the root we started from.
                Some(Component::Normal(_)) => {
                    resolved.pop();
                }
                _ => return false,
            },
            other => resolved.push(other),
        }
    }

    let resolved: PathBuf = resolved.iter().collect();
    resolved.starts_with(dest)
}

pub(crate) fn extract_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    extract_zip_with_limit(zip_path, dest, MAX_ZIP_TOTAL_BYTES)
}

/// Extract a staged runtime zip into an isolated temporary directory using the
/// production size/entry/zip-slip guards and verify the platform executable is
/// present. Used both by `release_runtime_zip_extracts_with_installer` and by
/// the `--verify-runtime-zip` release CLI self-check (avoiding a redundant
/// debug `cargo test` compilation during release builds).
pub fn verify_runtime_zip_archive(zip_path: &Path) -> Result<PathBuf, String> {
    let dest = tempfile::TempDir::new().map_err(|e| logged_error("无法创建解压临时目录", e))?;
    extract_zip_with_limit(zip_path, dest.path(), MAX_RUNTIME_ZIP_TOTAL_BYTES)?;
    let executable =
        find_executable_in(dest.path(), 2).ok_or_else(|| "解压后找不到内核程序".to_string())?;
    let relative = executable
        .strip_prefix(dest.path())
        .map(Path::to_path_buf)
        .unwrap_or(executable);
    Ok(relative)
}

/// Headless CLI self-check invoked at the start of `main()` when
/// `--verify-runtime-zip <path> [--report <json-path>]` is passed.
/// Returns `Some(exit_code)` when handled, or `None` for normal GUI launch.
pub fn verify_runtime_zip_cli_if_requested() -> Option<i32> {
    verify_runtime_zip_cli_from_args(std::env::args_os().skip(1))
}

fn verify_runtime_zip_cli_from_args<I, S>(args: I) -> Option<i32>
where
    I: IntoIterator<Item = S>,
    S: Into<std::ffi::OsString>,
{
    let items: Vec<std::ffi::OsString> = args.into_iter().map(Into::into).collect();
    let flag_index = items.iter().position(|arg| arg == "--verify-runtime-zip")?;
    let zip_path = match items.get(flag_index + 1) {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        _ => {
            eprintln!("--verify-runtime-zip requires a zip path argument");
            return Some(2);
        }
    };
    let report_path = items
        .iter()
        .position(|arg| arg == "--report")
        .and_then(|idx| items.get(idx + 1))
        .map(PathBuf::from);

    let result = verify_runtime_zip_archive(&zip_path);
    let (ok, payload) = match &result {
        Ok(executable) => (
            true,
            serde_json::json!({
                "ok": true,
                "zip": zip_path.display().to_string(),
                "executable": executable.display().to_string(),
            }),
        ),
        Err(error) => (
            false,
            serde_json::json!({
                "ok": false,
                "zip": zip_path.display().to_string(),
                "error": error,
            }),
        ),
    };

    if let Some(report) = report_path {
        if let Some(parent) = report.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(serialized) = serde_json::to_string_pretty(&payload) {
            let _ = fs::write(&report, format!("{serialized}\n"));
        }
    }

    if ok {
        println!("{}", payload);
        Some(0)
    } else {
        eprintln!("{}", payload);
        Some(1)
    }
}

fn extract_zip_with_limit(zip_path: &Path, dest: &Path, max_bytes: u64) -> Result<(), String> {
    let file = fs::File::open(zip_path).map_err(extract_error)?;
    let mut archive = zip::ZipArchive::new(file).map_err(extract_error)?;
    validate_zip_entry_counts(&mut archive)?;

    let dest = dest.canonicalize().unwrap_or_else(|_| dest.to_path_buf());
    let mut total_bytes: u64 = 0;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(extract_error)?;

        // Prevent zip-slip: use enclosed_name() which rejects ".." and absolute paths
        let relative = match entry.enclosed_name() {
            Some(p) => p.to_path_buf(),
            None => return Err(format!("压缩包包含不安全的路径：{:?}", entry.name())),
        };
        let out_path = dest.join(&relative);
        if !out_path.starts_with(&dest) {
            return Err(format!("文件路径超出解压目录：{:?}", relative));
        }

        #[cfg(unix)]
        let mode = entry.unix_mode();
        #[cfg(unix)]
        let is_symlink = mode.map(|m| (m & 0o170000) == 0o120000).unwrap_or(false);
        #[cfg(not(unix))]
        let is_symlink = false;

        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(extract_error)?;
        } else {
            total_bytes += entry.size();
            if total_bytes > max_bytes {
                return Err(format!(
                    "解压后大小超过上限（{} MB）",
                    max_bytes / 1024 / 1024
                ));
            }

            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(extract_error)?;
            }

            if is_symlink {
                #[cfg(unix)]
                {
                    let mut target_bytes = Vec::new();
                    entry
                        .read_to_end(&mut target_bytes)
                        .map_err(extract_error)?;
                    let target = String::from_utf8(target_bytes)
                        .map_err(|e| logged_error("压缩包中的符号链接编码无效", e))?;
                    let target_path = Path::new(&target);

                    // Relative symlinks may legitimately use `..` to point at a
                    // sibling subtree — Node.js ships `bin/corepack` ->
                    // `../lib/node_modules/corepack/dist/corepack.js` (likewise
                    // npm/npx), and `Python.framework` is a web of such links.
                    // Resolve the target lexically against the link's own
                    // directory and reject only links that climb out of `dest`
                    // (or are absolute).
                    let link_parent = out_path.parent().unwrap_or(dest.as_path());
                    if !symlink_target_within(&dest, link_parent, target_path) {
                        return Err(format!("压缩包包含不安全的符号链接：{:?}", target));
                    }
                    std::os::unix::fs::symlink(target_path, &out_path).map_err(extract_error)?;
                }
                #[cfg(not(unix))]
                return Err("此系统无法解压包含符号链接的压缩包".to_string());
            } else {
                let mut out_file = fs::File::create(&out_path).map_err(extract_error)?;
                std::io::copy(&mut entry, &mut out_file).map_err(extract_error)?;

                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if let Some(mode) = mode {
                        fs::set_permissions(&out_path, fs::Permissions::from_mode(mode))
                            .map_err(extract_error)?;
                    }
                }
            }
        }
    }
    Ok(())
}

fn contains_skill_markdown(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if contains_skill_markdown(&path) {
                return true;
            }
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("SKILL.md"))
        {
            return true;
        }
    }
    false
}

fn contains_plugin_manifest(dir: &Path) -> bool {
    if dir.ends_with(STAGED_USER_PLUGINS) || !dir.is_dir() {
        return false;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if contains_plugin_manifest(&path) {
                return true;
            }
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.eq_ignore_ascii_case("plugin.yaml") || name.eq_ignore_ascii_case("plugin.yml")
            })
        {
            return true;
        }
    }
    false
}

fn collect_missing_plugin_inits(dir: &Path, missing: &mut Vec<PathBuf>) {
    if dir.ends_with(STAGED_USER_PLUGINS) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_missing_plugin_inits(&path, missing);
            continue;
        }
        if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.eq_ignore_ascii_case("plugin.yaml") || name.eq_ignore_ascii_case("plugin.yml")
            })
        {
            let Some(plugin_dir) = path.parent() else {
                continue;
            };
            if !plugin_dir.join("__init__.py").is_file() {
                missing.push(plugin_dir.to_path_buf());
            }
        }
    }
}

fn collect_missing_dashboard_plugin_apis(dir: &Path, missing: &mut Vec<PathBuf>) {
    if dir.ends_with(STAGED_USER_PLUGINS) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_missing_dashboard_plugin_apis(&path, missing);
            continue;
        }
        if !path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("manifest.json"))
        {
            continue;
        }
        if path
            .parent()
            .and_then(|parent| parent.file_name())
            .and_then(|name| name.to_str())
            .is_none_or(|name| name != "dashboard")
        {
            continue;
        }
        let Some(manifest) = read_json_file::<serde_json::Value>(&path) else {
            continue;
        };
        let Some(api_file) = manifest.get("api").and_then(|value| value.as_str()) else {
            continue;
        };
        let api_file = api_file.trim();
        if api_file.is_empty() {
            continue;
        }
        let Some(dashboard_dir) = path.parent() else {
            continue;
        };
        if !dashboard_dir.join(api_file).is_file() {
            missing.push(dashboard_dir.join(api_file));
        }
    }
}

fn format_sample_paths(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .take(5)
        .map(|path| path.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(", ")
}

fn validate_bundled_plugins_tree(dir: &Path) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(format!("内置插件目录缺失：{}", dir.display()));
    }
    if !contains_plugin_manifest(dir) {
        return Err(format!("内置插件缺少 plugin.yaml 文件：{}", dir.display()));
    }

    let mut missing_inits = Vec::new();
    collect_missing_plugin_inits(dir, &mut missing_inits);
    if !missing_inits.is_empty() {
        return Err(format!(
            "内置插件缺少 __init__.py 文件：{}",
            format_sample_paths(&missing_inits)
        ));
    }

    let mut missing_apis = Vec::new();
    collect_missing_dashboard_plugin_apis(dir, &mut missing_apis);
    if !missing_apis.is_empty() {
        return Err(format!(
            "内置插件缺少接口文件：{}",
            format_sample_paths(&missing_apis)
        ));
    }

    Ok(())
}

fn copy_error(error: impl std::fmt::Display) -> String {
    logged_error("无法复制安装文件，请检查磁盘空间和写入权限", error)
}

pub(crate) fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    copy_dir_except(src, dst, None)
}

fn copy_dir_except(src: &Path, dst: &Path, skip: Option<&str>) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(copy_error)?;
    for entry in fs::read_dir(src).map_err(copy_error)? {
        let entry = entry.map_err(copy_error)?;
        if skip.is_some_and(|name| entry.file_name() == name) {
            continue;
        }
        let target = dst.join(entry.file_name());
        let file_type = entry.file_type().map_err(copy_error)?;
        #[cfg(unix)]
        if file_type.is_symlink() {
            let link_target = fs::read_link(entry.path()).map_err(copy_error)?;
            std::os::unix::fs::symlink(link_target, &target).map_err(copy_error)?;
            continue;
        }
        if file_type.is_dir() {
            copy_dir_all(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target).map_err(copy_error)?;
        }
    }
    Ok(())
}

fn chrono_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format_rfc3339_utc(secs)
}

/// Format a Unix timestamp (UTC seconds since epoch) as an RFC 3339 / ISO 8601
/// string like `2026-05-23T12:34:56Z`, without pulling in chrono/time. The old
/// `format!("{}Z", secs)` produced `1715731200Z`, which no standard parser
/// accepts; this value is what gets written to a runtime record's `installed_at`.
pub(crate) fn format_rfc3339_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hh = rem / 3_600;
    let mm = (rem % 3_600) / 60;
    let ss = rem % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

/// Convert days since 1970-01-01 into `(year, month, day)` in the proleptic
/// Gregorian calendar. Adapted from Howard Hinnant's `civil_from_days`.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32; // [1, 31]
    let month = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if month <= 2 { year + 1 } else { year };
    (year, month as u32, day)
}

#[cfg(all(test, unix))]
pub(super) use tests::stage_test_plugin;
#[cfg(all(test, unix))]
pub(crate) use tests::write_test_bundle;

#[cfg(test)]
mod tests {
    #[test]
    fn prepend_dir_to_path_puts_desktop_cli_first_and_dedups() {
        let tmp = TempDir::new().unwrap();
        let cli = tmp.path().join("desktop-bin");
        fs::create_dir_all(&cli).unwrap();
        let other = tmp.path().join("local-bin");
        let base = std::env::join_paths([other.clone(), cli.clone()]).unwrap();
        let out = prepend_dir_to_path(&cli, base);
        let parts: Vec<PathBuf> = std::env::split_paths(&out).collect();
        assert_eq!(parts, vec![cli, other]);
    }

    #[test]
    fn prepend_dir_to_path_leaves_path_alone_when_dir_missing() {
        let tmp = TempDir::new().unwrap();
        let base = std::ffi::OsString::from("/usr/bin");
        let out = prepend_dir_to_path(&tmp.path().join("missing"), base.clone());
        assert_eq!(out, base);
    }

    #[test]
    #[serial]
    fn runtime_root_override_reads_only_the_selected_key() {
        let default = RUNTIME_ROOT_ENV;
        let custom = "TEST_DESKTOP_RUNTIME_ROOT";

        let previous = [default, custom].map(|key| (key, std::env::var_os(key)));
        let first = TempDir::new().unwrap();
        let second = TempDir::new().unwrap();
        std::env::set_var(default, first.path());
        std::env::remove_var(custom);
        let missing = runtime_root_override(custom);
        std::env::set_var(custom, "   ");
        let blank = runtime_root_override(custom);
        std::env::set_var(custom, format!("  {}  ", second.path().display()));
        let roots = [default, custom].map(runtime_root_override);
        for (key, value) in previous {
            if let Some(value) = value {
                std::env::set_var(key, value);
            } else {
                std::env::remove_var(key);
            }
        }

        assert_eq!(missing, None);
        assert_eq!(blank, None);
        assert_eq!(
            roots,
            [
                Some(first.path().to_owned()),
                Some(second.path().to_owned())
            ]
        );
    }

    #[test]
    #[serial]
    fn desktop_cli_dir_is_where_the_shim_is_written() {
        let tmp = TempDir::new().unwrap();
        std::env::set_var(RUNTIME_ROOT_ENV, tmp.path());
        assert_eq!(desktop_cli_dir(), tmp.path().join("desktop-bin"));
        let exe = tmp.path().join("runtime-exe");
        fs::write(&exe, b"").unwrap();
        ensure_hermes_shim(&desktop_cli_dir(), &exe).unwrap();
        for name in CLI_ENTRYPOINTS {
            assert!(desktop_cli_dir().join(name).is_file());
        }
        let out = prepend_desktop_cli_to_path(std::ffi::OsString::from("/usr/bin"));
        assert_eq!(
            std::env::split_paths(&out).next().unwrap(),
            tmp.path().join("desktop-bin")
        );
        std::env::remove_var(RUNTIME_ROOT_ENV);
    }

    use super::*;
    use crate::update_config::UpdateTestEnv;
    use base64::Engine;
    use ed25519_dalek::pkcs8::EncodePublicKey;
    use ed25519_dalek::{Signer, SigningKey};
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use std::io::Write;
    use tempfile::TempDir;

    #[test]
    fn windows_policy_spawn_errors_have_administrator_guidance() {
        for code in [786, 1260] {
            assert!(windows_smoke_policy_hint(Some(code)).contains("管理员"));
        }
        for code in [None, Some(5), Some(2)] {
            assert!(windows_smoke_policy_hint(code).is_empty());
        }
    }

    #[test]
    fn gateway_token_locks_share_the_source_cli_directory() {
        let home = PathBuf::from("test-home");
        let abs_xdg = if cfg!(windows) {
            PathBuf::from(r"C:\xdg-state")
        } else {
            PathBuf::from("/xdg-state")
        };
        assert_eq!(
            resolve_gateway_lock_dir(None, None, Some(home.clone())),
            home.join(".local/state/hermes/gateway-locks")
        );
        assert_eq!(
            resolve_gateway_lock_dir(Some("".into()), None, Some(home.clone())),
            home.join(".local/state/hermes/gateway-locks")
        );
        assert_eq!(
            resolve_gateway_lock_dir(Some("isolated-locks".into()), None, None),
            PathBuf::from("isolated-locks")
        );
        assert_eq!(
            resolve_gateway_lock_dir(None, Some(abs_xdg.clone()), None),
            abs_xdg.join("hermes/gateway-locks")
        );
        // XDG spec / Core gateway.status._get_lock_dir: ignore relative XDG_STATE_HOME.
        assert_eq!(
            resolve_gateway_lock_dir(
                None,
                Some(PathBuf::from("relative-xdg")),
                Some(home.clone())
            ),
            home.join(".local/state/hermes/gateway-locks")
        );
    }

    #[test]
    fn format_rfc3339_utc_emits_parseable_timestamps() {
        assert_eq!(format_rfc3339_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_rfc3339_utc(86_400), "1970-01-02T00:00:00Z");
        // 1_000_000_000 is the well-known Unix billennium.
        assert_eq!(format_rfc3339_utc(1_000_000_000), "2001-09-09T01:46:40Z");
    }

    #[test]
    fn chrono_now_is_rfc3339_shaped() {
        let now = chrono_now();
        // YYYY-MM-DDTHH:MM:SSZ
        assert_eq!(now.len(), 20, "unexpected timestamp: {now}");
        assert!(now.ends_with('Z'), "missing Z suffix: {now}");
        assert_eq!(&now[4..5], "-");
        assert_eq!(&now[10..11], "T");
    }

    #[test]
    fn node_helpers_gate_on_bundled_binary() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        // Nothing staged → no node.
        assert!(node_bin_dir_if_present(root).is_none());
        assert!(node_binary_if_present(root).is_none());

        // Stage the node binary at the platform-correct path (helper decides
        // node/bin/node on POSIX, node/node.exe on Windows).
        let node = runtime_node_binary(root);
        std::fs::create_dir_all(node.parent().unwrap()).unwrap();
        std::fs::write(&node, b"x").unwrap();

        assert_eq!(node_binary_if_present(root), Some(node));
        assert_eq!(
            node_bin_dir_if_present(root),
            Some(runtime_node_bin_dir(root))
        );
    }

    #[test]
    fn tui_dir_present_only_with_entry_js() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let dist = root.join("tui").join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        // Directory exists but entry.js missing → not usable.
        assert!(tui_dir_if_present(root).is_none());

        std::fs::write(dist.join("entry.js"), b"//tui").unwrap();
        assert_eq!(tui_dir_if_present(root), Some(root.join("tui")));
    }

    #[test]
    fn installed_node_and_tui_resolve_inside_archive_payload() {
        let dir = TempDir::new().unwrap();
        let payload = dir.path().join("hermes-agent-cn-runtime");
        let node = runtime_node_binary(&payload);
        fs::create_dir_all(node.parent().unwrap()).unwrap();
        fs::write(&node, b"node").unwrap();
        fs::create_dir_all(payload.join("tui/dist")).unwrap();
        fs::write(payload.join("tui/dist/entry.js"), b"// tui").unwrap();
        let mut record = fixture_install_record("0.21.0", 5);
        record.path = dir.path().display().to_string();
        record.executable_path = payload.join("hermes.exe").display().to_string();
        assert_eq!(
            installed_payload_resource(&record, node_binary_if_present),
            Some(node)
        );
        assert_eq!(
            installed_payload_resource(&record, node_bin_dir_if_present),
            Some(runtime_node_bin_dir(&payload))
        );
        assert_eq!(
            installed_payload_resource(&record, tui_dir_if_present),
            Some(payload.join("tui"))
        );
    }

    #[test]
    fn local_dev_resource_overrides_require_usable_paths() {
        let dir = TempDir::new().unwrap();
        let node = dir.path().join(if cfg!(target_os = "windows") {
            "node.exe"
        } else {
            "node"
        });
        let tui = dir.path().join("ui-tui");

        assert!(node_override_if_present(Some(node.clone().into_os_string())).is_none());
        assert!(tui_override_if_present(Some(tui.clone().into_os_string())).is_none());

        std::fs::write(&node, b"node").unwrap();
        std::fs::create_dir_all(tui.join("dist")).unwrap();
        std::fs::write(tui.join("dist").join("entry.js"), b"// tui").unwrap();

        assert_eq!(
            node_override_if_present(Some(node.clone().into_os_string())),
            Some(node)
        );
        assert_eq!(
            tui_override_if_present(Some(tui.clone().into_os_string())),
            Some(tui)
        );
    }

    #[test]
    fn resolve_runtime_data_base_prefers_os_data_dir() {
        let base =
            resolve_runtime_data_base(Some(PathBuf::from("/data")), Some(PathBuf::from("/home/u")));
        assert_eq!(base, Ok(PathBuf::from("/data")));
    }

    #[test]
    fn resolve_runtime_data_base_falls_back_to_home_not_cwd() {
        let base = resolve_runtime_data_base(None, Some(PathBuf::from("/home/u")));
        // Must NOT be "." (the current working directory) — that is the bug (#53).
        assert_eq!(base, Ok(PathBuf::from("/home/u/.local/share")));
    }

    #[test]
    fn resolve_runtime_data_base_errors_when_nothing_available() {
        assert!(resolve_runtime_data_base(None, None).is_err());
    }

    // -------- Fixtures --------

    fn test_keypair() -> (SigningKey, String) {
        // Deterministic seed so signed test vectors are stable across runs.
        let signing_key = SigningKey::from_bytes(&[7u8; 32]);
        let pem = signing_key
            .verifying_key()
            .to_public_key_pem(ed25519_dalek::pkcs8::spki::der::pem::LineEnding::LF)
            .unwrap();
        (signing_key, pem)
    }

    fn ephemeral_keypair() -> (SigningKey, String) {
        let mut seed = [0; 32];
        getrandom::fill(&mut seed).unwrap();
        let key = SigningKey::from_bytes(&seed);
        let pem = key
            .verifying_key()
            .to_public_key_pem(Default::default())
            .unwrap();
        (key, pem)
    }

    /// The last 0.9 shell, for the rule a 0.9.x Desktop still ships with.
    const SHELL_09: &str = "0.9.7";

    fn fixture_manifest() -> RuntimeUpdateManifest {
        RuntimeUpdateManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            channel: "stable".to_string(),
            runtime_version: "0.21.0-cn.1".to_string(),
            kernel_version: "0.21.0".to_string(),
            runtime_flavor: "cn".to_string(),
            runtime_revision: 1,
            platform: "linux".to_string(),
            arch: "x64".to_string(),
            artifact_url: "https://example.com/foo.zip".to_string(),
            sha256: "deadbeef".to_string(),
            signature: String::new(),
            source_repo: "owner/repo".to_string(),
            source_commit: "abc123".to_string(),
            min_app_version: None,
            created_at: None,
        }
    }

    fn sign_manifest(key: &SigningKey, m: &mut RuntimeUpdateManifest) {
        let payload = signature_payload(m);
        let sig = key.sign(&payload);
        m.signature = base64::engine::general_purpose::STANDARD.encode(sig.to_bytes());
    }

    #[tokio::test]
    #[serial]
    async fn pinned_old_release_is_rejected_before_artifact_resolution_or_download() {
        let (key, pem) = test_keypair();
        let mut manifest = fixture_manifest();
        manifest.platform = current_platform().into();
        manifest.arch = current_arch().into();
        manifest.kernel_version = "1.0.3".into();
        manifest.runtime_version = "1.0.3-cn.14".into();
        manifest.runtime_revision = 14;
        // Resolving this URL would report a different error. No network is needed.
        manifest.artifact_url = "invalid".into();
        sign_manifest(&key, &mut manifest);
        let previous = std::env::var_os("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);
        let update = prepare_runtime_update(&manifest).await;
        let reinstall = prepare_update(&manifest, true).await;
        if let Some(key) = previous {
            std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", key);
        } else {
            std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        }
        for result in [update, reinstall] {
            assert!(result.unwrap_err().contains("v1.0.3-cn.15"));
        }
    }

    fn fixture_install_record(kernel_version: &str, runtime_revision: u32) -> RuntimeInstallRecord {
        RuntimeInstallRecord {
            schema_version: MANIFEST_SCHEMA_VERSION,
            runtime_version: format!("{kernel_version}-cn.{runtime_revision}"),
            kernel_version: kernel_version.to_string(),
            runtime_flavor: "cn".to_string(),
            runtime_revision,
            platform: current_platform().to_string(),
            arch: current_arch().to_string(),
            path: "/runtime".to_string(),
            executable_path: "/runtime/hermes".to_string(),
            source: "update".to_string(),
            installed_at: "2026-08-22T00:00:00Z".to_string(),
            source_repo: None,
            source_commit: None,
            local_dirty_hash: None,
            artifact_sha256: None,
            previous_runtime_version: None,
        }
    }

    #[tokio::test(flavor = "current_thread")]
    #[serial]
    async fn checkpoint_runs_off_worker_and_allows_cli_reads_of_previous_record() {
        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let mut old = fixture_install_record("0.21.0", 18);
        let executable = root.path().join("hermes");
        fs::write(&executable, "fixture").unwrap();
        old.executable_path = executable.to_string_lossy().into_owned();
        publish_current_record(&old).unwrap();
        let worker = std::thread::current().id();
        let result = publish_blocking(move || {
            let mut next = fixture_install_record("0.21.0", 19);
            next.executable_path.clone_from(&old.executable_path);
            publish_current_record_with(&next, |root, previous, record| {
                assert_ne!(worker, std::thread::current().id());
                assert!(
                    CLI_REFRESH.try_lock().is_ok(),
                    "CLI locked during checkpoint"
                );
                assert_eq!(current_runtime_with_cli().unwrap().0.runtime_revision, 18);
                checkpoint::before_switch(root, previous, record);
            })
            .unwrap();
            RuntimeInstallUpdateResult {
                ok: true,
                installed: Some(next),
                previous: Some(old),
                error: None,
            }
        })
        .await;
        assert!(result.ok, "{:?}", result.error);
        assert_eq!(current_runtime_with_cli().unwrap().0.runtime_revision, 19);
    }

    #[test]
    #[serial]
    fn checkpoint_precedes_changed_runtime_only_and_never_blocks_publication() {
        let root = TempDir::new().unwrap();
        let previous = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());
        let base = root.path().join("hermes-home");
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join("SOUL.md"), "before").unwrap();
        let checkpoint_dir = root.path().join("pre-upgrade-checkpoints");
        let old = fixture_install_record("0.21.0", 18);
        publish_current_record(&old).unwrap();
        publish_current_record(&old).unwrap();
        assert!(!checkpoint_dir.exists());
        let mut next = fixture_install_record("0.21.0", 19);
        publish_current_record(&next).unwrap();
        let first = fs::read_dir(&checkpoint_dir)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert!(first
            .to_string_lossy()
            .ends_with("-0.21.0-cn.18-to-0.21.0-cn.19"));
        assert_eq!(fs::read(first.join("SOUL.md")).unwrap(), b"before");
        next.kernel_version = "0.22.0".into();
        publish_current_record(&next).unwrap();
        assert_eq!(fs::read_dir(&checkpoint_dir).unwrap().count(), 2);
        fs::remove_dir_all(&checkpoint_dir).unwrap();
        fs::write(&checkpoint_dir, "unwritable").unwrap();
        let result = publish_current_record(&old);
        let current = read_json_file::<RuntimeInstallRecord>(&current_record_path()).unwrap();
        if let Some(value) = previous {
            std::env::set_var(RUNTIME_ROOT_ENV, value);
        } else {
            std::env::remove_var(RUNTIME_ROOT_ENV);
        }
        assert!(result.is_ok());
        assert_eq!(current.runtime_version, old.runtime_version);
    }

    #[test]
    fn cli_entrypoints_follow_the_selected_runtime() {
        let dir = TempDir::new().unwrap();
        let old = dir.path().join("old runtime");
        let new = dir.path().join("new runtime");
        let status = |executable: &Path| cli_entrypoint_status(dir.path(), executable);

        assert!(status(&old).values().all(|value| *value == "missing"));
        ensure_hermes_shim(dir.path(), &old).unwrap();
        assert!(status(&old).values().all(|value| *value == "current"));
        assert!(status(&new).values().all(|value| *value == "outdated"));

        ensure_hermes_shim(dir.path(), &new).unwrap();
        assert!(status(&new).values().all(|value| *value == "current"));
        assert!(status(&old).values().all(|value| *value == "outdated"));
    }

    #[test]
    #[serial]
    fn shim_failure_does_not_report_failed_activation_after_record_is_published() {
        let root = TempDir::new().unwrap();
        let previous = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());
        // A file occupies the directory name, reproducing a blocked shim write.
        fs::write(root.path().join("desktop-bin"), b"locked").unwrap();
        let record = fixture_install_record("0.21.0", 19);
        let result = publish_current_record(&record);
        let published = fs::read_to_string(current_record_path()).unwrap();
        if let Some(value) = previous {
            std::env::set_var(RUNTIME_ROOT_ENV, value);
        } else {
            std::env::remove_var(RUNTIME_ROOT_ENV);
        }
        assert!(result.is_ok());
        let published: RuntimeInstallRecord = serde_json::from_str(&published).unwrap();
        assert_eq!(published.runtime_version, record.runtime_version);
    }

    #[test]
    #[serial]
    fn bundled_runtime_downgrade_guard_only_preserves_local_source_and_quarantined_bundle() {
        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let _preserve =
            crate::update_config::UpdateTestEnv::set("HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME", "1");

        let mut bundled = fixture_manifest();
        bundled.kernel_version = "1.0.3".to_string();
        bundled.runtime_version = "1.0.3-cn.15".to_string();
        bundled.runtime_revision = 15;

        // Higher standalone revision must NOT block converging to bundled.
        let mut higher = seed_test_version_on_disk(root.path(), "1.0.3-cn.18", None);
        higher.runtime_revision = 18;
        higher.source = "update".to_string();
        assert!(!bundled_runtime_would_downgrade(&higher, &bundled));

        let mut later_patch = seed_test_version_on_disk(root.path(), "1.0.4-cn.1", None);
        later_patch.kernel_version = "1.0.4".to_string();
        later_patch.runtime_revision = 1;
        later_patch.source = "update".to_string();
        assert!(!bundled_runtime_would_downgrade(&later_patch, &bundled));

        // Development local-source runtime is preserved when preservation is enabled.
        let mut local = seed_test_version_on_disk(root.path(), "dev-local-1.0.3", None);
        local.source = "local-source".to_string();
        assert!(bundled_runtime_would_downgrade(&local, &bundled));
        {
            let _no_preserve = crate::update_config::UpdateTestEnv::set(
                "HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME",
                "0",
            );
            assert!(!bundled_runtime_would_downgrade(&local, &bundled));
        }

        // Quarantined bundled version is skipped while an existing healthy version stays on disk.
        let healthy = seed_test_version_on_disk(root.path(), "1.0.3-cn.14", None);
        quarantine_runtime_version("1.0.3-cn.15", "manual-rollback").unwrap();
        assert!(bundled_runtime_would_downgrade(&healthy, &bundled));

        // If the healthy fallback executable is missing, do not preserve it.
        fs::remove_file(&healthy.executable_path).unwrap();
        assert!(!bundled_runtime_would_downgrade(&healthy, &bundled));

        // Compatibility checks for desktop 1.0 vs 0.9 shells remain intact.
        assert!(validate_manifest_for_shell("1.0.0", &bundled).is_ok());
        assert!(validate_manifest_for_shell("1.0.0", &fixture_manifest()).is_err());
        assert!(validate_manifest_for_shell(SHELL_09, &bundled).is_err());
    }

    #[test]
    #[serial]
    fn h318_p2_release_local_source_is_not_preserved_even_when_bundle_is_quarantined() {
        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let _no_preserve =
            crate::update_config::UpdateTestEnv::set("HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME", "0");

        let mut bundled = fixture_manifest();
        bundled.kernel_version = "1.0.3".to_string();
        bundled.runtime_version = "1.0.3-cn.15".to_string();
        bundled.runtime_revision = 15;
        quarantine_runtime_version("1.0.3-cn.15", "manual-rollback").unwrap();

        let mut local = seed_test_version_on_disk(root.path(), "dev-local-1.0.3", None);
        local.source = "local-source".to_string();

        assert!(
            !bundled_runtime_would_downgrade(&local, &bundled),
            "release build must not preserve stale local-source even if bundled version is quarantined"
        );
    }

    #[test]
    #[serial]
    fn h318_higher_standalone_revision_does_not_block_bundled_convergence() {
        let root = TempDir::new().unwrap();
        let resources = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let mut higher = seed_test_version_on_disk(root.path(), "1.0.3-cn.18", None);
        higher.runtime_revision = 18;
        higher.source = "update".to_string();
        write_json_file(&current_record_path(), &higher).unwrap();

        let bundled_manifest = RuntimeUpdateManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            channel: DEFAULT_CHANNEL.to_string(),
            runtime_version: "1.0.3-cn.15".to_string(),
            kernel_version: "1.0.3".to_string(),
            runtime_flavor: "cn".to_string(),
            runtime_revision: 15,
            platform: current_platform().to_string(),
            arch: current_arch().to_string(),
            artifact_url: "https://example.invalid/runtime.zip".to_string(),
            sha256: "b".repeat(64),
            signature: "sig".to_string(),
            source_repo: "Eynzof/Hermes-CN-Core".to_string(),
            source_commit: "deadbeef".to_string(),
            min_app_version: None,
            created_at: None,
        };
        let bundled_dir = resources.path().join("bundled-runtime");
        fs::create_dir_all(&bundled_dir).unwrap();
        write_json_file(&bundled_manifest_path(&bundled_dir), &bundled_manifest).unwrap();
        fs::write(bundled_artifact_path(&bundled_dir), b"bundled-payload").unwrap();

        assert!(
            !bundled_runtime_would_downgrade(&higher, &bundled_manifest),
            "higher standalone revision must no longer block bundled runtime convergence"
        );
        assert!(
            bundled_replacement_needed(Some(resources.path())),
            "bundled_replacement_needed must converge higher standalone runtime back to bundled"
        );

        // Same version with source != "bundled" also triggers convergence.
        let mut same_ver_update = seed_test_version_on_disk(root.path(), "1.0.3-cn.15", None);
        same_ver_update.source = "update".to_string();
        same_ver_update.artifact_sha256 = Some(bundled_manifest.sha256.clone());
        write_json_file(&current_record_path(), &same_ver_update).unwrap();
        assert!(bundled_replacement_needed(Some(resources.path())));

        // Same version and source == "bundled" with mismatched artifact_sha256 triggers convergence.
        let mut bad_sha = same_ver_update.clone();
        bad_sha.source = "bundled".to_string();
        bad_sha.artifact_sha256 = Some("c".repeat(64));
        write_json_file(&current_record_path(), &bad_sha).unwrap();
        assert!(bundled_replacement_needed(Some(resources.path())));

        // Exact match (version + source == "bundled" + artifact_sha256 + exe present) needs no replacement.
        let mut exact = bad_sha;
        exact.artifact_sha256 = Some(bundled_manifest.sha256.clone());
        write_json_file(&current_record_path(), &exact).unwrap();
        assert!(!bundled_replacement_needed(Some(resources.path())));
    }

    // -------- containment roots --------

    #[test]
    #[serial]
    fn runtime_root_override_moves_the_entire_desktop_runtime_tree() {
        let tmp = TempDir::new().unwrap();
        std::env::set_var(RUNTIME_ROOT_ENV, tmp.path());

        assert_eq!(runtime_root(), tmp.path());
        assert_eq!(hermes_home_dir(), tmp.path().join("hermes-home"));
        assert_eq!(gateway_runtime_dir(), tmp.path().join("gateway-runtime"));
        assert_eq!(
            managed_host_state_dir(),
            tmp.path().join("gateway-runtime").join("host-state")
        );
        assert_ne!(managed_host_state_dir(), gateway_lock_dir());

        std::env::remove_var(RUNTIME_ROOT_ENV);
    }

    // -------- non-override runtime-root policy (decide_non_override_root) --------

    #[test]
    fn decide_root_fresh_windows_install_uses_install_dir() {
        let install = PathBuf::from(r"D:\Hermes\data");
        assert_eq!(
            decide_non_override_root(
                true, // win_release
                None, // no portable marker
                false,
                false, // legacy_has_data
                Some(install.as_path()),
                true, // install_writable
                PathBuf::from(r"C:\AppData\Roaming\cn.org.hermesagent.desktop\runtime"),
            ),
            install,
        );
    }

    #[test]
    fn decide_root_existing_user_keeps_appdata() {
        // In-place upgrade: legacy tree already has data -> never migrate.
        let legacy = PathBuf::from(r"C:\AppData\Roaming\cn.org.hermesagent.desktop\runtime");
        assert_eq!(
            decide_non_override_root(
                true,
                None,
                false,
                true, // legacy_has_data
                Some(Path::new(r"D:\Hermes\data")),
                true,
                legacy.clone(),
            ),
            legacy,
        );
    }

    #[test]
    fn decide_root_non_writable_install_falls_back_to_appdata() {
        let legacy = PathBuf::from(r"C:\AppData\Roaming\cn.org.hermesagent.desktop\runtime");
        assert_eq!(
            decide_non_override_root(
                true,
                None,
                false,
                false,
                Some(Path::new(r"C:\Program Files\Hermes\data")),
                false, // not writable -> fall back to AppData (no regression)
                legacy.clone(),
            ),
            legacy,
        );
    }

    #[test]
    fn decide_root_non_windows_or_debug_always_appdata() {
        let legacy = PathBuf::from("/home/u/.local/share/cn.org.hermesagent.desktop/runtime");
        assert_eq!(
            decide_non_override_root(
                false, // not win_release (macOS / Linux / dev)
                None,
                false,
                false,
                Some(Path::new("/opt/app/data")),
                true,
                legacy.clone(),
            ),
            legacy,
        );
    }

    #[test]
    fn decide_root_unresolvable_exe_falls_back_to_appdata() {
        let legacy = PathBuf::from(r"C:\AppData\Roaming\cn.org.hermesagent.desktop\runtime");
        assert_eq!(
            decide_non_override_root(true, None, false, false, None, true, legacy.clone()),
            legacy,
        );
    }

    // -------- portable mode (marker file next to the exe / .app) --------

    #[test]
    fn decide_root_portable_wins_over_existing_legacy_data() {
        // A portable unzip on a machine that also has an installed copy must
        // use its own `data` dir, never the installed copy's AppData tree.
        let portable = PathBuf::from(r"E:\HermesPortable\data");
        assert_eq!(
            decide_non_override_root(
                true,
                Some(portable.as_path()),
                true,
                true, // legacy_has_data — portable still wins
                Some(Path::new(r"E:\HermesPortable\data")),
                true,
                PathBuf::from(r"C:\AppData\Roaming\cn.org.hermesagent.desktop\runtime"),
            ),
            portable,
        );
    }

    #[test]
    fn decide_root_portable_applies_on_all_platforms() {
        // macOS / Linux / debug builds: the marker is an explicit opt-in and
        // overrides the non-Windows legacy-only policy.
        let portable = PathBuf::from("/Users/u/Desktop/HermesPortable/data");
        assert_eq!(
            decide_non_override_root(
                false, // not win_release
                Some(portable.as_path()),
                true,
                false,
                None,
                false,
                PathBuf::from("/home/u/.local/share/cn.org.hermesagent.desktop/runtime"),
            ),
            portable,
        );
    }

    #[test]
    fn decide_root_portable_not_writable_falls_back() {
        // Read-only media (zip mounted, locked folder): fall back to the
        // regular policy instead of failing.
        let legacy = PathBuf::from("/home/u/.local/share/cn.org.hermesagent.desktop/runtime");
        assert_eq!(
            decide_non_override_root(
                false,
                Some(Path::new("/Volumes/ro/HermesPortable/data")),
                false, // not writable
                false,
                None,
                false,
                legacy.clone(),
            ),
            legacy,
        );
    }

    #[test]
    fn portable_anchor_plain_exe_uses_exe_dir() {
        // Separator-parsing test: use `/` paths so it behaves identically on
        // every host platform (the Windows layout is the same shape).
        assert_eq!(
            portable_anchor_dir_from_exe(Path::new(
                "/unzip/HermesPortable/Hermes Agent CN Desktop.exe"
            )),
            Some(PathBuf::from("/unzip/HermesPortable")),
        );
    }

    #[test]
    fn portable_anchor_macos_app_bundle_uses_app_parent() {
        // The marker cannot live inside the signed .app, so the anchor is the
        // bundle's parent (the unzip folder).
        assert_eq!(
            portable_anchor_dir_from_exe(Path::new(
                "/Users/u/HermesPortable/Hermes Agent CN Desktop.app/Contents/MacOS/hermes-agent-cn-desktop"
            )),
            Some(PathBuf::from("/Users/u/HermesPortable")),
        );
    }

    #[test]
    fn portable_marker_detection_requires_marker_file() {
        // End-to-end anchor probing logic (mirrors PORTABLE_ANCHOR init): a
        // marker beside the exe activates the anchor; its absence does not.
        let tmp = TempDir::new().unwrap();
        let exe = tmp.path().join("hermes.exe");
        fs::write(&exe, b"stub").unwrap();

        let anchor = portable_anchor_dir_from_exe(&exe).unwrap();
        assert!(!anchor.join(PORTABLE_MARKER_FILE).is_file());

        fs::write(anchor.join(PORTABLE_MARKER_FILE), b"portable").unwrap();
        assert!(anchor.join(PORTABLE_MARKER_FILE).is_file());
        assert_eq!(anchor, tmp.path());
    }

    #[test]
    fn dir_is_writable_true_for_creatable_subdir() {
        let tmp = TempDir::new().unwrap();
        assert!(dir_is_writable(&tmp.path().join("data")));
    }

    // -------- sha256_hex --------

    #[test]
    fn sha256_empty_slice() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn sha256_known_vector_abc() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sha256_changes_with_input() {
        assert_ne!(sha256_hex(b"a"), sha256_hex(b"b"));
    }

    // -------- safe_version_segment --------

    #[test]
    fn safe_version_passes_normal_semver() {
        assert_eq!(safe_version_segment("1.2.3").unwrap(), "1.2.3");
    }

    #[test]
    fn safe_version_keeps_prerelease_and_build_metadata() {
        assert_eq!(
            safe_version_segment("1.2.3-alpha+build.5").unwrap(),
            "1.2.3-alpha+build.5"
        );
    }

    #[test]
    fn safe_version_rejects_path_traversal_and_dot_segments() {
        for version in ["../etc/passwd", "..\\etc\\passwd", ".", "..", "a/b", "a\\b"] {
            assert!(
                safe_version_segment(version).is_err(),
                "must reject unsafe runtimeVersion {version:?}"
            );
        }
    }

    #[test]
    fn safe_version_rejects_values_longer_than_120_bytes() {
        let huge = "a".repeat(200);
        assert!(safe_version_segment(&huge).is_err());
    }

    #[test]
    fn safe_version_rejects_empty_non_ascii_and_invalid_characters() {
        for version in ["", "$$$///", "版本-1", "1.0.0 beta"] {
            assert!(
                safe_version_segment(version).is_err(),
                "must reject invalid runtimeVersion {version:?}"
            );
        }
    }

    #[test]
    fn manifest_validation_rejects_unsafe_runtime_version() {
        let mut manifest = fixture_manifest();
        manifest.platform = current_platform().to_string();
        manifest.arch = current_arch().to_string();
        manifest.runtime_version = "..".to_string();

        let error = validate_manifest_for_current_platform(&manifest).unwrap_err();
        assert!(error.contains("版本号不能包含路径"));
    }

    #[tokio::test]
    #[serial]
    async fn runtime_update_rejects_unsafe_version_before_download() {
        let (key, pem) = test_keypair();
        let mut manifest = fixture_manifest();
        manifest.platform = current_platform().to_string();
        manifest.arch = current_arch().to_string();
        manifest.runtime_version = "../../outside".to_string();
        sign_manifest(&key, &mut manifest);
        std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);

        let result = install_runtime_update(Some(manifest)).await;

        std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        assert!(!result.ok);
        assert!(result
            .error
            .as_deref()
            .is_some_and(|error| error.contains("版本号")));
    }

    #[test]
    #[serial]
    fn rollback_rejects_unsafe_previous_runtime_version() {
        let temp = TempDir::new().unwrap();
        let runtime_root = temp.path().join("runtime-root");
        let current_dir = runtime_root.join("versions/current");
        let current_executable = current_dir.join(primary_runtime_name());
        std::fs::create_dir_all(&current_dir).unwrap();
        std::fs::write(&current_executable, b"current").unwrap();
        // With the old `versions.join("..")` behavior, this file made the
        // escaped runtime root look like a valid rollback target.
        std::fs::write(runtime_root.join(primary_runtime_name()), b"outside").unwrap();
        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);

        let current = RuntimeInstallRecord {
            schema_version: MANIFEST_SCHEMA_VERSION,
            runtime_version: "current".to_string(),
            kernel_version: "1.0.0".to_string(),
            runtime_flavor: "cn".to_string(),
            runtime_revision: 1,
            platform: current_platform().to_string(),
            arch: current_arch().to_string(),
            path: current_dir.to_string_lossy().to_string(),
            executable_path: current_executable.to_string_lossy().to_string(),
            source: "update".to_string(),
            installed_at: chrono_now(),
            source_repo: None,
            source_commit: None,
            local_dirty_hash: None,
            artifact_sha256: None,
            previous_runtime_version: Some("..".to_string()),
        };
        write_json_file(&current_record_path(), &current).unwrap();

        let result = rollback_candidate();
        let after = read_current_record();

        std::env::remove_var(RUNTIME_ROOT_ENV);
        assert!(!result.ok);
        assert!(result
            .error
            .as_deref()
            .is_some_and(|error| error.contains("上一版本内核的版本号无效")));
        assert_eq!(
            after.map(|record| record.runtime_version),
            Some("current".to_string())
        );
    }

    #[test]
    #[serial]
    fn existing_runtime_target_must_stay_inside_versions_root() {
        let temp = TempDir::new().unwrap();
        let runtime_root = temp.path().join("runtime-root");
        let versions = runtime_root.join("versions");
        std::fs::create_dir_all(&versions).unwrap();
        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);

        let error = validate_runtime_target(&versions).unwrap_err();

        std::env::remove_var(RUNTIME_ROOT_ENV);
        assert!(error.contains("版本目录以外"));
        assert!(versions.exists());
    }

    #[cfg(unix)]
    #[test]
    #[serial]
    fn managed_runtime_subdirs_must_not_be_symlinked_outside_root() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().unwrap();
        let runtime_root = temp.path().join("runtime-root");
        let outside = temp.path().join("outside-versions");
        std::fs::create_dir_all(&runtime_root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        symlink(&outside, runtime_root.join("versions")).unwrap();
        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);

        let error = ensure_managed_subdir(&versions_root(), "版本").unwrap_err();

        std::env::remove_var(RUNTIME_ROOT_ENV);
        assert!(error.contains("超出内核目录范围"));
        assert!(outside.exists());
    }

    #[cfg(unix)]
    #[test]
    #[serial]
    fn runtime_cache_must_not_overwrite_symlink_target() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().unwrap();
        let runtime_root = temp.path().join("runtime-root");
        let downloads = runtime_root.join("downloads");
        let outside = temp.path().join("outside.zip");
        std::fs::create_dir_all(&downloads).unwrap();
        std::fs::write(&outside, b"preserve").unwrap();
        let cache_target = downloads.join("1.2.3.zip");
        symlink(&outside, &cache_target).unwrap();
        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);

        let error = prepare_runtime_cache_target(&cache_target).unwrap_err();

        std::env::remove_var(RUNTIME_ROOT_ENV);
        assert!(error.contains("内核缓存文件是符号链接"));
        assert_eq!(std::fs::read(outside).unwrap(), b"preserve");
    }

    #[test]
    #[serial]
    fn read_current_record_migrates_legacy_local_source_schema() {
        let tmp = TempDir::new().unwrap();
        std::env::set_var(RUNTIME_ROOT_ENV, tmp.path());

        let runtime_version = "dev-local-0.14.0-abcdef123456-dirty-deadbeef0000";
        let runtime_dir = tmp.path().join("versions").join(runtime_version);
        let exe = runtime_dir.join("venv").join("bin").join("hermes");
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, "#!/bin/sh\n").unwrap();
        fs::write(
            runtime_dir.join(MANIFEST_FILE),
            r#"{"kind":"local-source-runtime","projectVersion":"0.14.0"}"#,
        )
        .unwrap();
        fs::write(
            current_record_path(),
            serde_json::to_string_pretty(&serde_json::json!({
                "version": runtime_version,
                "platform": current_platform(),
                "arch": current_arch(),
                "path": runtime_dir.display().to_string(),
                "executablePath": exe.display().to_string(),
                "source": "local-source",
                "installedAt": "2026-05-19T00:00:00.000Z",
                "upstreamRepo": "/repo/hermes-agent-cn",
                "upstreamCommit": "abcdef1234567890",
                "localDirtyHash": "deadbeef0000",
                "artifactSha256": null,
                "previousVersion": "0.13.0",
            }))
            .unwrap()
                + "\n",
        )
        .unwrap();

        let record = read_current_record().expect("legacy record should migrate");
        assert_eq!(record.schema_version, MANIFEST_SCHEMA_VERSION);
        assert_eq!(record.runtime_version, runtime_version);
        assert_eq!(record.kernel_version, "0.14.0");
        assert_eq!(record.runtime_flavor, "cn-local");
        assert_eq!(record.source_repo.as_deref(), Some("/repo/hermes-agent-cn"));
        assert_eq!(record.source_commit.as_deref(), Some("abcdef1234567890"));
        assert_eq!(record.previous_runtime_version.as_deref(), Some("0.13.0"));

        let rewritten = fs::read_to_string(current_record_path()).unwrap();
        assert!(rewritten.contains(r#""schemaVersion": 2"#));
        assert!(rewritten.contains(r#""runtimeVersion": "dev-local-0.14.0"#));
        assert!(!rewritten.contains(r#""upstreamRepo""#));

        std::env::remove_var(RUNTIME_ROOT_ENV);
    }

    fn long_running_command() -> Command {
        let mut cmd = if cfg!(target_os = "windows") {
            let mut cmd = Command::new("cmd");
            cmd.args(["/C", "ping -n 6 127.0.0.1"]);
            cmd
        } else {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "sleep 5"]);
            cmd
        };
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
        cmd
    }

    #[tokio::test]
    async fn smoke_child_timeout_kills_hung_process() {
        let child = long_running_command().spawn().expect("spawn sleep command");
        let err = wait_for_smoke_child(child, Duration::from_millis(50))
            .await
            .expect_err("hung smoke child should time out");
        assert!(err.contains("启动验证超时"), "unexpected error: {err}");
    }

    #[test]
    #[serial]
    fn smoke_timeout_defaults_to_180s_and_honors_env_override() {
        std::env::remove_var("HERMES_RUNTIME_SMOKE_TIMEOUT_SECS");
        assert_eq!(smoke_timeout(), Duration::from_secs(180));

        std::env::set_var("HERMES_RUNTIME_SMOKE_TIMEOUT_SECS", "300");
        assert_eq!(smoke_timeout(), Duration::from_secs(300));

        // Garbage and out-of-range values fall back to sane bounds.
        std::env::set_var("HERMES_RUNTIME_SMOKE_TIMEOUT_SECS", "not-a-number");
        assert_eq!(smoke_timeout(), Duration::from_secs(180));
        std::env::set_var("HERMES_RUNTIME_SMOKE_TIMEOUT_SECS", "5");
        assert_eq!(
            smoke_timeout(),
            Duration::from_secs(10),
            "clamped to minimum"
        );
        std::env::set_var("HERMES_RUNTIME_SMOKE_TIMEOUT_SECS", "99999");
        assert_eq!(
            smoke_timeout(),
            Duration::from_secs(10 * 60),
            "clamped to maximum"
        );

        std::env::remove_var("HERMES_RUNTIME_SMOKE_TIMEOUT_SECS");
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn smoke_check_uses_executable_directory_and_disposable_home() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let root = dir.path().join("runtime-root");
        std::env::set_var(RUNTIME_ROOT_ENV, &root);
        let executable = dir.path().join(primary_runtime_name());
        std::fs::write(
            &executable,
            b"#!/bin/sh\n[ -f smoke-marker.txt ] || exit 42\n[ -d \"$HERMES_HOME\" ] || exit 43\necho seeded > \"$HERMES_HOME/SOUL.md\"\nprintf %s \"$HERMES_HOME\" > used-home.txt\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("smoke-marker.txt"), b"ok").unwrap();
        let mut perms = std::fs::metadata(&executable).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&executable, perms).unwrap();

        let result = smoke_check_runtime(&executable).await;
        std::env::remove_var(RUNTIME_ROOT_ENV);
        result.expect("smoke check should use executable parent as cwd");

        let used = PathBuf::from(fs::read_to_string(dir.path().join("used-home.txt")).unwrap());
        assert!(used.starts_with(&root), "{}", used.display());
        assert!(!used.exists(), "the disposable home must be removed");
        assert!(!root.join("hermes-home").exists());
    }

    /// The entrypoint must not fall back to the official install's data directory, and must
    /// keep the HERMES_HOME of a profile chosen by the caller.
    #[cfg(unix)]
    #[test]
    fn cli_entrypoint_defaults_to_the_desktop_home() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("it's root");
        let bin = root.join("desktop-bin");
        fs::create_dir_all(&bin).unwrap();
        let exe = root.join("kernel");
        fs::write(
            &exe,
            "#!/bin/sh\nprintf '%s|%s|%s' \"$HERMES_HOME\" \"$HERMES_GATEWAY_RUNTIME_DIR\" \"$1\"\n",
        )
        .unwrap();
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        ensure_hermes_shim(&bin, &exe).unwrap();
        let run = |home: Option<&str>| {
            let mut cmd = std::process::Command::new(bin.join("hermes"));
            cmd.arg("a b")
                .env_remove("HERMES_HOME")
                .env_remove("HERMES_GATEWAY_RUNTIME_DIR");
            if let Some(home) = home {
                cmd.env("HERMES_HOME", home);
            }
            String::from_utf8(cmd.output().unwrap().stdout).unwrap()
        };
        assert_eq!(
            run(None),
            format!(
                "{}|{}|a b",
                root.join("hermes-home").display(),
                root.join("gateway-runtime").display()
            )
        );
        assert_eq!(run(Some("/other/profile")), "/other/profile||a b");
    }

    /// Every direct kernel launch must choose its data directory explicitly.
    #[test]
    fn every_kernel_launch_sets_hermes_home() {
        let mut launches = 0;
        for (name, source) in [
            ("runtime.rs", include_str!("runtime.rs")),
            ("managed_gateway.rs", include_str!("managed_gateway.rs")),
        ] {
            let source = source.replace("\r\n", "\n");
            let source = source.split("#[cfg(test)]\nmod tests").next().unwrap();
            for (at, _) in source.match_indices("Command::new(") {
                let target = source[at..].split(')').next().unwrap();
                if !target.contains("executable_path") && !target.ends_with("&program") {
                    continue;
                }
                launches += 1;
                let body = source[at..].split("\n}\n").next().unwrap();
                assert!(
                    body.contains("\"HERMES_HOME\""),
                    "{name}: {target}) starts the kernel without HERMES_HOME"
                );
            }
        }
        assert_eq!(
            launches, 2,
            "kernel launch added or moved: check HERMES_HOME"
        );
    }

    #[test]
    #[serial]
    fn runtime_staging_reaps_only_orphans_and_protects_nested_installs() {
        let temp = TempDir::new().unwrap();
        let old = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, temp.path());
        let versions = versions_root();
        let stale = versions.join(".installing-aa23Bb");
        let version = versions.join("1.0.3-cn.16");
        let other = versions.join(".installing-ui-aa23Bb");
        let file = versions.join(".installing-123456");
        for dir in [&stale, &version, &other] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(&file, "keep").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&version, versions.join(".installing-link12")).unwrap();
            std::os::unix::fs::symlink(&version, stale.join("inner")).unwrap();
        }
        let active = create_runtime_staging_dir().unwrap();
        let nested = create_runtime_staging_dir().unwrap();
        if let Some(old) = old {
            std::env::set_var(RUNTIME_ROOT_ENV, old);
        } else {
            std::env::remove_var(RUNTIME_ROOT_ENV);
        }
        assert!(!stale.exists());
        assert!(active.path().is_dir() && nested.path().is_dir());
        assert!(version.is_dir() && other.is_dir() && file.is_file());
        #[cfg(unix)]
        assert!(versions.join(".installing-link12").is_symlink());
    }

    #[test]
    #[serial]
    fn startup_reaps_both_trees_but_preserves_active_ui_and_recovery_backup() {
        let temp = TempDir::new().unwrap();
        let old = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, temp.path());
        let ui = temp.path().join("ui/versions");
        let backup = versions_root().join(".installing-old123/previous");
        let stale = versions_root().join(".installing-bad123");
        fs::create_dir_all(&backup).unwrap();
        fs::create_dir_all(&stale).unwrap();
        fs::create_dir_all(&ui).unwrap();
        let active = StagingDir::create(&ui, ".installing-ui-").unwrap();
        let ui_stale = ui.join(".installing-ui-123abc");
        fs::create_dir_all(&ui_stale).unwrap();
        cleanup_staging_dirs();
        let protected = active.path().exists() && ui_stale.exists();
        drop(active);
        cleanup_staging_dirs();
        if let Some(old) = old {
            std::env::set_var(RUNTIME_ROOT_ENV, old);
        } else {
            std::env::remove_var(RUNTIME_ROOT_ENV);
        }
        assert!(protected);
        assert!(!stale.exists() && !ui_stale.exists());
        assert!(backup.exists());
    }

    #[test]
    #[serial]
    #[cfg(unix)]
    fn startup_skips_symlinked_versions_and_ui_roots() {
        let temp = TempDir::new().unwrap();
        let old = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, temp.path());
        let outside = TempDir::new().unwrap();
        let stale = outside.path().join("versions/.installing-ABC123");
        let ui_stale = outside.path().join("versions/.installing-ui-ABC123");
        fs::create_dir_all(&stale).unwrap();
        fs::create_dir_all(&ui_stale).unwrap();
        std::os::unix::fs::symlink(outside.path().join("versions"), versions_root()).unwrap();
        std::os::unix::fs::symlink(outside.path(), temp.path().join("ui")).unwrap();
        cleanup_staging_dirs();
        std::env::set_var(RUNTIME_ROOT_ENV, temp.path().join("ui"));
        cleanup_staging_dirs();
        if let Some(old) = old {
            std::env::set_var(RUNTIME_ROOT_ENV, old);
        } else {
            std::env::remove_var(RUNTIME_ROOT_ENV);
        }
        assert!(stale.is_dir() && ui_stale.is_dir());
        assert!(!outside.path().join("versions/.staging.lock").exists());
    }

    #[test]
    #[serial]
    fn failed_record_write_restores_previous_runtime_and_cleans_staging() {
        let root = TempDir::new().unwrap();
        let old = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());
        let manifest = fixture_manifest();
        let target = versions_root().join(&manifest.runtime_version);
        let staging = create_runtime_staging_dir().unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(target.join("runtime"), "old").unwrap();
        fs::write(staging.path().join("runtime"), "new").unwrap();
        // Fail after both directory moves, while publishing the pointer.
        fs::create_dir(current_record_path()).unwrap();
        let result = StagedRuntime {
            staging,
            target: target.clone(),
            executable: "runtime".into(),
            manifest,
            source: "bundled",
        }
        .swap();
        if let Some(value) = old {
            std::env::set_var(RUNTIME_ROOT_ENV, value);
        } else {
            std::env::remove_var(RUNTIME_ROOT_ENV);
        }
        assert!(result.unwrap_err().contains("current.json"));
        assert_eq!(fs::read_to_string(target.join("runtime")).unwrap(), "old");
        assert!(fs::read_dir(root.path().join("versions"))
            .unwrap()
            .all(|entry| {
                !entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(RUNTIME_STAGING_PREFIX)
            }));
    }

    #[test]
    #[serial]
    fn runtime_staging_dir_lives_under_versions_root() {
        let dir = TempDir::new().unwrap();
        let runtime_root = dir.path().join("runtime-root");
        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);

        let staging = create_runtime_staging_dir().expect("staging dir should be created");
        let staging_path = staging.path().to_path_buf();

        std::env::remove_var(RUNTIME_ROOT_ENV);

        assert!(
            staging_path.starts_with(runtime_root.join("versions")),
            "staging path should stay in runtime versions tree: {}",
            staging_path.display()
        );
    }

    // -------- signature_payload --------

    #[test]
    fn signature_payload_has_stable_field_order() {
        let m = fixture_manifest();
        let payload = String::from_utf8(signature_payload(&m)).unwrap();
        let lines: Vec<&str> = payload.split('\n').collect();
        assert_eq!(
            lines,
            vec![
                "2",                           // schema_version
                "stable",                      // channel
                "0.21.0-cn.1",                 // runtime_version
                "0.21.0",                      // kernel_version
                "cn",                          // runtime_flavor
                "1",                           // runtime_revision
                "linux",                       // platform
                "x64",                         // arch
                "https://example.com/foo.zip", // artifact_url
                "deadbeef",                    // sha256
                "owner/repo",                  // source_repo
                "abc123",                      // source_commit
            ]
        );
    }

    #[test]
    fn signature_payload_differs_when_any_field_changes() {
        let baseline = signature_payload(&fixture_manifest());
        let mut m = fixture_manifest();
        m.sha256 = "tampered".to_string();
        assert_ne!(signature_payload(&m), baseline);
        let mut m2 = fixture_manifest();
        m2.artifact_url = "https://attacker.com/x.zip".to_string();
        assert_ne!(signature_payload(&m2), baseline);
    }

    // -------- verify_signature_with_key --------

    #[test]
    fn verify_accepts_valid_signature() {
        let (key, pem) = test_keypair();
        let mut m = fixture_manifest();
        sign_manifest(&key, &mut m);
        verify_signature_with_key(&m, &pem).expect("should verify");
    }

    #[test]
    fn verify_rejects_tampered_version() {
        let (key, pem) = test_keypair();
        let mut m = fixture_manifest();
        sign_manifest(&key, &mut m);
        m.runtime_version = "9.9.9-cn.1".to_string();
        let err = verify_signature_with_key(&m, &pem).unwrap_err();
        assert!(err.contains("签名"));
    }

    #[test]
    fn verify_rejects_tampered_sha256() {
        let (key, pem) = test_keypair();
        let mut m = fixture_manifest();
        sign_manifest(&key, &mut m);
        m.sha256 = "0000".to_string();
        assert!(verify_signature_with_key(&m, &pem).is_err());
    }

    #[test]
    fn verify_rejects_tampered_artifact_url() {
        let (key, pem) = test_keypair();
        let mut m = fixture_manifest();
        sign_manifest(&key, &mut m);
        m.artifact_url = "https://attacker.example/x.zip".to_string();
        assert!(verify_signature_with_key(&m, &pem).is_err());
    }

    #[test]
    fn verify_rejects_invalid_signature_base64() {
        let (_, pem) = test_keypair();
        let mut m = fixture_manifest();
        m.signature = "!!!not base64!!!".to_string();
        let err = verify_signature_with_key(&m, &pem).unwrap_err();
        assert!(err.contains("更新签名编码无效"));
    }

    #[test]
    fn verify_rejects_signature_from_different_key() {
        let (key_a, _) = test_keypair();
        // Use a different key for verification
        let key_b = SigningKey::from_bytes(&[42u8; 32]);
        let pem_b = key_b
            .verifying_key()
            .to_public_key_pem(ed25519_dalek::pkcs8::spki::der::pem::LineEnding::LF)
            .unwrap();
        let mut m = fixture_manifest();
        sign_manifest(&key_a, &mut m);
        assert!(verify_signature_with_key(&m, &pem_b).is_err());
    }

    #[test]
    fn verify_rejects_too_short_der() {
        let bad_pem = "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n";
        let m = fixture_manifest();
        let err = verify_signature_with_key(&m, bad_pem).unwrap_err();
        assert!(err.contains("更新签名公钥格式无效"));
    }

    #[test]
    fn verify_rejects_raw_key_pem_without_spki_envelope() {
        let (key, pem) = test_keypair();
        let mut m = fixture_manifest();
        sign_manifest(&key, &mut m);

        let raw_key_pem = format!(
            "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----\n",
            base64::engine::general_purpose::STANDARD.encode(key.verifying_key().to_bytes())
        );
        assert!(verify_signature_with_key(&m, &pem).is_ok());
        let err = verify_signature_with_key(&m, &raw_key_pem).unwrap_err();
        assert!(err.contains("更新签名公钥格式无效"));
    }

    #[test]
    fn verify_rejects_malformed_pem_base64() {
        let bad_pem = "-----BEGIN PUBLIC KEY-----\n!!!\n-----END PUBLIC KEY-----\n";
        let m = fixture_manifest();
        let err = verify_signature_with_key(&m, bad_pem).unwrap_err();
        assert!(err.contains("更新签名公钥格式无效"));
    }

    // -------- extract_zip --------

    fn write_zip(out: &Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(out).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, content) in entries {
            writer.start_file(*name, opts).unwrap();
            writer.write_all(content).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn extract_zip_normal_files() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("ok.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();
        write_zip(&zip_path, &[("foo.txt", b"hello"), ("bin/x", b"binary")]);

        extract_zip(&zip_path, &dest).unwrap();

        assert_eq!(std::fs::read(dest.join("foo.txt")).unwrap(), b"hello");
        assert_eq!(std::fs::read(dest.join("bin/x")).unwrap(), b"binary");
    }

    #[test]
    fn extract_zip_enforces_cumulative_size_for_selected_bundle_limit() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("bundle.zip");
        write_zip(&zip_path, &[("first", b"12345"), ("second", b"67890")]);
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let err = extract_zip_with_limit(&zip_path, &dest, 9).unwrap_err();
        assert!(err.contains("解压后大小超过上限"));
        assert!(!dest.join("second").exists());

        extract_zip_with_limit(&zip_path, &dest, 10).unwrap();
        assert_eq!(std::fs::read(dest.join("second")).unwrap(), b"67890");
    }

    #[test]
    fn extract_zip_rejects_path_traversal() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("evil.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();
        write_zip(&zip_path, &[("../escape.txt", b"hacked")]);

        let err = extract_zip(&zip_path, &dest).unwrap_err();
        assert!(
            err.contains("不安全的路径") || err.contains("超出解压目录"),
            "unexpected error: {}",
            err
        );
        assert!(!dir.path().join("escape.txt").exists());
    }

    #[test]
    fn extract_zip_rejects_too_many_files() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("bomb.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        // Push one more real file entry than the supported payload limit.
        for i in 0..=MAX_ZIP_FILES {
            writer.start_file(format!("f{}", i), opts).unwrap();
        }
        writer.finish().unwrap();

        let err = extract_zip(&zip_path, &dest).unwrap_err();
        assert_eq!(
            err,
            format!(
                "压缩包有 {} 个文件，超过上限 {}",
                MAX_ZIP_FILES + 1,
                MAX_ZIP_FILES
            )
        );
    }

    #[test]
    fn zip_file_limit_does_not_count_directory_records() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("directories.zip");
        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();

        for i in 0..MAX_ZIP_FILES {
            writer.start_file(format!("f{}", i), opts).unwrap();
        }
        writer.add_directory("metadata/", opts).unwrap();
        writer.finish().unwrap();

        let file = std::fs::File::open(&zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        assert_eq!(
            validate_zip_entry_counts(&mut archive).unwrap(),
            (MAX_ZIP_FILES + 1, MAX_ZIP_FILES)
        );
    }

    #[test]
    fn validate_zip_entry_counts_accepts_cn20_windows_runtime_scale() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("cn20-win-scale.zip");
        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();

        // Exceeds the previous 10,000-file ceiling that rejected cn.20's
        // Windows archive (~10,048 regular files after LGPL .py expansion).
        for i in 0..10_500usize {
            writer
                .start_file(format!("_internal/f{}.py", i), opts)
                .unwrap();
        }
        for i in 0..1_500usize {
            writer
                .add_directory(format!("_internal/d{}/", i), opts)
                .unwrap();
        }
        writer.finish().unwrap();

        let file = std::fs::File::open(&zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        assert_eq!(
            validate_zip_entry_counts(&mut archive).unwrap(),
            (12_000, 10_500)
        );
    }

    #[test]
    fn extract_zip_rejects_too_many_directory_entries() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("directory-bomb.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        for i in 0..=MAX_ZIP_ENTRIES {
            writer.add_directory(format!("d{}/", i), opts).unwrap();
        }
        writer.finish().unwrap();

        let err = extract_zip(&zip_path, &dest).unwrap_err();
        assert_eq!(
            err,
            format!(
                "压缩包有 {} 个条目，超过上限 {}",
                MAX_ZIP_ENTRIES + 1,
                MAX_ZIP_ENTRIES
            )
        );
    }

    #[test]
    #[ignore = "release workflow provides HERMES_RELEASE_RUNTIME_ZIP"]
    fn release_runtime_zip_extracts_with_installer() {
        let zip_path = std::env::var_os("HERMES_RELEASE_RUNTIME_ZIP")
            .map(PathBuf::from)
            .expect("HERMES_RELEASE_RUNTIME_ZIP must point to the staged runtime archive");
        verify_runtime_zip_archive(&zip_path).expect("runtime zip should extract with executable");
    }

    #[test]
    fn verify_runtime_zip_cli_accepts_valid_archive_and_rejects_missing_executable() {
        let dir = TempDir::new().unwrap();
        let valid_zip = dir.path().join("valid-runtime.zip");
        let report_ok = dir.path().join("ok.json");
        {
            let file = fs::File::create(&valid_zip).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
            let exe_name = format!("hermes-runtime/{}", runtime_binary_names()[0]);
            writer.start_file(exe_name, opts).unwrap();
            writer.write_all(b"#!/bin/sh\necho ok\n").unwrap();
            writer.finish().unwrap();
        }
        assert_eq!(
            verify_runtime_zip_cli_from_args([
                "--verify-runtime-zip",
                valid_zip.to_str().unwrap(),
                "--report",
                report_ok.to_str().unwrap(),
            ]),
            Some(0)
        );
        let parsed: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&report_ok).unwrap()).unwrap();
        assert_eq!(parsed["ok"], true);

        let empty_zip = dir.path().join("empty-runtime.zip");
        let report_err = dir.path().join("err.json");
        {
            let file = fs::File::create(&empty_zip).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default().unix_permissions(0o644);
            writer.start_file("readme.txt", opts).unwrap();
            writer.write_all(b"no executable here").unwrap();
            writer.finish().unwrap();
        }
        assert_eq!(
            verify_runtime_zip_cli_from_args([
                "--verify-runtime-zip",
                empty_zip.to_str().unwrap(),
                "--report",
                report_err.to_str().unwrap(),
            ]),
            Some(1)
        );
        let parsed_err: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&report_err).unwrap()).unwrap();
        assert_eq!(parsed_err["ok"], false);
        assert_eq!(verify_runtime_zip_cli_from_args(["--other-flag"]), None);
    }

    #[cfg(unix)]
    #[test]
    fn extract_zip_preserves_unix_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("perms.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
        writer.start_file("script.sh", opts).unwrap();
        writer.write_all(b"#!/bin/sh\necho hi").unwrap();
        writer.finish().unwrap();

        extract_zip(&zip_path, &dest).unwrap();

        let mode = std::fs::metadata(dest.join("script.sh"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o755);
    }

    #[cfg(unix)]
    #[test]
    fn extract_zip_preserves_unix_symlinks() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("symlink.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let file_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o644);
        writer.start_file("target.txt", file_opts).unwrap();
        writer.write_all(b"target").unwrap();
        let link_opts = zip::write::SimpleFileOptions::default();
        writer
            .add_symlink("link.txt", "target.txt", link_opts)
            .unwrap();
        writer.finish().unwrap();

        extract_zip(&zip_path, &dest).unwrap();

        assert_eq!(
            std::fs::read_link(dest.join("link.txt")).unwrap(),
            PathBuf::from("target.txt")
        );
        assert_eq!(std::fs::read(dest.join("link.txt")).unwrap(), b"target");
    }

    #[cfg(unix)]
    #[test]
    fn extract_zip_rejects_unsafe_symlink_targets() {
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("symlink.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        writer
            .add_symlink("link.txt", "../escape.txt", opts)
            .unwrap();
        writer.finish().unwrap();

        let err = extract_zip(&zip_path, &dest).unwrap_err();
        assert!(
            err.contains("不安全的符号链接"),
            "unexpected error: {}",
            err
        );
        assert!(!dest.join("link.txt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn extract_zip_allows_relative_symlink_into_sibling_subtree() {
        // Regression: Node.js ships `bin/corepack` ->
        // `../lib/node_modules/corepack/dist/corepack.js`. The `..` is safe —
        // it resolves to a file still inside the extraction dir — and must not
        // be rejected, otherwise the bundled runtime fails to install on first
        // launch (macOS ships the runtime as a zip).
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("node.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let file_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o644);
        writer
            .start_file("lib/node_modules/corepack/dist/corepack.js", file_opts)
            .unwrap();
        writer.write_all(b"console.log('corepack')").unwrap();
        let link_opts = zip::write::SimpleFileOptions::default();
        writer
            .add_symlink(
                "bin/corepack",
                "../lib/node_modules/corepack/dist/corepack.js",
                link_opts,
            )
            .unwrap();
        writer.finish().unwrap();

        extract_zip(&zip_path, &dest).unwrap();

        assert_eq!(
            std::fs::read_link(dest.join("bin/corepack")).unwrap(),
            PathBuf::from("../lib/node_modules/corepack/dist/corepack.js")
        );
        // Reading through the link must reach the real file inside `dest`.
        assert_eq!(
            std::fs::read(dest.join("bin/corepack")).unwrap(),
            b"console.log('corepack')"
        );
    }

    #[cfg(unix)]
    #[test]
    fn extract_zip_rejects_symlink_climbing_out_via_subtree() {
        // A nested symlink whose `..` chain still escapes `dest` must be
        // rejected even though it starts inside a subtree.
        let dir = TempDir::new().unwrap();
        let zip_path = dir.path().join("evil.zip");
        let dest = dir.path().join("out");
        std::fs::create_dir_all(&dest).unwrap();

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        writer
            .add_symlink("bin/escape", "../../escape.txt", opts)
            .unwrap();
        writer.finish().unwrap();

        let err = extract_zip(&zip_path, &dest).unwrap_err();
        assert!(
            err.contains("不安全的符号链接"),
            "unexpected error: {}",
            err
        );
        assert!(!dest.join("bin/escape").exists());
    }

    // -------- copy_dir_all --------

    #[test]
    fn copy_dir_all_copies_nested_tree() {
        let dir = TempDir::new().unwrap();
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        std::fs::create_dir_all(src.join("a/b")).unwrap();
        std::fs::write(src.join("top.txt"), b"top").unwrap();
        std::fs::write(src.join("a/mid.txt"), b"mid").unwrap();
        std::fs::write(src.join("a/b/leaf.txt"), b"leaf").unwrap();

        copy_dir_all(&src, &dst).unwrap();

        assert_eq!(std::fs::read(dst.join("top.txt")).unwrap(), b"top");
        assert_eq!(std::fs::read(dst.join("a/mid.txt")).unwrap(), b"mid");
        assert_eq!(std::fs::read(dst.join("a/b/leaf.txt")).unwrap(), b"leaf");
    }

    #[test]
    fn copy_dir_all_creates_empty_destination() {
        let dir = TempDir::new().unwrap();
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        std::fs::create_dir_all(&src).unwrap();
        copy_dir_all(&src, &dst).unwrap();
        assert!(dst.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn copy_dir_all_preserves_symlinks() {
        let dir = TempDir::new().unwrap();
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("target.txt"), b"target").unwrap();
        std::os::unix::fs::symlink("target.txt", src.join("link.txt")).unwrap();

        copy_dir_all(&src, &dst).unwrap();

        assert_eq!(
            std::fs::read_link(dst.join("link.txt")).unwrap(),
            PathBuf::from("target.txt")
        );
        assert_eq!(std::fs::read(dst.join("link.txt")).unwrap(), b"target");
    }

    // -------- sync_bundled_skills_from_resource --------

    #[test]
    #[serial]
    fn curated_skills_require_a_manifest_and_never_reach_core() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let curated = resource.join(CURATED_SKILLS_RESOURCE_DIR);
        let core = resource.join(BUNDLED_SKILLS_RESOURCE_DIR);
        let runtime = dir.path().join("runtime");
        for (root, name) in [(&core, "official"), (&curated, "community")] {
            fs::create_dir_all(root.join(name)).unwrap();
            fs::write(root.join(name).join("SKILL.md"), name).unwrap();
        }
        let previous = [
            RUNTIME_ROOT_ENV,
            CURATED_SKILLS_OVERRIDE,
            "HERMES_DESKTOP_BUNDLED_SKILLS_DIR",
        ]
        .map(|key| (key, std::env::var_os(key)));
        std::env::set_var(RUNTIME_ROOT_ENV, dir.path());
        std::env::remove_var(CURATED_SKILLS_OVERRIDE);
        std::env::remove_var("HERMES_DESKTOP_BUNDLED_SKILLS_DIR");
        assert_eq!(bundled_curated_skills_dir(Some(&resource)), None);
        fs::write(curated.join(MANIFEST_FILE), "{}").unwrap();
        assert_eq!(
            bundled_curated_skills_dir(Some(&resource)).as_ref(),
            Some(&curated)
        );
        std::env::set_var(CURATED_SKILLS_OVERRIDE, &curated);
        assert_eq!(bundled_curated_skills_dir(None).as_ref(), Some(&curated));
        for invalid in [&curated, &resource] {
            std::env::set_var("HERMES_DESKTOP_BUNDLED_SKILLS_DIR", invalid);
            assert_eq!(bundled_skills_dir(Some(&resource)).as_ref(), Some(&core));
        }

        let synced = sync_bundled_skills_from_resource(Some(&resource), &runtime).unwrap();
        let exe = runtime.join("hermes.exe");
        fs::write(&exe, b"").unwrap();
        write_test_current_record(&exe);
        let exported = crate::process::managed_env::bundled_env()
            .find(|(key, _)| *key == "HERMES_BUNDLED_SKILLS")
            .and_then(|(_, path)| path);
        for (key, value) in previous {
            if let Some(value) = value {
                std::env::set_var(key, value);
            } else {
                std::env::remove_var(key);
            }
        }
        assert_eq!(exported, synced);
        let path = exported.unwrap();
        assert_eq!(path, runtime.join("_internal/skills"));
        assert!(path.join("official/SKILL.md").is_file());
        assert!(!path.join("community").exists());
        assert!(!path.join(MANIFEST_FILE).exists());
    }

    #[test]
    fn sync_bundled_skills_from_resource_copies_tree() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let skills = resource
            .join(BUNDLED_SKILLS_RESOURCE_DIR)
            .join("creative")
            .join("demo");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(skills.join("SKILL.md"), b"---\nname: demo\n---\n").unwrap();
        std::fs::write(skills.join("helper.txt"), b"helper").unwrap();

        let target = sync_bundled_skills_from_resource(Some(&resource), &runtime)
            .unwrap()
            .unwrap();

        assert_eq!(target, runtime.join("_internal").join("skills"));
        assert!(target
            .join("creative")
            .join("demo")
            .join("SKILL.md")
            .is_file());
        assert_eq!(
            std::fs::read(target.join("creative").join("demo").join("helper.txt")).unwrap(),
            b"helper"
        );
    }

    #[test]
    fn sync_bundled_skills_from_resource_requires_skill_markdown() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let skills = resource.join(BUNDLED_SKILLS_RESOURCE_DIR).join("empty");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(&skills).unwrap();

        let err = sync_bundled_skills_from_resource(Some(&resource), &runtime).unwrap_err();

        assert!(err.contains("缺少 SKILL.md"), "unexpected error: {err}");
        assert!(!runtime.join("_internal").join("skills").exists());
    }

    pub(crate) fn stage_test_plugin(bundled: &Path, code: &str) -> serde_json::Value {
        let stage = bundled.join(STAGED_USER_PLUGINS);
        let package = stage.join("__payload__/example");
        fs::create_dir_all(&package).unwrap();
        let mut hash = Sha256::new();
        for (file, data) in [
            ("__init__.py", ""),
            ("installer.py", code),
            ("plugin.yaml", "name: example\n"),
        ] {
            fs::write(package.join(file), data).unwrap();
            hash.update(file.as_bytes());
            hash.update([0]);
            hash.update(Sha256::digest(data));
        }
        let manifest = serde_json::json!({
            "schemaVersion": 1,
            "plugins": [{"id":"example","version":"1.0","sha256":format!("{:x}", hash.finalize()),"source":"__payload__/example"}],
        });
        write_json_file(&stage.join(MANIFEST_FILE), &manifest).unwrap();
        manifest
    }

    fn plugin_env(bundled: &Path) -> std::sync::Arc<crate::process::managed_env::LaunchEnv> {
        let mut env = crate::process::managed_env::LaunchEnv::for_drain();
        std::sync::Arc::get_mut(&mut env).unwrap().entries =
            vec![("HERMES_BUNDLED_PLUGINS", Some(bundled.to_owned()))];
        env
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_survive_skipped_resource_sync_on_quarantined_bundle() {
        let tmp = TempDir::new().unwrap();
        let resources = tmp.path().join("resources");
        let source = resources.join(BUNDLED_PLUGINS_RESOURCE_DIR);
        let runtime = tmp.path().join("runtime");
        let installed = runtime.join("versions/latest");
        let home = tmp.path().join("home");
        fs::create_dir_all(&installed).unwrap();
        fs::create_dir(&home).unwrap();
        let (bundled, _) = write_test_bundle(&resources, COMPATIBLE_RUNTIME);
        stage_test_plugin(&source, "pass");
        fs::write(installed.join("hermes"), COMPATIBLE_RUNTIME).unwrap();
        let _runtime_root = crate::update_config::UpdateTestEnv::set(RUNTIME_ROOT_ENV, &runtime);
        write_test_current_record(&installed.join("hermes"));
        // H318: bundled resources are skipped only when the bundled version is
        // quarantined while a healthy fallback runtime stays active on disk.
        quarantine_runtime_version(&bundled.runtime_version, "manual-rollback").unwrap();
        let record = read_current_record().unwrap();
        let synced = sync_runtime_resources_if_available(Some(&resources));
        assert!(bundled_runtime_would_downgrade(&record, &bundled));
        assert!(synced.unwrap().bundled_plugins.is_none());
        let target = runtime_bundled_plugins_dir(&installed);
        assert!(!target.exists());
        let env = plugin_env(&target);
        let staged = user_plugin_source(Some(&resources), &env).unwrap();
        prepare_plugin_homes(&record, &home, &env, &staged, None, None).await;
        assert!(home.join("plugins/example/plugin.yaml").is_file());
        assert!(!target.exists());
        // An ordinary build must not fall back to stale installer data.
        stage_test_plugin(&target, "stale");
        assert_eq!(user_plugin_source(Some(&resources), &env), Some(staged));
        assert!(user_plugin_source(Some(tmp.path()), &env).is_none());
        assert_eq!(
            user_plugin_source(None, &env),
            Some(target.join(STAGED_USER_PLUGINS))
        );
    }

    #[cfg(unix)]
    #[test]
    #[serial_test::serial]
    fn staged_user_plugins_cleanup_failure_does_not_block_core_sync() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = TempDir::new().unwrap();
        let runtime = tmp.path().join("runtime");
        let source = tmp
            .path()
            .join(BUNDLED_PLUGINS_RESOURCE_DIR)
            .join("builtin");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("plugin.yaml"), "name: builtin").unwrap();
        fs::write(source.join("__init__.py"), "pass").unwrap();
        let target = runtime_bundled_plugins_dir(&runtime);
        let stale = target.join(STAGED_USER_PLUGINS);
        fs::create_dir_all(&stale).unwrap();
        fs::write(stale.join("locked"), "old").unwrap();
        fs::set_permissions(&stale, fs::Permissions::from_mode(0o500)).unwrap();
        let result = sync_bundled_plugins_from_resource(Some(tmp.path()), &runtime);
        if stale.exists() {
            fs::set_permissions(&stale, fs::Permissions::from_mode(0o700)).unwrap();
        }
        result.unwrap();
        assert!(target.join("builtin/plugin.yaml").is_file());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_reap_abandoned_staging_but_preserve_rollback_copies() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let work = home.join(PLUGIN_WORK_DIR);
        let backup = work.join("swap-recovery/previous");
        fs::create_dir_all(&backup).unwrap();
        fs::write(backup.join("plugin.yaml"), "name: example").unwrap();
        fs::create_dir_all(work.join("swap-abandoned/new")).unwrap();
        stage_test_plugin(tmp.path(), "pass");
        let record = fixture_install_record("1.0.3", 18);
        let env = plugin_env(tmp.path());
        prepare_user_plugins(&record, &home, &env).await;
        assert!(!work.join("swap-abandoned").exists());
        assert!(backup.join("plugin.yaml").exists());
        assert_eq!(fs::read_dir(home.join("plugins")).unwrap().count(), 1);
        assert!(home.join("plugins/example/plugin.yaml").is_file());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_real_python_entry_points_and_module_mode() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("test home");
        fs::create_dir(&home).unwrap();
        let python = if cfg!(windows) { "python" } else { "python3" };
        assert!(StdCommand::new(python)
            .hide_console_window()
            .args(["-I", "-m", "venv", "--without-pip"])
            .arg(tmp.path().join("venv"))
            .status()
            .unwrap()
            .success());
        let mut record = fixture_install_record("1.0.3", 18);
        record.path = tmp.path().display().to_string();
        record.source = "local-source".into();
        let env = plugin_env(tmp.path());
        let path = tmp.path().join(STAGED_USER_PLUGINS).join(MANIFEST_FILE);
        let stamp = home.join("plugins/.hermes-plugin-bootstrap.json");
        let calls = home.join("calls");
        let code = r#"import os, sys
from pathlib import Path
def main():
    home = Path(os.environ['HERMES_HOME'])
    assert sys.flags.isolated and sys.dont_write_bytecode
    assert sys.argv[1:] == ['--ensure-default', '--hermes-home', str(home)]
    with (home / 'calls').open('a') as f:
        f.write('x')
    if not (home / 'allow').exists():
        print('x' * 200000, file=sys.stderr)
        print('installer failed', file=sys.stderr)
        return 9
"#;
        let mut manifest = stage_test_plugin(tmp.path(), code);
        manifest["bootstrap"] = serde_json::json!({
            "module":"example.installer", "callable":"main", "args":["--ensure-default"]
        });
        write_json_file(&path, &manifest).unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert!(!stamp.exists(), "entry point failure must retry");
        assert_eq!(fs::read_to_string(&calls).unwrap(), "x");
        fs::write(home.join("allow"), "").unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        prepare_user_plugins(&record, &home, &env).await;
        assert!(stamp.is_file());
        assert_eq!(fs::read_to_string(&calls).unwrap(), "xx");
        let guarded = format!("{code}\nif __name__ == '__main__': main()\n");
        let mut next = stage_test_plugin(tmp.path(), &guarded);
        next["bootstrap"] = manifest["bootstrap"].clone();
        write_json_file(&path, &next).unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(fs::read_to_string(&calls).unwrap(), "xxx");
        next["bootstrap"]
            .as_object_mut()
            .unwrap()
            .remove("callable");
        write_json_file(&path, &next).unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(fs::read_to_string(&calls).unwrap(), "xxxx");
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_absent_is_a_noop_and_resync_drops_old_payload() {
        let tmp = TempDir::new().unwrap();
        let source = tmp.path().join(BUNDLED_PLUGINS_RESOURCE_DIR);
        let runtime = tmp.path().join("runtime");
        let home = tmp.path().join("home");
        fs::create_dir_all(source.join("builtin")).unwrap();
        fs::write(source.join("builtin/plugin.yaml"), "name: builtin").unwrap();
        fs::write(source.join("builtin/__init__.py"), "").unwrap();
        stage_test_plugin(&source, "pass");
        // Missing optional files must not prevent the ordinary tree loading.
        fs::remove_file(
            source
                .join(STAGED_USER_PLUGINS)
                .join("__payload__/example/__init__.py"),
        )
        .unwrap();
        let bundled = sync_bundled_plugins_from_resource(Some(tmp.path()), &runtime)
            .unwrap()
            .unwrap();
        assert!(bundled.join(STAGED_USER_PLUGINS).is_dir());
        validate_bundled_plugins_tree(&bundled).unwrap();
        fs::remove_dir_all(source.join(STAGED_USER_PLUGINS)).unwrap();
        sync_bundled_plugins_from_resource(Some(tmp.path()), &runtime).unwrap();
        assert!(!bundled.join(STAGED_USER_PLUGINS).exists());
        prepare_user_plugins(
            &fixture_install_record("1.0.3", 18),
            &home,
            &plugin_env(&bundled),
        )
        .await;
        assert!(!home.exists());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_seed_live_homes_and_skip_tombstones() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("base");
        let home = base.join("profiles/work");
        fs::create_dir_all(&home).unwrap();
        fs::write(base.join("active_profile"), "work").unwrap();
        stage_test_plugin(tmp.path(), "pass");
        let env = plugin_env(tmp.path());
        let record = fixture_install_record("1.0.3", 18);
        prepare_user_plugins(&record, &base, &env).await;
        assert!(!home.join("plugins").exists());
        fs::write(home.join("config.yaml"), "{}").unwrap();
        fs::create_dir(base.join("profiles/.deleted")).unwrap();
        let tombstone = base.join("profiles/.deleted/work");
        fs::write(&tombstone, "").unwrap();
        prepare_user_plugins(&record, &base, &env).await;
        assert!(!home.join("plugins").exists());
        fs::remove_file(tombstone).unwrap();
        prepare_user_plugins(&record, &base, &env).await;
        assert!(home.join("plugins/example/plugin.yaml").is_file());
        assert!(base.join("plugins/example/plugin.yaml").is_file());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_install_once_and_replace_only_managed_versions() {
        let tmp = TempDir::new().unwrap();
        let bundled = tmp.path().join("bundled");
        let home = tmp.path().join("home");
        fs::create_dir(&home).unwrap();
        let plugin = home.join("plugins/example");
        let record = fixture_install_record("1.0.3", 18);
        let env = plugin_env(&bundled);
        stage_test_plugin(&bundled, "old");
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(
            fs::read_to_string(plugin.join("installer.py")).unwrap(),
            "old"
        );
        fs::write(plugin.join("retained"), "unchanged").unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert!(plugin.join("retained").exists());

        let updated = stage_test_plugin(&bundled, "updated");
        let staged = bundled
            .join(STAGED_USER_PLUGINS)
            .join("__payload__/example/installer.py");
        fs::write(&staged, "corrupt").unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(
            fs::read_to_string(plugin.join("installer.py")).unwrap(),
            "old"
        );
        fs::write(staged, "updated").unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(
            fs::read_to_string(plugin.join("installer.py")).unwrap(),
            "updated"
        );
        let stamp: serde_json::Value =
            read_json_file(&plugin.join(".hermes-managed-plugin.json")).unwrap();
        assert_eq!(stamp["sha256"], updated["plugins"][0]["sha256"]);
        assert!(!plugin.join("retained").exists());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_leave_manual_install_and_malformed_stamp_untouched() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let plugin = home.join("plugins/example");
        fs::create_dir_all(&plugin).unwrap();
        fs::write(plugin.join("__init__.py"), "custom").unwrap();
        stage_test_plugin(tmp.path(), "new");
        let env = plugin_env(tmp.path());
        for malformed in [false, true] {
            if malformed {
                fs::write(plugin.join(".hermes-managed-plugin.json"), "{}").unwrap();
            }
            prepare_user_plugins(&fixture_install_record("1.0.3", 18), &home, &env).await;
            assert_eq!(
                fs::read_to_string(plugin.join("__init__.py")).unwrap(),
                "custom"
            );
            assert!(!plugin.join("installer.py").exists());
            assert_eq!(
                plugin.join(".hermes-managed-plugin.json").exists(),
                malformed
            );
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_reject_unsafe_names_sources_and_bootstrap_arguments() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        fs::create_dir(&home).unwrap();
        let original = stage_test_plugin(tmp.path(), "pass");
        let path = tmp.path().join(STAGED_USER_PLUGINS).join(MANIFEST_FILE);
        let env = plugin_env(tmp.path());
        for (field, value) in [
            ("/plugins/0/id", "../outside"),
            ("/plugins/0/id", "Bad"),
            ("/plugins/0/id", &"a".repeat(65)),
            ("/plugins/0/source", "../elsewhere"),
            ("/bootstrap/module", "example..installer"),
            ("/bootstrap/module", "example.-option"),
            ("/bootstrap/module", "unowned.module"),
            ("/bootstrap/callable", "main.extra"),
            ("/bootstrap/callable", "-bad"),
            ("/bootstrap/args/0", "--other"),
        ] {
            let mut config = original.clone();
            config["bootstrap"] = serde_json::json!({"module":"example.installer","callable":"main","args":["--ensure-default"]});
            *config.pointer_mut(field).unwrap() = value.into();
            write_json_file(&path, &config).unwrap();
            prepare_user_plugins(&fixture_install_record("1.0.3", 18), &home, &env).await;
            assert!(!home.join("plugins").exists(), "{value}");
            assert!(!home.join("outside").exists());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_refuse_profile_and_package_symlinks() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let outside = tmp.path().join("outside");
        fs::create_dir(&home).unwrap();
        fs::create_dir(&outside).unwrap();
        stage_test_plugin(tmp.path(), "pass");
        let env = plugin_env(tmp.path());
        let record = fixture_install_record("1.0.3", 18);
        symlink(&outside, home.join("plugins")).unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
        fs::remove_file(home.join("plugins")).unwrap();
        let init = tmp
            .path()
            .join(STAGED_USER_PLUGINS)
            .join("__payload__/example/__init__.py");
        fs::remove_file(&init).unwrap();
        fs::write(outside.join("empty"), "").unwrap();
        symlink(outside.join("empty"), init).unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(fs::read_dir(home.join("plugins")).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_bootstrap_retries_failure_and_times_out_then_stamps_once() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        fs::create_dir(&home).unwrap();
        fs::write(home.join("MEMORY.md"), "built-in").unwrap();
        let stage = tmp.path().join(STAGED_USER_PLUGINS);
        let mut manifest = stage_test_plugin(tmp.path(), "pass");
        manifest["bootstrap"] =
            serde_json::json!({"module":"example.installer","args":["--ensure-default"]});
        write_json_file(&stage.join(MANIFEST_FILE), &manifest).unwrap();
        let stub = tmp.path().join("runtime");
        fs::write(
            &stub,
            r#"#!/bin/sh
set -eu
test "$1" = __run-script
test -f "$2"
test "$3" = example.installer
test "$4" = --ensure-default
test "$5" = --hermes-home
test "$6" = "$HERMES_HOME"
test "$PYTHONPATH" = "$HERMES_HOME/plugins"
test -f "$PYTHONPATH/example/plugin.yaml"
printf x >> "$HERMES_HOME/calls"
if test -e "$HERMES_HOME/hang"; then exec sleep 30; fi
test -e "$HERMES_HOME/allow"
"#,
        )
        .unwrap();
        fs::set_permissions(&stub, fs::Permissions::from_mode(0o755)).unwrap();
        let mut record = fixture_install_record("1.0.3", 18);
        record.executable_path = stub.to_string_lossy().to_string();
        let env = plugin_env(tmp.path());
        let stamp = home.join("plugins/.hermes-plugin-bootstrap.json");
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(fs::read_to_string(home.join("calls")).unwrap(), "x");
        assert!(!stamp.exists());
        fs::write(home.join("hang"), "").unwrap();
        tokio::time::timeout(
            Duration::from_secs(5),
            staged_plugins::prepare(
                &record,
                &home,
                &stage,
                &env.entries,
                Duration::from_millis(250),
                None,
            ),
        )
        .await
        .unwrap();
        assert!(!stamp.exists());
        assert_eq!(
            fs::read_to_string(home.join("MEMORY.md")).unwrap(),
            "built-in"
        );
        assert!(!home.join("config.yaml").exists());
        fs::remove_file(home.join("hang")).unwrap();
        fs::write(home.join("allow"), "").unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert!(stamp.is_file());
        let calls = fs::read_to_string(home.join("calls")).unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(fs::read_to_string(home.join("calls")).unwrap(), calls);
        let mut upgraded = stage_test_plugin(tmp.path(), "new");
        upgraded["bootstrap"] = manifest["bootstrap"].clone();
        write_json_file(&stage.join(MANIFEST_FILE), &upgraded).unwrap();
        prepare_user_plugins(&record, &home, &env).await;
        assert_eq!(fs::read_to_string(home.join("calls")).unwrap(), calls + "x");
    }

    #[test]
    fn sync_bundled_plugins_from_resource_copies_complete_tree() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let plugins = resource.join(BUNDLED_PLUGINS_RESOURCE_DIR);
        let backend = plugins.join("web").join("ddgs");
        let dashboard = plugins.join("kanban").join("dashboard");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(&backend).unwrap();
        std::fs::write(
            backend.join("plugin.yaml"),
            b"name: web-ddgs\nkind: backend\n",
        )
        .unwrap();
        std::fs::write(backend.join("__init__.py"), b"def register(ctx): pass\n").unwrap();
        std::fs::create_dir_all(&dashboard).unwrap();
        std::fs::write(
            dashboard.join("manifest.json"),
            br#"{"name":"kanban","api":"plugin_api.py"}"#,
        )
        .unwrap();
        std::fs::write(dashboard.join("plugin_api.py"), b"router = None\n").unwrap();

        let target = sync_bundled_plugins_from_resource(Some(&resource), &runtime)
            .unwrap()
            .unwrap();

        assert_eq!(target, runtime.join("_internal").join("plugins"));
        assert!(target
            .join("web")
            .join("ddgs")
            .join("__init__.py")
            .is_file());
        assert!(target
            .join("kanban")
            .join("dashboard")
            .join("plugin_api.py")
            .is_file());
    }

    #[test]
    fn sync_bundled_plugins_from_resource_keeps_runtime_only_plugins() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let source = resource.join(BUNDLED_PLUGINS_RESOURCE_DIR);
        let runtime = dir.path().join("runtime");
        let target = runtime.join("_internal").join("plugins");
        let write_plugin = |root: &Path, body: &str| {
            std::fs::create_dir_all(root).unwrap();
            std::fs::write(root.join("plugin.yaml"), b"name: demo\n").unwrap();
            std::fs::write(root.join("__init__.py"), body).unwrap();
        };
        write_plugin(&source.join("platforms").join("telegram"), "new");
        write_plugin(&target.join("platforms").join("telegram"), "old");
        std::fs::write(
            target.join("platforms").join("telegram").join("dropped.py"),
            "old",
        )
        .unwrap();
        // Frozen into the runtime only: one beside a shared category, one in a
        // category the resource does not have at all.
        write_plugin(&target.join("platforms").join("feishu"), "runtime");
        write_plugin(&target.join("memory").join("mem0"), "runtime");
        std::fs::create_dir_all(target.join("leftover")).unwrap();
        std::fs::write(target.join("leftover").join("x.py"), "old").unwrap();

        // Every desktop start syncs again, so the result must be stable.
        for _ in 0..2 {
            sync_bundled_plugins_from_resource(Some(&resource), &runtime).unwrap();
        }

        let read = |path: &str| std::fs::read_to_string(target.join(path)).unwrap();
        assert_eq!(read("platforms/telegram/__init__.py"), "new");
        assert!(!target.join("platforms/telegram/dropped.py").exists());
        assert_eq!(read("platforms/feishu/__init__.py"), "runtime");
        assert_eq!(read("memory/mem0/__init__.py"), "runtime");
        assert!(!target.join("leftover").exists());
    }

    #[test]
    fn sync_bundled_plugins_targets_the_kernel_payload_dir() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let write_plugin = |root: &Path| {
            std::fs::create_dir_all(root).unwrap();
            std::fs::write(root.join("plugin.yaml"), b"name: demo\n").unwrap();
            std::fs::write(root.join("__init__.py"), b"").unwrap();
        };
        write_plugin(
            &resource
                .join(BUNDLED_PLUGINS_RESOURCE_DIR)
                .join("platforms")
                .join("telegram"),
        );
        // Released archives unpack to `<version>/<runtime name>/<executable>`.
        let runtime = dir.path().join("0.23.6-cn.1");
        let payload = runtime.join("hermes-agent-cn-runtime");
        let frozen = payload.join("_internal").join(BUNDLED_PLUGINS_DIR);
        write_plugin(&frozen.join("platforms").join("feishu"));
        std::fs::write(payload.join(primary_runtime_name()), b"").unwrap();

        let target = sync_bundled_plugins_from_resource(Some(&resource), &runtime)
            .unwrap()
            .unwrap();

        assert_eq!(target, frozen);
        assert_eq!(runtime_bundled_plugins_dir(&runtime), frozen);
        assert!(frozen.join("platforms/telegram/plugin.yaml").is_file());
        assert!(frozen.join("platforms/feishu/plugin.yaml").is_file());
        assert!(!runtime.join("_internal").exists());
    }

    #[test]
    fn sync_bundled_plugins_from_resource_rejects_missing_init() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let plugin = resource
            .join(BUNDLED_PLUGINS_RESOURCE_DIR)
            .join("web")
            .join("ddgs");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(&plugin).unwrap();
        std::fs::write(
            plugin.join("plugin.yaml"),
            b"name: web-ddgs\nkind: backend\n",
        )
        .unwrap();

        let err = sync_bundled_plugins_from_resource(Some(&resource), &runtime).unwrap_err();

        assert!(err.contains("缺少 __init__.py"), "unexpected error: {err}");
        assert!(!runtime.join("_internal").join("plugins").exists());
    }

    #[test]
    fn sync_bundled_plugins_from_resource_rejects_missing_dashboard_api() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let plugins = resource.join(BUNDLED_PLUGINS_RESOURCE_DIR);
        let backend = plugins.join("web").join("ddgs");
        let dashboard = plugins.join("kanban").join("dashboard");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(&backend).unwrap();
        std::fs::write(
            backend.join("plugin.yaml"),
            b"name: web-ddgs\nkind: backend\n",
        )
        .unwrap();
        std::fs::write(backend.join("__init__.py"), b"def register(ctx): pass\n").unwrap();
        std::fs::create_dir_all(&dashboard).unwrap();
        std::fs::write(
            dashboard.join("manifest.json"),
            br#"{"name":"kanban","api":"plugin_api.py"}"#,
        )
        .unwrap();

        let err = sync_bundled_plugins_from_resource(Some(&resource), &runtime).unwrap_err();

        assert!(err.contains("缺少接口文件"), "unexpected error: {err}");
        assert!(!runtime.join("_internal").join("plugins").exists());
    }

    #[test]
    fn sync_available_runtime_resources_from_resource_copies_present_assets() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let web_dist = resource
            .join(DASHBOARD_RESOURCE_DIR)
            .join(DASHBOARD_WEB_DIST_DIR);
        let skills = resource
            .join(BUNDLED_SKILLS_RESOURCE_DIR)
            .join("creative")
            .join("demo");
        let plugin = resource
            .join(BUNDLED_PLUGINS_RESOURCE_DIR)
            .join("web")
            .join("ddgs");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(web_dist.join("assets")).unwrap();
        std::fs::write(web_dist.join("index.html"), b"<html></html>").unwrap();
        std::fs::write(web_dist.join("assets").join("app.js"), b"console.log(1)").unwrap();
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(skills.join("SKILL.md"), b"---\nname: demo\n---\n").unwrap();
        std::fs::create_dir_all(&plugin).unwrap();
        std::fs::write(
            plugin.join("plugin.yaml"),
            b"name: web-ddgs\nkind: backend\n",
        )
        .unwrap();
        std::fs::write(plugin.join("__init__.py"), b"def register(ctx): pass\n").unwrap();

        let synced = sync_available_runtime_resources_from_resource(Some(&resource), &runtime)
            .expect("sync should succeed");

        let expected_web_dist = runtime
            .join("_internal")
            .join("hermes_cli")
            .join(DASHBOARD_WEB_DIST_DIR);
        let expected_skills = runtime.join("_internal").join(BUNDLED_SKILLS_DIR);
        let expected_plugins = runtime.join("_internal").join(BUNDLED_PLUGINS_DIR);
        assert_eq!(synced.dashboard_web_dist, Some(expected_web_dist.clone()));
        assert_eq!(synced.bundled_skills, Some(expected_skills.clone()));
        assert_eq!(synced.bundled_plugins, Some(expected_plugins.clone()));
        assert!(expected_web_dist.join("index.html").is_file());
        assert!(expected_web_dist.join("assets").join("app.js").is_file());
        assert!(expected_skills
            .join("creative")
            .join("demo")
            .join("SKILL.md")
            .is_file());
        assert!(expected_plugins
            .join("web")
            .join("ddgs")
            .join("__init__.py")
            .is_file());
    }

    #[test]
    fn sync_available_runtime_resources_from_resource_is_noop_when_assets_absent() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(&resource).unwrap();

        let synced = sync_available_runtime_resources_from_resource(Some(&resource), &runtime)
            .expect("missing optional resources should not fail");

        assert!(synced.dashboard_web_dist.is_none());
        assert!(synced.bundled_skills.is_none());
        assert!(synced.bundled_plugins.is_none());
        assert!(!runtime.join("_internal").exists());
    }

    #[test]
    fn bundled_runtime_available_accepts_expanded_runtime_tree() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let runtime = resource.join("bundled-runtime");
        std::fs::create_dir_all(bundled_expanded_runtime_dir(&runtime)).unwrap();
        std::fs::write(bundled_manifest_path(&runtime), b"{}").unwrap();

        assert!(bundled_runtime_available(Some(&resource)));
    }

    #[test]
    fn bundled_runtime_available_requires_manifest_and_payload() {
        let dir = TempDir::new().unwrap();
        let resource = dir.path().join("resources");
        let runtime = resource.join("bundled-runtime");
        std::fs::create_dir_all(&runtime).unwrap();

        assert!(!bundled_runtime_available(Some(&resource)));

        std::fs::write(bundled_manifest_path(&runtime), b"{}").unwrap();
        assert!(!bundled_runtime_available(Some(&resource)));
    }

    #[cfg(unix)]
    const COMPATIBLE_RUNTIME: &[u8] = br#"#!/bin/sh
case "$*" in
  "gateway --help") exit 0 ;;
  "gateway tickets --probe") echo '{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"],"managed_lifecycle_revision":1,"managed_capabilities":["host_state_isolation_v1","kanban_dispatch_freeze_v1"]}' ;;
  *) exit 1 ;;
esac
"#;

    #[cfg(unix)]
    pub(crate) fn write_test_bundle(
        resource: &Path,
        program: &[u8],
    ) -> (RuntimeUpdateManifest, String) {
        use std::os::unix::fs::PermissionsExt;
        let bundled = resource.join("bundled-runtime");
        let expanded = bundled_expanded_runtime_dir(&bundled);
        std::fs::create_dir_all(&expanded).unwrap();
        let web_dist = resource
            .join(DASHBOARD_RESOURCE_DIR)
            .join(DASHBOARD_WEB_DIST_DIR);
        let skills = resource
            .join(BUNDLED_SKILLS_RESOURCE_DIR)
            .join("creative")
            .join("demo");

        std::fs::create_dir_all(&web_dist).unwrap();
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(web_dist.join("index.html"), b"<html></html>").unwrap();
        std::fs::write(skills.join("SKILL.md"), b"---\nname: demo\n---\n").unwrap();

        let executable = expanded.join(primary_runtime_name());
        std::fs::write(&executable, program).unwrap();
        let mut perms = std::fs::metadata(&executable).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&executable, perms).unwrap();

        let (key, pem) = test_keypair();
        let mut manifest = fixture_manifest();
        manifest.kernel_version = "1.0.3".to_string();
        manifest.runtime_version = "1.0.3-cn.15".to_string();
        manifest.runtime_revision = 15;
        manifest.platform = current_platform().to_string();
        manifest.arch = current_arch().to_string();
        manifest.sha256 =
            "37f4d6d615188f1e84bd361a0292e2a26376d72225b2420e5e91a62e7b2ebd0c".to_string();
        sign_manifest(&key, &mut manifest);
        write_json_file(&bundled_manifest_path(&bundled), &manifest).unwrap();

        (manifest, pem)
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn install_bundled_runtime_from_expanded_tree() {
        let dir = TempDir::new().unwrap();
        let runtime_root = dir.path().join("runtime-root");
        let resource = dir.path().join("resources");
        let (manifest, pem) = write_test_bundle(&resource, COMPATIBLE_RUNTIME);

        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);
        std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);

        let mut first = Vec::new();
        let result =
            install_bundled_runtime_with_progress(Some(&resource), |step| first.push(step)).await;
        let mut warm = Vec::new();
        let next =
            install_bundled_runtime_with_progress(Some(&resource), |step| warm.push(step)).await;

        std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        std::env::remove_var(RUNTIME_ROOT_ENV);

        assert_eq!(
            first,
            [
                BundledInstallStep::Installing,
                BundledInstallStep::ResourcesSynced
            ]
        );
        assert_eq!(warm, [BundledInstallStep::ResourcesSynced]);
        assert!(next.ok && next.installed.is_none());
        assert!(result.ok, "unexpected install error: {:?}", result.error);
        let installed = result.installed.expect("runtime should be installed");
        assert_eq!(installed.runtime_version, "1.0.3-cn.15");
        assert_eq!(installed.source, "bundled");
        assert_eq!(
            installed.artifact_sha256.as_deref(),
            Some(manifest.sha256.as_str())
        );
        assert!(Path::new(&installed.executable_path).is_file());
        assert!(Path::new(&installed.path)
            .join("_internal")
            .join("hermes_cli")
            .join(DASHBOARD_WEB_DIST_DIR)
            .join("index.html")
            .is_file());
        assert!(Path::new(&installed.path)
            .join("_internal")
            .join(BUNDLED_SKILLS_DIR)
            .join("creative")
            .join("demo")
            .join("SKILL.md")
            .is_file());
    }

    #[tokio::test]
    #[serial]
    #[cfg(unix)]
    async fn install_bundled_runtime_converges_non_matching_installs_to_bundled() {
        use std::os::unix::fs::PermissionsExt;

        for (kernel, flavor, revision, source, sha_matches, executable_present, should_install) in [
            ("1.0.3", "cn", 16, "update", true, true, true),
            ("1.0.3", "cn", 100, "update", true, true, true),
            ("1.0.4", "cn", 1, "update", true, true, true),
            ("1.0.3", "cn", 15, "update", true, true, true),
            ("1.0.3", "cn", 15, "bundled", false, true, true),
            ("1.0.3", "cn", 15, "bundled", true, true, false),
            ("1.0.3", "cn", 14, "bundled", true, true, true),
            ("0.23.6", "cn", 99, "update", true, true, true),
            // In-place upgrade from 0.9.7: its 0.21 runtime gives way to the bundled one.
            ("0.21.0", "cn", 27, "update", true, true, true),
            ("1.1.0", "cn", 1, "update", true, true, true),
            ("1.0.3", "other", 16, "update", true, true, true),
            ("1.0.3", "cn", 15, "bundled", true, false, true),
        ] {
            let dir = TempDir::new().unwrap();
            let runtime_root = dir.path().join("runtime");
            let resource = dir.path().join("resources");
            let bundled = resource.join("bundled-runtime");
            let expanded = bundled_expanded_runtime_dir(&bundled);
            fs::create_dir_all(&expanded).unwrap();
            let bundled_exe = expanded.join(primary_runtime_name());
            fs::write(&bundled_exe, COMPATIBLE_RUNTIME).unwrap();
            fs::set_permissions(&bundled_exe, fs::Permissions::from_mode(0o755)).unwrap();

            let (key, pem) = test_keypair();
            let mut bundled_manifest = fixture_manifest();
            bundled_manifest.kernel_version = "1.0.3".into();
            bundled_manifest.runtime_version = "1.0.3-cn.15".into();
            bundled_manifest.runtime_revision = 15;
            bundled_manifest.platform = current_platform().into();
            bundled_manifest.arch = current_arch().into();
            sign_manifest(&key, &mut bundled_manifest);
            write_json_file(&bundled_manifest_path(&bundled), &bundled_manifest).unwrap();

            let mut current_manifest = bundled_manifest.clone();
            current_manifest.kernel_version = kernel.into();
            current_manifest.runtime_flavor = flavor.into();
            current_manifest.runtime_revision = revision;
            current_manifest.runtime_version = format!("{kernel}-{flavor}.{revision}");
            if !sha_matches {
                current_manifest.sha256 = "f".repeat(64);
            }
            let current_dir = runtime_root
                .join("versions")
                .join(&current_manifest.runtime_version);
            fs::create_dir_all(&current_dir).unwrap();
            let current_exe = current_dir.join(primary_runtime_name());
            if executable_present {
                fs::write(&current_exe, b"installed executable").unwrap();
            }
            let current = install_record_from_manifest(
                &current_manifest,
                &current_dir,
                &current_exe,
                source,
                None,
            );
            let current_web = current_dir
                .join("_internal/hermes_cli")
                .join(DASHBOARD_WEB_DIST_DIR);
            fs::create_dir_all(&current_web).unwrap();
            fs::write(current_web.join("index.html"), b"installed dashboard").unwrap();
            let bundled_web = resource
                .join(DASHBOARD_RESOURCE_DIR)
                .join(DASHBOARD_WEB_DIST_DIR);
            fs::create_dir_all(&bundled_web).unwrap();
            fs::write(bundled_web.join("index.html"), b"bundled dashboard").unwrap();
            let bundled_skill = resource.join(BUNDLED_SKILLS_RESOURCE_DIR).join("demo");
            fs::create_dir_all(&bundled_skill).unwrap();
            fs::write(bundled_skill.join("SKILL.md"), b"---\nname: demo\n---\n").unwrap();

            std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);
            std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);
            write_json_file(&current_record_path(), &current).unwrap();
            let original_record = fs::read(current_record_path()).unwrap();
            let result = install_bundled_runtime_if_needed(Some(&resource)).await;
            let sync_result = sync_runtime_resources_if_available(Some(&resource));
            let after = read_current_record();
            let after_record = fs::read(current_record_path()).unwrap();
            std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
            std::env::remove_var(RUNTIME_ROOT_ENV);

            assert!(
                result.ok,
                "{kernel}-{flavor}.{revision} ({source}, sha_matches={sha_matches}): {:?}",
                result.error
            );
            assert!(sync_result.is_ok(), "{sync_result:?}");
            assert_eq!(
                result.installed.is_some(),
                should_install,
                "{kernel}-{flavor}.{revision} ({source}, sha_matches={sha_matches}, exe={executable_present})"
            );
            let after = after.unwrap();
            if should_install {
                assert_eq!(after.runtime_version, bundled_manifest.runtime_version);
                assert_eq!(after.source, "bundled");
                assert_eq!(
                    after.artifact_sha256.as_deref(),
                    Some(bundled_manifest.sha256.as_str())
                );
            } else {
                assert_eq!(after.runtime_version, current.runtime_version);
                assert_eq!(after_record, original_record);
                assert_eq!(
                    fs::read(current_web.join("index.html")).unwrap(),
                    b"bundled dashboard"
                );
            }
        }
    }

    #[tokio::test]
    #[serial]
    #[cfg(unix)]
    async fn install_bundled_runtime_does_not_overwrite_local_source_runtime() {
        use std::os::unix::fs::PermissionsExt;

        // A local-source dev runtime (installed by
        // scripts/install-local-runtime.mjs) must survive bootstrap. Its
        // synthetic `dev-local-*` version never matches the bundled manifest
        // version, so the guard must skip the install — otherwise the bundled
        // runtime would clobber the developer's local kernel build on launch.
        let dir = TempDir::new().unwrap();
        let runtime_root = dir.path().join("runtime-root");
        let resource = dir.path().join("resources");
        let bundled = resource.join("bundled-runtime");
        let expanded = bundled_expanded_runtime_dir(&bundled);

        // Stage a valid, signed bundled runtime that WOULD install if the guard
        // were removed, so this test fails loudly on regression.
        std::fs::create_dir_all(&expanded).unwrap();
        let bundled_exe = expanded.join(primary_runtime_name());
        std::fs::write(&bundled_exe, COMPATIBLE_RUNTIME).unwrap();
        let mut perms = std::fs::metadata(&bundled_exe).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&bundled_exe, perms).unwrap();

        let (key, pem) = test_keypair();
        let mut manifest = fixture_manifest();
        manifest.runtime_version = "1.0.3-cn.15".to_string();
        manifest.kernel_version = "1.0.3".to_string();
        manifest.runtime_revision = 15;
        manifest.platform = current_platform().to_string();
        manifest.arch = current_arch().to_string();
        manifest.sha256 =
            "37f4d6d615188f1e84bd361a0292e2a26376d72225b2420e5e91a62e7b2ebd0c".to_string();
        sign_manifest(&key, &mut manifest);

        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);
        std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);
        std::env::set_var("HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME", "1");

        write_json_file(&bundled_manifest_path(&bundled), &manifest).unwrap();

        // Stage the local-source runtime pointer that install-local-runtime.mjs
        // writes (source == "local-source", synthetic dev-local version).
        let local_version = "dev-local-0.15.2-882062c24a18-dirty-2f96f8280c44";
        let local_dir = runtime_root.join("versions").join(local_version);
        let local_exe = local_dir.join("venv").join("bin").join("hermes");
        std::fs::create_dir_all(local_exe.parent().unwrap()).unwrap();
        std::fs::write(&local_exe, COMPATIBLE_RUNTIME).unwrap();
        let local_record = RuntimeInstallRecord {
            schema_version: MANIFEST_SCHEMA_VERSION,
            runtime_version: local_version.to_string(),
            kernel_version: "0.15.2".to_string(),
            runtime_flavor: "cn-local".to_string(),
            runtime_revision: 0,
            platform: current_platform().to_string(),
            arch: current_arch().to_string(),
            path: local_dir.to_string_lossy().to_string(),
            executable_path: local_exe.to_string_lossy().to_string(),
            source: "local-source".to_string(),
            installed_at: "2026-06-03T00:00:00.000Z".to_string(),
            source_repo: Some("/repo/hermes-agent-cn".to_string()),
            source_commit: Some("882062c24a18".to_string()),
            local_dirty_hash: Some("2f96f8280c44".to_string()),
            artifact_sha256: None,
            previous_runtime_version: None,
        };
        write_json_file(&current_record_path(), &local_record).unwrap();

        let result = install_bundled_runtime_if_needed(Some(&resource)).await;
        // Re-read while the runtime-root override is still in effect.
        let after = read_current_record();

        std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        std::env::remove_var(RUNTIME_ROOT_ENV);
        std::env::remove_var("HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME");

        assert!(result.ok, "unexpected error: {:?}", result.error);
        assert!(
            result.installed.is_none(),
            "bundled runtime must not install over a local-source runtime"
        );

        let after = after.expect("local-source current record should still exist");
        assert_eq!(after.source, "local-source");
        assert_eq!(after.runtime_version, local_version);
        assert_eq!(after.kernel_version, "0.15.2");
    }

    #[tokio::test]
    #[serial]
    #[cfg(unix)]
    async fn install_bundled_runtime_migrates_local_source_when_not_preserved() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let runtime_root = dir.path().join("runtime-root");
        let resource = dir.path().join("resources");
        let bundled = resource.join("bundled-runtime");
        let expanded = bundled_expanded_runtime_dir(&bundled);
        let web_dist = resource
            .join(DASHBOARD_RESOURCE_DIR)
            .join(DASHBOARD_WEB_DIST_DIR);
        let skills = resource
            .join(BUNDLED_SKILLS_RESOURCE_DIR)
            .join("creative")
            .join("demo");

        std::fs::create_dir_all(&expanded).unwrap();
        std::fs::create_dir_all(&web_dist).unwrap();
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(web_dist.join("index.html"), b"<html></html>").unwrap();
        std::fs::write(skills.join("SKILL.md"), b"---\nname: demo\n---\n").unwrap();
        let bundled_exe = expanded.join(primary_runtime_name());
        std::fs::write(&bundled_exe, COMPATIBLE_RUNTIME).unwrap();
        let mut perms = std::fs::metadata(&bundled_exe).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&bundled_exe, perms).unwrap();

        let (key, pem) = test_keypair();
        let mut manifest = fixture_manifest();
        manifest.runtime_version = "1.0.3-cn.15".to_string();
        manifest.kernel_version = "1.0.3".to_string();
        manifest.runtime_revision = 15;
        manifest.platform = current_platform().to_string();
        manifest.arch = current_arch().to_string();
        manifest.sha256 =
            "37f4d6d615188f1e84bd361a0292e2a26376d72225b2420e5e91a62e7b2ebd0c".to_string();
        sign_manifest(&key, &mut manifest);

        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);
        std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);
        std::env::set_var("HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME", "0");

        write_json_file(&bundled_manifest_path(&bundled), &manifest).unwrap();

        let local_version = "dev-local-0.15.2-882062c24a18-dirty-2f96f8280c44";
        let local_dir = runtime_root.join("versions").join(local_version);
        let local_exe = local_dir.join("venv").join("bin").join("hermes");
        std::fs::create_dir_all(local_exe.parent().unwrap()).unwrap();
        std::fs::write(&local_exe, COMPATIBLE_RUNTIME).unwrap();
        let local_record = RuntimeInstallRecord {
            schema_version: MANIFEST_SCHEMA_VERSION,
            runtime_version: local_version.to_string(),
            kernel_version: "0.15.2".to_string(),
            runtime_flavor: "cn-local".to_string(),
            runtime_revision: 0,
            platform: current_platform().to_string(),
            arch: current_arch().to_string(),
            path: local_dir.to_string_lossy().to_string(),
            executable_path: local_exe.to_string_lossy().to_string(),
            source: "local-source".to_string(),
            installed_at: "2026-06-03T00:00:00.000Z".to_string(),
            source_repo: Some("/repo/hermes-agent-cn".to_string()),
            source_commit: Some("882062c24a18".to_string()),
            local_dirty_hash: Some("2f96f8280c44".to_string()),
            artifact_sha256: None,
            previous_runtime_version: None,
        };
        write_json_file(&current_record_path(), &local_record).unwrap();

        let result = install_bundled_runtime_if_needed(Some(&resource)).await;
        let after = read_current_record();
        let archived: Option<RuntimeInstallRecord> =
            read_json_file(&runtime_root.join(LOCAL_SOURCE_ARCHIVE_FILE));

        std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        std::env::remove_var(RUNTIME_ROOT_ENV);
        std::env::remove_var("HERMES_DESKTOP_PRESERVE_LOCAL_RUNTIME");

        assert!(result.ok, "unexpected error: {:?}", result.error);
        assert!(
            result.installed.is_some(),
            "release-mode migration should install bundled runtime"
        );
        let archived = archived.expect("local-source record should be archived");
        assert_eq!(archived.source, "local-source");
        let after = after.expect("bundled current record should exist");
        assert_eq!(after.source, "bundled");
        assert_eq!(after.runtime_version, "1.0.3-cn.15");
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn install_bundled_runtime_from_zip_preserves_symlinks() {
        let dir = TempDir::new().unwrap();
        let runtime_root = dir.path().join("runtime-root");
        let resource = dir.path().join("resources");
        let bundled = resource.join("bundled-runtime");
        let web_dist = resource
            .join(DASHBOARD_RESOURCE_DIR)
            .join(DASHBOARD_WEB_DIST_DIR);
        let skills = resource
            .join(BUNDLED_SKILLS_RESOURCE_DIR)
            .join("creative")
            .join("demo");
        std::fs::create_dir_all(&bundled).unwrap();
        std::fs::create_dir_all(&web_dist).unwrap();
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(web_dist.join("index.html"), b"<html></html>").unwrap();
        std::fs::write(skills.join("SKILL.md"), b"---\nname: demo\n---\n").unwrap();

        let zip_path = bundled_artifact_path(&bundled);
        let runtime_dir_name = format!(
            "{}-{}-{}",
            RUNTIME_BASENAME,
            current_platform(),
            current_arch()
        );
        let executable_entry = format!("{runtime_dir_name}/{}", primary_runtime_name());
        let target_entry = format!("{runtime_dir_name}/target.txt");
        let link_entry = format!("{runtime_dir_name}/link.txt");

        let file = std::fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let exe_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
        writer.start_file(&executable_entry, exe_opts).unwrap();
        writer.write_all(COMPATIBLE_RUNTIME).unwrap();
        let file_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o644);
        writer.start_file(&target_entry, file_opts).unwrap();
        writer.write_all(b"target").unwrap();
        writer
            .add_symlink(
                &link_entry,
                "target.txt",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        writer.finish().unwrap();

        let (key, pem) = test_keypair();
        let mut manifest = fixture_manifest();
        manifest.kernel_version = "1.0.3".to_string();
        manifest.runtime_version = "1.0.3-cn.16".to_string();
        manifest.runtime_revision = 16;
        manifest.platform = current_platform().to_string();
        manifest.arch = current_arch().to_string();
        manifest.sha256 = file_sha256(&zip_path).unwrap();
        sign_manifest(&key, &mut manifest);
        write_json_file(&bundled_manifest_path(&bundled), &manifest).unwrap();

        std::env::set_var(RUNTIME_ROOT_ENV, &runtime_root);
        std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);

        let result = install_bundled_runtime_if_needed(Some(&resource)).await;

        std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        std::env::remove_var(RUNTIME_ROOT_ENV);

        assert!(result.ok, "unexpected install error: {:?}", result.error);
        let installed = result.installed.expect("runtime should be installed");
        let installed_root = Path::new(&installed.path).join(runtime_dir_name);
        assert_eq!(installed.runtime_version, "1.0.3-cn.16");
        assert_eq!(
            std::fs::read_link(installed_root.join("link.txt")).unwrap(),
            PathBuf::from("target.txt")
        );
        assert_eq!(
            std::fs::read(installed_root.join("link.txt")).unwrap(),
            b"target"
        );
    }

    // -------- find_executable_in --------

    fn primary_runtime_name() -> String {
        runtime_binary_names().into_iter().next().unwrap()
    }

    #[test]
    fn find_executable_direct_child() {
        let dir = TempDir::new().unwrap();
        let name = primary_runtime_name();
        let target = dir.path().join(&name);
        std::fs::write(&target, b"").unwrap();
        let found = find_executable_in(dir.path(), 0).unwrap();
        assert_eq!(found, target);
    }

    #[test]
    fn find_executable_in_bin_subdir() {
        let dir = TempDir::new().unwrap();
        let name = primary_runtime_name();
        let bin = dir.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let target = bin.join(&name);
        std::fs::write(&target, b"").unwrap();
        let found = find_executable_in(dir.path(), 0).unwrap();
        assert_eq!(found, target);
    }

    #[test]
    fn find_executable_nested_within_depth() {
        let dir = TempDir::new().unwrap();
        let name = primary_runtime_name();
        let nested = dir.path().join("x").join("y");
        std::fs::create_dir_all(&nested).unwrap();
        let target = nested.join(&name);
        std::fs::write(&target, b"").unwrap();
        // Need depth ≥ 2 to walk dir → x → y
        let found = find_executable_in(dir.path(), 2).unwrap();
        assert_eq!(found, target);
    }

    #[test]
    fn find_executable_too_deep_returns_none() {
        let dir = TempDir::new().unwrap();
        let name = primary_runtime_name();
        let nested = dir.path().join("x").join("y");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join(&name), b"").unwrap();
        // depth=1 cannot reach dir/x/y/name (it's 2 levels deep)
        assert!(find_executable_in(dir.path(), 1).is_none());
    }

    #[test]
    fn find_executable_returns_none_for_empty_dir() {
        let dir = TempDir::new().unwrap();
        assert!(find_executable_in(dir.path(), 3).is_none());
    }

    #[test]
    fn find_executable_returns_none_for_missing_path() {
        let dir = TempDir::new().unwrap();
        let nope = dir.path().join("nope");
        assert!(find_executable_in(&nope, 3).is_none());
    }

    // -------- configured_manifest_url / configured_public_key --------

    fn clear_runtime_env() {
        for var in [
            "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
            "HERMES_RUNTIME_UPDATE_BASE_URL",
            "HERMES_RUNTIME_UPDATE_CHANNEL",
            "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM",
            "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_FILE",
        ] {
            std::env::remove_var(var);
        }
    }

    #[test]
    #[serial]
    fn manifest_url_uses_explicit_env_when_set() {
        clear_runtime_env();
        std::env::set_var(
            "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
            "https://explicit.example/m.json",
        );
        assert_eq!(
            configured_manifest_url(),
            Some("https://explicit.example/m.json".to_string())
        );
        clear_runtime_env();
    }

    #[test]
    #[serial]
    fn manifest_url_builds_from_base_and_channel_env() {
        clear_runtime_env();
        std::env::set_var("HERMES_RUNTIME_UPDATE_BASE_URL", "https://base.example");
        std::env::set_var("HERMES_RUNTIME_UPDATE_CHANNEL", "beta");
        let url = configured_manifest_url().unwrap();
        assert!(url.starts_with("https://base.example/beta-"));
        assert!(url.ends_with(".json"));
        clear_runtime_env();
    }

    #[test]
    #[serial]
    fn manifest_url_falls_back_when_env_unset() {
        clear_runtime_env();
        // A fresh install uses the same community source as the update page.
        let url = configured_manifest_url().unwrap();
        assert!(url.starts_with(crate::update_config::DEFAULT_RUNTIME_BASE_URL));
        assert!(url.contains("stable-"));
    }

    #[test]
    #[serial]
    fn manifest_urls_share_the_channel_before_config_is_saved() {
        let root = TempDir::new().unwrap();
        let names = [
            RUNTIME_ROOT_ENV,
            "HERMES_UPDATE_CHANNEL",
            "HERMES_UPDATE_RUNTIME_BASE_URL",
            "HERMES_UPDATE_RUNTIME_MANIFEST_URL",
            "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
            "HERMES_RUNTIME_UPDATE_BASE_URL",
            "HERMES_RUNTIME_UPDATE_CHANNEL",
            "HERMES_UI_UPDATE_MANIFEST_URL",
            "HERMES_UI_UPDATE_BASE_URL",
            "HERMES_UI_UPDATE_CHANNEL",
        ];
        let previous: Vec<_> = names
            .iter()
            .map(|name| (*name, std::env::var_os(name)))
            .collect();
        for name in names {
            std::env::remove_var(name);
        }
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());
        std::env::set_var("HERMES_UPDATE_CHANNEL", "canary");
        let runtime_url = configured_manifest_url();
        let ui_url = crate::process::ui_update::ui_manifest_url();
        let persisted = crate::update_config::update_config_path().exists();
        for (name, value) in previous {
            if let Some(value) = value {
                std::env::set_var(name, value);
            } else {
                std::env::remove_var(name);
            }
        }
        assert!(!persisted);
        assert_eq!(
            runtime_url,
            Some(format!(
                "{}/canary-{}-{}.json",
                crate::update_config::DEFAULT_RUNTIME_BASE_URL,
                current_platform(),
                current_arch()
            ))
        );
        assert!(ui_url.unwrap().ends_with(&format!(
            "/canary-{}-{}.json",
            current_platform(),
            current_arch()
        )));
    }

    #[test]
    #[serial]
    fn public_key_ignores_disk_key_and_rejects_self_signed_manifest() {
        let root = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let _pem = UpdateTestEnv::unset("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        let _file = UpdateTestEnv::unset("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_FILE");
        let _url = UpdateTestEnv::unset("HERMES_RUNTIME_UPDATE_MANIFEST_URL");
        let _source = UpdateTestEnv::unset("HERMES_UPDATE_RUNTIME_MANIFEST_URL");
        let url = "https://mirror.example/runtime.json";
        let (key, pem) = test_keypair();
        write_json_file(
            &crate::update_config::update_config_path(),
            &serde_json::json!({
                "runtimeManifestUrl": url, "runtimePublicKeyPem": pem,
                "verifySignature": false, "verifySha256": false
            }),
        )
        .unwrap();
        assert_eq!(configured_manifest_url().as_deref(), Some(url));
        let mut manifest = fixture_manifest();
        sign_manifest(&key, &mut manifest);
        verify_signature_with_key(&manifest, &pem).unwrap();
        assert!(verify_signature(&manifest).is_err());
        let app = crate::identity::APP_IDENTITY;
        let expected = [
            app.runtime_public_key_pem,
            app.runtime_legacy_public_key_pem,
        ]
        .map(|key| key.trim().replace("\\n", "\n"))
        .into_iter()
        .filter(|key| !key.is_empty())
        .collect::<Vec<_>>();
        let configured = configured_public_key().unwrap_or_default();
        let actual = configured
            .split_inclusive("-----END PUBLIC KEY-----")
            .map(str::trim)
            .collect::<Vec<_>>();
        assert_eq!(actual, expected);
    }

    #[test]
    #[serial_test::serial]
    fn runtime_key_rotation_accepts_both_signers_and_isolates_overrides() {
        let (v2, primary) = ephemeral_keypair();
        let (v1, legacy) = ephemeral_keypair();
        let (unknown, _) = ephemeral_keypair();
        let root = TempDir::new().unwrap();
        let path = root.path().join("keys.pem");
        let _direct = UpdateTestEnv::unset("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        let _file = UpdateTestEnv::set("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_FILE", &path);
        assert!(configured_public_key().is_none());
        let both = format!("{primary}{legacy}");
        fs::write(&path, &both).unwrap();
        let mut manifest = fixture_manifest();
        for key in [&v2, &v1] {
            sign_manifest(key, &mut manifest);
            verify_signature(&manifest).unwrap();
            let mut tampered = manifest.clone();
            tampered.source_commit.push('0');
            assert!(verify_signature(&tampered).is_err());
        }
        sign_manifest(&unknown, &mut manifest);
        assert!(verify_signature(&manifest).is_err());
        sign_manifest(&v1, &mut manifest);
        {
            let _pem = UpdateTestEnv::set(
                "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM",
                both.replace('\n', "\\n"),
            );
            verify_signature(&manifest).unwrap();
        }
        fs::write(&path, &primary).unwrap();
        assert!(verify_signature(&manifest).is_err());
        fs::write(&path, &both).unwrap();
        for value in [primary.as_str(), "", "invalid"] {
            let _pem = UpdateTestEnv::set("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", value);
            assert!(verify_signature(&manifest).is_err());
        }
        assert!(verify_signature_with_key(&manifest, &format!("{both}junk")).is_err());
    }

    #[test]
    #[serial]
    fn public_key_uses_trusted_env_pem_then_file() {
        let root = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let _pem = UpdateTestEnv::unset("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
        let (key, pem) = test_keypair();
        let key_file = root.path().join("key.pem");
        fs::write(&key_file, &pem).unwrap();
        let _file = UpdateTestEnv::set("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_FILE", &key_file);
        let mut manifest = fixture_manifest();
        sign_manifest(&key, &mut manifest);
        verify_signature(&manifest).unwrap();

        let direct = SigningKey::from_bytes(&[9; 32]);
        let direct_pem = direct
            .verifying_key()
            .to_public_key_pem(Default::default())
            .unwrap();
        std::env::set_var(
            "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM",
            direct_pem.replace('\n', "\\n"),
        );
        assert!(verify_signature(&manifest).is_err());
        sign_manifest(&direct, &mut manifest);
        verify_signature(&manifest).unwrap();
    }

    #[tokio::test]
    #[serial]
    async fn prepared_runtime_enforces_signature_and_sha256_with_disabled_config_flags() {
        let root = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let (key, pem) = test_keypair();
        let _pem = UpdateTestEnv::set("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);
        write_json_file(
            &crate::update_config::update_config_path(),
            &serde_json::json!({
                "verifySignature": false, "verifySha256": false
            }),
        )
        .unwrap();
        let mut manifest = fixture_manifest();
        manifest.platform = current_platform().into();
        manifest.arch = current_arch().into();
        manifest.kernel_version = "1.0.3".into();
        manifest.runtime_version = "1.0.3-cn.17".into();
        manifest.runtime_revision = 17;
        manifest.sha256 = sha256_hex(b"expected archive");
        fs::create_dir_all(downloads_root()).unwrap();
        fs::write(downloads_root().join("1.0.3-cn.17.zip"), b"changed archive").unwrap();

        sign_manifest(&SigningKey::from_bytes(&[9; 32]), &mut manifest);
        let invalid = apply_prepared_runtime(manifest.clone()).await;
        assert_eq!(invalid.error.as_deref(), Some("更新包签名校验失败"));
        sign_manifest(&key, &mut manifest);
        let corrupt = apply_prepared_runtime(manifest).await;
        assert_eq!(
            corrupt.error.as_deref(),
            Some("内核更新包完整性校验未通过，请重新下载")
        );
        assert!(read_current_record().is_none());
    }

    fn seed_test_version_on_disk(
        root: &Path,
        version: &str,
        previous: Option<&str>,
    ) -> RuntimeInstallRecord {
        let dir = root.join("versions").join(version);
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join(format!(
            "{}-{}-{}{}",
            RUNTIME_BASENAME,
            current_platform(),
            current_arch(),
            executable_extension()
        ));
        fs::write(&exe, b"stub-runtime").unwrap();
        let record = RuntimeInstallRecord {
            schema_version: MANIFEST_SCHEMA_VERSION,
            runtime_version: version.to_string(),
            kernel_version: "1.0.3".to_string(),
            runtime_flavor: "cn".to_string(),
            runtime_revision: 16,
            platform: current_platform().to_string(),
            arch: current_arch().to_string(),
            path: dir.to_string_lossy().to_string(),
            executable_path: exe.to_string_lossy().to_string(),
            source: "update".to_string(),
            installed_at: "2026-12-30T00:00:00Z".to_string(),
            source_repo: None,
            source_commit: None,
            local_dirty_hash: None,
            artifact_sha256: None,
            previous_runtime_version: previous.map(str::to_owned),
        };
        write_json_file(&root.join(CURRENT_FILE), &record).unwrap();
        record
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn rollback_reverifies_legacy_manifest_with_the_current_runtime_keys() {
        use std::os::unix::fs::PermissionsExt;

        let root = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let (_, primary) = ephemeral_keypair();
        let (v1, legacy) = ephemeral_keypair();
        let _keys = UpdateTestEnv::set(
            "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM",
            format!("{primary}{legacy}"),
        );
        let previous = seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        fs::write(&previous.executable_path, "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(&previous.executable_path, fs::Permissions::from_mode(0o700)).unwrap();
        let mut manifest = fixture_manifest();
        manifest.platform = current_platform().into();
        manifest.arch = current_arch().into();
        manifest.runtime_version = previous.runtime_version.clone();
        manifest.runtime_revision = previous.runtime_revision;
        manifest.kernel_version = previous.kernel_version.clone();
        sign_manifest(&v1, &mut manifest);
        let path = Path::new(&previous.path).join(MANIFEST_FILE);
        write_json_file(&path, &manifest).unwrap();
        seed_test_version_on_disk(root.path(), "1.0.3-cn.17", Some(&previous.runtime_version));
        assert_eq!(
            stage_rollback().await.unwrap().runtime_version,
            previous.runtime_version
        );
        {
            let _only_v2 = UpdateTestEnv::set("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", primary);
            assert!(stage_rollback().await.unwrap_err().contains("签名校验失败"));
        }
        manifest.sha256.push('0');
        write_json_file(&path, &manifest).unwrap();
        assert!(stage_rollback().await.unwrap_err().contains("签名校验失败"));
        fs::write(&path, "{").unwrap();
        assert!(stage_rollback().await.unwrap_err().contains("无法解析"));
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn review_failed_last_good_validation_falls_back_to_checked_previous() {
        use std::os::unix::fs::PermissionsExt;
        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let previous = seed_test_version_on_disk(root.path(), "1.0.3-cn.15", None);
        fs::write(&previous.executable_path, "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(&previous.executable_path, fs::Permissions::from_mode(0o700)).unwrap();
        for version in ["1.0.3-cn.16", "1.0.3-cn.14"] {
            let cached = seed_test_version_on_disk(root.path(), version, None);
            fs::write(&cached.executable_path, "#!/bin/sh\nexit 1\n").unwrap();
            fs::set_permissions(&cached.executable_path, fs::Permissions::from_mode(0o700))
                .unwrap();
            promote_current_runtime_to_lkg().unwrap().unwrap();
            seed_test_version_on_disk(root.path(), "1.0.3-cn.17", Some("1.0.3-cn.15"));
            assert!(stage_lkg_rollback().await.is_err());
            assert_eq!(
                stage_manual_rollback(true).await.unwrap().runtime_version,
                "1.0.3-cn.15"
            );
        }
        fs::write(&previous.executable_path, "#!/bin/sh\nexit 1\n").unwrap();
        assert!(stage_manual_rollback(true).await.is_err());
        assert_eq!(
            read_current_record().unwrap().runtime_version,
            "1.0.3-cn.17"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn review_offline_software_rollback_prefers_verified_cache_over_previous() {
        use crate::process::gateway_control::{
            REQUIRED_MANAGED_CAPABILITIES, REQUIRED_TICKET_PURPOSES,
        };
        use std::os::unix::fs::PermissionsExt;
        use tauri::{
            test::{mock_builder, mock_context, noop_assets},
            Manager,
        };
        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(RUNTIME_ROOT_ENV, root.path());
        let probe = serde_json::json!({
            "protocol":1, "purposes":REQUIRED_TICKET_PURPOSES,
            "managed_lifecycle_revision":1, "managed_capabilities":REQUIRED_MANAGED_CAPABILITIES,
        });
        for version in ["1.0.3-cn.15", "1.0.3-cn.16"] {
            let cached = seed_test_version_on_disk(root.path(), version, None);
            fs::write(
                &cached.executable_path,
                format!("#!/bin/sh\necho '{probe}'\n"),
            )
            .unwrap();
            fs::set_permissions(&cached.executable_path, fs::Permissions::from_mode(0o700))
                .unwrap();
        }
        promote_current_runtime_to_lkg().unwrap().unwrap();
        seed_test_version_on_disk(root.path(), "1.0.3-cn.17", Some("1.0.3-cn.15"));
        assert_eq!(
            stage_rollback().await.unwrap().runtime_version,
            "1.0.3-cn.15"
        );
        let app = mock_builder()
            .manage(crate::state::AppState::new())
            .build(mock_context(noop_assets()))
            .unwrap();
        crate::commands::software_update::test_runtime_change(app.handle(), &app.state(), None)
            .await
            .unwrap();
        assert_eq!(
            read_current_record().unwrap().runtime_version,
            "1.0.3-cn.16"
        );
    }

    #[test]
    #[serial]
    fn rescue_offline_rollback_prefers_verified_cache_and_falls_back_to_previous() {
        let root = TempDir::new().unwrap();
        let previous = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());
        seed_test_version_on_disk(root.path(), "1.0.3-cn.15", None);
        seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        promote_current_runtime_to_lkg().unwrap().unwrap();
        seed_test_version_on_disk(root.path(), "1.0.3-cn.17", Some("1.0.3-cn.15"));
        assert_eq!(
            manual_rollback_target(true).unwrap().0.runtime_version,
            "1.0.3-cn.16"
        );
        assert_eq!(
            manual_rollback_target(false).unwrap().0.runtime_version,
            "1.0.3-cn.15"
        );
        quarantine_runtime_version("1.0.3-cn.16", "crash").unwrap();
        assert_eq!(
            manual_rollback_target(true).unwrap().0.runtime_version,
            "1.0.3-cn.15"
        );
        fs::remove_file(last_good_record_path()).unwrap();
        assert_eq!(
            manual_rollback_target(true).unwrap().0.runtime_version,
            "1.0.3-cn.15"
        );
        match previous {
            Some(path) => std::env::set_var(RUNTIME_ROOT_ENV, path),
            None => std::env::remove_var(RUNTIME_ROOT_ENV),
        }
    }

    #[test]
    #[serial]
    fn rescue_runtime_info_reports_history_and_quarantine() {
        let root = TempDir::new().unwrap();
        let previous = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());
        seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        promote_current_runtime_to_lkg().unwrap().unwrap();
        quarantine_runtime_version("1.0.3-cn.17", "crash").unwrap();
        let info = serde_json::to_value(get_runtime_info(None)).unwrap();
        match previous {
            Some(path) => std::env::set_var(RUNTIME_ROOT_ENV, path),
            None => std::env::remove_var(RUNTIME_ROOT_ENV),
        }
        assert_eq!(info["lastGood"]["runtimeVersion"], "1.0.3-cn.16");
        assert_eq!(info["badVersions"][0]["runtimeVersion"], "1.0.3-cn.17");
        assert_eq!(info["autoRestartCount"], 0);
        assert_eq!(info["supervisorPaused"], false);
        assert!(info.get("lastExitCode").is_none());
    }

    #[test]
    #[serial]
    fn lkg_promotion_quarantine_and_rollback_selection_stay_scoped_to_runtime_root() {
        let root = TempDir::new().unwrap();
        let prev_env = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());

        // 1. Install v16 and verify unpromoted previous does NOT count as verified LKG.
        seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        seed_test_version_on_disk(root.path(), "1.0.3-cn.17", Some("1.0.3-cn.16"));
        assert!(verified_lkg_rollback_candidate().is_err());

        // 2. Promote v16 as verified LKG (stored strictly inside runtime_root()).
        seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        quarantine_runtime_version("1.0.3-cn.16", "old-crash").unwrap();
        assert!(is_version_quarantined("1.0.3-cn.16"));
        let promoted = promote_current_runtime_to_lkg().unwrap().unwrap();
        assert_eq!(promoted.runtime_version, "1.0.3-cn.16");
        assert!(last_good_record_path().starts_with(root.path()));
        assert!(bad_versions_path().starts_with(root.path()));
        // Promotion clears any prior quarantine for that newly-verified version.
        assert!(!is_version_quarantined("1.0.3-cn.16"));

        // 3. Upgrade to v17 (crashing version). Verified LKG candidate is v16 and clears previous.
        seed_test_version_on_disk(root.path(), "1.0.3-cn.17", Some("1.0.3-cn.16"));
        let (crashing, target) = verified_lkg_rollback_candidate().unwrap();
        assert_eq!(crashing.runtime_version, "1.0.3-cn.17");
        assert_eq!(target.runtime_version, "1.0.3-cn.16");
        assert_eq!(target.previous_runtime_version, None);

        // 4. Quarantine v17 and switch current back to v16 -> no rollback ping-pong!
        quarantine_runtime_version("1.0.3-cn.17", "crash-loop auto-rollback").unwrap();
        assert!(is_version_quarantined("1.0.3-cn.17"));
        let published = publish_record(target);
        assert!(published.ok);
        assert_eq!(
            read_current_record().unwrap().runtime_version,
            "1.0.3-cn.16"
        );
        // LKG matches current -> refuses to roll back again.
        assert!(verified_lkg_rollback_candidate().is_err());

        // Manual rollback_candidate also refuses a quarantined previous version.
        seed_test_version_on_disk(root.path(), "1.0.3-cn.16", Some("1.0.3-cn.17"));
        let manual = rollback_candidate();
        assert!(!manual.ok);
        assert!(
            manual.error.as_deref().unwrap_or("").contains("已被隔离"),
            "{:?}",
            manual.error
        );

        // 5. Quarantining the LKG version itself also blocks auto-rollback.
        seed_test_version_on_disk(root.path(), "1.0.3-cn.18", Some("1.0.3-cn.16"));
        quarantine_runtime_version("1.0.3-cn.16", "lkg-also-failed").unwrap();
        let err = verified_lkg_rollback_candidate().unwrap_err();
        assert!(err.contains("已被隔离"), "{err}");

        match prev_env {
            Some(v) => std::env::set_var(RUNTIME_ROOT_ENV, v),
            None => std::env::remove_var(RUNTIME_ROOT_ENV),
        }
    }

    #[tokio::test]
    #[serial]
    async fn quarantined_versions_are_skipped_by_bundled_and_update_checks() {
        let root = TempDir::new().unwrap();
        let resources = TempDir::new().unwrap();
        let prev_env = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());

        // Active healthy LKG v16; v17 is quarantined after crash-loop auto-rollback.
        seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        quarantine_runtime_version("1.0.3-cn.17", "crash-loop auto-rollback").unwrap();

        let bundled_manifest = RuntimeUpdateManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            channel: DEFAULT_CHANNEL.to_string(),
            runtime_version: "1.0.3-cn.17".to_string(),
            kernel_version: "1.0.3".to_string(),
            runtime_flavor: "cn".to_string(),
            runtime_revision: 17,
            platform: current_platform().to_string(),
            arch: current_arch().to_string(),
            artifact_url: "https://example.invalid/runtime.zip".to_string(),
            sha256: "a".repeat(64),
            signature: "sig".to_string(),
            source_repo: "Eynzof/Hermes-CN-Core".to_string(),
            source_commit: "deadbeef".to_string(),
            min_app_version: None,
            created_at: None,
        };
        let bundled_dir = resources.path().join("bundled-runtime");
        fs::create_dir_all(&bundled_dir).unwrap();
        write_json_file(&bundled_dir.join(MANIFEST_FILE), &bundled_manifest).unwrap();
        fs::write(bundled_dir.join("runtime.zip"), b"not-even-used").unwrap();

        // Restart bundled probe must NOT overwrite healthy v16 with quarantined v17.
        assert!(!bundled_replacement_needed(Some(resources.path())));
        let install_res = install_bundled_runtime_if_needed(Some(resources.path())).await;
        assert!(install_res.ok, "{:?}", install_res.error);
        assert!(install_res.installed.is_none());
        assert_eq!(
            read_current_record().unwrap().runtime_version,
            "1.0.3-cn.16"
        );

        // Online update check must also skip quarantined v17 while accepting newer v18.
        assert!(!runtime_candidate_is_newer(&bundled_manifest));
        let mut newer_clean = bundled_manifest.clone();
        newer_clean.runtime_version = "1.0.3-cn.18".to_string();
        newer_clean.runtime_revision = 18;
        assert!(runtime_candidate_is_newer(&newer_clean));

        match prev_env {
            Some(v) => std::env::set_var(RUNTIME_ROOT_ENV, v),
            None => std::env::remove_var(RUNTIME_ROOT_ENV),
        }
    }

    #[test]
    #[serial]
    fn promote_lkg_rejects_local_source_outside_versions_and_owner_mismatch() {
        let root = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        let prev_env = std::env::var_os(RUNTIME_ROOT_ENV);
        std::env::set_var(RUNTIME_ROOT_ENV, root.path());

        // 1. local-source dev runtime must never be promoted to LKG.
        let mut local = seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        local.source = "local-source".to_string();
        write_json_file(&root.path().join(CURRENT_FILE), &local).unwrap();
        assert_eq!(promote_current_runtime_to_lkg().unwrap(), None);
        assert!(!last_good_record_path().exists());

        // 2. Runtime outside versions_root() must never be promoted to LKG.
        let outside_exe = outside.path().join("hermes-agent-cn-runtime");
        fs::write(&outside_exe, b"stub").unwrap();
        let mut escaped = seed_test_version_on_disk(root.path(), "1.0.3-cn.16", None);
        escaped.path = outside.path().to_string_lossy().to_string();
        escaped.executable_path = outside_exe.to_string_lossy().to_string();
        write_json_file(&root.path().join(CURRENT_FILE), &escaped).unwrap();
        assert_eq!(promote_current_runtime_to_lkg().unwrap(), None);
        assert!(!last_good_record_path().exists());

        // 3. Mismatched live managed-gateway-owner.json blocks LKG promotion.
        seed_test_version_on_disk(root.path(), "1.0.3-cn.17", None);
        let owner_path = managed_host_state_dir().join("managed-gateway-owner.json");
        write_json_file(
            &owner_path,
            &serde_json::json!({"runtime_version": "1.0.3-cn.16"}),
        )
        .unwrap();
        assert_eq!(promote_current_runtime_to_lkg().unwrap(), None);
        assert!(!last_good_record_path().exists());

        // Matching owner version permits promotion.
        write_json_file(
            &owner_path,
            &serde_json::json!({"runtime_version": "1.0.3-cn.17"}),
        )
        .unwrap();
        let promoted = promote_current_runtime_to_lkg().unwrap().unwrap();
        assert_eq!(promoted.runtime_version, "1.0.3-cn.17");

        match prev_env {
            Some(v) => std::env::set_var(RUNTIME_ROOT_ENV, v),
            None => std::env::remove_var(RUNTIME_ROOT_ENV),
        }
    }
}
