//! Explicit profile on every command. Never probe the host for a remote or
//! externally attached runtime: it does not own the desktop profile tree.
use crate::{
    connection::ConnectionMode,
    external_memory_bridge::{
        self as memory, Agent, Bridge, FileInfo, Preview, Result, Session, Sources, Status,
    },
    state::AppState,
};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{Arc, LazyLock},
};
use tauri::State;
use tokio::sync::Mutex;

const DISABLED: &str = "跨工具记忆只支持桌面端本机托管模式";
const FAILURE: &str = "跨工具记忆操作失败，请重试";
static SESSION: LazyLock<Arc<Mutex<Session>>> = LazyLock::new(Default::default);

fn managed(state: &AppState, profile: &str) -> Result<(PathBuf, u64)> {
    let inner = state.inner.lock().map_err(|_| DISABLED)?;
    if inner.connection_mode != ConnectionMode::Managed
        || inner.api_base_url.is_empty()
        || inner.dashboard_restart_in_flight
    {
        return Err(DISABLED);
    }
    super::profiles::require_profile(&inner, profile).map_err(|_| "隔离网关仅支持默认档案")?;
    Ok((
        PathBuf::from(&inner.hermes_home_base),
        inner.backend_generation,
    ))
}

fn context(base: PathBuf, profile: &str) -> Result<Bridge> {
    let home = dirs::home_dir().ok_or("无法定位本机用户目录")?;
    Bridge::new(
        base,
        profile,
        Sources::from_home(&home, |name| std::env::var_os(name).map(PathBuf::from)),
    )
}

async fn run<T: Send + 'static>(
    state: &AppState,
    profile: String,
    operation: impl FnOnce(&Bridge, &mut Session) -> Result<T> + Send + 'static,
) -> Result<T> {
    let scope = managed(state, &profile)?;
    let mut session = SESSION.clone().lock_owned().await;
    if scope != managed(state, &profile)? {
        return Err(DISABLED);
    }
    let base = scope.0.clone();
    let target = profile.clone();
    let result =
        tokio::task::spawn_blocking(move || operation(&context(base, &target)?, &mut session))
            .await
            .map_err(|_| FAILURE)?;
    if scope != managed(state, &profile)? {
        return Err(DISABLED);
    }
    result
}

#[derive(Serialize)]
pub struct Discovery {
    enabled: bool,
    agents: Vec<Agent>,
}

#[tauri::command]
pub async fn external_memory_discover(
    state: State<'_, AppState>,
    target_profile: String,
) -> Result<Discovery> {
    discover(&state, target_profile).await
}

async fn discover(state: &AppState, target_profile: String) -> Result<Discovery> {
    if managed(state, "default").is_err() {
        return Ok(Discovery {
            enabled: false,
            agents: vec![],
        });
    }
    run(state, target_profile, |bridge, _| {
        Ok(Discovery {
            enabled: true,
            agents: bridge.discover(),
        })
    })
    .await
}

#[tauri::command]
pub async fn external_memory_files(
    state: State<'_, AppState>,
    target_profile: String,
    agent: Agent,
) -> Result<Vec<FileInfo>> {
    run(&state, target_profile, move |bridge, session| {
        bridge.files(session, agent)
    })
    .await
}

#[tauri::command]
pub async fn external_memory_preview(
    state: State<'_, AppState>,
    target_profile: String,
    file_ids: Vec<String>,
) -> Result<Preview> {
    run(&state, target_profile, move |bridge, session| {
        bridge.preview(session, file_ids)
    })
    .await
}

#[tauri::command]
pub async fn external_memory_connect(
    state: State<'_, AppState>,
    target_profile: String,
    preview_id: String,
) -> Result<Status> {
    run(&state, target_profile, move |bridge, session| {
        bridge.connect(session, &preview_id)
    })
    .await
}

#[tauri::command]
pub async fn external_memory_refresh(
    state: State<'_, AppState>,
    target_profile: String,
) -> Result<Status> {
    run(&state, target_profile, |bridge, _| bridge.refresh()).await
}

#[tauri::command]
pub async fn external_memory_remove(
    state: State<'_, AppState>,
    target_profile: String,
    file_id: String,
) -> Result<Status> {
    run(&state, target_profile, move |bridge, session| {
        bridge.remove(session, &file_id)
    })
    .await
}

#[tauri::command]
pub async fn external_memory_disconnect(
    state: State<'_, AppState>,
    target_profile: String,
) -> Result<Status> {
    run(&state, target_profile, |bridge, session| {
        bridge.disconnect(session)
    })
    .await
}

#[tauri::command]
pub async fn inspect_workspace_git_handoff(
    state: State<'_, AppState>,
    target_profile: String,
    workspace_path: PathBuf,
) -> Result<String> {
    let scope = managed(&state, &target_profile)?;
    run(&state, target_profile.clone(), |bridge, _| bridge.target()).await?;
    let summary = memory::inspect_workspace_git_handoff(&workspace_path).await?;
    if scope != managed(&state, &target_profile)? {
        return Err(DISABLED);
    }
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn attached_modes_never_reach_discovery_or_filesystem() {
        let state = AppState::new();
        for mode in [ConnectionMode::Local, ConnectionMode::Remote] {
            {
                let mut inner = state.inner.lock().unwrap();
                inner.api_base_url = "https://example.invalid".into();
                inner.connection_mode = mode;
            }
            let result = discover(&state, "default".into()).await.unwrap();
            assert!(!result.enabled && result.agents.is_empty());
            assert_eq!(
                run(&state, "default".into(), |_, _| -> Result<()> {
                    panic!("unexpected disk access")
                })
                .await,
                Err(DISABLED)
            );
        }
    }
}
