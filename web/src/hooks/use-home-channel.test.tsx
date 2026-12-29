// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagingPlatformInfo } from "@hermes/protocol";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
  getProfileSwitchGeneration,
} from "@/lib/session-profile";
import { deleteJSON, fetchJSON, putJSON } from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";
import {
  getHomeChannelConnectionScope,
  useClearHomeChannel,
  useDisconnectMessagingPlatform,
  useMessagingChannels,
  useSetHomeChannel,
} from "./use-home-channel";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

describe("use-home-channel hooks (explicit ?profile=, fences, and cn.16 fallback)", () => {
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
    window.__HERMES_RUNTIME__ = originalRuntime;
    __resetSessionProfilesForTests();
  });

  function createWrapper(profile = "default") {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    store.set(activeProfileAtom, profile);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </Provider>
    );
    return { qc, store, wrapper };
  }

  it("always sends explicit ?profile=default on GET /api/messaging/channels, PUT, and DELETE without profile in body", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      profile: "default",
      platforms: [],
    } as never);
    vi.mocked(putJSON).mockResolvedValue({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: { chat_id: "oc_1", name: "工作群", thread_id: "omt_7", source: "explicit" },
      reachability: { cron: true, send_message: true, notices: true },
      reasons: {},
      hot_served: true,
      live: { applied: true, state: "connected" },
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

    const { wrapper } = createWrapper("default");
    const { result } = renderHook(
      () => ({
        channels: useMessagingChannels({ platform: "feishu" }),
        setHome: useSetHomeChannel(),
        clearHome: useClearHomeChannel(),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.channels.isSuccess).toBe(true));
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
      "/api/messaging/channels?profile=default&platform=feishu",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      expect.anything(),
    );

    await act(async () => {
      await result.current.setHome.mutateAsync({
        platform: "feishu",
        chat_id: "oc_1",
        thread_id: "omt_7",
        name: "工作群",
      });
    });
    expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
      "/api/messaging/home-channel?profile=default",
      { platform: "feishu", chat_id: "oc_1", thread_id: "omt_7", name: "工作群" },
      expect.anything(),
    );
    const putBody = vi.mocked(putJSON).mock.calls[0]?.[1] as Record<string, unknown>;
    expect("profile" in putBody).toBe(false);

    await act(async () => {
      await result.current.clearHome.mutateAsync({ platform: "feishu" });
    });
    expect(vi.mocked(deleteJSON)).toHaveBeenCalledWith(
      "/api/messaging/home-channel?profile=default&platform=feishu",
      undefined,
      expect.anything(),
    );
  });

  it("fences stale profile/connection mutations and discards stale in-flight channel responses", async () => {
    let resolveFetch!: (value: unknown) => void;
    vi.mocked(fetchJSON).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }) as never,
    );

    const { wrapper } = createWrapper("default");
    const { result } = renderHook(
      () => ({
        channels: useMessagingChannels({ platform: "feishu" }),
        setHome: useSetHomeChannel(),
      }),
      { wrapper },
    );

    await waitFor(() => expect(vi.mocked(fetchJSON)).toHaveBeenCalledTimes(1));

    // Switch profile generation while GET is in-flight; stale response must be rejected/discarded.
    const oldGen = getProfileSwitchGeneration();
    advanceProfileSwitchGeneration();
    resolveFetch({ profile: "default", platforms: [] });
    await waitFor(() => expect(result.current.channels.isError).toBe(true));
    expect(result.current.channels.data).toBeUndefined();

    // Passing stale expectedGeneration or expectedConnectionScope must abort BEFORE calling putJSON.
    let err: unknown;
    await act(async () => {
      try {
        await result.current.setHome.mutateAsync({
          platform: "feishu",
          chat_id: "oc_1",
          expectedGeneration: oldGen,
        });
      } catch (caught) {
        err = caught;
      }
    });
    expect(err).toBeInstanceOf(Error);
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();

    let connErr: unknown;
    await act(async () => {
      try {
        await result.current.setHome.mutateAsync({
          platform: "feishu",
          chat_id: "oc_1",
          expectedConnectionScope: `${getHomeChannelConnectionScope()}::other`,
        });
      } catch (caught) {
        connErr = caught;
      }
    });
    expect(connErr).toBeInstanceOf(Error);
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
  });

  it("marks old Core cn.16 404/405 responses as unsupported without retrying", async () => {
    vi.mocked(fetchJSON).mockRejectedValue(new Error('HTTP 404: {"detail":"Not Found"}'));
    const { wrapper } = createWrapper("default");
    const { result } = renderHook(() => useMessagingChannels({ platform: "weixin" }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.unsupported).toBe(true);
    expect(result.current.parsedError?.message).toContain("升级内核后可用");
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledTimes(1);
  });

  it("useDisconnectMessagingPlatform sends PUT enabled:false + safe clear_env and tolerates cn.16 404 on DELETE home-channel", async () => {
    vi.mocked(putJSON).mockResolvedValue({
      ok: true,
      platform: "qqbot",
      hot_served: true,
      live: { applied: true, state: "disabled" },
    } as never);
    vi.mocked(deleteJSON).mockRejectedValue(new Error('HTTP 404: {"detail":"Not Found"}'));

    const qqInfo = MessagingPlatformInfo.parse({
      id: "qqbot",
      name: "QQ Bot",
      enabled: true,
      configured: true,
      env_vars: [
        { key: "QQ_APP_ID", required: true },
        { key: "QQ_CLIENT_SECRET", required: true, is_password: true },
        { key: "QQBOT_HOME_CHANNEL", required: false },
      ],
    });

    const { wrapper } = createWrapper("research");
    const { result } = renderHook(() => useDisconnectMessagingPlatform("qqbot"), { wrapper });

    let outcome: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined;
    await act(async () => {
      outcome = await result.current.mutateAsync({ platformInfo: qqInfo });
    });

    expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
      "/api/messaging/platforms/qqbot?profile=research",
      {
        enabled: false,
        env: {},
        clear_env: ["QQ_APP_ID", "QQ_CLIENT_SECRET", "QQBOT_HOME_CHANNEL"],
      },
      expect.anything(),
    );
    expect(vi.mocked(deleteJSON)).toHaveBeenCalledWith(
      "/api/messaging/home-channel?profile=research&platform=qqbot",
      undefined,
      expect.anything(),
    );
    expect(outcome?.homeChannelCleared).toBe(true);
    expect(outcome?.homeChannelWarning).toBeNull();
  });
});
