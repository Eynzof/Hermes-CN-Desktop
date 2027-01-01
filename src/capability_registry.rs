//! Bounded application-local capabilities. A path from JS can select a prior
//! native attachment grant but cannot authorize a new file, parent or sibling.
use std::collections::VecDeque;
#[cfg(unix)]
use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::commands::api_proxy::{api_request_from_state_for_caller, ApiCaller, ApiRequestInput};
use crate::error::{AppError, AppResult};
use crate::fs_guard::{self, SingleFileAccess, VerifiedFile, WorkspaceRoot};
use crate::preview_sandbox::{generate_nonce, PreviewSandboxHandle};
use crate::state::{AppState, AppStateInner};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Epoch(pub u64, pub u64);

impl From<&AppStateInner> for Epoch {
    fn from(inner: &AppStateInner) -> Self {
        Self(inner.backend_generation, inner.profile_generation)
    }
}

pub(crate) fn denied() -> AppError {
    AppError::OriginViolation("预览授权无效或已过期，请重新打开".into())
}

pub(crate) fn context(state: &AppState) -> AppResult<(PreviewSandboxHandle, Epoch)> {
    let inner = state.inner.lock()?;
    Ok((
        inner.preview_sandbox.clone().ok_or(AppError::NotReady)?,
        Epoch::from(&*inner),
    ))
}

pub(crate) fn private_dirs(state: &AppState) -> AppResult<[PathBuf; 3]> {
    let (home, base) = {
        let inner = state.inner.lock()?;
        (
            PathBuf::from(&inner.hermes_home),
            PathBuf::from(&inner.hermes_home_base),
        )
    };
    Ok([home, base, crate::process::runtime::runtime_root()])
}

pub(crate) async fn authenticated_get<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
    profile: &str,
    path: String,
) -> AppResult<serde_json::Value> {
    if !crate::profile_name::is_valid_profile_name(profile) {
        return Err(denied());
    }
    let owner = {
        let inner = state.inner.lock()?;
        crate::commands::profiles::require_profile(&inner, profile)?;
        crate::process::ws_dialer::BackendSnapshot::capture(&inner)
    };
    let result = api_request_from_state_for_caller(
        app,
        ApiRequestInput {
            allow_model_endpoint: false,
            path: format!("{path}?profile={}", urlencoding::encode(profile)),
            method: None,
            headers: None,
            body: None,
        },
        state,
        ApiCaller::NativeDesktop,
    )
    .await?;
    owner.check(state)?;
    if !result.ok {
        return Err(denied());
    }
    serde_json::from_str(&result.body).map_err(|_| denied())
}

pub(crate) struct Registry<T, const LIMIT: usize>(VecDeque<(String, Epoch, Instant, T)>);

impl<T, const LIMIT: usize> Default for Registry<T, LIMIT> {
    fn default() -> Self {
        Self(VecDeque::new())
    }
}

impl<T, const LIMIT: usize> Registry<T, LIMIT> {
    fn issue(&mut self, epoch: Epoch, value: T, matches: impl Fn(&T) -> bool) -> AppResult<String> {
        let nonce = if let Some(i) = self
            .0
            .iter()
            .position(|(_, e, _, v)| *e == epoch && matches(v))
        {
            self.0.remove(i).unwrap().0
        } else {
            generate_nonce()?
        };
        self.0
            .push_front((nonce.clone(), epoch, Instant::now(), value));
        self.0.truncate(LIMIT);
        Ok(nonce)
    }
    fn get(&mut self, epoch: Epoch, key: &str) -> Option<&T> {
        let i = self.0.iter().position(|(nonce, e, _, _)| {
            *e == epoch
                && crate::preview_sandbox::constant_time_eq(nonce.as_bytes(), key.as_bytes())
        })?;
        let item = self.0.remove(i)?;
        self.0.push_front(item);
        self.0.front().map(|item| &item.3)
    }
}

pub(crate) type RootRegistry = Registry<WorkspaceRoot, 64>;
impl RootRegistry {
    pub fn register(&mut self, root: WorkspaceRoot, epoch: Epoch) -> AppResult<String> {
        let path = root.path.clone();
        self.issue(epoch, root, |r| r.path == path)
    }
    pub fn lookup(&mut self, key: &str, epoch: Epoch) -> Option<WorkspaceRoot> {
        self.get(epoch, key).cloned()
    }
}

#[derive(Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactGrant {
    pub profile: String,
    pub slug: String,
    pub version: u64,
}

