//! WebView process recovery and memory sampling. COM objects stay on the
//! WebView thread. File I/O, process accounting and recovery run off it.
use crate::store_atomic::{read_regular, write_atomic};
use serde::Serialize;
use std::{fs, io, path::Path};

const WINDOW_MS: u64 = 10 * 60 * 1000;
const LIMIT: usize = 2;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    BrowserExited,
    RendererExited,
    Unresponsive,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Recovery {
    Restart,
    Reload,
    AskUser,
}

pub fn decide_recovery(kind: FailureKind, recent: usize) -> Recovery {
    if recent >= LIMIT {
        return Recovery::AskUser;
    }
    match kind {
        FailureKind::BrowserExited => Recovery::Restart,
        FailureKind::RendererExited => Recovery::Reload,
        FailureKind::Unresponsive => Recovery::AskUser,
    }
}

fn reserve(root: &Path, now_ms: u64, kind: FailureKind) -> io::Result<Recovery> {
    let name = match kind {
        FailureKind::BrowserExited => "engine-restarts.json",
        FailureKind::RendererExited => "renderer-reloads.json",
        FailureKind::Unresponsive => return Ok(Recovery::AskUser),
    };
    fs::create_dir_all(root)?;
    // A separate lock inode survives replacement of the ledger itself.
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join("engine-restarts.lock"))?;
    lock.lock()?;
    let path = root.join(name);
    let mut times: Vec<u64> = match read_regular(&path)? {
        Some(data) => serde_json::from_slice(&data)?,
        None => Vec::new(),
    };
    // A backwards clock must not turn a crash storm into a fresh budget.
    times.retain(|&timestamp| now_ms.saturating_sub(timestamp) < WINDOW_MS);
    let action = decide_recovery(kind, times.len());
    if action != Recovery::AskUser {
        times.push(now_ms);
        write_atomic(&path, &serde_json::to_vec(&times)?)?;
    }
    Ok(action)
}

/// Reserve durably *before* restarting. A corrupt or unwritable ledger fails closed.
pub fn reserve_restart(root: &Path, now_ms: u64) -> Recovery {
    reserve(root, now_ms, FailureKind::BrowserExited).unwrap_or(Recovery::AskUser)
}

pub fn exit_class(code: Option<i32>) -> &'static str {
    match code.map(|n| n as u32) {
        Some(0xc000_0005) => "access_violation",
        Some(0xe000_0008 | 0xc000_0017 | 0xc000_012d | 0x8007_000e) => "oom",
        Some(0x8000_0003) => "breakpoint",
        Some(0xc000_00fd) => "stack_overflow",
        Some(0xc000_0409) => "fast_fail",
        Some(0xc000_0374) => "heap_corruption",
        Some(0xc000_001d) => "illegal_instruction",
        _ => "unknown",
    }
}

pub fn module_name(raw: &str) -> Option<&str> {
    let name = raw.rsplit(['/', '\\']).next()?.trim();
    (!matches!(name, "" | "." | "..")
        && name.len() <= 255
        && !name.contains(':')
        && !name.chars().any(char::is_control))
    .then_some(name)
}

pub fn memory_budget(ram: u64) -> u64 {
    (ram / 10).clamp(1 << 30, 1536 << 20)
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct WebMemory {
    pub ram: u64,
    pub footprint: u64,
}

impl WebMemory {
    pub fn over_budget(self) -> bool {
        self.ram > 0 && self.footprint > memory_budget(self.ram)
    }
}

/// Use the largest renderer in the WebView environment, never unrelated apps.
pub fn process_memory(ids: &[u32]) -> Option<WebMemory> {
    if ids.is_empty() {
        return None;
    }
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    let ram = system.total_memory();
    #[cfg(target_os = "macos")]
    let footprint = ids
        .iter()
        .filter_map(|&id| {
            let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::uninit();
            // SAFETY: RUSAGE_INFO_V2 selects this exact output layout. On failure
            // the kernel may not have filled it, so never read the failed result.
            unsafe {
                let status = libc::proc_pid_rusage(
                    i32::try_from(id).ok()?,
                    libc::RUSAGE_INFO_V2,
                    info.as_mut_ptr().cast(),
                );
                (status == 0).then(|| info.assume_init().ri_phys_footprint)
            }
        })
        .max()?;
    #[cfg(not(target_os = "macos"))]
    let footprint = {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate};
        let pids: Vec<_> = ids.iter().copied().map(Pid::from_u32).collect();
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&pids),
            true,
            ProcessRefreshKind::nothing().with_memory(),
        );
        pids.iter()
            .filter_map(|pid| system.process(*pid))
            .map(|process| {
                // sysinfo on Windows exposes PrivateUsage as virtual_memory.
                // A Low target can evict the working set without freeing private bytes.
                #[cfg(windows)]
                {
                    process.virtual_memory()
                }
                #[cfg(not(windows))]
                {
                    process.memory()
                }
            })
            .max()?
    };
    (ram > 0 && footprint > 0).then_some(WebMemory { ram, footprint })
}

