//! Legacy IPC responses for clients querying global YOLO. Core enforces this
//! preference per session via config.set and never on a shared process.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YoloModeStatus {
    pub enabled: bool,
    pub effective: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetYoloModeInput {
    pub enabled: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetYoloModeResult {
    pub ok: bool,
    /// Persisted preference after this call.
    pub enabled: bool,
    /// Effective runtime state after this call.
    pub effective: bool,
    /// Whether the managed runtime was restarted live (vs. applying on the next
    /// desktop launch).
    pub restarted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gateway_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[tauri::command]
pub fn get_yolo_mode(state: State<'_, AppState>) -> Result<YoloModeStatus, AppError> {
    let _ = state;
    Ok(YoloModeStatus {
        enabled: false,
        effective: false,
    })
}

#[tauri::command]
pub async fn set_yolo_mode(
    input: SetYoloModeInput,
    state: State<'_, AppState>,
) -> Result<SetYoloModeResult, AppError> {
    let _ = input;
    let message =
        if state.inner.lock()?.connection_mode == crate::connection::ConnectionMode::Managed {
            "托管网关不支持全局免审批，请在单个对话内切换会话级免审批。"
        } else {
            "当前连接的不是本机内核，YOLO 模式由当前后端自行配置"
        };
    Ok(SetYoloModeResult {
        error: Some(message.into()),
        ..Default::default()
    })
}