pub(crate) type ArtifactGrantRegistry = Registry<ArtifactGrant, 512>;
const ARTIFACT_TTL: Duration = Duration::from_secs(300);
impl ArtifactGrantRegistry {
    fn expire(&mut self, now: Instant) {
        self.0
            .retain(|(_, _, issued, _)| now.duration_since(*issued) < ARTIFACT_TTL);
    }
    pub fn grant(&mut self, epoch: Epoch, scope: &ArtifactGrant) -> AppResult<String> {
        self.expire(Instant::now());
        self.issue(epoch, scope.clone(), |s| s == scope)
    }
    pub fn resolve(&mut self, epoch: Epoch, nonce: &str) -> Option<ArtifactGrant> {
        self.expire(Instant::now());
        self.get(epoch, nonce).cloned()
    }
}

struct AttachmentGrant {
    selected: PathBuf,
    canonical: PathBuf,
    // Pin Unix inodes against reuse. A retained Windows handle can block
    // the user's own editor, so keep the volume/index and creation time.
    #[cfg(unix)]
    original: File,
    #[cfg(windows)]
    original: ((u64, u64), std::time::SystemTime),
}

#[derive(Default)]
pub(crate) struct AttachmentRegistry(VecDeque<(Epoch, Instant, AttachmentGrant)>);

impl AttachmentRegistry {
    fn expire(&mut self) {
        let now = Instant::now();
        self.0.retain(|(_, expires, _)| *expires > now);
    }

    fn issue(&mut self, epoch: Epoch, path: &Path, private: &[PathBuf]) -> AppResult<()> {
        self.expire();
        let opened = fs_guard::single_file(path, private, SingleFileAccess::NativeSelection)?;
        self.0.retain(|(_, _, a)| a.selected != path);
        self.0.push_front((
            epoch,
            Instant::now() + Duration::from_secs(3600),
            AttachmentGrant {
                selected: path.into(),
                canonical: opened.path,
                #[cfg(unix)]
                original: opened.file,
                #[cfg(windows)]
                original: (
                    fs_guard::identity(&opened.file)?,
                    opened.file.metadata()?.created()?,
                ),
            },
        ));
        self.0.truncate(128);
        Ok(())
    }

    pub fn open(
        &mut self,
        epoch: Epoch,
        path: &Path,
        private: &[PathBuf],
    ) -> AppResult<VerifiedFile> {
        self.expire();
        let (_, _, grant) = self
            .0
            .iter()
            .find(|(e, _, a)| *e == epoch && a.selected == path)
            .ok_or_else(denied)?;
        let file = fs_guard::single_file(path, private, SingleFileAccess::NativeSelection)?;
        #[cfg(unix)]
        let same = fs_guard::identity(&grant.original)? == fs_guard::identity(&file.file)?;
        #[cfg(windows)]
        let same = grant.original
            == (
                fs_guard::identity(&file.file)?,
                file.file.metadata()?.created()?,
            );
        if file.path != grant.canonical || !same {
            return Err(denied());
        }
        Ok(file)
    }
}

// Only native selection callbacks call this. No corresponding IPC command.
pub(crate) fn grant_attachments(
    state: &AppState,
    selection_epoch: Option<Epoch>,
    paths: impl IntoIterator<Item = impl AsRef<Path>>,
) -> AppResult<()> {
    let (handle, epoch) = context(state)?;
    if selection_epoch.is_some_and(|selected| selected != epoch) {
        return Err(denied());
    }
    let private = private_dirs(state)?;
    for path in paths.into_iter().take(128) {
        // Directories and unreadable entries do not cancel the other selections.
        let _ = handle
            .attachments
            .lock()?
            .issue(epoch, path.as_ref(), &private);
    }
    Ok(())
}

// BMP and ICO have very short signatures. Check the full envelope and
// dimensions without decoding or allocating a bitmap based on untrusted sizes.
fn le32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

struct Dib {
    header_len: usize,
    width: u32,
    height: u32,
    pixel_bytes: u64,
}

