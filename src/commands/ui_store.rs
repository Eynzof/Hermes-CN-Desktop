use std::path::{Path, PathBuf};

use tauri::State;

use crate::error::{AppError, AppResult};
use crate::profile_name::is_valid_profile_name;
use crate::state::AppState;
use crate::ui_store::{
    self, UiEventInput, UiStoreRemoveKvInput, UiStoreSetKvInput, UiStoreSnapshot, UiTurnStats,
    UiTurnStatsQuery, UiTurnStatsWindowQuery,
};

fn hermes_home(state: &State<'_, AppState>) -> AppResult<String> {
    resolve_kv_home(state, None)
}

async fn run_blocking<T, F>(f: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Internal(format!("ui_store task failed: {e}")))?
}

/// Resolve the target `HERMES_HOME` for a UI store KV write/remove.
///
/// When a debounced write carries its originating `profile` name across a
/// soft-switch, route it back to that profile's own `desktop-ui.sqlite`
/// instead of silently writing it into the newly active profile (#2).
fn resolve_kv_home(state: &AppState, requested_profile: Option<&str>) -> AppResult<String> {
    let requested_profile = requested_profile.map(str::trim).filter(|p| !p.is_empty());
    let (active_home, home_base, active_profile) = {
        let inner = state.inner.lock()?;
        super::profiles::require_profile(
            &inner,
            requested_profile.unwrap_or(&inner.current_profile),
        )?;
        (
            inner.hermes_home.clone(),
            inner.hermes_home_base.clone(),
            inner.current_profile.clone(),
        )
    };
    let Some(profile) = requested_profile else {
        return Ok(active_home);
    };
    if profile == active_profile {
        return Ok(active_home);
    }
    if !is_valid_profile_name(profile) {
        return Err(AppError::InvalidRequest(format!(
            "Invalid UI store profile name: {profile}"
        )));
    }
    if home_base.trim().is_empty() {
        return Err(AppError::InvalidRequest(format!(
            "Cannot target profile {profile} without a configured hermes_home_base"
        )));
    }
    let target: PathBuf = if profile == "default" {
        PathBuf::from(&home_base)
    } else {
        Path::new(&home_base).join("profiles").join(profile)
    };
    if profile != "default" && !target.is_dir() {
        return Err(AppError::InvalidRequest(format!(
            "Profile directory missing for UI store write: {}",
            target.display()
        )));
    }
    Ok(target.to_string_lossy().into_owned())
}

fn kv_target(state: &AppState, key: &str, profile: Option<&str>) -> AppResult<String> {
    if ui_store::is_global_telemetry_key(key) {
        let inner = state.inner.lock()?;
        if let Some(profile) = profile {
            super::profiles::require_profile(&inner, profile)?;
        }
        Ok(inner.hermes_home.clone())
    } else {
        resolve_kv_home(state, profile)
    }
}

fn ui_store_snapshot_context(state: &AppState) -> AppResult<(String, Option<String>, String, u64)> {
    let inner = state.inner.lock()?;
    let base = (!inner.hermes_home_base.trim().is_empty()).then(|| inner.hermes_home_base.clone());
    Ok((
        inner.hermes_home.clone(),
        base,
        inner.current_profile.clone(),
        inner.profile_generation,
    ))
}

#[tauri::command]
pub async fn ui_store_snapshot(state: State<'_, AppState>) -> AppResult<UiStoreSnapshot> {
    let (home, home_base, profile, profile_generation) = ui_store_snapshot_context(&state)?;
    let prefs_path = ui_store::global_telemetry_prefs_path();
    run_blocking(move || {
        let mut snap =
            ui_store::snapshot_with_global_prefs(&home, home_base.as_deref(), &prefs_path)?;
        snap.profile = Some(profile);
        snap.profile_generation = Some(profile_generation);
        Ok(snap)
    })
    .await
}

