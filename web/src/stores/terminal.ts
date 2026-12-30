import { atom, type createStore } from "jotai";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import { terminalBridge, type TerminalSessionInfo } from "@/lib/terminal-bridge";

export type TerminalDockMode = "closed" | "drawer" | "maximized";
export type TerminalStatus = "starting" | "ready" | "error" | "closed" | "unsupported";
export type TerminalPurpose = "shell" | "gatewaySetup" | "gatewayStatus";

export interface TerminalTabState {
  id: string;
  /** Backend PTY id once started or restored (used for status & explicit close). */
  terminalId: string | null;
  /** Non-null only for pre-existing PTY sessions discovered via `terminal_list` to attach on mount. */
  attachTerminalId: string | null;
  title: string;
  customTitle: string | null;
  purpose: TerminalPurpose;
  cwd: string | null;
  hermesHome: string | null;
  hermesBin: string | null;
  hermesReady: boolean | null;
  runtimeVersion: string | null;
  shell: string | null;
  profile: string | null;
  status: TerminalStatus;
  exitCode: number | null;
  truncated: boolean;
  error: string | null;
  /** Bumped on in-place restart without page reload. */
  generation: number;
}

export interface PendingTerminalLaunch {
  purpose: TerminalPurpose;
  nonce: number;
}

export const TERMINAL_FORCE_DARK_STORAGE_KEY = "hermes-terminal-force-dark";
export const TERMINAL_FONT_SIZE_STORAGE_KEY = "hermes-terminal-font-size";
export const TERMINAL_DRAWER_HEIGHT_STORAGE_KEY = "hermes-terminal-drawer-height";
export const MIN_TERMINAL_FONT_SIZE = 11;
export const MAX_TERMINAL_FONT_SIZE = 18;
export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const MIN_TERMINAL_DRAWER_HEIGHT = 180;
export const DEFAULT_TERMINAL_DRAWER_RATIO = 0.35;

let nextLocalTabSeq = 1;

export function createLocalTabId(): string {
  return `term-tab-${Date.now()}-${nextLocalTabSeq++}`;
}

export function basenameOfPath(value: string | null | undefined): string {
  if (!value) return "";
  const cleaned = value.replace(/[\\/]+$/, "");
  if (!cleaned) return value;
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

/**
 * Format a compact 2-segment path label (e.g. `runtime/hermes-home`) for the
 * kernel path capsule in the terminal toolbar.
 */
export function formatShortKernelPath(value: string | null | undefined): string {
  if (!value) return "runtime/hermes-home";
  const cleaned = value.replace(/[\\/]+$/, "");
  if (!cleaned) return "runtime/hermes-home";
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  }
  return parts[0] || "runtime/hermes-home";
}

export function formatTerminalTabTitle(
  _shell: string | null | undefined,
  cwd: string | null | undefined,
  purpose: TerminalPurpose = "shell",
): string {
  if (purpose === "gatewaySetup") return "网关接入";
  if (purpose === "gatewayStatus") return "网关状态";
  const dirName = basenameOfPath(cwd);
  return dirName || "hermes-home";
}

export function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.max(MIN_TERMINAL_FONT_SIZE, Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(size)));
}

export function createTabFromPurpose(
  purpose: TerminalPurpose = "shell",
  profile: string | null = null,
): TerminalTabState {
  return {
    id: createLocalTabId(),
    terminalId: null,
    attachTerminalId: null,
    title: formatTerminalTabTitle(null, null, purpose),
    customTitle: null,
    purpose,
    cwd: null,
    hermesHome: null,
    hermesBin: null,
    hermesReady: null,
    runtimeVersion: null,
    shell: null,
    profile,
    status: "starting",
    exitCode: null,
    truncated: false,
    error: null,
    generation: 1,
  };
}

export function createTabFromSessionInfo(info: TerminalSessionInfo): TerminalTabState {
  return {
    id: createLocalTabId(),
    terminalId: info.terminalId,
    attachTerminalId: info.terminalId,
    title: formatTerminalTabTitle(info.shell, info.cwd, "shell"),
    customTitle: null,
    purpose: "shell",
    cwd: info.cwd,
    hermesHome: info.hermesHome ?? null,
    hermesBin: info.hermesBin ?? null,
    hermesReady: typeof info.hermesReady === "boolean" ? info.hermesReady : null,
    runtimeVersion: null,
    shell: info.shell,
    profile: info.profile,
    status: info.alive ? "ready" : "closed",
    exitCode: info.exitCode,
    truncated: false,
    error: null,
    generation: 1,
  };
}

export function clampDrawerHeight(heightPx: number, viewportHeight: number): number {
  const safeViewport = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
  const maxHeight = Math.max(MIN_TERMINAL_DRAWER_HEIGHT, Math.floor(safeViewport * 0.78));
  const rounded = Math.round(heightPx / 4) * 4;
  return Math.max(MIN_TERMINAL_DRAWER_HEIGHT, Math.min(maxHeight, rounded));
}

export function resolveDefaultDrawerHeight(viewportHeight: number): number {
  const safeViewport = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
  return clampDrawerHeight(safeViewport * DEFAULT_TERMINAL_DRAWER_RATIO, safeViewport);
}

/** Whether the terminal workspace has ever been activated in this window. */
export const terminalActivatedAtom = atom<boolean>(false);

/** Retained closed-by-default dock mode atom for right-panel layout compatibility. */
export const terminalDockModeAtom = atom<TerminalDockMode>("closed");

/** True while `/console` route is mounted. */
export const consoleRouteActiveAtom = atom<boolean>(false);

/** Retained host-top offset atom for legacy references. */
export const consoleHostTopAtom = atom<number>(44);

