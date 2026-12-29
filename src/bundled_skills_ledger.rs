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
//! Note on `.trash`: retired skills are moved into `<state_dir>/.trash/<name>-<ts>` rather than
//! `<skills_root>/.trash/` because Hermes Core's skill scanner walks `<skills_root>` recursively
//! and does not exclude `.trash`; placing `.trash` beside the ledger in `<state_dir>` keeps
//! retired copies recoverable while preventing re-discovery as active skills.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Per-skill provenance metadata written inside each installed bundled skill directory.
pub const META_FILE: &str = ".hermes-bundled-skill.json";
/// External reconciliation ledger stored in `state_dir` (e.g. `$HERMES_HOME`).
pub const LEDGER_FILE: &str = "skills-bundled-ledger.json";
/// Safe retirement directory under `state_dir` (`<state_dir>/.trash/<name>-<ts>`).
pub const TRASH_DIR: &str = ".trash";
const STAGING_DIR: &str = "skills-bundled-staging";
const MAX_FILE_BYTES: usize = 300_000;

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

#[derive(Deserialize)]
struct Manifest {
    #[serde(default)]
    skills: Vec<ManifestSkill>,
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
    /// Last installed content fingerprint (populated for `"managed"`).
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
    /// User-deleted skills respected via one-way `deleted` tombstones.
    pub kept_deleted: Vec<String>,
    /// User-modified skills or foreign same-named directories left untouched.
    pub kept_user_copy: Vec<String>,
    /// Untouched skills whose `.hermes-bundled-skill.json` metadata was refreshed in place.
    pub meta_refreshed: Vec<String>,
    /// Lost-ledger skills safely reclaimed via matching `source == "bundled"` metadata.
    pub reclaimed: Vec<String>,
    pub errors: Vec<String>,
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

/// Validates a skill directory name (`^[a-z0-9][a-z0-9._-]{0,63}$`).
pub fn valid_skill_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    if !(bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(*b, b'.' | b'_' | b'-'))
}

/// Portable relative path guard matching `scripts/vendor-curated-skills.mjs::validRel`.
///
/// Restricts to printable ASCII segments (<= 16 deep, <= 64 bytes each), banning `.`, `..`,
/// empty segments, and Windows-illegal filename characters.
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
            && seg.bytes().all(|b| (0x20..=0x7e).contains(&b))
            && !seg
                .chars()
                .any(|c| matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    })
}

/// Loads and verifies a curated skill bundle from disk (`vendor_dir` + `manifest.json`).
///
/// Any skill failing license allowlist, path validation, file SHA-256, or `content_hash`
/// verification is skipped with an error entry rather than installed.
pub fn load_bundle_from_dir(
    vendor_dir: &Path,
    manifest_path: &Path,
) -> (Vec<BundledSkill>, Vec<String>) {
    let mut errors = Vec::new();
    let raw = match std::fs::read_to_string(manifest_path) {
        Ok(text) => text,
        Err(err) => {
            errors.push(format!(
                "failed to read manifest {}: {err}",
                manifest_path.display()
            ));
            return (Vec::new(), errors);
        }
    };
    if raw.trim().is_empty() {
        return (Vec::new(), errors);
    }
    let parsed: Manifest = match serde_json::from_str(&raw) {
        Ok(m) => m,
        Err(err) => {
            errors.push(format!(
                "failed to parse manifest {}: {err}",
                manifest_path.display()
            ));
            return (Vec::new(), errors);
        }
    };

    let mut out = Vec::new();
    for m in parsed.skills {
        if !valid_skill_name(&m.name) {
            errors.push(format!("invalid skill name in manifest: {}", m.name));
            continue;
        }
        if !ALLOWED_LICENSES.contains(&m.license.as_str()) {
            errors.push(format!(
                "skill {} has disallowed license {}",
                m.name, m.license
            ));
            continue;
        }
        let skill_dir = vendor_dir.join(&m.name);
        let mut files = Vec::with_capacity(m.files.len());
        let mut skill_ok = true;
        let mut has_skill_md = false;
        let mut has_license_file = false;

        for f in &m.files {
            if !valid_rel_path(&f.path) {
                errors.push(format!("skill {} has invalid file path {}", m.name, f.path));
                skill_ok = false;
                break;
            }
            let abs = f
                .path
                .split('/')
                .fold(skill_dir.clone(), |acc, seg| acc.join(seg));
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
    (out, errors)
}

/// Computes the content fingerprint of an on-disk skill directory.
///
/// Ignores `.hermes-bundled-skill.json`, OS junk files (`.DS_Store`, `Thumbs.db`, `desktop.ini`),
/// and runtime cache/dependency dirs (`__pycache__`, `node_modules`, `.venv`, `.pytest_cache`,
/// `.mypy_cache`, `.ruff_cache`). Symlinks are never followed and hash as a unique sentinel entry
/// so they count as user modification without escaping the directory. Returns `None` on I/O error
/// so unreadable trees are never misclassified as user-edited.
pub fn hash_dir(dir: &Path) -> Option<String> {
    fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, Vec<u8>)>) -> std::io::Result<()> {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if JUNK_FILES.contains(&name.as_str()) {
                continue;
            }
            let kind = entry.file_type()?;
            let path = entry.path();
            if kind.is_dir() {
                if JUNK_DIRS.contains(&name.as_str()) {
                    continue;
                }
                walk(&path, base, out)?;
            } else {
                let rel = path
                    .strip_prefix(base)
                    .map_err(|_| std::io::Error::other("path escaped skill root"))?
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/");
                if kind.is_file() {
                    if rel == META_FILE {
                        continue;
                    }
                    out.push((rel, std::fs::read(&path)?));
                } else {
                    // Symlink or special file: never follow; mark as modified via sentinel key.
                    out.push((format!("{rel}\0symlink"), Vec::new()));
                }
            }
        }
        Ok(())
    }

    let mut files = Vec::new();
    walk(dir, dir, &mut files).ok()?;
    Some(content_hash(
        files.iter().map(|(p, d)| (p.as_str(), d.as_slice())),
    ))
}

