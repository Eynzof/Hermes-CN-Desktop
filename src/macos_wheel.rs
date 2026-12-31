//! macOS AppKit hardware scroll-wheel classifier bridging `NSEvent` to `WKWebView`.
//!
//! Pure JS `WheelEvent` heuristics cannot reliably distinguish a real mechanical
//! notched mouse wheel from a trackpad on macOS: macOS HID acceleration curves
//! often deliver `deltaMode === 0` with small or fractional `deltaY` values
//! (e.g. `4.000244`, `12`, `16.5`, `24`, `32`) on gentle notches.
//!
//! On macOS, AppKit exposes ground-truth hardware flags on every `ScrollWheel`
//! `NSEvent`: `hasPreciseScrollingDeltas` (`false` for discrete mechanical
//! ratchets; `true` for trackpads, Magic Mouse, and smooth-scroll utilities like
//! Mos / LinearMouse / Mac Mouse Fix) plus `phase` / `momentumPhase` (both `0`
//! for non-gesture wheel ticks).
//!
//! We install a lightweight main-thread `NSEvent` local monitor scoped to the
//! main `NSWindow`. Because local monitors run inside `[NSApplication sendEvent:]`
//! strictly before `[WKWebView scrollWheel:]`, dispatching a sequenced
//! `NSString` via `[wkWebView evaluateJavaScript:completionHandler:nil]` queues
//! the marker ahead of the DOM `WheelEvent` on the WebContent IPC pipe, while
//! emitting **0 `eval()` calls** throughout sustained 120Hz trackpad / Magic
//! Mouse / Mos scrolling.

use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MacosWheelKind {
    Discrete,
    Precise,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WheelEvalAction {
    MarkDiscrete,
    MarkPrecise,
}

/// Minimum spacing between repeated `Discrete -> Discrete` marker refreshes.
///
/// Mode transitions (`None/Precise -> Discrete`, `Discrete -> Precise`) are
/// never throttled so device switches take effect on the very first event.
/// Normal mechanical ticks (1–20Hz) always exceed 32ms and refresh on every
/// tick (automatically surviving page reloads); extreme free-spin wheels
/// (100–250Hz) are capped at <= ~30 evals/sec while staying well inside the
/// JS side's 150ms freshness window.
pub const DISCRETE_REFRESH_MIN_INTERVAL: Duration = Duration::from_millis(32);

/// Classify a macOS `NSEvent` scroll wheel event from its OS hardware fields.
pub fn classify_macos_scroll_event(
    has_precise_deltas: bool,
    phase_bits: usize,
    momentum_phase_bits: usize,
) -> MacosWheelKind {
    if !has_precise_deltas && phase_bits == 0 && momentum_phase_bits == 0 {
        MacosWheelKind::Discrete
    } else {
        MacosWheelKind::Precise
    }
}

/// Stateful transition filter preventing `eval()` storms during 120Hz trackpad
/// or smooth-scroll streams while keeping discrete wheel markers fresh.
#[derive(Debug, Default)]
pub struct WheelMonitorState {
    last_kind: Option<MacosWheelKind>,
    last_discrete_eval: Option<Instant>,
}

impl WheelMonitorState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn last_kind(&self) -> Option<MacosWheelKind> {
        self.last_kind
    }

    pub fn on_event(&mut self, kind: MacosWheelKind, now: Instant) -> Option<WheelEvalAction> {
        match kind {
            MacosWheelKind::Discrete => {
                let is_transition = self.last_kind != Some(MacosWheelKind::Discrete);
                let refresh_due = self.last_discrete_eval.is_none_or(|last| {
                    now.saturating_duration_since(last) >= DISCRETE_REFRESH_MIN_INTERVAL
                });
                if is_transition || refresh_due {
                    self.last_kind = Some(MacosWheelKind::Discrete);
                    self.last_discrete_eval = Some(now);
                    Some(WheelEvalAction::MarkDiscrete)
                } else {
                    None
                }
            }
            MacosWheelKind::Precise => {
                if self.last_kind != Some(MacosWheelKind::Precise) {
                    self.last_kind = Some(MacosWheelKind::Precise);
                    self.last_discrete_eval = None;
                    Some(WheelEvalAction::MarkPrecise)
                } else {
                    None
                }
            }
        }
    }
}

