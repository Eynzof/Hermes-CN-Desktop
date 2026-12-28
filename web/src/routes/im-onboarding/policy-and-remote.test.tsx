// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type {
  ImOnboardingApplyInput,
  ImOnboardingBeginResult,
  ImOnboardingPollResult,
} from "@hermes/protocol";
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
  fetchJSON: vi.fn(async () => ({ platforms: [] })),
  postJSON: vi.fn(async () => ({ ok: true })),
}));

describe("IM onboarding P0-5 policy persistence & P0-3 remote mode guards", () => {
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

  it("P0-5 Weixin: saving with saved credentials submits updated DM policy without overwriting untouched base URL", async () => {
    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••saved", fingerprint: "sha256:1" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••tok", fingerprint: "sha256:2" },
        WEIXIN_BASE_URL: { isSet: true, redactedValue: "https:••••custom", fingerprint: "sha256:3" },
      },
    }));
    const imOnboardingApply = vi.fn(async (_input: ImOnboardingApplyInput) => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/fake/home/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));

    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <WeixinRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    // User switches DM policy to open without re-scanning QR or typing manual credentials.
    fireEvent.click(screen.getByRole("button", { name: /所有私聊都可用/ }));
    const saveBtn = screen.getByRole("button", { name: /保存设置并重启网关|重新启动网关/ });
    expect((saveBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    const payload = imOnboardingApply.mock.calls[0]![0];
    expect(payload.manualCredentials).toBeUndefined();
    expect(payload.expectedHermesHome).toBe("/fake/home");
    expect(payload.settings).toMatchObject({
      WEIXIN_DM_POLICY: "open",
      WEIXIN_ALLOW_ALL_USERS: "true",
      WEIXIN_ALLOWED_USERS: "",
    });
    // Must not overwrite saved custom base URLs when user didn't edit them.
    expect(payload.settings).not.toHaveProperty("WEIXIN_BASE_URL");
    expect(payload.settings).not.toHaveProperty("WEIXIN_CDN_BASE_URL");
  });

  it("P0-5 Feishu: dmPolicy === 'scanned' does not leak stale manual allowedUsers text into FEISHU_ALLOWED_USERS", async () => {
    const imOnboardingState = vi.fn(async () => ({
      platform: "feishu",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {},
      feishuGroupPolicy: "disabled",
    }));
    const imOnboardingBegin = vi.fn(async () => ({
      flowId: "flow-feishu-1",
      platform: "feishu",
      status: "pending",
      qrUrl: "https://example.test/feishu",
      qrScanData: "https://example.test/feishu",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
    } satisfies ImOnboardingBeginResult));
    const imOnboardingPoll = vi.fn(async () => ({
      flowId: "flow-feishu-1",
      platform: "feishu",
      status: "confirmed",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        appId: { isSet: true, redactedValue: "cli_••1234", fingerprint: "sha256:a" },
        appSecret: { isSet: true, redactedValue: "••••5678", fingerprint: "sha256:b" },
        openId: { isSet: true, redactedValue: "ou_••scan", fingerprint: "sha256:c" },
      },
    } satisfies ImOnboardingPollResult));
    const imOnboardingApply = vi.fn(async (_input: ImOnboardingApplyInput) => ({
      ok: true,
      platform: "feishu",
      currentProfile: "default",
      envPath: "/fake/home/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));

    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin,
      imOnboardingPoll,
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <FeishuRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    // 1. Scan & confirm QR (auto-selects "scanned" policy).
    fireEvent.click(screen.getByRole("button", { name: "生成二维码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => expect(screen.getByText(/扫码结果/)).toBeTruthy());

    // 2. Switch to "只允许指定用户" and type a manual open_id.
    fireEvent.click(screen.getByRole("button", { name: /只允许指定用户/ }));
    const manualInput = screen.getByPlaceholderText("ou_xxx,ou_yyy");
    fireEvent.change(manualInput, { target: { value: "ou_stale_intruder, ou_other" } });

    // 3. Switch back to "只允许扫码用户" (hiding the manual input) and save.
    fireEvent.click(screen.getByRole("button", { name: /只允许扫码用户/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存并启动网关/ }));

    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    const payload = imOnboardingApply.mock.calls[0]![0];
    expect(payload.settings.FEISHU_ALLOWED_USERS).toBe("__HERMES_SCANNED_FEISHU_OPEN_ID__");
    expect(payload.settings.FEISHU_ALLOWED_USERS).not.toContain("ou_stale_intruder");
    expect(payload.settings.FEISHU_ALLOWED_USERS).not.toContain("ou_other");
  });

  it("P0-3 Remote mode: shows honest remote-boundary banner, skips local imOnboardingState, and disables local scan/save", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "https://remote.example.test",
      gatewayUrl: "wss://remote.example.test/api/ws",
      connectionMode: "remote",
      currentProfile: "default",
    };

    const imOnboardingState = vi.fn();
    const imOnboardingBegin = vi.fn();
    const imOnboardingApply = vi.fn();

    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin,
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <FeishuRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    const banner = await screen.findByTestId("im-remote-mode-banner");
    expect(banner.textContent).toContain("远程");
    expect(banner.textContent).toContain("不会");
    expect(imOnboardingState).not.toHaveBeenCalled();

    const qrBtn = screen.getByRole("button", { name: "生成二维码" }) as HTMLButtonElement;
    expect(qrBtn.disabled).toBe(true);
    expect(imOnboardingBegin).not.toHaveBeenCalled();
    expect(imOnboardingApply).not.toHaveBeenCalled();
  });
});
