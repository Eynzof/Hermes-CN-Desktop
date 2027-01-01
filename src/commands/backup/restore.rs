use super::stream::{copy_hashed, BUFFER_BYTES};
use super::*;

const QUARANTINE_WARNING: &str = "这份备份不完整。已隔离的文件仍保存在备份包中，不会自动恢复。";
const DEGRADED_WARNING: &str = "这份备份不完整，部分文件在导出时已跳过。";
const SHARED_WARNING: &str = "跨档案群聊由所有档案共用，未将旧备份中的群聊数据写入新档案。";

fn invalid_payload() -> AppError {
    AppError::InvalidRequest("备份文件与清单不一致，请检查备份是否完整。".into())
}

/// Desktop restore always creates a new, named profile. Installation-wide
/// files from legacy default archives would be unreachable under profiles/.
pub(super) fn extract_profile_backup_to_staging(
    zip_path: &Path,
    staging: &Path,
) -> AppResult<(BackupManifest, BackupArchiveStats)> {
    let file = fs::File::open(zip_path)?;
    let mut archive = ZipArchive::new(file).map_err(zip_error)?;
    check_archive_count(archive.len())?;
    let manifest = read_manifest_from_archive(&mut archive)?;
    check_archive_count(manifest.entries.len() + 1)?;
    let hashes_required = manifest
        .archive_format_features
        .iter()
        .any(|v| v == "per_file_sha256");
    let mut expected = BTreeMap::new();
    for item in &manifest.entries {
        if !item.quarantined
            && item.kind == BackupEntryKind::File
            && expected.insert(item.path.as_str(), item).is_some()
        {
            return Err(invalid_payload());
        }
    }
    let contract = BackupDataContract::embedded();
    fs::create_dir_all(staging)?;
    let staging_root = staging.canonicalize()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&staging_root, fs::Permissions::from_mode(0o700))?;
    }
    let mut stats = BackupArchiveStats::default();
    let mut top_level = BTreeSet::new();
    let mut buffer = vec![0; BUFFER_BYTES];
    let mut quarantine = manifest
        .omissions
        .iter()
        .any(|o| o.disposition == Disposition::Salvaged);
    let mut shared = false;

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(zip_error)?;
        if entry.name() == "manifest.json" {
            continue;
        }
        let enclosed = entry.enclosed_name().ok_or_else(|| {
            AppError::InvalidRequest(format!("备份包包含不安全路径：{}", entry.name()))
        })?;
        if enclosed.starts_with("_salvage") {
            quarantine = true;
            continue;
        }
        let Some(rel) = profile_relative_path(&enclosed)? else {
            continue;
        };
        let name = path_to_zip_rel(&rel);
        if contract.shared(&name) {
            expected.remove(name.as_str());
            shared = true;
            continue;
        }
        if entry
            .unix_mode()
            .is_some_and(|m| (m & 0o170000) == 0o120000)
        {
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
        if let Some(top) = top_level_name(&rel) {
            top_level.insert(top);
        }
        if entry.is_dir() {
            fs::create_dir_all(&out_path)?;
            stats.entries.push(BackupManifestEntry {
                path: name,
                kind: BackupEntryKind::Directory,
                size_bytes: None,
                sha256: None,
                verification: None,
                quarantined: false,
            });
            continue;
        }
        let recorded = expected.remove(name.as_str());
        let hash = recorded.and_then(|v| v.sha256.as_deref());
        if hashes_required && hash.is_none() {
            return Err(invalid_payload());
        }
        check_payload_size(stats.total_bytes.saturating_add(entry.size()))?;
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&out_path)?;
        let remaining = MAX_BACKUP_TOTAL_BYTES - stats.total_bytes;
        let (bytes, sha256) = copy_hashed(&mut entry, &mut output, &mut buffer, remaining)?;
        if bytes != entry.size()
            || hash.is_some_and(|v| !v.eq_ignore_ascii_case(&sha256))
            || recorded
                .and_then(|v| v.size_bytes)
                .is_some_and(|n| n != bytes)
        {
            return Err(invalid_payload());
        }
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            let mode = if contract.private(&name) {
                0o600
            } else {
                mode & 0o777
            };
            output.set_permissions(fs::Permissions::from_mode(mode))?;
        }
        stats.total_bytes += bytes;
        stats.file_count += 1;
        stats.entries.push(BackupManifestEntry {
            path: name,
            kind: BackupEntryKind::File,
            size_bytes: Some(bytes),
            sha256: Some(sha256),
            verification: recorded.and_then(|v| v.verification),
            quarantined: false,
        });
    }
    if expected
        .values()
        .any(|e| hashes_required || e.sha256.is_some())
    {
        return Err(invalid_payload());
    }
    if quarantine {
        stats.warnings.push(QUARANTINE_WARNING.into());
    } else if manifest.completeness == Completeness::Degraded || !manifest.omissions.is_empty() {
        stats.warnings.push(DEGRADED_WARNING.into());
    }
    if shared {
        stats.warnings.push(SHARED_WARNING.into());
    }
    stats.top_level_entries = top_level.into_iter().collect();
    if stats.file_count == 0 && stats.entries.is_empty() {
        return Err(AppError::InvalidRequest(
            "备份包中没有可恢复的档案文件".to_string(),
        ));
    }
    Ok((manifest, stats))
}

pub(super) fn harden_secret_permissions(_target: &Path) -> AppResult<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let contract = BackupDataContract::embedded();
        fs::set_permissions(_target, fs::Permissions::from_mode(0o700))?;
        let mut dirs = vec![_target.to_path_buf()];
        while let Some(dir) = dirs.pop() {
            for entry in fs::read_dir(dir)? {
                let entry = entry?;
                let path = entry.path();
                let file_type = entry.file_type()?;
                if file_type.is_symlink() {
                    continue;
                }
                let rel =
                    path_to_zip_rel(path.strip_prefix(_target).map_err(|_| invalid_payload())?);
                let private = contract.private(&rel);
                if private {
                    let mode = if file_type.is_dir() { 0o700 } else { 0o600 };
                    fs::set_permissions(&path, fs::Permissions::from_mode(mode))?;
                }
                if file_type.is_dir() && (private || contract.has_private_descendants(&rel)) {
                    dirs.push(path);
                }
            }
        }
    }
    Ok(())
}