// Sequence at the source, before IPC. An older evaluation must never overwrite a
// newer precise marker. Charge queueing delay against the JS freshness window.
#[cfg(any(target_os = "macos", test))]
fn js_for_action(action: WheelEvalAction, seq: u64, sent_ms: u128) -> String {
    let signal = match action {
        WheelEvalAction::MarkDiscrete => format!(
            "const ts=(window.performance?performance.now():Date.now())-Math.max(0,Date.now()-{sent_ms});\
             window.__HERMES_MACOS_WHEEL_KIND__='discrete';\
             window.__HERMES_LAST_DISCRETE_WHEEL_TS__=ts;\
             window.__HERMES_ON_MACOS_WHEEL_SIGNAL__?.('discrete',ts);"
        ),
        WheelEvalAction::MarkPrecise => "window.__HERMES_MACOS_WHEEL_KIND__='precise';\
             window.__HERMES_LAST_DISCRETE_WHEEL_TS__=0;\
             window.__HERMES_ON_MACOS_WHEEL_SIGNAL__?.('precise',0);"
            .to_owned(),
    };
    format!(
        "(()=>{{if((window.__HERMES_MACOS_WHEEL_SEQ__??0)>={seq})return;\
         window.__HERMES_MACOS_WHEEL_SEQ__={seq};{signal}}})();"
    )
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::{autoreleasepool, Retained, Weak};
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_app_kit::{NSEvent, NSEventMask, NSWindow};
    use objc2_foundation::NSString;
    use std::cell::RefCell;
    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicPtr, AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static MONITOR_TOKEN: AtomicPtr<AnyObject> = AtomicPtr::new(std::ptr::null_mut());

    static SIGNAL_SEQUENCE: AtomicU64 = AtomicU64::new(1);

    unsafe fn eval_wheel_script_on_wk_webview(wk_webview: &AnyObject, action: WheelEvalAction) {
        let seq = SIGNAL_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let sent_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let script = NSString::from_str(&js_for_action(action, seq, sent_ms));
        let completion: Option<&block2::DynBlock<dyn Fn(*mut AnyObject, *mut AnyObject)>> = None;
        let _: () =
            msg_send![wk_webview, evaluateJavaScript: &*script, completionHandler: completion];
    }

    /// Install the macOS local `NSEventMask::ScrollWheel` monitor for `window`.
    /// Must be called on the AppKit main thread (e.g. inside Tauri `setup`).
    pub fn install(window: &tauri::WebviewWindow) {
        if MainThreadMarker::new().is_none() {
            log::warn!("Skipping macOS wheel monitor install off main thread");
            return;
        }

        let ns_window_ptr = match window.ns_window() {
            Ok(ptr) if !ptr.is_null() => ptr,
            Ok(_) => {
                log::warn!("Skipping macOS wheel monitor: null NSWindow pointer");
                return;
            }
            Err(err) => {
                log::warn!("Failed to access NSWindow for macOS wheel monitor: {err}");
                return;
            }
        };

        let ns_window_addr = ns_window_ptr as usize;

        if let Err(err) = window.with_webview(move |webview| {
            if MainThreadMarker::new().is_none() {
                log::warn!("Skipping macOS wheel monitor install off main thread");
                return;
            }
            let wk_ptr = webview.inner().cast::<AnyObject>();
            if wk_ptr.is_null() {
                log::debug!("Skipping macOS wheel monitor: null WKWebView pointer");
                return;
            }
            // SAFETY: `with_webview` runs synchronously on the AppKit main
            // thread while `window` and its `WKWebView` are live. We verify
            // the selector before holding weak ObjC references.
            let (target_window, target_webview) = unsafe {
                let wk_obj = &*wk_ptr;
                let responds: Bool = msg_send![
                    wk_obj,
                    respondsToSelector: sel!(evaluateJavaScript:completionHandler:)
                ];
                if !responds.as_bool() {
                    log::warn!(
                        "WKWebView does not respond to evaluateJavaScript:completionHandler:; skipping wheel monitor"
                    );
                    return;
                }
                let attached_win: *const NSWindow = msg_send![wk_obj, window];
                let win_ptr = if !attached_win.is_null() {
                    attached_win
                } else {
                    ns_window_addr as *const NSWindow
                };
                (Weak::new(&*win_ptr), Weak::new(wk_obj))
            };

            let state = RefCell::new(WheelMonitorState::new());
            let handler = RcBlock::new(move |event_ptr: NonNull<NSEvent>| -> *mut NSEvent {
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    autoreleasepool(|_| {
                        let Some(mtm) = MainThreadMarker::new() else {
                            return;
                        };
                        let Some(main_window) = target_window.load() else {
                            return;
                        };
                        // SAFETY: AppKit passes a valid non-null `NSEvent` pointer
                        // for the duration of the local event monitor callback.
                        let event = unsafe { event_ptr.as_ref() };
                        let Some(event_window) = event.window(mtm) else {
                            return;
                        };
                        if Retained::as_ptr(&event_window) != Retained::as_ptr(&main_window) {
                            return;
                        }

                        let kind = classify_macos_scroll_event(
                            event.hasPreciseScrollingDeltas(),
                            event.phase().0,
                            event.momentumPhase().0,
                        );
                        let action = {
                            let Ok(mut guard) = state.try_borrow_mut() else {
                                return;
                            };
                            guard.on_event(kind, Instant::now())
                        };
                        let Some(action) = action else {
                            return;
                        };
                        let Some(wk_webview) = target_webview.load() else {
                            return;
                        };
                        // SAFETY: `wk_webview` is a retained live `WKWebView` on
                        // the main thread and passed selector verification above.
                        unsafe {
                            eval_wheel_script_on_wk_webview(&wk_webview, action);
                        }
                    });
                }));
                event_ptr.as_ptr()
            });

            // SAFETY: Called on the AppKit main thread; `handler` always returns
            // the original valid `NSEvent` pointer untouched.
            let Some(monitor) = (unsafe {
                NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                    NSEventMask::ScrollWheel,
                    &handler,
                )
            }) else {
                log::warn!("NSEvent::addLocalMonitorForEventsMatchingMask returned nil");
                return;
            };

            let raw = Retained::into_raw(monitor);
            let prev = MONITOR_TOKEN.swap(raw, Ordering::AcqRel);
            if !prev.is_null() {
                // SAFETY: `prev` was created by `Retained::into_raw` on the main
                // thread from a prior `addLocalMonitorForEventsMatchingMask` call.
                unsafe {
                    if let Some(prev_monitor) = Retained::from_raw(prev) {
                        NSEvent::removeMonitor(&prev_monitor);
                    }
                }
            }
            log::debug!("Installed macOS AppKit scroll-wheel hardware monitor");
        }) {
            log::warn!("Failed to access WKWebView for macOS wheel monitor: {err}");
        }
    }

    /// Remove the installed macOS `NSEvent` local monitor if present.
    pub fn uninstall() {
        if MainThreadMarker::new().is_none() {
            return;
        }
        let prev = MONITOR_TOKEN.swap(std::ptr::null_mut(), Ordering::AcqRel);
        if !prev.is_null() {
            // SAFETY: `prev` came from `Retained::into_raw` in `install` on
            // the AppKit main thread.
            unsafe {
                if let Some(prev_monitor) = Retained::from_raw(prev) {
                    NSEvent::removeMonitor(&prev_monitor);
                }
            }
            log::debug!("Removed macOS AppKit scroll-wheel hardware monitor");
        }
    }
}

