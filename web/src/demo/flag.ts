import { useSyncExternalStore } from "react";
import type { AttachmentUploadResult } from "@hermes/protocol";
import type { GatewayClientLike } from "@/lib/gateway-client-types";
import type { KanbanEventsQuery } from "@/lib/kanban/socket";

export interface DemoEntryContext {
  returnPath: string;
  enteredFromGuide: boolean;
  hadConfiguredModel: boolean;
}

export interface DemoNotice {
  id: number;
  message: string;
  actionLabel?: string;
  actionPath?: string;
}

export interface DemoModeSnapshot {
  active: boolean;
  entering: boolean;
  exiting?: boolean;
  exitingTargetPath: string | null;
  resetEpoch: number;
  entryContext: DemoEntryContext | null;
  tourOpen: boolean;
  activeProfile: string;
  notice: DemoNotice | null;
}

export interface DemoParser<T> {
  parse(value: unknown): T;
}

export interface DemoTransportHooks {
  fetchJSON<T>(path: string, init?: RequestInit, parser?: DemoParser<T>): Promise<T>;
  fetchMediaDataUrl(path: string, ownerProfile?: string | null): Promise<string>;
  uploadAttachmentFile(
    sessionId: string,
    file: File,
    onProgress?: (percent: number) => void,
    profile?: string | null,
  ): Promise<AttachmentUploadResult>;
  uploadKanbanAttachment(taskId: string, board: string, file: File): Promise<unknown>;
}

export type DemoKanbanEventsOpener = (
  query: () => KanbanEventsQuery,
  onMessage: (data: unknown) => void,
) => () => void;

export interface DemoRuntimeHooks {
  transport: DemoTransportHooks;
  gatewayClient: GatewayClientLike;
  kanbanEvents: DemoKanbanEventsOpener;
  resolveArtifactFileUrl?: (slug: string, version: number, path: string) => string;
}

export interface EnterDemoModeOptions {
  returnPath?: string;
  enteredFromGuide?: boolean;
  hadConfiguredModel?: boolean;
  initialRoute?: string;
  navigate?: (path: string, options?: { replace?: boolean }) => void;
}

export interface ExitDemoModeOptions {
  targetPath?: string;
  navigate?: (path: string, options?: { replace?: boolean }) => void;
}

export interface ResetDemoModeOptions {
  navigate?: (path: string, options?: { replace?: boolean }) => void;
}

export const DEMO_DEFAULT_LANDING_ROUTE = "/tasks/demo-dev-feature?panel=artifacts";
export const DEMO_EMBED_LANDING_ROUTE = "/tasks/demo-dev-feature";

export function isWebDemoBuild(): boolean {
  return import.meta.env.VITE_HERMES_WEB_DEMO === "1";
}

export function isDemoEmbedMode(
  loc: Pick<Location, "search" | "hash"> | undefined = typeof window !== "undefined" ? window.location : undefined,
): boolean {
  if (!loc) return false;
  try {
    const searchParams = new URLSearchParams(loc.search || "");
    if (searchParams.get("embed") === "1" || searchParams.get("embed") === "true") return true;
    const hash = loc.hash || "";
    const qIndex = hash.indexOf("?");
    if (qIndex >= 0) {
      const hashParams = new URLSearchParams(hash.slice(qIndex + 1));
      if (hashParams.get("embed") === "1" || hashParams.get("embed") === "true") return true;
    }
  } catch {
    // Ignore malformed query strings.
  }
  return false;
}

let snapshot: DemoModeSnapshot = {
  active: false,
  entering: false,
  exiting: false,
  exitingTargetPath: null,
  resetEpoch: 0,
  entryContext: null,
  tourOpen: true,
  activeProfile: "default",
  notice: null,
};

let activeHooks: DemoRuntimeHooks | null = null;
let pendingTransition: Promise<void> | null = null;
let noticeSeq = 0;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let registeredNavigate: ((path: string, options?: { replace?: boolean }) => void) | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Keep subscribers isolated.
    }
  });
}

export function isDemoMode(): boolean {
  return snapshot.active;
}

export function getDemoModeSnapshot(): DemoModeSnapshot {
  return snapshot;
}