#[cfg(any(windows, target_os = "macos"))]
async fn on_webview<T: Send + 'static>(
    window: &tauri::WebviewWindow,
    f: impl FnOnce(tauri::webview::PlatformWebview) -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |view| {
            let _ = tx.send(f(view));
        })
        .map_err(|e| crate::error::logged_error("无法访问应用窗口", e))?;
    rx.await
        .map_err(|e| crate::error::logged_error("应用窗口未响应", e))
}

#[cfg(target_os = "macos")]
fn renderer_pid(view: &tauri::webview::PlatformWebview) -> Option<u32> {
    use objc2::{msg_send, runtime::AnyObject, sel};
    // SAFETY: with_webview lends the WKWebView on the main thread. Older
    // WebKit releases may not expose this private pid_t getter.
    unsafe {
        let wk = view.inner().cast::<AnyObject>().as_ref()?;
        let supported: bool = msg_send![wk, respondsToSelector: sel!(_webProcessIdentifier)];
        if !supported {
            return None;
        }
        let pid: i32 = msg_send![wk, _webProcessIdentifier];
        (pid > 0).then_some(pid as u32)
    }
}

#[tauri::command]
pub async fn web_memory_status(window: tauri::WebviewWindow) -> Result<Option<WebMemory>, String> {
    if window.label() != "main" {
        return Ok(None);
    }
    #[cfg(target_os = "macos")]
    let ids: Vec<_> = on_webview(&window, |view| renderer_pid(&view))
        .await?
        .into_iter()
        .collect();
    #[cfg(windows)]
    let ids = on_webview(&window, |view| {
        windows::renderer_ids(view.environment()).unwrap_or_default()
    })
    .await?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(any(windows, target_os = "macos")))]
        let ids: Vec<_> = {
            use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
            let mut system = System::new();
            system.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing().without_tasks(),
            );
            let parent = Some(Pid::from_u32(std::process::id()));
            system
                .processes()
                .values()
                .filter(|p| {
                    p.parent() == parent
                        && p.name().to_string_lossy().starts_with("WebKitWebProces")
                })
                .map(|p| p.pid().as_u32())
                .collect()
        };
        process_memory(&ids)
    })
    .await
    .map_err(|e| crate::error::logged_error("读取窗口内存用量的任务异常结束", e))
}

/// Only invoke after the host has flushed the current page. The existing
/// on_web_content_process_terminate handler recreates the page on wake.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn swap_web_process(window: tauri::WebviewWindow) -> Result<bool, String> {
    use objc2::{msg_send, runtime::AnyObject, sel};
    if window.label() != "main" {
        return Ok(false);
    }
    let Some(pid) = on_webview(&window, |v| renderer_pid(&v)).await? else {
        return Ok(false);
    };
    let memory = tauri::async_runtime::spawn_blocking(move || process_memory(&[pid]))
        .await
        .map_err(|e| crate::error::logged_error("读取窗口内存用量的任务异常结束", e))?;
    if !memory.is_some_and(WebMemory::over_budget) {
        return Ok(false);
    }
    on_webview(&window, move |view| {
        if renderer_pid(&view) != Some(pid) {
            return false;
        }
        // SAFETY: the WKWebView is still live on its owning thread and we
        // check both the current PID and selector before sending this message.
        unsafe {
            let Some(wk) = view.inner().cast::<AnyObject>().as_ref() else {
                return false;
            };
            let supported: bool =
                msg_send![wk, respondsToSelector: sel!(_killWebContentProcessAndResetState)];
            if supported {
                let _: () = msg_send![wk, _killWebContentProcessAndResetState];
            }
            supported
        }
    })
    .await
}

