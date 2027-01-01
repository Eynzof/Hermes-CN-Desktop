use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::State;
use tempfile::NamedTempFile;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::commands::restart::{self, RespawnOutcome};
use crate::error::{AppError, AppResult};
use crate::process::gateway_control::{self, GatewayTicketPurpose};
use crate::process::lifecycle;
use crate::process::managed_gateway::ManagedGatewayMeta;
use crate::process::ws_dialer::BackendSnapshot;
use crate::profile_name::{profile_has_core_identity, profile_is_tombstoned};
use crate::state::{AppState, DashboardAuth};

const BACKUP_SCHEMA_VERSION: u32 = 1;
const BACKUP_KIND: &str = "hermes-profile-backup";
const MAX_BACKUP_ZIP_FILES: usize = 50_000;
const MAX_BACKUP_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_BACKUP_MANIFEST_BYTES: u64 = 1024 * 1024;
const SKIP_MISSED_ON_RESUME: &str = "skip_missed_on_resume";
const RESTORED_CRON_PAUSED_REASON: &str =
    "备份恢复副本默认暂停，避免与原档案重复执行；可在定时任务页按需恢复";
static STAGING_SEQ: AtomicU64 = AtomicU64::new(0);
#[allow(dead_code)]
const SECRET_FILES: &[&str] = &[".env", "auth.json", ".anthropic_oauth.json"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum BackupEntryKind {
    File,
    Directory,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct BackupManifestEntry {
    path: String,
    kind: BackupEntryKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    size_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct BackupManifest {
    schema_version: u32,
    kind: String,
    source_profile_name: String,
    exported_at: u64,
    desktop_version: String,
    includes_secrets: bool,
    includes_sessions: bool,
    entries: Vec<BackupManifestEntry>,
}

#[derive(Debug, Clone)]
struct PlannedBackupEntry {
    source_path: PathBuf,
    zip_path: String,
    manifest_entry: BackupManifestEntry,
    #[cfg(unix)]
    mode: Option<u32>,
}

#[derive(Debug, Clone, Default)]
struct BackupArchiveStats {
    file_count: usize,
    total_bytes: u64,
    entries: Vec<BackupManifestEntry>,
    top_level_entries: Vec<String>,
    warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupExportResult {
    pub ok: bool,
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hermes_home: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    pub file_count: usize,
    pub total_bytes: u64,
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupImportInput {
    #[serde(default)]
    pub preserve_cron_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupImportResult {
    pub ok: bool,
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_profile_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hermes_home: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gateway_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_token: Option<String>,
    pub imported_entries: Vec<String>,
    pub file_count: usize,
    pub total_bytes: u64,
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovered_previous_profile: Option<bool>,
    #[serde(default)]
    pub paused_cron_jobs: usize,
    /// True when switched in-place on a multiplexed unified Managed Gateway
    /// without restarting the backend process or interrupting other profiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub soft_switched: Option<bool>,
    /// Authoritative monotonic `AppState.profile_generation` committed by this
    /// restore so delayed results can never supersede a newer profile switch (R5 P0).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_generation: Option<u64>,
}

fn unix_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Gregorian calendar conversion adapted from Howard Hinnant's `civil_from_days`.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + if m <= 2 { 1 } else { 0 }, m as u32, d as u32)
}

fn utc_iso8601_now() -> String {
    let secs = unix_timestamp() as i64;
    let days = secs.div_euclid(86_400);
    let secs_of_day = secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}+00:00")
}

/// Python truthiness semantics matching Core `cron/jobs.py` (`bool(job.get(...))`).
fn json_is_truthy(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Null => false,
        serde_json::Value::Bool(b) => *b,
        serde_json::Value::Number(n) => n.as_f64().is_some_and(|v| v != 0.0),
        serde_json::Value::String(s) => !s.is_empty(),
        serde_json::Value::Array(arr) => !arr.is_empty(),
        serde_json::Value::Object(map) => !map.is_empty(),
    }
}

/// Mirrors Core `cron/jobs.py::is_terminal_job` and `_is_recoverable_error_job`
/// using exact string comparison (NO `.trim()`): `"completed "` (trailing space),
/// `"failed"`, `"cancelled"`, and `"expired"` are NOT terminal in Core and will
/// still be scheduled by `get_due_jobs()` when enabled.
fn is_terminal_cron_job(job: &serde_json::Map<String, serde_json::Value>) -> bool {
    let state = job.get("state").and_then(|v| v.as_str());
    if state == Some("completed") {
        return true;
    }
    if state == Some("error") {
        let kind = job
            .get("schedule")
            .and_then(|v| v.as_object())
            .and_then(|s| s.get("kind"))
            .and_then(|v| v.as_str());
        return !matches!(kind, Some("cron") | Some("interval"));
    }
    false
}

/// Pause one active, non-terminal cron job record in place using Core
/// `cron/jobs.py` (`pause_job(..., skip_missed=True)` & `_self_disable_half_paused`)
/// semantics: `enabled=false`, `state="paused"`, `paused_at`, `paused_reason`,
/// `skip_missed_on_resume=true`, `next_run_at=null`, and remove `pending_slot`.
/// Contradictory `enabled: true` records that already carry truthy `paused_at` /
/// `paused_reason` keep their original values (Core `cron/jobs.py:2955-2959`).
fn pause_cron_job_record(
    job: &mut serde_json::Map<String, serde_json::Value>,
    paused_at: &str,
) -> bool {
    let enabled = job.get("enabled").map(json_is_truthy).unwrap_or(true);
    if !enabled || is_terminal_cron_job(job) {
        return false;
    }
    let has_paused_at = job.get("paused_at").is_some_and(json_is_truthy);
    let has_paused_reason = job.get("paused_reason").is_some_and(json_is_truthy);
    job.insert("enabled".to_string(), serde_json::Value::Bool(false));
    job.insert(
        "state".to_string(),
        serde_json::Value::String("paused".to_string()),
    );
    if !has_paused_at {
        job.insert(
            "paused_at".to_string(),
            serde_json::Value::String(paused_at.to_string()),
        );
    }
    if !has_paused_reason {
        job.insert(
            "paused_reason".to_string(),
            serde_json::Value::String(RESTORED_CRON_PAUSED_REASON.to_string()),
        );
    }
    job.insert(
        SKIP_MISSED_ON_RESUME.to_string(),
        serde_json::Value::Bool(true),
    );
    job.insert("next_run_at".to_string(), serde_json::Value::Null);
    job.remove("pending_slot");
    true
}

/// Escape unescaped ASCII control characters (`0x00..=0x1f`) inside JSON string
/// literals to mirror Python `json.loads(raw, strict=False)` in Core
/// `cron/jobs.py::_parse_jobs_file`.
fn escape_raw_json_control_chars(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_string = false;
    let mut escaped = false;
    for ch in input.chars() {
        if in_string {
            if escaped {
                out.push(ch);
                escaped = false;
            } else if ch == '\\' {
                out.push(ch);
                escaped = true;
            } else if ch == '"' {
                out.push(ch);
                in_string = false;
            } else if (ch as u32) < 0x20 {
                match ch {
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    '\u{0008}' => out.push_str("\\b"),
                    '\u{000c}' => out.push_str("\\f"),
                    other => out.push_str(&format!("\\u{:04x}", other as u32)),
                }
            } else {
                out.push(ch);
            }
        } else {
            if ch == '"' {
                in_string = true;
            }
            out.push(ch);
        }
    }
    out
}

/// Tolerant parser matching Core `cron/jobs.py::_parse_jobs_file`: strips UTF-8
/// BOM (`utf-8-sig`) and retries with raw control chars escaped (`strict=False`).
fn parse_cron_jobs_tolerant(raw: &str) -> Result<serde_json::Value, serde_json::Error> {
    let stripped = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    match serde_json::from_str::<serde_json::Value>(stripped) {
        Ok(doc) => Ok(doc),
        Err(_) => {
            serde_json::from_str::<serde_json::Value>(&escape_raw_json_control_chars(stripped))
        }
    }
}

/// Atomically replace `cron/jobs.json` via a sibling tempfile so read-only
/// (`0400`) files in the backup are still cleanly rewritten and never bypassed.
fn atomic_replace_cron_jobs_file(jobs_path: &Path, serialized: &str) -> AppResult<()> {
    let cron_dir = jobs_path.parent().ok_or_else(|| {
        AppError::FileError(format!("定时任务设置路径无效：{}", jobs_path.display()))
    })?;
    let existing_perms = fs::metadata(jobs_path).ok().map(|meta| meta.permissions());

    #[cfg(unix)]
    let saved_dir_mode = {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(cron_dir)?.permissions().mode() & 0o777;
        if mode & 0o200 == 0 {
            fs::set_permissions(cron_dir, fs::Permissions::from_mode(mode | 0o700))?;
            Some(mode)
        } else {
            None
        }
    };

    let write_res: AppResult<()> = (|| {
        let mut tmp = NamedTempFile::new_in(cron_dir)?;
        tmp.write_all(serialized.as_bytes())?;
        tmp.as_file().sync_all()?;
        #[cfg(unix)]
        if let Some(perms) = existing_perms.clone() {
            let _ = tmp.as_file().set_permissions(perms);
        }
        #[cfg(windows)]
        if let Some(mut perms) = existing_perms.clone() {
            if perms.readonly() {
                // Windows clears FILE_ATTRIBUTE_READONLY here. Unix mode bits
                // are handled by the separate permissions branch above.
                #[expect(clippy::permissions_set_readonly_false)]
                perms.set_readonly(false);
                let _ = fs::set_permissions(jobs_path, perms);
            }
        }
        tmp.persist(jobs_path).map_err(|err| {
            AppError::FileError("无法保存定时任务的暂停状态，已停止恢复".into()).with_raw(err.error)
        })?;
        #[cfg(windows)]
        if let Some(perms) = existing_perms {
            let _ = fs::set_permissions(jobs_path, perms);
        }
        Ok(())
    })();

    #[cfg(unix)]
    if let Some(mode) = saved_dir_mode {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(cron_dir, fs::Permissions::from_mode(mode));
    }

    write_res
}

/// Prepare `staging/cron/jobs.json` BEFORE publishing the restored profile so a
/// live unified gateway ticker can never race and fire duplicate jobs.
/// Fail-closed: if `cron/jobs.json` exists under default pause mode and cannot
/// be parsed or atomically persisted, return `Err` to abort publishing.
fn prepare_staging_cron_jobs(staging: &Path, preserve_cron_enabled: bool) -> AppResult<usize> {
    if preserve_cron_enabled {
        return Ok(0);
    }
    let jobs_path = staging.join("cron").join("jobs.json");
    match fs::symlink_metadata(&jobs_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(AppError::FileError(
                    "备份中的定时任务设置文件异常，无法安全暂停任务，已中止恢复。".to_string(),
                ));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(err) => {
            return Err(AppError::FileError(
                "无法检查定时任务设置，已中止恢复，防止任务意外执行。".into(),
            )
            .with_raw(err));
        }
    }

    let bytes = fs::read(&jobs_path).map_err(|err| {
        AppError::FileError("无法读取定时任务设置，已中止恢复，防止任务意外执行。".into())
            .with_raw(err)
    })?;
    let raw = String::from_utf8(bytes).map_err(|err| {
        AppError::FileError("定时任务设置的文本编码无效，已中止恢复，防止任务意外执行。".into())
            .with_raw(err)
    })?;
    let mut doc = parse_cron_jobs_tolerant(&raw).map_err(|err| {
        AppError::FileError("无法解析备份中的定时任务设置，已中止恢复，防止任务意外执行。".into())
            .with_raw(err)
    })?;

    let paused_at = utc_iso8601_now();
    let mut paused_count = 0usize;
    match &mut doc {
        serde_json::Value::Object(root) => match root.get_mut("jobs") {
            Some(serde_json::Value::Array(jobs)) => {
                for entry in jobs.iter_mut() {
                    if let Some(map) = entry.as_object_mut() {
                        if pause_cron_job_record(map, &paused_at) {
                            paused_count += 1;
                        }
                    }
                }
            }
            Some(serde_json::Value::Object(jobs_map)) => {
                for entry in jobs_map.values_mut() {
                    if let Some(map) = entry.as_object_mut() {
                        if pause_cron_job_record(map, &paused_at) {
                            paused_count += 1;
                        }
                    }
                }
            }
            None => return Ok(0),
            _ => {
                return Err(AppError::FileError(
                    "备份中的定时任务设置格式不受支持，已中止恢复，防止任务意外执行。".to_string(),
                ));
            }
        },
        serde_json::Value::Array(jobs) => {
            for entry in jobs.iter_mut() {
                if let Some(map) = entry.as_object_mut() {
                    if pause_cron_job_record(map, &paused_at) {
                        paused_count += 1;
                    }
                }
            }
        }
        _ => {
            return Err(AppError::FileError(
                "备份中的定时任务设置格式不受支持，已中止恢复，防止任务意外执行。".to_string(),
            ));
        }
    }

    if paused_count == 0 {
        return Ok(0);
    }

    let serialized = serde_json::to_string_pretty(&doc).map_err(|err| {
        AppError::FileError("无法保存暂停后的定时任务设置，已中止恢复，防止任务意外执行。".into())
            .with_raw(err)
    })?;
    atomic_replace_cron_jobs_file(&jobs_path, &serialized)?;
    Ok(paused_count)
}

fn suggested_backup_file_name(profile: &str) -> String {
    format!(
        "hermes-backup-{}-{}.zip",
        sanitize_profile_name(profile),
        unix_timestamp()
    )
}

fn zip_error(err: zip::result::ZipError) -> AppError {
    AppError::FileError("无法读写备份压缩包，请检查文件是否完整".into()).with_raw(err)
}

fn ensure_zip_extension(mut path: PathBuf) -> PathBuf {
    let is_zip = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    if !is_zip {
        path.set_extension("zip");
    }
    path
}

fn path_to_zip_rel(path: &Path) -> String {
    path.components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_string_lossy().replace('\\', "/")),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

fn should_skip_profile_root_entry(profile: &str, name: &str) -> bool {
    name == ".backup-import-staging"
        || name == ".migration-staging"
        || name == crate::process::runtime::PLUGIN_WORK_DIR
        || name == crate::bundled_skills_ledger::TXN_ROOT_DIR
        || (profile == "default" && matches!(name, "profiles" | "active_profile"))
}

fn should_skip_nested_entry(name: &str) -> bool {
    name == "__pycache__"
        || name.ends_with(".pyc")
        || name.ends_with(".pyo")
        || name.ends_with(".sock")
        || name.ends_with(".tmp")
}

// These paths are created by the profile's Core services. A dependency lockfile
// or a lock with the same basename in a user project must survive a restore.
const PROFILE_RUNTIME_LOCKS: &[&str] = &[
    crate::bundled_skills_ledger::LOCK_FILE,
    "gateway.lock",
    "auth.lock",
    ".backup.lock",
    ".install_id.lock",
    ".sync.lock",
    ".mcp-discovery.lock",
    ".config.yaml.lock",
    "shell-hooks-allowlist.json.lock",
    "runtime/active_sessions.lock",
    "runtime/wake-word.lock",
    "extensions/.hindsight-install.lock",
    "skills/.usage.json.lock",
    "memories/MEMORY.md.lock",
    "memories/USER.md.lock",
    "cron/.jobs.lock",
    "cron/.tick.lock",
    "kanban/.dispatcher.lock",
    "kanban.db.init.lock",
    "kanban.db.dispatch.lock",
];

fn is_profile_runtime_lock(rel: &str) -> bool {
    if !rel.ends_with(".lock") {
        return false;
    }
    if let Some(port) = rel
        .strip_prefix(".port-locks/")
        .and_then(|s| s.strip_suffix(".lock"))
    {
        return port.parse::<u16>().is_ok_and(|n| n.to_string() == port);
    }
    static SCOPED_LOCKS: std::sync::LazyLock<regex::RegexSet> = std::sync::LazyLock::new(|| {
        regex::RegexSet::new([
            r"^cron/\.fire-[0-9a-f]{12}5[0-9a-f]{3}[89ab][0-9a-f]{15}\.lock$",
            r"^kanban/boards/[a-z0-9][a-z0-9_-]{0,63}/kanban\.db\.(init|dispatch)\.lock$",
            r"^plugin-data/agent-plugin-[A-Za-z0-9_-]+/\.state\.json\.lock$",
        ])
        .expect("valid profile lock paths")
    });
    PROFILE_RUNTIME_LOCKS.contains(&rel)
        || (!rel.starts_with("kanban/boards/default/") && SCOPED_LOCKS.is_match(rel))
}

#[cfg(unix)]
fn unix_mode(meta: &fs::Metadata) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    Some(meta.permissions().mode() & 0o777)
}

#[derive(Default)]
struct BackupNotices {
    warnings: Vec<String>,
    counts: BTreeMap<&'static str, usize>,
}

impl BackupNotices {
    fn skipped(&mut self, reason: &'static str, path: &str) {
        log::info!("档案备份：{reason}：{path}");
        *self.counts.entry(reason).or_default() += 1;
    }

    fn into_warnings(mut self) -> Vec<String> {
        self.warnings.extend(
            self.counts
                .into_iter()
                .map(|(reason, count)| format!("{reason}（{count} 项）")),
        );
        self.warnings
    }
}

fn collect_backup_entries(
    root: &Path,
    current: &Path,
    profile: &str,
    backup_path: &Path,
    entries: &mut Vec<PlannedBackupEntry>,
    notices: &mut BackupNotices,
) -> AppResult<()> {
    let mut children = fs::read_dir(current)?.collect::<Result<Vec<_>, _>>()?;
    children.sort_by_key(|entry| entry.file_name());

    for entry in children {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .map_err(|e| AppError::FileError("无法读取备份文件路径".into()).with_raw(e))?;
        let rel = path_to_zip_rel(rel);
        if current == root && should_skip_profile_root_entry(profile, &name_str) {
            notices.skipped("已跳过其他档案或暂存目录", &rel);
            continue;
        }
        if should_skip_nested_entry(&name_str) {
            notices.skipped("已跳过临时条目", &rel);
            continue;
        }
        if same_path(&path, backup_path) {
            notices
                .warnings
                .push(format!("已跳过备份输出文件自身：{}", path.display()));
            continue;
        }

        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            notices
                .warnings
                .push(format!("已跳过符号链接：{}", path.display()));
            continue;
        }

        if meta.is_file() && is_profile_runtime_lock(&rel) {
            notices.skipped("已跳过运行锁", &rel);
            continue;
        }

        if meta.is_dir() {
            entries.push(PlannedBackupEntry {
                source_path: path.clone(),
                zip_path: format!("profile/{}/", rel),
                manifest_entry: BackupManifestEntry {
                    path: rel,
                    kind: BackupEntryKind::Directory,
                    size_bytes: None,
                },
                #[cfg(unix)]
                mode: unix_mode(&meta),
            });
            collect_backup_entries(root, &path, profile, backup_path, entries, notices)?;
        } else if meta.is_file() {
            entries.push(PlannedBackupEntry {
                source_path: path,
                zip_path: format!("profile/{}", rel),
                manifest_entry: BackupManifestEntry {
                    path: rel,
                    kind: BackupEntryKind::File,
                    size_bytes: Some(meta.len()),
                },
                #[cfg(unix)]
                mode: unix_mode(&meta),
            });
        } else {
            notices.warnings.push(format!("已跳过特殊文件：{rel}"));
        }
    }

    Ok(())
}

fn zip_options_for_entry(_entry: &PlannedBackupEntry) -> SimpleFileOptions {
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    #[cfg(unix)]
    {
        if let Some(mode) = _entry.mode {
            return options.unix_permissions(mode);
        }
    }
    options
}

fn has_sqlite_header(path: &Path) -> std::io::Result<bool> {
    let mut header = [0; 16];
    let mut file = fs::File::open(path)?;
    match file.read_exact(&mut header) {
        Ok(()) => Ok(&header == b"SQLite format 3\0"),
        Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        Err(err) => Err(err),
    }
}

fn snapshot_database(source: &Path, destination: &Path, history: bool) -> Result<(), String> {
    use rusqlite::{Connection, DatabaseName, OpenFlags};
    // SQLite may rebuild the shared-memory index as soon as it opens a WAL.
    // Reject a truncated header before letting it touch the companion files.
    let length = fs::metadata(source).map_err(|err| err.to_string())?.len();
    if (1..100).contains(&length) {
        return Err("SQLite 文件头不完整".into());
    }
    let sqlite_error = |err: rusqlite::Error| err.to_string();
    let db = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(sqlite_error)?;
    db.busy_timeout(if history {
        std::time::Duration::from_secs(5)
    } else {
        std::time::Duration::from_millis(250)
    })
    .map_err(sqlite_error)?;
    // Keep the same read view across backup steps even while the application writes.
    db.execute_batch("BEGIN; SELECT count(*) FROM sqlite_schema;")
        .map_err(sqlite_error)?;
    db.backup(DatabaseName::Main, destination, None)
        .map_err(sqlite_error)?;
    drop(db);
    let copy = Connection::open_with_flags(destination, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(sqlite_error)?;
    let check: String = copy
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(sqlite_error)?;
    if check == "ok" {
        Ok(())
    } else {
        Err(check)
    }
}

fn prepare_database_snapshots(
    planned: &mut Vec<PlannedBackupEntry>,
    directory: &Path,
    notices: &mut BackupNotices,
) -> AppResult<()> {
    let mut absorbed = BTreeSet::new();
    for (index, entry) in planned.iter_mut().enumerate() {
        if entry.manifest_entry.kind != BackupEntryKind::File {
            continue;
        }
        let rel = &entry.manifest_entry.path;
        let history = rel == "state.db";
        if !history {
            match has_sqlite_header(&entry.source_path) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(err) => {
                    notices.warnings.push(crate::error::logged_error(
                        &format!("无法识别文件类型，将尝试备份原文件：{rel}"),
                        err,
                    ));
                    continue;
                }
            }
        }
        let destination = directory.join(index.to_string());
        match snapshot_database(&entry.source_path, &destination, history) {
            Ok(()) => {
                entry.source_path = destination;
                #[cfg(unix)]
                if history { entry.mode = Some(0o600); }
                absorbed.insert(format!("{rel}-wal"));
                absorbed.insert(format!("{rel}-shm"));
            }
            Err(err) if history => {
                return Err(AppError::FileError("无法备份会话数据库 state.db，请关闭占用文件的程序后重试".into()).with_raw(err));
            }
            Err(err) => notices.warnings.push(crate::error::logged_error(&format!(
                "无法创建数据库快照：{rel}。将复制可读取的原文件和辅助文件，恢复时请检查数据是否完整。"
            ), err)),
        }
    }
    planned.retain(|entry| {
        let rel = &entry.manifest_entry.path;
        if entry.manifest_entry.kind == BackupEntryKind::File && absorbed.contains(rel) {
            notices.skipped("数据库快照已包含已提交的数据，已跳过辅助文件", rel);
            false
        } else {
            true
        }
    });
    Ok(())
}

fn export_profile_backup_to_path(
    home: &Path,
    profile: &str,
    backup_path: &Path,
) -> AppResult<BackupArchiveStats> {
    if !home.is_dir() {
        return Err(AppError::FileError(format!(
            "数据目录不存在或路径无效：{}",
            home.display()
        )));
    }

    let mut planned = Vec::new();
    let mut notices = BackupNotices::default();
    collect_backup_entries(home, home, profile, backup_path, &mut planned, &mut notices)?;

    let snapshot_dir = tempfile::tempdir()?;
    prepare_database_snapshots(&mut planned, snapshot_dir.path(), &mut notices)?;

    replace_backup_file(backup_path, |file| {
        write_backup_archive(file, &planned, profile, notices.into_warnings())
    })
}

fn replace_backup_file<T>(
    path: &Path,
    write: impl FnOnce(&mut fs::File) -> AppResult<T>,
) -> AppResult<T> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let mut pending = tempfile::Builder::new()
        .prefix(".hermes-export-")
        .suffix(".tmp")
        .tempfile_in(parent)?;
    let result = write(pending.as_file_mut())?;
    pending.as_file().sync_all()?;
    // Close the file before replacing it. On error TempPath removes only the temporary file.
    pending
        .into_temp_path()
        .persist(path)
        .map_err(|err| err.error)?;
    Ok(result)
}