export function subscribeDemoMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDemoModeSnapshot(): DemoModeSnapshot {
  return useSyncExternalStore(subscribeDemoMode, getDemoModeSnapshot, getDemoModeSnapshot);
}

export function getDemoActiveProfile(): string {
  return snapshot.activeProfile || "default";
}

export function setDemoActiveProfile(profile: string): void {
  const next = profile.trim() || "default";
  if (snapshot.activeProfile === next) return;
  snapshot = { ...snapshot, activeProfile: next };
  emit();
}

export function setDemoTourOpen(open: boolean): void {
  if (snapshot.tourOpen === open) return;
  snapshot = { ...snapshot, tourOpen: open };
  emit();
}

export function isDemoRoutePath(pathname: string): boolean {
  return /^\/(?:tasks|groups)\/demo-/.test(pathname);
}

/**
 * Normalize any exit/return route into a canonical same-origin internal path
 * (`pathname + search + hash`), rejecting protocol-relative/external URLs,
 * stripping `?demo=...` and bare `?`/`#`, and collapsing demo routes to `/`.
 */
export function normalizeDemoExitPath(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "/";
  if (trimmed.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return "/";
  }
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  try {
    const parsed = new URL(withSlash, "http://demo.local");
    if (parsed.origin !== "http://demo.local") return "/";
    if (isDemoRoutePath(parsed.pathname)) return "/";
    parsed.searchParams.delete("demo");
    const pathname = parsed.pathname || "/";
    const searchStr = parsed.searchParams.toString();
    const search = searchStr ? `?${searchStr}` : "";
    const hash = parsed.hash && parsed.hash !== "#" ? parsed.hash : "";
    return `${pathname}${search}${hash}`;
  } catch {
    return "/";
  }
}

export function clearDemoExitingTarget(): void {
  if (snapshot.exitingTargetPath === null) return;
  snapshot = { ...snapshot, exitingTargetPath: null };
  emit();
}

export function clearDemoNotice(): void {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  if (!snapshot.notice) return;
  snapshot = { ...snapshot, notice: null };
  emit();
}

export function emitDemoNotice(
  message: string,
  options?: { actionLabel?: string; actionPath?: string; durationMs?: number },
): void {
  if (!snapshot.active) return;
  if (noticeTimer) clearTimeout(noticeTimer);
  const id = ++noticeSeq;
  snapshot = {
    ...snapshot,
    notice: {
      id,
      message,
      actionLabel: options?.actionLabel,
      actionPath: options?.actionPath,
    },
  };
  emit();
  const duration = options?.durationMs ?? 5_000;
  if (duration > 0) {
    noticeTimer = setTimeout(() => {
      if (snapshot.notice?.id === id) {
        snapshot = { ...snapshot, notice: null };
        emit();
      }
      noticeTimer = null;
    }, duration);
  }
}

export function registerDemoNavigate(
  navigate: ((path: string, options?: { replace?: boolean }) => void) | null,
): void {
  registeredNavigate = navigate;
}

export function getDemoNavigate(): ((path: string, options?: { replace?: boolean }) => void) | null {
  return registeredNavigate;
}

export function registerDemoRuntimeHooks(hooks: DemoRuntimeHooks | null): void {
  activeHooks = hooks;
}

export function getDemoTransportHooks(): DemoTransportHooks | null {
  return snapshot.active || snapshot.exiting ? activeHooks?.transport ?? null : null;
}

export function getDemoGatewayClient(): GatewayClientLike | null {
  return snapshot.active || snapshot.exiting ? activeHooks?.gatewayClient ?? null : null;
}

export function getDemoKanbanEventsOpener(): DemoKanbanEventsOpener | null {
  return snapshot.active || snapshot.exiting ? activeHooks?.kanbanEvents ?? null : null;
}

/**
 * Synchronous in-memory artifact file URL lookup used by `resolveArtifactFileUrl`.
 * Returns `null` outside Demo Mode, or a `data:` URI (or empty string to fall back
 * to `getArtifactContent`) inside Demo Mode so zero real HTTP requests escape.
 */
