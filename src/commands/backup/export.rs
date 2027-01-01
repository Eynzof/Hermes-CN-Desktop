use super::stream::{copy_hashed, CopyError, BUFFER_BYTES};
use super::*;
use crate::backup_sqlite::{has_sqlite_header, snapshot};
use std::io::{self, Seek};

#[derive(Clone, Copy)]
enum Companions {
    Absorbed,
    Quarantine,
}

fn snapshot_directory(home: &Path) -> io::Result<tempfile::TempDir> {
    let parent = home.parent().unwrap_or(home);
    let mut builder = tempfile::Builder::new();
    builder.prefix(".hermes-db-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        builder.permissions(fs::Permissions::from_mode(0o700));
        // A mounted home may itself be a volume root.
        if fs::metadata(parent)?.dev() != fs::metadata(home)?.dev() {
            return builder.tempdir_in(home);
        }
    }
    builder.tempdir_in(parent)
}

struct ArchiveWriter<'a> {
    zip: ZipWriter<&'a mut fs::File>,
    // A clone shares the ZIP cursor. abort_file rewinds but does not truncate,
    // so discard the tail too, even if the following entries are much smaller.
    cursor: fs::File,
    buffer: Vec<u8>,
    stats: BackupArchiveStats,
    notices: BackupNotices,
}

impl<'a> ArchiveWriter<'a> {
    fn new(file: &'a mut fs::File, notices: BackupNotices) -> AppResult<Self> {
        Ok(Self {
            cursor: file.try_clone()?,
            zip: ZipWriter::new(file),
            buffer: vec![0; BUFFER_BYTES],
            stats: BackupArchiveStats::default(),
            notices,
        })
    }

    fn write_file(
        &mut self,
        entry: &PlannedBackupEntry,
        source: io::Result<impl Read>,
        quarantine: bool,
        verification: Option<Verification>,
    ) -> AppResult<bool> {
        let rel = &entry.manifest_entry.path;
        let mut source = match source {
            Ok(file) => file,
            Err(err) => {
                if verification.is_none() {
                    self.notices.unreadable(rel, err);
                } else {
                    log::warn!("Cannot read snapshot for {rel}: {err}");
                }
                return Ok(false);
            }
        };
        if verification.is_none() {
            if let Some(size) = entry.manifest_entry.size_bytes {
                check_payload_size(self.stats.total_bytes.saturating_add(size))?;
            }
        }
        let path = if quarantine {
            format!("_salvage/{rel}")
        } else {
            entry.zip_path.clone()
        };
        let mut options = zip_options_for_entry(entry).large_file(true);
        if quarantine || verification.is_some() {
            options = options.unix_permissions(0o600);
        }
        self.zip.start_file(path, options).map_err(zip_error)?;
        let remaining = MAX_BACKUP_TOTAL_BYTES - self.stats.total_bytes;
        match copy_hashed(&mut source, &mut self.zip, &mut self.buffer, remaining) {
            Ok((size, sha256)) => {
                self.stats.total_bytes += size;
                self.stats.file_count += 1;
                self.stats.entries.push(BackupManifestEntry {
                    size_bytes: Some(size),
                    sha256: Some(sha256),
                    verification,
                    quarantined: quarantine,
                    ..entry.manifest_entry.clone()
                });
                if quarantine {
                    self.notices.warnings.push(format!(
                        "无法确认「{rel}」的数据是否完整，已隔离，恢复时会跳过此文件。"
                    ));
                    self.notices.omissions.push(BackupOmission {
                        path: rel.clone(),
                        reason: "无法确认数据完整，已单独保存".into(),
                        disposition: Disposition::Salvaged,
                    });
                }
                Ok(true)
            }
            Err(CopyError::Read(err)) => {
                self.zip.abort_file().map_err(zip_error)?;
                let end = self.cursor.stream_position()?;
                self.cursor.set_len(end)?;
                if verification.is_none() {
                    self.notices.unreadable(rel, err);
                } else {
                    log::warn!("Cannot read snapshot for {rel}: {err}");
                }
                Ok(false)
            }
            Err(err) => Err(err.into()),
        }
    }

