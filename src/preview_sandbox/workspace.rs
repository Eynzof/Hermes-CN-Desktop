//! A session id is a selector, never a filesystem boundary.
use super::{AppResult, AppState, PreviewSandboxHandle};
use crate::capability_registry::{authenticated_get, context, denied, private_dirs, Epoch};
use crate::connection::require_local_filesystem;
use crate::fs_guard::WorkspaceRoot;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceRootInput {
    pub session_id: String,
    pub profile: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePreviewRoot {
    pub base_url: String,
    pub nonce: String,
}

impl PreviewSandboxHandle {
    // Native-only entry point for headless listeners without AppState.
    pub fn register_workspace_root(&self, root: &Path) -> AppResult<WorkspacePreviewRoot> {
        self.register_checked_root(WorkspaceRoot::checked(root, &[])?, Epoch::default())
    }

    fn register_checked_root(
        &self,
        root: WorkspaceRoot,
        epoch: Epoch,
    ) -> AppResult<WorkspacePreviewRoot> {
        let nonce = self.roots.lock()?.register(root, epoch)?;
        Ok(WorkspacePreviewRoot {
            base_url: format!("{}/w/{nonce}", self.base_url()),
            nonce,
        })
    }
}

pub(crate) fn workspace(state: &AppState, grant: &str) -> AppResult<WorkspaceRoot> {
    let (handle, epoch) = context(state)?;
    require_local_filesystem(state.inner.lock()?.connection_mode, "工作区预览")?;
    let root = handle
        .roots
        .lock()?
        .lookup(grant, epoch)
        .ok_or_else(denied)?;
    Ok(root)
}

#[tauri::command]
pub async fn register_workspace_preview_root<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, AppState>,
    input: WorkspaceRootInput,
) -> AppResult<WorkspacePreviewRoot> {
    let (handle, epoch) = context(&state)?;
    require_local_filesystem(state.inner.lock()?.connection_mode, "工作区预览")?;
    let id = input.session_id;
    if id.is_empty()
        || id.len() > 512
        || id.contains(['/', '\\', '%'])
        || id == "."
        || id == ".."
        || id.chars().any(char::is_control)
    {
        return Err(denied());
    }
    let row = authenticated_get(
        &app,
        &state,
        &input.profile,
        format!("/api/sessions/{}", urlencoding::encode(&id)),
    )
    .await?;
    if row["id"] != id || row["profile"] != input.profile {
        return Err(denied());
    }
    let cwd = row["cwd"].as_str().ok_or_else(denied)?.to_owned();
    let private = private_dirs(&state)?;
    let root =
        tokio::task::spawn_blocking(move || WorkspaceRoot::checked(Path::new(&cwd), &private))
            .await
            .map_err(|_| denied())??;
    if context(&state)?.1 != epoch {
        return Err(denied());
    }
    handle.register_checked_root(root, epoch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capability_registry::RootRegistry;
    #[test]
    fn roots_are_bounded_and_epoch_scoped() {
        let dir = tempfile::tempdir().unwrap();
        let mut roots = RootRegistry::default();
        let root = |i: u32| {
            let path = dir.path().join(i.to_string());
            std::fs::create_dir_all(&path).unwrap();
            WorkspaceRoot::checked(&path, &[]).unwrap()
        };
        let epoch = Epoch(0, 0);
        let first = roots.register(root(0), epoch).unwrap();
        let second = roots.register(root(1), epoch).unwrap();
        for i in 2..64 {
            roots.register(root(i), epoch).unwrap();
        }
        roots.lookup(&first, epoch).unwrap();
        roots.register(root(64), epoch).unwrap();
        assert!(roots.lookup(&second, epoch).is_none());
        assert!(roots.lookup(&first, Epoch(1, 0)).is_none());
        assert_eq!(roots.register(root(0), epoch).unwrap(), first);
    }
}
