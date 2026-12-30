// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider, useAtomValue } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { ImOnboardingBeginResult, ImOnboardingPollResult } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";
import { ConfirmProvider } from "@/lib/use-confirm";
import { FeishuRoute } from "./feishu";
import { WeixinRoute } from "./weixin";

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: { gateway_running: true, gateway_state: "running", platforms: [] } }),
}));
vi.mock("@/hooks/use-create-and-send-session", () => ({
  useCreateAndSendSession: () => vi.fn(),
}));
vi.mock("@/hooks/use-profile-display", () => ({
  useProfileDisplayResolver: () => ({ format: (name: string) => name }),
}));
vi.mock("@/hooks/use-visible-interval", () => ({
  useVisibleInterval: () => undefined,
}));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(async (path: string) => {
    if (path.startsWith("/api/pairing")) return { pending: [], approved: [] };
    if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] };
    return { platforms: [] };
  }),
  postJSON: vi.fn(async () => ({ ok: true })),
}));

describe("IM QR re-Begin failure clears prior profile flow (P0 cross-profile fence)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;
  const originalDesktop = window.hermesDesktop;
  const originalConfirm = window.confirm;
  const originalRaf = window.requestAnimationFrame;

  beforeEach(() => {
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    };
    window.confirm = vi.fn(() => true);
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
    cleanup();
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    window.confirm = originalConfirm;
    window.requestAnimationFrame = originalRaf;
    vi.clearAllMocks();
  });

  it("Feishu: failed re-Begin on Profile B clears Profile A confirmed QR flow so Profile A credentials cannot be saved to B", async () => {
    let activeHome = "/fake/profile-a";
    let activeProfile = "default";
    const imOnboardingState = vi.fn(async () => ({
      platform: "feishu",
      currentProfile: activeProfile,
      hermesHome: activeHome,
      envPath: `${activeHome}/.env`,
      configured: {},
      feishuGroupPolicy: "disabled",
    }));
    const imOnboardingBegin = vi
      .fn()
      .mockResolvedValueOnce({
        flowId: "flow-feishu-a",
        platform: "feishu",
        status: "pending",
        qrUrl: "https://example.test/feishu-a",
        qrScanData: "https://example.test/feishu-a",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 300_000,
      } satisfies ImOnboardingBeginResult)
      .mockRejectedValueOnce(new Error("network down"));
    const imOnboardingPoll = vi.fn().mockResolvedValue({
      flowId: "flow-feishu-a",
      platform: "feishu",
      status: "confirmed",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        appId: { isSet: true, redactedValue: "cli_••••a", fingerprint: "sha256:aaaa" },
        appSecret: { isSet: true, redactedValue: "••••a", fingerprint: "sha256:bbbb" },
        openId: { isSet: true, redactedValue: "ou_••••a", fingerprint: "sha256:cccc" },
      },
    } satisfies ImOnboardingPollResult);
    const imOnboardingApply = vi.fn();

    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin,
      imOnboardingPoll,
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <MemoryRouter>
              <FeishuRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    // Step 1: Begin and confirm QR on Profile A.
    fireEvent.click(screen.getByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => {
      const saveBtn = screen.getByRole("button", { name: /保存并启动网关/ });
      expect((saveBtn as HTMLButtonElement).disabled).toBe(false);
    });

    // Step 2: Switch active profile to Profile B and refresh state.
    activeHome = "/fake/profile-b";
    activeProfile = "work";
    await qc.invalidateQueries();
    await waitFor(() => expect(imOnboardingState).toHaveBeenCalledTimes(2));

    // Step 3: Click Re-scan on Profile B and let Begin fail.
    fireEvent.click(screen.getByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(2));

    // Old Profile A flow must be cleared immediately; Save button is disabled
    // and Profile A's flowId can never be submitted with Profile B's home.
    await waitFor(() => {
      const saveBtn = screen.getByRole("button", { name: /保存并启动网关/ });
      expect((saveBtn as HTMLButtonElement).disabled).toBe(true);
    });
    expect(imOnboardingApply).not.toHaveBeenCalled();
  });

  it("Weixin: failed re-Begin on Profile B clears Profile A confirmed QR flow and never sends Profile A flowId", async () => {
    let activeHome = "/fake/profile-a";
    let activeProfile = "default";
    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: activeProfile,
      hermesHome: activeHome,
      envPath: `${activeHome}/.env`,
      configured: {},
    }));
    const imOnboardingBegin = vi
      .fn()
      .mockResolvedValueOnce({
        flowId: "flow-weixin-a",
        platform: "weixin",
        status: "pending",
        qrUrl: "https://example.test/weixin-a",
        qrScanData: "https://example.test/weixin-a",
        intervalSeconds: 2,
        expiresAtMs: Date.now() + 300_000,
      } satisfies ImOnboardingBeginResult)
      .mockRejectedValueOnce(new Error("network down"));
    const imOnboardingPoll = vi.fn().mockResolvedValue({
      flowId: "flow-weixin-a",
      platform: "weixin",
      status: "confirmed",
      intervalSeconds: 2,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        accountId: { isSet: true, redactedValue: "wx_••••a", fingerprint: "sha256:1111" },
        token: { isSet: true, redactedValue: "••••a", fingerprint: "sha256:2222" },
        userId: { isSet: true, redactedValue: "wxid_••••a", fingerprint: "sha256:3333" },
      },
    } satisfies ImOnboardingPollResult);
    const imOnboardingApply = vi.fn();

    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin,
      imOnboardingPoll,
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    // Step 1: Begin and confirm QR on Profile A.
    fireEvent.click(screen.getByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => {
      const saveBtn = screen.getByRole("button", { name: /保存并启动网关/ });
      expect((saveBtn as HTMLButtonElement).disabled).toBe(false);
    });

    // Step 2: Switch active profile to Profile B and refresh state.
    activeHome = "/fake/profile-b";
    activeProfile = "work";
    await qc.invalidateQueries();
    await waitFor(() => expect(imOnboardingState).toHaveBeenCalledTimes(2));

    // Step 3: Click Re-scan on Profile B and let Begin fail.
    fireEvent.click(screen.getByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(2));

    // Old Profile A flow must be cleared immediately; Save button is disabled
    // (switched back to disabled "重新启动网关" since neither QR/manual/saved exists).
    await waitFor(() => {
      const saveBtn = screen.getByRole("button", { name: /重新启动网关/ });
      expect((saveBtn as HTMLButtonElement).disabled).toBe(true);
    });
    expect(imOnboardingApply).not.toHaveBeenCalled();
  });

  it("Weixin & Feishu: clears manual credentials and draft inputs on first commit (before passive useEffect) when activeProfile switches", async () => {
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "weixin",
        currentProfile: "default",
        hermesHome: "/fake/profile-a",
        envPath: "/fake/profile-a/.env",
        configured: {},
      })),
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["im-onboarding", "weixin", "default"], {
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/profile-a",
      envPath: "/fake/profile-a/.env",
      configured: {},
    });
    qc.setQueryData(["im-onboarding", "weixin", "work"], {
      platform: "weixin",
      currentProfile: "work",
      hermesHome: "/fake/profile-b",
      envPath: "/fake/profile-b/.env",
      configured: {},
    });
    const store = createStore();
    store.set(activeProfileAtom, "default");

    const layoutSnapshotsOnWork: string[] = [];
    let rootEl!: HTMLElement;
    function LayoutCommitObserver() {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "work") {
          const inputValues = Array.from(rootEl.querySelectorAll("input"))
            .map((el) => (el as HTMLInputElement).value)
            .join("|");
          layoutSnapshotsOnWork.push(`${rootEl.textContent ?? ""}::${inputValues}`);
        }
      }, [active]);
      return null;
    }

    const { container } = render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
              <LayoutCommitObserver />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );
    rootEl = container;

    // Open Weixin manual credentials panel and enter Profile A credentials.
    fireEvent.click(screen.getByRole("button", { name: /手动恢复旧配置/ }));
    const advancedPanel = container.querySelector('[data-collapsible="true"][data-open="true"]')!;
    const [accountInput, tokenInput] = Array.from(advancedPanel.querySelectorAll("input")) as HTMLInputElement[];
    fireEvent.change(accountInput!, { target: { value: "wx-account-a" } });
    fireEvent.change(tokenInput!, { target: { value: "wx-token-a" } });
    expect(accountInput!.value).toBe("wx-account-a");
    expect(tokenInput!.value).toBe("wx-token-a");

    await act(async () => {
      store.set(activeProfileAtom, "work");
    });

    // First committed frame of work profile must contain ZERO Profile A credentials/drafts.
    expect(layoutSnapshotsOnWork.length).toBeGreaterThan(0);
    expect(layoutSnapshotsOnWork[0]).not.toContain("wx-account-a");
    expect(layoutSnapshotsOnWork[0]).not.toContain("wx-token-a");

    // Re-open manual credentials panel on Profile B: manual credentials must be cleared.
    fireEvent.click(screen.getByRole("button", { name: /手动恢复旧配置/ }));
    const nextAdvancedPanel = container.querySelector('[data-collapsible="true"][data-open="true"]')!;
    const [nextAccountInput, nextTokenInput] = Array.from(nextAdvancedPanel.querySelectorAll("input")) as HTMLInputElement[];
    expect(nextAccountInput!.value).toBe("");
    expect(nextTokenInput!.value).toBe("");
  });
});
