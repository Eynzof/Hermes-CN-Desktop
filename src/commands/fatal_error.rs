use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::oneshot;

static FATAL_REQUESTED: AtomicBool = AtomicBool::new(false);

pub fn process_exit_code(event_loop_code: i32) -> i32 {
    // The desktop event loop can return zero even after AppHandle::exit(1).
    if FATAL_REQUESTED.load(Ordering::Acquire) {
        1
    } else {
        event_loop_code
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FatalErrorInput {
    pub title: String,
    pub message: String,
}

async fn wait_for_dialog(
    show: impl FnOnce(oneshot::Sender<Result<bool, String>>) -> tauri::Result<()>,
) -> Result<bool, String> {
    let (reply, dismissed) = oneshot::channel();
    show(reply).map_err(|err| err.to_string())?;
    dismissed
        .await
        .map_err(|_| "原生对话框未返回结果".to_owned())?
}

/// Keep the event loop responsive while the user reads the fatal error.
#[tauri::command]
pub async fn fatal_error_and_exit(app: AppHandle, input: FatalErrorInput) {
    if FATAL_REQUESTED.swap(true, Ordering::AcqRel) {
        return;
    }

    let ui = app.clone();
    let result = wait_for_dialog(|reply| {
        app.run_on_main_thread(move || {
            let mut dialog = ui
                .dialog()
                .message(input.message)
                .title(input.title)
                .buttons(MessageDialogButtons::OkCustom("退出 Hermes".into()))
                .kind(MessageDialogKind::Error);
            if let Some(window) = ui.get_webview_window(crate::tray::MAIN_WINDOW_LABEL) {
                if let Err(err) = window.unminimize().and_then(|_| window.show()) {
                    let _ = reply.send(Err(err.to_string()));
                    return;
                }
                dialog = dialog.parent(&window);
            }
            dialog.show(move |confirmed| {
                let _ = reply.send(Ok(confirmed));
            });
        })
    })
    .await;

    let diagnostic = match result {
        Ok(true) => None,
        Ok(false) => Some("原生对话框已关闭或未能显示".to_owned()),
        Err(err) => Some(format!("无法显示原生对话框：{err}")),
    };
    if let Some(reason) = diagnostic {
        log::error!("{reason}");
        eprintln!("{reason}");
    }
    app.exit(1);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_lost_or_failed_dialog_does_not_block_exit() {
        assert!(wait_for_dialog(|_| Ok(())).await.is_err());
        let failed = wait_for_dialog(|reply| {
            reply.send(Err("窗口不可用".into())).unwrap();
            Ok(())
        })
        .await;
        assert_eq!(failed, Err("窗口不可用".into()));
    }

    #[tokio::test]
    async fn acknowledged_fatal_dialog_preserves_failure_exit_code() {
        assert_eq!(process_exit_code(0), 0);
        FATAL_REQUESTED.store(true, Ordering::Release);
        let dismissed = wait_for_dialog(|reply| {
            reply.send(Ok(true)).unwrap();
            Ok(())
        })
        .await;
        let code = process_exit_code(0);
        FATAL_REQUESTED.store(false, Ordering::Release);
        assert_eq!(dismissed, Ok(true));
        assert_eq!(code, 1);
    }

    #[test]
    fn fatal_error_input_deserializes_from_camelcase_json() {
        let input: FatalErrorInput =
            serde_json::from_str(r#"{"title":"版本不匹配","message":"请升级桌面端"}"#)
                .expect("must deserialize");
        assert_eq!(input.title, "版本不匹配");
        assert_eq!(input.message, "请升级桌面端");
    }
}
