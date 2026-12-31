//! Versioned on-disk CN Webapp bundle staging (`HERMES_WEBAPP_DIST`) with `N` / `N-1`
//! hashed-asset retention and zero symlinks (Windows & POSIX safe).
//!
//! Fresh Tauri installs embed `frontendDist: "./web/dist"` in the binary and also
//! carry an on-disk copy under `resources/webapp-dist/` (staged by
//! `scripts/stage-webapp-dist.mjs`). Hot UI updates (Track B, `ui_update.rs`)
//! extract newer UI bundles under `runtime_root()/ui/versions/<v>/`.
//!
//! This module materializes a stable serving tree at `runtime_root()/webapp-dist/active/`
//! for `HERMES_WEBAPP_DIST`:
//! - `versions/<safe_version>/` keeps up to two immutable versions (`N` and `N-1`).
//! - `active/` holds `N`'s full tree plus `N-1`'s hashed files under `assets/`
//!   (never overwriting `N`'s files), so open browser tabs from `N-1` continue
//!   loading lazy chunks across a UI hot update without 404s.
//! - `active/index.html` is replaced atomically via temp file + rename so Core's
//!   per-request `_serve_index()` starts serving `N` immediately with zero Gateway
//!   restart.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::process::{runtime, ui_update};

const WEBAPP_DIST_SCHEMA_VERSION: u32 = 1;
const WEBAPP_DIST_DIR: &str = "webapp-dist";
const WEBAPP_DIST_RESOURCE_DIR: &str = "webapp-dist";
const CURRENT_FILE: &str = "current.json";
const ACTIVE_DIR: &str = "active";
const VERSIONS_DIR: &str = "versions";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebappDistRecord {
    pub schema_version: u32,
    pub active_version: String,
    pub previous_version: Option<String>,
    pub source: String,
    pub updated_at: String,
}

pub fn webapp_dist_root() -> PathBuf {
    runtime::runtime_root().join(WEBAPP_DIST_DIR)
}

pub fn active_webapp_dist_dir() -> PathBuf {
    webapp_dist_root().join(ACTIVE_DIR)
}

fn versions_dir() -> PathBuf {
    webapp_dist_root().join(VERSIONS_DIR)
}

fn current_record_path() -> PathBuf {
    webapp_dist_root().join(CURRENT_FILE)
}

pub fn read_current_record() -> Option<WebappDistRecord> {
    let raw = fs::read_to_string(current_record_path()).ok()?;
    let record: WebappDistRecord = serde_json::from_str(&raw).ok()?;
    (record.schema_version == WEBAPP_DIST_SCHEMA_VERSION).then_some(record)
}

fn write_current_record(record: &WebappDistRecord) -> Result<(), String> {
    let path = current_record_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let json = serde_json::to_vec_pretty(record).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    if let Err(err) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(())
}

/// Return `true` only when `dir` contains `index.html` AND neither `dir` nor
/// any nested entry is a symlink (fail-closed across staging & fallback, #20).
fn is_safe_serving_dir(dir: &Path) -> bool {
    dir.join("index.html").is_file() && reject_symlinks_recursive(dir).is_ok()
}

/// Explicit environment override for tests or developer workflows.
fn env_override_dir() -> Option<PathBuf> {
    let raw = std::env::var("HERMES_DESKTOP_WEBAPP_DIST_DIR").ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    is_safe_serving_dir(&path).then_some(path)
}

/// Currently usable on-disk directory to pass as `HERMES_WEBAPP_DIST`.
pub fn current_webapp_dist_dir() -> Option<PathBuf> {
    if let Some(override_dir) = env_override_dir() {
        return Some(override_dir);
    }
    let active = active_webapp_dist_dir();
    if is_safe_serving_dir(&active) {
        return Some(active);
    }
    if let Some(ui_dir) = ui_update::ui_serving_version_dir() {
        if is_safe_serving_dir(&ui_dir) {
            return Some(ui_dir);
        }
    }
    None
}

