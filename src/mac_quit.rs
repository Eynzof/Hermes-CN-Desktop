//! Both the custom Quit menu (Tauri) and Dock/logout (AppKit) must leave
//! WebKit's event loop running while windows commit their drafts.
use std::{collections::HashMap, time::Duration};

pub const HEAR_WAIT: Duration = Duration::from_secs(3);
pub const TOTAL_WAIT: Duration = Duration::from_secs(8);

pub fn should_flush(code: Option<i32>) -> bool {
    code != Some(tauri::RESTART_EXIT_CODE)
}

pub struct ExitFlushCoordinator {
    // false = not yet heard, true = flushing. A completed window is removed.
    pending: HashMap<String, bool>,
}

impl ExitFlushCoordinator {
    pub fn new(labels: impl IntoIterator<Item = impl Into<String>>) -> Self {
        Self {
            pending: labels
                .into_iter()
                .map(|label| (label.into(), false))
                .collect(),
        }
    }

    pub fn heard(&mut self, label: &str, elapsed: Duration) {
        if elapsed < HEAR_WAIT {
            if let Some(active) = self.pending.get_mut(label) {
                *active = true;
            }
        }
    }

    pub fn flushed(&mut self, label: &str) {
        self.pending.remove(label);
    }

    pub fn ready(&self, elapsed: Duration) -> bool {
        elapsed >= TOTAL_WAIT
            || self.pending.is_empty()
            || (elapsed >= HEAR_WAIT && !self.pending.values().any(|heard| *heard))
    }
}