#[tauri::command]
pub async fn ui_store_set_kv(
    state: State<'_, AppState>,
    input: UiStoreSetKvInput,
) -> AppResult<bool> {
    let target_home = kv_target(&state, &input.key, input.profile.as_deref())?;
    let prefs_path = ui_store::global_telemetry_prefs_path();
    run_blocking(move || {
        ui_store::set_kv_with_global_prefs(&target_home, &prefs_path, input)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
pub async fn ui_store_remove_kv(
    state: State<'_, AppState>,
    input: UiStoreRemoveKvInput,
) -> AppResult<bool> {
    let target_home = kv_target(&state, &input.key, input.profile.as_deref())?;
    let prefs_path = ui_store::global_telemetry_prefs_path();
    run_blocking(move || {
        ui_store::remove_kv_with_global_prefs(&target_home, &prefs_path, input)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
pub async fn ui_store_record_turn_stats(
    state: State<'_, AppState>,
    input: UiTurnStats,
) -> AppResult<bool> {
    let home = hermes_home(&state)?;
    run_blocking(move || {
        ui_store::record_turn_stats(&home, input)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
pub async fn ui_store_get_turn_stats(
    state: State<'_, AppState>,
    input: UiTurnStatsQuery,
) -> AppResult<Vec<UiTurnStats>> {
    let home = hermes_home(&state)?;
    run_blocking(move || ui_store::get_turn_stats(&home, &input.session_id)).await
}

#[tauri::command]
pub async fn ui_store_get_turn_stats_window(
    state: State<'_, AppState>,
    input: UiTurnStatsWindowQuery,
) -> AppResult<Vec<UiTurnStats>> {
    if input.all_profiles {
        let (root, include_named) = telemetry_profile_root(&state)?;
        return run_blocking(move || {
            ui_store::telemetry_turn_stats_window(&root, include_named, &input)
        })
        .await;
    }
    let home = hermes_home(&state)?;
    run_blocking(move || {
        ui_store::get_turn_stats_between(&home, input.since_ms, input.until_ms, input.limit)
    })
    .await
}

fn telemetry_profile_root(state: &AppState) -> AppResult<(String, bool)> {
    let inner = state.inner.lock()?;
    super::profiles::require_profile(&inner, &inner.current_profile)?;
    if !inner.hermes_home_base.trim().is_empty() && super::profiles::allows_named_profiles(&inner) {
        Ok((inner.hermes_home_base.clone(), true))
    } else {
        Ok((inner.hermes_home.clone(), false))
    }
}

#[tauri::command]
pub async fn ui_store_record_event(
    state: State<'_, AppState>,
    input: UiEventInput,
) -> AppResult<bool> {
    let home = hermes_home(&state)?;
    run_blocking(move || {
        ui_store::record_event(&home, input)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
pub async fn desktop_outbox(
    operation: ui_store::OutboxOperation,
) -> AppResult<Vec<serde_json::Value>> {
    run_blocking(move || ui_store::desktop_outbox(operation)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    #[serial_test::serial]
    fn resolve_kv_home_routes_late_profile_writes_to_origin_profile_and_rejects_traversal() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_string_lossy().to_string();
        let work = dir.path().join("profiles").join("work");
        std::fs::create_dir_all(&work).unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.hermes_home_base = base.clone();
            inner.hermes_home = work.to_string_lossy().to_string();
            inner.current_profile = "work".to_string();
        }

        assert_eq!(
            telemetry_profile_root(&state).unwrap(),
            (base.clone(), true)
        );

        // Omitted or active profile -> active home (`work`).
        assert_eq!(
            resolve_kv_home(&state, None).unwrap(),
            work.to_string_lossy()
        );
        assert_eq!(
            resolve_kv_home(&state, Some("work")).unwrap(),
            work.to_string_lossy()
        );
        // Late write tagged with previous profile (`default`) -> `default` home, NOT `work`.
        assert_eq!(resolve_kv_home(&state, Some("default")).unwrap(), base);
        // Invalid/traversal or nonexistent profile -> rejected.
        assert!(resolve_kv_home(&state, Some("../escape")).is_err());
        assert!(resolve_kv_home(&state, Some("ghost")).is_err());
    }

    #[test]
    fn ui_store_snapshot_context_captures_authoritative_profile_and_generation() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_string_lossy().to_string();
        let beta = dir.path().join("profiles").join("beta");
        std::fs::create_dir_all(&beta).unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.hermes_home_base = base.clone();
            inner.hermes_home = beta.to_string_lossy().to_string();
            inner.current_profile = "beta".to_string();
            inner.profile_generation = 10;
        }

        let (home, home_base, profile, gen) = ui_store_snapshot_context(&state).unwrap();
        assert_eq!(home, beta.to_string_lossy());
        assert_eq!(home_base.as_deref(), Some(base.as_str()));
        assert_eq!(profile, "beta");
        assert_eq!(gen, 10);
    }
}
