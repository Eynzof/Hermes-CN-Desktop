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
import { deleteJSON, fetchJSON, putJSON } from "@/lib/transport";
import { runtime } from "@/lib/runtime";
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
  putJSON: vi.fn(async () => ({ ok: true, platform: "feishu", hot_served: true, live: { applied: true } })),
  deleteJSON: vi.fn(async () => ({
    ok: true,
    profile: "default",
    platform: "weixin",
    home_channel: null,
    reachability: { cron: false, send_message: false, notices: false },
    reasons: {},
    hot_served: true,
    live: { applied: true },
  })),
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
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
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
          <ConfirmProvider>
            <MemoryRouter>
              <FeishuRoute />
            </MemoryRouter>
          </ConfirmProvider>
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
          <ConfirmProvider>
            <MemoryRouter>
              <FeishuRoute />
            </MemoryRouter>
          </ConfirmProvider>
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

  it("#471 Feishu: allows saving access policy changes directly with saved credentials without re-scanning", async () => {
    const imOnboardingState = vi.fn(async () => ({
      platform: "feishu",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••saved", fingerprint: "sha256:1" },
        FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••sec", fingerprint: "sha256:2" },
        FEISHU_DOMAIN: { isSet: true, redactedValue: "••lark", value: "lark" },
        FEISHU_CONNECTION_MODE: { isSet: true, redactedValue: "••ebhook", value: "webhook" },
        FEISHU_ALLOW_ALL_USERS: { isSet: true, redactedValue: "••alse", value: "false" },
        FEISHU_ALLOWED_USERS: { isSet: true, redactedValue: "ou_••owner" },
      },
      feishuGroupPolicy: "disabled",
    }));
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
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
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

    // Open advanced panel and enable group chat without scanning a QR code.
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    const groupToggle = screen.getByRole("checkbox", { name: /允许在群聊里/ });
    fireEvent.click(groupToggle);

    const saveBtn = screen.getByRole("button", { name: /保存设置并重启网关|保存并启动网关/ }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    const payload = imOnboardingApply.mock.calls[0]![0];
    expect(payload.flowId).toBeUndefined();
    expect(payload.expectedHermesHome).toBe("/fake/home");
    expect(payload.settings).toMatchObject({
      FEISHU_ALLOW_ALL_USERS: "false",
      FEISHU_GROUP_POLICY: "open",
    });
    // Must not overwrite saved lark domain / webhook mode or wipe saved allowlist when left untouched.
    expect(payload.settings).not.toHaveProperty("FEISHU_DOMAIN");
    expect(payload.settings).not.toHaveProperty("FEISHU_CONNECTION_MODE");
    expect(payload.settings).not.toHaveProperty("FEISHU_ALLOWED_USERS");
  });

  it("T2-1 Feishu & Weixin: mounts PairingRequests panel for pairing approval", async () => {
    const imOnboardingState = vi.fn(async ({ platform }: { platform: string }) => ({
      platform,
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {},
      feishuGroupPolicy: "disabled",
    }));

    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc1}>
          <ConfirmProvider>
            <MemoryRouter>
              <FeishuRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );
    expect(screen.getByRole("region", { name: "飞书使用申请" })).toBeTruthy();
    unmount();

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc2}>
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );
    expect(screen.getByRole("region", { name: "微信使用申请" })).toBeTruthy();
  });

  it("P1-4: Feishu QR reconnect restores enabled:true while policy-only save keeps disabled intact", async () => {
    const imOnboardingState = vi.fn(async () => ({
      platform: "feishu",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••saved", fingerprint: "sha256:1" },
        FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••sec", fingerprint: "sha256:2" },
        FEISHU_ALLOW_ALL_USERS: { isSet: true, value: "false" },
        FEISHU_ALLOWED_USERS: { isSet: true, redactedValue: "ou_••owner" },
      },
      feishuGroupPolicy: "disabled",
    }));
    const imOnboardingBegin = vi.fn(async () => ({
      flowId: "flow-re-1",
      platform: "feishu",
      status: "pending",
      qrUrl: "https://example.test/feishu",
      qrScanData: "https://example.test/feishu",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
    } satisfies ImOnboardingBeginResult));
    const imOnboardingPoll = vi.fn(async () => ({
      flowId: "flow-re-1",
      platform: "feishu",
      status: "confirmed",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        appId: { isSet: true, redactedValue: "cli_••new", fingerprint: "sha256:new1" },
        appSecret: { isSet: true, redactedValue: "••••new", fingerprint: "sha256:new2" },
        openId: { isSet: true, redactedValue: "ou_••new", fingerprint: "sha256:new3" },
      },
    } satisfies ImOnboardingPollResult));
    const imOnboardingApply = vi.fn(async () => ({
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
          <ConfirmProvider>
            <MemoryRouter>
              <FeishuRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    // 1. Policy-only save with saved credentials must NOT send PUT enabled:true.
    fireEvent.click(screen.getByRole("button", { name: /需要确认再放行/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存设置并重启网关/ }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();

    // 2. Deliberate QR reconnect MUST send PUT /api/messaging/platforms/feishu?profile=default { enabled: true }.
    fireEvent.click(screen.getByRole("button", { name: "生成二维码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => expect(screen.getByText(/扫码结果/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /保存并启动网关/ }));
    await waitFor(() =>
      expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
        "/api/messaging/platforms/feishu?profile=default",
        { enabled: true },
        expect.anything(),
      ),
    );
  });

  it("P1-5 & P1-6: Weixin QR stops rewriting WEIXIN_HOME_CHANNEL, clears YAML Home on bot switch, and blocks partial manual credentials", async () => {
    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••old", fingerprint: "sha256:old-bot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••old", fingerprint: "sha256:old-tok" },
      },
    }));
    const imOnboardingBegin = vi.fn(async () => ({
      flowId: "flow-wx-switch",
      platform: "weixin",
      status: "pending",
      qrUrl: "https://example.test/wx",
      qrScanData: "https://example.test/wx",
      intervalSeconds: 2,
      expiresAtMs: Date.now() + 300_000,
    } satisfies ImOnboardingBeginResult));
    const imOnboardingPoll = vi.fn(async () => ({
      flowId: "flow-wx-switch",
      platform: "weixin",
      status: "confirmed",
      intervalSeconds: 2,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        accountId: { isSet: true, redactedValue: "wx_••new", fingerprint: "sha256:new-bot" },
        token: { isSet: true, redactedValue: "••••new", fingerprint: "sha256:new-tok" },
        userId: { isSet: true, redactedValue: "wxid_••owner", fingerprint: "sha256:owner" },
      },
    } satisfies ImOnboardingPollResult));
    const imOnboardingApply = vi.fn(async (_input: ImOnboardingApplyInput) => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/fake/home/.env",
      written: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••new", fingerprint: "sha256:new-bot" },
      },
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
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    // 1. P1-6: Typing only accountId without token in advanced form MUST block save (never fall back to saved bot).
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    const accountInput = screen.getByLabelText(/微信接入账号/) as HTMLInputElement;
    fireEvent.change(accountInput, { target: { value: "wx_partial_only" } });
    const partialSaveBtn = screen.getByRole("button", { name: /保存设置并重启网关|保存并启动网关|重新启动网关/ }) as HTMLButtonElement;
    expect(partialSaveBtn.disabled).toBe(true);
    expect(screen.getByTestId("weixin-partial-manual-error")).toBeTruthy();
    // Clear partial accountId so normal QR test proceeds:
    fireEvent.change(accountInput, { target: { value: "" } });

    // 2. P1-5 & P1-4: QR scan switches to a new bot -> must NOT write WEIXIN_HOME_CHANNEL,
    // MUST restore enabled:true, AND MUST DELETE /api/messaging/home-channel?profile=default&platform=weixin.
    fireEvent.click(screen.getByRole("button", { name: "生成二维码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => expect(screen.getByText(/已拿到微信扫码信息/)).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /保存并启动网关/ }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    const applyPayload = imOnboardingApply.mock.calls[0]![0];
    expect(applyPayload.settings).not.toHaveProperty("WEIXIN_HOME_CHANNEL");

    await waitFor(() => {
      expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
        "/api/messaging/platforms/weixin?profile=default",
        { enabled: true },
        expect.anything(),
      );
      expect(vi.mocked(deleteJSON)).toHaveBeenCalledWith(
        "/api/messaging/home-channel?profile=default&platform=weixin",
        undefined,
        expect.anything(),
      );
    });

    // 3. P1-4 & P1-5: Subsequent policy change on the SAME QR page after consuming QR flow
    // must keep WEIXIN_HOME_CHANNEL omitted, pass flowId: undefined, and issue 0 additional enable PUTs.
    vi.mocked(putJSON).mockClear();
    fireEvent.click(screen.getByRole("button", { name: /需要确认再放行/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存设置并重启网关|保存并启动网关/ }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(2));
    expect(imOnboardingApply.mock.calls[1]![0].flowId).toBeUndefined();
    expect(imOnboardingApply.mock.calls[1]![0].settings).not.toHaveProperty("WEIXIN_HOME_CHANNEL");
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
  });

  it("P2-1: Feishu group-only edit preserves dormant FEISHU_ALLOWED_USERS when FEISHU_ALLOW_ALL_USERS is true", async () => {
    const imOnboardingState = vi.fn(async () => ({
      platform: "feishu",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••saved", fingerprint: "sha256:1" },
        FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••sec", fingerprint: "sha256:2" },
        FEISHU_ALLOW_ALL_USERS: { isSet: true, value: "true" },
        FEISHU_ALLOWED_USERS: { isSet: true, redactedValue: "ou_••dormant" },
      },
      feishuGroupPolicy: "disabled",
    }));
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
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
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

    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /允许在群聊里/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存设置并重启网关/ }));

    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    const payload = imOnboardingApply.mock.calls[0]![0];
    expect(payload.settings).toMatchObject({
      FEISHU_ALLOW_ALL_USERS: "true",
      FEISHU_GROUP_POLICY: "open",
    });
    expect(payload.settings).not.toHaveProperty("FEISHU_ALLOWED_USERS");
  });

  it("P1-1: Weixin bot replacement clears old YAML Home BEFORE enabling new bot and stops enablement with retry if DELETE fails", async () => {
    const order: string[] = [];
    vi.mocked(deleteJSON)
      .mockImplementationOnce(async () => {
        order.push("DELETE-fail");
        throw new Error('HTTP 503: {"detail":"busy"}');
      })
      .mockImplementationOnce(async () => {
        order.push("DELETE-ok");
        return {
          ok: true,
          profile: "default",
          platform: "weixin",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: {},
          hot_served: true,
          live: { applied: true },
        } as never;
      });
    vi.mocked(putJSON).mockImplementation(async (_path, body) => {
      const enabled = (body as { enabled?: boolean } | undefined)?.enabled;
      order.push(enabled === false ? "PUT-pause" : "PUT-enable");
      return { ok: true, platform: "weixin", hot_served: true, live: { applied: true } } as never;
    });

    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••old", fingerprint: "sha256:oldbot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••old", fingerprint: "sha256:oldtok" },
      },
    }));
    const imOnboardingApply = vi.fn(async () => {
      order.push("APPLY");
      return {
        ok: true,
        platform: "weixin",
        currentProfile: "default",
        envPath: "/fake/home/.env",
        written: {
          WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••new", fingerprint: "sha256:newbot" },
        },
        restart: { requested: true, ok: true, message: "ok" },
      };
    });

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
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "wx_new_bot" } });
    fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_new_bot" } });
    fireEvent.click(screen.getByRole("button", { name: /保存并启动网关/ }));

    // 1. 4-step order pauses first, applies credentials, then DELETE fails -> MUST NOT call PUT enabled:true!
    const errBox = await screen.findByTestId("weixin-home-clear-error");
    expect(errBox.textContent).toContain("Home");
    expect(order).not.toContain("PUT-enable");

    // 2. Click retry -> DELETE succeeds first, THEN PUT enabled:true runs.
    fireEvent.click(screen.getByRole("button", { name: /重试/ }));
    await waitFor(() => expect(order).toContain("PUT-enable"));
    expect(order.indexOf("PUT-pause")).toBeLessThan(order.indexOf("APPLY"));
    expect(order.indexOf("APPLY")).toBeLessThan(order.indexOf("DELETE-fail"));
    expect(order.indexOf("DELETE-ok")).toBeLessThan(order.indexOf("PUT-enable"));
  });

  it("P1-3: after Weixin QR confirmation, manual edits take precedence (partial blocks save, complete submits manualCredentials without flowId)", async () => {
    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {},
    }));
    const imOnboardingBegin = vi.fn(async () => ({
      flowId: "flow-wx-override",
      platform: "weixin",
      status: "pending",
      qrUrl: "https://example.test/wx",
      qrScanData: "https://example.test/wx",
      intervalSeconds: 2,
      expiresAtMs: Date.now() + 300_000,
    } satisfies ImOnboardingBeginResult));
    const imOnboardingPoll = vi.fn(async () => ({
      flowId: "flow-wx-override",
      platform: "weixin",
      status: "confirmed",
      intervalSeconds: 2,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        accountId: { isSet: true, redactedValue: "wx_••qr", fingerprint: "sha256:qrbot" },
        token: { isSet: true, redactedValue: "••••qr", fingerprint: "sha256:qrtok" },
        userId: { isSet: true, redactedValue: "wxid_••qr", fingerprint: "sha256:qruser" },
      },
    } satisfies ImOnboardingPollResult));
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
      imOnboardingBegin,
      imOnboardingPoll,
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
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
    fireEvent.click(screen.getByRole("button", { name: "生成二维码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => expect(screen.getByText(/已拿到微信扫码信息/)).toBeTruthy());

    // Open advanced manual form and enter ONLY accountId -> must block Save instead of silently using QR flowId!
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "wx_manual_override" } });
    expect(screen.getByTestId("weixin-partial-manual-error")).toBeTruthy();
    const saveBtn = screen.getByRole("button", { name: /保存并启动网关|保存设置并重启网关|重新启动网关/ }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    // Now supply token as well and switch to pairing -> must submit manualCredentials with flowId: undefined!
    fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_manual_override" } });
    fireEvent.click(screen.getByRole("button", { name: /需要确认再放行/ }));
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    const payload = imOnboardingApply.mock.calls[0]![0];
    expect(payload.flowId).toBeUndefined();
    expect(payload.manualCredentials).toMatchObject({
      accountId: "wx_manual_override",
      token: "tok_manual_override",
    });
  });

  it("P1-4 & P2-1: Feishu consumes QR flowId once so same-page policy edit sends 0 enable PUTs, and surfaces failed enable PUT with retry", async () => {
    vi.mocked(putJSON)
      .mockRejectedValueOnce(new Error('HTTP 503: {"detail":"gateway busy"}'))
      .mockResolvedValue({ ok: true, platform: "feishu", hot_served: true, live: { applied: true } } as never);

    const imOnboardingState = vi.fn(async () => ({
      platform: "feishu",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••qr", fingerprint: "sha256:qr1" },
        FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••qr", fingerprint: "sha256:qr2" },
        FEISHU_ALLOWED_USERS: { isSet: true, redactedValue: "ou_••qr" },
      },
      feishuGroupPolicy: "disabled",
    }));
    const imOnboardingBegin = vi.fn(async () => ({
      flowId: "flow-once-1",
      platform: "feishu",
      status: "pending",
      qrUrl: "https://example.test/feishu",
      qrScanData: "https://example.test/feishu",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
    } satisfies ImOnboardingBeginResult));
    const imOnboardingPoll = vi.fn(async () => ({
      flowId: "flow-once-1",
      platform: "feishu",
      status: "confirmed",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        appId: { isSet: true, redactedValue: "cli_••qr", fingerprint: "sha256:qr1" },
        appSecret: { isSet: true, redactedValue: "••••qr", fingerprint: "sha256:qr2" },
        openId: { isSet: true, redactedValue: "ou_••qr", fingerprint: "sha256:qr3" },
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
          <ConfirmProvider>
            <MemoryRouter>
              <FeishuRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());

    // 1. Scan & save -> enable PUT returns 503 -> P2-1 surfaces visible error + retry button!
    fireEvent.click(screen.getByRole("button", { name: "生成二维码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => expect(screen.getByText(/扫码结果/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /保存并启动网关/ }));

    const enableErr = await screen.findByTestId("feishu-enable-error");
    expect(enableErr.textContent).toContain("重新启用");
    fireEvent.click(screen.getByRole("button", { name: /重试启用/ }));
    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(2));

    // 2. Same mounted page: toggle group chat policy & save again -> flowId MUST be consumed (undefined)
    // and ZERO additional enable PUTs may be sent!
    vi.mocked(putJSON).mockClear();
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /允许在群聊里/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存设置并重启网关|保存并启动网关/ }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(2));
    expect(imOnboardingApply.mock.calls[1]![0].flowId).toBeUndefined();
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
  });

  it("R3 P1-1: disables Weixin save while initial state/platforms queries are still pending", async () => {
    let resolveState!: (v: unknown) => void;
    let resolvePlatforms!: (v: unknown) => void;
    const imOnboardingState = vi.fn(() => new Promise((r) => { resolveState = r; }));
    const imOnboardingApply = vi.fn();

    vi.mocked(fetchJSON).mockImplementation((path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return new Promise((r) => { resolvePlatforms = r; }) as never;
      }
      if (path.startsWith("/api/pairing")) return Promise.resolve({ pending: [], approved: [] }) as never;
      if (path.startsWith("/api/messaging/channels")) return Promise.resolve({ profile: "default", platforms: [] }) as never;
      return Promise.resolve({ platforms: [] }) as never;
    });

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
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "newbot" } });
    fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_new" } });

    const saveBtn = screen.getByRole("button", { name: /保存并启动网关/ }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(imOnboardingApply).not.toHaveBeenCalled();

    // Release both delayed reads -> button becomes enabled.
    resolveState({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••old", fingerprint: "sha256:oldbot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••old", fingerprint: "sha256:oldtok" },
      },
    });
    resolvePlatforms({
      platforms: [
        {
          id: "weixin",
          name: "Weixin",
          enabled: true,
          configured: true,
          home_channel: { chat_id: "old-weixin", name: "旧微信" },
          env_vars: [],
        },
      ],
    });
    await waitFor(() => expect(saveBtn.disabled).toBe(false));
  });

  it("R3 P1-2: cn.16 405 keeps replacement Weixin bot disabled and warning/retry survives follow-up policy save", async () => {
    const putBodies: Array<unknown> = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            {
              id: "weixin",
              name: "Weixin",
              enabled: true,
              configured: true,
              home_channel: { chat_id: "old-weixin", name: "旧微信" },
              env_vars: [],
            },
          ],
        } as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      return { platforms: [] } as never;
    });
    vi.mocked(putJSON).mockImplementation(async (_path, body) => {
      putBodies.push(body);
      return { ok: true, platform: "weixin", hot_served: true, live: { applied: true } } as never;
    });
    vi.mocked(deleteJSON).mockRejectedValue(new Error('HTTP 405: {"detail":"Method Not Allowed"}'));

    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••old", fingerprint: "sha256:oldbot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••old", fingerprint: "sha256:oldtok" },
      },
    }));
    const imOnboardingApply = vi.fn(async () => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/fake/home/.env",
      written: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••new", fingerprint: "sha256:newbot" },
      },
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
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "newbot" } });
    fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_new" } });
    const saveBtn = screen.getByRole("button", { name: /保存并启动网关/ }) as HTMLButtonElement;
    await waitFor(() => expect(saveBtn.disabled).toBe(false));
    fireEvent.click(saveBtn);

    // Must pause (enabled:false), persist newbot, hit 405 on DELETE, and NEVER send enabled:true!
    const warning = await screen.findByTestId("weixin-home-clear-error");
    expect(warning.textContent).toContain("未启用");
    expect(putBodies).toEqual([{ enabled: false }]);

    // Subsequent policy-only save on the same page MUST preserve the warning/retry and send 0 enable PUTs.
    fireEvent.click(screen.getByRole("button", { name: /所有私聊都可用/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存设置并重启网关|保存并启动网关/ }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("weixin-home-clear-error")).toBeTruthy();
    expect(putBodies).toEqual([{ enabled: false }]);
  });

  it("R3 P1-3: invalid bad/id and Rust apply failure preserve working bot's Home with zero DELETE calls", async () => {
    const putBodies: Array<unknown> = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            {
              id: "weixin",
              name: "Weixin",
              enabled: true,
              configured: true,
              home_channel: { chat_id: "old-weixin", name: "旧微信" },
              env_vars: [],
            },
          ],
        } as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      return { platforms: [] } as never;
    });
    vi.mocked(putJSON).mockImplementation(async (_path, body) => {
      putBodies.push(body);
      return { ok: true, platform: "weixin", hot_served: true, live: { applied: true } } as never;
    });
    vi.mocked(deleteJSON).mockClear();

    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••old", fingerprint: "sha256:oldbot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••old", fingerprint: "sha256:oldtok" },
      },
    }));
    const imOnboardingApply = vi.fn(async () => {
      throw new Error("disk full");
    });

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
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));

    // 1. Invalid bad/id -> blocked pre-flight: 0 DELETE, 0 PUT, 0 Rust apply!
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "bad/id" } });
    fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_new" } });
    expect(screen.getByTestId("weixin-invalid-manual-error")).toBeTruthy();
    const saveBtn = screen.getByRole("button", { name: /保存并启动网关/ }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();
    expect(imOnboardingApply).not.toHaveBeenCalled();
    expect(putBodies).toEqual([]);

    // 2. Valid newbot but Rust apply fails -> 0 DELETE, original bot restored to enabled:true!
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "valid_newbot" } });
    await waitFor(() => expect(saveBtn.disabled).toBe(false));
    fireEvent.click(saveBtn);
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(putBodies).toEqual([{ enabled: false }, { enabled: true }]));
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();
  });

  it("R3 P1-4: successful manual save retires unsubmitted confirmed QR flow so later policy edit keeps manual bot", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: [{ id: "weixin", name: "Weixin", enabled: false, configured: false, home_channel: null, env_vars: [] }] } as never;
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      return { platforms: [] } as never;
    });
    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {},
    }));
    const imOnboardingBegin = vi.fn(async () => ({
      flowId: "flow-qr-unsubmitted",
      platform: "weixin",
      status: "pending",
      qrUrl: "https://example.test/wx",
      qrScanData: "https://example.test/wx",
      intervalSeconds: 2,
      expiresAtMs: Date.now() + 300_000,
    } satisfies ImOnboardingBeginResult));
    const imOnboardingPoll = vi.fn(async () => ({
      flowId: "flow-qr-unsubmitted",
      platform: "weixin",
      status: "confirmed",
      intervalSeconds: 2,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        accountId: { isSet: true, redactedValue: "wx_••qrbot", fingerprint: "sha256:qrbot" },
        token: { isSet: true, redactedValue: "••••qrtok", fingerprint: "sha256:qrtok" },
        userId: { isSet: true, redactedValue: "wxid_••qr", fingerprint: "sha256:qruser" },
      },
    } satisfies ImOnboardingPollResult));
    const imOnboardingApply = vi.fn(async (_input: ImOnboardingApplyInput) => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/fake/home/.env",
      written: { WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••intended", fingerprint: "sha256:intended" } },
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
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(imOnboardingState).toHaveBeenCalled());
    // 1. Confirm QR without saving it.
    fireEvent.click(screen.getByRole("button", { name: "生成二维码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => expect(screen.getByText(/已拿到微信扫码信息/)).toBeTruthy());

    // 2. Override with manual intendedbot and save.
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "intendedbot" } });
    fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_intended" } });
    fireEvent.click(screen.getByRole("button", { name: /需要确认再放行/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存并启动网关/ }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(1));

    // 3. Subsequent policy edit on the SAME page MUST keep manual bot: flowId undefined, 0 DELETE, 0 enable PUT!
    vi.mocked(putJSON).mockClear();
    vi.mocked(deleteJSON).mockClear();
    fireEvent.click(screen.getByRole("button", { name: /所有私聊都可用/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存设置并重启网关|保存并启动网关/ }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(2));
    expect(imOnboardingApply.mock.calls[1]![0].flowId).toBeUndefined();
    expect(imOnboardingApply.mock.calls[1]![0].manualCredentials).toBeUndefined();
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
  });

  it("R3 P1-5: Weixin & Feishu retries bound to original WriteFence send 0 writes to Backend B after runtime.applyConfigMigrationResult", async () => {
    // 1. Feishu enable retry bound to original fence:
    vi.mocked(putJSON).mockRejectedValueOnce(new Error('HTTP 503: {"detail":"busy"}'));
    const feishuState = vi.fn(async () => ({
      platform: "feishu",
      currentProfile: "default",
      hermesHome: "/fake/home-a",
      envPath: "/fake/home-a/.env",
      configured: {},
      feishuGroupPolicy: "disabled",
    }));
    const feishuBegin = vi.fn(async () => ({
      flowId: "flow-retry-fence",
      platform: "feishu",
      status: "pending",
      qrUrl: "https://example.test/feishu",
      qrScanData: "https://example.test/feishu",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
    } satisfies ImOnboardingBeginResult));
    const feishuPoll = vi.fn(async () => ({
      flowId: "flow-retry-fence",
      platform: "feishu",
      status: "confirmed",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
      credentialSummary: {
        appId: { isSet: true, redactedValue: "cli_••a", fingerprint: "sha256:a1" },
        appSecret: { isSet: true, redactedValue: "••••a", fingerprint: "sha256:a2" },
        openId: { isSet: true, redactedValue: "ou_••a", fingerprint: "sha256:a3" },
      },
    } satisfies ImOnboardingPollResult));
    const feishuApply = vi.fn(async () => ({
      ok: true,
      platform: "feishu",
      currentProfile: "default",
      envPath: "/fake/home-a/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));

    window.hermesDesktop = {
      imOnboardingState: feishuState,
      imOnboardingBegin: feishuBegin,
      imOnboardingPoll: feishuPoll,
      imOnboardingApply: feishuApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <MemoryRouter>
              <FeishuRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => expect(feishuState).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "生成二维码" }));
    await waitFor(() => expect(feishuBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await waitFor(() => expect(screen.getByText(/扫码结果/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /保存并启动网关/ }));
    await screen.findByTestId("feishu-enable-error");

    // Switch writable backend in place via real runtime.applyConfigMigrationResult (no reload/event):
    vi.mocked(putJSON).mockClear();
    runtime.applyConfigMigrationResult({
      ok: true,
      apiBaseUrl: "http://127.0.0.1:49999",
      gatewayUrl: "ws://127.0.0.1:49999/api/ws",
      sessionToken: "tok-backend-b",
      targetProfileName: "default",
    } as never);

    fireEvent.click(screen.getByRole("button", { name: "重试启用" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();

    // 2. Weixin clear-Home retry bound to original fence:
    cleanup();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      dashboardApiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      sessionToken: "tok-a",
      connectionMode: "managed",
      nativeGateway: true,
      currentProfile: "default",
    };
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            {
              id: "weixin",
              name: "Weixin",
              enabled: true,
              configured: true,
              home_channel: { chat_id: "old-weixin", name: "旧微信" },
              env_vars: [],
            },
          ],
        } as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      return { platforms: [] } as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "weixin", hot_served: true, live: { applied: true } } as never);
    vi.mocked(deleteJSON).mockRejectedValueOnce(new Error('HTTP 503: {"detail":"busy"}'));

    const wxState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home-a",
      envPath: "/fake/home-a/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••old", fingerprint: "sha256:oldbot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••old", fingerprint: "sha256:oldtok" },
      },
    }));
    const wxApply = vi.fn(async () => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/fake/home-a/.env",
      written: { WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••new", fingerprint: "sha256:newbot" } },
      restart: { requested: true, ok: true, message: "ok" },
    }));
    window.hermesDesktop = {
      imOnboardingState: wxState,
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: wxApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc2}>
          <ConfirmProvider>
            <MemoryRouter>
              <WeixinRoute />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );
    await waitFor(() => expect(wxState).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
    fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "newbot" } });
    fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_new" } });
    const wxSaveBtn = screen.getByRole("button", { name: /保存并启动网关/ }) as HTMLButtonElement;
    await waitFor(() => expect(wxSaveBtn.disabled).toBe(false));
    fireEvent.click(wxSaveBtn);
    await screen.findByTestId("weixin-home-clear-error");

    vi.mocked(deleteJSON).mockClear();
    vi.mocked(putJSON).mockClear();
    runtime.applyConfigMigrationResult({
      ok: true,
      apiBaseUrl: "http://127.0.0.1:49999",
      gatewayUrl: "ws://127.0.0.1:49999/api/ws",
      sessionToken: "tok-backend-b",
      targetProfileName: "default",
    } as never);

    fireEvent.click(screen.getByRole("button", { name: /重试/ }));
    await new Promise((r) => setTimeout(r, 20));
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
  });

  it("R3 P1-1 & P1-3 edge cases: Web Crypto unavailable falls back to replacement (pauses before apply), and unmount mid-DELETE never enables", async () => {
    const putBodies: Array<unknown> = [];
    let resolveDelete!: (v: unknown) => void;
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            {
              id: "weixin",
              name: "Weixin",
              enabled: true,
              configured: true,
              home_channel: { chat_id: "old-weixin", name: "旧微信" },
              env_vars: [],
            },
          ],
        } as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      return { platforms: [] } as never;
    });
    vi.mocked(putJSON).mockImplementation(async (_path, body) => {
      putBodies.push(body);
      return { ok: true, platform: "weixin", hot_served: true, live: { applied: true } } as never;
    });
    vi.mocked(deleteJSON).mockImplementation(
      () => new Promise((r) => { resolveDelete = r; }) as never,
    );

    const imOnboardingState = vi.fn(async () => ({
      platform: "weixin",
      currentProfile: "default",
      hermesHome: "/fake/home",
      envPath: "/fake/home/.env",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••old", fingerprint: "sha256:oldbot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••old", fingerprint: "sha256:oldtok" },
      },
    }));
    const imOnboardingApply = vi.fn(async () => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/fake/home/.env",
      written: { WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••new", fingerprint: "sha256:newbot" } },
      restart: { requested: true, ok: true, message: "ok" },
    }));
    window.hermesDesktop = {
      imOnboardingState,
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    // Stub crypto.subtle undefined to simulate unavailable Web Crypto.
    const originalCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", {});
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(
        <Provider store={createStore()}>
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
      fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
      fireEvent.change(screen.getByLabelText(/微信接入账号/), { target: { value: "old_or_new_bot" } });
      fireEvent.change(screen.getByLabelText(/微信接入口令/), { target: { value: "tok_x" } });
      const saveBtn = screen.getByRole("button", { name: /保存并启动网关/ }) as HTMLButtonElement;
      await waitFor(() => expect(saveBtn.disabled).toBe(false));
      fireEvent.click(saveBtn);

      // Must pause FIRST (PUT enabled:false), apply credentials, and start DELETE despite missing Web Crypto!
      await waitFor(() => expect(vi.mocked(deleteJSON)).toHaveBeenCalledTimes(1));
      expect(putBodies).toEqual([{ enabled: false }]);
      expect(imOnboardingApply).toHaveBeenCalledTimes(1);

      // Unmount mid-DELETE and then resolve DELETE -> Step 4 PUT enabled:true MUST NEVER run!
      view.unmount();
      resolveDelete({
        ok: true,
        profile: "default",
        platform: "weixin",
        home_channel: null,
        reachability: { cron: false, send_message: false, notices: false },
        reasons: {},
        hot_served: true,
        live: { applied: true },
      });
      await new Promise((r) => setTimeout(r, 25));
      expect(putBodies).toEqual([{ enabled: false }]);
    } finally {
      vi.stubGlobal("crypto", originalCrypto);
    }
  });
});