// WebView2 repeats Unresponsive notifications while the same page is stuck.
// Keep a dismissed prompt from reopening with each notification.
#[cfg(any(windows, test))]
fn report_failure(
    kind: FailureKind,
    last_hang: &mut Option<std::time::Instant>,
    now: std::time::Instant,
) -> bool {
    if kind != FailureKind::Unresponsive {
        *last_hang = None;
    } else if last_hang
        .is_some_and(|then| now.duration_since(then) < std::time::Duration::from_secs(60))
    {
        return false;
    } else {
        *last_hang = Some(now);
    }
    true
}

#[cfg(any(windows, test))]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

// Only Normal invalidates prior measurements. A Low request may be abandoned
// (e.g. the second measurement came in under budget) without queuing any work.
#[cfg(any(windows, test))]
fn begin_target(normal_epoch: &AtomicU64, low: bool) -> Option<u64> {
    if low {
        Some(normal_epoch.load(Ordering::SeqCst))
    } else {
        normal_epoch.fetch_add(1, Ordering::SeqCst);
        None
    }
}

#[cfg(any(windows, test))]
fn may_apply_target(normal_epoch: &AtomicU64, low_epoch: Option<u64>) -> bool {
    low_epoch.is_none_or(|epoch| epoch == normal_epoch.load(Ordering::SeqCst))
}

#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Prompt {
    Reload,
    Restart,
}

#[cfg(any(windows, test))]
#[derive(Default)]
struct Prompts {
    open: AtomicBool,
    pending_restart: AtomicBool,
}

#[cfg(any(windows, test))]
impl Prompts {
    fn request(&self, restart: bool) -> Option<Prompt> {
        // Publish before testing open so a racing close either sees the request
        // or releases the slot before we claim it.
        if restart {
            self.pending_restart.store(true, Ordering::SeqCst);
        }
        self.claim(!restart)
    }

    fn claim(&self, allow_reload: bool) -> Option<Prompt> {
        while allow_reload || self.pending_restart.load(Ordering::SeqCst) {
            if self.open.swap(true, Ordering::SeqCst) {
                return None;
            }
            if self.pending_restart.swap(false, Ordering::SeqCst) {
                return Some(Prompt::Restart);
            }
            if allow_reload {
                return Some(Prompt::Reload);
            }
            // Another claimant already showed that restart. Release and
            // recheck in case a fresh failure arrived while we held the slot.
            self.open.store(false, Ordering::SeqCst);
        }
        None
    }

    fn close(&self, restarting: bool) -> Option<Prompt> {
        if restarting {
            self.pending_restart.store(false, Ordering::SeqCst);
        }
        self.open.store(false, Ordering::SeqCst);
        if restarting {
            None
        } else {
            self.claim(false)
        }
    }
}

#[cfg(any(windows, test))]
fn claim_install(installed: &AtomicBool) -> bool {
    !installed.swap(true, Ordering::AcqRel)
}

#[cfg(target_os = "windows")]
pub use windows::*;

