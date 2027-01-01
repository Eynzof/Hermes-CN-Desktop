//! Shared read-only SQLite backup for profile export and version changes.
use std::fs;
use std::io::{self, Read};
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags,
};
use serde::{Deserialize, Serialize};

const DEFAULT_INTEGRITY_CHECK_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Verification {
    QuickCheck,
    SchemaProbe,
}

pub(crate) fn has_sqlite_header(path: &Path) -> io::Result<bool> {
    let mut header = [0; 16];
    let mut file = fs::File::open(path)?;
    match file.read_exact(&mut header) {
        Ok(()) => Ok(&header == b"SQLite format 3\0"),
        Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(err) => Err(err),
    }
}

fn verify(path: &Path, max_check_bytes: u64) -> Result<Verification, String> {
    let sqlite_error = |err: rusqlite::Error| err.to_string();
    let size = fs::metadata(path).map_err(|err| err.to_string())?.len();
    if !has_sqlite_header(path).map_err(|err| err.to_string())? {
        return Err("SQLite 文件头不完整".into());
    }
    let copy = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(sqlite_error)?;
    if size > max_check_bytes {
        for query in [
            "PRAGMA schema_version",
            "SELECT count(*) FROM sqlite_master",
        ] {
            copy.query_row(query, [], |row| row.get::<_, i64>(0))
                .map_err(sqlite_error)?;
        }
        return Ok(Verification::SchemaProbe);
    }
    let check: String = copy
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(sqlite_error)?;
    if check != "ok" {
        return Err(check);
    }
    Ok(Verification::QuickCheck)
}

pub(crate) fn snapshot(
    source: &Path,
    destination: &Path,
    busy: Duration,
    deadline: Option<Instant>,
    max_bytes: u64,
) -> Result<Verification, String> {
    let length = fs::symlink_metadata(source).map_err(|err| err.to_string())?;
    if !length.is_file() || length.len() < 100 || length.len() > max_bytes {
        return Err("数据库大小或类型异常".into());
    }
    let sqlite_error = |err: rusqlite::Error| err.to_string();
    {
        let db = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(sqlite_error)?;
        db.busy_timeout(busy).map_err(sqlite_error)?;
        // Pin one read view, including committed WAL pages, across backup steps.
        db.execute_batch("BEGIN; SELECT count(*) FROM sqlite_schema;")
            .map_err(sqlite_error)?;
        let page_size = db
            .query_row("PRAGMA page_size", [], |row| row.get::<_, u64>(0))
            .map_err(sqlite_error)?;
        let pages = db
            .query_row("PRAGMA page_count", [], |row| row.get::<_, u64>(0))
            .map_err(sqlite_error)?;
        if page_size.saturating_mul(pages) > max_bytes {
            return Err("数据库超出可用空间限制".into());
        }
        let mut target = Connection::open(destination).map_err(sqlite_error)?;
        let backup = Backup::new(&db, &mut target).map_err(sqlite_error)?;
        loop {
            if deadline.is_some_and(|end| Instant::now() >= end) {
                return Err("数据库备份超时".into());
            }
            match backup.step(256).map_err(sqlite_error)? {
                StepResult::Done => break,
                StepResult::More => continue,
                _ => return Err("数据库正在使用".into()),
            }
        }
    }
    // Startup must never wait for a full data scan. The full export performs
    // quick_check up to the agreed limit, then probes the schema only.
    verify(
        destination,
        if deadline.is_some() {
            0
        } else {
            DEFAULT_INTEGRITY_CHECK_MAX_BYTES
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_uses_exact_size_boundary_and_rejects_invalid_header() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("db");
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE data(v)")
            .unwrap();
        let size = fs::metadata(&path).unwrap().len();
        assert_eq!(verify(&path, size).unwrap(), Verification::QuickCheck);
        assert_eq!(verify(&path, size - 1).unwrap(), Verification::SchemaProbe);
        fs::write(&path, [0; 100]).unwrap();
        assert!(verify(&path, 0).is_err());
    }
}
