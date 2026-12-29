//! 6-state hash-ledger reconciliation engine for bundled curated skills.
//!
//! Tracks each bundled skill installed into a profile's `skills/` root via an external
//! ledger (`<state_dir>/skills-bundled-ledger.json`) and per-skill provenance metadata
//! (`.hermes-bundled-skill.json`), ensuring user deletions and customizations are respected:
//!
//! | State / Condition                                           | Action                                         |
//! |-------------------------------------------------------------|------------------------------------------------|
//! | 1. Never installed, target dir absent                       | Atomic install + `.hermes-bundled-skill.json`  |
//! | 2. Managed, disk hash matches last installed, newer bundle  | Atomic upgrade (skipping OS/runtime cache junk)|
//! | 3. Managed, target dir disappeared                          | Record one-way `deleted` tombstone; never re-add|
//! | 4. Managed, disk content differs from installed & bundle    | Permanently mark `released`; never touch again |
//! | 5. Same-named directory exists, not installed by us         | Leave untouched; mark `released`               |
//! | 6. Retired from bundle, managed & untouched                 | Safely move into `<state_dir>/.trash/<name>-<ts>`|
//!
//! Crash, concurrency, and security invariants:
//! - Cross-process exclusive file lock (`fs2` on `<state_dir>/.skills-bundled.lock`) + per-root
//!   mutex serializes all `seed_at` and `ensure_seeded_from_dir` callers.
//! - Upgrades and retirements quarantine `dest` on the same volume first and re-hash the static
//!   quarantined copy before swapping or trashing; any late user edit triggers immediate rollback
//!   and `released` protection.
//! - Durable retirement intent records (`<txn_root>/intents/*.json`) prevent an interrupted trash
//!   move from being misclassified as a permanent user `deleted` tombstone on restart.
//! - `Ledger` uses `#[serde(deny_unknown_fields)]` with required `skills` map so `{}` or misspelled
//!   keys abort fail-closed instead of silently resetting tombstones.
//! - Symlink detection relies solely on `Metadata::file_type().is_symlink()` so Windows OneDrive
//!   cloud placeholders and WOF reparse points are not misclassified as symlinks.

use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

use fs2::FileExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Supported `manifest.json` schema version.
pub const MANIFEST_VERSION: u32 = 1;
/// Per-skill provenance metadata written inside each installed bundled skill directory.
pub const META_FILE: &str = ".hermes-bundled-skill.json";
/// External reconciliation ledger stored in `state_dir` (e.g. `$HERMES_HOME`).
pub const LEDGER_FILE: &str = "skills-bundled-ledger.json";
/// Cross-process exclusive lock file stored in `state_dir`.
pub const LOCK_FILE: &str = ".skills-bundled.lock";
/// Safe retirement directory under `state_dir` (`<state_dir>/.trash/<name>-<ts>`).
pub const TRASH_DIR: &str = ".trash";
/// Hidden transaction root placed beside `skills_root` (same volume, outside Core skill scans).
pub(crate) const TXN_ROOT_DIR: &str = ".skills-bundled-txn";
const BACKUPS_SUBDIR: &str = "backups";
const INTENTS_SUBDIR: &str = "intents";
const MAX_FILE_BYTES: usize = 300_000;
/// Maximum allowed `manifest.json` size (2 MiB) to prevent unbounded memory reads.
pub const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024;
/// Maximum total size across all skills in a curated bundle (6 MB), matching vendor script.
pub const MAX_TOTAL_BYTES: usize = 6_000_000;
/// Streaming read ceiling per on-disk file while computing `hash_dir` (prevents OOM on huge user files).
const MAX_HASH_FILE_BYTES: u64 = 16 * 1024 * 1024;
const HASH_CHUNK_BYTES: usize = 64 * 1024;

/// Strict SPDX allowlist matching `scripts/vendor-curated-skills.mjs`.
pub const ALLOWED_LICENSES: &[&str] = &["MIT", "Apache-2.0", "BSD-3-Clause"];

/// OS metadata files ignored when hashing a skill directory for user-modification detection.
const JUNK_FILES: &[&str] = &[".DS_Store", "Thumbs.db", "desktop.ini"];
/// Runtime cache and dependency directories ignored when hashing a skill directory.
const JUNK_DIRS: &[&str] = &[
    "__pycache__",
    "node_modules",
    ".venv",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
];

static TXN_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize)]
struct Manifest {
    version: Option<u32>,
    skills: Option<Vec<ManifestSkill>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestSkill {
    name: String,
    repo: String,
    commit: String,
    dir: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    url: String,
    license: String,
    license_file: String,
    hint: String,
    hash: String,
    #[serde(default)]
    local: bool,
    #[serde(default)]
    notice: Vec<String>,
    #[serde(default)]
    files: Vec<ManifestFile>,
}

#[derive(Deserialize)]
struct ManifestFile {
    path: String,
    bytes: usize,
    sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BundledSkill {
    pub name: String,
    pub repo: String,
    pub commit: String,
    pub dir: String,
    pub category: String,
    pub url: String,
    pub license: String,
    pub license_file: String,
    pub hint: String,
    pub hash: String,
    pub files: Vec<(String, Vec<u8>)>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Ledger {
    pub skills: BTreeMap<String, LedgerEntry>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LedgerEntry {
    /// `"managed"` | `"deleted"` | `"released"`
    pub state: String,
    /// Last installed content fingerprint (required valid 64-hex SHA-256 for `"managed"`).
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub repo: String,
}

/// Deserializes an optional `txnToken` field: omitted -> `None` (legacy), present non-empty
/// string -> `Some(s)`, explicit `""` or `null` -> deserialization error (never enters legacy).
fn deserialize_optional_non_empty_token<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = String::deserialize(deserializer)?;
    if val.is_empty() {
        return Err(serde::de::Error::custom(
            "txnToken must be omitted or a non-empty string",
        ));
    }
    Ok(Some(val))
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BackupMeta {
    kind: String,
    skill: String,
    expected_hash: String,
    #[serde(default)]
    new_hash: String,
    #[serde(default)]
    repo: String,
    #[serde(default)]
    reclaimed: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_non_empty_token"
    )]
    txn_token: Option<String>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RetireIntent {
    kind: String,
    skill: String,
    expected_hash: String,
    trash_path: String,
    #[serde(default)]
    backup_dir: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_non_empty_token"
    )]
    txn_token: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedReport {
    pub installed: Vec<String>,
    pub updated: Vec<String>,
    /// Retired untouched skills moved into `<state_dir>/.trash/<name>-<ts>`.
    pub trashed: Vec<String>,
    /// Orphaned upgrade backups recovered before classification.
    pub recovered: Vec<String>,
    /// User-deleted skills respected via one-way `deleted` tombstones.
    pub kept_deleted: Vec<String>,
    /// User-modified skills or foreign same-named directories left untouched.
    pub kept_user_copy: Vec<String>,
    /// Untouched skills whose `.hermes-bundled-skill.json` metadata was refreshed in place.
    pub meta_refreshed: Vec<String>,
    /// Lost-ledger skills safely reclaimed via matching `source == "bundled"` + `name` + `repo` metadata.
    pub reclaimed: Vec<String>,
    pub errors: Vec<String>,
}

fn next_unique_token() -> String {
    let seq = TXN_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}-{nanos}-{seq}", std::process::id())
}

fn is_windows_reserved_segment(seg: &str) -> bool {
    let stem = seg.split('.').next().unwrap_or("");
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn is_valid_hex(s: &str, expected_len: usize) -> bool {
    s.len() == expected_len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn expected_remote_url(repo: &str, commit: &str, dir: &str) -> String {
    let trimmed = dir.trim_matches('/');
    if trimmed.is_empty() {
        format!("https://github.com/{repo}/tree/{commit}")
    } else {
        format!("https://github.com/{repo}/tree/{commit}/{trimmed}")
    }
}

/// Deterministic content fingerprint for a skill's file set.
///
/// MUST remain byte-for-byte identical to `scripts/vendor-curated-skills.mjs::contentHash`:
/// entries are sorted by path UTF-8 bytes and fed as `<path>\0<byte_len>\0<bytes>` into SHA-256.
pub fn content_hash<'a>(files: impl IntoIterator<Item = (&'a str, &'a [u8])>) -> String {
    let mut entries: Vec<(&str, &[u8])> = files.into_iter().collect();
    entries.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    let mut hasher = Sha256::new();
    for (path, data) in entries {
        hasher.update(path.as_bytes());
        hasher.update([0u8]);
        hasher.update(data.len().to_string().as_bytes());
        hasher.update([0u8]);
        hasher.update(data);
    }
    format!("{:x}", hasher.finalize())
}

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    format!("{:x}", hasher.finalize())
}

/// Validates a skill directory name (`^[a-z0-9][a-z0-9._-]{0,63}$`, no trailing dot/space,
/// no Windows reserved device name, not `.hermes-bundled-skill.json`, and not any ignored
/// `JUNK_DIRS`/`JUNK_FILES` name such as `node_modules` or `__pycache__`).
pub fn valid_skill_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    if !(bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
        return false;
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return false;
    }
    if name.eq_ignore_ascii_case(META_FILE)
        || is_windows_reserved_segment(name)
        || JUNK_DIRS.iter().any(|d| name.eq_ignore_ascii_case(d))
        || JUNK_FILES.iter().any(|f| name.eq_ignore_ascii_case(f))
    {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(*b, b'.' | b'_' | b'-'))
}

/// Portable relative path guard matching `scripts/vendor-curated-skills.mjs::validRel`.
///
/// Restricts to printable ASCII segments (<= 16 deep, <= 64 bytes each), banning `.`, `..`,
/// empty segments, Windows-illegal characters, Windows reserved device names, trailing dots/spaces,
/// and the reserved `.hermes-bundled-skill.json` filename.
pub fn valid_rel_path(rel: &str) -> bool {
    if rel.is_empty() || rel.starts_with('/') || rel.ends_with('/') {
        return false;
    }
    let segs: Vec<&str> = rel.split('/').collect();
    if segs.is_empty() || segs.len() > 16 {
        return false;
    }
    segs.into_iter().all(|seg| {
        !seg.is_empty()
            && seg != "."
            && seg != ".."
            && seg.len() <= 64
            && !seg.ends_with('.')
            && !seg.ends_with(' ')
            && !seg.eq_ignore_ascii_case(META_FILE)
            && !is_windows_reserved_segment(seg)
            && seg.bytes().all(|b| (0x20..=0x7e).contains(&b))
            && !seg
                .chars()
                .any(|c| matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    })
}

/// Validates a standalone license filename (`LICENSE*` or `COPYING*`, never `SKILL.md`).
pub fn valid_license_file(name: &str) -> bool {
    if !valid_rel_path(name) || name.contains('/') || name.eq_ignore_ascii_case("SKILL.md") {
        return false;
    }
    let upper = name.to_ascii_uppercase();
    let rest = if let Some(r) = upper.strip_prefix("LICENSE") {
        r
    } else if let Some(r) = upper.strip_prefix("COPYING") {
        r
    } else {
        return false;
    };
    if rest.is_empty() {
        return true;
    }
    let bytes = rest.as_bytes();
    matches!(bytes[0], b'.' | b'-')
        && bytes.len() > 1
        && bytes[1..]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'.' | b'_' | b'-'))
}

fn has_junk_component(rel: &str) -> bool {
    let segs: Vec<&str> = rel.split('/').collect();
    let Some(leaf) = segs.last() else {
        return false;
    };
    if JUNK_FILES.iter().any(|j| leaf.eq_ignore_ascii_case(j)) {
        return true;
    }
    segs.iter()
        .any(|seg| JUNK_DIRS.iter().any(|d| seg.eq_ignore_ascii_case(d)))
}

fn assert_not_symlink(path: &Path) -> Result<Option<std::fs::Metadata>, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(format!("refusing to use symlink path {}", path.display()));
            }
            Ok(Some(meta))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("failed to inspect {}: {err}", path.display())),
    }
}

fn assert_no_symlink_components(base: &Path, rel: &str) -> Result<PathBuf, String> {
    assert_not_symlink(base)?;
    let mut cur = base.to_path_buf();
    for seg in rel.split('/') {
        cur.push(seg);
        assert_not_symlink(&cur)?;
    }
    Ok(cur)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TargetKind {
    Missing,
    Dir,
    NonDir,
}

/// Inspects a target path without following symlinks. Symlinks and regular files report `NonDir`
/// so they are protected as user-owned entries and never overwritten or removed.
fn inspect_target(dest: &Path) -> Result<TargetKind, String> {
    match std::fs::symlink_metadata(dest) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                Ok(TargetKind::NonDir)
            } else {
                Ok(TargetKind::Dir)
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(TargetKind::Missing),
        Err(err) => Err(format!("failed to inspect {}: {err}", dest.display())),
    }
}

fn read_file_bounded(path: &Path, max_bytes: usize) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|err| format!("unreadable ({err})"))?;
    let mut buf = Vec::new();
    file.take((max_bytes as u64) + 1)
        .read_to_end(&mut buf)
        .map_err(|err| format!("unreadable ({err})"))?;
    if buf.len() > max_bytes {
        return Err(format!("exceeds {max_bytes} byte file cap"));
    }
    Ok(buf)
}

#[cfg(test)]
pub(crate) static BUNDLE_LOADS: Mutex<Vec<(PathBuf, std::thread::ThreadId)>> =
    Mutex::new(Vec::new());