fn resolve_source_bundle(resource_dir: Option<&Path>) -> Option<(PathBuf, String, &'static str)> {
    // 1. Track B hot-updated UI bundle (highest priority when valid & floor-checked).
    if let Some(ui_dir) = ui_update::ui_serving_version_dir() {
        let version = ui_update::ui_current_record()
            .map(|r| r.ui_version)
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
        if ui_dir.join("index.html").is_file() {
            return Some((ui_dir, version, "ui-update"));
        }
    }

    // 2. Bundled on-disk CN Webapp bundle inside Tauri resources (`resources/webapp-dist/`).
    if let Some(res) = resource_dir {
        let candidate = res.join(WEBAPP_DIST_RESOURCE_DIR);
        if candidate.join("index.html").is_file() {
            return Some((candidate, env!("CARGO_PKG_VERSION").to_string(), "bundled"));
        }
    }

    // 3. Local dev build (`web/dist`) in debug builds.
    #[cfg(debug_assertions)]
    {
        let dev_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("web")
            .join("dist");
        if dev_dist.join("index.html").is_file() {
            return Some((
                dev_dist,
                format!("{}-dev", env!("CARGO_PKG_VERSION")),
                "dev",
            ));
        }
    }

    None
}

/// Synchronize the currently active CN UI bundle into `runtime_root()/webapp-dist/`
/// with `N` / `N-1` asset retention and atomic `index.html` swap.
pub fn sync_webapp_dist(resource_dir: Option<&Path>) -> Result<Option<PathBuf>, String> {
    if let Some(override_dir) = env_override_dir() {
        return Ok(Some(override_dir));
    }
    let Some((source_dir, version, source_kind)) = resolve_source_bundle(resource_dir) else {
        return Ok(current_webapp_dist_dir());
    };
    let active = stage_version_with_retention(&source_dir, &version, source_kind)?;
    Ok(Some(active))
}

/// Stage `source_dir` as `version`, materialize `active/` with `N` + retained `N-1`
/// hashed `assets/`, swap `index.html` atomically, and prune versions older than `N-1`.
pub fn stage_version_with_retention(
    source_dir: &Path,
    version: &str,
    source_kind: &str,
) -> Result<PathBuf, String> {
    if !source_dir.join("index.html").is_file() {
        return Err(format!(
            "Webapp dist source missing index.html: {}",
            source_dir.display()
        ));
    }
    // Fail closed if the source directory itself or ANY nested entry is a
    // symlink (prevents staging untrusted/escaping files on POSIX or Windows) (#20).
    reject_symlinks_recursive(source_dir)?;
    let safe_ver = runtime::safe_version_segment(version)?;
    let versions = versions_dir();
    fs::create_dir_all(&versions).map_err(|e| e.to_string())?;

    let version_target = versions.join(&safe_ver);
    let existing_record = read_current_record();
    let previous_version = existing_record.as_ref().and_then(|rec| {
        if rec.active_version != safe_ver {
            Some(rec.active_version.clone())
        } else {
            rec.previous_version.clone()
        }
    });

    // A same-version rebuild may have different bytes. Reuse the version
    // tree only after checking every entry, never by version or mtime alone.
    if !same_tree(source_dir, &version_target).unwrap_or(false) {
        let stage_tmp = versions.join(format!(".staging-{safe_ver}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&stage_tmp);
        copy_regular_tree(source_dir, &stage_tmp)?;
        if version_target.exists() {
            let _ = fs::remove_dir_all(&version_target);
        }
        if let Err(rename_err) = fs::rename(&stage_tmp, &version_target) {
            copy_regular_tree(&stage_tmp, &version_target).map_err(|copy_err| {
                format!("stage version failed: rename={rename_err}, copy={copy_err}")
            })?;
            let _ = fs::remove_dir_all(&stage_tmp);
        }
    }

    // Build/refresh `active/` without symlinks:
    // 1. Copy all non-index files from `N` (overwriting) and non-conflicting `assets/`
    //    from `N-1` so in-flight browser tabs keep loading previous hashed chunks.
    // 2. Remove stale files under `active/assets/` that belong to neither `N` nor `N-1`.
    // 3. Swap `active/index.html` atomically via temp file + rename.
    let active = active_webapp_dist_dir();
    fs::create_dir_all(&active).map_err(|e| e.to_string())?;
    reject_symlinks_recursive(&active)?;

    let mut allowed_assets: HashSet<PathBuf> = HashSet::new();
    let prev_dir = previous_version
        .as_deref()
        .map(|prev| versions.join(prev))
        .filter(|dir| dir.is_dir());

    copy_non_index_files(&version_target, &active, &mut allowed_assets)?;
    if let Some(ref prev) = prev_dir {
        let prev_assets = prev.join("assets");
        if prev_assets.is_dir() {
            copy_missing_assets(
                &prev_assets,
                &active.join("assets"),
                Path::new(""),
                &mut allowed_assets,
            )?;
        }
    }
    prune_stale_assets(&active.join("assets"), Path::new(""), &allowed_assets);

    // Atomic index.html swap.
    let src_index = fs::read(version_target.join("index.html")).map_err(|e| e.to_string())?;
    let tmp_index = active.join(format!(".index.html.{}.tmp", std::process::id()));
    fs::write(&tmp_index, &src_index).map_err(|e| e.to_string())?;
    if let Err(err) = fs::rename(&tmp_index, active.join("index.html")) {
        let _ = fs::remove_file(&tmp_index);
        return Err(format!(
            "failed to atomically swap active index.html: {err}"
        ));
    }

    let record = WebappDistRecord {
        schema_version: WEBAPP_DIST_SCHEMA_VERSION,
        active_version: safe_ver.clone(),
        previous_version: previous_version.clone(),
        source: source_kind.to_string(),
        updated_at: crate::process::process_util::utc_timestamp(std::time::SystemTime::now()),
    };
    write_current_record(&record)?;

    // Prune versions older than {N, N-1}.
    let mut keep: HashSet<String> = HashSet::new();
    keep.insert(safe_ver);
    if let Some(prev) = previous_version {
        keep.insert(prev);
    }
    if let Ok(entries) = fs::read_dir(&versions) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || keep.contains(&name) {
                continue;
            }
            let _ = fs::remove_dir_all(entry.path());
        }
    }

    Ok(active)
}

