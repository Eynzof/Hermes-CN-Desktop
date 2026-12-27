import { BUILD_COMMIT, DESKTOP_VERSION, versionLabel } from "../build-info";
import type { DesktopFileDropPayload } from "../runtime";

let invoke: typeof import("@tauri-apps/api/core").invoke;

export function isTauriDevMode(envDev = import.meta.env.DEV): boolean {
  return envDev;
}

const BASE64_CHUNK_SIZE = 0x8000;
type TauriFileDropPosition = {
  x: number;
  y: number;
};

export type TauriFileDropEventPayload =
  | { type: "enter"; paths?: string[]; position?: TauriFileDropPosition }
  | { type: "over"; position?: TauriFileDropPosition }
  | { type: "drop"; paths?: string[]; position?: TauriFileDropPosition }
  | { type: "leave" };

export interface BootstrapVersionLine {
  label: "界面";
  version: string;
  commit: string;
}

function shortBootstrapCommit(commit: string | undefined): string {
  const normalized = commit?.trim() ?? "";
  if (!normalized || normalized === "unknown") return "—";
  return normalized.slice(0, 4);
}

export function buildBootstrapVersionLine(): BootstrapVersionLine {
  return {
    label: "界面",
    version: versionLabel(DESKTOP_VERSION),
    commit: shortBootstrapCommit(BUILD_COMMIT),
  };
}

export function arrayBufferToBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  const chunks: string[] = [];

  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_SIZE)));
  }

  return btoa(chunks.join(""));
}

export async function ensureInvoke() {
  if (!invoke) {
    const mod = await import("@tauri-apps/api/core");
    invoke = mod.invoke;
  }
  return invoke;
}

// Tear down a Tauri event listener without ever surfacing an unhandled rejection.
// When a listener is unlistened before its async registration has fully landed
// in Tauri's internal map (e.g. React StrictMode mount→unmount racing the
// onDragDropEvent/listen promise), Tauri's injected unregisterListener throws
// "undefined is not an object (evaluating 'listeners[eventId].handlerId')".
// The unlisten can fail either synchronously or as a rejected promise depending
// on the transport, so guard both. The listener is gone regardless — swallow it.
export function safeUnlisten(unlisten: (() => void) | null | undefined): void {
  if (!unlisten) return;
  try {
    const result = unlisten() as unknown;
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      void (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Listener was never fully registered or was already removed.
  }
}

// Tauri's webview onDragDropEvent wraps its unlisten so the actual teardown runs
// in a detached promise that never reaches safeUnlisten's catch above. When that
// teardown loses the StrictMode mount→unmount race, its
// "listeners[eventId].handlerId" TypeError surfaces as an *unhandled* rejection
// even though the listener is already gone and nothing is broken. Swallow exactly
// that signature (the Tauri-internal "handlerId" field name — app code never
// throws it) and let every other rejection propagate untouched.
let rejectionGuardInstalled = false;

function isTauriListenerTeardownRejection(reason: unknown): boolean {
  const message =
    reason instanceof Error
      ? reason.message
      : typeof reason === "string"
        ? reason
        : "";
  // WebKit: "undefined is not an object (evaluating 'listeners[eventId].handlerId')"
  // Chromium: "Cannot read properties of undefined (reading 'handlerId')"
  return message.includes("handlerId");
}

export function installTauriRejectionGuard(): void {
  if (rejectionGuardInstalled || typeof window === "undefined") return;
  if (typeof window.addEventListener !== "function") return;
  rejectionGuardInstalled = true;
  window.addEventListener("unhandledrejection", (event) => {
    if (isTauriListenerTeardownRejection(event.reason)) {
      event.preventDefault();
    }
  });
}

export interface TauriIpcError extends Error {
  code?: string;
  kind?: string;
  details?: unknown;
  raw?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function normalizeTauriInvokeError(error: unknown): Error {
  if (error instanceof Error) return error;

  if (isRecord(error)) {
    const message = typeof error.message === "string" && error.message.trim()
      ? error.message
      : JSON.stringify(error);
    const normalized = new Error(message) as TauriIpcError;
    if (typeof error.code === "string") normalized.code = error.code;
    if (typeof error.kind === "string") normalized.kind = error.kind;
    if ("details" in error) normalized.details = error.details;
    normalized.raw = error;
    return normalized;
  }

  return new Error(String(error));
}

export async function invokeCommand<T = any>(command: string, args?: Record<string, unknown>): Promise<T> {
  const inv = await ensureInvoke();
  try {
    return await inv<T>(command, args);
  } catch (error) {
    throw normalizeTauriInvokeError(error);
  }
}

export function normalizeFileDropPayload(payload: TauriFileDropEventPayload): DesktopFileDropPayload {
  return {
    phase: payload.type,
    paths: "paths" in payload && Array.isArray(payload.paths) ? payload.paths : [],
    position: "position" in payload && payload.position
      ? { x: payload.position.x, y: payload.position.y }
      : undefined,
  };
}