    fn database(&mut self, entry: &PlannedBackupEntry, home: &Path) -> AppResult<Companions> {
        let rel = &entry.manifest_entry.path;
        let busy = Duration::from_millis(if rel.eq_ignore_ascii_case("state.db") {
            5_000
        } else {
            2_000
        });
        let attempt = || -> Result<_, String> {
            let dir = snapshot_directory(home).map_err(|e| e.to_string())?;
            let dest = dir.path().join("snapshot");
            let mode = snapshot(
                &entry.source_path,
                &dest,
                busy,
                None,
                MAX_BACKUP_TOTAL_BYTES - self.stats.total_bytes,
            )?;
            Ok((dir, dest, mode))
        };
        // The tempdir owns this one snapshot and any auxiliary files created
        // by verification. All handles are closed before it drops on Windows.
        match attempt() {
            Ok((_dir, dest, mode)) => {
                if self.write_file(entry, fs::File::open(dest), false, Some(mode))? {
                    return Ok(Companions::Absorbed);
                }
            }
            Err(err) => log::warn!("SQLite snapshot failed for {rel}: {err}"),
        }
        self.write_file(entry, fs::File::open(&entry.source_path), true, None)?;
        Ok(Companions::Quarantine)
    }

    fn finish(mut self, profile: &str) -> AppResult<BackupArchiveStats> {
        let omissions = std::mem::take(&mut self.notices.omissions);
        let warnings = self.notices.into_warnings();
        let manifest = BackupManifest {
            schema_version: BACKUP_SCHEMA_VERSION,
            kind: BACKUP_KIND.to_string(),
            source_profile_name: profile.to_string(),
            exported_at: unix_timestamp(),
            desktop_version: env!("CARGO_PKG_VERSION").to_string(),
            includes_secrets: true,
            includes_sessions: self.stats.entries.iter().any(|entry| {
                !entry.quarantined
                    && (entry.path.eq_ignore_ascii_case("state.db")
                        || entry.path.starts_with("sessions/"))
            }),
            entries: std::mem::take(&mut self.stats.entries),
            completeness: Completeness::from_omissions(&omissions),
            omissions,
            warnings,
            archive_format_features: vec!["zip64".into(), "per_file_sha256".into()],
        };
        // Compact JSON has a separate hard cap. Don't pretty-print half a
        // million records or allocate a second copy of the entry vector.
        let json = serde_json::to_vec(&manifest)
            .map_err(|e| AppError::Internal("无法生成备份清单".into()).with_raw(e))?;
        check_manifest_size(json.len() as u64)?;
        self.zip
            .start_file(
                "manifest.json",
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .map_err(zip_error)?;
        self.zip.write_all(&json)?;
        self.zip.finish().map_err(zip_error)?;
        self.stats.entries = manifest.entries;
        self.stats.omissions = manifest.omissions;
        self.stats.warnings = manifest.warnings;
        Ok(self.stats)
    }
}

pub(super) fn write_backup_archive(
    file: &mut fs::File,
    planned: &[PlannedBackupEntry],
    profile: &str,
    home: &Path,
    notices: BackupNotices,
    contract: &BackupDataContract,
) -> AppResult<BackupArchiveStats> {
    let mut writer = ArchiveWriter::new(file, notices)?;
    // The sorted directory walk visits the base name before every suffix,
    // including extensionless databases detected by their SQLite header.
    let mut databases = BTreeMap::new();
    for omission in &writer.notices.omissions {
        databases.insert(omission.path.to_ascii_lowercase(), Companions::Quarantine);
    }
    for entry in planned {
        let rel = &entry.manifest_entry.path;
        if entry.manifest_entry.kind == BackupEntryKind::Directory {
            writer
                .zip
                .add_directory(&entry.zip_path, zip_options_for_entry(entry))
                .map_err(zip_error)?;
            writer.stats.entries.push(entry.manifest_entry.clone());
        } else if let Some(status) = sidecar_base(rel)
            .and_then(|base| databases.get(&base).copied())
            .or_else(|| {
                // An orphaned home sidecar must never be installed next to a
                // database created later. Nested plain-text .db fixtures are valid.
                (!rel.contains('/') && contract.known_sidecar(rel))
                    .then_some(Companions::Quarantine)
            })
        {
            match status {
                Companions::Absorbed => writer
                    .notices
                    .skipped("数据库快照已包含已提交的数据，已跳过辅助文件", rel),
                Companions::Quarantine => {
                    writer.write_file(entry, fs::File::open(&entry.source_path), true, None)?;
                }
            }
        } else {
            let folded = rel.to_ascii_lowercase();
            let database_name = folded.ends_with(".db")
                || folded.ends_with(".sqlite")
                || folded.ends_with(".sqlite3");
            // Known home databases must never bypass SQLite just because the
            // header is damaged. A nested project may use .db for plain text.
            let database = (database_name && (!rel.contains('/') || !folded.ends_with(".db")))
                || has_sqlite_header(&entry.source_path).unwrap_or(database_name);
            if database {
                databases.insert(folded, writer.database(entry, home)?);
            } else {
                writer.write_file(entry, fs::File::open(&entry.source_path), false, None)?;
            }
        }
        check_archive_count(writer.stats.entries.len() + 1)?;
    }
    writer.finish(profile)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_staging_is_a_private_sibling_removed_on_drop() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        fs::create_dir(&home).unwrap();
        let dir = snapshot_directory(&home).unwrap();
        let path = dir.path().to_path_buf();
        assert_eq!(path.parent(), home.parent());
        assert!(path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with(".hermes-db-"));
        drop(dir);
        assert!(!path.exists());
    }

