// Domain error types for the Tauri backend.
//
// Replaces the `Result<T, String>` pattern with typed errors that:
// - Give each failure a clear category for frontend handling
// - Implement Serialize so Tauri can return them to the renderer
// - Implement Display via thiserror for human-readable messages

use serde::Serialize;

#[derive(Debug, Clone, thiserror::Error)]
pub enum AppError {
    // --- Dashboard process ---
    #[error("内核启动失败：{0}")]
    DashboardStartup(String),

    #[error("无法连接到内核服务（{0}）")]
    DashboardUnreachable(String),

    #[error("内核状态探测失败：{0}")]
    DashboardProbe(String),

    // --- Gateway ---
    #[error("无法接管网关，请在同一登录会话中以普通用户身份重新启动网关。{0}")]
    GatewayOwnerRefused(#[from] crate::process::gateway_control_windows::RefusedOwner),

    #[error("网关 WebSocket 错误：{0}")]
    GatewayWs(String),

    // --- Runtime management ---
    #[error("尚未配置内置内核更新清单")]
    RuntimeManifestNotConfigured,

    #[error("检查内置内核更新失败：{0}")]
    RuntimeCheckFailed(String),

    #[error("内置内核下载失败：{0}")]
    RuntimeDownloadFailed(String),

    #[error("内置内核签名校验失败：{0}")]
    RuntimeSignatureInvalid(String),

    #[error("内置内核 SHA-256 校验不一致：期望 {expected}，实际 {actual}")]
    RuntimeChecksumMismatch { expected: String, actual: String },

    #[error("内置内核解压失败：{0}")]
    RuntimeExtractFailed(String),

    #[error("内置内核自检失败：{0}")]
    RuntimeSmokeFailed(String),

    #[error("内置内核安装失败：{0}")]
    RuntimeInstallFailed(String),

    #[error("内置内核不可用：{0}")]
    RuntimeUnavailable(String),

    #[error("没有可回滚的上一版本内置内核")]
    RuntimeNoPreviousVersion,

    // --- Profile ---
    #[error("无效的档案名称：{0}")]
    ProfileInvalidName(String),

    #[error("找不到档案目录：{0}")]
    ProfileDirMissing(String),

    #[error("正在切换档案，请稍后再试")]
    ProfileSwitchInFlight,

    #[error("当前桌面端并非本机内核的托管者，无法执行此操作")]
    ProfileNotOwner,

    #[error("切换档案失败：{0}")]
    ProfileSwitchFailed(String),

    // --- API proxy ---
    #[error("请求参数无效：{0}")]
    InvalidRequest(String),

    #[error("本地 API 代理出错：{0}")]
    ProxyError(String),

    #[error("本地 API 代理请求超时：{0}")]
    ProxyTimeout(String),

    #[error("请求地址超出允许范围：{0}")]
    OriginViolation(String),

    // --- Remote OAuth session ---
    // Prefix is load-bearing: the frontend string-matches AUTH_SESSION_EXPIRED
    // to surface the "re-login to the remote gateway" banner. Do not localize.
    #[error("AUTH_SESSION_EXPIRED: {0}")]
    AuthSessionExpired(String),

    // --- File operations ---
    #[error("文件操作失败：{0}")]
    FileError(String),

    // --- Git ---
    #[error("Git 操作失败：{0}")]
    Git(String),

    // --- State ---
    #[error("桌面端内部状态锁异常，请重启应用")]
    StateLockPoisoned,

    #[error("桌面端运行环境尚未就绪")]
    NotReady,

    // --- Generic (escape hatch for truly unexpected errors) ---
    #[error("{0}")]
    Internal(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppErrorIpc {
    code: &'static str,
    kind: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<serde_json::Value>,
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::DashboardStartup(_) => "dashboard_startup",
            AppError::DashboardUnreachable(_) => "dashboard_unreachable",
            AppError::DashboardProbe(_) => "dashboard_probe",
            AppError::GatewayOwnerRefused(reason) => match reason {
                crate::process::gateway_control_windows::RefusedOwner::GatewayElevated => {
                    "gateway_elevated"
                }
                crate::process::gateway_control_windows::RefusedOwner::GatewayOtherSession => {
                    "gateway_other_session"
                }
                _ => "gateway_owner_refused",
            },
            AppError::GatewayWs(_) => "gateway_ws",
            AppError::RuntimeManifestNotConfigured => "runtime_manifest_not_configured",
            AppError::RuntimeCheckFailed(_) => "runtime_check_failed",
            AppError::RuntimeDownloadFailed(_) => "runtime_download_failed",
            AppError::RuntimeSignatureInvalid(_) => "runtime_signature_invalid",
            AppError::RuntimeChecksumMismatch { .. } => "runtime_checksum_mismatch",
            AppError::RuntimeExtractFailed(_) => "runtime_extract_failed",
            AppError::RuntimeSmokeFailed(_) => "runtime_smoke_failed",
            AppError::RuntimeInstallFailed(_) => "runtime_install_failed",
            AppError::RuntimeUnavailable(_) => "runtime_unavailable",
            AppError::RuntimeNoPreviousVersion => "runtime_no_previous_version",
            AppError::ProfileInvalidName(_) => "profile_invalid_name",
            AppError::ProfileDirMissing(_) => "profile_dir_missing",
            AppError::ProfileSwitchInFlight => "profile_switch_in_flight",
            AppError::ProfileNotOwner => "profile_not_owner",
            AppError::ProfileSwitchFailed(_) => "profile_switch_failed",
            AppError::InvalidRequest(_) => "invalid_request",
            AppError::ProxyError(_) | AppError::ProxyTimeout(_) => "proxy_error",
            AppError::OriginViolation(_) => "origin_violation",
            AppError::AuthSessionExpired(_) => "auth_session_expired",
            AppError::FileError(_) => "file_error",
            AppError::Git(_) => "git",
            AppError::StateLockPoisoned => "state_lock_poisoned",
            AppError::NotReady => "not_ready",
            AppError::Internal(_) => "internal",
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            AppError::GatewayOwnerRefused(_)
            | AppError::DashboardStartup(_)
            | AppError::DashboardUnreachable(_)
            | AppError::DashboardProbe(_) => "dashboard",
            AppError::GatewayWs(_) => "gateway_ws",
            AppError::RuntimeManifestNotConfigured
            | AppError::RuntimeCheckFailed(_)
            | AppError::RuntimeDownloadFailed(_)
            | AppError::RuntimeSignatureInvalid(_)
            | AppError::RuntimeChecksumMismatch { .. }
            | AppError::RuntimeExtractFailed(_)
            | AppError::RuntimeSmokeFailed(_)
            | AppError::RuntimeInstallFailed(_)
            | AppError::RuntimeUnavailable(_)
            | AppError::RuntimeNoPreviousVersion => "runtime",
            AppError::ProfileInvalidName(_)
            | AppError::ProfileDirMissing(_)
            | AppError::ProfileSwitchInFlight
            | AppError::ProfileNotOwner
            | AppError::ProfileSwitchFailed(_) => "profile",
            AppError::InvalidRequest(_)
            | AppError::ProxyError(_)
            | AppError::ProxyTimeout(_)
            | AppError::OriginViolation(_) => "api_proxy",
            AppError::AuthSessionExpired(_) => "auth",
            AppError::FileError(_) => "file",
            AppError::Git(_) => "git",
            AppError::StateLockPoisoned | AppError::NotReady => "state",
            AppError::Internal(_) => "internal",
        }
    }

    fn details(&self) -> Option<serde_json::Value> {
        match self {
            AppError::RuntimeChecksumMismatch { expected, actual } => {
                Some(serde_json::json!({ "expected": expected, "actual": actual }))
            }
            AppError::ProxyTimeout(_) => Some(serde_json::json!({ "timeout": true })),
            _ => None,
        }
    }
}

// Tauri requires Serialize to return errors to the frontend.
// Keep the human-readable message, but preserve a stable code/kind so the
// frontend can choose recovery UI without parsing localized text.
impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        AppErrorIpc {
            code: self.code(),
            kind: self.kind(),
            message: self.to_string(),
            details: self.details(),
        }
        .serialize(serializer)
    }
}

