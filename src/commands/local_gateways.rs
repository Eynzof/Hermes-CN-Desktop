use std::sync::OnceLock;
use std::time::Duration;

use tauri::State;

use crate::error::AppError;
use crate::local_gateways::{
    discover_local_ecosystem, read_allowlisted_env_key, LocalDiscoveryResult,
};
use crate::probe_cache::ProbeCache;
use crate::state::AppState;

const LOCAL_GATEWAYS_DISCOVER_TTL: Duration = Duration::from_secs(20);

fn local_gateways_cache() -> &'static ProbeCache<LocalDiscoveryResult> {
    static CACHE: OnceLock<ProbeCache<LocalDiscoveryResult>> = OnceLock::new();
    CACHE.get_or_init(|| ProbeCache::new(LOCAL_GATEWAYS_DISCOVER_TTL))
}

pub fn invalidate_local_gateways_cache() {
    local_gateways_cache().invalidate_all();
}

#[tauri::command]
pub async fn local_gateways_discover(
    force_refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<LocalDiscoveryResult, AppError> {
    let hermes_home = state
        .inner
        .lock()
        .ok()
        .map(|inner| inner.hermes_home.clone())
        .filter(|s| !s.trim().is_empty());
    let force = force_refresh.unwrap_or(false);
    let scope_key = hermes_home.clone().unwrap_or_else(|| "default".to_string());
    let result = local_gateways_cache()
        .get_or_probe(&scope_key, force, move || async move {
            discover_local_ecosystem(hermes_home).await
        })
        .await;
    Ok(result)
}

#[tauri::command]
pub async fn import_allowlisted_env_key(env_var: String) -> Result<Option<String>, AppError> {
    read_allowlisted_env_key(&env_var)
}