/// Loads and verifies a curated skill bundle from disk (`vendor_dir` + `manifest.json`).
///
/// Strictly fail-closed: returns `Err(errors)` if the manifest is missing/unreadable/corrupt,
/// has an unsupported version, exceeds the 6 MB total bundle cap, or if ANY skill fails license,
/// standalone `licenseFile`, `notice`, `local`, path, URL, duplicate, junk-component, symlink,
/// bounded file-cap, SHA-256, or `content_hash` validation. Only an explicitly valid
/// `version: 1, skills: []` manifest returns `Ok(vec![])`.
pub fn load_bundle_from_dir(
    vendor_dir: &Path,
    manifest_path: &Path,
) -> Result<Vec<BundledSkill>, Vec<String>> {
    #[cfg(test)]
    {
        BUNDLE_LOADS
            .lock()
            .unwrap()
            .push((vendor_dir.to_owned(), std::thread::current().id()));
    }
    let mut errors = Vec::new();
    match assert_not_symlink(vendor_dir) {
        Ok(Some(meta)) if meta.is_dir() => {}
        Ok(Some(_)) => {
            errors.push(format!(
                "vendor path is not a directory: {}",
                vendor_dir.display()
            ));
            return Err(errors);
        }
        Ok(None) => {
            errors.push(format!(
                "vendor directory missing: {}",
                vendor_dir.display()
            ));
            return Err(errors);
        }
        Err(err) => {
            errors.push(err);
            return Err(errors);
        }
    }
    match assert_not_symlink(manifest_path) {
        Ok(Some(meta)) if meta.is_file() => {}
        Ok(Some(_)) => {
            errors.push(format!(
                "manifest path is not a regular file: {}",
                manifest_path.display()
            ));
            return Err(errors);
        }
        Ok(None) => {
            errors.push(format!(
                "manifest file missing: {}",
                manifest_path.display()
            ));
            return Err(errors);
        }
        Err(err) => {
            errors.push(err);
            return Err(errors);
        }
    }

    let raw_bytes = match read_file_bounded(manifest_path, MAX_MANIFEST_BYTES) {
        Ok(bytes) => bytes,
        Err(err) => {
            errors.push(format!(
                "failed to read manifest {}: {err}",
                manifest_path.display()
            ));
            return Err(errors);
        }
    };
    let raw = match String::from_utf8(raw_bytes) {
        Ok(text) => text,
        Err(err) => {
            errors.push(format!(
                "manifest {} is not valid UTF-8: {err}",
                manifest_path.display()
            ));
            return Err(errors);
        }
    };
    if raw.trim().is_empty() {
        errors.push(format!("manifest {} is empty", manifest_path.display()));
        return Err(errors);
    }
    let parsed: Manifest = match serde_json::from_str(&raw) {
        Ok(m) => m,
        Err(err) => {
            errors.push(format!(
                "failed to parse manifest {}: {err}",
                manifest_path.display()
            ));
            return Err(errors);
        }
    };
    if parsed.version != Some(MANIFEST_VERSION) {
        errors.push(format!(
            "unsupported manifest version {:?} (expected {MANIFEST_VERSION})",
            parsed.version
        ));
        return Err(errors);
    }
    let Some(manifest_skills) = parsed.skills else {
        errors.push("manifest is missing required 'skills' array".to_string());
        return Err(errors);
    };

    let mut out = Vec::new();
    let mut seen_names_lower = HashSet::new();
    let mut total_bytes: usize = 0;

    for m in manifest_skills {
        if !valid_skill_name(&m.name) {
            errors.push(format!("invalid skill name in manifest: {}", m.name));
            continue;
        }
        if !seen_names_lower.insert(m.name.to_ascii_lowercase()) {
            errors.push(format!(
                "duplicate or case-colliding skill name in manifest: {}",
                m.name
            ));
            continue;
        }
        if !ALLOWED_LICENSES.contains(&m.license.as_str()) {
            errors.push(format!(
                "skill {} has disallowed license {}",
                m.name, m.license
            ));
            continue;
        }
        if !valid_license_file(&m.license_file) {
            errors.push(format!(
                "skill {} has invalid standalone licenseFile {}",
                m.name, m.license_file
            ));
            continue;
        }
        let mut notice_ok = true;
        let mut seen_notice = HashSet::new();
        for n in &m.notice {
            if !valid_rel_path(n)
                || has_junk_component(n)
                || n.eq_ignore_ascii_case("SKILL.md")
                || n.eq_ignore_ascii_case(&m.license_file)
                || !seen_notice.insert(n.to_ascii_lowercase())
            {
                errors.push(format!(
                    "skill {} has invalid or overlapping notice {}",
                    m.name, n
                ));
                notice_ok = false;
                break;
            }
        }
        if !notice_ok {
            continue;
        }

        if m.local || m.commit == "local" {
            if !m.local || m.repo != "hermes-cn" || m.commit != "local" {
                errors.push(format!(
                    "skill {} has inconsistent local metadata (local={}, repo={}, commit={})",
                    m.name, m.local, m.repo, m.commit
                ));
                continue;
            }
        } else {
            if !is_valid_hex(&m.commit, 40) {
                errors.push(format!(
                    "skill {} commit is not a valid 40-char SHA: {}",
                    m.name, m.commit
                ));
                continue;
            }
            let expected_url = expected_remote_url(&m.repo, &m.commit, &m.dir);
            if m.url != expected_url {
                errors.push(format!(
                    "skill {} url mismatch (got {}, expected {expected_url})",
                    m.name, m.url
                ));
                continue;
            }
        }

        let skill_dir = vendor_dir.join(&m.name);
        match assert_not_symlink(&skill_dir) {
            Ok(Some(meta)) if meta.is_dir() => {}
            Ok(_) => {
                errors.push(format!("skill {} directory missing or invalid", m.name));
                continue;
            }
            Err(err) => {
                errors.push(format!("skill {}: {err}", m.name));
                continue;
            }
        }

        let mut files = Vec::with_capacity(m.files.len());
        let mut seen_paths_lower = HashSet::new();
        let mut skill_ok = true;
        let mut has_skill_md = false;
        let mut has_license_file = false;

        for f in &m.files {
            if !valid_rel_path(&f.path) || has_junk_component(&f.path) {
                errors.push(format!(
                    "skill {} has invalid or junk file path {}",
                    m.name, f.path
                ));
                skill_ok = false;
                break;
            }
            if !seen_paths_lower.insert(f.path.to_ascii_lowercase()) {
                errors.push(format!(
                    "skill {} has duplicate or case-colliding file path {}",
                    m.name, f.path
                ));
                skill_ok = false;
                break;
            }
            if f.bytes > MAX_FILE_BYTES {
                errors.push(format!(
                    "skill {}/{}: declared size {} exceeds {MAX_FILE_BYTES}",
                    m.name, f.path, f.bytes
                ));
                skill_ok = false;
                break;
            }
            let remaining_budget = MAX_TOTAL_BYTES.saturating_sub(total_bytes);
            if f.bytes > remaining_budget {
                errors.push(format!(
                    "total curated bundle size would exceed limit {MAX_TOTAL_BYTES} at {}/{}",
                    m.name, f.path
                ));
                return Err(errors);
            }
            let abs = match assert_no_symlink_components(&skill_dir, &f.path) {
                Ok(p) => p,
                Err(err) => {
                    errors.push(format!("skill {}/{}: {err}", m.name, f.path));
                    skill_ok = false;
                    break;
                }
            };
            match std::fs::symlink_metadata(&abs) {
                Ok(meta) if !meta.file_type().is_symlink() && meta.is_file() => {}
                Ok(_) => {
                    errors.push(format!("skill {}/{}: not a regular file", m.name, f.path));
                    skill_ok = false;
                    break;
                }
                Err(err) => {
                    errors.push(format!("skill {}/{}: unreadable ({err})", m.name, f.path));
                    skill_ok = false;
                    break;
                }
            }
            let read_cap = MAX_FILE_BYTES.min(remaining_budget);
            let data = match read_file_bounded(&abs, read_cap) {
                Ok(bytes) => bytes,
                Err(err) => {
                    if read_cap < MAX_FILE_BYTES && err.contains("byte file cap") {
                        errors.push(format!(
                            "total curated bundle size exceeds limit {MAX_TOTAL_BYTES} while reading {}/{}",
                            m.name, f.path
                        ));
                        return Err(errors);
                    }
                    errors.push(format!("skill {}/{}: {err}", m.name, f.path));
                    skill_ok = false;
                    break;
                }
            };
            if data.len() != f.bytes {
                errors.push(format!(
                    "skill {}/{}: byte length mismatch ({} vs {})",
                    m.name,
                    f.path,
                    data.len(),
                    f.bytes
                ));
                skill_ok = false;
                break;
            }
            if sha256_hex(&data) != f.sha256 {
                errors.push(format!("skill {}/{}: sha256 mismatch", m.name, f.path));
                skill_ok = false;
                break;
            }
            total_bytes = total_bytes.saturating_add(data.len());
            if f.path == "SKILL.md" {
                has_skill_md = !data.is_empty();
            }
            if f.path == m.license_file {
                has_license_file = !data.is_empty();
            }
            files.push((f.path.clone(), data));
        }

        if !skill_ok {
            continue;
        }
        if !has_skill_md {
            errors.push(format!("skill {} is missing non-empty SKILL.md", m.name));
            continue;
        }
        if !has_license_file {
            errors.push(format!(
                "skill {} is missing non-empty license file {}",
                m.name, m.license_file
            ));
            continue;
        }
        for n in &m.notice {
            if !files.iter().any(|(p, b)| p == n && !b.is_empty()) {
                errors.push(format!(
                    "skill {} is missing non-empty notice file {n}",
                    m.name
                ));
                skill_ok = false;
            }
        }
        if !skill_ok {
            continue;
        }
        let actual = content_hash(files.iter().map(|(p, b)| (p.as_str(), b.as_slice())));
        if actual != m.hash {
            errors.push(format!(
                "skill {}: content_hash mismatch (computed {actual}, manifest {})",
                m.name, m.hash
            ));
            continue;
        }

        out.push(BundledSkill {
            name: m.name,
            repo: m.repo,
            commit: m.commit,
            dir: m.dir,
            category: m.category,
            url: m.url,
            license: m.license,
            license_file: m.license_file,
            hint: m.hint,
            hash: m.hash,
            files,
        });
    }

    if total_bytes > MAX_TOTAL_BYTES {
        errors.push(format!(
            "total curated bundle size {total_bytes} bytes exceeds limit {MAX_TOTAL_BYTES}"
        ));
    }

    if !errors.is_empty() {
        return Err(errors);
    }
    Ok(out)
}

enum DiskEntry {
    File { path: PathBuf, len: u64 },
    Oversized { len: u64 },
    SymlinkSentinel,
}

/// Computes the content fingerprint of an on-disk skill directory using bounded streaming reads.
///
/// Ignores `.hermes-bundled-skill.json`, OS junk files (only when regular files), and runtime
/// cache/dependency dirs (only when real directories). Symlinks are never followed and contribute
/// a unique sentinel entry so they count as user modification without escaping. Returns `None` on
/// unreadable/cloud-placeholder I/O errors or concurrent file size change so transient failures
/// never misclassify a managed skill as user-modified.
pub fn hash_dir(dir: &Path) -> Option<String> {
    let root_meta = std::fs::symlink_metadata(dir).ok()?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return None;
    }

    fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, DiskEntry)>) -> std::io::Result<()> {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path)?;
            let rel = path
                .strip_prefix(base)
                .map_err(|_| std::io::Error::other("path escaped skill root"))?
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");

            if meta.file_type().is_symlink() {
                out.push((format!("{rel}\0symlink"), DiskEntry::SymlinkSentinel));
                continue;
            }
            if meta.is_dir() {
                if JUNK_DIRS.contains(&name.as_str()) {
                    continue;
                }
                walk(&path, base, out)?;
            } else if meta.is_file() {
                if JUNK_FILES.contains(&name.as_str()) || rel == META_FILE {
                    continue;
                }
                let len = meta.len();
                if len > MAX_HASH_FILE_BYTES {
                    out.push((format!("{rel}\0oversized"), DiskEntry::Oversized { len }));
                } else {
                    out.push((rel, DiskEntry::File { path, len }));
                }
            } else {
                out.push((format!("{rel}\0special"), DiskEntry::SymlinkSentinel));
            }
        }
        Ok(())
    }

    let mut entries = Vec::new();
    walk(dir, dir, &mut entries).ok()?;
    entries.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; HASH_CHUNK_BYTES];
    for (rel, item) in entries {
        match item {
            DiskEntry::File { path, len } => {
                hasher.update(rel.as_bytes());
                hasher.update([0u8]);
                hasher.update(len.to_string().as_bytes());
                hasher.update([0u8]);
                let mut file = File::open(&path).ok()?;
                let mut remaining = len;
                while remaining > 0 {
                    let want = usize::try_from(remaining.min(buf.len() as u64)).ok()?;
                    let read_n = file.read(&mut buf[..want]).ok()?;
                    if read_n == 0 {
                        return None;
                    }
                    hasher.update(&buf[..read_n]);
                    remaining -= read_n as u64;
                }
                let mut extra = [0u8; 1];
                if file.read(&mut extra).ok()? != 0 {
                    return None;
                }
            }
            DiskEntry::Oversized { len } => {
                let tag = len.to_string();
                hasher.update(rel.as_bytes());
                hasher.update([0u8]);
                hasher.update(tag.len().to_string().as_bytes());
                hasher.update([0u8]);
                hasher.update(tag.as_bytes());
            }
            DiskEntry::SymlinkSentinel => {
                hasher.update(rel.as_bytes());
                hasher.update([0u8]);
                hasher.update(b"0");
                hasher.update([0u8]);
            }
        }
    }
    Some(format!("{:x}", hasher.finalize()))
}

/// Reads and strictly validates `<state_dir>/skills-bundled-ledger.json`.
///
/// ONLY `ErrorKind::NotFound` produces an empty ledger. Missing `skills` field (`{}`), unknown
/// keys (`{"skillz":{}}`), symlinks, corrupt JSON, invalid skill keys, unknown states, or managed
/// entries lacking a valid 64-hex SHA-256 hash return `Err` so the caller aborts fail-closed.
pub fn read_ledger(path: &Path) -> Result<Ledger, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(format!(
                    "ledger path {} is not a regular file",
                    path.display()
                ));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Ledger::default()),
        Err(err) => {
            return Err(format!(
                "failed to inspect ledger {}: {err}",
                path.display()
            ))
        }
    }

    let text = std::fs::read_to_string(path)
        .map_err(|err| format!("failed to read ledger {}: {err}", path.display()))?;
    let ledger: Ledger = serde_json::from_str(&text)
        .map_err(|err| format!("corrupt or invalid ledger {}: {err}", path.display()))?;

    let mut seen_lower = HashSet::new();
    for (name, entry) in &ledger.skills {
        if !valid_skill_name(name) {
            return Err(format!(
                "ledger {} contains invalid skill key '{name}'",
                path.display()
            ));
        }
        if !seen_lower.insert(name.to_ascii_lowercase()) {
            return Err(format!(
                "ledger {} contains case-colliding skill key '{name}'",
                path.display()
            ));
        }
        match entry.state.as_str() {
            "managed" => {
                if !is_valid_hex(&entry.hash, 64) {
                    return Err(format!(
                        "ledger {} managed entry '{name}' has invalid hash '{}'",
                        path.display(),
                        entry.hash
                    ));
                }
            }
            "deleted" | "removed" | "released" => {}
            other => {
                return Err(format!(
                    "ledger {} entry '{name}' has unknown state '{other}'",
                    path.display()
                ));
            }
        }
    }

    Ok(ledger)
}

fn write_file_atomic_exclusive(path: &Path, data: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("path {} has no parent directory", path.display()))?;
    assert_not_symlink(parent)?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("failed to create dir {}: {e}", parent.display()))?;
    assert_not_symlink(path)?;

    for _ in 0..8 {
        let tmp = parent.join(format!(".tmp-{}", next_unique_token()));
        match OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(mut file) => {
                let write_res = file.write_all(data).and_then(|()| file.sync_all());
                drop(file);
                if let Err(err) = write_res {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(format!(
                        "failed to write temp file {}: {err}",
                        tmp.display()
                    ));
                }
                if let Err(err) = std::fs::rename(&tmp, path) {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(format!(
                        "failed to commit atomic write {}: {err}",
                        path.display()
                    ));
                }
                return Ok(());
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(format!(
                    "failed to create temp file {}: {err}",
                    tmp.display()
                ));
            }
        }
    }
    Err(format!(
        "failed to allocate exclusive temp file for {}",
        path.display()
    ))
}

fn write_ledger(path: &Path, ledger: &Ledger) -> Result<(), String> {
    let text = serde_json::to_string_pretty(ledger).map_err(|e| e.to_string())?;
    write_file_atomic_exclusive(path, text.as_bytes())
}

fn create_unique_dir(parent: &Path, prefix: &str) -> Result<PathBuf, String> {
    assert_not_symlink(parent)?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("failed to create dir {}: {e}", parent.display()))?;
    for _ in 0..8 {
        let candidate = parent.join(format!("{prefix}-{}", next_unique_token()));
        match std::fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(format!(
                    "failed to create unique dir {}: {err}",
                    candidate.display()
                ));
            }
        }
    }
    Err(format!(
        "failed to allocate unique directory under {}",
        parent.display()
    ))
}

