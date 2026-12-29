//! Identity checks for host-supplied directories. Core strips whitespace
//! before testing is_dir(), so a different spelling can select a sibling.

use crate::error::AppError;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub(crate) struct DirectoryId {
    pub(crate) resolved: PathBuf,
    pub(super) file: (u64, u64),
}

fn invalid() -> AppError {
    AppError::InvalidRequest("托管策略目录必须是已存在且没有链接和首尾空白的绝对目录".into())
}

impl DirectoryId {
    pub(super) fn required(dir: &Path) -> Result<Self, AppError> {
        let raw = dir.to_str().ok_or_else(invalid)?;
        // Python str.strip() also strips the four ASCII information separators.
        if !dir.is_absolute()
            || raw.trim_matches(|c: char| c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c))
                != raw
        {
            return Err(invalid());
        }
        let mut path = PathBuf::new();
        for component in dir.components() {
            path.push(component);
            match component {
                Component::ParentDir => return Err(invalid()),
                Component::Normal(_) => {
                    let meta = path.symlink_metadata().map_err(|_| invalid())?;
                    #[cfg(windows)]
                    {
                        use std::os::windows::fs::MetadataExt;
                        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
                        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                            return Err(invalid());
                        }
                    }
                    if meta.is_symlink() && path != dir && trusted_alias(&path) {
                        continue;
                    }
                    if !meta.is_dir() || meta.is_symlink() {
                        return Err(invalid());
                    }
                }
                _ => {}
            }
        }
        Self::resolve(dir)
    }

    // A rename need not destroy a live Unix control socket. Only consider
    // the original inode in a trusted parent, never its former spelling.
    #[cfg(unix)]
    pub(crate) fn renamed_sibling(&self) -> Option<Self> {
        use std::os::unix::fs::DirEntryExt;
        let parent = self.resolved.parent()?;
        if Self::required(parent).ok()?.resolved != parent {
            return None;
        }
        std::fs::read_dir(parent)
            .ok()?
            .flatten()
            .filter(|entry| entry.ino() == self.file.1 && entry.path() != self.resolved)
            .filter_map(|entry| Self::required(&entry.path()).ok())
            .find(|id| id.file == self.file && id.check_location().is_ok())
    }

    pub(super) fn resolve(dir: &Path) -> Result<Self, AppError> {
        let resolved = dir.canonicalize().map_err(|_| invalid())?;
        if !resolved.is_dir() {
            return Err(invalid());
        }
        let file = file_id(&resolved).map_err(|_| invalid())?;
        Ok(Self { resolved, file })
    }
}

// Only the three system-managed aliases at the macOS filesystem root may
// occur as ancestors. Their targets must be the matching real /private paths.
fn trusted_alias(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    if matches!(path.to_str(), Some("/tmp" | "/var" | "/etc")) {
        return path
            .canonicalize()
            .is_ok_and(|real| real == Path::new("/private").join(path.file_name().unwrap()));
    }
    let _ = path;
    false
}

#[cfg(unix)]
fn file_id(path: &Path) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = path.metadata()?;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(windows)]
fn file_id(path: &Path) -> std::io::Result<(u64, u64)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_READ_ATTRIBUTES,
    };
    let handle = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let mut id = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: handle stays open and id is writable throughout this call.
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut id) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((
        id.dwVolumeSerialNumber.into(),
        (u64::from(id.nFileIndexHigh) << 32) | u64::from(id.nFileIndexLow),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reject_core_strip_and_directory_replacement() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("policy");
        fs::create_dir(&path).unwrap();
        let original = DirectoryId::required(&path).unwrap();
        for suffix in [" ", "\u{2002}", "\u{1c}"] {
            let spaced = tmp.path().join(format!("policy{suffix}"));
            #[cfg(unix)]
            fs::create_dir(&spaced).unwrap();
            assert!(DirectoryId::required(&spaced).is_err());
        }
        fs::rename(&path, tmp.path().join("moved")).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(original != DirectoryId::required(&path).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn reject_linked_ancestors_even_when_the_leaf_is_real() {
        let tmp = tempfile::tempdir().unwrap();
        let link = tmp.path().join("link");
        fs::create_dir_all(tmp.path().join("real/policy")).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("real"), &link).unwrap();
        assert!(DirectoryId::required(&link.join("policy")).is_err());
        assert!(DirectoryId::required(&link.join("../real/policy")).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_verified_system_aliases_are_allowed_as_ancestors() {
        for alias in ["/tmp", "/etc", "/var"] {
            assert!(trusted_alias(Path::new(alias)));
            assert!(DirectoryId::required(Path::new(alias)).is_err());
        }
        let temp = tempfile::tempdir_in("/tmp").unwrap();
        DirectoryId::required(temp.path()).unwrap();
    }
}