// Convenience: convert any std::sync::PoisonError into AppError
impl<T> From<std::sync::PoisonError<T>> for AppError {
    fn from(_: std::sync::PoisonError<T>) -> Self {
        AppError::StateLockPoisoned
    }
}

// Convenience: convert reqwest errors
impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        if e.is_timeout() {
            AppError::ProxyTimeout(e.to_string())
        } else if e.is_connect() {
            AppError::DashboardUnreachable(e.to_string())
        } else {
            AppError::ProxyError(e.to_string())
        }
    }
}

// Convenience: convert IO errors
impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::FileError(e.to_string())
    }
}

// Convenience: convert URL parse errors
impl From<url::ParseError> for AppError {
    fn from(e: url::ParseError) -> Self {
        AppError::InvalidRequest(e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::sync::{Mutex, PoisonError};

    #[test]
    fn proxy_timeout_preserves_its_ipc_code_and_exposes_a_typed_detail() {
        let timeout = serde_json::to_value(AppError::ProxyTimeout("probe".into())).unwrap();
        assert_eq!(timeout["code"], "proxy_error");
        assert_eq!(timeout["details"]["timeout"], true);
        let other = serde_json::to_value(AppError::ProxyError("probe".into())).unwrap();
        assert!(other["details"].is_null());
    }

    #[test]
    fn from_io_error_maps_to_file_error() {
        let io_err = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied");
        let app: AppError = io_err.into();
        assert!(matches!(app, AppError::FileError(msg) if msg.contains("denied")));
    }

    #[test]
    fn from_poison_error_maps_to_state_lock_poisoned() {
        let m = Mutex::new(0u8);
        let _ = std::panic::catch_unwind(|| {
            let _guard = m.lock().unwrap();
            panic!("poison");
        });
        let err: AppError = m.lock().unwrap_err().into();
        assert!(matches!(err, AppError::StateLockPoisoned));
    }

    #[test]
    fn from_poison_error_synthetic_also_works() {
        let poison: PoisonError<()> = PoisonError::new(());
        let err: AppError = poison.into();
        assert!(matches!(err, AppError::StateLockPoisoned));
    }

    #[test]
    fn from_url_parse_error_maps_to_invalid_request() {
        let err: url::ParseError = url::Url::parse("not a url").unwrap_err();
        let app: AppError = err.into();
        assert!(matches!(app, AppError::InvalidRequest(_)));
    }

    #[test]
    fn serialize_emits_structured_ipc_error() {
        let err = AppError::DashboardStartup("boom".to_string());
        let json: serde_json::Value = serde_json::to_value(&err).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "code": "dashboard_startup",
                "kind": "dashboard",
                "message": "内核启动失败：boom"
            })
        );
    }

    #[test]
    fn serialize_checksum_error_includes_machine_readable_details() {
        let err = AppError::RuntimeChecksumMismatch {
            expected: "abc".to_string(),
            actual: "def".to_string(),
        };
        let json: serde_json::Value = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "runtime_checksum_mismatch");
        assert_eq!(json["kind"], "runtime");
        assert_eq!(json["details"]["expected"], "abc");
        assert_eq!(json["details"]["actual"], "def");
    }

    #[test]
    fn display_runtime_checksum_mismatch_includes_both_fields() {
        let err = AppError::RuntimeChecksumMismatch {
            expected: "abc".to_string(),
            actual: "def".to_string(),
        };
        let msg = err.to_string();
        assert!(msg.contains("abc"));
        assert!(msg.contains("def"));
        assert!(msg.contains("SHA-256"));
    }

    #[test]
    fn display_dashboard_unreachable_contains_url() {
        let err = AppError::DashboardUnreachable("http://127.0.0.1:9119".to_string());
        assert_eq!(
            err.to_string(),
            "无法连接到内核服务（http://127.0.0.1:9119）"
        );
    }

    #[test]
    fn display_origin_violation_contains_origin() {
        let err = AppError::OriginViolation("https://evil.example".to_string());
        assert!(err.to_string().contains("https://evil.example"));
    }

    #[test]
    fn display_runtime_no_previous_version_is_static() {
        let err = AppError::RuntimeNoPreviousVersion;
        assert_eq!(err.to_string(), "没有可回滚的上一版本内置内核");
    }

    #[test]
    fn display_profile_switch_in_flight_is_static() {
        assert_eq!(
            AppError::ProfileSwitchInFlight.to_string(),
            "正在切换档案，请稍后再试"
        );
    }

    #[test]
    fn display_auth_session_expired_preserves_wire_prefix() {
        let err = AppError::AuthSessionExpired("登录已过期".to_string());
        assert!(
            err.to_string().starts_with("AUTH_SESSION_EXPIRED: "),
            "AUTH_SESSION_EXPIRED: prefix is matched by tauri-link-socket.ts and must never be translated"
        );
        let json: serde_json::Value = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "auth_session_expired");
        assert!(json["message"]
            .as_str()
            .unwrap_or_default()
            .starts_with("AUTH_SESSION_EXPIRED: "));
    }
}