/** Always false once bottom GlobalTerminalDock is retired from AppShell. */
export const globalTerminalDockMountedAtom = atom<boolean>(false);

/**
 * User toggle preference for the `/console` right-side command sidebar:
 * `null` = responsive auto (open on wide >= 1040px, collapsed on narrow < 1040px).
 */
export const terminalCliDrawerPrefAtom = atom<boolean | null>(null);

/** Legacy boolean drawer atom kept for compatibility. */
export const terminalCliDrawerOpenAtom = atom<boolean>(true);

/** Persisted preference: keep dark terminal palette even in `light-modern` app theme. */
export const terminalForceDarkInLightAtom = atom<boolean>(
  readUiValue<boolean>(TERMINAL_FORCE_DARK_STORAGE_KEY, false),
);

export const setTerminalForceDarkInLightAtom = atom(null, (_get, set, next: boolean) => {
  set(terminalForceDarkInLightAtom, next);
  writeUiValue(TERMINAL_FORCE_DARK_STORAGE_KEY, next);
});

/** Persisted terminal font size (11–18px, default 13px). */
export const terminalFontSizeAtom = atom<number>(
  clampTerminalFontSize(
    readUiValue<number>(TERMINAL_FONT_SIZE_STORAGE_KEY, DEFAULT_TERMINAL_FONT_SIZE),
  ),
);

export const setTerminalFontSizeAtom = atom(null, (_get, set, nextSize: number) => {
  const clamped = clampTerminalFontSize(nextSize);
  set(terminalFontSizeAtom, clamped);
  writeUiValue(TERMINAL_FONT_SIZE_STORAGE_KEY, clamped);
});

export const stepTerminalFontSizeAtom = atom(
  null,
  (get, set, action: "in" | "out" | "reset") => {
    const current = get(terminalFontSizeAtom);
    const next =
      action === "reset"
        ? DEFAULT_TERMINAL_FONT_SIZE
        : clampTerminalFontSize(current + (action === "in" ? 1 : -1));
    set(terminalFontSizeAtom, next);
    writeUiValue(TERMINAL_FONT_SIZE_STORAGE_KEY, next);
  },
);

/** Persisted drawer height in pixels (retained for compatibility). */
export const terminalDrawerHeightAtom = atom<number | null>(
  readUiValue<number | null>(TERMINAL_DRAWER_HEIGHT_STORAGE_KEY, null),
);

export const setTerminalDrawerHeightAtom = atom(null, (_get, set, heightPx: number | null) => {
  set(terminalDrawerHeightAtom, heightPx);
  writeUiValue(TERMINAL_DRAWER_HEIGHT_STORAGE_KEY, heightPx);
});

export type TerminalDiscoveryState = "idle" | "discovering" | "done";

/** Single-shot cold-start `terminal_list` discovery state shared across `/console` and rail. */
export const terminalDiscoveryStateAtom = atom<TerminalDiscoveryState>("idle");

/** All persistent terminal tabs managed by the shared PTY pool. */
export const terminalTabsAtom = atom<TerminalTabState[]>([]);

/** Currently selected tab ID in the shared PTY pool. */
export const activeTerminalTabIdAtom = atom<string | null>(null);

/** Pending launch request from deep links like `/console?run=gateway-setup`. */
export const pendingTerminalLaunchAtom = atom<PendingTerminalLaunch | null>(null);

/** Whether the terminal route is active. */
export const terminalVisibleAtom = atom<boolean>((get) => {
  return get(consoleRouteActiveAtom) || get(terminalDockModeAtom) !== "closed";
});

/** Number of tabs with a live or starting PTY process. */
export const terminalAliveCountAtom = atom<number>((get) => {
  return get(terminalTabsAtom).filter(
    (tab) => tab.status === "ready" || (tab.status === "starting" && tab.terminalId !== null),
  ).length;
});

/** Retained no-op-safe atoms for compatibility. */
export const toggleTerminalDockAtom = atom(null, (get, set) => {
  const mode = get(terminalDockModeAtom);
  if (mode === "closed") {
    set(terminalActivatedAtom, true);
    set(terminalDockModeAtom, "drawer");
  } else {
    set(terminalDockModeAtom, "closed");
  }
});

export const openTerminalDockAtom = atom(
  null,
  (_get, set, mode: Exclude<TerminalDockMode, "closed"> = "drawer") => {
    set(terminalActivatedAtom, true);
    set(terminalDockModeAtom, mode);
  },
);

export const closeTerminalDockAtom = atom(null, (_get, set) => {
  set(terminalDockModeAtom, "closed");
});

/**
 * Single-shot cold-start discovery of pre-existing Rust PTY sessions per Jotai store.
 * Immune to StrictMode remounts and NEVER re-runs when the user closes the last tab.
 */
export function runColdTerminalDiscoveryOnce(store: ReturnType<typeof createStore>): void {
  if (store.get(terminalDiscoveryStateAtom) !== "idle") return;
  if (!terminalBridge.isSupported()) {
    store.set(terminalDiscoveryStateAtom, "done");
    return;
  }
  store.set(terminalDiscoveryStateAtom, "discovering");
  void terminalBridge
    .list()
    .then((sessions) => {
      if (sessions.length > 0) {
        const restored = sessions.map(createTabFromSessionInfo);
        const preferred =
          restored.find((item) => item.status === "ready") ?? restored[restored.length - 1]!;
        store.set(terminalTabsAtom, (prev) => (prev.length > 0 ? prev : restored));
        store.set(activeTerminalTabIdAtom, (prev) => prev ?? preferred.id);
      }
    })
    .catch(() => {})
    .finally(() => {
      store.set(terminalDiscoveryStateAtom, "done");
    });
}
