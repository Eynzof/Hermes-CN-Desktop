import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ImOnboardingStateResult, ImRedactedValue, MessagingPlatformInfo } from "@hermes/protocol";
import { captureHomeChannelWriteFence } from "@/hooks/use-home-channel";
import { runtime } from "@/lib/runtime";
import { fetchFreshWeixinBoundaryState } from "@/lib/weixin-boundary-fetch";
import {
  clearWeixinPendingCleanup,
  clearWeixinPendingRestore,
  evaluatePersistedWeixinCleanup,
  evaluatePersistedWeixinRestore,
  extractWeixinHomeIdentity,
  isWeixinRetryStillOwned,
  loadWeixinPendingCleanup,
  loadWeixinPendingRestore,
  saveWeixinPendingCleanup,
  type WeixinEnableRetryState,
  type WeixinHomeClearRecovery,
} from "@/lib/weixin-onboarding-replacement";

interface UseWeixinPendingHydrationInput {
  qc: QueryClient;
  activeProfile: string;
  currentProfileName: string;
  connectionScope: string;
  isRemote: boolean;
  transitioning: boolean;
  mountedRef: MutableRefObject<boolean>;
  observedHome: string | undefined;
  stateData: ImOnboardingStateResult | undefined;
  stateQueryIsFetching: boolean;
  stateDataUpdatedAt: number;
  configured: Record<string, ImRedactedValue>;
  currentAccountFp: string | null;
  platformInfo: MessagingPlatformInfo | null | undefined;
  platformQueryIsError: boolean;
  platformQueryIsPending: boolean;
  platformQueryIsFetching: boolean;
  platformDataUpdatedAt: number;
  homeClearRecovery: WeixinHomeClearRecovery | null;
  enableError: WeixinEnableRetryState | null;
  setHomeClearRecovery: Dispatch<SetStateAction<WeixinHomeClearRecovery | null>>;
  setEnableError: Dispatch<SetStateAction<WeixinEnableRetryState | null>>;
}

/**
 * Hydrates unfinished Weixin replacement cleanup or interrupted restore from localStorage
 * after remount or restart, and discards stale in-memory retry banners when ownership shifts.
 * Never deletes a persisted marker from a stale shared-QueryClient cache before a fresh read confirms it.
 */
