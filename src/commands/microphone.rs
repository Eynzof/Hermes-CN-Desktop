//! Read or clear the packaged window's saved microphone block. WebView2
//! continues to display its native prompt and owns the user's next decision.
use tauri::WebviewWindow;
use tokio::sync::mpsc;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2PermissionSettingCollectionView, ICoreWebView2Profile4, ICoreWebView2_13,
    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
    COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::{
    take_pwstr, GetNonDefaultPermissionSettingsCompletedHandler, SetPermissionStateCompletedHandler,
};
use windows_core::{Interface, HSTRING, PWSTR};

const APP_ORIGIN: &str = concat!("http://", env!("DESKTOP_UI_SCHEME"), ".localhost");

fn is_blocked(
    settings: &ICoreWebView2PermissionSettingCollectionView,
) -> windows_core::Result<bool> {
    unsafe {
        let mut count = 0;
        settings.Count(&mut count)?;
        for index in 0..count {
            let entry = settings.GetValueAtIndex(index)?;
            let mut kind = Default::default();
            entry.PermissionKind(&mut kind)?;
            if kind != COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                continue;
            }
            let mut origin = PWSTR::null();
            entry.PermissionOrigin(&mut origin)?;
            if take_pwstr(origin).trim_end_matches('/') == APP_ORIGIN {
                let mut state = Default::default();
                entry.PermissionState(&mut state)?;
                return Ok(state == COREWEBVIEW2_PERMISSION_STATE_DENY);
            }
        }
    }
    Ok(false)
}

type Reply = mpsc::UnboundedSender<windows_core::Result<bool>>;

fn query(profile: ICoreWebView2Profile4, reset: bool, reply: Reply) -> windows_core::Result<()> {
    let setter = profile.clone();
    let handler = GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(
        move |status, settings| {
            let blocked =
                status.and_then(|()| is_blocked(&settings.ok_or_else(windows_core::Error::empty)?));
            if reset && matches!(blocked, Ok(true)) {
                let done = reply.clone();
                let callback =
                    SetPermissionStateCompletedHandler::create(Box::new(move |result| {
                        let _ = done.send(result.map(|()| false));
                        Ok(())
                    }));
                let started = unsafe {
                    setter.SetPermissionState(
                        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                        &HSTRING::from(APP_ORIGIN),
                        COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
                        &callback,
                    )
                };
                if let Err(err) = started {
                    let _ = reply.send(Err(err));
                }
            } else {
                let _ = reply.send(blocked);
            }
            Ok(())
        },
    ));
    unsafe { profile.GetNonDefaultPermissionSettings(&handler) }
}

#[tauri::command]
pub async fn windows_microphone_permission(
    window: WebviewWindow,
    reset: bool,
) -> Result<bool, String> {
    if window.label() != "main"
        || window
            .url()
            .map_err(|e| e.to_string())?
            .origin()
            .ascii_serialization()
            != APP_ORIGIN
    {
        return Err("此操作只适用于桌面主窗口。".into());
    }

    // WebView2 callbacks run on the UI thread. Await their result off that
    // thread so the permission prompt and normal window messages can proceed.
    let (reply, mut receiver) = mpsc::unbounded_channel();
    window
        .with_webview(move |webview| {
            let result = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|view| view.cast::<ICoreWebView2_13>())
                    .and_then(|view| view.Profile())
                    .and_then(|profile| profile.cast::<ICoreWebView2Profile4>())
            }
            .and_then(|profile| query(profile, reset, reply.clone()));
            if let Err(err) = result {
                let _ = reply.send(Err(err));
            }
        })
        .map_err(|e| e.to_string())?;
    receiver
        .recv()
        .await
        .ok_or("麦克风权限查询已取消。")?
        .map_err(|e| e.to_string())
}