#[cfg(target_os = "macos")]
pub use macos_impl::{install, uninstall};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discrete_script_orders_legacy_markers_before_optional_signal() {
        let script = js_for_action(WheelEvalAction::MarkDiscrete, 7, 123456);
        assert!(script.contains("if((window.__HERMES_MACOS_WHEEL_SEQ__??0)>=7)return;"));
        assert!(script.contains("window.__HERMES_MACOS_WHEEL_SEQ__=7;const ts="));
        assert!(script.contains("Date.now()-123456"));
        assert!(script.ends_with(
            "window.__HERMES_MACOS_WHEEL_KIND__='discrete';\
             window.__HERMES_LAST_DISCRETE_WHEEL_TS__=ts;\
             window.__HERMES_ON_MACOS_WHEEL_SIGNAL__?.('discrete',ts);})();"
        ));
    }

    #[test]
    fn precise_script_invalidates_older_signals_and_clears_timestamp() {
        let script = js_for_action(WheelEvalAction::MarkPrecise, 8, 123457);
        assert!(script.ends_with(
            "window.__HERMES_MACOS_WHEEL_SEQ__=8;\
             window.__HERMES_MACOS_WHEEL_KIND__='precise';\
             window.__HERMES_LAST_DISCRETE_WHEEL_TS__=0;\
             window.__HERMES_ON_MACOS_WHEEL_SIGNAL__?.('precise',0);})();"
        ));
    }

    #[test]
    fn classifies_discrete_mechanical_wheel_only_when_non_precise_and_non_gesture() {
        assert_eq!(
            classify_macos_scroll_event(false, 0, 0),
            MacosWheelKind::Discrete
        );
        // Trackpad / Magic Mouse / Mos / LinearMouse set hasPreciseScrollingDeltas = true
        assert_eq!(
            classify_macos_scroll_event(true, 0, 0),
            MacosWheelKind::Precise
        );
        assert_eq!(
            classify_macos_scroll_event(true, 4, 0),
            MacosWheelKind::Precise
        );
        // Any active gesture phase or momentum phase is always precise
        assert_eq!(
            classify_macos_scroll_event(false, 1, 0),
            MacosWheelKind::Precise
        );
        assert_eq!(
            classify_macos_scroll_event(false, 0, 4),
            MacosWheelKind::Precise
        );
    }

    #[test]
    fn trackpad_120hz_stream_triggers_zero_eval_storm() {
        let mut state = WheelMonitorState::new();
        let t0 = Instant::now();

        // First precise event clears any discrete state once.
        assert_eq!(
            state.on_event(MacosWheelKind::Precise, t0),
            Some(WheelEvalAction::MarkPrecise)
        );

        // Next 200 trackpad events at 120Hz (~8ms apart) emit ZERO evals.
        let mut eval_count = 0usize;
        for idx in 1..=200 {
            let t = t0 + Duration::from_millis(idx * 8);
            if state.on_event(MacosWheelKind::Precise, t).is_some() {
                eval_count += 1;
            }
        }
        assert_eq!(eval_count, 0);
        assert_eq!(state.last_kind(), Some(MacosWheelKind::Precise));
    }

    #[test]
    fn switches_between_precise_and_discrete_on_first_event_without_delay() {
        let mut state = WheelMonitorState::new();
        let t0 = Instant::now();

        // Start on trackpad.
        assert_eq!(
            state.on_event(MacosWheelKind::Precise, t0),
            Some(WheelEvalAction::MarkPrecise)
        );
        assert_eq!(
            state.on_event(MacosWheelKind::Precise, t0 + Duration::from_millis(8)),
            None
        );

        // Immediately switch to mechanical mouse wheel (even 4ms later): immediate eval.
        let t_mouse = t0 + Duration::from_millis(12);
        assert_eq!(
            state.on_event(MacosWheelKind::Discrete, t_mouse),
            Some(WheelEvalAction::MarkDiscrete)
        );

        // Normal mechanical ticks (~80ms apart) refresh every tick.
        assert_eq!(
            state.on_event(
                MacosWheelKind::Discrete,
                t_mouse + Duration::from_millis(80)
            ),
            Some(WheelEvalAction::MarkDiscrete)
        );

        // Immediately switch back to trackpad (5ms later): immediate clear, then 0 evals.
        let t_back = t_mouse + Duration::from_millis(85);
        assert_eq!(
            state.on_event(MacosWheelKind::Precise, t_back),
            Some(WheelEvalAction::MarkPrecise)
        );
        assert_eq!(
            state.on_event(MacosWheelKind::Precise, t_back + Duration::from_millis(8)),
            None
        );
    }

    #[test]
    fn throttles_ultra_fast_free_spin_discrete_bursts_while_keeping_window_fresh() {
        let mut state = WheelMonitorState::new();
        let t0 = Instant::now();

        assert_eq!(
            state.on_event(MacosWheelKind::Discrete, t0),
            Some(WheelEvalAction::MarkDiscrete)
        );
        // 8ms, 16ms, 24ms inside the 32ms throttle window are coalesced.
        assert_eq!(
            state.on_event(MacosWheelKind::Discrete, t0 + Duration::from_millis(8)),
            None
        );
        assert_eq!(
            state.on_event(MacosWheelKind::Discrete, t0 + Duration::from_millis(16)),
            None
        );
        assert_eq!(
            state.on_event(MacosWheelKind::Discrete, t0 + Duration::from_millis(24)),
            None
        );
        // At 32ms, refreshes cleanly (well within JS 150ms freshness window).
        assert_eq!(
            state.on_event(MacosWheelKind::Discrete, t0 + Duration::from_millis(32)),
            Some(WheelEvalAction::MarkDiscrete)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn nsevent_class_exposes_local_monitor_selectors_and_uninstall_is_idempotent() {
        use objc2::runtime::{AnyClass, Bool};
        use objc2::{msg_send, sel};

        let cls = AnyClass::get(c"NSEvent").expect("NSEvent class exists on macOS");
        // SAFETY: Querying Objective-C class metadata is thread-safe.
        unsafe {
            let has_add: Bool = msg_send![cls, respondsToSelector: sel!(addLocalMonitorForEventsMatchingMask:handler:)];
            let has_remove: Bool = msg_send![cls, respondsToSelector: sel!(removeMonitor:)];
            assert!(has_add.as_bool());
            assert!(has_remove.as_bool());
        }
        // Safe no-op when no monitor is installed (and off main thread in test runner).
        uninstall();
    }
}