export function useWeixinPendingHydration(input: UseWeixinPendingHydrationInput): void {
  const verifiedCleanupKeyRef = useRef<string | null>(null);
  const attemptedCleanupTokenRef = useRef<string | null>(null);
  const verifiedRestoreKeyRef = useRef<string | null>(null);
  const attemptedRestoreTokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (input.transitioning || input.isRemote || !input.stateData || input.platformQueryIsPending) {
      return;
    }
    const platformInfoAvailable = !input.platformQueryIsError && Boolean(input.platformInfo);
    const currentHomeIdentity = extractWeixinHomeIdentity({
      platformInfo: input.platformInfo,
      configuredEnvHome: input.configured.WEIXIN_HOME_CHANNEL,
    });

    if (!input.homeClearRecovery) {
      const persisted = loadWeixinPendingCleanup(input.connectionScope, input.currentProfileName);
      if (persisted) {
        const cleanupKey = `${persisted.updatedAt}:${persisted.targetAccountFingerprint ?? ""}`;
        const attemptToken = `${cleanupKey}@${input.stateDataUpdatedAt}`;
        const resolution = evaluatePersistedWeixinCleanup({
          record: persisted,
          connectionScope: input.connectionScope,
          connectionMode: runtime.getConnectionMode(),
          profile: input.currentProfileName,
          observedHome: input.observedHome,
          currentAccountFingerprint: input.currentAccountFp,
          platformInfo: input.platformInfo,
          platformInfoAvailable,
          currentHomeIdentity,
        });
        if (resolution.status === "active") {
          if (!persisted.targetAccountFingerprint && resolution.resolvedAccountFingerprint) {
            saveWeixinPendingCleanup({
              ...persisted,
              targetAccountFingerprint: resolution.resolvedAccountFingerprint,
              updatedAt: Date.now(),
            });
          }
          input.setHomeClearRecovery({
            profile: input.currentProfileName,
            hermesHome: input.observedHome ?? persisted.hermesHome,
            accountFingerprint: resolution.resolvedAccountFingerprint,
            previousAccountFingerprint: persisted.previousAccountFingerprint,
            accountSynced: Boolean(resolution.resolvedAccountFingerprint),
            staleHomeIdentity: persisted.staleHomeIdentity,
            unsupported: persisted.unsupported,
            message: persisted.message,
            fence: captureHomeChannelWriteFence(() => input.mountedRef.current),
          });
        } else if (resolution.status === "stale") {
          if (input.stateQueryIsFetching || input.platformQueryIsFetching) {
            // Keep persisted marker intact until shared-cache refresh completes.
          } else if (verifiedCleanupKeyRef.current === cleanupKey) {
            clearWeixinPendingCleanup(input.connectionScope, input.currentProfileName);
          } else if (attemptedCleanupTokenRef.current !== attemptToken) {
            // Bound automatic verification to once per (record, stateDataUpdatedAt) so a healthy
            // catalog updating `platformDataUpdatedAt` during an account-read outage never loops.
            attemptedCleanupTokenRef.current = attemptToken;
            void fetchFreshWeixinBoundaryState(input.qc, {
              activeProfile: input.activeProfile,
              targetProfile: input.currentProfileName,
            }).then((fresh) => {
              if (!input.mountedRef.current) return;
              if (!fresh.state) {
                // Keep recovery visible & retryable if rendered cache still shows the prior bot.
                if (
                  persisted.targetAccountFingerprint &&
                  persisted.previousAccountFingerprint &&
                  input.currentAccountFp === persisted.previousAccountFingerprint
                ) {
                  input.setHomeClearRecovery({
                    profile: input.currentProfileName,
                    hermesHome: input.observedHome ?? persisted.hermesHome,
                    accountFingerprint: persisted.targetAccountFingerprint,
                    previousAccountFingerprint: persisted.previousAccountFingerprint,
                    accountSynced: false,
                    staleHomeIdentity: persisted.staleHomeIdentity,
                    unsupported: persisted.unsupported,
                    message: persisted.message,
                    fence: captureHomeChannelWriteFence(() => input.mountedRef.current),
                  });
                }
                return;
              }
              verifiedCleanupKeyRef.current = cleanupKey;
              const freshFp = fresh.state.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
              const freshResolution = evaluatePersistedWeixinCleanup({
                record: persisted,
                connectionScope: input.connectionScope,
                connectionMode: runtime.getConnectionMode(),
                profile: input.currentProfileName,
                observedHome: fresh.state.hermesHome,
                currentAccountFingerprint: freshFp,
                platformInfo: fresh.platformInfo,
                platformInfoAvailable: fresh.platformOk,
                currentHomeIdentity: fresh.homeIdentity,
              });
              if (freshResolution.status === "stale") {
                clearWeixinPendingCleanup(input.connectionScope, input.currentProfileName);
              } else if (freshResolution.status === "active") {
                input.setHomeClearRecovery({
                  profile: input.currentProfileName,
                  hermesHome: fresh.state.hermesHome ?? persisted.hermesHome,
                  accountFingerprint: freshResolution.resolvedAccountFingerprint,
                  previousAccountFingerprint: persisted.previousAccountFingerprint,
                  accountSynced: Boolean(freshResolution.resolvedAccountFingerprint),
                  staleHomeIdentity: persisted.staleHomeIdentity,
                  unsupported: persisted.unsupported,
                  message: persisted.message,
                  fence: captureHomeChannelWriteFence(() => input.mountedRef.current),
                });
              }
            });
          }
        }
      }
    }

    if (!input.enableError) {
      const persistedRestore = loadWeixinPendingRestore(
        input.connectionScope,
        input.currentProfileName,
      );
      if (persistedRestore) {
        const restoreKey = `${persistedRestore.updatedAt}:${persistedRestore.accountFingerprint}`;
        const restoreAttemptToken = `${restoreKey}@${input.stateDataUpdatedAt}`;
        const status = evaluatePersistedWeixinRestore({
          record: persistedRestore,
          connectionScope: input.connectionScope,
          connectionMode: runtime.getConnectionMode(),
          profile: input.currentProfileName,
          observedHome: input.observedHome,
          currentAccountFingerprint: input.currentAccountFp,
          platformInfo: input.platformInfo,
          platformInfoAvailable,
        });
        if (status === "active") {
          input.setEnableError({
            kind: "restore",
            profile: input.currentProfileName,
            hermesHome: input.observedHome ?? persistedRestore.hermesHome,
            accountFingerprint: persistedRestore.accountFingerprint,
            previousAccountFingerprint: persistedRestore.accountFingerprint,
            accountSynced: true,
            fence: captureHomeChannelWriteFence(() => input.mountedRef.current),
            message: persistedRestore.message,
          });
        } else if (status === "stale") {
          if (input.stateQueryIsFetching || input.platformQueryIsFetching) {
            // Keep persisted restore marker intact while shared-cache refresh is pending.
          } else if (verifiedRestoreKeyRef.current === restoreKey) {
            clearWeixinPendingRestore(input.connectionScope, input.currentProfileName);
          } else if (attemptedRestoreTokenRef.current !== restoreAttemptToken) {
            attemptedRestoreTokenRef.current = restoreAttemptToken;
            void fetchFreshWeixinBoundaryState(input.qc, {
              activeProfile: input.activeProfile,
              targetProfile: input.currentProfileName,
            }).then((fresh) => {
              if (!input.mountedRef.current || !fresh.state) return;
              verifiedRestoreKeyRef.current = restoreKey;
              const freshFp = fresh.state.configured.WEIXIN_ACCOUNT_ID?.fingerprint ?? null;
              const freshStatus = evaluatePersistedWeixinRestore({
                record: persistedRestore,
                connectionScope: input.connectionScope,
                connectionMode: runtime.getConnectionMode(),
                profile: input.currentProfileName,
                observedHome: fresh.state.hermesHome,
                currentAccountFingerprint: freshFp,
                platformInfo: fresh.platformInfo,
                platformInfoAvailable: fresh.platformOk,
              });
              if (freshStatus === "stale") {
                clearWeixinPendingRestore(input.connectionScope, input.currentProfileName);
              } else if (freshStatus === "active") {
                input.setEnableError({
                  kind: "restore",
                  profile: input.currentProfileName,
                  hermesHome: fresh.state.hermesHome ?? persistedRestore.hermesHome,
                  accountFingerprint: persistedRestore.accountFingerprint,
                  previousAccountFingerprint: persistedRestore.accountFingerprint,
                  accountSynced: true,
                  fence: captureHomeChannelWriteFence(() => input.mountedRef.current),
                  message: persistedRestore.message,
                });
              }
            });
          }
        }
      }
    }
  }, [
    input.activeProfile,
    input.configured.WEIXIN_HOME_CHANNEL,
    input.connectionScope,
    input.currentAccountFp,
    input.currentProfileName,
    input.enableError,
    input.homeClearRecovery,
    input.isRemote,
    input.mountedRef,
    input.observedHome,
    input.platformInfo,
    input.platformQueryIsError,
    input.platformQueryIsFetching,
    input.platformQueryIsPending,
    input.qc,
    input.setEnableError,
    input.setHomeClearRecovery,
    input.stateData,
    input.stateDataUpdatedAt,
    input.stateQueryIsFetching,
    input.transitioning,
  ]);

  useEffect(() => {
    if (input.homeClearRecovery) {
      if (!isWeixinRetryStillOwned(input.homeClearRecovery, input.observedHome, input.currentAccountFp)) {
        input.setHomeClearRecovery(null);
      } else if (
        !input.homeClearRecovery.accountSynced &&
        input.homeClearRecovery.accountFingerprint &&
        input.currentAccountFp === input.homeClearRecovery.accountFingerprint
      ) {
        input.setHomeClearRecovery((prev) => (prev ? { ...prev, accountSynced: true } : prev));
      }
    }
    if (input.enableError) {
      if (!isWeixinRetryStillOwned(input.enableError, input.observedHome, input.currentAccountFp)) {
        input.setEnableError(null);
      } else if (
        !input.enableError.accountSynced &&
        input.enableError.accountFingerprint &&
        input.currentAccountFp === input.enableError.accountFingerprint
      ) {
        input.setEnableError((prev) => (prev ? { ...prev, accountSynced: true } : prev));
      }
    }
  }, [
    input.activeProfile,
    input.connectionScope,
    input.currentAccountFp,
    input.enableError,
    input.homeClearRecovery,
    input.observedHome,
    input.setEnableError,
    input.setHomeClearRecovery,
  ]);
}
