use std::sync::OnceLock;
use std::time::Duration;

use tauri::State;

use crate::environment;
use crate::error::AppError;
use crate::probe_cache::ProbeCache;
use crate::state::AppState;

const ENVIRONMENT_CHECK_TTL: Duration = Duration::from_secs(20);

fn environment_cache() -> &'static ProbeCache<environment::EnvironmentCheckResult> {
    static CACHE: OnceLock<ProbeCache<environment::EnvironmentCheckResult>> = OnceLock::new();
    CACHE.get_or_init(|| ProbeCache::new(ENVIRONMENT_CHECK_TTL))
}

pub fn invalidate_environment_check_cache() {
    environment_cache().invalidate_all();
}

#[tauri::command]
pub async fn environment_check(
    force_refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<environment::EnvironmentCheckResult, AppError> {
    let input = {
        let inner = state.inner.lock()?;
        environment::EnvironmentCheckInput::from_state(&inner)
    };
    let force = force_refresh.unwrap_or(false);
    let scope_key = format!(
        "{}\0{}\0{}\0{:?}\0{}",
        input.hermes_home,
        input.current_profile,
        input.api_base_url,
        std::mem::discriminant(&input.auth),
        input.link_live
    );

    let result = environment_cache()
        .get_or_probe(&scope_key, force, move || async move {
            // Re-resolve PATH so a cache miss or forced refresh picks up freshly
            // installed tools without an app restart.
            let _ = tokio::task::spawn_blocking(move || {
                crate::path_resolver::refresh_blocking(
                    crate::path_resolver::SHELL_PROBE_TIMEOUT,
                    force,
                )
            })
            .await;
            environment::collect_environment_check(input).await
        })
        .await;
    Ok(result)
}
