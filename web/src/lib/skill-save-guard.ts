import { useSyncExternalStore } from "react";
import { runtime } from "@/lib/runtime";

function normalizeBaseUrl(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "relative";
  return trimmed.replace(/\/+$/, "");
}

/**
 * Stable REST backend connection key (independent of profile and WebSocket
 * reconnect generations). Used for in-memory draft parking and single-flight
 * save locks so transient WebSocket drops never orphan drafts or allow double PUTs.
 */
export function currentCoreConnectionKey(): string {
  const rt = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const mode = (rt?.connectionMode ?? "managed").trim() || "managed";
  const baseUrl = normalizeBaseUrl(rt?.dashboardApiBaseUrl ?? rt?.apiBaseUrl);
  return `${mode}::${baseUrl}`;
}

/**
 * Capability-scoped connection key including kernel version, used exclusively
 * to scope older-Core unsupported endpoint flags (e.g. `PUT /api/skills/lock` 405)
 * so an in-place kernel upgrade clears the unsupported state.
 */
export function currentCoreCapabilityKey(): string {
  const rt = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const version = (rt?.kernelVersion ?? "").trim();
  return `${currentCoreConnectionKey()}::${version}`;
}

/**
 * Full dispatch-time runtime identity snapshot used strictly to verify GET ↔ PUT
 * backend continuity (detects silent managed restarts / config migrations / backup
 * restores that rotate `sessionToken` or `apiBaseUrl` without dispatching
 * `hermes-runtime-changed`). Must NEVER be used for draft parking or save slots.
 */
export function currentCoreDispatchIdentity(): string {
  const baseKey = currentCoreConnectionKey();
  const platform = runtime.platform;
  const apiUrl = typeof window === "undefined" ? "" : runtime.getApiUrl("");
  const sessionToken = runtime.getSessionToken() ?? "";
  return `${baseKey}::${platform}::${apiUrl}::${sessionToken}`;
}

export function skillSaveSlotKey(profile: string, skillName: string): string {
  return `${currentCoreConnectionKey()}::${profile}::${skillName}`;
}

interface ActiveSaveSlot {
  seq: number;
  token: symbol;
}

export interface SkillSaveUnverified404Record {
  dataUpdatedAt: number;
  dataUpdateCount: number | null;
}

const activeSaveSlots = new Map<string, ActiveSaveSlot>();
const latestSeqByKey = new Map<string, number>();
const unverified404Records = new Map<string, SkillSaveUnverified404Record>();
const ownedTokensByInput = new WeakMap<object, symbol>();
const listeners = new Set<() => void>();

export function attachSkillSaveToken<T extends object>(input: T, token: symbol): T {
  ownedTokensByInput.set(input, token);
  return input;
}

export function consumeSkillSaveToken(input: object): symbol | undefined {
  const token = ownedTokensByInput.get(input);
  if (token) ownedTokensByInput.delete(input);
  return token;
}

/**
 * Advances the monotonic sequence counter for `(profile, skillName)` without
 * holding an active slot (exposed for deterministic out-of-order tests).
 */