#[cfg(target_os = "macos")]
pub use native::*;

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use objc2::{
        ffi,
        runtime::{AnyObject, Imp, Sel},
        sel, MainThreadMarker,
    };
    use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
    use std::{
        sync::{Condvar, Mutex, OnceLock},
        time::Instant,
    };
    use tauri::{AppHandle, Emitter, Manager};

    enum Phase {
        Idle,
        Waiting {
            start: Instant,
            windows: ExitFlushCoordinator,
            appkit: bool,
        },
        Finished,
    }

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static PHASE: Mutex<Phase> = Mutex::new(Phase::Idle);
    static UPDATED: Condvar = Condvar::new();

    /// Acknowledge app-will-exit immediately (done=false), then again when
    /// durable writes finish (done=true). A window can only speak for itself.
    #[tauri::command]
    pub fn exit_flush_ack(window: tauri::WebviewWindow, done: bool) {
        acknowledge(window.label(), done);
    }

    fn acknowledge(label: &str, done: bool) {
        let mut guard = PHASE.lock().unwrap_or_else(|e| e.into_inner());
        if let Phase::Waiting { start, windows, .. } = &mut *guard {
            if done {
                windows.flushed(label);
            } else {
                windows.heard(label, start.elapsed());
            }
            UPDATED.notify_one();
        }
    }

    fn wait_for_windows() -> bool {
        let mut guard = PHASE.lock().unwrap_or_else(|e| e.into_inner());
        while let Phase::Waiting {
            start,
            windows,
            appkit,
        } = &*guard
        {
            let elapsed = start.elapsed();
            if windows.ready(elapsed) {
                let reply = *appkit;
                *guard = Phase::Finished;
                return reply;
            }
            let deadline = if elapsed < HEAR_WAIT {
                HEAR_WAIT
            } else {
                TOTAL_WAIT
            };
            guard = UPDATED
                .wait_timeout(guard, deadline - elapsed)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        false
    }

    fn begin(app: &AppHandle, code: i32, native: bool) -> bool {
        let labels = app.webview_windows().into_keys().collect::<Vec<_>>();
        let mut guard = PHASE.lock().unwrap_or_else(|e| e.into_inner());
        match &mut *guard {
            Phase::Finished => return false,
            Phase::Waiting { appkit, .. } => {
                *appkit |= native;
                return true;
            }
            Phase::Idle if labels.is_empty() => return false,
            Phase::Idle => {}
        }
        *guard = Phase::Waiting {
            start: Instant::now(),
            windows: ExitFlushCoordinator::new(labels.iter().cloned()),
            appkit: native,
        };
        drop(guard);
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if wait_for_windows() {
                // NSTerminateLater requires exactly one reply on the main thread.
                if handle
                    .run_on_main_thread(|| {
                        if let Some(mtm) = MainThreadMarker::new() {
                            NSApplication::sharedApplication(mtm)
                                .replyToApplicationShouldTerminate(true);
                        }
                    })
                    .is_ok()
                {
                    return;
                }
            }
            handle.exit(code);
        });
        for label in labels {
            let delivery = app.emit_to(label.as_str(), "app-will-exit", ());
            handle_delivery(&label, delivery);
        }
        true
    }

    fn handle_delivery(label: &str, delivery: Result<(), impl std::fmt::Display>) {
        if let Err(err) = delivery {
            // A closed webview cannot acknowledge an event it never received.
            acknowledge(label, true);
            log::warn!("failed to request window flush: {err}");
        }
    }

    /// Call from ExitRequested. The second exit after the flush is allowed through.
    pub fn defer_exit(app: &AppHandle, code: Option<i32>, api: &tauri::ExitRequestApi) -> bool {
        if should_flush(code) && begin(app, code.unwrap_or(0), false) {
            api.prevent_exit();
            return true;
        }
        false
    }

    extern "C-unwind" fn terminate(_: &AnyObject, _: Sel, _: &AnyObject) -> Reply {
        termination_reply(|| APP.get().is_some_and(|app| begin(app, 0, true)))
    }

    fn termination_reply(begin_flush: impl FnOnce() -> bool) -> Reply {
        // Never unwind into AppKit or promise a reply after setup failed.
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            if begin_flush() {
                Reply::TerminateLater
            } else {
                Reply::TerminateNow
            }
        }))
        .unwrap_or(Reply::TerminateNow)
    }

    /// Install from setup on the AppKit thread. Never replace an implementation
    /// supplied by a newer tao or by a superclass.
    pub fn install_mac_quit_hook(app: &AppHandle) -> Result<(), &'static str> {
        let mtm = MainThreadMarker::new().ok_or("install quit hook on the main thread")?;
        let delegate = NSApplication::sharedApplication(mtm)
            .delegate()
            .ok_or("missing AppKit delegate")?;
        let object: &AnyObject = delegate.as_ref();
        register_termination_method(object.class())?;
        APP.set(app.clone())
            .map_err(|_| "quit hook already installed")
    }

    fn register_termination_method(class: &objc2::runtime::AnyClass) -> Result<(), &'static str> {
        let selector = sel!(applicationShouldTerminate:);
        if class.instance_method(selector).is_some() {
            return Err("applicationShouldTerminate: already implemented");
        }
        type Terminate = extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> Reply;
        // SAFETY: NSApplicationTerminateReply wraps NSUInteger on 64-bit macOS.
        // The Objective-C method takes self, _cmd and the sending application.
        let added = unsafe {
            ffi::class_addMethod(
                std::ptr::from_ref(class).cast_mut(),
                selector,
                std::mem::transmute::<Terminate, Imp>(terminate),
                c"Q@:@".as_ptr(),
            )
        };
        added
            .as_bool()
            .then_some(())
            .ok_or("could not install quit hook")
    }

    #[test]
    fn failed_delivery_releases_only_the_undeliverable_window() {
        *PHASE.lock().unwrap() = Phase::Waiting {
            start: Instant::now(),
            windows: ExitFlushCoordinator::new(["gone", "active"]),
            appkit: true,
        };
        handle_delivery("gone", Err("window closed"));
        handle_delivery("active", Ok::<(), &str>(()));
        let Phase::Waiting { mut windows, .. } =
            std::mem::replace(&mut *PHASE.lock().unwrap(), Phase::Idle)
        else {
            panic!("missing exit request")
        };
        assert!(!windows.ready(Duration::ZERO));
        windows.flushed("active");
        assert!(windows.ready(Duration::ZERO));
    }

    #[test]
    fn termination_boundary_falls_back_to_now_if_begin_panics() {
        assert_eq!(termination_reply(|| true).0, Reply::TerminateLater.0);
        assert_eq!(termination_reply(|| false).0, Reply::TerminateNow.0);
        assert_eq!(
            termination_reply(|| panic!("failed to begin flush")).0,
            Reply::TerminateNow.0
        );
    }

    #[test]
    fn registers_the_delegate_abi_once_and_leaves_an_existing_method_alone() {
        use objc2::{class, msg_send, rc::Retained, runtime::ClassBuilder};
        let class = ClassBuilder::new(c"HermesTestQuitDelegate", class!(NSObject))
            .unwrap()
            .register();
        register_termination_method(class).unwrap();
        assert!(register_termination_method(class).is_err());
        // SAFETY: the private test class has NSObject's default initializer
        // and the method just registered. No live application is terminated.
        unsafe {
            let delegate: Retained<AnyObject> = msg_send![class, new];
            let reply: Reply = msg_send![&*delegate, applicationShouldTerminate: &*delegate];
            assert_eq!(reply.0, Reply::TerminateNow.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_response_has_a_three_second_limit() {
        let mut q = ExitFlushCoordinator::new(["main"]);
        q.heard("unknown", Duration::ZERO);
        assert!(!q.ready(Duration::from_millis(2999)));
        assert!(q.ready(Duration::from_secs(3)));
        q.heard("main", HEAR_WAIT);
        assert!(q.ready(HEAR_WAIT));
    }

    #[test]
    fn slow_flush_has_an_absolute_eight_second_limit() {
        let mut q = ExitFlushCoordinator::new(["main", "other"]);
        q.heard("main", Duration::from_millis(2999));
        assert!(!q.ready(HEAR_WAIT));
        assert!(!q.ready(Duration::from_millis(7999)));
        assert!(q.ready(Duration::from_secs(8)));
    }

    #[test]
    fn empty_or_flushed_windows_finish_early_and_restart_bypasses_wait() {
        assert!(ExitFlushCoordinator::new(Vec::<String>::new()).ready(Duration::ZERO));
        let mut q = ExitFlushCoordinator::new(["main"]);
        q.flushed("main");
        q.heard("main", Duration::ZERO);
        assert!(q.ready(Duration::ZERO));
        assert!(should_flush(None));
        assert!(should_flush(Some(0)));
        assert!(!should_flush(Some(tauri::RESTART_EXIT_CODE)));
    }
}