    struct LockedAfterFirstChunk(bool);
    impl Read for LockedAfterFirstChunk {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.0 {
                return Err(io::Error::from_raw_os_error(33));
            }
            self.0 = true;
            assert_eq!(buf.len(), BUFFER_BYTES);
            let mut seed = 73_u32;
            for byte in buf.iter_mut() {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                *byte = (seed >> 24) as u8;
            }
            Ok(buf.len())
        }
    }

    #[test]
    fn mid_read_lock_rolls_back_only_that_entry_and_truncates_its_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("out.zip");
        let mut file = fs::File::create(&path).unwrap();
        let mut writer = ArchiveWriter::new(&mut file, BackupNotices::default()).unwrap();
        let entry = |rel: &str| PlannedBackupEntry {
            source_path: rel.into(),
            zip_path: format!("profile/{rel}"),
            #[cfg(unix)]
            mode: None,
            manifest_entry: BackupManifestEntry {
                path: rel.into(),
                kind: BackupEntryKind::File,
                size_bytes: None,
                sha256: None,
                verification: None,
                quarantined: false,
            },
        };
        writer
            .write_file(&entry("before"), Ok(&b"data"[..]), false, None)
            .unwrap();
        assert!(!writer
            .write_file(&entry("bad"), Ok(LockedAfterFirstChunk(false)), false, None)
            .unwrap());
        writer
            .write_file(&entry("after"), Ok(&b"more"[..]), false, None)
            .unwrap();
        let stats = writer.finish("work").unwrap();
        assert_eq!(stats.file_count, 2);
        assert_eq!(stats.total_bytes, 8);
        assert!(file.metadata().unwrap().len() < 4096);
        let dest = temp.path().join("restored");
        let (manifest, restored) =
            extract_profile_backup_to_staging(&path, &dest, &BackupDataContract::embedded())
                .unwrap();
        assert_eq!(manifest.completeness, Completeness::Degraded);
        assert_eq!(manifest.omissions[0].disposition, Disposition::Skipped);
        assert_eq!(manifest.omissions[0].path, "bad");
        assert_eq!(restored.file_count, 2);
        assert_eq!(fs::read(dest.join("before")).unwrap(), b"data");
        assert_eq!(fs::read(dest.join("after")).unwrap(), b"more");
        assert!(!dest.join("bad").exists());
    }
}