fn write_skill_file_safe(
    root: &Path,
    skill_name: &str,
    rel: &str,
    data: &[u8],
) -> Result<(), String> {
    if !valid_skill_name(skill_name) {
        return Err(format!("invalid skill name: {skill_name}"));
    }
    if !valid_rel_path(rel) && rel != META_FILE {
        return Err(format!("invalid relative file path: {rel}"));
    }
    assert_not_symlink(root)?;
    let skill_root = root.join(skill_name);
    assert_not_symlink(&skill_root)?;
    let target = assert_no_symlink_components(&skill_root, rel)?;
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create dir {}: {e}", parent.display()))?;
    }
    write_file_atomic_exclusive(&target, data)
}

fn meta_json(skill: &BundledSkill, now_ms: u64) -> String {
    let owner = skill.repo.split('/').next().unwrap_or("");
    serde_json::to_string_pretty(&serde_json::json!({
        "name": skill.name,
        "repo": skill.repo,
        "owner": owner,
        "commit": skill.commit,
        "dirPath": skill.dir,
        "category": skill.category,
        "url": skill.url,
        "license": skill.license,
        "licenseFile": skill.license_file,
        "source": "bundled",
        "catalogHint": skill.hint,
        "bundledHash": skill.hash,
        "installedAt": now_ms,
    }))
    .unwrap_or_default()
}

enum BundledMetaMatch {
    Matched,
    Foreign,
    IoError(String),
}

/// Checks whether `dest` carries valid `.hermes-bundled-skill.json` proving it was originally
/// installed by us for THIS exact `(expected_name, expected_repo)` and matches `disk_hash`.
///
/// Distinguishes transient I/O errors from genuine absence/mismatch so an unreadable metadata
/// file defers reconciliation rather than permanently marking a managed skill `released`.
fn check_bundled_meta_fields(
    dest: &Path,
    expected_name: &str,
    expected_repo: &str,
    disk_hash: &str,
) -> BundledMetaMatch {
    let meta_path = dest.join(META_FILE);
    let meta_stat = match std::fs::symlink_metadata(&meta_path) {
        Ok(st) => st,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return BundledMetaMatch::Foreign,
        Err(err) => {
            return BundledMetaMatch::IoError(format!(
                "failed to inspect {}: {err}",
                meta_path.display()
            ));
        }
    };
    if meta_stat.file_type().is_symlink() || !meta_stat.is_file() {
        return BundledMetaMatch::Foreign;
    }
    let raw = match std::fs::read_to_string(&meta_path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return BundledMetaMatch::Foreign,
        Err(err) => {
            return BundledMetaMatch::IoError(format!(
                "failed to read {}: {err}",
                meta_path.display()
            ));
        }
    };
    let Ok(meta) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return BundledMetaMatch::Foreign;
    };
    if meta.get("source").and_then(|v| v.as_str()) == Some("bundled")
        && meta.get("name").and_then(|v| v.as_str()) == Some(expected_name)
        && !expected_repo.is_empty()
        && meta.get("repo").and_then(|v| v.as_str()) == Some(expected_repo)
        && meta.get("bundledHash").and_then(|v| v.as_str()) == Some(disk_hash)
    {
        BundledMetaMatch::Matched
    } else {
        BundledMetaMatch::Foreign
    }
}

fn check_bundled_meta(dest: &Path, skill: &BundledSkill, disk_hash: &str) -> BundledMetaMatch {
    check_bundled_meta_fields(dest, &skill.name, &skill.repo, disk_hash)
}

fn refresh_meta_if_stale(
    skills_root: &Path,
    skill: &BundledSkill,
    now_ms: u64,
) -> Result<bool, String> {
    let path = skills_root.join(&skill.name).join(META_FILE);
    assert_not_symlink(&path)?;
    let old: Option<serde_json::Value> = match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).ok(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => {
            return Err(format!("failed to read {}: {err}", path.display()));
        }
    };
    let strip_ts = |v: &serde_json::Value| {
        let mut cloned = v.clone();
        if let Some(obj) = cloned.as_object_mut() {
            obj.remove("installedAt");
        }
        cloned
    };
    let fresh: serde_json::Value =
        serde_json::from_str(&meta_json(skill, now_ms)).unwrap_or_default();
    if old.as_ref().map(strip_ts) == Some(strip_ts(&fresh)) {
        return Ok(false);
    }
    let installed_at = old
        .as_ref()
        .and_then(|o| o.get("installedAt"))
        .and_then(|v| v.as_u64())
        .unwrap_or(now_ms);
    let body = meta_json(skill, installed_at);
    write_skill_file_safe(skills_root, &skill.name, META_FILE, body.as_bytes())?;
    Ok(true)
}

fn txn_root_for(skills_root: &Path, state_dir: &Path) -> PathBuf {
    skills_root.parent().unwrap_or(state_dir).join(TXN_ROOT_DIR)
}

struct PendingBackupCleanup {
    skill: String,
    expected_hash: String,
    payload_path: PathBuf,
    container_path: PathBuf,
}

enum BackupEntryKind {
    /// Empty or metadata-only unstarted/finished structured backup shell safe to remove.
    EmptyShell(PathBuf),
    Payload {
        kind: String,
        skill: String,
        expected_hash: String,
        new_hash: String,
        repo: String,
        reclaimed: bool,
        txn_token: Option<String>,
        is_legacy: bool,
        payload_path: PathBuf,
        container_path: PathBuf,
    },
}

/// Removes a structured backup container in strict crash-safe order:
/// 1) remove verified `payload/` (if present),
/// 2) remove `meta.json` / `.tmp-*` metadata files ONLY after `payload/` is gone,
/// 3) remove the now-empty container directory (non-recursive `remove_dir`).
///
/// Guarantees a mid-deletion failure can never erase `meta.json` while leaving an orphaned
/// `payload/` that would abort subsequent startups.
fn remove_structured_container_ordered(
    container_path: &Path,
    payload_path: &Path,
) -> Result<(), String> {
    if container_path == payload_path {
        std::fs::remove_dir_all(payload_path).map_err(|e| {
            format!(
                "failed to remove legacy backup {}: {e}",
                payload_path.display()
            )
        })?;
        return Ok(());
    }
    match std::fs::symlink_metadata(payload_path) {
        Ok(_) => {
            std::fs::remove_dir_all(payload_path).map_err(|e| {
                format!(
                    "failed to remove backup payload {}: {e}",
                    payload_path.display()
                )
            })?;
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(format!(
                "failed to inspect backup payload {}: {err}",
                payload_path.display()
            ));
        }
    }
    let rd = match std::fs::read_dir(container_path) {
        Ok(r) => r,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => {
            return Err(format!(
                "failed to inspect backup container {}: {err}",
                container_path.display()
            ));
        }
    };
    for item in rd {
        let entry = item.map_err(|e| {
            format!(
                "failed to list backup container {}: {e}",
                container_path.display()
            )
        })?;
        let fname = entry.file_name().to_string_lossy().into_owned();
        if fname == "meta.json" || fname.starts_with(".tmp-") {
            std::fs::remove_file(entry.path()).map_err(|e| {
                format!(
                    "failed to remove backup metadata {}: {e}",
                    entry.path().display()
                )
            })?;
        } else {
            return Err(format!(
                "refusing to delete unexpected entry {} inside backup container {}",
                fname,
                container_path.display()
            ));
        }
    }
    std::fs::remove_dir(container_path).map_err(|e| {
        format!(
            "failed to remove empty backup container {}: {e}",
            container_path.display()
        )
    })?;
    Ok(())
}

/// Parses an entry under `<txn_root>/backups/` by filename convention first so a legacy
/// `<skill>.old.<token>` directory containing its own `meta.json` is never misparsed as a
/// structured transaction container. Enforces non-empty 64-hex `expectedHash` on all structured
/// containers and rejects unexpected entries inside structured containers.
fn parse_backup_entry(entry_path: &Path) -> Result<BackupEntryKind, String> {
    assert_not_symlink(entry_path)?;
    let fname = entry_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .ok_or_else(|| format!("invalid backup path {}", entry_path.display()))?;

    // 1. Legacy `<skill_name>.old.<token>` (split from RIGHT so names like `demo.old` work).
    if let Some((skill_name, _token)) = fname.rsplit_once(".old.") {
        if !valid_skill_name(skill_name) || !entry_path.is_dir() {
            return Err(format!(
                "invalid legacy backup entry {}; preserving untouched",
                entry_path.display()
            ));
        }
        return Ok(BackupEntryKind::Payload {
            kind: "upgrade".to_string(),
            skill: skill_name.to_string(),
            expected_hash: String::new(),
            new_hash: String::new(),
            repo: String::new(),
            reclaimed: false,
            txn_token: None,
            is_legacy: true,
            payload_path: entry_path.to_path_buf(),
            container_path: entry_path.to_path_buf(),
        });
    }

    // 2. Structured `<backups_root>/{upgrade,retire}-<token>/`.
    let expected_kind = if fname.starts_with("upgrade-") {
        "upgrade"
    } else if fname.starts_with("retire-") {
        "retire"
    } else {
        return Err(format!(
            "unrecognized backup entry {}; preserving untouched",
            entry_path.display()
        ));
    };
    if !entry_path.is_dir() {
        return Err(format!(
            "backup entry {} is not a directory; preserving untouched",
            entry_path.display()
        ));
    }

    let mut child_names: Vec<String> = Vec::new();
    let rd = std::fs::read_dir(entry_path)
        .map_err(|e| format!("failed to read backup dir {}: {e}", entry_path.display()))?;
    for item in rd {
        let item = item
            .map_err(|e| format!("failed to inspect backup dir {}: {e}", entry_path.display()))?;
        child_names.push(item.file_name().to_string_lossy().into_owned());
    }

    // Crashed immediately after `create_dir` (or mid-temp write of `meta.json`) before moving `payload`.
    if child_names.is_empty() || child_names.iter().all(|n| n.starts_with(".tmp-")) {
        return Ok(BackupEntryKind::EmptyShell(entry_path.to_path_buf()));
    }

    // Structured container may contain ONLY `meta.json`, optional `payload`, and `.tmp-*` scratch.
    for name in &child_names {
        if name != "meta.json" && name != "payload" && !name.starts_with(".tmp-") {
            return Err(format!(
                "backup container {} contains unexpected entry '{}'; preserving untouched",
                entry_path.display(),
                name
            ));
        }
    }

    let meta_path = entry_path.join("meta.json");
    let payload_path = entry_path.join("payload");
    assert_not_symlink(&meta_path)?;
    let raw = std::fs::read_to_string(&meta_path)
        .map_err(|e| format!("failed to read backup meta {}: {e}", meta_path.display()))?;
    let parsed: BackupMeta = serde_json::from_str(&raw)
        .map_err(|e| format!("invalid backup meta {}: {e}", meta_path.display()))?;
    let dir_suffix = fname
        .strip_prefix(&format!("{expected_kind}-"))
        .unwrap_or("");
    let token_valid = match parsed.txn_token.as_deref() {
        None => true,
        Some(t) => t == dir_suffix,
    };
    if parsed.kind != expected_kind
        || !valid_skill_name(&parsed.skill)
        || !is_valid_hex(&parsed.expected_hash, 64)
        || !token_valid
    {
        return Err(format!(
            "invalid backup metadata in {} (kind/skill/expectedHash/txnToken); preserving untouched",
            entry_path.display()
        ));
    }

    // Metadata-only shell (crashed right before quarantine rename or right after payload moved away).
    if child_names
        .iter()
        .all(|n| n == "meta.json" || n.starts_with(".tmp-"))
    {
        return Ok(BackupEntryKind::EmptyShell(entry_path.to_path_buf()));
    }

    assert_not_symlink(&payload_path)?;
    if !payload_path.is_dir() {
        return Err(format!(
            "backup container {} missing payload directory; preserving untouched",
            entry_path.display()
        ));
    }

    Ok(BackupEntryKind::Payload {
        kind: parsed.kind,
        skill: parsed.skill,
        expected_hash: parsed.expected_hash,
        new_hash: parsed.new_hash,
        repo: parsed.repo,
        reclaimed: parsed.reclaimed,
        txn_token: parsed.txn_token,
        is_legacy: false,
        payload_path,
        container_path: entry_path.to_path_buf(),
    })
}

/// Safely disposes of an obsolete backup container.
///
/// Invariant: NEVER removes a backup payload unless `hash_dir(payload)` still equals a valid
/// 64-hex `expected_hash` at disposal time, and always removes `payload/` BEFORE `meta.json`
/// before removing the container directory. Any payload whose content differs or is unreadable
/// is preserved under `<state_dir>/.trash/<skill>-recovered-<ts>`.
fn dispose_backup_safely(
    cleanup: &PendingBackupCleanup,
    state_dir: &Path,
    now_ms: u64,
) -> Result<(), String> {
    match std::fs::symlink_metadata(&cleanup.payload_path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if cleanup.container_path != cleanup.payload_path {
                remove_structured_container_ordered(
                    &cleanup.container_path,
                    &cleanup.payload_path,
                )?;
            }
            Ok(())
        }
        Err(err) => Err(format!(
            "failed to inspect backup payload {}: {err}",
            cleanup.payload_path.display()
        )),
        Ok(meta) => {
            let matches_expected = !meta.file_type().is_symlink()
                && meta.is_dir()
                && is_valid_hex(&cleanup.expected_hash, 64)
                && hash_dir(&cleanup.payload_path).as_deref()
                    == Some(cleanup.expected_hash.as_str());
            if matches_expected {
                remove_structured_container_ordered(
                    &cleanup.container_path,
                    &cleanup.payload_path,
                )?;
                return Ok(());
            }

            // Payload differs from expected_hash (or hash unavailable) -> preserve in .trash!
            let candidate =
                pick_trash_destination(state_dir, &format!("{}-recovered", cleanup.skill), now_ms)?;
            preserve_payload_to_trash(&cleanup.payload_path, &candidate)?;
            log::warn!(
                "[bundled-skills-ledger] preserved modified backup payload for {} at {}",
                cleanup.skill,
                candidate.display()
            );
            if cleanup.container_path != cleanup.payload_path {
                remove_structured_container_ordered(
                    &cleanup.container_path,
                    &cleanup.payload_path,
                )?;
            }
            Ok(())
        }
    }
}

/// Exact streaming SHA-256 over EVERY regular file in a directory tree with NO 16 MiB shortcut
/// (constant 64 KiB buffer, O(1) memory). Used on EXDEV cross-device copy/preservation paths so
/// same-length late writes inside files larger than 16 MiB are always detected before deleting src.
fn exact_tree_hash(dir: &Path) -> Option<String> {
    let root_meta = std::fs::symlink_metadata(dir).ok()?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return None;
    }
    fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, PathBuf, u64)>) -> std::io::Result<()> {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path)?;
            if meta.file_type().is_symlink() {
                return Err(std::io::Error::other("symlink in exact tree hash"));
            }
            let rel = path
                .strip_prefix(base)
                .map_err(|_| std::io::Error::other("path escaped root"))?
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            if meta.is_dir() {
                walk(&path, base, out)?;
            } else if meta.is_file() {
                out.push((rel, path, meta.len()));
            } else {
                return Err(std::io::Error::other("special file in exact tree hash"));
            }
        }
        Ok(())
    }

    let mut entries = Vec::new();
    walk(dir, dir, &mut entries).ok()?;
    entries.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; HASH_CHUNK_BYTES];
    for (rel, path, len) in entries {
        hasher.update(rel.as_bytes());
        hasher.update([0u8]);
        hasher.update(len.to_string().as_bytes());
        hasher.update([0u8]);
        let mut file = File::open(&path).ok()?;
        let mut remaining = len;
        while remaining > 0 {
            let want = usize::try_from(remaining.min(buf.len() as u64)).ok()?;
            let read_n = file.read(&mut buf[..want]).ok()?;
            if read_n == 0 {
                return None;
            }
            hasher.update(&buf[..read_n]);
            remaining -= read_n as u64;
        }
        let mut extra = [0u8; 1];
        if file.read(&mut extra).ok()? != 0 {
            return None;
        }
    }
    Some(format!("{:x}", hasher.finalize()))
}

