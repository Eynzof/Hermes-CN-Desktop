import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";

/**
 * Listens for native system-tray navigation events (`tray-navigate`), drains
 * any cold-start pending route cached before React mounted (e.g. clicking a
 * tray item right after `--autostart` silent boot), and notifies Rust when the
 * browser regains network connectivity (`online`) so the IM gateway watchdog
 * resets backoff immediately.
 */
export function TrayNavigationListener() {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    const bridge = window.hermesDesktop;
    let active = true;

    const handleRoute = (rawPath: string | null | undefined) => {
      const target = rawPath?.trim();
      if (!target || !target.startsWith("/")) return;
      navigateRef.current(target);
    };

    // 1. Drain any route buffered in JS between installTauriBridge() and mount.
    const buffered = bridge?.consumePendingTrayRoute?.();
    if (buffered) {
      handleRoute(buffered);
    }

    // 2. Drain any route buffered on the Rust side during cold start.
    if (typeof bridge?.takePendingTrayRoute === "function") {
      void bridge.takePendingTrayRoute().then(
        (pending) => {
          if (active && pending) handleRoute(pending);
        },
        () => {},
      );
    }

    // 3. Subscribe to live tray-navigate events.
    const unsubscribeTray = bridge?.onTrayNavigate?.((payload) => {
      handleRoute(payload?.path);
    });

    // 4. Forward OS network-online events to Rust wake self-healing.
    const onOnline = () => {
      void bridge?.backgroundNotifyNetworkOnline?.().catch(() => {});
    };
    window.addEventListener("online", onOnline);

    return () => {
      active = false;
      unsubscribeTray?.();
      window.removeEventListener("online", onOnline);
    };
  }, []);

  return null;
}
