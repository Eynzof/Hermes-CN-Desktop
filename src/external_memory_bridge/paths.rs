//! Refuse aliases before probing. Never resolve an untrusted UNC or NT path first.
use super::Result;
use std::{
    fs::{self, Metadata, OpenOptions},
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

pub(super) fn local(path: &Path) -> bool {
    let raw = path.to_string_lossy().replace('\\', "/");
    // The drive prefix is a separate component. Only Windows has ADS.
    #[cfg(windows)]
    if path.components().any(
        |part| matches!(part, Component::Normal(name) if name.as_encoded_bytes().contains(&b':')),
    ) {
        return false;
    }
    path.is_absolute()
        && !raw.starts_with("//")
        && !raw.starts_with("/??/")
        && !raw
            .split('/')
            .any(|part| part.eq_ignore_ascii_case("GLOBALROOT"))
        && !path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
}

/// Stage 0 injects only lstat. In particular, no canonicalize, opening a
/// directory, or touching a nested marker until its parent passes.
pub(super) fn inspect(
    path: &Path,
    mut stat: impl FnMut(&Path) -> io::Result<Metadata>,
) -> Result<Option<Metadata>> {
    if !local(path) {
        return Err("只支持本机绝对路径");
    }
    let mut current = std::path::PathBuf::new();
    let mut result = None;
    for component in path.components() {
        current.push(component);
        if matches!(component, Component::Prefix(_) | Component::RootDir) {
            continue;
        }
        match stat(&current) {
            Ok(meta)
                if !meta.is_symlink() && (meta.is_dir() || current == path && meta.is_file()) =>
            {
                result = Some(meta)
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err("路径不可用或含链接"),
        }
    }
    Ok(result)
}

pub(super) fn check(path: &Path) -> Result<Option<Metadata>> {
    inspect(path, |p| fs::symlink_metadata(p))
}

pub(super) fn directory(path: &Path) -> Result<()> {
    if !check(path)?.is_some_and(|m| m.is_dir()) {
        return Err("本机目录不存在或不安全");
    }
    Ok(())
}

pub(super) fn contained(root: &Path, path: &Path) -> Result<PathBuf> {
    let root = root.canonicalize().map_err(|_| "无法确认根目录")?;
    let canonical = path.canonicalize().map_err(|_| "无法确认文件位置")?;
    if !canonical.starts_with(&root) || canonical == root {
        return Err("文件超出授权目录");
    }
    Ok(canonical)
}

/// Cap reads on the open handle too: the file can grow after stat.
pub(super) fn read(root: &Path, path: &Path, limit: usize) -> Result<Vec<u8>> {
    let before = check(path)?
        .filter(|m| !m.is_symlink() && m.is_file())
        .ok_or("文件不存在或类型不支持")?;
    let expected = contained(root, path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    windows::check_placeholder(path, &before)?;
    // The content handle must allow Cloud Files to hydrate a placeholder.
    let file = options.open(path).map_err(|_| "文件无法打开")?;
    #[cfg(windows)]
    windows::check_handle(&file, &expected)?;
    let meta = file.metadata().map_err(|_| "文件不可用")?;
    if meta.is_symlink() || !meta.is_file() || meta.len() != before.len() {
        return Err("文件已变化");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.dev() != before.dev() || meta.ino() != before.ino() || meta.nlink() != 1 {
            return Err("文件已替换或含硬链接");
        }
    }
    if contained(root, path)? != expected {
        return Err("文件已替换");
    }
    let mut bytes = Vec::new();
    file.take(limit as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "文件无法读取")?;
    Ok(bytes)
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        fs::File,
        os::windows::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
    };
    use windows_sys::Win32::{
        Storage::FileSystem::{
            FileAttributeTagInfo, GetFileInformationByHandleEx, GetFinalPathNameByHandleW,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES,
        },
        System::SystemServices::{
            IO_REPARSE_TAG_CLOUD, IO_REPARSE_TAG_CLOUD_MASK, IO_REPARSE_TAG_ONEDRIVE,
        },
    };

    fn cloud_tag(tag: u32) -> bool {
        tag & !IO_REPARSE_TAG_CLOUD_MASK == IO_REPARSE_TAG_CLOUD || tag == IO_REPARSE_TAG_ONEDRIVE
    }

    fn check_tag(file: &File) -> Result<()> {
        let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
        // SAFETY: file owns the borrowed handle and info is the requested fixed-size output.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileAttributeTagInfo,
                std::ptr::from_mut(&mut info).cast(),
                size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        };
        if ok == 0
            || info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
                && !cloud_tag(info.ReparseTag)
        {
            return Err("文件不可用或含链接");
        }
        Ok(())
    }

    pub(super) fn check_placeholder(path: &Path, before: &Metadata) -> Result<()> {
        if before.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            // Inspect the tag without following the reparse point or requesting data.
            let attributes = OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)
                .map_err(|_| "无法确认文件类型")?;
            check_tag(&attributes)?;
        }
        Ok(())
    }

    pub(super) fn check_handle(file: &File, expected: &Path) -> Result<()> {
        check_tag(file)?;
        // Match the exact canonical path already checked against the authorized root.
        let expected = expected.as_os_str().encode_wide();
        let mut buf = vec![0u16; expected.clone().count() + 1];
        // SAFETY: file remains open and the buffer holds the supplied number of u16s.
        let len = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buf.as_mut_ptr(),
                buf.len() as u32,
                FILE_NAME_NORMALIZED,
            )
        } as usize;
        if len == 0 || len >= buf.len() || !expected.eq(buf[..len].iter().copied()) {
            return Err("文件超出授权目录或已替换");
        }
        Ok(())
    }

    #[test]
    fn only_cloud_variants_can_be_read_as_placeholders() {
        use windows_sys::Win32::System::SystemServices::{
            IO_REPARSE_TAG_CLOUD_F, IO_REPARSE_TAG_MOUNT_POINT, IO_REPARSE_TAG_SYMLINK,
        };
        assert!(cloud_tag(IO_REPARSE_TAG_CLOUD));
        assert!(cloud_tag(IO_REPARSE_TAG_CLOUD_F));
        assert!(cloud_tag(IO_REPARSE_TAG_ONEDRIVE));
        assert!(!cloud_tag(IO_REPARSE_TAG_SYMLINK));
        assert!(!cloud_tag(IO_REPARSE_TAG_MOUNT_POINT));
        assert!(!cloud_tag(0));
    }

    #[test]
    fn final_handle_must_match_the_checked_target() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.md");
        fs::write(&path, "safe").unwrap();
        let expected = contained(dir.path(), &path).unwrap();
        let file = File::open(&path).unwrap();
        check_handle(&file, &expected).unwrap();
        let other = tempfile::NamedTempFile::new().unwrap();
        assert!(check_handle(other.as_file(), &expected).is_err());
    }
}