export function resolveDemoArtifactFileUrl(
  slug: string,
  version: number,
  path: string,
): string | null {
  if (!snapshot.active && !snapshot.exiting) return null;
  return activeHooks?.resolveArtifactFileUrl?.(slug, version, path) ?? "";
}

/** Strip `?demo=...` from both `window.location.search` and hash query strings. */
export function stripDemoUrlParam(): void {
  if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.has("demo")) {
      url.searchParams.delete("demo");
      changed = true;
    }
    if (url.hash && url.hash.includes("demo=")) {
      const qIdx = url.hash.indexOf("?");
      if (qIdx >= 0) {
        const hashPath = url.hash.slice(0, qIdx);
        const hashParams = new URLSearchParams(url.hash.slice(qIdx + 1));
        if (hashParams.has("demo")) {
          hashParams.delete("demo");
          const nextQs = hashParams.toString();
          url.hash = nextQs ? `${hashPath}?${nextQs}` : hashPath;
          changed = true;
        }
      }
    }
    if (changed) {
      const next = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, "", next || "/");
    }
  } catch {
    // Ignore restricted history environments.
  }
}

/** Internal state updater used exclusively by lazy-loaded `demo/runtime.ts`. */
export function setDemoModeSnapshotInternal(patch: Partial<DemoModeSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  emit();
}

export function hasDemoUrlParam(
  loc: Pick<Location, "search" | "hash"> | undefined = typeof window !== "undefined" ? window.location : undefined,
): boolean {
  if (isWebDemoBuild()) return true;
  if (!loc) return false;
  try {
    const searchParams = new URLSearchParams(loc.search || "");
    if (searchParams.get("demo") === "1" || searchParams.get("demo") === "true") return true;
    const hash = loc.hash || "";
    const qIndex = hash.indexOf("?");
    if (qIndex >= 0) {
      const hashParams = new URLSearchParams(hash.slice(qIndex + 1));
      if (hashParams.get("demo") === "1" || hashParams.get("demo") === "true") return true;
    }
  } catch {
    // Ignore malformed query strings.
  }
  return false;
}

export async function enterDemoMode(options: EnterDemoModeOptions = {}): Promise<void> {
  if (snapshot.active) {
    const target = options.initialRoute;
    if (target) {
      const nav = options.navigate ?? registeredNavigate;
      nav?.(target, { replace: false });
    }
    return;
  }
  if (pendingTransition) return pendingTransition;
  snapshot = { ...snapshot, entering: true };
  emit();
  pendingTransition = (async () => {
    try {
      const mod = await import("./runtime");
      await mod.enterDemoRuntime(options);
    } finally {
      if (!snapshot.active && snapshot.entering) {
        snapshot = { ...snapshot, entering: false };
        emit();
      }
      pendingTransition = null;
    }
  })();
  return pendingTransition;
}

export async function exitDemoMode(options: ExitDemoModeOptions = {}): Promise<void> {
  if (!snapshot.active && !pendingTransition) return;
  if (pendingTransition) {
    await pendingTransition.catch(() => undefined);
    if (!snapshot.active) return;
  }
  pendingTransition = (async () => {
    try {
      const mod = await import("./runtime");
      await mod.exitDemoRuntime(options);
    } finally {
      pendingTransition = null;
    }
  })();
  return pendingTransition;
}

export async function resetDemoMode(options: ResetDemoModeOptions = {}): Promise<void> {
  if (!snapshot.active) return;
  if (pendingTransition) {
    await pendingTransition.catch(() => undefined);
    if (!snapshot.active) return;
  }
  pendingTransition = (async () => {
    try {
      const mod = await import("./runtime");
      await mod.resetDemoRuntime(options);
    } finally {
      pendingTransition = null;
    }
  })();
  return pendingTransition;
}

export function __resetDemoFlagForTests(): void {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  activeHooks = null;
  pendingTransition = null;
  registeredNavigate = null;
  snapshot = {
    active: false,
    entering: false,
    exiting: false,
    exitingTargetPath: null,
    resetEpoch: 0,
    entryContext: null,
    tourOpen: true,
    activeProfile: "default",
    notice: null,
  };
  emit();
}
