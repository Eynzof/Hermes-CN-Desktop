use tauri::State;

use crate::error::AppError;
use crate::local_gateways::{
    discover_local_ecosystem, read_allowlisted_env_key, LocalDiscoveryResult,
};
use crate::state::AppState;

#[tauri::command]
pub async fn local_gateways_discover(
    state: State<'_, AppState>,
) -> Result<LocalDiscoveryResult, AppError> {
    let hermes_home = state
        .inner
        .lock()
        .ok()
        .map(|inner| inner.hermes_home.clone())
        .filter(|s| !s.trim().is_empty());
    Ok(discover_local_ecosystem(hermes_home).await)
}

#[tauri::command]
pub async fn import_allowlisted_env_key(env_var: String) -> Result<Option<String>, AppError> {
    read_allowlisted_env_key(&env_var)
}