fn check_archive_count(entries: usize) -> AppResult<()> {
    if entries > MAX_BACKUP_ZIP_FILES {
        return Err(AppError::InvalidRequest(format!(
            "备份包共有 {} 个条目，超过上限 {}（含备份清单）",
            entries, MAX_BACKUP_ZIP_FILES
        )));
    }
    Ok(())
}

fn check_payload_size(total_bytes: u64) -> AppResult<()> {
    if total_bytes > MAX_BACKUP_TOTAL_BYTES {
        return Err(AppError::InvalidRequest(format!(
            "备份包未压缩文件总大小超过限制（{} MB）",
            MAX_BACKUP_TOTAL_BYTES / 1024 / 1024
        )));
    }
    Ok(())
}

fn check_manifest_size(size: u64) -> AppResult<()> {
    if size > MAX_BACKUP_MANIFEST_BYTES {
        return Err(AppError::InvalidRequest(format!(
            "备份清单过大（上限 {} MB）",
            MAX_BACKUP_MANIFEST_BYTES / 1024 / 1024
        )));
    }
    Ok(())
}

fn write_backup_archive(
    file: &mut fs::File,
    planned: &[PlannedBackupEntry],
    profile: &str,
    mut warnings: Vec<String>,
) -> AppResult<BackupArchiveStats> {
    let mut zip = ZipWriter::new(file);

    // Write payload entries first; the manifest is written last so it only
    // ever lists entries that actually made it into the archive. A file
    // that cannot be read (e.g. byte-range locked by the running kernel or
    // WebView2 on Windows — os error 33, issue #107 / #427) is skipped with
    // a warning instead of aborting the whole export: the remaining profile
    // data is still far more useful than no backup at all. The file is read
    // fully BEFORE `start_file` so a failed read never leaves a half-written
    // (corrupt) entry inside the zip.
    let mut written_entries: Vec<BackupManifestEntry> = Vec::new();
    let mut file_count = 0usize;
    let mut total_bytes = 0u64;

    for entry in planned {
        let options = zip_options_for_entry(entry);
        match entry.manifest_entry.kind {
            BackupEntryKind::Directory => {
                zip.add_directory(&entry.zip_path, options)
                    .map_err(zip_error)?;
                written_entries.push(entry.manifest_entry.clone());
            }
            BackupEntryKind::File => {
                // Reject oversized files before allocation. Bound the read too, since
                // the file can grow between stat and read. Count only actual bytes.
                if let Ok(meta) = fs::metadata(&entry.source_path) {
                    check_payload_size(total_bytes.saturating_add(meta.len()))?;
                }
                let mut bytes = Vec::new();
                let limit = MAX_BACKUP_TOTAL_BYTES - total_bytes + 1;
                if let Err(err) = fs::File::open(&entry.source_path)
                    .and_then(|source| source.take(limit).read_to_end(&mut bytes))
                {
                    warnings.push(crate::error::logged_error(
                        &format!(
                            "已跳过无法读取的文件，可能被其他程序占用：{}",
                            entry.manifest_entry.path
                        ),
                        err,
                    ));
                    continue;
                }
                total_bytes += bytes.len() as u64;
                check_payload_size(total_bytes)?;
                zip.start_file(&entry.zip_path, options)
                    .map_err(zip_error)?;
                zip.write_all(&bytes)?;
                file_count += 1;
                let mut manifest_entry = entry.manifest_entry.clone();
                manifest_entry.size_bytes = Some(bytes.len() as u64);
                written_entries.push(manifest_entry);
            }
        }
        check_archive_count(written_entries.len() + 1)?; // Reserve manifest.json.
    }

    let manifest = BackupManifest {
        schema_version: BACKUP_SCHEMA_VERSION,
        kind: BACKUP_KIND.to_string(),
        source_profile_name: profile.to_string(),
        exported_at: unix_timestamp(),
        desktop_version: env!("CARGO_PKG_VERSION").to_string(),
        includes_secrets: true,
        includes_sessions: written_entries
            .iter()
            .any(|entry| entry.path == "state.db" || entry.path.starts_with("sessions/")),
        entries: written_entries,
    };
    let manifest_options =
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let manifest_json = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| AppError::Internal("无法生成备份清单".into()).with_raw(e))?;
    check_manifest_size(manifest_json.len() as u64)?;
    zip.start_file("manifest.json", manifest_options)
        .map_err(zip_error)?;
    zip.write_all(&manifest_json)?;

    zip.finish().map_err(zip_error)?;
    Ok(BackupArchiveStats {
        warnings,
        file_count,
        total_bytes,
        entries: manifest.entries.clone(),
        ..Default::default()
    })
}

