// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagingPlatformInfo } from "@hermes/protocol";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
} from "@/lib/session-profile";
import { deleteJSON, putJSON } from "@/lib/transport";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { DisconnectPlatformSection } from "./disconnect-platform-section";

vi.mock("@/hooks/use-profile-display", () => ({
  useProfileDisplayResolver: () => ({ format: (name: string) => name }),
}));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

describe("<DisconnectPlatformSection /> (Loop C T2-1)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;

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
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    window.__HERMES_RUNTIME__ = originalRuntime;
    __resetSessionProfilesForTests();
  });

  it("confirms via useConfirm(), calls PUT enabled:false + clear_env and DELETE home-channel, and invokes onDisconnected", async () => {
    vi.mocked(putJSON).mockResolvedValue({
      ok: true,
      platform: "feishu",
      hot_served: true,
      live: { applied: true, state: "disabled" },
    } as never);
    vi.mocked(deleteJSON).mockResolvedValue({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: null,
      reachability: { cron: false, send_message: false, notices: false },
      reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
      hot_served: true,
      live: { applied: true },
    } as never);

    const onDisconnected = vi.fn();
    const platformInfo = MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: true,
      configured: true,
      state: "connected",
      env_vars: [
        { key: "FEISHU_APP_ID", required: true },
        { key: "FEISHU_APP_SECRET", required: true, is_password: true },
        { key: "FEISHU_ALLOWED_USERS", required: false },
        { key: "FEISHU_HOME_CHANNEL", required: false },
      ],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    store.set(activeProfileAtom, "default");

    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <DisconnectPlatformSection
              platform="feishu"
              platformInfo={platformInfo}
              hasSavedCredentials={true}
              onDisconnected={onDisconnected}
            />
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    // 1. Click disconnect -> cancel -> no requests sent.
    fireEvent.click(screen.getByRole("button", { name: "停用并清除凭证" }));
    expect(await screen.findByText("停用飞书并清除凭证？")).toBeTruthy();
    expect(screen.getByText(/不会影响或删除历史对话记录/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();

    // 2. Click disconnect -> confirm -> PUT + DELETE fire and callback runs.
    fireEvent.click(screen.getByRole("button", { name: "停用并清除凭证" }));
    expect(await screen.findByText("停用飞书并清除凭证？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "停用并清除" }));

    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
      "/api/messaging/platforms/feishu?profile=default",
      {
        enabled: false,
        env: {},
        clear_env: ["FEISHU_APP_ID", "FEISHU_APP_SECRET", "FEISHU_ALLOWED_USERS", "FEISHU_HOME_CHANNEL"],
      },
      expect.anything(),
    );
    expect(vi.mocked(deleteJSON)).toHaveBeenCalledWith(
      "/api/messaging/home-channel?profile=default&platform=feishu",
      undefined,
      expect.anything(),
    );
    expect(onDisconnected).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/已停用飞书、清除本集成受支持的凭据配置项并清空 Home 频道绑定/)).toBeTruthy();
  });

  it("aborts without sending any request if profile or connection switches while confirmation dialog is open", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    store.set(activeProfileAtom, "default");

    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <DisconnectPlatformSection
              platform="dingtalk"
              hasSavedCredentials={true}
            />
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    // Profile switch mid-confirm
    fireEvent.click(screen.getByRole("button", { name: "停用并清除凭证" }));
    expect(await screen.findByText("停用钉钉并清除凭证？")).toBeTruthy();
    await act(async () => {
      advanceProfileSwitchGeneration();
    });
    fireEvent.click(screen.getByRole("button", { name: "停用并清除" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();

    // Connection switch mid-confirm
    fireEvent.click(screen.getByRole("button", { name: "停用并清除凭证" }));
    expect(await screen.findByText("停用钉钉并清除凭证？")).toBeTruthy();
    await act(async () => {
      window.__HERMES_RUNTIME__ = {
        ...window.__HERMES_RUNTIME__,
        connectionMode: "local",
        apiBaseUrl: "http://127.0.0.1:9120",
      };
      window.dispatchEvent(new Event("hermes-runtime-changed"));
    });
    fireEvent.click(screen.getByRole("button", { name: "停用并清除" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
  });

  it("P1-3: reports honest warning when cn.16 returns 405 on Home DELETE and notes Weixin local file boundary", async () => {
    vi.mocked(putJSON).mockResolvedValue({
      ok: true,
      platform: "weixin",
      hot_served: true,
      live: { applied: true, state: "disabled" },
    } as never);
    vi.mocked(deleteJSON).mockRejectedValue(new Error('HTTP 405: {"detail":"Method Not Allowed"}'));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    store.set(activeProfileAtom, "default");

    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <DisconnectPlatformSection
              platform="weixin"
              hasSavedCredentials={true}
            />
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "停用并清除凭证" }));
    expect(await screen.findByText("停用微信并清除凭证？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "停用并清除" }));

    const status = await screen.findByRole("status");
    expect(status.getAttribute("data-tone")).toBe("warn");
    expect(status.textContent).toContain("凭据配置项");
    expect(status.textContent).toContain("升级内核");
    expect(status.textContent).toContain("account");
    // P2-4: Intro & confirmation copy accurately scope cleanup instead of promising unconditional removal.
    expect(screen.getByText(/受支持的相关配置项/).textContent).toContain("在当前内核支持时清空 Home 频道绑定");
  });

  it("P0: unmounting while disconnect step 1 PUT is in flight aborts step 2 DELETE", async () => {
    let resolvePut!: (value: unknown) => void;
    vi.mocked(putJSON).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePut = resolve;
        }) as never,
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    store.set(activeProfileAtom, "default");

    const { unmount } = render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <DisconnectPlatformSection
              platform="feishu"
              hasSavedCredentials={true}
            />
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "停用并清除凭证" }));
    expect(await screen.findByText("停用飞书并清除凭证？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "停用并清除" }));
    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(1));

    unmount();
    resolvePut({ ok: true, platform: "feishu", hot_served: true, live: { applied: true } });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();
  });
});
