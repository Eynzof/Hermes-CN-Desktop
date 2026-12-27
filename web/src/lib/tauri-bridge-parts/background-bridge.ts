import type {
  AutostartStatus,
  BackgroundServiceSnapshot,
  BackgroundSettings,
  BackgroundSettingsPatch,
  QuitConfirmPayload,
  TrayNavigatePayload,
  WakeReconnectResult,
} from "../runtime";
import { invokeCommand, safeUnlisten } from "./ipc-helpers";

let pendingTrayRoute: string | null = null;
const trayNavigateListeners = new Set<(payload: TrayNavigatePayload) => void>();
let earlyTrayNavigateBound = false;

export function registerEarlyTrayNavigateListener(): void {
  if (earlyTrayNavigateBound || typeof window === "undefined") return;
  earlyTrayNavigateBound = true;
  import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<TrayNavigatePayload>("tray-navigate", (event) => {
        const path = event.payload?.path?.trim();
        if (!path) return;
        if (trayNavigateListeners.size === 0) {
          pendingTrayRoute = path;
          return;
        }
        trayNavigateListeners.forEach((listener) => listener({ path }));
      }))
    .catch(() => {
      earlyTrayNavigateBound = false;
    });
}

function subscribeTauriEvent<T>(eventName: string, handler: (payload: T) => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  import("@tauri-apps/api/event")
    .then(({ listen }) => listen<T>(eventName, (event) => handler(event.payload)))
    .then((fn) => {
      if (disposed) safeUnlisten(fn);
      else unlisten = fn;
    })
    .catch(() => {});
  return () => {
    disposed = true;
    safeUnlisten(unlisten);
  };
}

export const tauriBackgroundBridge = {
  onAutostartChanged(handler: (status: AutostartStatus) => void): () => void {
    return subscribeTauriEvent("autostart-changed", handler);
  },

  async backgroundStatus(): Promise<BackgroundServiceSnapshot> {
    return invokeCommand("background_status");
  },

  async getBackgroundSettings(): Promise<BackgroundSettings> {
    return invokeCommand("get_background_settings");
  },

  async saveBackgroundSettings(input: BackgroundSettingsPatch): Promise<BackgroundSettings> {
    return invokeCommand("save_background_settings", { input });
  },

  async backgroundWakeReconnect(): Promise<WakeReconnectResult> {
    return invokeCommand("background_wake_reconnect");
  },

  async backgroundNotifyNetworkOnline(): Promise<boolean> {
    return invokeCommand("background_notify_network_online");
  },

  async backgroundRequestQuit(): Promise<void> {
    return invokeCommand("background_request_quit");
  },

  async backgroundConfirmQuit(input?: { dontAskAgain?: boolean }): Promise<void> {
    return invokeCommand("background_confirm_quit", { input: input ?? {} });
  },

  async backgroundCancelQuit(input?: { keepInBackground?: boolean }): Promise<void> {
    return invokeCommand("background_cancel_quit", { input: input ?? {} });
  },

  async takePendingTrayRoute(): Promise<string | null> {
    return invokeCommand("take_pending_tray_route");
  },

  consumePendingTrayRoute(): string | null {
    const next = pendingTrayRoute;
    pendingTrayRoute = null;
    return next;
  },

  onTrayNavigate(handler: (payload: TrayNavigatePayload) => void): () => void {
    registerEarlyTrayNavigateListener();
    trayNavigateListeners.add(handler);
    return () => {
      trayNavigateListeners.delete(handler);
    };
  },

  onQuitConfirmRequested(handler: (payload: QuitConfirmPayload) => void): () => void {
    return subscribeTauriEvent("quit-confirm-requested", handler);
  },

  onBackgroundSettingsChanged(handler: (settings: BackgroundSettings) => void): () => void {
    return subscribeTauriEvent("background-settings-changed", handler);
  },
};