fn read_manifest_from_archive<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> AppResult<BackupManifest> {
    let mut manifest_file = archive
        .by_name("manifest.json")
        .map_err(|_| AppError::InvalidRequest("备份包缺少备份清单".to_string()))?;
    check_manifest_size(manifest_file.size())?;
    let mut manifest_json = String::new();
    manifest_file.read_to_string(&mut manifest_json)?;
    let manifest: BackupManifest = serde_json::from_str(&manifest_json)
        .map_err(|e| AppError::InvalidRequest("备份清单格式无效".into()).with_raw(e))?;
    if manifest.schema_version != BACKUP_SCHEMA_VERSION || manifest.kind != BACKUP_KIND {
        return Err(AppError::InvalidRequest(
            "不支持此 Hermes 档案备份格式".to_string(),
        ));
    }
    Ok(manifest)
}

fn read_backup_manifest(zip_path: &Path) -> AppResult<BackupManifest> {
    let file = fs::File::open(zip_path)?;
    let mut archive = ZipArchive::new(file).map_err(zip_error)?;
    read_manifest_from_archive(&mut archive)
}

fn profile_relative_path(enclosed: &Path) -> AppResult<Option<PathBuf>> {
    let mut components = enclosed.components();
    match components.next() {
        Some(Component::Normal(prefix)) if prefix == "profile" => {}
        _ => {
            return Err(AppError::InvalidRequest(format!(
                "备份包包含档案目录外的条目：{}",
                enclosed.display()
            )))
        }
    }

    let mut rel = PathBuf::new();
    for component in components {
        match component {
            Component::Normal(part) => rel.push(part),
            _ => {
                return Err(AppError::InvalidRequest(format!(
                    "备份包条目路径无效：{}",
                    enclosed.display()
                )))
            }
        }
    }

    if rel.as_os_str().is_empty() {
        Ok(None)
    } else {
        Ok(Some(rel))
    }
}

fn top_level_name(rel: &Path) -> Option<String> {
    rel.components().find_map(|component| match component {
        Component::Normal(part) => Some(part.to_string_lossy().to_string()),
        _ => None,
    })
}

fn extract_profile_backup_to_staging(
    zip_path: &Path,
    staging: &Path,
) -> AppResult<(BackupManifest, BackupArchiveStats)> {
    let file = fs::File::open(zip_path)?;
    let mut archive = ZipArchive::new(file).map_err(zip_error)?;
    check_archive_count(archive.len())?;
    let manifest = read_manifest_from_archive(&mut archive)?;
    fs::create_dir_all(staging)?;
    let staging_root = staging
        .canonicalize()
        .unwrap_or_else(|_| staging.to_path_buf());
    let mut stats = BackupArchiveStats::default();
    let mut top_level = BTreeSet::new();

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(zip_error)?;
        if entry.name() == "manifest.json" {
            continue;
        }

        let enclosed = entry.enclosed_name().ok_or_else(|| {
            AppError::InvalidRequest(format!("备份包包含不安全路径：{}", entry.name()))
        })?;
        let Some(rel) = profile_relative_path(&enclosed)? else {
            continue;
        };
        if let Some(top) = top_level_name(&rel) {
            top_level.insert(top);
        }

        #[cfg(unix)]
        let mode = entry.unix_mode();
        #[cfg(unix)]
        let is_symlink = mode.map(|m| (m & 0o170000) == 0o120000).unwrap_or(false);
        #[cfg(not(unix))]
        let is_symlink = false;
        if is_symlink {
            return Err(AppError::InvalidRequest(format!(
                "备份包包含符号链接条目：{}",
                entry.name()
            )));
        }

        let out_path = staging_root.join(&rel);
        if !out_path.starts_with(&staging_root) {
            return Err(AppError::InvalidRequest(format!(
                "备份包中的路径超出目标目录范围：{}",
                entry.name()
            )));
        }

        if entry.is_dir() {
            fs::create_dir_all(&out_path)?;
            stats.entries.push(BackupManifestEntry {
                path: path_to_zip_rel(&rel),
                kind: BackupEntryKind::Directory,
                size_bytes: None,
            });
            continue;
        }

        stats.total_bytes = stats.total_bytes.saturating_add(entry.size());
        check_payload_size(stats.total_bytes)?;
        stats.file_count += 1;
        stats.entries.push(BackupManifestEntry {
            path: path_to_zip_rel(&rel),
            kind: BackupEntryKind::File,
            size_bytes: Some(entry.size()),
        });

        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out_file = fs::File::create(&out_path)?;
        std::io::copy(&mut entry, &mut out_file)?;

        #[cfg(unix)]
        if let Some(mode) = mode {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&out_path, fs::Permissions::from_mode(mode & 0o777))?;
        }
    }

    stats.top_level_entries = top_level.into_iter().collect();
    if stats.file_count == 0 && stats.entries.is_empty() {
        return Err(AppError::InvalidRequest(
            "备份包中没有可恢复的档案文件".to_string(),
        ));
    }
    Ok((manifest, stats))
}

fn sanitize_profile_name(raw: &str) -> String {
    let mut out = String::new();
    let mut last_sep = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_sep = false;
        } else if (matches!(ch, '-' | '_') || ch.is_ascii_whitespace() || ch == '.')
            && !last_sep
            && !out.is_empty()
        {
            out.push('-');
            last_sep = true;
        }
        if out.len() >= 24 {
            break;
        }
    }
    while out.ends_with('-') || out.ends_with('_') {
        out.pop();
    }
    if out.is_empty()
        || !out
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
    {
        "profile".to_string()
    } else {
        out
    }
}

fn restored_profile_preference(source_profile: &str) -> String {
    let stem = sanitize_profile_name(source_profile);
    let mut preferred = format!("restored-{}", stem);
    if preferred.len() > 32 {
        preferred.truncate(32);
        while preferred.ends_with('-') || preferred.ends_with('_') {
            preferred.pop();
        }
    }
    preferred
}

fn profile_hermes_home(base: &Path, profile: &str) -> PathBuf {
    if profile == "default" {
        base.to_path_buf()
    } else {
        base.join("profiles").join(profile)
    }
}

fn unique_profile_name(base: &Path, preferred: &str) -> String {
    let sanitized = sanitize_profile_name(preferred);
    if !profile_hermes_home(base, &sanitized).exists() {
        return sanitized;
    }
    for index in 2..=99 {
        let suffix = format!("-{}", index);
        let limit = 32usize.saturating_sub(suffix.len());
        let stem = sanitized.chars().take(limit).collect::<String>();
        let candidate = format!("{}{}", stem.trim_end_matches('-'), suffix);
        if !profile_hermes_home(base, &candidate).exists() {
            return candidate;
        }
    }
    format!("restored-{}", unix_timestamp())
}

fn active_profile_sticky_path(base: &Path) -> PathBuf {
    base.join("active_profile")
}

fn write_active_profile_sticky(base: &Path, profile: &str) -> AppResult<()> {
    let path = active_profile_sticky_path(base);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, format!("{}\n", profile))?;
    Ok(())
}

/// Hidden staging directory under `target.parent()` (same filesystem as `target`)
/// so publishing is always a single atomic `rename` and Core ignores the dot-prefixed
/// directory while staging is in progress (P1-5).
fn backup_staging_dir_for_target(target: &Path) -> AppResult<PathBuf> {
    let parent = target.parent().ok_or_else(|| {
        AppError::FileError(format!("找不到目标档案的上级目录：{}", target.display()))
    })?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("restored");
    let seq = STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
    Ok(parent.join(format!(
        ".{name}.backup-staging-{}-{}-{seq}",
        unix_timestamp(),
        std::process::id()
    )))
}

/// Publish `staging` into `target` via a single atomic `rename` on the same
/// filesystem (never copying into a visible target path). Post-commit tombstone
/// cleanup errors are returned as an `Ok(Some(warning))` rather than falsely
/// failing an already-committed profile publish (P1-5).
fn install_staging_profile(staging: &Path, target: &Path) -> AppResult<Option<String>> {
    if target.exists() || fs::symlink_metadata(target).is_ok() {
        return Err(AppError::FileError(format!(
            "目标档案已存在：{}",
            target.display()
        )));
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(staging, target).map_err(|err| {
        AppError::FileError(format!("无法将档案恢复到目标目录：{}", target.display())).with_raw(err)
    })?;
    crate::bundled_skills_ledger::invalidate_seeded_root(&target.join("skills"));
    if let (Some(parent), Some(name)) = (target.parent(), target.file_name()) {
        let marker = parent.join(".deleted").join(name);
        match fs::remove_file(&marker) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Ok(Some(crate::error::logged_error(
                    &format!(
                        "档案已恢复至 {}，但清理旧删除标记失败，请检查目录权限",
                        target.display()
                    ),
                    error,
                )));
            }
        }
    }
    Ok(None)
}

fn harden_secret_permissions(_target: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(_target, fs::Permissions::from_mode(0o700));
        for rel in SECRET_FILES {
            let path = _target.join(rel);
            if path.is_file() {
                let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
            }
        }
    }
}

async fn choose_save_path(app: tauri::AppHandle, file_name: String) -> AppResult<Option<PathBuf>> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("导出 Hermes 备份")
        .set_file_name(file_name)
        .add_filter("Hermes 备份压缩包", &["zip"])
        .save_file(move |path| {
            let result = path.and_then(|p| p.as_path().map(|path| path.to_path_buf()));
            let _ = tx.send(result);
        });
    rx.await
        .map_err(|e| AppError::Internal("无法获取备份文件位置，请重试".into()).with_raw(e))
}

async fn choose_backup_zip(app: tauri::AppHandle) -> AppResult<Option<PathBuf>> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择 Hermes 备份压缩包")
        .add_filter("Hermes 备份压缩包", &["zip"])
        .pick_files(move |paths| {
            let result = paths.and_then(|paths| {
                paths
                    .first()
                    .and_then(|p| p.as_path().map(|path| path.to_path_buf()))
            });
            let _ = tx.send(result);
        });
    rx.await
        .map_err(|e| AppError::Internal("无法获取备份文件位置，请重试".into()).with_raw(e))
}

#[tauri::command]
pub async fn backup_export_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<BackupExportResult, AppError> {
    let (profile_name, hermes_home) = {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "本机档案备份")?;
        if inner.hermes_home.trim().is_empty() {
            return Err(AppError::NotReady);
        }
        (
            inner.current_profile.clone(),
            PathBuf::from(&inner.hermes_home),
        )
    };

    let Some(path) = choose_save_path(app, suggested_backup_file_name(&profile_name)).await? else {
        return Ok(BackupExportResult {
            ok: false,
            canceled: true,
            profile_name: Some(profile_name),
            hermes_home: Some(hermes_home.to_string_lossy().to_string()),
            ..Default::default()
        });
    };
    let path = ensure_zip_extension(path);
    let export_home = hermes_home.clone();
    let export_profile = profile_name.clone();
    let export_path = path.clone();
    let result = tokio::task::spawn_blocking(move || {
        export_profile_backup_to_path(&export_home, &export_profile, &export_path)
    })
    .await
    .map_err(|e| AppError::Internal("备份任务异常结束，请重试".into()).with_raw(e))?;

    match result {
        Ok(stats) => Ok(BackupExportResult {
            ok: true,
            canceled: false,
            profile_name: Some(profile_name),
            hermes_home: Some(hermes_home.to_string_lossy().to_string()),
            backup_path: Some(path.to_string_lossy().to_string()),
            file_count: stats.file_count,
            total_bytes: stats.total_bytes,
            warnings: stats.warnings,
            error: None,
        }),
        Err(err) => Ok(BackupExportResult {
            ok: false,
            canceled: false,
            profile_name: Some(profile_name),
            hermes_home: Some(hermes_home.to_string_lossy().to_string()),
            backup_path: Some(path.to_string_lossy().to_string()),
            error: Some(err.to_string()),
            ..Default::default()
        }),
    }
}

#[derive(Debug, Clone, Default)]
struct SoftSwitchRestoreOutcome {
    ok: bool,
    api_base_url: Option<String>,
    gateway_url: Option<String>,
    profile_generation: Option<u64>,
    warning: Option<String>,
    error: Option<String>,
}

