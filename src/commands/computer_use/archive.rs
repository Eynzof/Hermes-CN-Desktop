//! Extract only into a fresh, private directory. All regular files and directories
//! are complete before any link exists, so no archive entry can write through one.
use super::catalog::Package;
use flate2::read::GzDecoder;
use std::fs;
use std::io::{self, Cursor, Read};
#[cfg(unix)]
use std::path::Component;
use std::path::{Path, PathBuf};

const MAX_ENTRIES: usize = 4096;
const MAX_EXPANDED: u64 = 512 * 1024 * 1024;

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "驱动包包含不安全的路径或文件类型",
    )
}

fn relative(name: &str) -> io::Result<&Path> {
    // Apply Windows rules on all hosts, including alternate streams, DOS device
    // names and aliases introduced by trimming trailing dots or spaces.
    if name.is_empty() || name.starts_with('/') || name.contains(['\\', ':', '\0']) {
        return Err(invalid());
    }
    for part in name.split('/').filter(|p| !p.is_empty() && *p != ".") {
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        if part.ends_with(['.', ' '])
            || matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || matches!(
                stem.as_bytes(),
                [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']
            )
        {
            return Err(invalid());
        }
    }
    Ok(Path::new(name))
}

fn write_file(path: &Path, reader: impl Read, mode: u32, left: &mut u64) -> io::Result<()> {
    fs::create_dir_all(path.parent().ok_or_else(invalid)?)?;
    let mut file = fs::File::create_new(path)?;
    let size = io::copy(&mut reader.take(*left + 1), &mut file)?;
    *left = left.checked_sub(size).ok_or_else(invalid)?;
    if mode & 0o111 != 0 {
        executable(path)?;
    }
    Ok(())
}

fn executable(_path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(_path, fs::Permissions::from_mode(0o755))?;
    }
    Ok(())
}

fn unzip(bytes: &[u8], dest: &Path) -> io::Result<()> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    if zip.len() > MAX_ENTRIES {
        return Err(invalid());
    }
    let mut left = MAX_EXPANDED;
    for index in 0..zip.len() {
        let mut file = zip.by_index(index)?;
        let path = dest.join(relative(file.name())?);
        let mode = file.unix_mode().unwrap_or_default();
        if file.is_symlink() || !matches!(mode & 0o170000, 0 | 0o040000 | 0o100000) {
            return Err(invalid());
        }
        if file.is_dir() {
            fs::create_dir_all(path)?;
        } else {
            write_file(&path, &mut file, mode, &mut left)?;
        }
    }
    Ok(())
}

type Links = Vec<(PathBuf, PathBuf)>;

fn untar(bytes: &[u8], dest: &Path) -> io::Result<Links> {
    let mut tar = tar::Archive::new(GzDecoder::new(bytes));
    let mut links = Vec::new();
    let mut left = MAX_EXPANDED;
    for (index, entry) in tar.entries()?.enumerate() {
        if index >= MAX_ENTRIES {
            return Err(invalid());
        }
        let mut entry = entry?;
        let path = dest.join(relative(
            std::str::from_utf8(&entry.path_bytes()).map_err(|_| invalid())?,
        )?);
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(path)?;
        } else if kind.is_file() {
            let mode = entry.header().mode()?;
            write_file(&path, &mut entry, mode, &mut left)?;
        } else if kind.is_symlink() {
            fs::create_dir_all(path.parent().ok_or_else(invalid)?)?;
            let target = entry.link_name()?.ok_or_else(invalid)?.into_owned();
            links.push((path, target));
        } else {
            return Err(invalid());
        }
    }
    Ok(links)
}

#[cfg(not(unix))]
fn restore_links(_payload: &Path, links: Links) -> io::Result<()> {
    if links.is_empty() {
        Ok(())
    } else {
        Err(invalid())
    }
}

#[cfg(unix)]
fn restore_links(payload: &Path, links: Links) -> io::Result<()> {
    let app = payload.join("CuaDriver.app");
    for (path, target) in &links {
        let parent = path.parent().ok_or_else(invalid)?;
        let mut depth = parent
            .strip_prefix(&app)
            .map_err(|_| invalid())?
            .components()
            .count();
        if target.as_os_str().is_empty() || target.to_string_lossy().contains(['\\', ':']) {
            return Err(invalid());
        }
        // Only leading ".." components can ascend, and never past the app.
        // A later ".." could traverse a different parent via a chained link.
        let mut descending = false;
        for part in target.components() {
            match part {
                Component::CurDir => (),
                Component::ParentDir if !descending && depth > 0 => depth -= 1,
                Component::Normal(_) => descending = true,
                _ => return Err(invalid()),
            }
        }
        std::os::unix::fs::symlink(target, path)?;
    }
    for (path, _) in links {
        if !path.canonicalize()?.starts_with(app.canonicalize()?) {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(super) fn extract(bytes: &[u8], dest: &Path, package: &Package) -> io::Result<PathBuf> {
    fs::create_dir(dest)?;
    let links = if package.asset_name.ends_with(".zip") {
        unzip(bytes, dest)?;
        Vec::new()
    } else {
        untar(bytes, dest)?
    };
    let mut entries = fs::read_dir(dest)?;
    let first = entries.next().ok_or_else(invalid)??;
    let payload = if first.file_type()?.is_dir()
        && entries.next().is_none()
        && !dest.join(package.binary).is_file()
    {
        first.path()
    } else {
        dest.to_path_buf()
    };
    let binary = payload.join(package.binary);
    if !binary.is_file() || (!links.is_empty() && package.platform != "darwin") {
        return Err(invalid());
    }
    if payload.join("sdk").is_dir() {
        fs::remove_dir_all(payload.join("sdk"))?;
    }
    executable(&binary)?;
    restore_links(&payload, links)?;
    Ok(payload)
}