#[cfg(target_os = "windows")]
mod windows {
    use super::*;
    use std::{
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };
    use tauri::{AppHandle, Manager, WebviewWindow};
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    use webview2_com::{
        take_pwstr,
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Environment, ICoreWebView2Environment8,
            ICoreWebView2ProcessFailedEventArgs, ICoreWebView2ProcessFailedEventArgs2,
            ICoreWebView2ProcessFailedEventArgs3, ICoreWebView2_19,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
            COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY, COREWEBVIEW2_PROCESS_KIND_RENDERER,
        },
        ProcessFailedEventHandler,
    };
    use windows_core::{Interface, PWSTR};

    pub(super) fn renderer_ids(env: ICoreWebView2Environment) -> windows_core::Result<Vec<u32>> {
        // SAFETY: called from with_webview on the WebView2 apartment.
        unsafe {
            let processes = env.cast::<ICoreWebView2Environment8>()?.GetProcessInfos()?;
            let mut count = 0;
            processes.Count(&mut count)?;
            let mut ids = Vec::new();
            for index in 0..count {
                let process = processes.GetValueAtIndex(index)?;
                let mut kind = Default::default();
                process.Kind(&mut kind)?;
                if kind == COREWEBVIEW2_PROCESS_KIND_RENDERER {
                    let mut pid = 0;
                    process.ProcessId(&mut pid)?;
                    if pid > 0 {
                        ids.push(pid as u32);
                    }
                }
            }
            Ok(ids)
        }
    }

    /// Never trust a renderer-supplied footprint. A later Normal request
    /// supersedes an in-flight Low measurement, including after a focus change.
    #[tauri::command]
    pub async fn set_low_memory_target(window: WebviewWindow, low: bool) -> Result<bool, String> {
        static NORMAL_EPOCH: AtomicU64 = AtomicU64::new(0);
        if window.label() != "main" {
            return Ok(false);
        }
        let low_epoch = begin_target(&NORMAL_EPOCH, low);
        if low
            && !web_memory_status(window.clone())
                .await?
                .is_some_and(WebMemory::over_budget)
        {
            return Ok(false);
        }
        on_webview(&window, move |view| {
            if !may_apply_target(&NORMAL_EPOCH, low_epoch) {
                return Ok(false);
            }
            let level = if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            // SAFETY: use the COM controller only on its owning thread.
            unsafe {
                view.controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_19>())
                    .and_then(|core| core.SetMemoryUsageTargetLevel(level))
                    .map(|()| true)
                    .map_err(|e| e.to_string())
            }
        })
        .await?
    }

    // windows-sys's ProcessStatus feature is not enabled in this repository.
    // This is the kernel32 PERFORMANCE_INFORMATION ABI: cb, ten SIZE_Ts, three DWORDs.
    #[repr(C)]
    #[derive(Default)]
    struct PerformanceInfo {
        size: u32,
        committed: usize,
        limit: usize,
        remaining_pages: [usize; 8],
        counters: [u32; 3],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn K32GetPerformanceInfo(info: *mut PerformanceInfo, size: u32) -> i32;
        fn GetSystemWindowsDirectoryW(directory: *mut u16, capacity: u32) -> u32;
    }

    fn commit_percent() -> Option<u64> {
        let size = size_of::<PerformanceInfo>() as u32;
        let mut info = PerformanceInfo {
            size,
            ..Default::default()
        };
        // SAFETY: the output buffer has the Windows ABI size passed here.
        if unsafe { K32GetPerformanceInfo(&mut info, size) } == 0 || info.limit == 0 {
            return None;
        }
        Some((info.committed as u128 * 100 / info.limit as u128) as u64)
    }

    fn system_disk_available() -> Option<u64> {
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let mut directory = [0u16; 260];
        let mut available = 0;
        // SAFETY: check the returned length before using the null-terminated
        // Windows directory. The last two outputs are optional.
        unsafe {
            let n = GetSystemWindowsDirectoryW(directory.as_mut_ptr(), directory.len() as u32);
            if n == 0 || n as usize >= directory.len() {
                return None;
            }
            let ok = GetDiskFreeSpaceExW(
                directory.as_ptr(),
                &mut available,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            (ok != 0).then_some(available)
        }
    }

    #[derive(Serialize)]
    struct Failure {
        kind: FailureKind,
        reason: Option<i32>,
        exit_code: Option<i32>,
        exit_class: &'static str,
        module: Option<String>,
    }

    fn capture(args: &ICoreWebView2ProcessFailedEventArgs) -> Option<Failure> {
        // SAFETY: event arguments are valid for this callback. Older runtimes
        // lack Args2/Args3, in which case the optional details remain unknown.
        unsafe {
            let mut raw = Default::default();
            args.ProcessFailedKind(&mut raw).ok()?;
            let kind = match raw {
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                    FailureKind::BrowserExited
                }
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
                    FailureKind::RendererExited
                }
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
                    FailureKind::Unresponsive
                }
                _ => return None,
            };
            let details = args.cast::<ICoreWebView2ProcessFailedEventArgs2>().ok();
            let reason = details.as_ref().and_then(|d| {
                let mut reason = Default::default();
                d.Reason(&mut reason).ok().map(|()| reason)
            });
            let exit_code = details.and_then(|d| {
                let mut code = 0;
                d.ExitCode(&mut code).ok().map(|()| code)
            });
            let module = args
                .cast::<ICoreWebView2ProcessFailedEventArgs3>()
                .ok()
                .and_then(|d| {
                    let mut path = PWSTR::null();
                    d.FailureSourceModulePath(&mut path).ok()?;
                    module_name(&take_pwstr(path)).map(str::to_owned)
                });
            let class = if reason == Some(COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY) {
                "oom"
            } else {
                exit_class(exit_code)
            };
            Some(Failure {
                kind,
                reason: reason.map(|r| r.0),
                exit_code,
                exit_class: class,
                module,
            })
        }
    }

    static PROMPTS: Prompts = Prompts {
        open: AtomicBool::new(false),
        pending_restart: AtomicBool::new(false),
    };

    fn ask_user(app: &AppHandle, restart: bool) {
        if let Some(prompt) = PROMPTS.request(restart) {
            show_prompt(app, prompt);
        }
    }

    fn show_prompt(app: &AppHandle, prompt: Prompt) {
        let message = match prompt {
            Prompt::Restart => "界面引擎已退出，自动重启已暂停。是否重新启动应用？",
            Prompt::Reload => "页面无响应或反复退出。重新加载可能丢失未保存的内容，是否继续？",
        };
        let handle = app.clone();
        app.dialog()
            .message(message)
            .buttons(MessageDialogButtons::YesNo)
            .show(move |yes| {
                let restarting = yes && prompt == Prompt::Restart;
                if restarting {
                    handle.request_restart();
                } else if yes && !reload_main(&handle) {
                    ask_user(&handle, true);
                }
                if let Some(next) = PROMPTS.close(restarting) {
                    show_prompt(&handle, next);
                }
            });
    }

    fn reload_main(app: &AppHandle) -> bool {
        let Some(window) = app.get_webview_window("main") else {
            return false;
        };
        if let Err(error) = window.reload() {
            log::warn!("WebView reload failed: {error}");
            return false;
        }
        true
    }

    fn recover(app: AppHandle, root: &Path, failure: Failure) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let action = reserve(root, now, failure.kind).unwrap_or(Recovery::AskUser);
        let summary = serde_json::json!({
            "whenMs": now, "failure": failure, "recovery": action,
            "commitPercent": commit_percent(), "systemDiskAvailableBytes": system_disk_available(),
        });
        log::error!("webview2_process_failed {summary}");
        // Keep one bounded report even on builds without a file logger.
        if let Err(error) = write_atomic(
            &root.join("engine-last-crash.json"),
            summary.to_string().as_bytes(),
        ) {
            log::warn!("could not persist WebView failure summary: {error}");
        }
        match action {
            Recovery::Restart => app.request_restart(),
            Recovery::Reload => {
                if !reload_main(&app) {
                    ask_user(&app, true);
                }
            }
            Recovery::AskUser => ask_user(&app, failure.kind == FailureKind::BrowserExited),
        }
    }

    /// Install once on the main window. WebView2 broadcasts a browser failure
    /// to every control in the same environment.
    pub fn install_windows(window: &WebviewWindow, root: PathBuf) -> tauri::Result<()> {
        static INSTALLED: AtomicBool = AtomicBool::new(false);
        if window.label() != "main" || !claim_install(&INSTALLED) {
            return Ok(());
        }
        let app = window.app_handle().clone();
        let scheduled = window.with_webview(move |view| {
            let mut last_hang = None;
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(failure) = args.as_ref().and_then(capture) {
                    if !report_failure(failure.kind, &mut last_hang, std::time::Instant::now()) {
                        return Ok(());
                    }
                    let app = app.clone();
                    let root = root.clone();
                    tauri::async_runtime::spawn_blocking(move || recover(app, &root, failure));
                }
                Ok(())
            }));
            // SAFETY: the controller is accessed on its apartment and holds
            // the handler for its lifetime. No COM references leave this call.
            let mut token = 0;
            let result = unsafe {
                view.controller()
                    .CoreWebView2()
                    .and_then(|core| core.add_ProcessFailed(&handler, &mut token))
            };
            if let Err(error) = result {
                INSTALLED.store(false, Ordering::Release);
                log::warn!("could not install WebView2 ProcessFailed: {error}");
            }
        });
        if scheduled.is_err() {
            INSTALLED.store(false, Ordering::Release);
        }
        scheduled
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn a_low_probe_that_returns_early_cannot_cancel_normal() {
        let epoch = AtomicU64::new(0);
        let normal = begin_target(&epoch, false);
        // The other request observes memory below budget and never queues a write.
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let _ = begin_target(&epoch, true);
            });
        });
        assert!(may_apply_target(&epoch, normal));
        assert_eq!(epoch.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn normal_wins_against_all_older_low_measurements() {
        let epoch = AtomicU64::new(0);
        let old = begin_target(&epoch, true);
        let older_normal = begin_target(&epoch, false);
        let another_low = begin_target(&epoch, true);
        let new_normal = begin_target(&epoch, false);
        assert!(!may_apply_target(&epoch, old));
        assert!(!may_apply_target(&epoch, another_low));
        assert!(may_apply_target(&epoch, older_normal));
        assert!(may_apply_target(&epoch, new_normal));
        let fresh = begin_target(&epoch, true);
        assert!(may_apply_target(&epoch, fresh));
    }

    #[test]
    fn a_browser_failure_during_a_reload_dialog_always_gets_one_restart_prompt() {
        let prompts = Prompts::default();
        assert_eq!(prompts.request(false), Some(Prompt::Reload));
        assert_eq!(prompts.request(false), None);
        std::thread::scope(|s| {
            for _ in 0..6 {
                s.spawn(|| assert_eq!(prompts.request(true), None));
            }
        });
        assert_eq!(prompts.close(false), Some(Prompt::Restart));
        assert_eq!(prompts.close(false), None);
        assert_eq!(prompts.request(false), Some(Prompt::Reload));
    }

    #[test]
    fn failed_manual_reload_escalates_and_accepting_restart_clears_pending() {
        let prompts = Prompts::default();
        assert_eq!(prompts.request(false), Some(Prompt::Reload));
        assert_eq!(prompts.request(true), None);
        assert_eq!(prompts.close(false), Some(Prompt::Restart));
        assert_eq!(prompts.request(true), None);
        assert_eq!(prompts.close(true), None);
        assert_eq!(prompts.request(false), Some(Prompt::Reload));
        assert_eq!(prompts.close(false), None);
    }

    #[test]
    fn restart_arriving_during_close_is_claimed_exactly_once() {
        let prompts = Prompts::default();
        for _ in 0..32 {
            assert_eq!(prompts.request(false), Some(Prompt::Reload));
            let actions = std::thread::scope(|scope| {
                let requested = scope.spawn(|| prompts.request(true));
                let closed = prompts.close(false);
                [requested.join().unwrap(), closed]
            });
            assert_eq!(
                actions.into_iter().flatten().collect::<Vec<_>>(),
                [Prompt::Restart]
            );
            assert_eq!(prompts.close(false), None);
        }
    }

    #[test]
    fn a_failed_hook_install_can_retry_but_a_live_install_is_unique() {
        let installed = AtomicBool::new(false);
        assert!(claim_install(&installed));
        assert!(!claim_install(&installed));
        installed.store(false, Ordering::Release);
        assert!(claim_install(&installed));
    }

    #[test]
    fn native_low_requires_a_real_reading_over_the_clamped_budget() {
        const GIB: u64 = 1 << 30;
        assert_eq!(memory_budget(8 * GIB), GIB);
        assert_eq!(memory_budget(12 * GIB), 12 * GIB / 10);
        assert_eq!(memory_budget(32 * GIB), GIB + GIB / 2);
        assert!(!WebMemory {
            ram: 0,
            footprint: 2 * GIB
        }
        .over_budget());
        assert!(!WebMemory {
            ram: 8 * GIB,
            footprint: GIB
        }
        .over_budget());
        assert!(WebMemory {
            ram: 8 * GIB,
            footprint: GIB + 1
        }
        .over_budget());
        let own = process_memory(&[std::process::id()]).unwrap();
        assert!(own.ram > 0 && own.footprint > 0);
        assert!(process_memory(&[]).is_none());
    }

    #[test]
    fn diagnostics_classify_signed_ntstatus_and_keep_only_the_module_name() {
        assert_eq!(exit_class(Some(0xc0000005_u32 as i32)), "access_violation");
        assert_eq!(exit_class(Some(0xe0000008_u32 as i32)), "oom");
        assert_eq!(exit_class(Some(0x80000003_u32 as i32)), "breakpoint");
        assert_eq!(exit_class(None), "unknown");
        for path in [
            r"C:\Users\alice\foo.dll",
            "/Users/alice/foo.dll",
            r"\\server\users/alice\foo.dll",
        ] {
            assert_eq!(module_name(path), Some("foo.dll"));
        }
        for path in ["", "C:/Users/alice/", "a\r\n.log", ".", ".."] {
            assert_eq!(module_name(path), None);
        }
    }

    #[test]
    fn recovery_separates_failures_and_never_restarts_a_hung_renderer() {
        use FailureKind::*;
        assert_eq!(decide_recovery(BrowserExited, 0), Recovery::Restart);
        assert_eq!(decide_recovery(BrowserExited, 2), Recovery::AskUser);
        assert_eq!(decide_recovery(RendererExited, 1), Recovery::Reload);
        assert_eq!(decide_recovery(RendererExited, 2), Recovery::AskUser);
        assert_eq!(decide_recovery(Unresponsive, 0), Recovery::AskUser);
    }

    #[test]
    fn repeated_hangs_are_coalesced_but_crashes_always_get_through() {
        use std::time::{Duration, Instant};
        use FailureKind::*;
        let now = Instant::now();
        let mut last = None;
        assert!(report_failure(Unresponsive, &mut last, now));
        assert!(!report_failure(
            Unresponsive,
            &mut last,
            now + Duration::from_secs(59)
        ));
        assert!(report_failure(
            Unresponsive,
            &mut last,
            now + Duration::from_secs(60)
        ));
        assert!(report_failure(
            BrowserExited,
            &mut last,
            now + Duration::from_secs(60)
        ));
        assert!(last.is_none());
    }

    #[test]
    fn reloads_and_stalls_never_consume_browser_restart_slots() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        for _ in 0..2 {
            assert_eq!(
                reserve(root, 0, FailureKind::RendererExited).unwrap(),
                Recovery::Reload
            );
        }
        assert_eq!(
            reserve(root, 1, FailureKind::RendererExited).unwrap(),
            Recovery::AskUser
        );
        assert_eq!(
            reserve(root, 1, FailureKind::Unresponsive).unwrap(),
            Recovery::AskUser
        );
        assert_eq!(reserve_restart(root, 1), Recovery::Restart);
        assert_eq!(reserve_restart(root, 2), Recovery::Restart);
        assert_eq!(reserve_restart(root, 3), Recovery::AskUser);
    }

    #[test]
    fn concurrent_reservations_cannot_overrun_the_disk_limit() {
        let dir = TempDir::new().unwrap();
        std::thread::scope(|s| {
            let attempts = (0..8)
                .map(|_| s.spawn(|| reserve_restart(dir.path(), 100)))
                .collect::<Vec<_>>();
            let granted = attempts
                .into_iter()
                .map(|t| t.join().unwrap())
                .filter(|r| *r == Recovery::Restart)
                .count();
            assert_eq!(granted, 2);
        });
        assert_eq!(
            reserve_restart(&dir.path().join("engine-restarts.json"), 100),
            Recovery::AskUser
        );
    }
}
