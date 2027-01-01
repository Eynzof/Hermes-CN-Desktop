use super::*;
use pretty_assertions::assert_eq;

#[test]
fn core_contract_preserves_media_and_user_files_only_at_the_right_depth() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let zip = tmp.path().join("backup.zip");
    let keep = [
        "cache/images/x",
        "cache/audio/x",
        "cache/videos/x",
        "cache/documents/x",
        "cache/screenshots/x",
        "cache/citations/x",
        "cache/generated/x",
        "skills/demo/hermes-agent/data",
        "project/models/a",
        "project/node/file",
        "skills/demo/cache/notes",
        "skills/demo/tools/tool",
        "project/uv.lock",
        "skills/demo/browser_profiles/user",
        "skills/demo/proxy_token",
    ];
    let skip = [
        "cache/catalog/x",
        "cache/stamp",
        "cache/images-other/x",
        "models/x",
        "runtimes/x",
        "node/x",
        "installs/x",
        "tools/x",
        "overrides/x",
        "extensions/x",
        "browser_profiles/x",
        "portal-recovery/x",
        "lost+found/x",
        "runtime/provider-plugins/x",
        "hermes-agent/x",
        "skills/demo/__pycache__/x",
        "skills/.git/x",
        "project/node_modules/x",
        "backups/x",
        "state-snapshots/x",
        "checkpoints/x",
        "browser-profiles/x",
        "browser-profile/x",
        "demo/.venv/x",
        "venv/x",
        "site-packages/x",
        ".cache/x",
        ".tox/x",
        ".nox/x",
        ".pytest_cache/x",
        ".mypy_cache/x",
        ".ruff_cache/x",
        "bws_cache.json",
        "bws_cache.enc.json",
        "op_cache.json",
        "photon-sidecar.json",
        "runtime/photon-sidecar.json",
        "proxy_token",
        ".proxy_token.random.tmp",
        "gateway.pid",
        "cron.pid",
        "state.db.pre-update-emergency-old",
        "x.retired-wal-123/more",
    ];
    for rel in keep.iter().chain(skip.iter()) {
        write(&home.join(rel), rel);
    }
    let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();
    assert!(stats.omissions.is_empty());
    let names = zip_names(&zip);
    for rel in keep {
        assert!(names.contains(&format!("profile/{rel}")), "{rel}");
    }
    for rel in skip {
        assert!(!names.contains(&format!("profile/{rel}")), "{rel}");
    }
}

fn legacy_zip(path: &Path, sha: Option<&str>) {
    let mut zip = ZipWriter::new(fs::File::create(path).unwrap());
    let mut manifest = serde_json::json!({
        "schemaVersion": 1, "kind": BACKUP_KIND, "sourceProfileName":"default",
        "exportedAt":0,"desktopVersion":"old","includesSecrets":true,"includesSessions":false,
        "entries":[{"path":"SOUL.md","kind":"file","sizeBytes":4}]
    });
    if let Some(hash) = sha {
        manifest["entries"][0]["sha256"] = hash.into();
    }
    zip.start_file("manifest.json", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(serde_json::to_string(&manifest).unwrap().as_bytes())
        .unwrap();
    for name in [
        "SOUL.md",
        "shared-state.db",
        "shared-state.db-shm",
        "shared-state.db-wal",
        "shared-state.db-journal",
    ] {
        zip.start_file(format!("profile/{name}"), SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"data").unwrap();
    }
    zip.finish().unwrap();
}

#[test]
fn single_profile_export_and_legacy_restore_keep_group_chat_at_installation_scope() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let zip = tmp.path().join("backup.zip");
    write(&home.join("SOUL.md"), "data");
    for suffix in ["", "-shm", "-wal", "-journal"] {
        write(&home.join(format!("shared-state.db{suffix}")), "group");
    }
    let stats = export_profile_backup_to_path(&home, "default", &zip).unwrap();
    assert!(stats.omissions.is_empty());
    assert!(stats.warnings.iter().any(|w| w.contains("跨档案群聊")));
    assert!(zip_names(&zip)
        .iter()
        .all(|path| !path.contains("shared-state")));
    legacy_zip(&zip, None);
    let restored = tmp.path().join("restored");
    let (manifest, stats) = extract_profile_backup_to_staging(&zip, &restored).unwrap();
    assert_eq!(manifest.completeness, Completeness::Complete);
    assert_eq!(stats.top_level_entries, ["SOUL.md"]);
    assert!(stats.warnings.iter().any(|w| w.contains("跨档案群聊")));
    assert_eq!(fs::read_dir(restored).unwrap().count(), 1);
}

#[test]
fn zip64_streamed_hashes_are_verified_including_on_legacy_manifests() {
    use sha2::{Digest, Sha256};
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let zip = tmp.path().join("backup.zip");
    let data = vec![42; 3 * stream::BUFFER_BYTES + 19];
    fs::create_dir(&home).unwrap();
    fs::write(home.join("large"), &data).unwrap();
    export_profile_backup_to_path(&home, "work", &zip).unwrap();
    let archive = fs::read(&zip).unwrap();
    // ZIP64 extended information extra field in the first local file header.
    let name_bytes = u16::from_le_bytes([archive[26], archive[27]]) as usize;
    assert_eq!(&archive[30 + name_bytes..32 + name_bytes], &[1, 0]);
    let dest = tmp.path().join("restored");
    let (manifest, stats) = extract_profile_backup_to_staging(&zip, &dest).unwrap();
    assert_eq!(
        manifest.entries[0].sha256,
        Some(format!("{:x}", Sha256::digest(&data)))
    );
    assert_eq!(stats.total_bytes, data.len() as u64);
    assert_eq!(fs::read(dest.join("large")).unwrap(), data);
    legacy_zip(&zip, Some(&"0".repeat(64)));
    let err = extract_profile_backup_to_staging(&zip, &tmp.path().join("bad")).unwrap_err();
    assert!(err.to_string().contains("清单不一致"));
}

#[test]
fn successful_snapshots_absorb_journals_and_do_not_leave_sibling_staging() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let zip = tmp.path().join("backup.zip");
    fs::create_dir(&home).unwrap();
    for rel in ["state.db", "desktop-ui.sqlite", "data.sqlite3"] {
        rusqlite::Connection::open(home.join(rel))
            .unwrap()
            .execute_batch("CREATE TABLE notes(v);")
            .unwrap();
        write(&home.join(format!("{rel}-journal")), "");
    }
    let stats = export_profile_backup_to_path(&home, "work", &zip).unwrap();
    assert_eq!(stats.file_count, 3);
    assert!(stats
        .entries
        .iter()
        .all(|e| e.verification == Some(Verification::QuickCheck)));
    assert!(zip_names(&zip).iter().all(|n| !n.ends_with("-journal")));
    assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 2);
}

#[test]
fn orphaned_home_journal_is_quarantined_even_when_the_base_file_disappears() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let zip = tmp.path().join("backup.zip");
    write(&home.join("state.db-journal"), "unfinished");
    write(&home.join("SOUL.md"), "keep");
    let stats = export_profile_backup_to_path(&home, "work", &zip).unwrap();
    assert_eq!(stats.omissions[0].disposition, Disposition::Salvaged);
    assert!(zip_names(&zip).contains(&"_salvage/state.db-journal".into()));
    let restored = tmp.path().join("staging");
    extract_profile_backup_to_staging(&zip, &restored).unwrap();
    assert!(!restored.join("state.db-journal").exists());
}
