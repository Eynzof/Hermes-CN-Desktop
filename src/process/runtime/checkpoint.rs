//! Local last-resort copy before publishing a different managed kernel.
//! Only the lightweight profile files and online database snapshots belong here.
use super::RuntimeInstallRecord;
use crate::backup_sqlite;
use crate::profile_name::{
    is_valid_profile_name, profile_has_core_identity, profile_is_tombstoned,
};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CHECKPOINTS: &str = "pre-upgrade-checkpoints";
const KEEP: usize = 2;
const MAX_DURATION: Duration = Duration::from_secs(5);
const MAX_BRAIN_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DB_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;

pub(super) fn before_switch(
    root: &Path,
    previous: Option<&RuntimeInstallRecord>,
    next: &RuntimeInstallRecord,
) {
    let Some(old) = previous else { return };
    let (from, to) = if old.runtime_version != next.runtime_version {
        (&old.runtime_version, &next.runtime_version)
    } else if old.kernel_version != next.kernel_version {
        (&old.kernel_version, &next.kernel_version)
    } else {
        return;
    };
    if let Err(err) = create(root, from, to) {
        log::warn!("Could not create pre-upgrade checkpoint: {err}");
    }
}

fn safe_version(value: &str) -> String {
    value
        .chars()
        .take(64)
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

struct Budget {
    end: Instant,
    entries: usize,
    brain: u64,
    db: u64,
    copied: usize,
}

impl Budget {
    fn visit(&mut self) -> bool {
        if Instant::now() >= self.end || self.entries == 0 {
            log::warn!("Pre-upgrade checkpoint reached its time or entry limit");
            return false;
        }
        self.entries -= 1;
        true
    }

    fn copy_tree(&mut self, src: &Path, dest: &Path) -> io::Result<()> {
        let meta = match fs::symlink_metadata(src) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            result => result?,
        };
        if meta.is_dir() {
            fs::create_dir_all(dest)?;
            for child in fs::read_dir(src)? {
                if !self.visit() {
                    break;
                }
                let child = child?;
                if let Err(err) = self.copy_tree(&child.path(), &dest.join(child.file_name())) {
                    log::warn!("Cannot checkpoint memory file: {err}");
                }
            }
        } else if meta.is_file() {
            if meta.len() > self.brain {
                return Err(io::Error::other("checkpoint file budget exceeded"));
            }
            let Some(parent) = dest.parent() else {
                return Ok(());
            };
            fs::create_dir_all(parent)?;
            let mut file = tempfile::NamedTempFile::new_in(parent)?;
            let bytes = io::copy(&mut fs::File::open(src)?.take(self.brain + 1), &mut file)?;
            if bytes > self.brain {
                return Err(io::Error::other("checkpoint file grew beyond limit"));
            }
            self.brain -= bytes;
            file.persist(dest)?;
            self.copied += 1;
        }
        Ok(())
    }

    fn database(&mut self, src: &Path, dest: &Path) -> io::Result<()> {
        match fs::symlink_metadata(src) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
            Ok(meta) if !meta.is_file() => return Ok(()),
            _ => {}
        }
        let Some(parent) = dest.parent() else {
            return Ok(());
        };
        fs::create_dir_all(parent)?;
        // Opening a WAL snapshot for verification may create sidecars.
        // Publish the main database only and drop the entire scratch tree.
        let dir = tempfile::tempdir_in(parent)?;
        let tmp = dir.path().join("snapshot");
        let busy =
            Duration::from_millis(150).min(self.end.saturating_duration_since(Instant::now()));
        backup_sqlite::snapshot(src, &tmp, busy, Some(self.end), self.db)
            .map_err(io::Error::other)?;
        self.db = self.db.saturating_sub(fs::metadata(&tmp)?.len());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
        }
        fs::rename(&tmp, dest)?;
        self.copied += 1;
        Ok(())
    }
}

fn is_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