/// Cross-device copy-verify-recheck helper: copies `src` into `candidate` under `trash_root`,
/// verifies both optional skill `required_hash` and an exact full-byte streaming hash (`exact_tree_hash`,
/// with no 16 MiB cap) on destination AND on `src` immediately before deleting `src`.
fn copy_verify_and_remove_cross_device_with_hook<F: FnOnce()>(
    src: &Path,
    candidate: &Path,
    tmp_prefix: &str,
    required_hash: Option<&str>,
    before_final_recheck: F,
) -> Result<(), TrashMoveError> {
    let trash_root = candidate.parent().ok_or_else(|| {
        TrashMoveError::PreCommit(format!("invalid trash destination {}", candidate.display()))
    })?;
    verify_tree_has_no_special_or_symlinks(src).map_err(TrashMoveError::PreCommit)?;
    if let Some(req) = required_hash {
        if hash_dir(src).as_deref() != Some(req) {
            return Err(TrashMoveError::PreCommit(
                "source hash mismatch before cross-device copy".to_string(),
            ));
        }
    }
    let exact_src_hash = exact_tree_hash(src).ok_or_else(|| {
        TrashMoveError::PreCommit(format!(
            "source {} unreadable before cross-device copy",
            src.display()
        ))
    })?;
    let tmp_copy = create_unique_dir(trash_root, tmp_prefix).map_err(TrashMoveError::PreCommit)?;
    if let Err(copy_err) = copy_dir_regular_files(src, &tmp_copy) {
        let _ = std::fs::remove_dir_all(&tmp_copy);
        return Err(TrashMoveError::PreCommit(format!(
            "cross-device copy failed: {copy_err}"
        )));
    }
    if let Some(req) = required_hash {
        if hash_dir(&tmp_copy).as_deref() != Some(req) {
            let _ = std::fs::remove_dir_all(&tmp_copy);
            return Err(TrashMoveError::PreCommit(
                "cross-device copy skill hash verification mismatch".to_string(),
            ));
        }
    }
    if exact_tree_hash(&tmp_copy).as_deref() != Some(exact_src_hash.as_str()) {
        let _ = std::fs::remove_dir_all(&tmp_copy);
        return Err(TrashMoveError::PreCommit(
            "cross-device copy exact byte verification mismatch".to_string(),
        ));
    }
    if let Err(ren_err) = std::fs::rename(&tmp_copy, candidate) {
        let _ = std::fs::remove_dir_all(&tmp_copy);
        return Err(TrashMoveError::PreCommit(format!(
            "failed to finalize cross-device copy {}: {ren_err}",
            candidate.display()
        )));
    }
    before_final_recheck();
    // Re-hash EVERY byte of `src` IMMEDIATELY before deleting it so late writes (even same-length
    // edits inside files > 16 MiB) are never discarded.
    match exact_tree_hash(src) {
        Some(final_exact_hash) if final_exact_hash == exact_src_hash => {}
        Some(_) => {
            return Err(TrashMoveError::PostCommitCleanup(format!(
                "source {} changed after cross-device copy to {}; preserving source untouched",
                src.display(),
                candidate.display()
            )));
        }
        None => {
            return Err(TrashMoveError::PostCommitCleanup(format!(
                "source {} unreadable before post-copy delete (copied to {}); preserving source untouched",
                src.display(),
                candidate.display()
            )));
        }
    }
    std::fs::remove_dir_all(src).map_err(|e| {
        TrashMoveError::PostCommitCleanup(format!(
            "copied to {} but failed to remove source {}: {e}",
            candidate.display(),
            src.display()
        ))
    })?;
    Ok(())
}

fn copy_verify_and_remove_cross_device(
    src: &Path,
    candidate: &Path,
    tmp_prefix: &str,
    required_hash: Option<&str>,
) -> Result<(), TrashMoveError> {
    copy_verify_and_remove_cross_device_with_hook(src, candidate, tmp_prefix, required_hash, || {})
}

fn preserve_payload_to_trash(payload_path: &Path, candidate: &Path) -> Result<(), String> {
    match std::fs::rename(payload_path, candidate) {
        Ok(()) => Ok(()),
        Err(err) if is_cross_device_error(&err) => {
            copy_verify_and_remove_cross_device(payload_path, candidate, ".copy-recover", None)
                .map_err(|e| match e {
                    TrashMoveError::PreCommit(msg) | TrashMoveError::PostCommitCleanup(msg) => msg,
                })
        }
        Err(err) => Err(format!(
            "failed to preserve backup payload {} into {}: {err}",
            payload_path.display(),
            candidate.display()
        )),
    }
}

enum RecoveryOutcome {
    Ready(HashSet<String>),
    /// An unattributable recovery error occurred (we cannot safely determine which skills were
    /// affected), so the caller MUST abort this reconciliation round without classifying missing
    /// or retired skills.
    AbortRound,
}

enum TrashCheck {
    Present,
    Missing,
    Invalid,
}

/// Strictly pairs a retire intent with its linked backup container (NO single-sided empty-token
/// wildcard and NO explicit empty `""` token). Current-format pairs require matching `Some(token)`
/// equal to both filename suffixes (`retire-<token>.json` and `retire-<token>`). Legacy pairs
/// (where BOTH sides omitted `txnToken` -> `None`) match ONLY when both filename suffixes are
/// non-empty and identical.
fn retire_tokens_match_strict(
    intent_path: &Path,
    intent_token: Option<&str>,
    backup_container: &Path,
    backup_token: Option<&str>,
) -> bool {
    let intent_suffix = intent_path
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(|n| n.strip_prefix("retire-"))
        .and_then(|n| n.strip_suffix(".json"));
    let backup_suffix = backup_container
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(|n| n.strip_prefix("retire-"));

    match (intent_token, backup_token) {
        // Explicit legacy compatibility path: BOTH sides omitted `txnToken` and share exact suffix.
        (None, None) => {
            matches!((intent_suffix, backup_suffix), (Some(a), Some(b)) if !a.is_empty() && a == b)
        }
        // Current format: BOTH sides carry matching non-empty `txnToken` matching both filenames.
        (Some(a), Some(b)) => {
            !a.is_empty() && a == b && intent_suffix == Some(a) && backup_suffix == Some(b)
        }
        // Single-sided omission is NEVER allowed as a wildcard.
        (None, Some(_)) | (Some(_), None) => false,
    }
}

fn inspect_trash_target(trash_root: &Path, trash_target: &Path) -> Result<TrashCheck, String> {
    if trash_target.parent() != Some(trash_root) {
        return Ok(TrashCheck::Invalid);
    }
    match std::fs::symlink_metadata(trash_target) {
        Ok(meta) if !meta.file_type().is_symlink() && meta.is_dir() => Ok(TrashCheck::Present),
        Ok(_) => Ok(TrashCheck::Invalid),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(TrashCheck::Missing),
        Err(err) => Err(format!(
            "failed to inspect trash target {}: {err}",
            trash_target.display()
        )),
    }
}