// Comparisons are only a write optimization. A missing file, different
// permissions or any read failure takes the normal copy/repair path.
fn same_file(source: &Path, target: &Path) -> std::io::Result<bool> {
    use std::io::Read;

    let src = fs::symlink_metadata(source)?;
    let dst = fs::symlink_metadata(target)?;
    if !src.is_file()
        || !dst.is_file()
        || src.len() != dst.len()
        || src.permissions() != dst.permissions()
    {
        return Ok(false);
    }
    let mut a = fs::File::open(source)?;
    let mut b = fs::File::open(target)?;
    let mut left = [0; 16 * 1024];
    let mut right = [0; 16 * 1024];
    loop {
        let n = a.read(&mut left)?;
        if n == 0 {
            return Ok(b.read(&mut right)? == 0);
        }
        b.read_exact(&mut right[..n])?;
        if left[..n] != right[..n] {
            return Ok(false);
        }
    }
}

fn same_tree(source: &Path, target: &Path) -> std::io::Result<bool> {
    if !fs::symlink_metadata(target)?.is_dir() {
        return Ok(false);
    }
    let mut names = fs::read_dir(target)?
        .map(|entry| entry.map(|e| e.file_name()))
        .collect::<std::io::Result<HashSet<_>>>()?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        if !names.remove(&name) {
            return Ok(false);
        }
        let dst = target.join(name);
        let matches = if entry.file_type()?.is_dir() {
            same_tree(&entry.path(), &dst)?
        } else {
            same_file(&entry.path(), &dst)?
        };
        if !matches {
            return Ok(false);
        }
    }
    Ok(names.is_empty())
}