fn dib_layout(data: &[u8]) -> Option<Dib> {
    data.get(..12)?;
    let header_len = le32(data, 0) as usize;
    data.get(..header_len)?;
    let word = |at: usize| u16::from_le_bytes([data[at], data[at + 1]]);
    let (w, h, planes, bits, compression) = match header_len {
        12 => (word(4) as i32, word(6) as i32, word(8), word(10), 0),
        40 | 52 | 56 | 108 | 124 => (
            le32(data, 4) as i32,
            le32(data, 8) as i32,
            word(12),
            word(14),
            le32(data, 16),
        ),
        _ => return None,
    };
    if w <= 0 || h == 0 || h == i32::MIN || planes != 1 {
        return None;
    }
    let width = w as u32;
    let height = h.unsigned_abs();
    let pixel_bytes = match (compression, bits) {
        (0, 1 | 4 | 8 | 16 | 24 | 32) | (3 | 6, 16 | 32) => {
            let stride = (u64::from(width) * u64::from(bits)).div_ceil(32) * 4;
            stride.checked_mul(u64::from(height))?
        }
        (1, 8) | (2, 4) if h > 0 => u64::from(le32(data, 20)),
        _ => return None,
    };
    (pixel_bytes > 0).then_some(Dib {
        header_len,
        width,
        height,
        pixel_bytes,
    })
}

fn valid_bmp(data: &[u8]) -> bool {
    if data.len() < 26 || le32(data, 2) as usize != data.len() || data[6..10] != [0; 4] {
        return false;
    }
    let offset = le32(data, 10) as usize;
    dib_layout(&data[14..]).is_some_and(|dib| {
        offset >= 14 + dib.header_len
            && offset < data.len()
            && dib.pixel_bytes <= (data.len() - offset) as u64
    })
}

fn valid_icon(data: &[u8]) -> bool {
    if data.len() < 6 {
        return false;
    }
    let count = usize::from(u16::from_le_bytes([data[4], data[5]]));
    let end = 6 + 16 * count;
    if count == 0 || end > data.len() {
        return false;
    }
    data[6..end].as_chunks::<16>().0.iter().all(|entry| {
        let offset = le32(entry, 12) as usize;
        let size = le32(entry, 8) as usize;
        if entry[3] != 0
            || u16::from_le_bytes([entry[4], entry[5]]) > 1
            || !matches!(
                u16::from_le_bytes([entry[6], entry[7]]),
                0 | 1 | 4 | 8 | 16 | 24 | 32
            )
            || offset < end
        {
            return false;
        }
        let Some(payload) = data.get(offset..).and_then(|tail| tail.get(..size)) else {
            return false;
        };
        let dimension = |n: u8| if n == 0 { 256 } else { u32::from(n) };
        let (w, h) = (dimension(entry[0]), dimension(entry[1]));
        if payload.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") {
            return payload.len() >= 33
                && payload[16..20] == w.to_be_bytes()
                && payload[20..24] == h.to_be_bytes();
        }
        // ICO's DIB height includes both the color and transparency masks.
        dib_layout(payload).is_some_and(|dib| {
            dib.width == w
                && dib.height == h * 2
                && dib.pixel_bytes / 2 <= (size - dib.header_len) as u64
        })
    })
}

