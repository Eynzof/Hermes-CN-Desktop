//! Standalone 6-state hash-ledger reconciliation engine for bundled curated skills.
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
//! Crash & failure invariants:
//! - `load_bundle_from_dir` is strictly fail-closed (`Result<Vec<BundledSkill>, Vec<String>>`):
//!   any corrupt manifest, disallowed license, invalid path, or hash mismatch aborts loading
//!   before `seed_at` runs so existing managed skills are never retired by a broken manifest.
//! - `read_ledger` treats only `ErrorKind::NotFound` as a fresh install; corrupt JSON, invalid
//!   keys/states, missing managed hashes, or symlinks abort the reconciliation round.
//! - Atomic upgrades keep per-transaction staging and `.old` backups on the same volume as
//!   `skills_root` (in a sibling hidden directory outside `skills_root` so Core never scans it),
//!   and `seed_at` recovers any orphaned `.old` backup before classifying skills.
//! - Retired skills preserve `deleted` tombstones and `released` protection records in the ledger.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Supported `manifest.json` schema version.
pub const MANIFEST_VERSION: u32 = 1;
/// Per-skill provenance metadata written inside each installed bundled skill directory.
pub const META_FILE: &str = ".hermes-bundled-skill.json";
/// External reconciliation ledger stored in `state_dir` (e.g. `$HERMES_HOME`).
pub const LEDGER_FILE: &str = "skills-bundled-ledger.json";
/// Safe retirement directory under `state_dir` (`<state_dir>/.trash/<name>-<ts>`).
pub const TRASH_DIR: &str = ".trash";
/// Hidden transaction root placed beside `skills_root` (same volume, outside Core skill scans).
pub const TXN_ROOT_DIR: &str = ".skills-bundled-txn";
const BACKUPS_SUBDIR: &str = "backups";
const MAX_FILE_BYTES: usize = 300_000;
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
pub struct Ledger {
    #[serde(default)]
    pub skills: BTreeMap<String, LedgerEntry>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntry {
    /// `"managed"` | `"deleted"` | `"released"`
    pub state: String,
    /// Last installed content fingerprint (required valid 64-hex SHA-256 for `"managed"`).
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub repo: String,
}

#[derive(Default, Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedReport {
    pub installed: Vec<String>,
    pub updated: Vec<String>,
    /// Retired untouched skills moved into `<state_dir>/.trash/<name>-<ts>`.
    pub trashed: Vec<String>,
    /// Orphaned `.old` upgrade backups recovered before classification.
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
/// no Windows reserved device name, not `.hermes-bundled-skill.json`).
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
    if name.eq_ignore_ascii_case(META_FILE) || is_windows_reserved_segment(name) {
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

#[cfg(windows)]
fn is_symlink_or_reparse(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    meta.file_type().is_symlink() || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
}

#[cfg(not(windows))]
fn is_symlink_or_reparse(meta: &std::fs::Metadata) -> bool {
    meta.file_type().is_symlink()
}

fn assert_not_symlink(path: &Path) -> Result<Option<std::fs::Metadata>, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if is_symlink_or_reparse(&meta) {
                return Err(format!(
                    "refusing to use symlink/reparse path {}",
                    path.display()
                ));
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
            if is_symlink_or_reparse(&meta) || !meta.is_dir() {
                Ok(TargetKind::NonDir)
            } else {
                Ok(TargetKind::Dir)
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(TargetKind::Missing),
        Err(err) => Err(format!("failed to inspect {}: {err}", dest.display())),
    }
}

/// Loads and verifies a curated skill bundle from disk (`vendor_dir` + `manifest.json`).
///
/// Strictly fail-closed: returns `Err(errors)` if the manifest is missing/unreadable/corrupt,
/// has an unsupported version, or if ANY skill fails license, path, URL, duplicate, symlink,
/// SHA-256, or `content_hash` validation. Only an explicitly valid `version: 1, skills: []`
/// manifest returns `Ok(vec![])`.
pub fn load_bundle_from_dir(
    vendor_dir: &Path,
    manifest_path: &Path,
) -> Result<Vec<BundledSkill>, Vec<String>> {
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

    let raw = match std::fs::read_to_string(manifest_path) {
        Ok(text) => text,
        Err(err) => {
            errors.push(format!(
                "failed to read manifest {}: {err}",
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
        if !valid_rel_path(&m.license_file) || m.license_file.contains('/') {
            errors.push(format!(
                "skill {} has invalid licenseFile {}",
                m.name, m.license_file
            ));
            continue;
        }
        if m.local || m.commit == "local" {
            if !m.local || m.repo != "hermes-cn" || m.commit != "local" {
                errors.push(format!(
                    "skill {} has inconsistent local metadata (repo={}, commit={})",
                    m.name, m.repo, m.commit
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
            if !valid_rel_path(&f.path) {
                errors.push(format!("skill {} has invalid file path {}", m.name, f.path));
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
            let abs = match assert_no_symlink_components(&skill_dir, &f.path) {
                Ok(p) => p,
                Err(err) => {
                    errors.push(format!("skill {}/{}: {err}", m.name, f.path));
                    skill_ok = false;
                    break;
                }
            };
            match std::fs::symlink_metadata(&abs) {
                Ok(meta) if !is_symlink_or_reparse(&meta) && meta.is_file() => {}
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
            let data = match std::fs::read(&abs) {
                Ok(bytes) => bytes,
                Err(err) => {
                    errors.push(format!("skill {}/{}: unreadable ({err})", m.name, f.path));
                    skill_ok = false;
                    break;
                }
            };
            if data.len() > MAX_FILE_BYTES || data.len() != f.bytes {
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
            if f.path == "SKILL.md" {
                has_skill_md = true;
            }
            if f.path == m.license_file {
                has_license_file = true;
            }
            files.push((f.path.clone(), data));
        }

        if !skill_ok {
            continue;
        }
        if !has_skill_md {
            errors.push(format!("skill {} is missing SKILL.md", m.name));
            continue;
        }
        if !has_license_file {
            errors.push(format!(
                "skill {} is missing license file {}",
                m.name, m.license_file
            ));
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
/// cache/dependency dirs (only when real directories). Symlinks/reparse points are never followed
/// and contribute a unique sentinel entry so they count as user modification without escaping.
/// Files larger than `MAX_HASH_FILE_BYTES` hash via a deterministic sentinel instead of loading
/// into RAM (preventing OOM on large user files while still proving modification). Returns `None`
/// on I/O errors or concurrent file truncation/growth so unreadable trees are never misclassified.
pub fn hash_dir(dir: &Path) -> Option<String> {
    let root_meta = std::fs::symlink_metadata(dir).ok()?;
    if is_symlink_or_reparse(&root_meta) || !root_meta.is_dir() {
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

            if is_symlink_or_reparse(&meta) {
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
                let mut file = std::fs::File::open(&path).ok()?;
                let mut remaining = len;
                while remaining > 0 {
                    let want = usize::try_from(remaining.min(buf.len() as u64)).ok()?;
                    let read_n = file.read(&mut buf[..want]).ok()?;
                    if read_n == 0 {
                        // File shrank while reading -> treat as unreadable rather than modified.
                        return None;
                    }
                    hasher.update(&buf[..read_n]);
                    remaining -= read_n as u64;
                }
                // Check for unexpected growth while reading.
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
/// ONLY `ErrorKind::NotFound` produces an empty ledger. Any I/O error, symlink, corrupt JSON,
/// invalid skill key, unknown state, or managed entry lacking a valid SHA-256 hash returns `Err`
/// so the caller aborts instead of resetting user tombstones/protections.
pub fn read_ledger(path: &Path) -> Result<Ledger, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if is_symlink_or_reparse(&meta) || !meta.is_file() {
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
        .map_err(|err| format!("corrupt ledger {}: {err}", path.display()))?;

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

/// Returns `true` ONLY when `dest` carries valid `.hermes-bundled-skill.json` proving it was
/// originally installed by us for THIS exact `(name, repo)` and matches `disk_hash`.
fn untouched_bundled_meta(dest: &Path, skill: &BundledSkill, disk_hash: &str) -> bool {
    let meta_path = dest.join(META_FILE);
    let Ok(meta_stat) = std::fs::symlink_metadata(&meta_path) else {
        return false;
    };
    if is_symlink_or_reparse(&meta_stat) || !meta_stat.is_file() {
        return false;
    }
    let Ok(raw) = std::fs::read_to_string(&meta_path) else {
        return false;
    };
    let Ok(meta) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    meta.get("source").and_then(|v| v.as_str()) == Some("bundled")
        && meta.get("name").and_then(|v| v.as_str()) == Some(skill.name.as_str())
        && meta.get("repo").and_then(|v| v.as_str()) == Some(skill.repo.as_str())
        && meta.get("bundledHash").and_then(|v| v.as_str()) == Some(disk_hash)
}

fn refresh_meta_if_stale(
    skills_root: &Path,
    skill: &BundledSkill,
    now_ms: u64,
) -> Result<bool, String> {
    let path = skills_root.join(&skill.name).join(META_FILE);
    assert_not_symlink(&path)?;
    let old: Option<serde_json::Value> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok());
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

/// Recovers any orphaned `.old` backups left behind if a previous atomic upgrade crashed
/// between moving `dest -> backup` and moving `stage -> dest`. Runs BEFORE classification.
fn recover_interrupted_backups(skills_root: &Path, backups_root: &Path, report: &mut SeedReport) {
    let Ok(Some(meta)) = assert_not_symlink(backups_root) else {
        return;
    };
    if !meta.is_dir() {
        return;
    }
    let entries = match std::fs::read_dir(backups_root) {
        Ok(rd) => rd,
        Err(err) => {
            report.errors.push(format!(
                "failed to inspect upgrade backups {}: {err}",
                backups_root.display()
            ));
            return;
        }
    };

    let mut backups: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let fname = entry.file_name().to_string_lossy().into_owned();
        let Some((skill_name, _rest)) = fname.split_once(".old") else {
            continue;
        };
        if valid_skill_name(skill_name) {
            backups.push((skill_name.to_string(), entry.path()));
        }
    }
    backups.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    for (skill_name, backup_path) in backups {
        let dest = skills_root.join(&skill_name);
        match inspect_target(&dest) {
            Ok(TargetKind::Missing) => match std::fs::rename(&backup_path, &dest) {
                Ok(()) => report.recovered.push(skill_name),
                Err(err) => report.errors.push(format!(
                    "{skill_name}: failed to recover interrupted upgrade backup {}: {err}",
                    backup_path.display()
                )),
            },
            Ok(TargetKind::Dir) => {
                // Destination directory already exists; clean leftover backup only if dest is non-empty.
                let non_empty = std::fs::read_dir(&dest)
                    .ok()
                    .and_then(|mut rd| rd.next())
                    .is_some();
                if non_empty {
                    let _ = std::fs::remove_dir_all(&backup_path);
                } else {
                    report.errors.push(format!(
                        "{skill_name}: empty destination beside backup {}; preserving backup",
                        backup_path.display()
                    ));
                }
            }
            Ok(TargetKind::NonDir) => {
                report.errors.push(format!(
                    "{skill_name}: non-directory present at {} beside backup {}; preserving backup",
                    dest.display(),
                    backup_path.display()
                ));
            }
            Err(err) => report.errors.push(format!("{skill_name}: {err}")),
        }
    }
}

/// Atomically installs or replaces a skill using a unique per-transaction staging directory on
/// the same volume as `skills_root` and a crash-recoverable backup in `backups_root`.
fn install_atomic(
    skills_root: &Path,
    txn_root: &Path,
    backups_root: &Path,
    skill: &BundledSkill,
    now_ms: u64,
    replace: bool,
) -> Result<(), String> {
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
    if replace {
        assert_not_symlink(backups_root)?;
        std::fs::create_dir_all(backups_root).map_err(|e| {
            format!(
                "failed to create backups dir {}: {e}",
                backups_root.display()
            )
        })?;
        let backup = backups_root.join(format!("{}.old.{}", skill.name, next_unique_token()));
        if let Err(err) = std::fs::rename(&dest, &backup) {
            let _ = std::fs::remove_dir_all(&txn_stage_parent);
            return Err(format!(
                "failed to move previous copy {}: {err}",
                dest.display()
            ));
        }
        if let Err(swap_err) = std::fs::rename(&stage, &dest) {
            // Restore the previous copy; if rollback also fails, preserve backup and report both errors.
            if let Err(rollback_err) = std::fs::rename(&backup, &dest) {
                let _ = std::fs::remove_dir_all(&txn_stage_parent);
                return Err(format!(
                    "failed to swap upgraded copy {}: {swap_err}; rollback ALSO failed: {rollback_err}; backup preserved at {}",
                    dest.display(),
                    backup.display()
                ));
            }
            let _ = std::fs::remove_dir_all(&txn_stage_parent);
            return Err(format!(
                "failed to swap upgraded copy {}: {swap_err} (previous copy restored)",
                dest.display()
            ));
        }
        // New copy is confirmed on disk; now remove this transaction's backup and staging dir.
        if let Err(err) = std::fs::remove_dir_all(&backup) {
            log::warn!(
                "[bundled-skills-ledger] failed to clean upgrade backup {}: {err}",
                backup.display()
            );
        }
    } else if let Err(err) = std::fs::rename(&stage, &dest) {
        let _ = std::fs::remove_dir_all(&txn_stage_parent);
        return Err(format!(
            "failed to place installed copy {}: {err}",
            dest.display()
        ));
    }

    let _ = std::fs::remove_dir_all(&txn_stage_parent);
    Ok(())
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
    if is_symlink_or_reparse(&root_meta) || !root_meta.is_dir() {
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
        if is_symlink_or_reparse(&meta) {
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
        if is_symlink_or_reparse(&meta) {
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

/// Moves a retired untouched skill into `<state_dir>/.trash/<name>-<ts>` with collision avoidance.
///
/// Copy-and-delete fallback runs ONLY on true cross-device errors (`EXDEV` / `ERROR_NOT_SAME_DEVICE`)
/// after verifying the source tree has no symlinks/special files and verifying the copied tree's
/// `hash_dir` matches before deleting the source.
fn move_to_trash(
    dest: &Path,
    state_dir: &Path,
    name: &str,
    now_ms: u64,
) -> Result<PathBuf, String> {
    assert_not_symlink(state_dir)?;
    assert_not_symlink(dest)?;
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

    match std::fs::rename(dest, &candidate) {
        Ok(()) => Ok(candidate),
        Err(err) if is_cross_device_error(&err) => {
            verify_tree_has_no_special_or_symlinks(dest)?;
            let expected_hash = hash_dir(dest).ok_or_else(|| {
                format!(
                    "failed to hash {} before cross-device trash",
                    dest.display()
                )
            })?;
            let tmp_copy = create_unique_dir(&trash_root, &format!(".copy-{name}"))?;
            let copy_res = copy_dir_regular_files(dest, &tmp_copy);
            if let Err(copy_err) = copy_res {
                let _ = std::fs::remove_dir_all(&tmp_copy);
                return Err(format!(
                    "cross-device trash copy failed for {}: {copy_err}",
                    dest.display()
                ));
            }
            if hash_dir(&tmp_copy).as_deref() != Some(expected_hash.as_str()) {
                let _ = std::fs::remove_dir_all(&tmp_copy);
                return Err(format!(
                    "cross-device trash copy verification mismatch for {}",
                    dest.display()
                ));
            }
            if let Err(ren_err) = std::fs::rename(&tmp_copy, &candidate) {
                let _ = std::fs::remove_dir_all(&tmp_copy);
                return Err(format!(
                    "failed to finalize cross-device trash {}: {ren_err}",
                    candidate.display()
                ));
            }
            std::fs::remove_dir_all(dest).map_err(|e| {
                format!(
                    "copied to {} but failed to remove retired {}: {e}",
                    candidate.display(),
                    dest.display()
                )
            })?;
            Ok(candidate)
        }
        Err(err) => Err(format!(
            "failed to move retired {} to trash {}: {err}",
            dest.display(),
            candidate.display()
        )),
    }
}

/// Reconciles `bundle` into `skills_root` using the 6-state ledger under `state_dir`.
pub fn seed_at(
    skills_root: &Path,
    state_dir: &Path,
    bundle: &[BundledSkill],
    now_ms: u64,
) -> SeedReport {
    let mut report = SeedReport::default();

    // Verify roots are not symlinks/reparse points before mutating anything.
    if let Err(err) = assert_not_symlink(state_dir) {
        report.errors.push(err);
        return report;
    }
    if let Err(err) = assert_not_symlink(skills_root) {
        report.errors.push(err);
        return report;
    }
    if let Err(err) = std::fs::create_dir_all(skills_root) {
        report.errors.push(format!(
            "failed to create skills root {}: {err}",
            skills_root.display()
        ));
        return report;
    }

    // Reject duplicate / case-colliding bundle skill names up front.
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

    // Recover any interrupted upgrade backups BEFORE classifying skills so a crashed
    // upgrade is never misread as user deletion.
    recover_interrupted_backups(skills_root, &backups_root, &mut report);

    for skill in bundle {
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
                match install_atomic(skills_root, &txn_root, &backups_root, skill, now_ms, false) {
                    Ok(()) => {
                        ledger
                            .skills
                            .insert(skill.name.clone(), make_managed(&skill.hash));
                        report.installed.push(skill.name.clone());
                    }
                    Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                }
            }
            // Non-directory (file or symlink) at target path -> protect as user copy (`released`).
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
            // - Reclaim ONLY if `.hermes-bundled-skill.json` proves `source == "bundled"`,
            //   `name == skill.name`, `repo == skill.repo`, and `bundledHash == disk`.
            // - Otherwise State 5: foreign same-named directory -> leave untouched & mark released.
            None => match hash_dir(&dest) {
                None => report.errors.push(format!(
                    "{}: unreadable directory {}; leaving untouched",
                    skill.name,
                    dest.display()
                )),
                Some(disk) if untouched_bundled_meta(&dest, skill, &disk) => {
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
                        ) {
                            Ok(()) => {
                                ledger
                                    .skills
                                    .insert(skill.name.clone(), make_managed(&skill.hash));
                                report.reclaimed.push(skill.name.clone());
                                report.updated.push(skill.name.clone());
                            }
                            Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                        }
                    }
                }
                Some(_) => {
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
            // Managed by us:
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
                    // Replaced by a regular file or symlink -> treat as user-owned (`released`).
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
                            // State 2: Untouched copy + newer bundle -> atomic upgrade.
                            match install_atomic(
                                skills_root,
                                &txn_root,
                                &backups_root,
                                skill,
                                now_ms,
                                true,
                            ) {
                                Ok(()) => {
                                    ledger
                                        .skills
                                        .insert(skill.name.clone(), make_managed(&skill.hash));
                                    report.updated.push(skill.name.clone());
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
            // State 3 persisted: One-way tombstone (normalize legacy "removed" -> "deleted").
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
            // State 4 / State 5 persisted: Permanently released; never overwrite or delete.
            _ => {
                report.kept_user_copy.push(skill.name.clone());
            }
        }
    }

    // State 6: Skills retired from the bundle.
    // - Preserve `deleted` tombstones and `released` protection records permanently in the ledger.
    // - For `managed` retired skills:
    //   - missing on disk -> persist `deleted` tombstone (never drop);
    //   - non-dir or modified -> transition to `released` and preserve in ledger;
    //   - confirmed untouched -> move safely into `<state_dir>/.trash/<name>-<ts>` and remove ledger entry.
    let current_names: HashSet<&str> = bundle.iter().map(|s| s.name.as_str()).collect();
    let retired_managed: Vec<(String, LedgerEntry)> = ledger
        .skills
        .iter()
        .filter(|(name, e)| !current_names.contains(name.as_str()) && e.state == "managed")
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
                    match move_to_trash(&dest, state_dir, &name, now_ms) {
                        Ok(_) => {
                            report.trashed.push(name.clone());
                            ledger.skills.remove(&name);
                        }
                        Err(err) => {
                            report.errors.push(format!("{name}: {err}"));
                        }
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

    if serde_json::to_string(&ledger).unwrap_or_default() != before {
        if let Err(err) = write_ledger(&ledger_path, &ledger) {
            report.errors.push(err);
        }
    }
    report
}

struct RootSeedState {
    seeded: bool,
}

static ROOT_LOCKS: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<RootSeedState>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn canonical_root_key(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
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
    Some(
        map.entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(RootSeedState { seeded: false })))
            .clone(),
    )
}

/// Runs reconciliation at most once per canonical `skills_root` per process against an on-disk
/// curated bundle.
///
/// Concurrent callers targeting the same canonical `skills_root` serialize on a per-root mutex so
/// no caller returns before initial seeding finishes. If loading or seeding encounters any error
/// (fail-closed manifest failure or transient I/O error), `seeded` stays `false` so a later call
/// can retry cleanly.
pub fn ensure_seeded_from_dir(
    skills_root: &Path,
    state_dir: &Path,
    vendor_dir: &Path,
    manifest_path: &Path,
) -> Option<SeedReport> {
    let root_lock = lock_for_root(skills_root)?;
    let mut state = root_lock.lock().ok()?;
    if state.seeded {
        return None;
    }

    let bundle = match load_bundle_from_dir(vendor_dir, manifest_path) {
        Ok(b) => b,
        Err(errors) => {
            log::warn!(
                "[bundled-skills-ledger] manifest load failed closed ({} errors); skipping seed: {:?}",
                errors.len(),
                errors
            );
            return Some(SeedReport {
                errors,
                ..SeedReport::default()
            });
        }
    };

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let report = seed_at(skills_root, state_dir, &bundle, now_ms);

    if report.errors.is_empty() {
        state.seeded = true;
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
    Some(report)
}