/// Reads `<state_dir>/skills-bundled-ledger.json`.
///
/// Missing file yields an empty ledger; any other I/O error returns `Err` so the caller skips the
/// reconciliation round instead of resurrecting deleted skills.
pub fn read_ledger(path: &Path) -> Result<Ledger, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or_default()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Ledger::default()),
        Err(err) => Err(format!("failed to read ledger {}: {err}", path.display())),
    }
}

fn write_ledger(path: &Path, ledger: &Ledger) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create ledger dir {}: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(ledger).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text)
        .map_err(|e| format!("failed to write temp ledger {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path)
        .map_err(|e| format!("failed to commit ledger {}: {e}", path.display()))
}

fn dir_exists(dest: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(dest) {
        Ok(meta) => Ok(meta.is_dir()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(format!("failed to inspect {}: {err}", dest.display())),
    }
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
    if !valid_rel_path(rel) {
        return Err(format!("invalid relative file path: {rel}"));
    }
    let skill_root = root.join(skill_name);
    let target = rel.split('/').fold(skill_root, |acc, seg| acc.join(seg));
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create dir {}: {e}", parent.display()))?;
    }
    std::fs::write(&target, data).map_err(|e| format!("failed to write {}: {e}", target.display()))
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

fn untouched_bundled_meta(dest: &Path, disk_hash: Option<&str>) -> bool {
    let Some(disk) = disk_hash else {
        return false;
    };
    let Ok(raw) = std::fs::read_to_string(dest.join(META_FILE)) else {
        return false;
    };
    let Ok(meta) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    meta.get("source").and_then(|v| v.as_str()) == Some("bundled")
        && meta.get("bundledHash").and_then(|v| v.as_str()) == Some(disk)
}

fn refresh_meta_if_stale(
    skills_root: &Path,
    skill: &BundledSkill,
    now_ms: u64,
) -> Result<bool, String> {
    let path = skills_root.join(&skill.name).join(META_FILE);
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

/// Atomically installs or replaces a skill via a staging directory and rename swap with rollback.
fn install_atomic(
    skills_root: &Path,
    staging_root: &Path,
    skill: &BundledSkill,
    now_ms: u64,
    replace: bool,
) -> Result<(), String> {
    if !valid_skill_name(&skill.name) {
        return Err(format!("invalid skill name: {}", skill.name));
    }
    std::fs::create_dir_all(staging_root).map_err(|e| {
        format!(
            "failed to create staging root {}: {e}",
            staging_root.display()
        )
    })?;
    let stage = staging_root.join(&skill.name);
    if stage.exists() {
        std::fs::remove_dir_all(&stage)
            .map_err(|e| format!("failed to clear stage {}: {e}", stage.display()))?;
    }
    for (rel, bytes) in &skill.files {
        write_skill_file_safe(staging_root, &skill.name, rel, bytes)?;
    }
    let meta = meta_json(skill, now_ms);
    write_skill_file_safe(staging_root, &skill.name, META_FILE, meta.as_bytes())?;

    let dest = skills_root.join(&skill.name);
    if replace {
        let old = staging_root.join(format!("{}.old", skill.name));
        if old.exists() {
            let _ = std::fs::remove_dir_all(&old);
        }
        std::fs::rename(&dest, &old)
            .map_err(|e| format!("failed to move previous copy {}: {e}", dest.display()))?;
        if let Err(err) = std::fs::rename(&stage, &dest) {
            let _ = std::fs::rename(&old, &dest);
            return Err(format!(
                "failed to swap upgraded copy {}: {err}",
                dest.display()
            ));
        }
        let _ = std::fs::remove_dir_all(&old);
    } else {
        std::fs::rename(&stage, &dest)
            .map_err(|e| format!("failed to place installed copy {}: {e}", dest.display()))?;
    }
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if kind.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if kind.is_file() {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Moves a retired untouched skill into `<state_dir>/.trash/<name>-<ts>` with collision avoidance.
fn move_to_trash(
    dest: &Path,
    state_dir: &Path,
    name: &str,
    now_ms: u64,
) -> Result<PathBuf, String> {
    let trash_root = state_dir.join(TRASH_DIR);
    std::fs::create_dir_all(&trash_root)
        .map_err(|e| format!("failed to create trash dir {}: {e}", trash_root.display()))?;
    let mut candidate = trash_root.join(format!("{name}-{now_ms}"));
    let mut suffix = 1u32;
    while candidate.exists() {
        candidate = trash_root.join(format!("{name}-{now_ms}-{suffix}"));
        suffix += 1;
    }
    if std::fs::rename(dest, &candidate).is_ok() {
        return Ok(candidate);
    }
    // Cross-device fallback (EXDEV) when skills_root and state_dir sit on different mounts.
    copy_dir_recursive(dest, &candidate).map_err(|e| {
        format!(
            "failed to copy {} to trash {}: {e}",
            dest.display(),
            candidate.display()
        )
    })?;
    std::fs::remove_dir_all(dest).map_err(|e| {
        format!(
            "failed to remove retired {} after trash copy: {e}",
            dest.display()
        )
    })?;
    Ok(candidate)
}

/// Reconciles `bundle` into `skills_root` using the 6-state ledger under `state_dir`.
pub fn seed_at(
    skills_root: &Path,
    state_dir: &Path,
    bundle: &[BundledSkill],
    now_ms: u64,
) -> SeedReport {
    let mut report = SeedReport::default();
    if let Err(err) = std::fs::create_dir_all(skills_root) {
        report.errors.push(format!(
            "failed to create skills root {}: {err}",
            skills_root.display()
        ));
        return report;
    }
    let ledger_path = state_dir.join(LEDGER_FILE);
    let staging_root = state_dir.join(STAGING_DIR);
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

    for skill in bundle {
        if !valid_skill_name(&skill.name) {
            report
                .errors
                .push(format!("skipping invalid skill name {}", skill.name));
            continue;
        }
        let dest = skills_root.join(&skill.name);
        let exists = match dir_exists(&dest) {
            Ok(flag) => flag,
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
            // State 1: Never installed and target directory does not exist -> install atomically.
            None if !exists => {
                match install_atomic(skills_root, &staging_root, skill, now_ms, false) {
                    Ok(()) => {
                        ledger
                            .skills
                            .insert(skill.name.clone(), make_managed(&skill.hash));
                        report.installed.push(skill.name.clone());
                    }
                    Err(err) => report.errors.push(format!("{}: {err}", skill.name)),
                }
            }
            // Directory already exists with no ledger entry:
            // - Reclaim ONLY when `.hermes-bundled-skill.json` proves it is our untouched bundled copy.
            // - Otherwise State 5: foreign same-named directory -> leave completely untouched & mark released.
            None => match hash_dir(&dest) {
                None => report.errors.push(format!(
                    "{}: unreadable directory {}; leaving untouched",
                    skill.name,
                    dest.display()
                )),
                Some(disk) if untouched_bundled_meta(&dest, Some(disk.as_str())) => {
                    if disk == skill.hash {
                        ledger
                            .skills
                            .insert(skill.name.clone(), make_managed(&skill.hash));
                        report.reclaimed.push(skill.name.clone());
                        if let Ok(true) = refresh_meta_if_stale(skills_root, skill, now_ms) {
                            report.meta_refreshed.push(skill.name.clone());
                        }
                    } else {
                        match install_atomic(skills_root, &staging_root, skill, now_ms, true) {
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
                // State 3: Directory disappeared -> record one-way `deleted` tombstone.
                if !exists {
                    ledger.skills.insert(
                        skill.name.clone(),
                        LedgerEntry {
                            state: "deleted".into(),
                            hash: String::new(),
                            repo: skill.repo.clone(),
                        },
                    );
                    report.kept_deleted.push(skill.name.clone());
                    continue;
                }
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
                    match install_atomic(skills_root, &staging_root, skill, now_ms, true) {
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
            // State 3 persisted: One-way tombstone (accepts legacy "removed" alias too).
            Some("deleted" | "removed") => {
                report.kept_deleted.push(skill.name.clone());
            }
            // State 4 / State 5 persisted: Permanently released; never overwrite or delete.
            _ => {
                report.kept_user_copy.push(skill.name.clone());
            }
        }
    }

    // State 6: Skills retired from the bundle.
    // - Preserve `deleted` tombstones so a re-introduced skill never resurrects.
    // - Move untouched `managed` copies safely into `<state_dir>/.trash/<name>-<ts>`.
    // - Leave modified or `released` copies untouched and drop them from the ledger.
    let current_names: HashSet<&str> = bundle.iter().map(|s| s.name.as_str()).collect();
    let retired: Vec<(String, LedgerEntry)> = ledger
        .skills
        .iter()
        .filter(|(name, e)| {
            !current_names.contains(name.as_str()) && e.state != "deleted" && e.state != "removed"
        })
        .map(|(n, e)| (n.clone(), e.clone()))
        .collect();

    for (name, entry) in retired {
        let dest = skills_root.join(&name);
        if entry.state == "managed" {
            match dir_exists(&dest) {
                Err(err) => {
                    report
                        .errors
                        .push(format!("{name}: {err}; deferring retirement"));
                    continue;
                }
                Ok(true) => match hash_dir(&dest) {
                    None => {
                        report.errors.push(format!(
                            "{name}: unreadable retired directory {}; leaving untouched",
                            dest.display()
                        ));
                        continue;
                    }
                    Some(disk) if disk == entry.hash => {
                        match move_to_trash(&dest, state_dir, &name, now_ms) {
                            Ok(_) => report.trashed.push(name.clone()),
                            Err(err) => {
                                report.errors.push(format!("{name}: {err}"));
                                continue;
                            }
                        }
                    }
                    Some(_) => {
                        report.kept_user_copy.push(name.clone());
                    }
                },
                Ok(false) => {}
            }
        }
        ledger.skills.remove(&name);
    }

    let _ = std::fs::remove_dir_all(&staging_root);
    if serde_json::to_string(&ledger).unwrap_or_default() != before {
        if let Err(err) = write_ledger(&ledger_path, &ledger) {
            report.errors.push(err);
        }
    }
    report
}

static SEEDED_ROOTS: LazyLock<Mutex<HashSet<PathBuf>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

/// Runs reconciliation at most once per `skills_root` per process against an on-disk curated bundle.
pub fn ensure_seeded_from_dir(
    skills_root: &Path,
    state_dir: &Path,
    vendor_dir: &Path,
    manifest_path: &Path,
) -> Option<SeedReport> {
    {
        let Ok(mut done) = SEEDED_ROOTS.lock() else {
            return None;
        };
        if !done.insert(skills_root.to_path_buf()) {
            return None;
        }
    }
    let (bundle, mut load_errors) = load_bundle_from_dir(vendor_dir, manifest_path);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut report = seed_at(skills_root, state_dir, &bundle, now_ms);
    load_errors.append(&mut report.errors);
    report.errors = load_errors;
    if !report.installed.is_empty()
        || !report.updated.is_empty()
        || !report.trashed.is_empty()
        || !report.reclaimed.is_empty()
        || !report.errors.is_empty()
    {
        log::info!(
            "[bundled-skills-ledger] installed={:?} updated={:?} trashed={:?} reclaimed={:?} errors={:?}",
            report.installed,
            report.updated,
            report.trashed,
            report.reclaimed,
            report.errors
        );
    }
    Some(report)
}