/// Recursively validate that neither `root` nor any nested file/subdirectory is
/// a symlink, failing closed on the first symlink encountered (#20).
fn reject_symlinks_recursive(root: &Path) -> Result<(), String> {
    let root_meta = fs::symlink_metadata(root).map_err(|e| e.to_string())?;
    if root_meta.file_type().is_symlink() {
        return Err(format!(
            "Webapp dist source root must not be a symlink: {}",
            root.display()
        ));
    }
    if !root_meta.is_dir() {
        return Err(format!(
            "Webapp dist source must be a directory: {}",
            root.display()
        ));
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "Webapp dist source contains forbidden symlink: {}",
                    path.display()
                ));
            }
            if meta.is_dir() {
                stack.push(path);
            }
        }
    }
    Ok(())
}

/// Recursively copy regular files & directories only (never creating or following symlinks).
fn copy_regular_tree(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let entries = fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to copy symlink into webapp-dist: {}",
                path.display()
            ));
        }
        let target = dst.join(entry.file_name());
        if meta.is_dir() {
            copy_regular_tree(&path, &target)?;
        } else if meta.is_file() {
            fs::copy(&path, &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn copy_non_index_files(
    src_root: &Path,
    dst_root: &Path,
    allowed_assets: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    fn walk(
        src: &Path,
        dst: &Path,
        rel_prefix: &Path,
        in_assets: bool,
        allowed_assets: &mut HashSet<PathBuf>,
    ) -> Result<(), String> {
        fs::create_dir_all(dst).map_err(|e| e.to_string())?;
        let entries = fs::read_dir(src).map_err(|e| e.to_string())?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name();
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if meta.file_type().is_symlink() {
                continue;
            }
            let is_top_index = rel_prefix.as_os_str().is_empty() && name == "index.html";
            if is_top_index {
                continue;
            }
            let next_rel = rel_prefix.join(&name);
            let next_in_assets =
                in_assets || (rel_prefix.as_os_str().is_empty() && name == "assets");
            let target = dst.join(&name);
            if meta.is_dir() {
                walk(&path, &target, &next_rel, next_in_assets, allowed_assets)?;
            } else if meta.is_file() {
                if !same_file(&path, &target).unwrap_or(false) {
                    fs::copy(&path, &target).map_err(|e| e.to_string())?;
                }
                if next_in_assets {
                    if let Ok(asset_rel) = next_rel.strip_prefix("assets") {
                        allowed_assets.insert(asset_rel.to_path_buf());
                    }
                }
            }
        }
        Ok(())
    }

    walk(src_root, dst_root, Path::new(""), false, allowed_assets)
}

fn copy_missing_assets(
    prev_assets: &Path,
    active_assets: &Path,
    rel: &Path,
    allowed_assets: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let entries = match fs::read_dir(prev_assets) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let next_rel = rel.join(&name);
        let dst = active_assets.join(&name);
        if meta.is_dir() {
            let _ = fs::create_dir_all(&dst);
            copy_missing_assets(&path, &dst, &next_rel, allowed_assets)?;
        } else if meta.is_file() && !allowed_assets.contains(&next_rel) {
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if !same_file(&path, &dst).unwrap_or(false) {
                let _ = fs::copy(&path, &dst);
            }
            allowed_assets.insert(next_rel);
        }
    }
    Ok(())
}

