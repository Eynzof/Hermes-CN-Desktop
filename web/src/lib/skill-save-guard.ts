import { useSyncExternalStore } from "react";
import { attachmentGeneration } from "@/lib/session-map";

/**
 * Stable identifier for the current Core backend connection (independent of
 * active profile). Changes when switching managed/local/remote target, port,
 * kernel version, or backend attachment generation.
 */
export function currentCoreConnectionKey(): string {
  const rt = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const mode = (rt?.connectionMode ?? "managed").trim() || "managed";
  const baseUrl = (rt?.dashboardApiBaseUrl ?? rt?.apiBaseUrl ?? "relative").trim() || "relative";
  const version = (rt?.kernelVersion ?? "").trim();
  return `${mode}::${baseUrl}::${version}::g${attachmentGeneration()}`;
}

export function skillSaveSlotKey(profile: string, skillName: string): string {
  return `${currentCoreConnectionKey()}::${profile}::${skillName}`;
}

interface ActiveSaveSlot {
  seq: number;
  token: symbol;
}

const activeSaveSlots = new Map<string, ActiveSaveSlot>();
const latestSeqByKey = new Map<string, number>();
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

export function __resetSkillSaveGuardForTests(): void {
  activeSaveSlots.clear();
  latestSeqByKey.clear();
  notify();
}