/// Recovers interrupted retirement intents and interrupted upgrade/retire backups BEFORE
/// classifying any skills.
///
/// Guarantees:
/// - Never swallows directory/file/stat errors: unattributable errors return `AbortRound`;
///   skill-attributable errors add the skill to `unresolved` so it is never misclassified `deleted`.
/// - Never resurrects retired, deleted, released, or already-upgraded skills from stale backups.
/// - Never deletes a backup payload unless its hash still matches `expected_hash` (otherwise
///   preserves it in `.trash/<skill>-recovered-<ts>`).
#[allow(clippy::too_many_arguments)]
fn recover_pending_transactions(
    skills_root: &Path,
    state_dir: &Path,
    txn_root: &Path,
    now_ms: u64,
    ledger: &mut Ledger,
    report: &mut SeedReport,
    completed_retire_intents: &mut Vec<PathBuf>,
    completed_upgrade_backups: &mut Vec<PendingBackupCleanup>,
) -> RecoveryOutcome {
    let mut unresolved = HashSet::new();
    let mut handled_backups: HashSet<PathBuf> = HashSet::new();
    let trash_root = state_dir.join(TRASH_DIR);
    let backups_root = txn_root.join(BACKUPS_SUBDIR);

    // Phase 0: Clean unswapped `stage-*` directories left by crashes (always newly staged bundle
    // copies, never user data). Surface any read_dir error instead of swallowing.
    match assert_not_symlink(txn_root) {
        Ok(Some(meta)) if meta.is_dir() => {
            let rd = match std::fs::read_dir(txn_root) {
                Ok(r) => r,
                Err(err) => {
                    report.errors.push(format!(
                        "failed to inspect txn dir {}: {err}; aborting round",
                        txn_root.display()
                    ));
                    return RecoveryOutcome::AbortRound;
                }
            };
            for item in rd {
                let entry = match item {
                    Ok(e) => e,
                    Err(err) => {
                        report.errors.push(format!(
                            "failed to read txn dir entry under {}: {err}; aborting round",
                            txn_root.display()
                        ));
                        return RecoveryOutcome::AbortRound;
                    }
                };
                let p = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with("stage-") {
                    match assert_not_symlink(&p) {
                        Ok(Some(m)) if m.is_dir() => {
                            let _ = std::fs::remove_dir_all(&p);
                        }
                        Ok(_) => {}
                        Err(err) => {
                            report.errors.push(err);
                            return RecoveryOutcome::AbortRound;
                        }
                    }
                }
            }
        }
        Ok(Some(_)) => {
            report.errors.push(format!(
                "txn path {} is not a directory; aborting round",
                txn_root.display()
            ));
            return RecoveryOutcome::AbortRound;
        }
        Ok(None) => return RecoveryOutcome::Ready(unresolved),
        Err(err) => {
            report.errors.push(err);
            return RecoveryOutcome::AbortRound;
        }
    }

    // Phase 1: Reconcile durable retirement intents (`<txn_root>/intents/*.json`).
    let intents_root = txn_root.join(INTENTS_SUBDIR);
    match assert_not_symlink(&intents_root) {
        Ok(Some(meta)) if meta.is_dir() => {
            let rd = match std::fs::read_dir(&intents_root) {
                Ok(r) => r,
                Err(err) => {
                    report.errors.push(format!(
                        "failed to inspect retire intents {}: {err}; aborting round",
                        intents_root.display()
                    ));
                    return RecoveryOutcome::AbortRound;
                }
            };
            let mut intent_paths: Vec<PathBuf> = Vec::new();
            for item in rd {
                let entry = match item {
                    Ok(e) => e,
                    Err(err) => {
                        report.errors.push(format!(
                            "failed to read retire intent entry under {}: {err}; aborting round",
                            intents_root.display()
                        ));
                        return RecoveryOutcome::AbortRound;
                    }
                };
                let p = entry.path();
                if let Err(err) = assert_not_symlink(&p) {
                    report.errors.push(err);
                    return RecoveryOutcome::AbortRound;
                }
                if p.extension().and_then(|s| s.to_str()) == Some("json") {
                    intent_paths.push(p);
                }
            }
            intent_paths.sort();

            match assert_not_symlink(&trash_root) {
                Ok(Some(m)) if m.is_dir() => {}
                Ok(None) => {}
                Ok(Some(_)) => {
                    report.errors.push(format!(
                        "trash root {} is not a directory; aborting round",
                        trash_root.display()
                    ));
                    return RecoveryOutcome::AbortRound;
                }
                Err(err) => {
                    report.errors.push(format!("{err}; aborting round"));
                    return RecoveryOutcome::AbortRound;
                }
            }

            for intent_path in intent_paths {
                let raw = match std::fs::read_to_string(&intent_path) {
                    Ok(s) => s,
                    Err(err) => {
                        report.errors.push(format!(
                            "failed to read retire intent {}: {err}; aborting round",
                            intent_path.display()
                        ));
                        return RecoveryOutcome::AbortRound;
                    }
                };
                let intent_suffix = intent_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .and_then(|n| n.strip_prefix("retire-"))
                    .and_then(|n| n.strip_suffix(".json"));
                let intent: RetireIntent = match serde_json::from_str::<RetireIntent>(&raw) {
                    Ok(v)
                        if v.kind == "retire"
                            && valid_skill_name(&v.skill)
                            && is_valid_hex(&v.expected_hash, 64)
                            && match v.txn_token.as_deref() {
                                None => true,
                                Some(t) => intent_suffix == Some(t),
                            } =>
                    {
                        v
                    }
                    _ => {
                        report.errors.push(format!(
                            "invalid retire intent {}; aborting round",
                            intent_path.display()
                        ));
                        return RecoveryOutcome::AbortRound;
                    }
                };

                let dest = skills_root.join(&intent.skill);
                let dest_kind = match inspect_target(&dest) {
                    Ok(k) => k,
                    Err(err) => {
                        report.errors.push(format!("{}: {err}", intent.skill));
                        unresolved.insert(intent.skill);
                        continue;
                    }
                };
                let trash_target = PathBuf::from(&intent.trash_path);
                let trash_state = match inspect_trash_target(&trash_root, &trash_target) {
                    Ok(s) => s,
                    Err(err) => {
                        // Never swallow stat errors on trash_target: preserve intent & mark unresolved.
                        report.errors.push(format!("{}: {err}", intent.skill));
                        unresolved.insert(intent.skill);
                        continue;
                    }
                };
                let linked_backup = if intent.backup_dir.is_empty() {
                    None
                } else if !intent.backup_dir.contains('/')
                    && !intent.backup_dir.contains('\\')
                    && intent.backup_dir.starts_with("retire-")
                {
                    Some(backups_root.join(&intent.backup_dir))
                } else {
                    report.errors.push(format!(
                        "{}: retire intent has invalid backupDir '{}'; preserving intent",
                        intent.skill, intent.backup_dir
                    ));
                    unresolved.insert(intent.skill);
                    continue;
                };

                match (dest_kind, trash_state) {
                    (TargetKind::Missing, TrashCheck::Present) => {
                        // Verify trash copy is complete before finalizing retirement.
                        if hash_dir(&trash_target).as_deref() != Some(intent.expected_hash.as_str())
                        {
                            report.errors.push(format!(
                                "{}: trash target {} incomplete or modified; preserving retire intent",
                                intent.skill,
                                trash_target.display()
                            ));
                            unresolved.insert(intent.skill);
                            continue;
                        }

                        // If a linked quarantine container exists, parse and strictly verify it
                        // belongs to THIS exact `(retire, skill, expected_hash, txn_token)` before
                        // disposing it; propagate every symlink/IO/unexpected-entry error.
                        if let Some(ref backup_container) = linked_backup {
                            match assert_not_symlink(backup_container) {
                                Ok(None) => {}
                                Err(err) => {
                                    report.errors.push(format!("{}: {err}", intent.skill));
                                    unresolved.insert(intent.skill);
                                    continue;
                                }
                                Ok(Some(_)) => match parse_backup_entry(backup_container) {
                                    Ok(BackupEntryKind::EmptyShell(shell)) => {
                                        if let Err(err) = remove_structured_container_ordered(
                                            &shell,
                                            &shell.join("payload"),
                                        ) {
                                            report.errors.push(format!("{}: {err}", intent.skill));
                                            unresolved.insert(intent.skill);
                                            continue;
                                        }
                                        handled_backups.insert(backup_container.clone());
                                    }
                                    Ok(BackupEntryKind::Payload {
                                        kind,
                                        skill,
                                        expected_hash,
                                        txn_token,
                                        is_legacy,
                                        payload_path,
                                        container_path,
                                        ..
                                    }) => {
                                        let token_ok = retire_tokens_match_strict(
                                            &intent_path,
                                            intent.txn_token.as_deref(),
                                            backup_container,
                                            txn_token.as_deref(),
                                        );
                                        if is_legacy
                                            || kind != "retire"
                                            || skill != intent.skill
                                            || expected_hash != intent.expected_hash
                                            || !token_ok
                                        {
                                            report.errors.push(format!(
                                                "{}: linked backup {} metadata mismatch (kind={kind}, skill={skill}); refusing to touch backup",
                                                intent.skill,
                                                backup_container.display()
                                            ));
                                            unresolved.insert(intent.skill.clone());
                                            if valid_skill_name(&skill) {
                                                unresolved.insert(skill);
                                            }
                                            continue;
                                        }
                                        let cleanup = PendingBackupCleanup {
                                            skill: intent.skill.clone(),
                                            expected_hash: intent.expected_hash.clone(),
                                            payload_path,
                                            container_path,
                                        };
                                        if let Err(err) =
                                            dispose_backup_safely(&cleanup, state_dir, now_ms)
                                        {
                                            report.errors.push(format!("{}: {err}", intent.skill));
                                            unresolved.insert(intent.skill);
                                            continue;
                                        }
                                        handled_backups.insert(backup_container.clone());
                                    }
                                    Err(err) => {
                                        report.errors.push(format!("{}: {err}", intent.skill));
                                        unresolved.insert(intent.skill);
                                        continue;
                                    }
                                },
                            }
                        }

                        // Remove ledger entry ONLY if it still holds the exact retired managed hash
                        // (so a stale intent can never wipe out a newer re-installed version).
                        if ledger
                            .skills
                            .get(&intent.skill)
                            .is_some_and(|e| e.state == "managed" && e.hash == intent.expected_hash)
                        {
                            ledger.skills.remove(&intent.skill);
                            report.trashed.push(intent.skill.clone());
                            completed_retire_intents.push(intent_path);
                            // Defer any same-name reinstall to a subsequent round after ledger
                            // commit and reliable removal of `intent_path`.
                            unresolved.insert(intent.skill);
                        } else if let Err(err) = std::fs::remove_file(&intent_path) {
                            report.errors.push(format!(
                                "{}: failed to remove stale retire intent {}: {err}",
                                intent.skill,
                                intent_path.display()
                            ));
                            unresolved.insert(intent.skill);
                        }
                    }
                    (TargetKind::Dir | TargetKind::NonDir, _) => {
                        // Skill is present at `dest`; remove stale intent and surface any unlink error
                        // so re-install/classification never proceeds with an undeletable stale intent.
                        if let Err(err) = std::fs::remove_file(&intent_path) {
                            report.errors.push(format!(
                                "{}: failed to remove stale retire intent {}: {err}",
                                intent.skill,
                                intent_path.display()
                            ));
                            unresolved.insert(intent.skill);
                        }
                    }
                    (TargetKind::Missing, TrashCheck::Missing) => {
                        // Check if a verified linked quarantine payload exists AND its full
                        // content hash STILL equals `intent.expected_hash` (crashed BEFORE moving
                        // to .trash -> Phase 2 can safely restore it). If `.trash` was emptied AND
                        // quarantine is missing, partial, mismatched, or unreadable, preserve the
                        // intent and mark `unresolved` so nothing partial is restored and no false
                        // `deleted` tombstone is written.
                        let has_recoverable_quarantine = match linked_backup {
                            Some(ref backup_container) => {
                                match assert_not_symlink(backup_container) {
                                    Ok(Some(_)) => match parse_backup_entry(backup_container) {
                                        Ok(BackupEntryKind::Payload {
                                            kind,
                                            skill,
                                            expected_hash,
                                            txn_token,
                                            is_legacy,
                                            payload_path,
                                            ..
                                        }) => {
                                            let token_ok = retire_tokens_match_strict(
                                                &intent_path,
                                                intent.txn_token.as_deref(),
                                                backup_container,
                                                txn_token.as_deref(),
                                            );
                                            !is_legacy
                                                && kind == "retire"
                                                && skill == intent.skill
                                                && expected_hash == intent.expected_hash
                                                && token_ok
                                                && hash_dir(&payload_path).as_deref()
                                                    == Some(intent.expected_hash.as_str())
                                        }
                                        _ => false,
                                    },
                                    _ => false,
                                }
                            }
                            None => false,
                        };
                        if has_recoverable_quarantine {
                            if let Err(err) = std::fs::remove_file(&intent_path) {
                                report.errors.push(format!(
                                    "{}: failed to clear pre-trash retire intent {}: {err}",
                                    intent.skill,
                                    intent_path.display()
                                ));
                                unresolved.insert(intent.skill);
                            }
                        } else {
                            report.errors.push(format!(
                                "{}: retire intent {} has missing trash copy and no complete recoverable quarantine backup; preserving intent",
                                intent.skill,
                                intent_path.display()
                            ));
                            unresolved.insert(intent.skill);
                        }
                    }
                    (_, TrashCheck::Invalid) => {
                        report.errors.push(format!(
                            "{}: retire intent points to invalid trash path {}; preserving intent",
                            intent.skill, intent.trash_path
                        ));
                        unresolved.insert(intent.skill);
                    }
                }
            }
        }
        Ok(Some(_)) => {
            report.errors.push(format!(
                "retire intents path {} is not a directory; aborting round",
                intents_root.display()
            ));
            return RecoveryOutcome::AbortRound;
        }
        Ok(None) => {}
        Err(err) => {
            report.errors.push(err);
            return RecoveryOutcome::AbortRound;
        }
    }

    // Phase 2: Reconcile interrupted upgrade/retire backups (`<txn_root>/backups/*`).
    match assert_not_symlink(&backups_root) {
        Ok(Some(meta)) if meta.is_dir() => {}
        Ok(Some(_)) => {
            report.errors.push(format!(
                "backups path {} is not a directory; aborting round",
                backups_root.display()
            ));
            return RecoveryOutcome::AbortRound;
        }
        Ok(None) => return RecoveryOutcome::Ready(unresolved),
        Err(err) => {
            report.errors.push(err);
            return RecoveryOutcome::AbortRound;
        }
    }

    let entries = match std::fs::read_dir(&backups_root) {
        Ok(rd) => rd,
        Err(err) => {
            report.errors.push(format!(
                "failed to inspect upgrade backups {}: {err}; aborting round",
                backups_root.display()
            ));
            return RecoveryOutcome::AbortRound;
        }
    };

    let mut backups: Vec<BackupEntryKind> = Vec::new();
    for item in entries {
        let entry = match item {
            Ok(e) => e,
            Err(err) => {
                report.errors.push(format!(
                    "failed to read backup entry under {}: {err}; aborting round",
                    backups_root.display()
                ));
                return RecoveryOutcome::AbortRound;
            }
        };
        let p = entry.path();
        if handled_backups.contains(&p) {
            continue;
        }
        match parse_backup_entry(&p) {
            Ok(parsed) => backups.push(parsed),
            Err(err) => {
                // Unparseable/corrupt backup whose target skill cannot be determined -> abort round
                // so no missing/retired classification can write a false `deleted` tombstone.
                report.errors.push(format!("{err}; aborting round"));
                return RecoveryOutcome::AbortRound;
            }
        }
    }

    let mut payloads = Vec::new();
    for item in backups {
        match item {
            BackupEntryKind::EmptyShell(shell) => {
                if let Err(err) =
                    remove_structured_container_ordered(&shell, &shell.join("payload"))
                {
                    report.errors.push(format!(
                        "failed to clean empty backup shell {}: {err}",
                        shell.display()
                    ));
                }
            }
            BackupEntryKind::Payload {
                kind,
                skill,
                expected_hash,
                new_hash,
                repo,
                reclaimed,
                is_legacy,
                payload_path,
                container_path,
                ..
            } => {
                payloads.push((
                    kind,
                    skill,
                    expected_hash,
                    new_hash,
                    repo,
                    reclaimed,
                    is_legacy,
                    payload_path,
                    container_path,
                ));
            }
        }
    }
    payloads.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.8.cmp(&b.8)));

    for (
        kind,
        skill_name,
        expected_hash,
        new_hash,
        repo,
        reclaimed,
        is_legacy,
        payload_path,
        container_path,
    ) in payloads
    {
        if unresolved.contains(&skill_name) {
            continue;
        }
        let dest = skills_root.join(&skill_name);
        let cleanup = PendingBackupCleanup {
            skill: skill_name.clone(),
            expected_hash: expected_hash.clone(),
            payload_path: payload_path.clone(),
            container_path: container_path.clone(),
        };
        let ledger_entry = ledger.skills.get(&skill_name).cloned();

        match inspect_target(&dest) {
            Ok(TargetKind::Missing) => {
                // Only restore to `skills_root` when the backup provably matches the exact active
                // transaction version (no empty-hash wildcards):
                // - Legacy `<skill>.old.<token>`:
                //   * `None` (unreadable / transient I/O) on a managed skill -> keep backup in place,
                //     report error, and mark `unresolved` (NEVER move away and cause `deleted`!).
                //   * `Some(h)` matching `ledger.managed.hash` -> restore to `skills_root`.
                //   * Readable mismatch or non-managed ledger -> preserve in `.trash`, never restore.
                // - Structured container: `expected_hash` is verified 64-hex and MUST equal
                //   `ledger.managed.hash` (or be an unrecorded lost-ledger `reclaimed` upgrade).
                let may_restore = if is_legacy {
                    match &ledger_entry {
                        Some(e) if e.state == "managed" => match hash_dir(&payload_path) {
                            Some(h) if h == e.hash => true,
                            Some(_) => false,
                            None => {
                                report.errors.push(format!(
                                    "{skill_name}: legacy backup {} unreadable; preserving in place and deferring",
                                    payload_path.display()
                                ));
                                unresolved.insert(skill_name);
                                continue;
                            }
                        },
                        _ => false,
                    }
                } else {
                    match &ledger_entry {
                        Some(e) if e.state == "managed" => {
                            is_valid_hex(&expected_hash, 64) && e.hash == expected_hash
                        }
                        None if reclaimed => is_valid_hex(&expected_hash, 64),
                        _ => false,
                    }
                };
                if !may_restore {
                    if let Err(err) = dispose_backup_safely(&cleanup, state_dir, now_ms) {
                        report.errors.push(format!("{skill_name}: {err}"));
                        unresolved.insert(skill_name);
                    }
                    continue;
                }
                match std::fs::rename(&payload_path, &dest) {
                    Ok(()) => {
                        if container_path != payload_path {
                            let _ =
                                remove_structured_container_ordered(&container_path, &payload_path);
                        }
                        report.recovered.push(skill_name);
                    }
                    Err(err) => {
                        report.errors.push(format!(
                            "{skill_name}: failed to recover interrupted backup {}: {err}",
                            container_path.display()
                        ));
                        unresolved.insert(skill_name);
                    }
                }
            }
            Ok(TargetKind::Dir) => {
                let dest_hash = if dest.join("SKILL.md").is_file() {
                    hash_dir(&dest)
                } else {
                    None
                };

                // Case A: Ledger already committed this exact dest hash -> backup is obsolete;
                // dispose ONLY if payload still matches expected_hash (else preserve in .trash).
                if ledger_entry.as_ref().is_some_and(|e| {
                    e.state == "managed" && dest_hash.as_deref() == Some(e.hash.as_str())
                }) {
                    if let Err(err) = dispose_backup_safely(&cleanup, state_dir, now_ms) {
                        report.errors.push(format!("{skill_name}: {err}"));
                        unresolved.insert(skill_name);
                    }
                    continue;
                }

                // Case B: Upgrade swap placed `new_hash` into `dest` right before ledger commit
                // (covering both managed upgrades and lost-ledger reclaim upgrades).
                // Requires strict `expected_hash` match AND full `.hermes-bundled-skill.json`
                // provenance match (`source`/`name`/`repo`/`bundledHash`).
                // Prefer the new target `repo` recorded in `BackupMeta` (supports upstream repo
                // migrations), falling back to the ledger's previous `repo` when empty.
                let effective_repo = if !repo.is_empty() {
                    repo
                } else {
                    ledger_entry
                        .as_ref()
                        .map(|e| e.repo.clone())
                        .unwrap_or_default()
                };
                let eligible_for_finalize = !is_legacy
                    && kind == "upgrade"
                    && is_valid_hex(&expected_hash, 64)
                    && is_valid_hex(&new_hash, 64)
                    && dest_hash.as_deref() == Some(new_hash.as_str())
                    && match &ledger_entry {
                        Some(e) if e.state == "managed" => e.hash == expected_hash,
                        None if reclaimed => true,
                        _ => false,
                    };
                if eligible_for_finalize {
                    match check_bundled_meta_fields(&dest, &skill_name, &effective_repo, &new_hash)
                    {
                        BundledMetaMatch::Matched => {
                            ledger.skills.insert(
                                skill_name.clone(),
                                LedgerEntry {
                                    state: "managed".into(),
                                    hash: new_hash,
                                    repo: effective_repo,
                                },
                            );
                            completed_upgrade_backups.push(cleanup);
                            continue;
                        }
                        BundledMetaMatch::IoError(err) => {
                            report
                                .errors
                                .push(format!("{skill_name}: {err}; preserving backup"));
                            unresolved.insert(skill_name);
                            continue;
                        }
                        BundledMetaMatch::Foreign => {
                            report.errors.push(format!(
                                "{skill_name}: destination {} metadata does not prove bundled provenance for {}; preserving backup",
                                dest.display(),
                                container_path.display()
                            ));
                            unresolved.insert(skill_name);
                            continue;
                        }
                    }
                }

                // Case C: Ledger marks skill `deleted`, `removed`, `released`, or already retired ->
                // backup is superseded; safely dispose/preserve without touching `dest`.
                let superseded = matches!(
                    ledger_entry.as_ref().map(|e| e.state.as_str()),
                    Some("deleted" | "removed" | "released")
                ) || (ledger_entry.is_none() && !reclaimed);
                if superseded {
                    if let Err(err) = dispose_backup_safely(&cleanup, state_dir, now_ms) {
                        report.errors.push(format!("{skill_name}: {err}"));
                        unresolved.insert(skill_name);
                    }
                    continue;
                }

                // Otherwise `dest` does not match committed hash or `new_hash` -> preserve backup
                // untouched and keep skill unresolved so it is never overwritten or marked deleted.
                report.errors.push(format!(
                    "{skill_name}: destination {} differs from committed ledger beside backup {}; preserving backup",
                    dest.display(),
                    container_path.display()
                ));
                unresolved.insert(skill_name);
            }
            Ok(TargetKind::NonDir) => {
                report.errors.push(format!(
                    "{skill_name}: non-directory at {} beside backup {}; preserving backup",
                    dest.display(),
                    container_path.display()
                ));
                unresolved.insert(skill_name);
            }
            Err(err) => {
                report.errors.push(format!("{skill_name}: {err}"));
                unresolved.insert(skill_name);
            }
        }
    }

    RecoveryOutcome::Ready(unresolved)
}

