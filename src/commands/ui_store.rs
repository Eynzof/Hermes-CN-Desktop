use tauri::State;

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::ui_store::{
    self, UiEventInput, UiStoreRemoveKvInput, UiStoreSetKvInput, UiStoreSnapshot, UiTurnStats,
    UiTurnStatsQuery, UiTurnStatsWindowQuery,
};

fn hermes_home(state: &State<'_, AppState>) -> AppResult<String> {
    let inner = state.inner.lock()?;
    Ok(inner.hermes_home.clone())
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

#[tauri::command]
pub async fn ui_store_snapshot(state: State<'_, AppState>) -> AppResult<UiStoreSnapshot> {
    let home = hermes_home(&state)?;
    run_blocking(move || ui_store::snapshot(&home)).await
}

#[tauri::command]
pub async fn ui_store_set_kv(
    state: State<'_, AppState>,
    input: UiStoreSetKvInput,
) -> AppResult<bool> {
    let home = hermes_home(&state)?;
    run_blocking(move || {
        ui_store::set_kv(&home, input)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
pub async fn ui_store_remove_kv(
    state: State<'_, AppState>,
    input: UiStoreRemoveKvInput,
) -> AppResult<bool> {
    let home = hermes_home(&state)?;
    run_blocking(move || {
        ui_store::remove_kv(&home, input)?;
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
    let home = hermes_home(&state)?;
    run_blocking(move || ui_store::get_turn_stats_window(&home, input.since_ms, input.limit)).await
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