export function __bumpSkillSaveSeqForTests(profile: string, skillName: string): number {
  const key = skillSaveSlotKey(profile, skillName);
  const next = (latestSeqByKey.get(key) ?? 0) + 1;
  latestSeqByKey.set(key, next);
  return next;
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function acquireSkillSaveSlot(
  profile: string,
  skillName: string,
): { key: string; seq: number; token: symbol } | null {
  const key = skillSaveSlotKey(profile, skillName);
  if (activeSaveSlots.has(key)) return null;
  const seq = (latestSeqByKey.get(key) ?? 0) + 1;
  latestSeqByKey.set(key, seq);
  const token = Symbol(`skill-save:${key}:${seq}`);
  activeSaveSlots.set(key, { seq, token });
  notify();
  return { key, seq, token };
}

export function resolveOwnedSkillSaveSlot(
  profile: string,
  skillName: string,
  token: symbol,
): { key: string; seq: number } | null {
  const key = skillSaveSlotKey(profile, skillName);
  const slot = activeSaveSlots.get(key);
  if (!slot || slot.token !== token) return null;
  return { key, seq: slot.seq };
}

export function releaseSkillSaveSlot(key: string, token: symbol): void {
  const slot = activeSaveSlots.get(key);
  if (slot && slot.token === token) {
    activeSaveSlots.delete(key);
    notify();
  }
}

export function isLatestSkillSaveSeq(key: string, seq: number): boolean {
  return latestSeqByKey.get(key) === seq;
}

export function isSkillSaveInFlight(profile: string, skillName: string): boolean {
  return activeSaveSlots.has(skillSaveSlotKey(profile, skillName));
}

export function useIsSkillSaveInFlight(profile: string, skillName: string): boolean {
  const key = skillSaveSlotKey(profile, skillName);
  return useSyncExternalStore(
    subscribe,
    () => activeSaveSlots.has(key),
    () => false,
  );
}

/**
 * Records that saving the given slot key returned 404 at the observed
 * `dataUpdatedAt` / `dataUpdateCount` baseline. Persists across component
 * unmounts and profile switches until a newer list refresh completes cleanly.
 */
export function markSkillSaveUnverified404ByKey(
  key: string,
  recordedDataUpdatedAt: number,
  recordedDataUpdateCount: number | null = null,
): void {
  const prev = unverified404Records.get(key);
  const nextUpdatedAt = Math.max(prev?.dataUpdatedAt ?? -1, recordedDataUpdatedAt);
  const nextUpdateCount =
    recordedDataUpdateCount === null
      ? (prev?.dataUpdateCount ?? null)
      : prev?.dataUpdateCount !== undefined && prev.dataUpdateCount !== null
        ? Math.max(prev.dataUpdateCount, recordedDataUpdateCount)
        : recordedDataUpdateCount;
  if (
    prev &&
    prev.dataUpdatedAt === nextUpdatedAt &&
    prev.dataUpdateCount === nextUpdateCount
  ) {
    return;
  }
  unverified404Records.set(key, {
    dataUpdatedAt: nextUpdatedAt,
    dataUpdateCount: nextUpdateCount,
  });
  notify();
}

export function markSkillSaveUnverified404(
  profile: string,
  skillName: string,
  recordedDataUpdatedAt: number,
  recordedDataUpdateCount: number | null = null,
): void {
  markSkillSaveUnverified404ByKey(
    skillSaveSlotKey(profile, skillName),
    recordedDataUpdatedAt,
    recordedDataUpdateCount,
  );
}

export function clearSkillSaveUnverified404ByKey(key: string): void {
  if (unverified404Records.delete(key)) {
    notify();
  }
}

export function clearSkillSaveUnverified404(profile: string, skillName: string): void {
  clearSkillSaveUnverified404ByKey(skillSaveSlotKey(profile, skillName));
}

export function isSkillSaveUnverified404(profile: string, skillName: string): boolean {
  return unverified404Records.has(skillSaveSlotKey(profile, skillName));
}

export function getSkillSaveUnverified404Record(
  profile: string,
  skillName: string,
): SkillSaveUnverified404Record | null {
  return unverified404Records.get(skillSaveSlotKey(profile, skillName)) ?? null;
}

export function useSkillSaveUnverified404Record(
  profile: string,
  skillName: string,
): SkillSaveUnverified404Record | null {
  const key = skillSaveSlotKey(profile, skillName);
  return useSyncExternalStore(
    subscribe,
    () => unverified404Records.get(key) ?? null,
    () => null,
  );
}

export function useSkillSaveUnverified404RecordedAt(
  profile: string,
  skillName: string,
): number | null {
  return useSkillSaveUnverified404Record(profile, skillName)?.dataUpdatedAt ?? null;
}

export function __resetSkillSaveGuardForTests(): void {
  activeSaveSlots.clear();
  latestSeqByKey.clear();
  unverified404Records.clear();
  notify();
}