enum UpgradeOutcome {
    Swapped {
        backup: Option<PendingBackupCleanup>,
    },
    UserModifiedLate,
}

/// Atomically installs a new skill (`replace = false`) or upgrades an existing skill (`replace = true`).
///
/// For upgrades, `dest` is first atomically quarantined into `<backups_root>/upgrade-<token>/payload`
/// and re-hashed while static against `expected_old_hash`. If a late user edit is detected after the
/// initial scan, `payload` is immediately restored to `dest` and `UpgradeOutcome::UserModifiedLate`
/// is returned so zero user edits are ever overwritten.
#[allow(clippy::too_many_arguments)]
fn install_atomic(
    skills_root: &Path,
    txn_root: &Path,
    backups_root: &Path,
    skill: &BundledSkill,
    now_ms: u64,
    replace: bool,
    expected_old_hash: Option<&str>,
    reclaimed: bool,
) -> Result<UpgradeOutcome, String> {
    if !valid_skill_name(&skill.name) {
        return Err(format!("invalid skill name: {}", skill.name));
    }
    assert_not_symlink(skills_root)?;
    assert_not_symlink(txn_root)?;
    let txn_stage_parent = create_unique_dir(txn_root, &format!("stage-{}", skill.name))?;
    let stage = txn_stage_parent.join(&skill.name);

    let write_res = (|| -> Result<(), String> {
        for (rel, bytes) in &skill.files {
            write_skill_file_safe(&txn_stage_parent, &skill.name, rel, bytes)?;
        }
        let meta = meta_json(skill, now_ms);
        write_skill_file_safe(&txn_stage_parent, &skill.name, META_FILE, meta.as_bytes())?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = std::fs::remove_dir_all(&txn_stage_parent);
        return Err(err);
    }

    let dest = skills_root.join(&skill.name);
    let mut deferred_backup: Option<PendingBackupCleanup> = None;
    if replace {
        assert_not_symlink(backups_root)?;
        let backup_container = create_unique_dir(backups_root, "upgrade")?;
        let backup_meta_path = backup_container.join("meta.json");
        let backup_payload = backup_container.join("payload");
        let expected_hash_str = expected_old_hash.unwrap_or_default().to_string();
        let upgrade_dir_name = backup_container
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let upgrade_token = upgrade_dir_name
            .strip_prefix("upgrade-")
            .unwrap_or(&upgrade_dir_name)
            .to_string();
        let backup_meta = BackupMeta {
            kind: "upgrade".to_string(),
            skill: skill.name.clone(),
            expected_hash: expected_hash_str.clone(),
            new_hash: skill.hash.clone(),
            repo: skill.repo.clone(),
            reclaimed,
            txn_token: Some(upgrade_token),
        };
        let meta_bytes = serde_json::to_vec_pretty(&backup_meta).map_err(|e| e.to_string())?;
        if let Err(err) = write_file_atomic_exclusive(&backup_meta_path, &meta_bytes) {
            let _ = std::fs::remove_dir_all(&backup_container);
            let _ = std::fs::remove_dir_all(&txn_stage_parent);
            return Err(err);
        }

        if let Err(err) = std::fs::rename(&dest, &backup_payload) {
            let _ = std::fs::remove_dir_all(&backup_container);
            let _ = std::fs::remove_dir_all(&txn_stage_parent);
            return Err(format!(
                "failed to quarantine previous copy {}: {err}",
                dest.display()
            ));
        }

        // Re-hash the static quarantined copy to catch any late user edits before replacing.
        if let Some(expected) = expected_old_hash {
            match hash_dir(&backup_payload) {
                Some(actual) if actual == expected => {}
                Some(_) => {
                    if let Err(restore_err) = std::fs::rename(&backup_payload, &dest) {
                        let _ = std::fs::remove_dir_all(&txn_stage_parent);
                        return Err(format!(
                            "late user edit detected in {} but restore failed: {restore_err}; backup preserved at {}",
                            skill.name,
                            backup_container.display()
                        ));
                    }
                    let _ = std::fs::remove_dir_all(&backup_container);
                    let _ = std::fs::remove_dir_all(&txn_stage_parent);
                    return Ok(UpgradeOutcome::UserModifiedLate);
                }
                None => {
                    let restore_res = std::fs::rename(&backup_payload, &dest);
                    let _ = std::fs::remove_dir_all(&txn_stage_parent);
                    if let Err(restore_err) = restore_res {
                        return Err(format!(
                            "{}: quarantined copy unreadable AND restore failed: {restore_err}; backup preserved at {}",
                            skill.name,
                            backup_container.display()
                        ));
                    }
                    let _ = std::fs::remove_dir_all(&backup_container);
                    return Err(format!(
                        "{}: quarantined copy unreadable during upgrade; restored previous copy",
                        skill.name
                    ));
                }
            }
        }

        if let Err(swap_err) = std::fs::rename(&stage, &dest) {
            if let Err(rollback_err) = std::fs::rename(&backup_payload, &dest) {
                let _ = std::fs::remove_dir_all(&txn_stage_parent);
                return Err(format!(
                    "failed to swap upgraded copy {}: {swap_err}; rollback ALSO failed: {rollback_err}; backup preserved at {}",
                    dest.display(),
                    backup_container.display()
                ));
            }
            let _ = std::fs::remove_dir_all(&backup_container);
            let _ = std::fs::remove_dir_all(&txn_stage_parent);
            return Err(format!(
                "failed to swap upgraded copy {}: {swap_err} (previous copy restored)",
                dest.display()
            ));
        }

        // Keep backup until caller commits the updated ledger on disk, then re-verify hash before removing.
        deferred_backup = Some(PendingBackupCleanup {
            skill: skill.name.clone(),
            expected_hash: expected_hash_str,
            payload_path: backup_payload,
            container_path: backup_container,
        });
    } else if let Err(err) = std::fs::rename(&stage, &dest) {
        let _ = std::fs::remove_dir_all(&txn_stage_parent);
        return Err(format!(
            "failed to place installed copy {}: {err}",
            dest.display()
        ));
    }

    let _ = std::fs::remove_dir_all(&txn_stage_parent);
    Ok(UpgradeOutcome::Swapped {
        backup: deferred_backup,
    })
}

fn is_cross_device_error(err: &std::io::Error) -> bool {
    if err.kind() == std::io::ErrorKind::CrossesDevices {
        return true;
    }
    #[cfg(unix)]
    {
        if err.raw_os_error() == Some(libc::EXDEV) {
            return true;
        }
    }
    #[cfg(windows)]
    {
        const ERROR_NOT_SAME_DEVICE: i32 = 17;
        if err.raw_os_error() == Some(ERROR_NOT_SAME_DEVICE) {
            return true;
        }
    }
    false
}

fn verify_tree_has_no_special_or_symlinks(dir: &Path) -> Result<(), String> {
    let root_meta = std::fs::symlink_metadata(dir)
        .map_err(|e| format!("failed to inspect {}: {e}", dir.display()))?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(format!(
            "refusing to copy non-directory/symlink {}",
            dir.display()
        ));
    }
    for entry in std::fs::read_dir(dir).map_err(|e| format!("read_dir {}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|e| format!("inspect {}: {e}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!("refusing to copy symlink {}", path.display()));
        }
        if meta.is_dir() {
            verify_tree_has_no_special_or_symlinks(&path)?;
        } else if !meta.is_file() {
            return Err(format!("refusing to copy special file {}", path.display()));
        }
    }
    Ok(())
}

fn copy_dir_regular_files(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let meta = std::fs::symlink_metadata(&from)?;
        if meta.file_type().is_symlink() {
            return Err(std::io::Error::other("symlink encountered during copy"));
        }
        let to = dst.join(entry.file_name());
        if meta.is_dir() {
            copy_dir_regular_files(&from, &to)?;
        } else if meta.is_file() {
            std::fs::copy(&from, &to)?;
        } else {
            return Err(std::io::Error::other(
                "special file encountered during copy",
            ));
        }
    }
    Ok(())
}

fn pick_trash_destination(state_dir: &Path, name: &str, now_ms: u64) -> Result<PathBuf, String> {
    assert_not_symlink(state_dir)?;
    let trash_root = state_dir.join(TRASH_DIR);
    assert_not_symlink(&trash_root)?;
    std::fs::create_dir_all(&trash_root)
        .map_err(|e| format!("failed to create trash dir {}: {e}", trash_root.display()))?;

    let mut candidate = trash_root.join(format!("{name}-{now_ms}"));
    let mut suffix = 1u32;
    while candidate.exists() {
        candidate = trash_root.join(format!("{name}-{now_ms}-{suffix}"));
        suffix += 1;
    }
    Ok(candidate)
}

#[derive(Debug)]
enum TrashMoveError {
    /// Failed before `candidate` was finalized in `.trash`; caller may safely restore quarantine.
    PreCommit(String),
    /// `candidate` was finalized in `.trash`, but removing quarantine failed; caller MUST keep
    /// the retire intent and MUST NOT restore quarantine back to `skills_root`.
    PostCommitCleanup(String),
}

/// Moves a static quarantined directory into `candidate` under `<state_dir>/.trash/`.
///
/// Copy-and-delete fallback runs ONLY on true cross-device errors (`EXDEV` / `ERROR_NOT_SAME_DEVICE`)
/// against the already-quarantined static copy after verifying no symlinks/special files, verifying
/// destination hash equality, and re-verifying source hash immediately before deleting source.
fn move_quarantined_to_trash(
    quarantined_payload: &Path,
    candidate: &Path,
    expected_hash: &str,
) -> Result<(), TrashMoveError> {
    match std::fs::rename(quarantined_payload, candidate) {
        Ok(()) => Ok(()),
        Err(err) if is_cross_device_error(&err) => copy_verify_and_remove_cross_device(
            quarantined_payload,
            candidate,
            ".copy-retire",
            Some(expected_hash),
        ),
        Err(err) => Err(TrashMoveError::PreCommit(format!(
            "failed to move retired copy to trash {}: {err}",
            candidate.display()
        ))),
    }
}

enum RetireOutcome {
    Trashed { intent_path: PathBuf },
    UserModifiedLate,
}

/// Quarantines a retired `managed` skill on the same volume, re-hashes the static copy against
/// `expected_hash` (restoring immediately if modified late), writes a durable intent record bound
/// to the backup container by shared transaction token, and moves the static copy into
/// `<state_dir>/.trash/<name>-<ts>`.
#[allow(clippy::too_many_arguments)]
fn retire_managed_atomic(
    dest: &Path,
    state_dir: &Path,
    txn_root: &Path,
    backups_root: &Path,
    name: &str,
    repo: &str,
    expected_hash: &str,
    now_ms: u64,
) -> Result<RetireOutcome, String> {
    assert_not_symlink(dest)?;
    // Validate & prepare BOTH trash destination and intents directory BEFORE quarantining `dest`.
    let candidate = pick_trash_destination(state_dir, name, now_ms)?;
    let intents_root = txn_root.join(INTENTS_SUBDIR);
    assert_not_symlink(&intents_root)?;
    std::fs::create_dir_all(&intents_root).map_err(|e| {
        format!(
            "failed to create intents dir {}: {e}",
            intents_root.display()
        )
    })?;

    let backup_container = create_unique_dir(backups_root, "retire")?;
    let backup_dir_name = backup_container
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let txn_token = backup_dir_name
        .strip_prefix("retire-")
        .unwrap_or(&backup_dir_name)
        .to_string();
    let backup_meta_path = backup_container.join("meta.json");
    let backup_payload = backup_container.join("payload");
    let backup_meta = BackupMeta {
        kind: "retire".to_string(),
        skill: name.to_string(),
        expected_hash: expected_hash.to_string(),
        new_hash: String::new(),
        repo: repo.to_string(),
        reclaimed: false,
        txn_token: Some(txn_token.clone()),
    };
    let meta_bytes = serde_json::to_vec_pretty(&backup_meta).map_err(|e| e.to_string())?;
    if let Err(err) = write_file_atomic_exclusive(&backup_meta_path, &meta_bytes) {
        let _ = remove_structured_container_ordered(&backup_container, &backup_payload);
        return Err(err);
    }

    if let Err(err) = std::fs::rename(dest, &backup_payload) {
        let _ = remove_structured_container_ordered(&backup_container, &backup_payload);
        return Err(format!("failed to quarantine retired {name}: {err}"));
    }

    // Re-hash the static quarantined copy to guard against late user edits before trashing.
    match hash_dir(&backup_payload) {
        Some(actual) if actual == expected_hash => {}
        Some(_) => {
            if let Err(restore_err) = std::fs::rename(&backup_payload, dest) {
                return Err(format!(
                    "late user edit detected in retired {name} but restore failed: {restore_err}; backup preserved at {}",
                    backup_container.display()
                ));
            }
            let _ = remove_structured_container_ordered(&backup_container, &backup_payload);
            return Ok(RetireOutcome::UserModifiedLate);
        }
        None => {
            if let Err(restore_err) = std::fs::rename(&backup_payload, dest) {
                return Err(format!(
                    "{name}: quarantined retired directory unreadable AND restore failed: {restore_err}; backup preserved at {}",
                    backup_container.display()
                ));
            }
            let _ = remove_structured_container_ordered(&backup_container, &backup_payload);
            return Err(format!(
                "{name}: quarantined retired directory unreadable; restored original"
            ));
        }
    }

    // Persist durable retirement intent bound to `backup_dir_name` + `txn_token` BEFORE moving into .trash.
    let intent_path = intents_root.join(format!("retire-{txn_token}.json"));
    let intent = RetireIntent {
        kind: "retire".to_string(),
        skill: name.to_string(),
        expected_hash: expected_hash.to_string(),
        trash_path: candidate.to_string_lossy().into_owned(),
        backup_dir: backup_dir_name,
        txn_token: Some(txn_token),
    };
    let intent_bytes = serde_json::to_vec_pretty(&intent).map_err(|e| e.to_string())?;
    if let Err(err) = write_file_atomic_exclusive(&intent_path, &intent_bytes) {
        if let Err(restore_err) = std::fs::rename(&backup_payload, dest) {
            return Err(format!(
                "{name}: failed to persist retire intent ({err}) AND restore failed ({restore_err}); backup preserved at {}",
                backup_container.display()
            ));
        }
        let _ = remove_structured_container_ordered(&backup_container, &backup_payload);
        return Err(err);
    }

    match move_quarantined_to_trash(&backup_payload, &candidate, expected_hash) {
        Ok(()) => {
            let _ = remove_structured_container_ordered(&backup_container, &backup_payload);
            Ok(RetireOutcome::Trashed { intent_path })
        }
        Err(TrashMoveError::PreCommit(err)) => {
            let _ = std::fs::remove_file(&intent_path);
            if let Err(restore_err) = std::fs::rename(&backup_payload, dest) {
                return Err(format!(
                    "{name}: {err}; rollback ALSO failed ({restore_err}); backup preserved at {}",
                    backup_container.display()
                ));
            }
            let _ = remove_structured_container_ordered(&backup_container, &backup_payload);
            Err(err)
        }
        Err(TrashMoveError::PostCommitCleanup(err)) => {
            // Trash copy is already committed; keep `intent_path` and `backup_container` so next
            // boot's Phase 1 completes cleanup and ledger removal without rolling back a partial tree.
            Err(err)
        }
    }
}

