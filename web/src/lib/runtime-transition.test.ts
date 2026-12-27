// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetRuntimeTransitionForTests,
  applyRuntimeConfigUpdate,
  beginRuntimeTransition,
  dismissRuntimeTransitionError,
  endRuntimeTransition,
  failRuntimeTransition,
  getRuntimeTransitionSnapshot,
  isRuntimeTransitionActive,
  retryRuntimeTransition,
  shouldKeepWorkbenchDuringTransition,
  shouldShowRuntimeTransitionOverlay,
} from "./runtime-transition";

describe("runtime-transition", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetRuntimeTransitionForTests();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      backendRestarting: false,
      managedRuntimeDesiredState: "running",
    };
  });

  afterEach(() => {
    __resetRuntimeTransitionForTests();
    vi.useRealTimers();
    delete window.__HERMES_RUNTIME__;
  });

  it("evaluates shouldKeepWorkbenchDuringTransition accurately", () => {
    expect(
      shouldKeepWorkbenchDuringTransition({
        backendReady: true,
        backendRestarting: false,
        transitionActive: false,
        profileSwitchingActive: false,
        runtimeUpdatingActive: false,
        hadReadyWorkbench: false,
      }),
    ).toBe(true);

    // Offline from startup stays in OfflineShell even if a start action marks restarting.
    expect(
      shouldKeepWorkbenchDuringTransition({
        backendReady: false,
        backendRestarting: true,
        transitionActive: true,
        profileSwitchingActive: true,
        runtimeUpdatingActive: false,
        hadReadyWorkbench: false,
      }),
    ).toBe(false);

    // Previously ready workbench stays mounted during any intentional transition.
    for (const override of [
      { backendRestarting: true },
      { transitionActive: true },
      { profileSwitchingActive: true },
      { runtimeUpdatingActive: true },
    ]) {
      expect(
        shouldKeepWorkbenchDuringTransition({
          backendReady: false,
          backendRestarting: false,
          transitionActive: false,
          profileSwitchingActive: false,
          runtimeUpdatingActive: false,
          hadReadyWorkbench: true,
          ...override,
        }),
      ).toBe(true);
    }

    // Genuine stop/crash with no active transition falls back to OfflineShell.
    expect(
      shouldKeepWorkbenchDuringTransition({
        backendReady: false,
        backendRestarting: false,
        transitionActive: false,
        profileSwitchingActive: false,
        runtimeUpdatingActive: false,
        hadReadyWorkbench: true,
      }),
    ).toBe(false);
  });

  it("ref-counts nested transitions and preserves outer intent until all tokens end", () => {
    const onRetry = vi.fn();
    const outer = beginRuntimeTransition({
      kind: "profile-switch",
      targetName: "work",
      overlayMode: "always",
      onRetry,
    });
    const inner = beginRuntimeTransition({
      kind: "profile-switch",
      targetName: "work",
      overlayMode: "when-offline",
    });

    expect(isRuntimeTransitionActive()).toBe(true);
    expect(getRuntimeTransitionSnapshot()).toMatchObject({
      active: true,
      status: "active",
      kind: "profile-switch",
      targetName: "work",
      overlayMode: "always",
      canRetry: true,
    });

    endRuntimeTransition(inner);
    expect(isRuntimeTransitionActive()).toBe(true);

    endRuntimeTransition(outer);
    expect(isRuntimeTransitionActive()).toBe(false);
    expect(getRuntimeTransitionSnapshot().status).toBe("idle");
  });

  it("shows when-offline overlay only when backendReady dips", () => {
    const token = beginRuntimeTransition({
      kind: "kernel-restart",
      overlayMode: "when-offline",
    });
    const snap = getRuntimeTransitionSnapshot();
    expect(shouldShowRuntimeTransitionOverlay(snap, true)).toBe(false);
    expect(shouldShowRuntimeTransitionOverlay(snap, false)).toBe(true);
    endRuntimeTransition(token);
  });

  it("transitions to error with retry and dismiss actions", () => {
    const onRetry = vi.fn();
    const token = beginRuntimeTransition({
      kind: "profile-switch",
      targetName: "work",
      onRetry,
    });
    failRuntimeTransition(token, {
      error: "配置解析失败",
      recoveredPreviousProfile: true,
    });

    const failed = getRuntimeTransitionSnapshot();
    expect(failed).toMatchObject({
      active: false,
      status: "error",
      kind: "profile-switch",
      targetName: "work",
      error: "配置解析失败",
      recoveredPreviousProfile: true,
      canRetry: true,
    });

    retryRuntimeTransition();
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(getRuntimeTransitionSnapshot().status).toBe("idle");

    const token2 = beginRuntimeTransition({ kind: "kernel-restart" });
    failRuntimeTransition(token2, { error: "重启失败" });
    expect(getRuntimeTransitionSnapshot().status).toBe("error");
    dismissRuntimeTransitionError();
    expect(getRuntimeTransitionSnapshot().status).toBe("idle");
  });

  it("exits infinite loading on timeout and surfaces recovery when backend is down", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    window.__HERMES_RUNTIME__!.backendReady = false;
    window.__HERMES_RUNTIME__!.backendRestarting = true;

    beginRuntimeTransition({
      kind: "profile-switch",
      targetName: "slow-profile",
      timeoutMs: 5_000,
    });
    expect(isRuntimeTransitionActive()).toBe(true);

    vi.advanceTimersByTime(5_000);

    expect(isRuntimeTransitionActive()).toBe(false);
    expect(getRuntimeTransitionSnapshot().status).toBe("idle");
    expect(window.__HERMES_RUNTIME__?.backendRestarting).toBe(false);
    expect(window.__HERMES_RUNTIME__?.backendRecoveryReason).toBe("managed-backend-unreachable");
    expect(window.__HERMES_RUNTIME__?.backendRecoveryDetail).toContain("超时");
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "hermes-runtime-changed" }));
  });

  it("surfaces a retryable timeout error when backend remains online", () => {
    const onRetry = vi.fn();
    beginRuntimeTransition({
      kind: "profile-switch",
      targetName: "work",
      timeoutMs: 3_000,
      onRetry,
    });

    vi.advanceTimersByTime(3_000);

    expect(isRuntimeTransitionActive()).toBe(false);
    expect(getRuntimeTransitionSnapshot()).toMatchObject({
      active: false,
      status: "error",
      title: "切换档案超时",
      timedOut: true,
      canRetry: true,
    });
    retryRuntimeTransition();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("applies runtime config updates without marking offline recovery during active transitions", () => {
    const active = window.__HERMES_RUNTIME__!;
    const token = beginRuntimeTransition({ kind: "profile-switch", targetName: "work" });

    applyRuntimeConfigUpdate(active, { backendReady: false, backendRestarting: true });
    expect(active.backendReady).toBe(false);
    expect(active.backendRestarting).toBe(true);
    expect(active.backendRecoveryReason).toBeUndefined();

    // Settling a failed transition sets managed-backend-unreachable for desired running.
    applyRuntimeConfigUpdate(
      active,
      { backendReady: false, backendRestarting: false, managedRuntimeDesiredState: "running" },
      { settleTransition: true },
    );
    expect(active.backendRecoveryReason).toBe("managed-backend-unreachable");

    // Recovering to backendReady clears recovery fields.
    applyRuntimeConfigUpdate(active, { backendReady: true, backendRestarting: false });
    expect(active.backendReady).toBe(true);
    expect(active.backendRecoveryReason).toBeUndefined();
    expect(active.backendRecoveryDetail).toBeUndefined();

    endRuntimeTransition(token);
  });
});
