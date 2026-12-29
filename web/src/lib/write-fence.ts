import { sessionStorageKey } from "@/lib/connection-scope";
import { runtime } from "@/lib/runtime";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
} from "@/lib/session-profile";
import { ensureBackendCompatible } from "@/lib/version-check";

export const STALE_CONTEXT_MSG = "当前档案或连接已切换，操作已取消。";

export function subscribeRuntimeChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

export function getHomeChannelConnectionScope(): string {
  return sessionStorageKey("home-channel");
}

export function makeStaleAbortError(): Error {
  const error = new Error(STALE_CONTEXT_MSG);
  error.name = "AbortError";
  return error;
}

export function isFenceAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { name?: unknown; message?: unknown; code?: unknown };
  if (record.name === "AbortError") return true;
  if (typeof record.message === "string") {
    if (record.message === STALE_CONTEXT_MSG) return true;
    if (/origin\s*violation|OriginViolation/i.test(record.message)) return true;
  }
  if (typeof record.code === "string" && /origin_violation/i.test(record.code)) return true;
  return false;
}

export function normalizeHttpBaseUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export interface HomeChannelWriteFence {
  generation: number;
  connectionScope: string;
  connectionMode: string;
  apiBaseUrl: string;
  dashboardApiBaseUrl: string;
  gatewayUrl: string;
  principal: string;
  sessionToken: string;
  currentProfile: string;
  nativeProfileGeneration: number | undefined;
  nativeBaseUrl: string | null;
  isAlive?: () => boolean;
}

export interface WriteFenceInput {
  fence?: HomeChannelWriteFence;
  expectedGeneration?: number;
  expectedConnectionScope?: string;
  isAlive?: () => boolean;
}

export function captureWriteFence(isAlive?: () => boolean): HomeChannelWriteFence {
  const cfg = typeof window === "undefined" ? undefined : window.__HERMES_RUNTIME__;
  return {
    generation: getProfileSwitchGeneration(),
    connectionScope: getHomeChannelConnectionScope(),
    connectionMode: runtime.getConnectionMode(),
    apiBaseUrl: cfg?.apiBaseUrl ?? "",
    dashboardApiBaseUrl: cfg?.dashboardApiBaseUrl ?? "",
    gatewayUrl: cfg?.gatewayUrl ?? "",
    principal: cfg?.principal ?? "",
    sessionToken: cfg?.sessionToken ?? "",
    currentProfile: cfg?.currentProfile ?? "",
    nativeProfileGeneration: cfg?.profileGeneration,
    nativeBaseUrl: normalizeHttpBaseUrl(cfg?.dashboardApiBaseUrl ?? cfg?.apiBaseUrl),
    isAlive,
  };
}

export function resolveWriteFence(input: WriteFenceInput): HomeChannelWriteFence {
  if (input.fence) {
    return input.isAlive && !input.fence.isAlive
      ? { ...input.fence, isAlive: input.isAlive }
      : input.fence;
  }
  const captured = captureWriteFence(input.isAlive);
  return {
    ...captured,
    generation: input.expectedGeneration ?? captured.generation,
    connectionScope: input.expectedConnectionScope ?? captured.connectionScope,
  };
}

export function isWriteFenceValid(fence: HomeChannelWriteFence): boolean {
  if (fence.isAlive && !fence.isAlive()) return false;
  if (!isCurrentProfileGeneration(fence.generation)) return false;
  if (getHomeChannelConnectionScope() !== fence.connectionScope) return false;
  const cfg = typeof window === "undefined" ? undefined : window.__HERMES_RUNTIME__;
  if (runtime.getConnectionMode() !== fence.connectionMode) return false;
  if ((cfg?.apiBaseUrl ?? "") !== fence.apiBaseUrl) return false;
  if ((cfg?.dashboardApiBaseUrl ?? "") !== fence.dashboardApiBaseUrl) return false;
  if ((cfg?.gatewayUrl ?? "") !== fence.gatewayUrl) return false;
  if ((cfg?.principal ?? "") !== fence.principal) return false;
  if ((cfg?.sessionToken ?? "") !== fence.sessionToken) return false;
  if ((cfg?.currentProfile ?? "") !== fence.currentProfile) return false;
  if (
    fence.nativeProfileGeneration !== undefined &&
    typeof cfg?.profileGeneration === "number" &&
    cfg.profileGeneration !== fence.nativeProfileGeneration
  ) {
    return false;
  }
  return true;
}

export function assertWriteFence(
  fence: HomeChannelWriteFence,
  remoteBlockedError: () => Error,
): void {
  if (runtime.isRemote()) {
    throw remoteBlockedError();
  }
  if (!isWriteFenceValid(fence)) {
    throw makeStaleAbortError();
  }
}

