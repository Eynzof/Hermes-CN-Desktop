import { useSyncExternalStore } from "react";
import type { OfficialSkillInstallResponse } from "@hermes/protocol";

export interface OfflineInstallFeedback {
  tone: "success" | "danger" | "info";
  text: string;
  installedSkillName?: string;
}

export interface OfflineInstallStoreSnapshot {
  inFlightKeys: ReadonlySet<string>;
  feedbackByProfile: ReadonlyMap<string, OfflineInstallFeedback>;
}

const listeners = new Set<() => void>();
const inFlightPromises = new Map<string, Promise<OfficialSkillInstallResponse>>();
let inFlightKeys = new Set<string>();
let feedbackByProfile = new Map<string, OfflineInstallFeedback>();
let snapshot: OfflineInstallStoreSnapshot = { inFlightKeys, feedbackByProfile };

function emit(): void {
  snapshot = { inFlightKeys, feedbackByProfile };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): OfflineInstallStoreSnapshot {
  return snapshot;
}

export function offlineInstallKey(profile: string, identifier: string): string {
  return `${profile}::${identifier}`;
}

export function useOfflineInstallSnapshot(): OfflineInstallStoreSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Deduplicate offline skill installation per `(profile, identifier)` across
 * tab unmounts/remounts. Returns `null` if an install for the same key is
 * already in flight so callers never issue duplicate POSTs.
 */
export function startOfflineInstallDeduped(
  profile: string,
  identifier: string,
  run: () => Promise<OfficialSkillInstallResponse>,
): Promise<OfficialSkillInstallResponse> | null {
  const key = offlineInstallKey(profile, identifier);
  if (inFlightPromises.has(key)) return null;

  inFlightKeys = new Set(inFlightKeys);
  inFlightKeys.add(key);
  emit();

  let inner: Promise<OfficialSkillInstallResponse>;
  try {
    inner = run();
  } catch (err) {
    inner = Promise.reject(err);
  }
  const work = inner.finally(() => {
    inFlightPromises.delete(key);
    if (inFlightKeys.has(key)) {
      inFlightKeys = new Set(inFlightKeys);
      inFlightKeys.delete(key);
      emit();
    }
  });
  inFlightPromises.set(key, work);
  return work;
}

export function setOfflineInstallFeedback(
  profile: string,
  notice: OfflineInstallFeedback,
): void {
  feedbackByProfile = new Map(feedbackByProfile);
  feedbackByProfile.set(profile, notice);
  emit();
}

export function clearOfflineInstallFeedback(profile: string): void {
  if (!feedbackByProfile.has(profile)) return;
  feedbackByProfile = new Map(feedbackByProfile);
  feedbackByProfile.delete(profile);
  emit();
}

export function __resetOfflineOfficialInstallStoreForTests(): void {
  inFlightPromises.clear();
  inFlightKeys = new Set();
  feedbackByProfile = new Map();
  emit();
}