/// Ephemeral, read-only media access requires a recognized image signature.
pub(crate) struct MediaGrant {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}
impl MediaGrant {
    pub fn checked(path: &Path, private: &[PathBuf], limit: u64) -> AppResult<Self> {
        use std::io::Read;
        let file = fs_guard::single_file(path, private, SingleFileAccess::Media)?.file;
        if file.metadata()?.len() > limit {
            return Err(denied());
        }
        let mut bytes = Vec::new();
        file.take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(denied());
        }
        Self::from_bytes(bytes)
    }

    fn from_bytes(bytes: Vec<u8>) -> AppResult<Self> {
        let mime = match bytes.as_slice() {
            [0x89, b'P', b'N', b'G', 13, 10, 26, 10, ..] => "image/png",
            [0xff, 0xd8, 0xff, ..] => "image/jpeg",
            [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => "image/gif",
            [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
            [b'B', b'M', ..] if valid_bmp(&bytes) => "image/bmp",
            [b'I', b'I', 42, 0, ..] | [b'M', b'M', 0, 42, ..] => "image/tiff",
            [0, 0, 1, 0, ..] if valid_icon(&bytes) => "image/x-icon",
            [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f' | b's', ..] => "image/avif",
            _ if crate::image_transcode::is_heic_isobmff(&bytes) => "image/heic",
            _ => return Err(denied()),
        };
        Ok(Self { mime, bytes })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attachment_lookup_releases_expired_selections() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("attachment.txt");
        std::fs::write(&path, b"chosen").unwrap();
        let epoch = Epoch::default();
        let mut registry = AttachmentRegistry::default();
        registry.issue(epoch, &path, &[]).unwrap();
        registry.0[0].1 = Instant::now();
        assert!(registry.open(epoch, &path, &[]).is_err());
        assert!(registry.0.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn selection_does_not_block_exclusive_windows_access() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("picked.txt");
        std::fs::write(&path, b"chosen").unwrap();
        let mut registry = AttachmentRegistry::default();
        let epoch = Epoch::default();
        registry.issue(epoch, &path, &[]).unwrap();
        drop(
            std::fs::File::options()
                .read(true)
                .share_mode(0)
                .open(&path)
                .unwrap(),
        );
        assert!(registry.open(epoch, &path, &[]).is_ok());
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, b"replacement").unwrap();
        assert!(registry.open(epoch, &path, &[]).is_err());
    }

    fn bmp() -> Vec<u8> {
        // One red, 24-bit pixel with its row padded to four bytes.
        let mut bytes = vec![0; 58];
        bytes[0..2].copy_from_slice(b"BM");
        bytes[2] = 58;
        bytes[10] = 54;
        bytes[14] = 40;
        bytes[18] = 1;
        bytes[22] = 1;
        bytes[26] = 1;
        bytes[28] = 24;
        bytes[34] = 4;
        bytes[56] = 255;
        bytes
    }

    #[test]
    fn media_bmp_checks_header_geometry_and_pixel_bounds() {
        let inspect = |bytes: &[u8]| MediaGrant::from_bytes(bytes.to_vec());
        assert!(inspect(b"BM_SECRET_TOKEN_LINE_OVER_26_BYTES").is_err());
        assert_eq!(inspect(&bmp()).unwrap().mime, "image/bmp");
        for (offset, value) in [
            (2, 56),
            (6, 1),
            (10, 12),
            (10, 58),
            (14, 39),
            (18, 0),
            (22, 0),
            (26, 2),
            (28, 0),
            (18, 200),
        ] {
            let mut bad = bmp();
            bad[offset] = value;
            assert!(inspect(&bad).is_err(), "offset {offset}");
        }
    }

    #[test]
    fn media_icon_checks_count_directory_and_image_ranges() {
        let inspect = |bytes: &[u8]| MediaGrant::from_bytes(bytes.to_vec());
        let mut icon = vec![
            0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 24, 0, 48, 0, 0, 0, 22, 0, 0, 0,
        ];
        icon.extend_from_slice(&bmp()[14..]);
        icon[30] = 2; // XOR and AND masks
        icon.extend_from_slice(&[0; 4]);
        assert_eq!(inspect(&icon).unwrap().mime, "image/x-icon");
        for (offset, value) in [
            (0, 1),
            (2, 2),
            (4, 0),
            (4, 5),
            (9, 1),
            (14, 0),
            (14, 49),
            (18, 21),
            (21, 255),
        ] {
            let mut bad = icon.clone();
            bad[offset] = value;
            assert!(inspect(&bad).is_err(), "offset {offset}");
        }
    }

    #[test]
    fn media_denies_hidden_ancestors_including_unlisted_directories() {
        let dir = tempfile::Builder::new().prefix("media-").tempdir().unwrap();
        for name in [".1password", ".local", ".cache", ".ssh", ".hermes"] {
            let parent = dir.path().join(name).join("screenshots");
            std::fs::create_dir_all(&parent).unwrap();
            let file = parent.join("photo.bmp");
            std::fs::write(&file, bmp()).unwrap();
            assert!(MediaGrant::checked(&file, &[], 1024).is_err(), "{name}");
        }
    }

    #[test]
    fn attachment_cannot_change_file_or_epoch_and_media_sniffs_bytes() {
        let d = tempfile::Builder::new().prefix("media-").tempdir().unwrap();
        let path = d.path().join("photo.png");
        std::fs::write(&path, b"ordinary bytes").unwrap();
        let mut registry = AttachmentRegistry::default();
        let epoch = Epoch::default();
        assert!(registry.open(epoch, &path, &[]).is_err());
        registry.issue(epoch, &path, &[]).unwrap();
        assert!(registry.open(epoch, &path, &[]).is_ok());
        assert!(registry.open(Epoch(1, 0), &path, &[]).is_err());
        assert!(MediaGrant::checked(&path, &[], 1024).is_err());
        std::fs::rename(&path, d.path().join("old")).unwrap();
        std::fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();
        assert!(registry.open(epoch, &path, &[]).is_err());
        assert_eq!(
            MediaGrant::checked(&path, &[], 1024).unwrap().mime,
            "image/png"
        );
        assert!(MediaGrant::checked(&path, &[d.path().into()], 1024).is_err());
        let photo = d.path().join("sample.bmp");
        std::fs::write(&photo, b"BM_SECRET_TOKEN_LINE_OVER_26_BYTES").unwrap();
        assert!(MediaGrant::checked(&photo, &[], 1024).is_err());
        std::fs::write(&photo, bmp()).unwrap();
        assert_eq!(
            MediaGrant::checked(&photo, &[], 1024).unwrap().mime,
            "image/bmp"
        );
        #[cfg(unix)]
        {
            let hidden = d.path().join(".cache");
            std::fs::create_dir(&hidden).unwrap();
            let real = hidden.join("photo.bmp");
            std::fs::write(&real, bmp()).unwrap();
            let alias = d.path().join("visible.bmp");
            std::os::unix::fs::symlink(&real, &alias).unwrap();
            assert!(MediaGrant::checked(&alias, &[], 1024).is_err());
            let hidden_alias = hidden.join("link.bmp");
            std::os::unix::fs::symlink(photo, &hidden_alias).unwrap();
            assert!(MediaGrant::checked(&hidden_alias, &[], 1024).is_err());
        }
    }
    #[test]
    fn native_selection_may_upload_remotely_but_never_change_owner() {
        use tauri::Manager;
        let state = AppState::new();
        let sandbox = PreviewSandboxHandle::dummy_for_tests(false);
        {
            let mut inner = state.inner.lock().unwrap();
            inner.preview_sandbox = Some(sandbox);
            inner.connection_mode = crate::connection::ConnectionMode::Remote;
        }
        let app = tauri::test::mock_app();
        app.manage(state);
        let state = app.state::<AppState>();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("picked.txt");
        std::fs::write(&path, "selected").unwrap();
        let input = || crate::commands::preview::AttachmentInput {
            path: path.to_string_lossy().into_owned(),
        };
        let read = || crate::commands::preview::read_attachment_data_url(input(), state.clone());
        assert!(read().is_err());
        let epoch = context(&state).unwrap().1;
        grant_attachments(&state, Some(epoch), [&path]).unwrap();
        assert_eq!(read().unwrap(), "data:text/plain;base64,c2VsZWN0ZWQ=");
        state.inner.lock().unwrap().profile_generation += 1;
        assert!(read().is_err());
        assert!(grant_attachments(&state, Some(epoch), [&path]).is_err());
        grant_attachments(&state, None, [&path]).unwrap();
        assert!(read().is_ok());
    }

    #[test]
    fn grants_expire_and_never_cross_owners() {
        let mut reg = ArtifactGrantRegistry::default();
        let epoch = Epoch::default();
        let mut scope = ArtifactGrant {
            profile: "alpha".into(),
            slug: "demo".into(),
            version: 1,
        };
        let key = reg.grant(epoch, &scope).unwrap();
        scope.profile = "beta".into();
        assert_ne!(key, reg.grant(epoch, &scope).unwrap());
        assert_eq!(reg.resolve(epoch, &key).unwrap().profile, "alpha");
        assert!(reg.resolve(Epoch(0, 1), &key).is_none());
        // A fresh Windows runner may have less uptime than this TTL.
        reg.expire(Instant::now() + ARTIFACT_TTL);
        assert!(reg.resolve(epoch, &key).is_none());
        assert!(reg.0.len() < 2);
    }

    #[test]
    fn media_grant_aligns_heif_brands_and_rejects_miaf_avif_or_video() {
        for valid_heif in [
            b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic".as_slice(),
            b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic".as_slice(),
            b"\x00\x00\x00\x18ftypmsf1\x00\x00\x00\x00msf1hevc".as_slice(),
            b"\x00\x00\x00\x18ftypmiaf\x00\x00\x00\x00mif1heic".as_slice(),
        ] {
            assert_eq!(
                MediaGrant::from_bytes(valid_heif.to_vec()).unwrap().mime,
                "image/heic"
            );
        }
        assert_eq!(
            MediaGrant::from_bytes(
                b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf".to_vec()
            )
            .unwrap()
            .mime,
            "image/avif"
        );
        for rejected in [
            b"\x00\x00\x00\x1cftypmiaf\x00\x00\x00\x00avifmif1heic".as_slice(),
            b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00mp42hevcmif1".as_slice(),
            b"\x00\x00\x00\x1cftypisom\x00\x00\x00\x00isomhevcmp41".as_slice(),
        ] {
            assert!(
                MediaGrant::from_bytes(rejected.to_vec()).is_err(),
                "expected denied for {rejected:?}"
            );
        }
    }
}