async function assertNativeRuntimeFence(
  fence: HomeChannelWriteFence,
  remoteBlockedError: () => Error,
): Promise<void> {
  const fetchConfig =
    typeof window !== "undefined" ? window.hermesDesktop?.fetchRuntimeConfig : undefined;
  if (typeof fetchConfig !== "function") return;
  let live: Partial<NonNullable<Window["__HERMES_RUNTIME__"]>> | undefined;
  try {
    live = await fetchConfig();
  } catch {
    throw makeStaleAbortError();
  }
  if (!live) return;
  if (live.connectionMode === "remote") {
    throw remoteBlockedError();
  }
  if (live.connectionMode !== undefined && live.connectionMode !== fence.connectionMode) {
    throw makeStaleAbortError();
  }
  // Compare effective HTTP target (`dashboardApiBaseUrl ?? apiBaseUrl`) so managed Tauri
  // Vite dev mode (which hides renderer `apiBaseUrl`/`gatewayUrl` while retaining
  // `dashboardApiBaseUrl`) never false-aborts when the native backend has not switched.
  const liveBaseUrl = normalizeHttpBaseUrl(live.dashboardApiBaseUrl ?? live.apiBaseUrl);
  if (
    (live.dashboardApiBaseUrl !== undefined || live.apiBaseUrl !== undefined) &&
    liveBaseUrl !== fence.nativeBaseUrl
  ) {
    throw makeStaleAbortError();
  }
  // Only compare raw `gatewayUrl` when the renderer holds a visible gatewayUrl (not hidden
  // by managed Vite dev mode). If hidden, also cross-check live gateway host against nativeBaseUrl.
  if (live.gatewayUrl !== undefined) {
    if (fence.gatewayUrl !== "") {
      if ((live.gatewayUrl ?? "") !== fence.gatewayUrl) {
        throw makeStaleAbortError();
      }
    } else if (fence.nativeBaseUrl && live.gatewayUrl) {
      try {
        if (new URL(live.gatewayUrl).host !== new URL(fence.nativeBaseUrl).host) {
          throw makeStaleAbortError();
        }
      } catch (err) {
        if (isFenceAbortError(err)) throw err;
      }
    }
  }
  if (live.principal !== undefined && (live.principal ?? "") !== fence.principal) {
    throw makeStaleAbortError();
  }
  if (
    live.sessionToken !== undefined &&
    fence.sessionToken !== "" &&
    live.sessionToken !== fence.sessionToken
  ) {
    throw makeStaleAbortError();
  }
  if (
    live.currentProfile !== undefined &&
    fence.currentProfile !== "" &&
    live.currentProfile !== fence.currentProfile
  ) {
    throw makeStaleAbortError();
  }
  if (
    fence.nativeProfileGeneration !== undefined &&
    typeof live.profileGeneration === "number" &&
    live.profileGeneration !== fence.nativeProfileGeneration
  ) {
    throw makeStaleAbortError();
  }
}

export async function verifyFenceBeforeWrite(
  fence: HomeChannelWriteFence,
  remoteBlockedError: () => Error,
): Promise<void> {
  assertWriteFence(fence, remoteBlockedError);
  // Pre-run version compatibility gate when transport can execute it so any
  // backend/profile switch while /api/version is pending aborts BEFORE dispatch.
  if (runtime.platform !== "tauri" || typeof window.hermesDesktop?.request === "function") {
    await ensureBackendCompatible();
    assertWriteFence(fence, remoteBlockedError);
  }
  await assertNativeRuntimeFence(fence, remoteBlockedError);
  assertWriteFence(fence, remoteBlockedError);
}

/**
 * When routing writes over Tauri/Electron native IPC, pin the absolute origin
 * captured at fence time so Rust's `api_proxy.rs` atomically rejects with
 * `OriginViolation` if the native backend switched before the renderer reloaded.
 */
export function pinNativeWritePath(fence: HomeChannelWriteFence, relativePath: string): string {
  if (typeof window === "undefined") return relativePath;
  if (typeof window.hermesDesktop?.request !== "function") return relativePath;
  const cfg = window.__HERMES_RUNTIME__;
  const nativeIpcActive =
    (runtime.platform === "tauri" && (Boolean(cfg?.apiBaseUrl) || cfg?.backendReady === true)) ||
    (runtime.platform === "electron" && Boolean(cfg?.apiBaseUrl));
  if (!nativeIpcActive || !fence.nativeBaseUrl) return relativePath;
  return `${fence.nativeBaseUrl}${relativePath.startsWith("/") ? relativePath : `/${relativePath}`}`;
}
