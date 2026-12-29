// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
} from "@/lib/session-profile";
import { deleteJSON, fetchJSON, putJSON } from "@/lib/transport";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { HomeChannelCard } from "./home-channel-card";

vi.mock("@/hooks/use-profile-display", () => ({
  useProfileDisplayResolver: () => ({ format: (name: string) => name }),
}));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

describe("<HomeChannelCard /> (H200 Batch 3)", () => {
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

  function renderCard(platform = "feishu", profile = "default") {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    store.set(activeProfileAtom, profile);
    return {
      qc,
      store,
      ...render(
        <Provider store={store}>
          <QueryClientProvider client={qc}>
            <ConfirmProvider>
              <HomeChannelCard platform={platform} />
            </ConfirmProvider>
          </QueryClientProvider>
        </Provider>,
      ),
    };
  }

  it("degrades gracefully on old Core cn.16 (HTTP 404/405) with gentle Chinese notice", async () => {
    vi.mocked(fetchJSON).mockRejectedValue(new Error('HTTP 404: {"detail":"Not Found"}'));
    renderCard("feishu", "default");

    const notice = await screen.findByTestId("home-channel-unsupported");
    expect(notice.textContent).toContain("当前内核版本暂不支持桌面端配置 Home 频道");
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
      "/api/messaging/channels?profile=default&platform=feishu",
      expect.anything(),
      expect.anything(),
    );
  });

  it("renders satellite shared-bot candidate (cron available, send_message/notices shared_bot) and saves with honest live status", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      profile: "research",
      platforms: [
        {
          platform: "qqbot",
          name: "QQ Bot",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
          candidates: [
            {
              chat_id: "500",
              thread_id: null,
              name: "科研日报群",
              chat_type: "route",
              session_id: null,
              reachability: { cron: true, send_message: false, notices: false },
              reasons: { send_message: "shared_bot", notices: "shared_bot" },
            },
          ],
        },
      ],
    } as never);
    vi.mocked(putJSON).mockResolvedValue({
      ok: true,
      profile: "research",
      platform: "qqbot",
      home_channel: { chat_id: "500", name: "科研日报群", thread_id: null, source: "explicit" },
      reachability: { cron: true, send_message: false, notices: false },
      reasons: { send_message: "shared_bot", notices: "shared_bot" },
      hot_served: false,
      live: { applied: false },
    } as never);

    renderCard("qqbot", "research");

    expect(await screen.findByText("尚未设置")).toBeTruthy();
    expect(screen.getByText(/首条获准的私聊会自动设为 Home 频道/)).toBeTruthy();
    expect(screen.getAllByText("共享 Bot 不支持此能力").length).toBe(2);

    const saveBtn = screen.getByRole("button", { name: "设为 Home 频道" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
      "/api/messaging/home-channel?profile=research",
      { platform: "qqbot", chat_id: "500", thread_id: null },
      expect.anything(),
    );
    expect(await screen.findByText(/未收到网关热生效确认/)).toBeTruthy();
  });

  it("distinguishes same chat_id with different thread_id via composite key and preserves auto_first_dm & out-of-cap Home display", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      profile: "default",
      platforms: [
        {
          platform: "feishu",
          name: "Feishu",
          home_channel: {
            chat_id: "oc_legacy_outside_cap",
            name: "历史私聊",
            thread_id: "omt_old",
            source: "auto_first_dm",
          },
          reachability: { cron: true, send_message: true, notices: false },
          reasons: { notices: "adapter_offline" },
          candidates: [
            {
              chat_id: "oc_group",
              thread_id: "omt_1",
              name: "研发群",
              chat_type: "group",
              session_id: "s1",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
            {
              chat_id: "oc_group",
              thread_id: "omt_2",
              name: "研发群",
              chat_type: "group",
              session_id: "s2",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
          ],
        },
      ],
    } as never);
    vi.mocked(putJSON).mockResolvedValue({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: { chat_id: "oc_group", name: "研发群", thread_id: "omt_2", source: "explicit" },
      reachability: { cron: true, send_message: true, notices: true },
      reasons: {},
      hot_served: true,
      live: { applied: true, state: "connecting" },
    } as never);

    renderCard("feishu", "default");

    expect(await screen.findByText("历史私聊")).toBeTruthy();
    expect(screen.getByText("首条私聊自动设为")).toBeTruthy();
    expect(screen.getByText("oc_legacy_outside_cap")).toBeTruthy();
    expect(screen.getByText("omt_old")).toBeTruthy();
    expect(screen.getByText(/未出现在近期候选列表中/)).toBeTruthy();
    expect(screen.getByText("当前档案的适配器不在线")).toBeTruthy();

    const select = screen.getByRole("combobox", { name: "飞书 Home 频道候选目标" }) as HTMLSelectElement;
    const options = Array.from(select.options);
    expect(options).toHaveLength(2);
    expect(options[0]!.value).not.toBe(options[1]!.value);
    expect(options[0]!.text).toContain("omt_1");
    expect(options[1]!.text).toContain("omt_2");

    fireEvent.change(select, { target: { value: options[1]!.value } });
    fireEvent.click(screen.getByRole("button", { name: "设为 Home 频道" }));

    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
      "/api/messaging/home-channel?profile=default",
      { platform: "feishu", chat_id: "oc_group", thread_id: "omt_2" },
      expect.anything(),
    );
    expect(await screen.findByText(/网关正在处理热更新（连接中/)).toBeTruthy();
  });

  it("displays structured 409 channel_unreachable reasons when PUT fails", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      profile: "research",
      platforms: [
        {
          platform: "feishu",
          name: "Feishu",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
          candidates: [
            {
              chat_id: "oc_revoked",
              thread_id: null,
              name: "已撤回路由",
              chat_type: "route",
              session_id: null,
              reachability: { cron: true, send_message: false, notices: false },
              reasons: { send_message: "shared_bot", notices: "shared_bot" },
            },
          ],
        },
      ],
    } as never);
    vi.mocked(putJSON).mockRejectedValue(
      new Error(
        `HTTP 409: ${JSON.stringify({
          detail: {
            code: "channel_unreachable",
            reachability: { cron: false, send_message: false, notices: false },
            reasons: {
              cron: "no_matching_route",
              send_message: "no_matching_route",
              notices: "no_matching_route",
            },
          },
        })}`,
      ),
    );

    renderCard("feishu", "research");
    fireEvent.click(await screen.findByRole("button", { name: "设为 Home 频道" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("没有匹配本会话和话题的有效路由");
  });

  it("requires useConfirm() before clearing Home and aborts if profile switches while confirm dialog is open", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      profile: "default",
      platforms: [
        {
          platform: "weixin",
          name: "Weixin",
          home_channel: { chat_id: "wxid_owner", name: "我的微信", thread_id: null, source: "explicit" },
          reachability: { cron: true, send_message: true, notices: true },
          reasons: {},
          candidates: [],
        },
      ],
    } as never);
    vi.mocked(deleteJSON).mockResolvedValue({
      ok: true,
      profile: "default",
      platform: "weixin",
      home_channel: null,
      reachability: { cron: false, send_message: false, notices: false },
      reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
      hot_served: true,
      live: { applied: true },
    } as never);

    renderCard("weixin", "default");

    // 1. Open confirm dialog, switch profile before clicking confirm -> DELETE must NOT fire.
    fireEvent.click(await screen.findByRole("button", { name: "清空 Home 频道" }));
    expect(await screen.findByText("清空微信 Home 频道？")).toBeTruthy();
    await act(async () => {
      advanceProfileSwitchGeneration();
    });
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();

    // 2. Re-open confirm dialog on stable generation and confirm -> DELETE fires with empty body.
    fireEvent.click(screen.getByRole("button", { name: "清空 Home 频道" }));
    expect(await screen.findByText("清空微信 Home 频道？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    await waitFor(() => expect(vi.mocked(deleteJSON)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(deleteJSON)).toHaveBeenCalledWith(
      "/api/messaging/home-channel?profile=default&platform=weixin",
      undefined,
      expect.anything(),
    );
  });

  it("P1-1: disables all Home mutations in Remote mode while keeping authenticated Webapp writable", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "https://remote.example.test",
      gatewayUrl: "wss://remote.example.test/api/ws",
      connectionMode: "remote",
      currentProfile: "default",
    };
    vi.mocked(fetchJSON).mockResolvedValue({
      profile: "default",
      platforms: [
        {
          platform: "feishu",
          name: "Feishu",
          home_channel: { chat_id: "oc_old", name: "旧群", thread_id: null, source: "explicit" },
          reachability: { cron: true, send_message: true, notices: true },
          reasons: {},
          candidates: [
            {
              chat_id: "oc_new",
              thread_id: null,
              name: "新群",
              chat_type: "group",
              session_id: "s1",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
          ],
        },
      ],
    } as never);

    renderCard("feishu", "default");
    expect(await screen.findByTestId("home-channel-remote-readonly")).toBeTruthy();
    expect((screen.getByRole("button", { name: "设为 Home 频道" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "清空 Home 频道" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("combobox", { name: "飞书 Home 频道候选目标" }) as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "设为 Home 频道" }));
    fireEvent.click(screen.getByRole("button", { name: "清空 Home 频道" }));
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
    expect(vi.mocked(deleteJSON)).not.toHaveBeenCalled();

    // Authenticated Webapp surface stays writable:
    cleanup();
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "managed",
      currentProfile: "default",
    };
    window.__HERMES_UI_SURFACE__ = "webapp";
    try {
      renderCard("feishu", "default");
      expect(await screen.findByText("旧群")).toBeTruthy();
      expect(screen.queryByTestId("home-channel-remote-readonly")).toBeNull();
      expect((screen.getByRole("button", { name: "设为 Home 频道" }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole("button", { name: "清空 Home 频道" }) as HTMLButtonElement).disabled).toBe(false);
    } finally {
      delete window.__HERMES_UI_SURFACE__;
    }
  });

  it("P2-2: omits optional name when saving unedited candidate with >256-char or ${...} interpolation-like display name", async () => {
    const longName = "超长频道名称".repeat(50);
    expect(longName.length).toBeGreaterThan(256);
    vi.mocked(fetchJSON).mockResolvedValue({
      profile: "default",
      platforms: [
        {
          platform: "feishu",
          name: "Feishu",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
          candidates: [
            {
              chat_id: "oc_long",
              thread_id: null,
              name: longName,
              chat_type: "group",
              session_id: "s1",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
            {
              chat_id: "oc_interp",
              thread_id: "omt_1",
              name: "Alerts ${SECRET_TOKEN}",
              chat_type: "group",
              session_id: "s2",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
          ],
        },
      ],
    } as never);
    vi.mocked(putJSON).mockResolvedValue({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: { chat_id: "oc_long", name: "oc_long", thread_id: null, source: "explicit" },
      reachability: { cron: true, send_message: true, notices: true },
      reasons: {},
      hot_served: true,
      live: { applied: true },
    } as never);

    renderCard("feishu", "default");
    const select = (await screen.findByRole("combobox", {
      name: "飞书 Home 频道候选目标",
    })) as HTMLSelectElement;

    // 1. Save >256-char candidate -> body must omit `name`.
    fireEvent.click(screen.getByRole("button", { name: "设为 Home 频道" }));
    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putJSON).mock.calls[0]?.[1]).toEqual({
      platform: "feishu",
      chat_id: "oc_long",
      thread_id: null,
    });
    expect("name" in (vi.mocked(putJSON).mock.calls[0]?.[1] as Record<string, unknown>)).toBe(false);

    // 2. Save ${SECRET_TOKEN} candidate -> body must omit `name`.
    fireEvent.change(select, { target: { value: select.options[1]!.value } });
    fireEvent.click(screen.getByRole("button", { name: "设为 Home 频道" }));
    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(putJSON).mock.calls[1]?.[1]).toEqual({
      platform: "feishu",
      chat_id: "oc_interp",
      thread_id: "omt_1",
    });
    expect("name" in (vi.mocked(putJSON).mock.calls[1]?.[1] as Record<string, unknown>)).toBe(false);
  });
});
