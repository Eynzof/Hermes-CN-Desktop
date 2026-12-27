use tauri::{AppHandle, Emitter};

use crate::autostart::{self, AutostartStatus};

#[tauri::command]
pub async fn autostart_status() -> AutostartStatus {
    autostart::status()
}

#[tauri::command]
pub async fn set_autostart(app: AppHandle, enabled: bool) -> Result<AutostartStatus, String> {
    let status = autostart::set_enabled(enabled)?;
    crate::tray::sync_autostart_item(&app, &status);
    let _ = app.emit(crate::background::AUTOSTART_CHANGED_EVENT, &status);
    Ok(status)
}