fn prune_stale_assets(active_assets: &Path, rel: &Path, allowed_assets: &HashSet<PathBuf>) {
    let Ok(entries) = fs::read_dir(active_assets) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let next_rel = rel.join(&name);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            prune_stale_assets(&path, &next_rel, allowed_assets);
        } else if !allowed_assets.contains(&next_rel) {
            let _ = fs::remove_file(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serial_test::serial;

    fn make_bundle(dir: &Path, html: &str, assets: &[(&str, &str)]) {
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("index.html"), html).unwrap();
        for (name, body) in assets {
            fs::write(dir.join("assets").join(name), body).unwrap();
        }
    }

    #[test]
    #[serial]
    fn warm_sync_reuses_equal_assets_and_repairs_same_length_changes() {
        let tmp = tempfile::TempDir::new().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
        let src = tmp.path().join("src");
        make_bundle(&src, "alpha", &[("app.js", "old")]);
        let sync = || stage_version_with_retention(&src, "1.0.0", "bundled").unwrap();
        let active = sync();
        let staged = versions_dir().join("1.0.0");
        let files = [active.join("assets/app.js"), staged.join("assets/app.js")];
        let time = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1000000000);
        for file in &files {
            fs::File::options()
                .write(true)
                .open(file)
                .unwrap()
                .set_modified(time)
                .unwrap();
        }
        sync();
        for file in &files {
            assert_eq!(fs::metadata(file).unwrap().modified().unwrap(), time);
        }
        fs::write(&files[0], "bad").unwrap();
        sync();
        assert_eq!(fs::read(&files[0]).unwrap(), b"old");
        fs::write(&files[1], "bad").unwrap();
        sync();
        assert_eq!(fs::read(&files[1]).unwrap(), b"old");
        make_bundle(&src, "bravo", &[("app.js", "new")]);
        fs::write(staged.join("stale.js"), "stale").unwrap();
        sync();
        assert!(!staged.join("stale.js").exists());
        assert_eq!(fs::read(active.join("index.html")).unwrap(), b"bravo");
        for file in files {
            assert_eq!(fs::read(file).unwrap(), b"new");
        }
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial]
    fn stages_n_and_retains_n_minus_1_hashed_assets_without_symlinks() {
        let tmp = tempfile::TempDir::new().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
        std::env::remove_var("HERMES_DESKTOP_WEBAPP_DIST_DIR");

        let v1_src = tmp.path().join("src-v1");
        make_bundle(
            &v1_src,
            "<html data-v='1'></html>",
            &[("app-111.js", "v1"), ("shared.css", "css-v1")],
        );
        let active = stage_version_with_retention(&v1_src, "1.1.0", "bundled").unwrap();
        assert_eq!(
            fs::read_to_string(active.join("index.html")).unwrap(),
            "<html data-v='1'></html>"
        );
        assert!(active.join("assets/app-111.js").is_file());

        // Hot update to v2: active/index.html flips to v2, N-1 chunk app-111.js is retained, shared.css updates to v2.
        let v2_src = tmp.path().join("src-v2");
        make_bundle(
            &v2_src,
            "<html data-v='2'></html>",
            &[("app-222.js", "v2"), ("shared.css", "css-v2")],
        );
        stage_version_with_retention(&v2_src, "1.1.1", "ui-update").unwrap();
        assert_eq!(
            fs::read_to_string(active.join("index.html")).unwrap(),
            "<html data-v='2'></html>"
        );
        assert!(active.join("assets/app-222.js").is_file());
        assert!(
            active.join("assets/app-111.js").is_file(),
            "N-1 chunk must survive hot update"
        );
        assert_eq!(
            fs::read_to_string(active.join("assets/shared.css")).unwrap(),
            "css-v2"
        );

        // Hot update to v3: N-2 (v1) is pruned from versions/ and active/assets/.
        let v3_src = tmp.path().join("src-v3");
        make_bundle(&v3_src, "<html data-v='3'></html>", &[("app-333.js", "v3")]);
        stage_version_with_retention(&v3_src, "1.1.2", "ui-update").unwrap();
        assert_eq!(
            fs::read_to_string(active.join("index.html")).unwrap(),
            "<html data-v='3'></html>"
        );
        assert!(active.join("assets/app-333.js").is_file());
        assert!(
            active.join("assets/app-222.js").is_file(),
            "N-1 (v2) chunk must survive"
        );
        assert!(
            !active.join("assets/app-111.js").exists(),
            "N-2 (v1) chunk must be pruned"
        );
        assert!(
            !versions_dir().join("1.1.0").exists(),
            "N-2 version dir must be pruned"
        );

        // Confirm zero symlinks exist under webapp-dist.
        assert!(!fs::symlink_metadata(&active)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(current_webapp_dist_dir(), Some(active));

        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial]
    fn rollback_restores_previous_index_while_keeping_recent_assets() {
        let tmp = tempfile::TempDir::new().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
        std::env::remove_var("HERMES_DESKTOP_WEBAPP_DIST_DIR");

        let v1_src = tmp.path().join("src-v1");
        make_bundle(&v1_src, "<html data-v='1'></html>", &[("app-111.js", "v1")]);
        stage_version_with_retention(&v1_src, "1.1.0", "bundled").unwrap();

        let v2_src = tmp.path().join("src-v2");
        make_bundle(&v2_src, "<html data-v='2'></html>", &[("app-222.js", "v2")]);
        stage_version_with_retention(&v2_src, "1.1.1", "ui-update").unwrap();

        // Rollback back to v1.
        let active = stage_version_with_retention(&v1_src, "1.1.0", "ui-update").unwrap();
        assert_eq!(
            fs::read_to_string(active.join("index.html")).unwrap(),
            "<html data-v='1'></html>"
        );
        assert!(active.join("assets/app-111.js").is_file());
        assert!(active.join("assets/app-222.js").is_file());

        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[cfg(unix)]
    #[test]
    #[serial]
    fn rejects_nested_symlinks_fail_closed_without_corrupting_active() {
        let tmp = tempfile::TempDir::new().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
        std::env::remove_var("HERMES_DESKTOP_WEBAPP_DIST_DIR");

        let good = tmp.path().join("src-good");
        make_bundle(&good, "<html data-v='good'></html>", &[("app-1.js", "ok")]);
        let active = stage_version_with_retention(&good, "1.1.0", "bundled").unwrap();

        let bad = tmp.path().join("src-bad");
        make_bundle(&bad, "<html data-v='bad'></html>", &[]);
        let outside = tmp.path().join("outside-secret.txt");
        fs::write(&outside, "secret").unwrap();
        std::os::unix::fs::symlink(&outside, bad.join("assets/escape.js")).unwrap();

        let err = stage_version_with_retention(&bad, "1.1.1", "ui-update").unwrap_err();
        assert!(err.contains("symlink"), "expected symlink rejection: {err}");
        assert_eq!(
            fs::read_to_string(active.join("index.html")).unwrap(),
            "<html data-v='good'></html>"
        );
        assert!(!active.join("assets/escape.js").exists());

        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[cfg(unix)]
    #[test]
    #[serial]
    fn current_webapp_dist_dir_never_falls_back_to_symlinked_ui_version_or_env_override() {
        let tmp = tempfile::TempDir::new().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
        std::env::remove_var("HERMES_DESKTOP_WEBAPP_DIST_DIR");

        // Create a symlinked ui_update version without any staged `active/` dir.
        let version_dir = tmp.path().join("ui").join("versions").join("9.9.9-bad");
        make_bundle(&version_dir, "<html data-v='bad'></html>", &[]);
        let outside = tmp.path().join("secret.txt");
        fs::write(&outside, "secret").unwrap();
        std::os::unix::fs::symlink(&outside, version_dir.join("assets/leak.js")).unwrap();
        let rec = ui_update::UiInstallRecord {
            schema_version: 1,
            ui_version: "9.9.9-bad".to_string(),
            app_version_floor: env!("CARGO_PKG_VERSION").to_string(),
            channel: "stable".to_string(),
            path: version_dir.to_string_lossy().to_string(),
            sha256: "0".repeat(64),
            source: "test".to_string(),
            installed_at: "2026-12-28T00:00:00Z".to_string(),
            previous_ui_version: None,
        };
        fs::create_dir_all(tmp.path().join("ui")).unwrap();
        fs::write(
            tmp.path().join("ui").join("current.json"),
            serde_json::to_string(&rec).unwrap(),
        )
        .unwrap();

        // Raw fallback to `ui_serving_version_dir()` must reject nested symlinks (#20).
        assert_eq!(current_webapp_dist_dir(), None);

        // Explicit env override with a nested symlink must also fail closed.
        std::env::set_var("HERMES_DESKTOP_WEBAPP_DIST_DIR", &version_dir);
        assert_eq!(current_webapp_dist_dir(), None);

        std::env::remove_var("HERMES_DESKTOP_WEBAPP_DIST_DIR");
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }
}