struct StateLockGuard {
    _in_process: std::sync::MutexGuard<'static, ()>,
    file: File,
}

impl Drop for StateLockGuard {
    fn drop(&mut self) {
        let _ = FileExt::unlock(&self.file);
    }
}

static STATE_LOCKS: LazyLock<Mutex<HashMap<PathBuf, &'static Mutex<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(test)]
pub(crate) static LOCK_ATTEMPTS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
#[cfg(test)]
pub(crate) static LOCK_ATTEMPTED: std::sync::Condvar = std::sync::Condvar::new();

fn acquire_state_lock(state_dir: &Path) -> Result<StateLockGuard, String> {
    assert_not_symlink(state_dir)?;
    let key = canonical_root_key(state_dir);
    let in_proc_mutex: &'static Mutex<()> = {
        let mut map = STATE_LOCKS
            .lock()
            .map_err(|_| "state lock table poisoned".to_string())?;
        map.entry(key)
            .or_insert_with(|| Box::leak(Box::new(Mutex::new(()))))
    };
    let guard = in_proc_mutex
        .lock()
        .map_err(|_| "in-process state lock poisoned".to_string())?;

    let lock_path = state_dir.join(LOCK_FILE);
    assert_not_symlink(&lock_path)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|e| format!("failed to open lock file {}: {e}", lock_path.display()))?;
    #[cfg(test)]
    {
        LOCK_ATTEMPTS.lock().unwrap().push(state_dir.to_owned());
        LOCK_ATTEMPTED.notify_all();
    }
    file.lock_exclusive().map_err(|e| {
        format!(
            "failed to acquire exclusive lock {}: {e}",
            lock_path.display()
        )
    })?;

    Ok(StateLockGuard {
        _in_process: guard,
        file,
    })
}

/// Reconciles `bundle` into `skills_root` using the 6-state ledger under `state_dir`.
///
/// Acquires both an in-process mutex and a cross-process `fs2` exclusive file lock on
/// `<state_dir>/.skills-bundled.lock` covering recovery, reconciliation, and ledger persistence.
pub fn seed_at(
    skills_root: &Path,
    state_dir: &Path,
    bundle: &[BundledSkill],
    now_ms: u64,
) -> SeedReport {
    if let Err(err) = std::fs::create_dir_all(state_dir) {
        return SeedReport {
            errors: vec![format!(
                "failed to create state dir {}: {err}",
                state_dir.display()
            )],
            ..Default::default()
        };
    }
    seed_existing_at(skills_root, state_dir, bundle, now_ms, |_| true)
}

fn seed_existing_at(
    skills_root: &Path,
    state_dir: &Path,
    bundle: &[BundledSkill],
    now_ms: u64,
    eligible: impl Fn(&Path) -> bool,
) -> SeedReport {
    let mut report = SeedReport::default();

    let _lock = match acquire_state_lock(state_dir) {
        Ok(g) => g,
        Err(err) => {
            report.errors.push(err);
            return report;
        }
    };

    // Bundle validation and the file lock can both take time. Never resurrect a
    // profile that was deleted or opted out while this worker was waiting.
    if !eligible(state_dir) {
        report.errors.push(format!(
            "profile is no longer eligible: {}",
            state_dir.display()
        ));
        return report;
    }
    if let Err(err) = assert_not_symlink(skills_root) {
        report.errors.push(err);
        return report;
    }
    if let Err(err) = std::fs::create_dir(skills_root) {
        if err.kind() != std::io::ErrorKind::AlreadyExists
            || !matches!(inspect_target(skills_root), Ok(TargetKind::Dir))
        {
            report.errors.push(format!(
                "failed to create skills root {}: {err}",
                skills_root.display()
            ));
            return report;
        }
    }

    let mut bundle_names_lower = HashSet::new();
    for skill in bundle {
        if !valid_skill_name(&skill.name) {
            report.errors.push(format!(
                "bundle contains invalid skill name '{}'",
                skill.name
            ));
            return report;
        }
        if !bundle_names_lower.insert(skill.name.to_ascii_lowercase()) {
            report.errors.push(format!(
                "bundle contains duplicate or case-colliding skill name '{}'",
                skill.name
            ));
            return report;
        }
    }

    let ledger_path = state_dir.join(LEDGER_FILE);
    let mut ledger = match read_ledger(&ledger_path) {
        Ok(l) => l,
        Err(err) => {
            report
                .errors
                .push(format!("{err}; skipping reconciliation round"));
            return report;
        }
    };
    let before = serde_json::to_string(&ledger).unwrap_or_default();

    let txn_root = txn_root_for(skills_root, state_dir);
    let backups_root = txn_root.join(BACKUPS_SUBDIR);
    if let Err(err) = assert_not_symlink(&txn_root) {
        report.errors.push(err);
        return report;
    }
    if let Err(err) = assert_not_symlink(&backups_root) {
        report.errors.push(err);
        return report;
    }

    // Recover interrupted retire intents & interrupted upgrade backups BEFORE classification.
    let mut completed_retire_intents: Vec<PathBuf> = Vec::new();
    let mut completed_upgrade_backups: Vec<PendingBackupCleanup> = Vec::new();
    let unresolved = match recover_pending_transactions(
        skills_root,
        state_dir,
        &txn_root,
        now_ms,
        &mut ledger,
        &mut report,
        &mut completed_retire_intents,
        &mut completed_upgrade_backups,
    ) {
        RecoveryOutcome::Ready(set) => set,
        RecoveryOutcome::AbortRound => {
            // Persist any recovery-phase ledger updates only if needed, then abort before running
            // any missing/retirement classification so unattributable errors never create tombstones.
            let ledger_changed = serde_json::to_string(&ledger).unwrap_or_default() != before;
            if ledger_changed {
                if let Err(err) = write_ledger(&ledger_path, &ledger) {
                    report.errors.push(err);
                } else {
                    for intent_path in completed_retire_intents {
                        if let Err(err) = std::fs::remove_file(&intent_path) {
                            if err.kind() != std::io::ErrorKind::NotFound {
                                report.errors.push(format!(
                                    "failed to remove completed retire intent {}: {err}",
                                    intent_path.display()
                                ));
                            }
                        }
                    }
                    for cleanup in completed_upgrade_backups {
                        if let Err(err) = dispose_backup_safely(&cleanup, state_dir, now_ms) {
                            report.errors.push(err);
                        }
                    }
                }
            }
            return report;
        }
    };

    for skill in bundle {
        if unresolved.contains(&skill.name) {
            continue;
        }
        let dest = skills_root.join(&skill.name);
        let target = match inspect_target(&dest) {
            Ok(kind) => kind,
            Err(err) => {
                report
                    .errors
                    .push(format!("{}: {err}; leaving untouched", skill.name));
                continue;
            }
        };
        let entry = ledger.skills.get(&skill.name).cloned();
        let make_managed = |hash: &str| LedgerEntry {
            state: "managed".into(),
            hash: hash.to_string(),
            repo: skill.repo.clone(),
        };

        match entry.as_ref().map(|e| e.state.as_str()) {
            // State 1: Never installed and target path does not exist -> install atomically.
            None if target == TargetKind::Missing => {
                match install_atomic(
                    skills_root,
                    &txn_root,
                    &backups_root,
                    skill,
                    now_ms,
                    false,
                    None,
                    false,
                ) {
                    Ok(_) => {
                        ledger
                            .skills
                            .insert(skill.name.clone(), make_managed(&skill.hash));
                        report.installed.push(skill.name.clone());
                    }
                    Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                }
            }
            None if target == TargetKind::NonDir => {
                ledger.skills.insert(
                    skill.name.clone(),
                    LedgerEntry {
                        state: "released".into(),
                        hash: String::new(),
                        repo: skill.repo.clone(),
                    },
                );
                report.kept_user_copy.push(skill.name.clone());
            }
            // Existing directory with no ledger entry:
            // - Reclaim ONLY when `.hermes-bundled-skill.json` proves exact `(source, name, repo, hash)`.
            // - Transient I/O error reading metadata defers without marking `released`.
            // - Otherwise State 5: foreign same-named directory -> leave untouched & mark released.
            None => match hash_dir(&dest) {
                None => report.errors.push(format!(
                    "{}: unreadable directory {}; leaving untouched",
                    skill.name,
                    dest.display()
                )),
                Some(disk) => match check_bundled_meta(&dest, skill, &disk) {
                    BundledMetaMatch::Matched => {
                        if disk == skill.hash {
                            ledger
                                .skills
                                .insert(skill.name.clone(), make_managed(&skill.hash));
                            report.reclaimed.push(skill.name.clone());
                            match refresh_meta_if_stale(skills_root, skill, now_ms) {
                                Ok(true) => report.meta_refreshed.push(skill.name.clone()),
                                Ok(false) => {}
                                Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                            }
                        } else {
                            match install_atomic(
                                skills_root,
                                &txn_root,
                                &backups_root,
                                skill,
                                now_ms,
                                true,
                                Some(&disk),
                                true,
                            ) {
                                Ok(UpgradeOutcome::Swapped { backup }) => {
                                    if let Some(b) = backup {
                                        completed_upgrade_backups.push(b);
                                    }
                                    ledger
                                        .skills
                                        .insert(skill.name.clone(), make_managed(&skill.hash));
                                    report.reclaimed.push(skill.name.clone());
                                    report.updated.push(skill.name.clone());
                                }
                                Ok(UpgradeOutcome::UserModifiedLate) => {
                                    ledger.skills.insert(
                                        skill.name.clone(),
                                        LedgerEntry {
                                            state: "released".into(),
                                            hash: String::new(),
                                            repo: skill.repo.clone(),
                                        },
                                    );
                                    report.kept_user_copy.push(skill.name.clone());
                                }
                                Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                            }
                        }
                    }
                    BundledMetaMatch::IoError(err) => {
                        report.errors.push(format!(
                            "{}: {err}; deferring reclaim without releasing",
                            skill.name
                        ));
                    }
                    BundledMetaMatch::Foreign => {
                        ledger.skills.insert(
                            skill.name.clone(),
                            LedgerEntry {
                                state: "released".into(),
                                hash: String::new(),
                                repo: skill.repo.clone(),
                            },
                        );
                        report.kept_user_copy.push(skill.name.clone());
                    }
                },
            },
            Some("managed") => {
                let installed_hash = entry.map(|e| e.hash).unwrap_or_default();
                match target {
                    // State 3: Directory disappeared -> record one-way `deleted` tombstone.
                    TargetKind::Missing => {
                        ledger.skills.insert(
                            skill.name.clone(),
                            LedgerEntry {
                                state: "deleted".into(),
                                hash: String::new(),
                                repo: skill.repo.clone(),
                            },
                        );
                        report.kept_deleted.push(skill.name.clone());
                    }
                    TargetKind::NonDir => {
                        ledger.skills.insert(
                            skill.name.clone(),
                            LedgerEntry {
                                state: "released".into(),
                                hash: String::new(),
                                repo: skill.repo.clone(),
                            },
                        );
                        report.kept_user_copy.push(skill.name.clone());
                    }
                    TargetKind::Dir => {
                        let Some(disk) = hash_dir(&dest) else {
                            report.errors.push(format!(
                                "{}: unreadable directory {}; leaving untouched",
                                skill.name,
                                dest.display()
                            ));
                            continue;
                        };
                        if disk == skill.hash {
                            ledger
                                .skills
                                .insert(skill.name.clone(), make_managed(&skill.hash));
                            match refresh_meta_if_stale(skills_root, skill, now_ms) {
                                Ok(true) => report.meta_refreshed.push(skill.name.clone()),
                                Ok(false) => {}
                                Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                            }
                        } else if disk == installed_hash {
                            // State 2: Untouched copy + newer bundle -> quarantine-rehash atomic upgrade.
                            match install_atomic(
                                skills_root,
                                &txn_root,
                                &backups_root,
                                skill,
                                now_ms,
                                true,
                                Some(&installed_hash),
                                false,
                            ) {
                                Ok(UpgradeOutcome::Swapped { backup }) => {
                                    if let Some(b) = backup {
                                        completed_upgrade_backups.push(b);
                                    }
                                    ledger
                                        .skills
                                        .insert(skill.name.clone(), make_managed(&skill.hash));
                                    report.updated.push(skill.name.clone());
                                }
                                Ok(UpgradeOutcome::UserModifiedLate) => {
                                    ledger.skills.insert(
                                        skill.name.clone(),
                                        LedgerEntry {
                                            state: "released".into(),
                                            hash: String::new(),
                                            repo: skill.repo.clone(),
                                        },
                                    );
                                    report.kept_user_copy.push(skill.name.clone());
                                }
                                Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                            }
                        } else {
                            // State 4: User modified content -> permanently release.
                            ledger.skills.insert(
                                skill.name.clone(),
                                LedgerEntry {
                                    state: "released".into(),
                                    hash: String::new(),
                                    repo: skill.repo.clone(),
                                },
                            );
                            report.kept_user_copy.push(skill.name.clone());
                        }
                    }
                }
            }
            Some("deleted" | "removed") => {
                if entry.as_ref().map(|e| e.state.as_str()) == Some("removed") {
                    ledger.skills.insert(
                        skill.name.clone(),
                        LedgerEntry {
                            state: "deleted".into(),
                            hash: String::new(),
                            repo: skill.repo.clone(),
                        },
                    );
                }
                report.kept_deleted.push(skill.name.clone());
            }
            _ => {
                report.kept_user_copy.push(skill.name.clone());
            }
        }
    }

    // State 6: Skills retired from the bundle.
    let current_names: HashSet<&str> = bundle.iter().map(|s| s.name.as_str()).collect();
    let retired_managed: Vec<(String, LedgerEntry)> = ledger
        .skills
        .iter()
        .filter(|(name, e)| {
            !current_names.contains(name.as_str())
                && e.state == "managed"
                && !unresolved.contains(name.as_str())
        })
        .map(|(n, e)| (n.clone(), e.clone()))
        .collect();

    for (name, entry) in retired_managed {
        let dest = skills_root.join(&name);
        match inspect_target(&dest) {
            Err(err) => {
                report
                    .errors
                    .push(format!("{name}: {err}; deferring retirement"));
            }
            Ok(TargetKind::Missing) => {
                ledger.skills.insert(
                    name.clone(),
                    LedgerEntry {
                        state: "deleted".into(),
                        hash: String::new(),
                        repo: entry.repo,
                    },
                );
                report.kept_deleted.push(name);
            }
            Ok(TargetKind::NonDir) => {
                ledger.skills.insert(
                    name.clone(),
                    LedgerEntry {
                        state: "released".into(),
                        hash: String::new(),
                        repo: entry.repo,
                    },
                );
                report.kept_user_copy.push(name);
            }
            Ok(TargetKind::Dir) => match hash_dir(&dest) {
                None => {
                    report.errors.push(format!(
                        "{name}: unreadable retired directory {}; leaving untouched",
                        dest.display()
                    ));
                }
                Some(disk) if disk == entry.hash => {
                    match retire_managed_atomic(
                        &dest,
                        state_dir,
                        &txn_root,
                        &backups_root,
                        &name,
                        &entry.repo,
                        &entry.hash,
                        now_ms,
                    ) {
                        Ok(RetireOutcome::Trashed { intent_path }) => {
                            report.trashed.push(name.clone());
                            ledger.skills.remove(&name);
                            completed_retire_intents.push(intent_path);
                        }
                        Ok(RetireOutcome::UserModifiedLate) => {
                            ledger.skills.insert(
                                name.clone(),
                                LedgerEntry {
                                    state: "released".into(),
                                    hash: String::new(),
                                    repo: entry.repo,
                                },
                            );
                            report.kept_user_copy.push(name);
                        }
                        Err(err) => report.errors.push(format!("{name}: {err}")),
                    }
                }
                Some(_) => {
                    ledger.skills.insert(
                        name.clone(),
                        LedgerEntry {
                            state: "released".into(),
                            hash: String::new(),
                            repo: entry.repo,
                        },
                    );
                    report.kept_user_copy.push(name);
                }
            },
        }
    }

    let ledger_changed = serde_json::to_string(&ledger).unwrap_or_default() != before;
    let mut ledger_commit_ok = true;
    if ledger_changed {
        if let Err(err) = write_ledger(&ledger_path, &ledger) {
            report.errors.push(err);
            ledger_commit_ok = false;
        }
    }
    // Remove retirement intents & safely dispose upgrade backups ONLY after ledger commits cleanly.
    if ledger_commit_ok {
        for intent_path in completed_retire_intents {
            if let Err(err) = std::fs::remove_file(&intent_path) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    report.errors.push(format!(
                        "failed to remove completed retire intent {}: {err}",
                        intent_path.display()
                    ));
                }
            }
        }
        for cleanup in completed_upgrade_backups {
            if let Err(err) = dispose_backup_safely(&cleanup, state_dir, now_ms) {
                log::warn!(
                    "[bundled-skills-ledger] failed to dispose committed backup {}: {err}",
                    cleanup.container_path.display()
                );
                report.errors.push(err);
            }
        }
    }
    report
}