fn homes(base: &Path, budget: &mut Budget) -> io::Result<Vec<PathBuf>> {
    let mut result = vec![PathBuf::new()];
    let profiles = base.join("profiles");
    if is_dir(&profiles) {
        for item in fs::read_dir(&profiles)? {
            if !budget.visit() {
                break;
            }
            let item = item?;
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            if name != "default"
                && is_valid_profile_name(name)
                && !name.bytes().any(|b| b.is_ascii_uppercase())
                && item.file_type()?.is_dir()
                && !profile_is_tombstoned(&item.path())
                && profile_has_core_identity(&item.path())
            {
                result.push(Path::new("profiles").join(name));
            }
        }
    }
    result.sort();
    Ok(result)
}

fn create(root: &Path, from: &str, to: &str) -> io::Result<()> {
    let base = root.join("hermes-home");
    if !is_dir(&base) {
        return Ok(());
    }
    let parent = root.join(CHECKPOINTS);
    fs::create_dir_all(&parent)?;
    if !is_dir(&parent) {
        return Err(io::Error::other("invalid checkpoint directory"));
    }
    let staging = tempfile::Builder::new()
        .prefix(".pending-")
        .tempdir_in(&parent)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(staging.path(), fs::Permissions::from_mode(0o700))?;
    }
    let mut budget = Budget {
        end: Instant::now() + MAX_DURATION,
        entries: MAX_ENTRIES,
        brain: MAX_BRAIN_BYTES,
        db: MAX_DB_BYTES,
        copied: 0,
    };
    let profiles = homes(&base, &mut budget)?;
    // Copy lightweight data across all profiles before any large database.
    for rel in &profiles {
        if !budget.visit() {
            break;
        }
        let src = base.join(rel);
        let dst = staging.path().join(rel);
        for file in [
            "config.yaml",
            "SOUL.md",
            "active_profile",
            "cron/jobs.json",
            "memories",
        ] {
            if file == "cron/jobs.json" && !is_dir(&src.join("cron")) {
                continue;
            }
            if let Err(err) = budget.copy_tree(&src.join(file), &dst.join(file)) {
                log::warn!("Cannot checkpoint {file}: {err}");
            }
        }
    }
    for rel in &profiles {
        if !budget.visit() {
            break;
        }
        for file in ["state.db", "shared-state.db"] {
            if let Err(err) = budget.database(
                &base.join(rel).join(file),
                &staging.path().join(rel).join(file),
            ) {
                log::warn!("Cannot checkpoint {file}: {err}");
            }
        }
    }
    if budget.copied == 0 {
        return Ok(());
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let name = format!(
        "{timestamp:020}-{}-to-{}",
        safe_version(from),
        safe_version(to)
    );
    fs::rename(staging.path(), parent.join(name))?;
    prune(&parent)
}

