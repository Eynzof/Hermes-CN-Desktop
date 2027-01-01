// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
} from "@/lib/session-profile";
import { useApplyImOnboarding } from "./use-im-onboarding";

describe("useApplyImOnboarding (profile fence + activeTurnsUnknown)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;
  const originalDesktop = window.hermesDesktop;
  const originalConfirm = window.confirm;

  beforeEach(() => {
    __resetSessionProfilesForTests();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      connectionMode: "managed",
      nativeGateway: true,
      currentProfile: "default",
    };
  });

  afterEach(() => {
    // Unmount the hook and dialog before jsdom removes their window.
    cleanup();
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    window.confirm = originalConfirm;
    __resetSessionProfilesForTests();
  });

  function renderApplyHook(platform: "feishu" | "weixin") {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    return { qc, ...renderHook(() => useApplyImOnboarding(platform), { wrapper }) };
  }

  it("aborts save without calling imOnboardingApply if active profile switches while awaiting active-turn confirm (#1/#11)", async () => {
    const imOnboardingApply = vi.fn();
    const imOnboardingState = vi.fn().mockResolvedValue({ hermesHome: "/tmp/home-a" });
    const backgroundStatus = vi.fn().mockResolvedValue({ activeTurns: 1, activeTurnsUnknown: false });
    window.confirm = vi.fn(() => {
      // Simulate user switching profiles while confirmation prompt is open.
      advanceProfileSwitchGeneration();
      return true;
    });
    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const { result } = renderApplyHook("feishu");
    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync({
          platform: "feishu",
          settings: { FEISHU_ALLOW_ALL_USERS: "false" },
          restartGateway: true,
        });
      } catch (err) {
        caught = err;
      }
    });

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("当前档案已经换了");
    expect(imOnboardingApply).not.toHaveBeenCalled();
  });

  it("attaches originating expectedHermesHome and prompts fail-closed when activeTurnsUnknown is true (#1/#11)", async () => {
    const imOnboardingApply = vi.fn().mockResolvedValue({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/tmp/home-a/.env",
      written: {},
      restart: { requested: false, ok: true },
    });
    const imOnboardingState = vi.fn().mockResolvedValue({ hermesHome: "/tmp/home-a" });
    const backgroundStatus = vi.fn().mockResolvedValue({ activeTurns: 0, activeTurnsUnknown: true });
    const confirmMock = vi.fn().mockReturnValue(false);
    window.confirm = confirmMock;
    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const { result } = renderApplyHook("weixin");
    await act(async () => {
      await result.current.mutateAsync({
        platform: "weixin",
        settings: {},
        restartGateway: true,
      });
    });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0]?.[0]).toContain("无法确认");
    expect(imOnboardingApply).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: "weixin",
        expectedHermesHome: "/tmp/home-a",
        restartGateway: false,
      }),
    );
  });

  it("H307-1: uses in-app ConfirmDialog inside ConfirmProvider even when window.confirm returns false", async () => {
    const imOnboardingApply = vi.fn().mockResolvedValue({
      ok: true,
      platform: "feishu",
      currentProfile: "default",
      envPath: "/tmp/home-a/.env",
      written: {},
      restart: { requested: true, ok: true },
    });
    const imOnboardingState = vi.fn().mockResolvedValue({ hermesHome: "/tmp/home-a" });
    const backgroundStatus = vi.fn().mockResolvedValue({ activeTurns: 0, activeTurnsUnknown: true });
    const confirmMock = vi.fn().mockReturnValue(false);
    window.confirm = confirmMock;
    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useApplyImOnboarding("feishu"), { wrapper });

    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.mutateAsync({
        platform: "feishu",
        settings: {},
        restartGateway: true,
      });
    });

    expect(await screen.findByRole("heading", { name: "确认重启网关" })).toBeTruthy();
    expect(confirmMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存并重启" }));
    await act(async () => {
      await pending;
    });

    expect(imOnboardingApply).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: "feishu",
        restartGateway: true,
      }),
    );
  });
});
