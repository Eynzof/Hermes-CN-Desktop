use crate::autostart::{self, AutostartStatus};

#[tauri::command]
pub async fn autostart_status() -> AutostartStatus {
    autostart::status()
}

#[tauri::command]
pub async fn set_autostart(enabled: bool) -> Result<AutostartStatus, String> {
    autostart::set_enabled(enabled)
}