fn prune(parent: &Path) -> io::Result<()> {
    let mut completed = Vec::new();
    for item in fs::read_dir(parent)? {
        let item = item?;
        let name = item.file_name();
        let name = name.to_string_lossy();
        if item.file_type()?.is_dir()
            && name.split_once('-').is_some_and(|(ts, versions)| {
                ts.len() == 20
                    && ts.bytes().all(|c| c.is_ascii_digit())
                    && versions.contains("-to-")
            })
        {
            completed.push(item.path());
        }
    }
    completed.sort();
    for dir in completed.iter().rev().skip(KEEP) {
        fs::remove_dir_all(dir)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn completed(root: &Path) -> Vec<PathBuf> {
        let mut entries = fs::read_dir(root.join(CHECKPOINTS))
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect::<Vec<_>>();
        entries.sort();
        entries
    }

    #[test]
    fn checkpoints_live_profiles_and_committed_wal_only_and_rotates_two() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let home = root.join("hermes-home");
        for rel in ["", "profiles/work", "profiles/removed", "profiles/.staging"] {
            let src = home.join(rel);
            fs::create_dir_all(src.join("memories/day")).unwrap();
            fs::create_dir_all(src.join("cron")).unwrap();
            for name in [
                "config.yaml",
                "SOUL.md",
                "cron/jobs.json",
                "memories/day/notes.md",
                ".env",
            ] {
                fs::write(src.join(name), name).unwrap();
            }
        }
        fs::write(home.join("active_profile"), "work").unwrap();
        fs::create_dir_all(home.join("profiles/.deleted")).unwrap();
        fs::write(home.join("profiles/.deleted/removed"), "removed").unwrap();
        fs::write(home.join("profiles/work/shared-state.db"), "corrupt").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&home, home.join("memories/loop")).unwrap();
        let databases = ["state.db", "shared-state.db", "profiles/work/state.db"];
        let mut writers = Vec::new();
        for db in databases {
            let writer = Connection::open(home.join(db)).unwrap();
            writer.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE messages(n); INSERT INTO messages VALUES (42);").unwrap();
            writers.push(writer);
        }
        for (a, b) in [("a", "b"), ("b", "c"), ("c", "d")] {
            create(root, a, b).unwrap();
        }
        let dirs = completed(root);
        assert_eq!(dirs.len(), KEEP);
        assert!(dirs[0].to_string_lossy().ends_with("-b-to-c"));
        assert!(dirs[1].to_string_lossy().ends_with("-c-to-d"));
        // Opening a published WAL database in the assertions below can
        // itself create sidecars, so inspect the untouched directories first.
        let mut inspect = dirs.clone();
        while let Some(dir) = inspect.pop() {
            for item in fs::read_dir(dir).unwrap() {
                let item = item.unwrap();
                let name = item.file_name();
                let name = name.to_string_lossy();
                assert!(
                    !name.starts_with(".tmp") && !name.ends_with("-wal") && !name.ends_with("-shm"),
                    "unexpected checkpoint residue: {:?}",
                    item.path()
                );
                if item.file_type().unwrap().is_dir() {
                    inspect.push(item.path());
                }
            }
        }
        let latest = &dirs[1];
        assert_eq!(fs::read(latest.join("active_profile")).unwrap(), b"work");
        for rel in ["", "profiles/work"] {
            for name in [
                "config.yaml",
                "SOUL.md",
                "cron/jobs.json",
                "memories/day/notes.md",
            ] {
                assert_eq!(
                    fs::read(latest.join(rel).join(name)).unwrap(),
                    name.as_bytes()
                );
            }
        }
        for db in databases {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    fs::metadata(latest.join(db)).unwrap().permissions().mode() & 0o777,
                    0o600
                );
            }
            let snapshot = Connection::open(latest.join(db)).unwrap();
            assert_eq!(
                snapshot
                    .query_row("SELECT n FROM messages", [], |r| r.get::<_, i32>(0))
                    .unwrap(),
                42
            );
        }
        for missing in [
            "profiles/removed",
            "profiles/.staging",
            "profiles/work/shared-state.db",
            ".env",
            "memories/loop",
        ] {
            assert!(!latest.join(missing).exists(), "{missing}");
        }
    }

    #[test]
    fn budget_stops_even_on_large_or_busy_databases() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let src = home.join("state.db");
        let dst = home.join("saved.db");
        let db = Connection::open(&src).unwrap();
        db.execute_batch("CREATE TABLE data(n)").unwrap();
        let mut budget = Budget {
            end: Instant::now() + MAX_DURATION,
            entries: 1,
            brain: 1,
            db: 10,
            copied: 0,
        };
        assert!(budget.database(&src, &dst).is_err());
        assert!(!dst.exists());
        budget.db = MAX_DB_BYTES;
        budget.end = Instant::now();
        assert!(!budget.visit());
        assert!(budget.database(&src, &dst).is_err());
        assert!(!dst.exists());
        assert!(budget.copy_tree(&src, &dst).is_err());
        assert_eq!(budget.copied, 0);
    }
}