#[derive(Default)]
struct RootSeedState {
    seeded: bool,
    failure: Option<SeedFailure>,
}

// A broken ledger must not cause a full bundle verification on every switch.
// Never defer a different source, a repaired ledger or a newly published home.
struct SeedFailure {
    at: Instant,
    vendor: PathBuf,
    manifest: PathBuf,
    manifest_stamp: Option<(SystemTime, u64)>,
    ledger_stamp: Option<(SystemTime, u64)>,
}

fn file_stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

impl RootSeedState {
    fn is_current(&self, home: &Path) -> bool {
        self.seeded && std::fs::symlink_metadata(home.join(LEDGER_FILE)).is_ok_and(|m| m.is_file())
    }
}

static ROOT_LOCKS: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<RootSeedState>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn canonical_root_key(path: &Path) -> PathBuf {
    let mut tail = Vec::new();
    let mut cur = path.to_path_buf();
    loop {
        if let Ok(canon) = std::fs::canonicalize(&cur) {
            let mut out = canon;
            for seg in tail.into_iter().rev() {
                out.push(seg);
            }
            return out;
        }
        let Some(name) = cur.file_name().map(std::ffi::OsStr::to_os_string) else {
            return path.to_path_buf();
        };
        tail.push(name);
        if !cur.pop() {
            return path.to_path_buf();
        }
    }
}

fn lock_for_root(skills_root: &Path) -> Option<Arc<Mutex<RootSeedState>>> {
    let key = canonical_root_key(skills_root);
    let mut map = ROOT_LOCKS.lock().ok()?;
    Some(map.entry(key).or_default().clone())
}

/// Detach the old generation without waiting for a worker holding the file
/// lock. A late completion can only update the detached Arc. The state-dir
/// lock still serializes all on-disk work across generations.
pub(crate) fn invalidate_seeded_root(skills_root: &Path) {
    let key = canonical_root_key(skills_root);
    if let Ok(mut map) = ROOT_LOCKS.lock() {
        map.remove(&key);
    }
}

/// Only a hint for command dispatch. Never wait for another seed to finish.
pub(crate) fn is_seeded_and_ledger_present(home: &Path) -> bool {
    let key = canonical_root_key(&home.join("skills"));
    let root = ROOT_LOCKS
        .lock()
        .ok()
        .and_then(|map| map.get(&key).cloned());
    root.is_some_and(|lock| lock.try_lock().is_ok_and(|state| state.is_current(home)))
}

/// The packaged manifest sits beside the skill directories. The profile type
/// comes from the caller, since the runtime root can itself be named profiles.
pub fn ensure_seeded_from_dir(
    profile_home: &Path,
    curated_source_dir: &Path,
    is_named: bool,
) -> Option<SeedReport> {
    SeedBatch::new(curated_source_dir).seed_profile(profile_home, is_named, || true)
}

/// Explicit paths for a standalone root (un-staged vendor tree and test fixtures).
/// Desktop profile scans use `SeedBatch::seed_profile` with an explicit role.
pub fn ensure_seeded_from_paths(
    skills_root: &Path,
    state_dir: &Path,
    vendor_dir: &Path,
    manifest_path: &Path,
) -> Option<SeedReport> {
    let batch = SeedBatch {
        vendor_dir,
        manifest_path: manifest_path.to_owned(),
        bundle: OnceCell::new(),
    };
    batch.ensure(skills_root, state_dir, |home| {
        crate::profile_name::can_seed_curated_skills(home, false)
    })
}

/// One scan owns one lazy validation result, including validation failures.
/// No eligible, uncached profile means no bundle read at all.
pub(crate) struct SeedBatch<'a> {
    vendor_dir: &'a Path,
    manifest_path: PathBuf,
    bundle: OnceCell<Result<Vec<BundledSkill>, Vec<String>>>,
}

impl<'a> SeedBatch<'a> {
    pub(crate) fn new(source: &'a Path) -> Self {
        Self {
            vendor_dir: source,
            manifest_path: source.join("manifest.json"),
            bundle: OnceCell::new(),
        }
    }

    pub(crate) fn seed_profile(
        &self,
        home: &Path,
        is_named: bool,
        managed: impl Fn() -> bool,
    ) -> Option<SeedReport> {
        self.ensure(&home.join("skills"), home, |path| {
            managed() && crate::profile_name::can_seed_curated_skills(path, is_named)
        })
    }

    fn ensure(
        &self,
        skills_root: &Path,
        state_dir: &Path,
        eligible: impl Fn(&Path) -> bool,
    ) -> Option<SeedReport> {
        if !eligible(state_dir) {
            return None;
        }
        let root_lock = lock_for_root(skills_root)?;
        let mut state = root_lock.lock().ok()?;
        if state.is_current(state_dir) {
            return None;
        }
        state.seeded = false;
        let ledger_path = state_dir.join(LEDGER_FILE);
        if state.failure.as_ref().is_some_and(|failure| {
            failure.at.elapsed() < Duration::from_secs(15)
                && failure.vendor == self.vendor_dir
                && failure.manifest == self.manifest_path
                && failure.ledger_stamp == file_stamp(&ledger_path)
                && failure.manifest_stamp == file_stamp(&self.manifest_path)
        }) {
            return None;
        }
        let failure = || SeedFailure {
            at: Instant::now(),
            vendor: self.vendor_dir.to_owned(),
            manifest: self.manifest_path.clone(),
            manifest_stamp: file_stamp(&self.manifest_path),
            ledger_stamp: file_stamp(&ledger_path),
        };
        state.failure = None;
        let bundle = match self
            .bundle
            .get_or_init(|| load_bundle_from_dir(self.vendor_dir, &self.manifest_path))
        {
            Ok(b) => b,
            Err(errors) => {
                state.failure = Some(failure());
                log::warn!(
                    "[bundled-skills-ledger] invalid manifest {}: {errors:?}",
                    self.manifest_path.display()
                );
                return Some(SeedReport {
                    errors: errors.clone(),
                    ..SeedReport::default()
                });
            }
        };

        // The mode or profile can change while we verify the bundle. Check
        // before opening the lock file, and again after acquiring the lock.
        if !eligible(state_dir) {
            return None;
        }
        let report = reconcile_verified(skills_root, state_dir, bundle, &eligible);
        if report.errors.is_empty() {
            state.seeded = true;
        } else if eligible(state_dir) {
            state.failure = Some(failure());
        }
        Some(report)
    }
}

fn reconcile_verified(
    skills_root: &Path,
    state_dir: &Path,
    bundle: &[BundledSkill],
    eligible: impl Fn(&Path) -> bool,
) -> SeedReport {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let reconcile = |now| seed_existing_at(skills_root, state_dir, bundle, now, &eligible);
    let mut report = reconcile(now_ms);

    // If Phase 1 finalized an interrupted retirement for a skill that has since returned in
    // `bundle`, it was intentionally deferred for that first round until the ledger and intent
    // file cleared. Run one immediate convergence round so re-install finishes in this process.
    let needs_reconverge = report.errors.is_empty()
        && report
            .trashed
            .iter()
            .any(|name| bundle.iter().any(|s| s.name == *name));
    if needs_reconverge {
        let follow_up = reconcile(now_ms.saturating_add(1));
        report.installed.extend(follow_up.installed);
        report.updated.extend(follow_up.updated);
        report.trashed.extend(follow_up.trashed);
        report.recovered.extend(follow_up.recovered);
        report.kept_deleted.extend(follow_up.kept_deleted);
        report.kept_user_copy.extend(follow_up.kept_user_copy);
        report.meta_refreshed.extend(follow_up.meta_refreshed);
        report.reclaimed.extend(follow_up.reclaimed);
        report.errors.extend(follow_up.errors);
    }

    if !report.installed.is_empty()
        || !report.updated.is_empty()
        || !report.trashed.is_empty()
        || !report.recovered.is_empty()
        || !report.reclaimed.is_empty()
        || !report.errors.is_empty()
    {
        log::info!(
            "[bundled-skills-ledger] installed={:?} updated={:?} trashed={:?} recovered={:?} reclaimed={:?} errors={:?}",
            report.installed,
            report.updated,
            report.trashed,
            report.recovered,
            report.reclaimed,
            report.errors
        );
    }
    report
}

#[cfg(test)]
mod r5_internal_tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn r5_p1_7_cross_device_helper_rechecks_source_hash_before_deleting_source() {
        let tmp = TempDir::new().unwrap();
        let src = tmp.path().join("quarantine-src");
        let trash_root = tmp.path().join(".trash");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::create_dir_all(&trash_root).unwrap();
        std::fs::write(src.join("SKILL.md"), "v1").unwrap();
        std::fs::write(src.join("LICENSE"), "MIT").unwrap();
        let h_v1 = hash_dir(&src).unwrap();

        // Happy path: source matches required_hash -> copied, verified, source removed.
        let cand_ok = trash_root.join("ok-1");
        copy_verify_and_remove_cross_device(&src, &cand_ok, ".copy-test", Some(&h_v1)).unwrap();
        assert!(cand_ok.join("SKILL.md").is_file());
        assert!(!src.exists());

        // Preservation path with `required_hash = None`: computes source hash, verifies destination,
        // re-checks source hash, and removes source only when both readable and equal.
        let src2 = tmp.path().join("quarantine-src2");
        std::fs::create_dir_all(&src2).unwrap();
        std::fs::write(src2.join("SKILL.md"), "edited").unwrap();
        std::fs::write(src2.join("LICENSE"), "MIT").unwrap();
        let cand_ok2 = trash_root.join("ok-2");
        copy_verify_and_remove_cross_device(&src2, &cand_ok2, ".copy-test", None).unwrap();
        assert_eq!(
            std::fs::read_to_string(cand_ok2.join("SKILL.md")).unwrap(),
            "edited"
        );
        assert!(!src2.exists());

        // Mismatch path: wrong required_hash rejects before finalizing candidate and keeps source intact.
        let src3 = tmp.path().join("quarantine-src3");
        std::fs::create_dir_all(&src3).unwrap();
        std::fs::write(src3.join("SKILL.md"), "modified-late").unwrap();
        let cand_bad = trash_root.join("bad-3");
        let err = copy_verify_and_remove_cross_device(&src3, &cand_bad, ".copy-test", Some(&h_v1));
        assert!(err.is_err());
        // Post-copy late-edit path: if source changes AFTER copy to trash and BEFORE delete,
        // `PostCommitCleanup` is returned and source is NOT deleted!
        let src4 = tmp.path().join("quarantine-src4");
        std::fs::create_dir_all(&src4).unwrap();
        std::fs::write(src4.join("SKILL.md"), "before-late-edit").unwrap();
        std::fs::write(src4.join("LICENSE"), "MIT").unwrap();
        let cand_late = trash_root.join("late-4");
        let late_res = copy_verify_and_remove_cross_device_with_hook(
            &src4,
            &cand_late,
            ".copy-test",
            None,
            || {
                std::fs::write(src4.join("SKILL.md"), "flushed-after-copy").unwrap();
            },
        );
        assert!(matches!(
            late_res,
            Err(TrashMoveError::PostCommitCleanup(_))
        ));
        assert!(cand_late.join("SKILL.md").is_file());
        assert_eq!(
            std::fs::read_to_string(src4.join("SKILL.md")).unwrap(),
            "flushed-after-copy",
            "source modified after EXDEV copy must never be deleted"
        );

        // R6 P1 #5: >16 MiB file with a SAME-LENGTH 1-byte late edit after copy MUST be caught
        // by full-byte `exact_tree_hash` (no 16 MiB shortcut) and source MUST NOT be deleted!
        let src_big = tmp.path().join("quarantine-big");
        std::fs::create_dir_all(&src_big).unwrap();
        let big_len = 17 * 1024 * 1024usize;
        let big_path = src_big.join("large.bin");
        std::fs::write(&big_path, vec![b'A'; big_len]).unwrap();
        let cand_big = trash_root.join("big-5");
        let big_res = copy_verify_and_remove_cross_device_with_hook(
            &src_big,
            &cand_big,
            ".copy-test",
            None,
            || {
                // Flip 1 byte in place preserving exact 17 MiB file size!
                use std::io::{Seek, SeekFrom};
                let mut f = OpenOptions::new().write(true).open(&big_path).unwrap();
                f.seek(SeekFrom::Start(16 * 1024 * 1024 + 123)).unwrap();
                f.write_all(b"Z").unwrap();
                f.sync_all().unwrap();
            },
        );
        assert!(matches!(big_res, Err(TrashMoveError::PostCommitCleanup(_))));
        assert!(
            big_path.is_file(),
            "modified >16 MiB source must not be deleted"
        );
        assert_eq!(std::fs::metadata(&big_path).unwrap().len(), big_len as u64);
    }

    #[test]
    fn r5_p2_2_ordered_container_removal_refuses_unexpected_entries_and_cleans_payload_first() {
        let tmp = TempDir::new().unwrap();
        let container = tmp.path().join("upgrade-1");
        let payload = container.join("payload");
        std::fs::create_dir_all(&payload).unwrap();
        std::fs::write(payload.join("SKILL.md"), "v1").unwrap();
        std::fs::write(container.join("meta.json"), "{}").unwrap();
        std::fs::write(container.join("stray.txt"), "keep me").unwrap();

        // Removes payload first, refuses to delete unexpected `stray.txt` or container!
        let err = remove_structured_container_ordered(&container, &payload);
        assert!(err.is_err());
        assert!(!payload.exists());
        assert!(container.join("stray.txt").is_file());

        // Once stray file is gone, ordered removal removes meta.json and empty container cleanly.
        std::fs::remove_file(container.join("stray.txt")).unwrap();
        remove_structured_container_ordered(&container, &payload).unwrap();
        assert!(!container.exists());
    }
}