fn check_unified_managed_gateway_locked(
    inner: &crate::state::AppStateInner,
    base: &Path,
) -> Result<(), String> {
    if inner.connection_mode != crate::connection::ConnectionMode::Managed {
        return Err("备份已恢复为新档案，但当前未连接到内置内核，已跳过自动切换。".to_string());
    }
    let Some(handle) = inner.dashboard_handle.as_ref() else {
        return Err("备份已恢复为新档案，但内置内核尚未运行，请启动后手动切换。".to_string());
    };
    if !handle.is_managed() {
        return Err("备份已恢复为新档案，但当前服务由其他应用启动，已跳过自动切换。".to_string());
    }
    let Some(native) = inner.native_gateway.as_ref() else {
        return Err("备份已恢复为新档案，但本地服务尚未就绪，请稍后手动切换。".to_string());
    };
    if let Some(meta) = handle.managed_gateway.as_ref() {
        if !std::sync::Arc::ptr_eq(&meta.native_client, native) {
            return Err("备份已恢复为新档案，但本地服务连接已变更，已跳过自动切换。".to_string());
        }
        if !same_path(&meta.gateway_home, base) {
            return Err(
                "备份已恢复为新档案，但内置内核的数据目录已变更，已跳过自动切换。".to_string(),
            );
        }
    }
    if inner.hermes_home_base.trim().is_empty()
        || !same_path(Path::new(&inner.hermes_home_base), base)
    {
        return Err("备份已恢复为新档案，但内置内核的数据目录已变更，已跳过自动切换。".to_string());
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum RestoreSwitchPlan {
    UnifiedSoftSwitch,
    ManagedRestartFallback,
    Refuse(String),
}

fn plan_restore_switch_locked(
    inner: &crate::state::AppStateInner,
    base: &Path,
) -> RestoreSwitchPlan {
    if inner.connection_mode != crate::connection::ConnectionMode::Managed {
        return RestoreSwitchPlan::Refuse(
            "备份已恢复为新档案，但当前未连接到内置内核，已跳过自动切换。".to_string(),
        );
    }
    if inner.hermes_home_base.trim().is_empty()
        || !same_path(Path::new(&inner.hermes_home_base), base)
    {
        return RestoreSwitchPlan::Refuse(
            "备份已恢复为新档案，但当前数据目录已变更，已跳过自动切换。".to_string(),
        );
    }
    let Some(handle) = inner.dashboard_handle.as_ref() else {
        return RestoreSwitchPlan::ManagedRestartFallback;
    };
    if !handle.is_managed() {
        return RestoreSwitchPlan::Refuse(
            "备份已恢复为新档案，但当前内核由其他应用启动，已跳过自动切换。".to_string(),
        );
    }
    if inner.native_gateway.is_some() {
        match check_unified_managed_gateway_locked(inner, base) {
            Ok(()) => RestoreSwitchPlan::UnifiedSoftSwitch,
            Err(reason) => RestoreSwitchPlan::Refuse(reason),
        }
    } else {
        RestoreSwitchPlan::ManagedRestartFallback
    }
}

#[cfg(test)]
fn is_unified_managed_gateway(state: &AppState) -> AppResult<bool> {
    let inner = state.inner.lock()?;
    let base = Path::new(&inner.hermes_home_base);
    Ok(check_unified_managed_gateway_locked(&inner, base).is_ok())
}

fn validate_restored_profile_servable(
    base: &Path,
    target_profile: &str,
    target_home: &Path,
) -> Result<(), String> {
    let expected_home = profile_hermes_home(base, target_profile);
    if !same_path(target_home, &expected_home) {
        return Err("备份已恢复，但恢复位置与当前档案目录不一致，已跳过自动切换。".to_string());
    }
    if profile_is_tombstoned(target_home) {
        return Err(
            "备份已恢复到磁盘，但内核仍将该档案标记为已删除，已跳过自动切换并保留当前档案。"
                .to_string(),
        );
    }
    if !profile_has_core_identity(target_home) {
        return Err(
            "备份已恢复到磁盘，但缺少内核识别档案所需的文件，已跳过自动切换并保留当前档案。"
                .to_string(),
        );
    }
    Ok(())
}

const RESTORE_READY_TIMEOUT: Duration = Duration::from_secs(3);

/// Core's periodic profile scan can be 30s away. Pin the live control peer
/// before requesting a scan, then exercise the same profile grant and local
/// config read that the desktop needs immediately after switching.
async fn rescan_and_read_restored_profile(
    owner: &BackendSnapshot,
    meta: Option<&ManagedGatewayMeta>,
    profile: &str,
    target_home: &Path,
) -> AppResult<()> {
    let DashboardAuth::NativeGateway(native) = &owner.auth else {
        return Err(AppError::NotReady);
    };
    let endpoint = native.endpoint();
    let base = Path::new(&owner.home_base);
    let control_error =
        |err: gateway_control::GatewayControlError| AppError::DashboardProbe(err.to_string());
    endpoint.validate_local().map_err(control_error)?;
    if endpoint.api_origin != owner.base_url
        || !same_path(Path::new(endpoint.effective_control_home()), base)
        || !same_path(Path::new(&endpoint.profile_id), base)
    {
        return Err(AppError::ProfileNotOwner);
    }
    let lifecycle::Probe::Ready(live) = lifecycle::probe(base).await? else {
        return Err(AppError::NotReady);
    };
    if live.endpoint.instance_id != endpoint.instance_id
        || live.endpoint.api_origin != endpoint.api_origin
        || meta.is_some_and(|m| m.peer != live.peer || m.instance_id != endpoint.instance_id)
    {
        return Err(AppError::ProfileNotOwner);
    }
    let (reply, _) = gateway_control::lifecycle_request(
        base,
        "rescan-profiles",
        serde_json::json!({}),
        Some(&live.peer),
        RESTORE_READY_TIMEOUT,
    )
    .await
    .map_err(control_error)?;
    if reply["multiplex"] == false
        || !reply["served_profiles"]
            .as_array()
            .is_some_and(|names| names.iter().any(|name| name == profile))
    {
        return Err(AppError::NotReady);
    }

    let ticket = native
        .mint_ticket(
            GatewayTicketPurpose::NativeHttp,
            Some(profile),
            RESTORE_READY_TIMEOUT,
        )
        .await
        .map_err(control_error)?;
    let config = super::api_proxy::api_request_impl_native_gateway(
        super::api_proxy::ApiRequestInput {
            allow_model_endpoint: false,
            path: gateway_control::append_profile_query("/api/config", profile),
            method: None,
            headers: None,
            body: None,
        },
        &endpoint.api_origin,
        &ticket,
        &target_home.to_string_lossy(),
        &owner.home_base,
    )
    .await?;
    if config.status != 200
        || !serde_json::from_str::<serde_json::Value>(&config.body).is_ok_and(|v| v.is_object())
    {
        return Err(AppError::NotReady);
    }
    Ok(())
}

async fn soft_switch_restored_profile(
    state: &AppState,
    ctx: &ManagedImportContext,
    target_profile: &str,
    target_home: &Path,
) -> AppResult<SoftSwitchRestoreOutcome> {
    let (owner, meta) = {
        let inner = state.inner.lock()?;
        if verify_managed_import_context_locked(&inner, ctx).is_err()
            || check_unified_managed_gateway_locked(&inner, &ctx.base).is_err()
        {
            return Ok(SoftSwitchRestoreOutcome::changed(target_profile));
        }
        let meta = inner
            .dashboard_handle
            .as_ref()
            .and_then(|h| h.managed_gateway.clone());
        (BackendSnapshot::capture(&inner), meta)
    };
    // A single deadline covers identify, rescan, ticket and the HTTP read.
    let ready =
        rescan_and_read_restored_profile(&owner, meta.as_ref(), target_profile, target_home);
    if !matches!(
        tokio::time::timeout(RESTORE_READY_TIMEOUT, ready).await,
        Ok(Ok(()))
    ) {
        return Ok(SoftSwitchRestoreOutcome {
            error: Some(format!("备份已恢复到新档案 {target_profile}，但内核尚未确认该档案可用。已保留当前档案，请稍后手动切换。")),
            ..Default::default()
        });
    }
    // The serving peer must first have admitted the restored profile. Its
    // discovery pass may already have happened during rescan-profiles.
    if let Some(meta) = &meta {
        crate::process::runtime::prepare_live_profile(meta, target_home).await;
    }
    commit_restored_soft_switch(state, &ctx.base, target_profile, target_home, &owner)
}

impl SoftSwitchRestoreOutcome {
    fn changed(profile: &str) -> Self {
        Self {
            error: Some(format!(
                "备份已恢复到新档案 {profile}，但连接或当前档案已变更，已跳过自动切换。"
            )),
            ..Default::default()
        }
    }
}

fn commit_restored_soft_switch(
    state: &AppState,
    base: &Path,
    target_profile: &str,
    target_home: &Path,
    owner: &BackendSnapshot,
) -> AppResult<SoftSwitchRestoreOutcome> {
    if let Err(reason) = validate_restored_profile_servable(base, target_profile, target_home) {
        return Ok(SoftSwitchRestoreOutcome {
            error: Some(reason),
            ..Default::default()
        });
    }
    let target_home_str = target_home.to_string_lossy().to_string();
    let sandbox_offline = crate::ui_store::artifact_sandbox_offline(&target_home_str);
    let mut inner = state.inner.lock()?;
    if !owner.matches(&inner)
        || super::profiles::require_named_profiles(&inner).is_err()
        || check_unified_managed_gateway_locked(&inner, base).is_err()
    {
        return Ok(SoftSwitchRestoreOutcome::changed(target_profile));
    }
    inner.profile_generation = inner
        .profile_generation
        .checked_add(1)
        .expect("exhausted profile generations");
    let committed_gen = inner.profile_generation;
    inner.current_profile = target_profile.to_string();
    inner.hermes_home = target_home_str;
    restart::apply_profile_runtime_flags(&mut inner, sandbox_offline);
    let mut outcome = SoftSwitchRestoreOutcome {
        ok: true,
        api_base_url: Some(inner.api_base_url.clone()),
        gateway_url: Some(inner.gateway_url.clone()),
        profile_generation: Some(committed_gen),
        warning: None,
        error: None,
    };
    drop(inner);
    // RestartGuard still serializes profile switches while persisting the selection.
    outcome.warning = write_active_profile_sticky(base, target_profile)
        .err()
        .map(|err| format!("已恢复并切换，但无法保存当前档案选择：{err}"));
    crate::gateway_telemetry::trigger_wake("profile");
    Ok(outcome)
}

fn commit_restored_profile_state(
    state: &AppState,
    target_profile: &str,
    target_home: &str,
) -> AppResult<u64> {
    let sandbox_offline = crate::ui_store::artifact_sandbox_offline(target_home);
    let mut inner = state.inner.lock()?;
    inner.invalidate_backend();
    inner.profile_generation = inner
        .profile_generation
        .checked_add(1)
        .expect("exhausted profile generations");
    let committed_gen = inner.profile_generation;
    inner.current_profile = target_profile.to_string();
    inner.hermes_home = target_home.to_string();
    restart::apply_profile_runtime_flags(&mut inner, sandbox_offline);
    Ok(committed_gen)
}

/// Normalize cloned `desktop-ui.sqlite` inside `staging` BEFORE atomic rename
/// publication so a restored profile never retains the source profile's
/// `hermes.active-profile` key on cold start or refresh (R6 P0-1).
fn sanitize_staging_ui_store(staging: &Path, target_profile: &str) -> Option<String> {
    let db_path = staging.join("desktop-ui.sqlite");
    let meta = match fs::symlink_metadata(&db_path) {
        Ok(meta) => meta,
        Err(_) => return None,
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode() & 0o777;
        if mode & 0o200 == 0 {
            let _ = fs::set_permissions(&db_path, fs::Permissions::from_mode(mode | 0o600));
        }
    }
    let staging_str = staging.to_string_lossy().to_string();
    let input = crate::ui_store::UiStoreSetKvInput {
        key: "hermes.active-profile".to_string(),
        value: serde_json::Value::String(target_profile.to_string()),
        profile: None,
    };
    if let Err(err) = crate::ui_store::set_kv(&staging_str, input) {
        return Some(format!("备份已恢复，但未能更新界面中的档案选择：{err}"));
    }
    crate::ui_store::checkpoint_wal(&staging_str);
    None
}

#[derive(Debug, Clone)]
struct ManagedImportContext {
    base: PathBuf,
    previous_profile: String,
    previous_home: PathBuf,
    backend_generation: u64,
    profile_generation: u64,
}

/// Capture managed connection ownership, root path, backend generation, and
/// profile generation BEFORE opening the async file picker so neither a
/// `Managed -> Local/Remote` switch nor an active-profile switch during picking
/// or extraction can publish/override the user's newer selection (R3 P0, R6 P0-2).
fn capture_managed_import_context(state: &AppState) -> AppResult<ManagedImportContext> {
    let inner = state.inner.lock()?;
    crate::connection::require_managed_mode(inner.connection_mode, "本机档案备份恢复")?;
    super::profiles::require_named_profiles(&inner)?;
    if inner.hermes_home_base.trim().is_empty() || inner.hermes_home.trim().is_empty() {
        return Err(AppError::NotReady);
    }
    if inner
        .dashboard_handle
        .as_ref()
        .is_some_and(|h| !h.is_managed())
    {
        return Err(AppError::FileError(
            "当前已连接外部内核，请切回内置内核后再恢复档案。".to_string(),
        ));
    }
    let base = PathBuf::from(&inner.hermes_home_base);
    if let Some(meta) = inner
        .dashboard_handle
        .as_ref()
        .and_then(|h| h.managed_gateway.as_ref())
    {
        if !same_path(&meta.gateway_home, &base) {
            return Err(AppError::FileError(
                "当前内核的数据目录与恢复目标不一致，无法恢复档案。".to_string(),
            ));
        }
    }
    Ok(ManagedImportContext {
        base,
        previous_profile: inner.current_profile.clone(),
        previous_home: PathBuf::from(&inner.hermes_home),
        backend_generation: inner.backend_generation,
        profile_generation: inner.profile_generation,
    })
}

/// Re-verify under the state lock that the desktop is STILL connected to the
/// exact same managed root, backend generation, and profile generation captured
/// before the picker.
fn verify_managed_import_context_locked(
    inner: &crate::state::AppStateInner,
    ctx: &ManagedImportContext,
) -> Result<(), String> {
    super::profiles::require_named_profiles(inner).map_err(|err| err.to_string())?;
    if inner.connection_mode != crate::connection::ConnectionMode::Managed {
        return Err(
            "恢复期间已断开内置内核连接，已中止导入且未向当前连接目录写入任何文件。".to_string(),
        );
    }
    if inner
        .dashboard_handle
        .as_ref()
        .is_some_and(|h| !h.is_managed())
    {
        return Err("恢复期间已切换到外部内核，已中止导入且未写入任何文件。".to_string());
    }
    if inner.hermes_home_base.trim().is_empty()
        || !same_path(Path::new(&inner.hermes_home_base), &ctx.base)
    {
        return Err("恢复期间数据目录已变更，已中止导入且未写入任何文件。".to_string());
    }
    if inner.backend_generation != ctx.backend_generation {
        return Err("恢复期间内核连接已变更，已中止导入以避免写入错误目录。".to_string());
    }
    if inner.profile_generation != ctx.profile_generation {
        return Err("恢复期间已切换档案，已取消恢复并清理暂存目录，保留当前所选档案。".to_string());
    }
    if let Some(meta) = inner
        .dashboard_handle
        .as_ref()
        .and_then(|h| h.managed_gateway.as_ref())
    {
        if !same_path(&meta.gateway_home, &ctx.base) {
            return Err("当前数据目录与开始恢复时不一致，已中止导入。".to_string());
        }
    }
    Ok(())
}

/// Removes the temporary hidden staging directory on drop unless explicitly
/// disarmed after atomic rename publication (`install_staging_profile`),
/// preventing secret leakage when `LifecycleLock::acquire()` or any earlier
/// step fails (R4 P2-1).
struct StagingCleanupGuard(Option<PathBuf>);

impl StagingCleanupGuard {
    fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for StagingCleanupGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[tauri::command]
pub async fn backup_import_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: Option<BackupImportInput>,
) -> Result<BackupImportResult, AppError> {
    run_backup_import_profile(&state, input, move || choose_backup_zip(app)).await
}

async fn run_backup_import_profile<F, Fut>(
    state: &AppState,
    input: Option<BackupImportInput>,
    pick_zip: F,
) -> Result<BackupImportResult, AppError>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = AppResult<Option<PathBuf>>>,
{
    let ctx = capture_managed_import_context(state)?;
    let preserve_cron_enabled = input.map(|v| v.preserve_cron_enabled).unwrap_or(false);
    let Some(zip_path) = pick_zip().await? else {
        return Ok(BackupImportResult {
            ok: false,
            canceled: true,
            ..Default::default()
        });
    };

    // Checkpoint 1 (immediately after file picker returns, BEFORE any staging/writes):
    // abort if connection mode, managed root, or backend generation changed while picking.
    {
        let inner = state.inner.lock()?;
        if let Err(reason) = verify_managed_import_context_locked(&inner, &ctx) {
            return Ok(BackupImportResult {
                ok: false,
                canceled: false,
                backup_path: Some(zip_path.to_string_lossy().to_string()),
                error: Some(reason),
                ..Default::default()
            });
        }
    }

    let base = ctx.base.clone();
    let previous_profile = ctx.previous_profile.clone();
    let previous_home = ctx.previous_home.clone();

    let manifest = match read_backup_manifest(&zip_path) {
        Ok(manifest) => manifest,
        Err(err) => {
            return Ok(BackupImportResult {
                ok: false,
                canceled: false,
                backup_path: Some(zip_path.to_string_lossy().to_string()),
                error: Some(err.to_string()),
                ..Default::default()
            })
        }
    };
    let preferred = restored_profile_preference(&manifest.source_profile_name);
    let target_profile = unique_profile_name(&base, &preferred);
    let target_home = profile_hermes_home(&base, &target_profile);
    let staging = backup_staging_dir_for_target(&target_home)?;
    let mut staging_guard = StagingCleanupGuard::new(staging.clone());
    let zip_for_extract = zip_path.clone();
    let staging_for_extract = staging.clone();
    let target_profile_for_extract = target_profile.clone();

    let extract_result = tokio::task::spawn_blocking(move || {
        if staging_for_extract.exists() {
            fs::remove_dir_all(&staging_for_extract)?;
        }
        let (manifest, mut stats) =
            extract_profile_backup_to_staging(&zip_for_extract, &staging_for_extract)?;
        let paused_cron_jobs =
            prepare_staging_cron_jobs(&staging_for_extract, preserve_cron_enabled)?;
        if let Some(warn) =
            sanitize_staging_ui_store(&staging_for_extract, &target_profile_for_extract)
        {
            stats.warnings.push(warn);
        }
        harden_secret_permissions(&staging_for_extract);
        Ok::<_, AppError>((manifest, stats, paused_cron_jobs))
    })
    .await
    .map_err(|e| AppError::Internal("备份任务异常结束，请重试".into()).with_raw(e))?;

    let (_manifest, mut stats, paused_cron_jobs) = match extract_result {
        Ok(result) => result,
        Err(err) => {
            return Ok(BackupImportResult {
                ok: false,
                canceled: false,
                target_profile_name: Some(target_profile),
                hermes_home: Some(target_home.to_string_lossy().to_string()),
                backup_path: Some(zip_path.to_string_lossy().to_string()),
                error: Some(err.to_string()),
                ..Default::default()
            });
        }
    };

    let imported_entries = stats.top_level_entries.clone();
    let Some(_restart_guard) = restart::RestartGuard::try_begin(state)? else {
        return Err(AppError::ProfileSwitchInFlight);
    };
    let lock = crate::process::lifecycle::LifecycleLock::acquire().await?;

    // Checkpoint 2 (after acquiring RestartGuard + LifecycleLock, BEFORE stop/rename publish):
    // abort and discard staging if ownership, root, or backend generation changed during extract.
    let switch_plan = {
        let inner = state.inner.lock()?;
        if let Err(reason) = verify_managed_import_context_locked(&inner, &ctx) {
            return Ok(BackupImportResult {
                ok: false,
                canceled: false,
                target_profile_name: Some(target_profile),
                hermes_home: Some(target_home.to_string_lossy().to_string()),
                backup_path: Some(zip_path.to_string_lossy().to_string()),
                imported_entries,
                file_count: stats.file_count,
                total_bytes: stats.total_bytes,
                warnings: stats.warnings,
                error: Some(reason),
                paused_cron_jobs,
                ..Default::default()
            });
        }
        plan_restore_switch_locked(&inner, &base)
    };

    if matches!(switch_plan, RestoreSwitchPlan::ManagedRestartFallback) {
        restart::stop_current_dashboard(state, &lock).await?;
    }

    match install_staging_profile(&staging, &target_home) {
        Ok(Some(tombstone_warning)) => {
            staging_guard.disarm();
            stats.warnings.push(tombstone_warning);
        }
        Ok(None) => {
            staging_guard.disarm();
        }
        Err(err) => {
            drop(staging_guard);
            if matches!(switch_plan, RestoreSwitchPlan::ManagedRestartFallback) {
                super::runtime_manager::resume_current(state, &lock).await?;
            }
            return Ok(BackupImportResult {
                ok: false,
                canceled: false,
                target_profile_name: Some(target_profile),
                hermes_home: Some(target_home.to_string_lossy().to_string()),
                backup_path: Some(zip_path.to_string_lossy().to_string()),
                imported_entries,
                file_count: stats.file_count,
                total_bytes: stats.total_bytes,
                warnings: stats.warnings,
                error: Some(err.to_string()),
                paused_cron_jobs,
                ..Default::default()
            });
        }
    }

    let base_result = |ok: bool,
                       api_base_url: Option<String>,
                       gateway_url: Option<String>,
                       session_token: Option<String>,
                       error: Option<String>,
                       recovered_previous_profile: Option<bool>,
                       soft_switched: Option<bool>,
                       profile_generation: Option<u64>| {
        BackupImportResult {
            ok,
            canceled: false,
            target_profile_name: Some(target_profile.clone()),
            hermes_home: Some(target_home.to_string_lossy().to_string()),
            backup_path: Some(zip_path.to_string_lossy().to_string()),
            api_base_url,
            gateway_url,
            session_token,
            imported_entries: imported_entries.clone(),
            file_count: stats.file_count,
            total_bytes: stats.total_bytes,
            warnings: stats.warnings.clone(),
            error,
            recovered_previous_profile,
            paused_cron_jobs,
            soft_switched,
            profile_generation,
        }
    };

    if let Err(reason) = validate_restored_profile_servable(&base, &target_profile, &target_home) {
        if matches!(switch_plan, RestoreSwitchPlan::ManagedRestartFallback) {
            super::runtime_manager::resume_current(state, &lock).await?;
        }
        return Ok(base_result(
            false,
            None,
            None,
            None,
            Some(reason),
            None,
            None,
            None,
        ));
    }

    crate::app::seed_managed_profile(state, target_home.clone(), true);
    match switch_plan {
        RestoreSwitchPlan::Refuse(reason) => {
            return Ok(base_result(
                false,
                None,
                None,
                None,
                Some(reason),
                None,
                None,
                None,
            ));
        }
        RestoreSwitchPlan::UnifiedSoftSwitch => {
            // Publication is complete. Do not hold the cross-process lifecycle
            // lock during the probe or restart a shared gateway on a failed read.
            drop(lock);
            let outcome =
                soft_switch_restored_profile(state, &ctx, &target_profile, &target_home).await?;
            // The UI treats ok=true without softSwitched as a completed restart.
            let mut result = base_result(
                outcome.ok,
                outcome.api_base_url,
                outcome.gateway_url,
                None,
                outcome.error,
                None,
                Some(outcome.ok),
                outcome.profile_generation,
            );
            if let Some(warning) = outcome.warning {
                result.warnings.push(warning);
            }
            return Ok(result);
        }
        RestoreSwitchPlan::ManagedRestartFallback => {}
    }

    let target_home_string = target_home.to_string_lossy().to_string();
    let previous_home_string = previous_home.to_string_lossy().to_string();
    let respawn =
        restart::resume_locked(state, &lock, &target_home_string, &previous_home_string).await;

    match respawn {
        Ok(respawn) => match respawn.outcome {
            RespawnOutcome::Spawned => {
                let sticky_warning =
                    write_active_profile_sticky(&base, &target_profile).err().map(|err| {
                        format!("已恢复并切换，但无法保存当前档案选择：{}", err)
                    });
                let committed_gen =
                    commit_restored_profile_state(state, &target_profile, &target_home_string)?;
                let mut result = base_result(
                    true,
                    respawn.api_base_url,
                    respawn.gateway_url,
                    respawn.session_token,
                    None,
                    None,
                    None,
                    Some(committed_gen),
                );
                if let Some(warning) = sticky_warning {
                    result.warnings.push(warning);
                }
                Ok(result)
            }
            RespawnOutcome::Recovered { error } => {
                let recovered_gen = state.inner.lock().ok().map(|i| i.profile_generation);
                Ok(base_result(
                    false,
                    respawn.api_base_url,
                    respawn.gateway_url,
                    respawn.session_token,
                    Some(format!(
                        "备份已恢复为档案 {}，但启动失败：{}。已恢复到原档案 {}。",
                        target_profile, error, previous_profile
                    )),
                    Some(true),
                    None,
                    recovered_gen,
                ))
            }
            RespawnOutcome::Down {
                error,
                recovery_error,
            } => Ok(base_result(
                false,
                None,
                None,
                None,
                Some(format!(
                    "备份已恢复为档案 {}，但启动失败（{}），恢复原档案 {} 也失败（{}）。请重启桌面端。",
                    target_profile, error, previous_profile, recovery_error
                )),
                Some(false),
                None,
                None,
            )),
        },
        Err(err) => Ok(base_result(
            false,
            None,
            None,
            None,
            Some(format!("备份已恢复，但内置内核重启失败：{}", err)),
            Some(false),
            None,
            None,
        )),
    }
}

#[cfg(all(test, unix))]
pub(crate) async fn restore_for_plugin_test(state: &AppState) -> BackupImportResult {
    let tmp = tempfile::TempDir::new().unwrap();
    let source = tmp.path().join("source");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("config.yaml"), "model: example\n").unwrap();
    let zip = tmp.path().join("archive.zip");
    export_profile_backup_to_path(&source, "work", &zip).unwrap();
    run_backup_import_profile(state, None, || async { Ok(Some(zip)) })
        .await
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tempfile::TempDir;

    #[cfg(unix)]
    mod rescan;

    struct EnvGuard(Option<std::ffi::OsString>);
    impl Drop for EnvGuard {
        fn drop(&mut self) {
            match self.0.take() {
                Some(v) => std::env::set_var(crate::process::runtime::RUNTIME_ROOT_ENV, v),
                None => std::env::remove_var(crate::process::runtime::RUNTIME_ROOT_ENV),
            }
        }
    }

    fn write(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn zip_names(path: &Path) -> Vec<String> {
        let file = fs::File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let mut names = (0..archive.len())
            .map(|i| archive.by_index(i).unwrap().name().to_string())
            .collect::<Vec<_>>();
        names.sort();
        names
    }

    #[test]
    #[serial_test::serial]
    fn curated_restore_invalidates_previous_profile_with_same_name() {
        crate::app::assert_curated_republished(|staging, target| {
            install_staging_profile(staging, target).unwrap();
        });
    }

    #[test]
    fn curated_export_skips_root_transactions_but_preserves_ledger() {
        use crate::bundled_skills_ledger::{LEDGER_FILE, TXN_ROOT_DIR};
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("work");
        let zip = tmp.path().join("backup.zip");
        write(&home.join(LEDGER_FILE), r#"{"skills":{}}"#);
        write(&home.join(TXN_ROOT_DIR).join("intents/test.json"), "intent");
        write(
            &home.join(TXN_ROOT_DIR).join("backups/test/SKILL.md"),
            "backup",
        );
        write(
            &home.join("notes").join(TXN_ROOT_DIR).join("keep.txt"),
            "user",
        );
        export_profile_backup_to_path(&home, "work", &zip).unwrap();
        let names = zip_names(&zip);
        assert!(names.contains(&format!("profile/{LEDGER_FILE}")));
        assert!(names.contains(&format!("profile/notes/{TXN_ROOT_DIR}/keep.txt")));
        assert!(
            !names
                .iter()
                .any(|n| n.starts_with(&format!("profile/{TXN_ROOT_DIR}/"))),
            "{names:?}"
        );
    }

    #[test]
    fn export_default_profile_skips_profiles_sibling_and_includes_sessions() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("hermes-home");
        let zip = tmp.path().join("backup.zip");
        write(&home.join("config.yaml"), "model: test\n");
        write(&home.join("sessions/session_1.json"), "{}\n");
        write(&home.join("profiles/other/config.yaml"), "model: other\n");
        write(&home.join("active_profile"), "other\n");

        let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();

        assert_eq!(stats.file_count, 2);
        let names = zip_names(&zip);
        assert!(names.contains(&"manifest.json".to_string()));
        assert!(names.contains(&"profile/config.yaml".to_string()));
        assert!(names.contains(&"profile/sessions/session_1.json".to_string()));
        assert!(!names
            .iter()
            .any(|name| name.starts_with("profile/profiles/")));
        assert!(!names.contains(&"profile/active_profile".to_string()));
    }

    #[test]
    fn export_skips_backup_output_file_when_saved_inside_profile() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let zip = home.join("self.zip");
        write(&home.join("config.yaml"), "model: test\n");
        write(&zip, "old\n");

        let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();

        assert!(stats
            .warnings
            .iter()
            .any(|warning| warning.contains("备份输出文件自身")));
        let names = zip_names(&zip);
        assert!(!names.contains(&"profile/self.zip".to_string()));
    }

    #[test]
    fn export_snapshots_live_wal_history_and_restores_deleted_profile() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let zip = tmp.path().join("backup.zip");
        write(&home.join("config.yaml"), "model: test\n");
        let db = rusqlite::Connection::open(home.join("state.db")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE messages(content TEXT); INSERT INTO messages VALUES('真实历史');").unwrap();
        export_profile_backup_to_path(&home, "default", &zip).unwrap();
        let names = zip_names(&zip);
        assert!(names.contains(&"profile/state.db".to_string()));
        assert!(!names
            .iter()
            .any(|name| name.ends_with("-wal") || name.ends_with("-shm")));
        let staging = tmp.path().join("staging");
        let (manifest, _) = extract_profile_backup_to_staging(&zip, &staging).unwrap();
        assert!(manifest.includes_sessions);
        let target = tmp.path().join("profiles/restored");
        let marker = tmp.path().join("profiles/.deleted/restored");
        write(&marker, "deleted");
        install_staging_profile(&staging, &target).unwrap();
        assert!(!marker.exists());
        let restored = rusqlite::Connection::open(target.join("state.db")).unwrap();
        let text: String = restored
            .query_row("SELECT content FROM messages", [], |row| row.get(0))
            .unwrap();
        assert_eq!(text, "真实历史");
    }

    #[test]
    fn export_excludes_only_profile_runtime_locks_and_lists_them() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let zip = tmp.path().join("backup.zip");
        let dynamic = [
            ".port-locks/9120.lock",
            "cron/.fire-00000000000050008000000000000000.lock",
            "kanban/boards/team-board/kanban.db.dispatch.lock",
            "plugin-data/agent-plugin-helper/.state.json.lock",
        ];
        let user_files = [
            "skills/qa/uv.lock",
            "project/Cargo.lock",
            "yarn.lock",
            "poetry.lock",
            "project/gateway.lock",
            "skills/qa/.usage.json.lock",
            ".port-locks/09120.lock",
            ".port-locks/70000.lock",
            "cron/.fire-not-a-uuid.lock",
            "plugin-data/custom/.state.json.lock",
            "memories/offline/state.db",
            "memories/offline/state.db-wal",
            "memories/offline/state.db-shm",
        ];
        for rel in PROFILE_RUNTIME_LOCKS
            .iter()
            .chain(&dynamic)
            .chain(&user_files)
        {
            write(&home.join(rel), rel);
        }
        let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();
        let restored = tmp.path().join("restored");
        extract_profile_backup_to_staging(&zip, &restored).unwrap();
        for rel in PROFILE_RUNTIME_LOCKS.iter().chain(&dynamic) {
            assert!(!restored.join(rel).exists(), "{rel}");
        }
        assert!(stats.warnings.contains(&format!(
            "已跳过运行锁（{} 项）",
            PROFILE_RUNTIME_LOCKS.len() + dynamic.len()
        )));
        for rel in user_files {
            assert_eq!(fs::read(restored.join(rel)).unwrap(), rel.as_bytes());
        }
    }

    #[test]
    fn nested_databases_restore_committed_wal_rows_regardless_of_filename() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        fs::create_dir_all(home.join("memories")).unwrap();
        let zip = tmp.path().join("backup.zip");
        let paths = ["memories/state.db", "memories/custom.store"];
        let mut writers = Vec::new();
        for rel in paths {
            let db = rusqlite::Connection::open(home.join(rel)).unwrap();
            db.execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
                CREATE TABLE notes(content TEXT); PRAGMA wal_checkpoint(TRUNCATE);",
            )
            .unwrap();
            db.execute("INSERT INTO notes VALUES (?1)", [rel]).unwrap();
            assert!(fs::metadata(home.join(format!("{rel}-wal"))).unwrap().len() > 0);
            writers.push(db);
        }
        let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();
        let restored = tmp.path().join("restored");
        extract_profile_backup_to_staging(&zip, &restored).unwrap();
        assert!(stats
            .warnings
            .contains(&"数据库快照已包含已提交的数据，已跳过辅助文件（4 项）".to_owned()));
        for rel in paths {
            for suffix in ["-wal", "-shm"] {
                let sidecar = format!("{rel}{suffix}");
                assert!(!restored.join(&sidecar).exists());
            }
            let db = rusqlite::Connection::open(restored.join(rel)).unwrap();
            let integrity: String = db
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                .unwrap();
            let value: String = db
                .query_row("SELECT content FROM notes", [], |r| r.get(0))
                .unwrap();
            assert_eq!(integrity, "ok");
            assert_eq!(value, rel);
        }
    }

    #[test]
    fn failed_nested_snapshot_keeps_raw_files_but_invalid_history_stops_export() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let zip = tmp.path().join("backup.zip");
        let corrupt = "SQLite format 3\0broken page";
        let raw = [
            ("nested/state.db", corrupt),
            ("nested/state.db-wal", "wal bytes"),
            ("nested/state.db-shm", "shm bytes"),
        ];
        for (rel, content) in raw {
            write(&home.join(rel), content);
        }
        let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();
        assert!(stats
            .warnings
            .iter()
            .any(|w| w.contains("无法创建数据库快照：nested/state.db")));
        let restored = tmp.path().join("restored");
        extract_profile_backup_to_staging(&zip, &restored).unwrap();
        for (rel, content) in raw {
            assert_eq!(fs::read(restored.join(rel)).unwrap(), content.as_bytes());
        }
        write(&home.join("state.db"), corrupt);
        let err = export_profile_backup_to_path(&home, "default", &zip).unwrap_err();
        assert!(err.to_string().contains("无法备份会话数据库 state.db"));
    }

    #[test]
    fn nested_snapshot_leaves_source_database_and_wal_untouched() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        fs::create_dir(&home).unwrap();
        let path = home.join("memory.store");
        let wal = home.join("memory.store-wal");
        let files = || {
            fs::read_dir(&home)
                .unwrap()
                .map(|e| e.unwrap().file_name())
                .collect::<BTreeSet<_>>()
        };
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            CREATE TABLE notes(value); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO notes VALUES (1);").unwrap();
        let before = (fs::read(&path).unwrap(), fs::read(&wal).unwrap(), files());
        export_profile_backup_to_path(&home, "default", &tmp.path().join("profile.zip")).unwrap();
        assert_eq!(
            (fs::read(path).unwrap(), fs::read(wal).unwrap(), files()),
            before
        );
    }

    #[test]
    fn exclusive_nested_database_has_a_bounded_fallback_and_one_warning() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        fs::create_dir(&home).unwrap();
        let db = rusqlite::Connection::open(home.join("notes.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE notes(value); PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;",
        )
        .unwrap();
        let start = std::time::Instant::now();
        let archive = tmp.path().join("backup.zip");
        let stats = export_profile_backup_to_path(&home, "default", &archive).unwrap();
        assert!(start.elapsed() < std::time::Duration::from_secs(2));
        assert_eq!(
            stats
                .warnings
                .iter()
                .filter(|s| s.contains("notes.sqlite"))
                .count(),
            1
        );
        assert!(stats
            .warnings
            .iter()
            .any(|s| s.contains("无法创建数据库快照：notes.sqlite")));
        assert!(zip_names(&archive).contains(&"profile/notes.sqlite".into()));
    }

    #[test]
    fn archive_limits_are_inclusive() {
        let payload_entries = MAX_BACKUP_ZIP_FILES - 1;
        check_archive_count(payload_entries + 1).unwrap();
        assert!(check_archive_count(payload_entries + 2).is_err());
        check_payload_size(MAX_BACKUP_TOTAL_BYTES).unwrap();
        assert!(check_payload_size(MAX_BACKUP_TOTAL_BYTES + 1).is_err());
        check_manifest_size(MAX_BACKUP_MANIFEST_BYTES).unwrap();
        assert!(check_manifest_size(MAX_BACKUP_MANIFEST_BYTES + 1).is_err());
    }

    #[test]
    fn oversized_manifest_preserves_previous_archive_and_cleans_tempfile() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let output = tmp.path().join("backups");
        let path = output.join("profile.zip");
        write(&home.join("notes"), "first");
        export_profile_backup_to_path(&home, "default", &path).unwrap();
        let original = fs::read(&path).unwrap();

        // JSON escaping alone pushes the serialized manifest over the byte limit.
        let profile = "\"".repeat(MAX_BACKUP_MANIFEST_BYTES as usize / 2);
        let err = export_profile_backup_to_path(&home, &profile, &path).unwrap_err();
        assert!(err.to_string().contains("备份清单"));
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_dir(&output).unwrap().count(), 1);
    }

    #[test]
    fn replacement_preserves_old_backup_on_failure_and_publishes_only_a_complete_zip() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let output = tmp.path().join("backups");
        let path = output.join("profile.zip");
        write(&home.join("notes"), "first");
        export_profile_backup_to_path(&home, "default", &path).unwrap();
        let original = fs::read(&path).unwrap();
        let only_archive = || assert_eq!(fs::read_dir(&output).unwrap().count(), 1);

        write(&home.join("state.db"), "invalid");
        let err = export_profile_backup_to_path(&home, "default", &path).unwrap_err();
        assert!(err.to_string().contains("state.db"));
        assert_eq!(fs::read(&path).unwrap(), original);
        only_archive();

        let result: AppResult<()> = replace_backup_file(&path, |file| {
            file.write_all(b"partial replacement")?;
            Err(std::io::Error::new(std::io::ErrorKind::WriteZero, "模拟写入失败").into())
        });
        let error = serde_json::to_value(result.unwrap_err()).unwrap();
        assert_eq!(error["message"], "文件操作失败：文件读写失败");
        assert_eq!(error["details"]["raw"], "模拟写入失败");
        assert_eq!(fs::read(&path).unwrap(), original);
        only_archive();

        fs::remove_file(home.join("state.db")).unwrap();
        write(&home.join("notes"), "second");
        export_profile_backup_to_path(&home, "default", &path).unwrap();
        only_archive();
        let restored = tmp.path().join("restored");
        extract_profile_backup_to_staging(&path, &restored).unwrap();
        assert_eq!(fs::read(restored.join("notes")).unwrap(), b"second");
    }

    #[cfg(windows)]
    #[test]
    fn windows_destination_without_delete_sharing_keeps_previous_backup() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let output = tmp.path().join("backups");
        let path = output.join("profile.zip");
        write(&home.join("notes"), "first");
        export_profile_backup_to_path(&home, "default", &path).unwrap();
        let original = fs::read(&path).unwrap();
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        write(&home.join("notes"), "second");
        assert!(export_profile_backup_to_path(&home, "default", &path).is_err());
        drop(held);
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_dir(output).unwrap().count(), 1);
    }

    /// Issue #107 / #427: on Windows the running kernel and WebView2 hold
    /// byte-range locks on live files; reading one fails with os error 33.
    /// The export must skip that file with a warning instead of failing the
    /// whole backup.
    #[cfg(windows)]
    #[test]
    fn export_skips_byte_range_locked_file_with_warning() {
        use fs2::FileExt;

        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let zip = tmp.path().join("backup.zip");
        write(&home.join("config.yaml"), "model: test\n");
        write(&home.join("cache.db"), "locked-content\n");

        let locked = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(home.join("cache.db"))
            .unwrap();
        locked.lock_exclusive().unwrap();

        let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();

        locked.unlock().unwrap();
        drop(locked);

        assert_eq!(stats.file_count, 1);
        assert!(stats
            .warnings
            .iter()
            .any(|warning| warning.contains("cache.db")));
        let names = zip_names(&zip);
        assert!(names.contains(&"profile/config.yaml".to_string()));
        assert!(!names.contains(&"profile/cache.db".to_string()));
        // Manifest must not list the skipped file either.
        let file = fs::File::open(&zip).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let manifest = read_manifest_from_archive(&mut archive).unwrap();
        assert!(!manifest.entries.iter().any(|e| e.path == "cache.db"));
    }

    #[test]
    fn import_extracts_profile_payload_and_top_level_entries() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let zip = tmp.path().join("backup.zip");
        let staging = tmp.path().join("staging");
        write(&home.join("config.yaml"), "model: test\n");
        write(&home.join("sessions/session_1.json"), "{}\n");
        export_profile_backup_to_path(&home, "default", &zip).unwrap();

        let (manifest, stats) = extract_profile_backup_to_staging(&zip, &staging).unwrap();

        assert_eq!(manifest.source_profile_name, "default");
        assert_eq!(
            fs::read_to_string(staging.join("config.yaml")).unwrap(),
            "model: test\n"
        );
        assert!(staging.join("sessions/session_1.json").is_file());
        assert_eq!(stats.top_level_entries, vec!["config.yaml", "sessions"]);
    }

    #[test]
    fn import_rejects_path_outside_profile_payload() {
        let tmp = TempDir::new().unwrap();
        let zip_path = tmp.path().join("bad.zip");
        let file = fs::File::create(&zip_path).unwrap();
        let mut zip = ZipWriter::new(file);
        let manifest = BackupManifest {
            schema_version: BACKUP_SCHEMA_VERSION,
            kind: BACKUP_KIND.to_string(),
            source_profile_name: "default".to_string(),
            exported_at: 0,
            desktop_version: "test".to_string(),
            includes_secrets: true,
            includes_sessions: true,
            entries: vec![],
        };
        zip.start_file("manifest.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(serde_json::to_string(&manifest).unwrap().as_bytes())
            .unwrap();
        zip.start_file("../evil.txt", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"evil").unwrap();
        zip.finish().unwrap();

        let err =
            extract_profile_backup_to_staging(&zip_path, &tmp.path().join("staging")).unwrap_err();

        assert!(err.to_string().contains("不安全路径") || err.to_string().contains("档案目录"));
    }

    #[test]
    fn unique_profile_name_uses_restored_suffix() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("base");
        fs::create_dir_all(base.join("profiles/restored-default")).unwrap();

        assert_eq!(
            unique_profile_name(&base, &restored_profile_preference("default")),
            "restored-default-2"
        );
    }

    #[cfg(unix)]
    #[test]
    fn harden_secret_permissions_sets_private_modes() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = TempDir::new().unwrap();
        let target = tmp.path().join("profile");
        write(&target.join(".env"), "API_KEY=secret\n");
        harden_secret_permissions(&target);

        let dir_mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        let env_mode = fs::metadata(target.join(".env"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
        assert_eq!(env_mode, 0o600);
    }

    #[test]
    #[serial_test::serial]
    fn commit_restored_profile_state_syncs_yolo_mode_and_preview_sandbox() {
        let tmp = TempDir::new().unwrap();
        let default_home = tmp.path().join("default");
        let restored_home = tmp.path().join("profiles/restored-work");
        fs::create_dir_all(&default_home).unwrap();
        fs::create_dir_all(&restored_home).unwrap();

        let default_home_str = default_home.to_string_lossy().to_string();
        let restored_home_str = restored_home.to_string_lossy().to_string();

        crate::ui_store::set_yolo_mode(&default_home_str, false).unwrap();
        crate::ui_store::set_artifact_sandbox_offline(&default_home_str, false).unwrap();
        crate::ui_store::set_yolo_mode(&restored_home_str, true).unwrap();
        crate::ui_store::set_artifact_sandbox_offline(&restored_home_str, true).unwrap();

        let state = AppState::new();
        let sandbox = crate::preview_sandbox::PreviewSandboxHandle::dummy_for_tests(false);
        {
            let mut inner = state.inner.lock().unwrap();
            inner.current_profile = "default".to_string();
            inner.hermes_home = default_home_str.clone();
            inner.yolo_mode = false;
            inner.preview_sandbox = Some(sandbox.clone());
        }

        commit_restored_profile_state(&state, "restored-work", &restored_home_str).unwrap();
        {
            let inner = state.inner.lock().unwrap();
            assert_eq!(inner.current_profile, "restored-work");
            assert_eq!(inner.hermes_home, restored_home_str);
            assert!(
                !inner.yolo_mode,
                "restoring a profile must not enable process-wide YOLO"
            );
            assert!(
                sandbox.pure_offline(),
                "backup restore must sync preview_sandbox from restored profile"
            );
        }

        // Restoring into a profile with both flags disabled clears stale values.
        commit_restored_profile_state(&state, "default", &default_home_str).unwrap();
        {
            let inner = state.inner.lock().unwrap();
            assert_eq!(inner.current_profile, "default");
            assert!(!inner.yolo_mode);
            assert!(!sandbox.pure_offline());
        }
    }

    #[test]
    fn prepare_staging_cron_jobs_pauses_active_non_terminal_jobs_with_core_skip_missed_fields() {
        let tmp = TempDir::new().unwrap();
        let staging = tmp.path().join("staging");
        let jobs_path = staging.join("cron/jobs.json");
        let fixture = serde_json::json!({
            "version": 2,
            "jobs": [
                {
                    "id": "job-enabled-cron",
                    "name": "daily",
                    "enabled": true,
                    "state": "scheduled",
                    "schedule": { "kind": "cron", "expr": "0 9 * * *" },
                    "next_run_at": "2026-12-20T09:00:00+00:00",
                    "pending_slot": "2026-12-20T09:00:00+00:00"
                },
                {
                    "id": "job-implicit-enabled",
                    "name": "hourly",
                    "state": "scheduled",
                    "schedule": { "kind": "interval", "every_seconds": 3600 },
                    "next_run_at": "2026-12-20T10:00:00+00:00"
                },
                {
                    "id": "job-already-paused",
                    "name": "paused-before",
                    "enabled": false,
                    "state": "paused",
                    "paused_at": "2026-12-01T00:00:00+00:00",
                    "paused_reason": "manual pause"
                },
                {
                    "id": "job-completed-terminal",
                    "name": "done-once",
                    "enabled": true,
                    "state": "completed",
                    "schedule": { "kind": "once", "run_at": "2026-12-01T00:00:00+00:00" }
                },
                {
                    "id": "job-error-terminal-once",
                    "name": "err-once",
                    "enabled": true,
                    "state": "error",
                    "schedule": { "kind": "once", "run_at": "2026-12-01T00:00:00+00:00" }
                },
                {
                    "id": "job-error-recoverable-cron",
                    "name": "err-cron",
                    "enabled": true,
                    "state": "error",
                    "schedule": { "kind": "cron", "expr": "0 8 * * *" },
                    "pending_slot": "2026-12-20T08:00:00+00:00"
                }
            ]
        });
        write(&jobs_path, &serde_json::to_string_pretty(&fixture).unwrap());

        let paused_count = prepare_staging_cron_jobs(&staging, false).unwrap();
        assert_eq!(paused_count, 3);

        let updated: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&jobs_path).unwrap()).unwrap();
        assert_eq!(updated["version"], 2);
        let jobs = updated["jobs"].as_array().unwrap();

        for idx in [0, 1, 5] {
            let job = &jobs[idx];
            assert_eq!(job["enabled"], false);
            assert_eq!(job["state"], "paused");
            assert_eq!(job["skip_missed_on_resume"], true);
            assert!(job["paused_at"]
                .as_str()
                .is_some_and(|ts| ts.contains('T') && ts.ends_with("+00:00")));
            assert!(job["paused_reason"]
                .as_str()
                .is_some_and(|reason| !reason.is_empty()));
            assert!(job["next_run_at"].is_null());
            assert!(job.get("pending_slot").is_none());
        }

        // Already paused job must keep its original metadata untouched.
        assert_eq!(jobs[2]["enabled"], false);
        assert_eq!(jobs[2]["state"], "paused");
        assert_eq!(jobs[2]["paused_at"], "2026-12-01T00:00:00+00:00");
        assert_eq!(jobs[2]["paused_reason"], "manual pause");
        assert!(jobs[2].get("skip_missed_on_resume").is_none());

        // Terminal jobs must remain untouched.
        assert_eq!(jobs[3]["state"], "completed");
        assert!(jobs[3].get("skip_missed_on_resume").is_none());
        assert_eq!(jobs[4]["state"], "error");
        assert!(jobs[4].get("skip_missed_on_resume").is_none());
    }

    #[test]
    fn prepare_staging_cron_jobs_preserves_jobs_when_disaster_recovery_opt_in() {
        let tmp = TempDir::new().unwrap();
        let staging = tmp.path().join("staging");
        let jobs_path = staging.join("cron/jobs.json");
        let original = r#"{"jobs":[{"id":"j1","enabled":true,"state":"scheduled","next_run_at":"2026-12-20T09:00:00+00:00"}]}"#;
        write(&jobs_path, original);

        let paused_count = prepare_staging_cron_jobs(&staging, true).unwrap();
        assert_eq!(paused_count, 0);
        assert_eq!(fs::read_to_string(&jobs_path).unwrap(), original);
    }

    #[test]
    fn prepare_staging_cron_jobs_handles_missing_corrupt_and_bare_list_files() {
        let tmp = TempDir::new().unwrap();
        let empty_staging = tmp.path().join("empty");
        fs::create_dir_all(&empty_staging).unwrap();
        assert_eq!(prepare_staging_cron_jobs(&empty_staging, false).unwrap(), 0);
        assert!(!empty_staging.join("cron").exists());

        // P0-1 fail-closed: corrupt/unparseable cron/jobs.json MUST return Err to abort publish!
        let corrupt_staging = tmp.path().join("corrupt");
        let corrupt_path = corrupt_staging.join("cron/jobs.json");
        write(&corrupt_path, "{not valid json");
        let err = prepare_staging_cron_jobs(&corrupt_staging, false).unwrap_err();
        assert!(err.to_string().contains("无法解析"));
        assert_eq!(
            fs::read_to_string(&corrupt_path).unwrap(),
            "{not valid json"
        );

        let bare_list_staging = tmp.path().join("bare-list");
        let bare_list_path = bare_list_staging.join("cron/jobs.json");
        write(
            &bare_list_path,
            r#"[{"id":"j1","enabled":true,"state":"scheduled","pending_slot":"2026-12-20T09:00:00+00:00"}]"#,
        );
        let list_count = prepare_staging_cron_jobs(&bare_list_staging, false).unwrap();
        assert_eq!(list_count, 1);
        let parsed: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&bare_list_path).unwrap()).unwrap();
        assert_eq!(parsed[0]["enabled"], false);
        assert_eq!(parsed[0]["state"], "paused");
        assert_eq!(parsed[0]["skip_missed_on_resume"], true);
        assert!(parsed[0].get("pending_slot").is_none());
    }

    #[test]
    #[serial_test::serial]
    fn commit_restored_soft_switch_preserves_the_unified_gateway() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path();
        let restored_home = base.join("profiles/restored-work");
        write(&restored_home.join("config.yaml"), "model: test\n");
        let restored_home_str = restored_home.to_string_lossy().to_string();

        crate::ui_store::set_yolo_mode(&restored_home_str, true).unwrap();
        crate::ui_store::set_artifact_sandbox_offline(&restored_home_str, true).unwrap();

        let native = crate::state::test_native_client("http://127.0.0.1:49152");
        let sandbox = crate::preview_sandbox::PreviewSandboxHandle::dummy_for_tests(false);
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = base.to_string_lossy().to_string();
            inner.hermes_home_base = base.to_string_lossy().to_string();
            inner.current_profile = "default".to_string();
            inner.yolo_mode = true;
            inner.preview_sandbox = Some(sandbox.clone());
            let mut handle =
                crate::state::DashboardHandle::local_gateway("http://127.0.0.1:49152".to_string());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
            inner.native_gateway = Some(native);
        }

        assert!(is_unified_managed_gateway(&state).unwrap());
        let owner = BackendSnapshot::capture(&state.inner.lock().unwrap());
        let outcome =
            commit_restored_soft_switch(&state, base, "restored-work", &restored_home, &owner)
                .unwrap();
        assert!(outcome.ok);
        assert_eq!(
            outcome.api_base_url.as_deref(),
            Some("http://127.0.0.1:49152")
        );
        assert_eq!(
            outcome.gateway_url.as_deref(),
            Some("ws://127.0.0.1:49152/api/ws")
        );
        assert_eq!(outcome.warning, None);
        assert_eq!(
            fs::read_to_string(active_profile_sticky_path(base))
                .unwrap()
                .trim(),
            "restored-work"
        );

        let inner = state.inner.lock().unwrap();
        assert_eq!(inner.current_profile, "restored-work");
        assert_eq!(inner.hermes_home, restored_home_str);
        assert!(
            !inner.yolo_mode,
            "unified gateway must keep yolo_mode false"
        );
        assert!(
            inner.dashboard_handle.is_some(),
            "gateway handle must stay live"
        );
        assert!(
            inner.native_gateway.is_some(),
            "native gateway must stay live"
        );
        assert!(
            sandbox.pure_offline(),
            "preview sandbox must sync to restored profile"
        );
    }

    #[test]
    fn is_unified_managed_gateway_falls_back_when_native_gateway_absent() {
        let state = AppState::new();
        assert!(!is_unified_managed_gateway(&state).unwrap());
    }

    #[test]
    fn p0_1_and_p2_bom_raw_control_chars_readonly_and_exact_states_pause_reliably() {
        let tmp = TempDir::new().unwrap();
        let staging = tmp.path().join("staging");
        let jobs_path = staging.join("cron/jobs.json");
        // UTF-8 BOM + raw newline inside prompt + trailing-space "completed " + failed/cancelled/expired + contradictory enabled+paused.
        let raw_with_bom_and_ctrl = "\u{feff}{\n  \"jobs\": [\n    {\"id\": \"j-trail\", \"enabled\": true, \"state\": \"completed \", \"prompt\": \"line1\nline2\", \"schedule\": {\"kind\": \"once\"}},\n    {\"id\": \"j-failed\", \"enabled\": true, \"state\": \"failed\", \"schedule\": {\"kind\": \"cron\", \"expr\": \"* * * * *\"}},\n    {\"id\": \"j-cancelled\", \"enabled\": true, \"state\": \"cancelled\", \"schedule\": {\"kind\": \"interval\", \"every_seconds\": 60}},\n    {\"id\": \"j-expired\", \"enabled\": true, \"state\": \"expired\", \"schedule\": {\"kind\": \"once\"}},\n    {\"id\": \"j-contra\", \"enabled\": true, \"state\": \"scheduled\", \"paused_at\": \"2026-12-01T00:00:00+00:00\", \"paused_reason\": \"operator-hold\", \"schedule\": {\"kind\": \"cron\", \"expr\": \"0 9 * * *\"}},\n    {\"id\": \"j-done\", \"enabled\": true, \"state\": \"completed\", \"schedule\": {\"kind\": \"once\"}}\n  ]\n}";
        write(&jobs_path, raw_with_bom_and_ctrl);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&jobs_path, fs::Permissions::from_mode(0o400)).unwrap();
        }

        let paused_count = prepare_staging_cron_jobs(&staging, false)
            .expect("BOM + raw control chars + 0400 must pause cleanly");
        assert_eq!(
            paused_count, 5,
            "all non-terminal enabled jobs must be paused"
        );

        let parsed: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&jobs_path).unwrap()).unwrap();
        let jobs = parsed["jobs"].as_array().unwrap();
        for (idx, job) in jobs.iter().enumerate().take(5) {
            assert_eq!(job["enabled"], false, "job {idx} must be disabled");
            assert_eq!(job["state"], "paused", "job {idx} must be paused");
            assert_eq!(job["skip_missed_on_resume"], true);
        }
        // P2: contradictory enabled+paused record must preserve existing paused_at & paused_reason.
        assert_eq!(jobs[4]["paused_at"], "2026-12-01T00:00:00+00:00");
        assert_eq!(jobs[4]["paused_reason"], "operator-hold");
        // Exact "completed" terminal job remains untouched.
        assert_eq!(jobs[5]["state"], "completed");
        assert_eq!(jobs[5]["enabled"], true);
    }

    #[test]
    #[serial_test::serial]
    fn p1_4_soft_switch_rejects_unowned_local_gateway_and_bare_cron_backup() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path();
        let restored_with_cfg = base.join("profiles/restored-valid");
        write(&restored_with_cfg.join("config.yaml"), "model: test\n");

        let native = crate::state::test_native_client("http://127.0.0.1:49152");

        // 1. Unowned local_gateway handle must NEVER qualify for unified managed soft switch.
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Local;
            inner.hermes_home = base.to_string_lossy().to_string();
            inner.hermes_home_base = base.to_string_lossy().to_string();
            inner.current_profile = "default".to_string();
            inner.dashboard_handle = Some(crate::state::DashboardHandle::local_gateway(
                "http://127.0.0.1:49152".to_string(),
            ));
            inner.native_gateway = Some(native.clone());
        }
        assert!(!is_unified_managed_gateway(&state).unwrap());
        let owner = BackendSnapshot::capture(&state.inner.lock().unwrap());
        let outcome =
            commit_restored_soft_switch(&state, base, "restored-valid", &restored_with_cfg, &owner)
                .unwrap();
        assert!(
            !outcome.ok,
            "must refuse soft switch on unowned local gateway"
        );
        assert!(!active_profile_sticky_path(base).exists());
        assert_eq!(state.inner.lock().unwrap().current_profile, "default");

        // 2. Bare cron-only backup (no Core identity marker) must be refused even on managed gateway.
        let bare_cron_home = base.join("profiles/restored-bare-cron");
        write(&bare_cron_home.join("cron/jobs.json"), r#"{"jobs":[]}"#);
        let owned_state = AppState::new();
        {
            let mut inner = owned_state.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = base.to_string_lossy().to_string();
            inner.hermes_home_base = base.to_string_lossy().to_string();
            inner.current_profile = "default".to_string();
            let mut handle =
                crate::state::DashboardHandle::local_gateway("http://127.0.0.1:49152".to_string());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
            inner.native_gateway = Some(native);
        }
        let owned = BackendSnapshot::capture(&owned_state.inner.lock().unwrap());
        let bare_outcome = commit_restored_soft_switch(
            &owned_state,
            base,
            "restored-bare-cron",
            &bare_cron_home,
            &owned,
        )
        .unwrap();
        assert!(
            !bare_outcome.ok,
            "must refuse soft switch when restored dir has no Core identity marker"
        );
        assert!(!active_profile_sticky_path(base).exists());
        assert_eq!(owned_state.inner.lock().unwrap().current_profile, "default");

        // 3. Mismatched hermes_home_base must be refused inside the lock even when handle is managed.
        let other_base = tmp.path().join("other-base");
        fs::create_dir_all(&other_base).unwrap();
        {
            let mut inner = owned_state.inner.lock().unwrap();
            inner.hermes_home_base = other_base.to_string_lossy().to_string();
        }
        let mismatch_outcome = commit_restored_soft_switch(
            &owned_state,
            base,
            "restored-valid",
            &restored_with_cfg,
            &owned,
        )
        .unwrap();
        assert!(!mismatch_outcome.ok);
        assert!(!active_profile_sticky_path(base).exists());
        assert_eq!(owned_state.inner.lock().unwrap().current_profile, "default");
    }

    #[test]
    fn p1_5_same_parent_atomic_staging_and_post_commit_tombstone_warning() {
        let tmp = TempDir::new().unwrap();
        let target = tmp.path().join("profiles/restored-atomic");
        let staging = backup_staging_dir_for_target(&target).unwrap();
        // Staging must be a hidden dot-prefixed sibling in the same parent dir as target.
        assert_eq!(staging.parent(), target.parent());
        assert!(staging
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with('.')));

        write(&staging.join("config.yaml"), "model: atomic\n");
        // Make profiles/.deleted/restored-atomic a non-empty directory so remove_file fails post-commit.
        let tombstone_dir = tmp.path().join("profiles/.deleted/restored-atomic/blocker");
        write(&tombstone_dir, "keep");

        let warning = install_staging_profile(&staging, &target)
            .expect("committed atomic rename must not fail on post-commit tombstone cleanup");
        assert!(target.join("config.yaml").is_file());
        assert!(!staging.exists());
        assert!(warning.is_some_and(|msg| msg.contains("清理旧删除标记")));
        // And validate_restored_profile_servable refuses switching into a still-tombstoned profile!
        assert!(
            validate_restored_profile_servable(tmp.path(), "restored-atomic", &target).is_err()
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn r3_p0_picker_mode_switch_to_local_never_writes_secrets_to_local_home() {
        let tmp = TempDir::new().unwrap();
        let source_home = tmp.path().join("source");
        let managed_home = tmp.path().join("managed");
        let local_home = tmp.path().join("local-attached");
        let zip_path = tmp.path().join("backup.zip");
        fs::create_dir_all(&managed_home).unwrap();
        fs::create_dir_all(&local_home).unwrap();
        write(&source_home.join("config.yaml"), "model: secret-model\n");
        write(&source_home.join(".env"), "API_KEY=dummy-placeholder\n");
        export_profile_backup_to_path(&source_home, "work", &zip_path).unwrap();

        let state = AppState::new();
        let native = crate::state::test_native_client("http://127.0.0.1:49152");
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = managed_home.to_string_lossy().to_string();
            inner.hermes_home_base = managed_home.to_string_lossy().to_string();
            inner.current_profile = "default".to_string();
            let mut handle =
                crate::state::DashboardHandle::local_gateway("http://127.0.0.1:49152".to_string());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
            inner.native_gateway = Some(native);
        }

        let state_ref = &state;
        let local_home_clone = local_home.clone();
        let zip_clone = zip_path.clone();
        let result = run_backup_import_profile(state_ref, None, move || {
            // Simulate Managed -> Local switch (connection.rs:1004-1020) while picker is open.
            let mut inner = state_ref.inner.lock().unwrap();
            inner.invalidate_backend();
            inner.connection_mode = crate::connection::ConnectionMode::Local;
            inner.hermes_home = local_home_clone.to_string_lossy().to_string();
            inner.hermes_home_base = local_home_clone.to_string_lossy().to_string();
            inner.current_profile = "default".to_string();
            inner.native_gateway = None;
            inner.dashboard_handle = Some(crate::state::DashboardHandle::local(
                "http://127.0.0.1:9120".to_string(),
                Some("local-token".to_string()),
            ));
            drop(inner);
            async move { Ok(Some(zip_clone)) }
        })
        .await
        .unwrap();

        assert!(
            !result.ok,
            "import must abort when switched to Local during picker"
        );
        assert!(
            !local_home.join("profiles").exists(),
            "must NEVER publish .env or config.yaml into the attached Local home"
        );
        assert!(
            !managed_home.join("profiles").exists(),
            "must NOT leave published or staging files in managed home after abort"
        );
        assert!(!active_profile_sticky_path(&local_home).exists());
        assert!(!active_profile_sticky_path(&managed_home).exists());

        // Also verify Checkpoint 2: verify_managed_import_context_locked rejects root/generation drift.
        let mut drifted = AppState::new();
        {
            let mut inner = drifted.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.hermes_home = managed_home.to_string_lossy().to_string();
            inner.hermes_home_base = managed_home.to_string_lossy().to_string();
            inner.current_profile = "default".to_string();
            let mut handle =
                crate::state::DashboardHandle::local_gateway("http://127.0.0.1:49152".to_string());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
        }
        let ctx = capture_managed_import_context(&drifted).unwrap();
        {
            let mut inner = drifted.inner.lock().unwrap();
            assert!(verify_managed_import_context_locked(&inner, &ctx).is_ok());
            // Drift 1: backend_generation bumped (e.g. Managed -> Local -> Managed).
            inner.invalidate_backend();
            assert!(verify_managed_import_context_locked(&inner, &ctx).is_err());
        }
        // Drift 2: hermes_home_base changed.
        drifted = AppState::new();
        {
            let mut inner = drifted.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.hermes_home = managed_home.to_string_lossy().to_string();
            inner.hermes_home_base = managed_home.to_string_lossy().to_string();
        }
        let ctx2 = capture_managed_import_context(&drifted).unwrap();
        {
            let mut inner = drifted.inner.lock().unwrap();
            inner.hermes_home_base = local_home.to_string_lossy().to_string();
            assert!(verify_managed_import_context_locked(&inner, &ctx2).is_err());
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn r4_p2_1_lifecycle_lock_failure_discards_hidden_staging_dir() {
        let tmp = TempDir::new().unwrap();
        let _env_guard = EnvGuard(std::env::var_os(crate::process::runtime::RUNTIME_ROOT_ENV));
        std::env::set_var(crate::process::runtime::RUNTIME_ROOT_ENV, tmp.path());

        let source_home = tmp.path().join("source");
        let managed_home = tmp.path().join("hermes-home");
        let zip_path = tmp.path().join("backup.zip");
        fs::create_dir_all(&managed_home).unwrap();
        write(&source_home.join("config.yaml"), "model: secret-model\n");
        write(&source_home.join(".env"), "API_KEY=dummy-secret\n");
        export_profile_backup_to_path(&source_home, "work", &zip_path).unwrap();

        // Force LifecycleLock::acquire() to fail by placing a directory at lifecycle.lock.
        fs::create_dir_all(tmp.path().join("gateway-runtime/host-state/lifecycle.lock")).unwrap();

        let state = AppState::new();
        let native = crate::state::test_native_client("http://127.0.0.1:49152");
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = managed_home.to_string_lossy().to_string();
            inner.hermes_home_base = managed_home.to_string_lossy().to_string();
            inner.current_profile = "default".to_string();
            let mut handle =
                crate::state::DashboardHandle::local_gateway("http://127.0.0.1:49152".to_string());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
            inner.native_gateway = Some(native);
        }

        let zip_clone = zip_path.clone();
        let err =
            run_backup_import_profile(&state, None, move || async move { Ok(Some(zip_clone)) })
                .await
                .expect_err("LifecycleLock directory blocker must fail import");
        assert!(matches!(err, AppError::RuntimeUnavailable(_)));

        // Staging dir containing .env and config.yaml must be completely cleaned up!
        let profiles_dir = managed_home.join("profiles");
        let entries: Vec<_> = if profiles_dir.exists() {
            fs::read_dir(&profiles_dir)
                .unwrap()
                .filter_map(|e| e.ok())
                .collect()
        } else {
            vec![]
        };
        assert!(
            entries.is_empty(),
            "hidden staging dir with secrets must be discarded when LifecycleLock::acquire fails, found: {:?}",
            entries.iter().map(|e| e.path()).collect::<Vec<_>>()
        );
    }

    #[test]
    fn r5_p0_commit_restored_profile_state_advances_profile_generation() {
        let tmp = TempDir::new().unwrap();
        let target_home = tmp.path().join("profiles/restored-work");
        fs::create_dir_all(&target_home).unwrap();
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.current_profile = "alpha".to_string();
            inner.profile_generation = 8;
        }

        commit_restored_profile_state(&state, "restored-work", &target_home.to_string_lossy())
            .unwrap();

        let inner = state.inner.lock().unwrap();
        assert_eq!(inner.current_profile, "restored-work");
        assert_eq!(
            inner.profile_generation, 9,
            "restart-fallback commit must monotonically advance profile_generation"
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn r6_p0_1_and_p0_2_sanitizes_cloned_ui_store_active_profile_and_aborts_when_profile_switched_during_import(
    ) {
        let tmp = TempDir::new().unwrap();
        let _env_guard = EnvGuard(std::env::var_os(crate::process::runtime::RUNTIME_ROOT_ENV));
        std::env::set_var(crate::process::runtime::RUNTIME_ROOT_ENV, tmp.path());

        let managed_home = tmp.path().join("hermes-home");
        let work_home = managed_home.join("profiles/work");
        let beta_home = managed_home.join("profiles/beta");
        let alpha_home = managed_home.join("profiles/alpha");
        let zip_path = tmp.path().join("work-backup.zip");
        fs::create_dir_all(&work_home).unwrap();
        fs::create_dir_all(&beta_home).unwrap();
        fs::create_dir_all(&alpha_home).unwrap();
        write(&work_home.join("config.yaml"), "model: work-model\n");
        write(&work_home.join(".env"), "API_KEY=dummy\n");
        crate::ui_store::set_kv(
            &work_home.to_string_lossy(),
            crate::ui_store::UiStoreSetKvInput {
                key: "hermes.active-profile".to_string(),
                value: serde_json::json!("work"),
                profile: None,
            },
        )
        .unwrap();
        crate::ui_store::set_kv(
            &work_home.to_string_lossy(),
            crate::ui_store::UiStoreSetKvInput {
                key: "theme".to_string(),
                value: serde_json::json!("dark"),
                profile: None,
            },
        )
        .unwrap();
        export_profile_backup_to_path(&work_home, "work", &zip_path).unwrap();

        // Part A (R6 P0-2): switching alpha -> beta (advancing profile_generation without changing
        // backend_generation) while import is in flight must abort import & discard staging.
        let state_abort = AppState::new();
        let native = crate::state::test_native_client("http://127.0.0.1:49152");
        {
            let mut inner = state_abort.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = alpha_home.to_string_lossy().to_string();
            inner.hermes_home_base = managed_home.to_string_lossy().to_string();
            inner.current_profile = "alpha".to_string();
            inner.backend_generation = 25;
            inner.profile_generation = 8;
            let mut handle =
                crate::state::DashboardHandle::local_gateway("http://127.0.0.1:49152".to_string());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
            inner.native_gateway = Some(native.clone());
        }

        let state_ref = &state_abort;
        let zip_clone = zip_path.clone();
        let aborted = run_backup_import_profile(state_ref, None, move || async move {
            // Simulate user soft-switching to `beta` while import is pending (same backend_generation!).
            crate::commands::profiles::switch_active_profile(state_ref, "beta")
                .await
                .unwrap();
            Ok(Some(zip_clone))
        })
        .await
        .unwrap();
        assert!(
            !aborted.ok,
            "import must abort when profile_generation advanced during import"
        );
        assert!(
            !managed_home.join("profiles/restored-work").exists(),
            "aborted import must not publish restored-work"
        );
        {
            let inner = state_abort.inner.lock().unwrap();
            assert_eq!(inner.current_profile, "beta");
            assert_eq!(inner.profile_generation, 9);
        }

        // Part B (R6 P0-1): normal restore must rewrite cloned desktop-ui.sqlite's
        // `hermes.active-profile` from "work" to "restored-work" before publication.
        let state_ok = AppState::new();
        {
            let mut inner = state_ok.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = alpha_home.to_string_lossy().to_string();
            inner.hermes_home_base = managed_home.to_string_lossy().to_string();
            inner.current_profile = "alpha".to_string();
            inner.backend_generation = 25;
            inner.profile_generation = 8;
            let mut handle =
                crate::state::DashboardHandle::local_gateway("http://127.0.0.1:49152".to_string());
            handle.ownership = crate::state::BackendOwnership::ManagedDetached;
            inner.dashboard_handle = Some(handle);
            inner.native_gateway = Some(native);
        }
        let zip_clone2 = zip_path.clone();
        let restored =
            run_backup_import_profile(&state_ok, None, move || async move { Ok(Some(zip_clone2)) })
                .await
                .unwrap();
        // This fixture has no running gateway. Disk normalization must hold
        // even when the new profile cannot be activated yet.
        assert!(!restored.ok);
        assert_eq!(restored.soft_switched, Some(false));
        assert_eq!(state_ok.inner.lock().unwrap().current_profile, "alpha");
        let target_home = managed_home.join("profiles/restored-work");
        let snap = crate::ui_store::snapshot(&target_home.to_string_lossy()).unwrap();
        assert_eq!(
            snap.kv.get("hermes.active-profile"),
            Some(&serde_json::json!("restored-work")),
            "restored desktop-ui.sqlite must not retain source profile's 'work' active-profile key"
        );
        assert_eq!(snap.kv.get("theme"), Some(&serde_json::json!("dark")));
    }
}
