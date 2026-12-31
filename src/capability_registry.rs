//! Bounded application-local capabilities. A path from JS can select a prior
//! native attachment grant but cannot authorize a new file, parent or sibling.
use std::collections::VecDeque;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::commands::api_proxy::{api_request_from_state_for_caller, ApiCaller, ApiRequestInput};
use crate::error::{AppError, AppResult};
use crate::fs_guard::{self, VerifiedFile, WorkspaceRoot};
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
    fn expire(&mut self) {
        self.0
            .retain(|(_, _, issued, _)| issued.elapsed() < ARTIFACT_TTL);
    }
    pub fn grant(&mut self, epoch: Epoch, scope: &ArtifactGrant) -> AppResult<String> {
        self.expire();
        self.issue(epoch, scope.clone(), |s| s == scope)
    }
    pub fn resolve(&mut self, epoch: Epoch, nonce: &str) -> Option<ArtifactGrant> {
        self.expire();
        self.get(epoch, nonce).cloned()
    }
}

struct AttachmentGrant {
    selected: PathBuf,
    canonical: PathBuf,
    // Pin the identity across unlink/recreate as well as rename.
    original: File,
}

#[derive(Default)]
pub(crate) struct AttachmentRegistry(VecDeque<(Epoch, Instant, AttachmentGrant)>);

impl AttachmentRegistry {
    fn issue(&mut self, epoch: Epoch, path: &Path, private: &[PathBuf]) -> AppResult<()> {
        let opened = fs_guard::single_file(path, private)?;
        self.0.retain(|(_, _, a)| a.selected != path);
        self.0.push_front((
            epoch,
            Instant::now(),
            AttachmentGrant {
                selected: path.into(),
                canonical: opened.path,
                original: opened.file,
            },
        ));
        self.0.truncate(128);
        Ok(())
    }

    pub fn open(&self, epoch: Epoch, path: &Path, private: &[PathBuf]) -> AppResult<VerifiedFile> {
        let (_, _, grant) = self
            .0
            .iter()
            .find(|(e, t, a)| {
                *e == epoch && t.elapsed() < Duration::from_secs(3600) && a.selected == path
            })
            .ok_or_else(denied)?;
        let file = fs_guard::single_file(path, private)?;
        if file.path != grant.canonical
            || fs_guard::identity(&grant.original)? != fs_guard::identity(&file.file)?
        {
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

/// Ephemeral, read-only media access requires a recognized image signature.
pub(crate) struct MediaGrant {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}
impl MediaGrant {
    pub fn checked(path: &Path, private: &[PathBuf], limit: u64) -> AppResult<Self> {
        use std::io::Read;
        let file = fs_guard::single_file(path, private)?.file;
        if file.metadata()?.len() > limit {
            return Err(denied());
        }
        let mut bytes = Vec::new();
        file.take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(denied());
        }
        let mime = match bytes.as_slice() {
            [0x89, b'P', b'N', b'G', 13, 10, 26, 10, ..] => "image/png",
            [0xff, 0xd8, 0xff, ..] => "image/jpeg",
            [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => "image/gif",
            [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
            [b'B', b'M', ..] if bytes.len() >= 26 => "image/bmp",
            [b'I', b'I', 42, 0, ..] | [b'M', b'M', 0, 42, ..] => "image/tiff",
            [0, 0, 1, 0, ..] if bytes.len() >= 22 => "image/x-icon",
            [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f' | b's', ..] => "image/avif",
            [_, _, _, _, b'f', b't', b'y', b'p', b'h', b'e', b'i', b'c' | b'x', ..] => "image/heic",
            _ => return Err(denied()),
        };
        Ok(Self { mime, bytes })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attachment_cannot_change_file_or_epoch_and_media_sniffs_bytes() {
        let d = tempfile::tempdir().unwrap();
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
        reg.0[0].2 -= ARTIFACT_TTL;
        assert!(reg.resolve(epoch, &key).is_none());
        assert!(reg.0.len() < 2);
    }
}
