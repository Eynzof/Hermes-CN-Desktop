// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";
import { ConfirmProvider } from "@/lib/use-confirm";
import { fetchJSON, putJSON } from "@/lib/transport";
import { runtime } from "@/lib/runtime";
import { DingtalkRoute } from "./im-onboarding/dingtalk";
import { WecomRoute } from "./im-onboarding/wecom";
import { QqRoute } from "./im-onboarding/qq";
import { BrowserSettingsRoute } from "./browser-settings";
import { ConfigSection } from "./settings-sections/config-skills-cron-logs";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  postJSON: vi.fn(async () => ({ ok: true })),
  putJSON: vi.fn(async () => ({ ok: true })),
}));

const desktop = {
  imOnboardingState: vi.fn(),
  imOnboardingBegin: vi.fn(),
  imOnboardingPoll: vi.fn(),
  imOnboardingApply: vi.fn(),
};

let currentProfileMock = "default";

beforeEach(() => {
  currentProfileMock = "default";
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(runtime, "isBackendReady").mockReturnValue(true);
  vi.spyOn(runtime, "isRemote").mockReturnValue(false);

  desktop.imOnboardingState.mockImplementation(async ({ platform }: { platform: string }) => ({
    platform,
    currentProfile: currentProfileMock,
    hermesHome: currentProfileMock === "default" ? "/tmp/default" : `/tmp/profiles/${currentProfileMock}`,
    envPath: currentProfileMock === "default" ? "/tmp/default/.env" : `/tmp/profiles/${currentProfileMock}/.env`,
    configured: {},
    openToAll: false,
    dingtalkOpenToAll: false,
  }));
  desktop.imOnboardingApply.mockResolvedValue({
    ok: true,
    platform: "dingtalk",
    currentProfile: "default",
    envPath: "/tmp/default/.env",
    written: {},
    restart: { requested: true, ok: true, message: "ok" },
  });
  vi.stubGlobal("hermesDesktop", desktop);

  vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
    if (path.startsWith("/api/messaging/platforms")) {
      return {
        platforms: [
          MessagingPlatformInfo.parse({
            id: "dingtalk",
            name: "DingTalk",
            env_vars: [
              { key: "DINGTALK_CLIENT_ID" },
              { key: "DINGTALK_CLIENT_SECRET" },
              { key: "DINGTALK_DM_POLICY" },
            ],
          }),
          MessagingPlatformInfo.parse({
            id: "wecom",
            name: "WeCom",
            env_vars: [{ key: "WECOM_BOT_ID" }, { key: "WECOM_SECRET" }],
          }),
          MessagingPlatformInfo.parse({
            id: "qqbot",
            name: "QQ Bot",
            env_vars: [{ key: "QQ_APP_ID" }, { key: "QQ_CLIENT_SECRET" }],
          }),
        ],
      } as never;
    }
    if (path.startsWith("/api/messaging/channels")) return { profile: currentProfileMock, platforms: [] } as never;
    if (path.startsWith("/api/status")) {
      return StatusResponse.parse({
        version: "test",
        release_date: "",
        gateway_running: false,
        gateway_state: "stopped",
        gateway_pid: null,
        gateway_exit_reason: null,
        gateway_updated_at: null,
        active_sessions: 0,
        gateway_platforms: {},
      }) as never;
    }
    if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
    if (path.startsWith("/api/tools/toolsets/browser")) {
      return {
        toolset: "browser",
        providers: [
          {
            name: "Local Chromium",
            badge: "local",
            tag: "local",
            status: "ready",
            is_active: true,
            env_vars: [],
          },
        ],
      } as never;
    }
    if (path.startsWith("/api/tools/toolsets")) {
      return [{ name: "browser", enabled: true, tools: [] }] as never;
    }
    if (path.startsWith("/api/env")) return { vars: {} } as never;
    if (path.startsWith("/api/config/schema")) {
      return {
        category_order: ["agent"],
        fields: {
          "agent.max_turns": {
            category: "agent",
            type: "number",
            description: "最大轮次",
          },
        },
      } as never;
    }
    if (path.startsWith("/api/config")) {
      const isMaster = path.includes("profile=master") || currentProfileMock === "master";
      return {
        browser: { cdp_url: isMaster ? "http://127.0.0.1:9333" : "http://127.0.0.1:9222" },
        agent: { max_turns: isMaster ? 99 : 20 },
      } as never;
    }
    return {} as never;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderWithProviders(element: React.ReactElement, initialPath = "/") {
  const store = createStore();
  store.set(activeProfileAtom, "default");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <Provider store={store}>
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={[initialPath]}>
            <Routes>
              <Route path="*" element={element} />
            </Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>
    </Provider>,
  );
  const switchProfile = async (next: string) => {
    currentProfileMock = next;
    await act(async () => {
      store.set(activeProfileAtom, next);
    });
  };
  return { ...view, store, qc, switchProfile };
}

describe("H320 Item 5: 切档案必须清空 IM 手动凭据与浏览器/原始配置草稿", () => {
  it("钉钉：切档案后清空手动填写的 Client ID 与 Client Secret", async () => {
    const { switchProfile } = renderWithProviders(<DingtalkRoute />, "/im/dingtalk");
    fireEvent.click(await screen.findByRole("button", { name: /手动填写/ }));
    fireEvent.change(screen.getByLabelText(/Client ID/), { target: { value: "ding-secret-id" } });
    fireEvent.change(screen.getByLabelText(/Client Secret/), { target: { value: "ding-secret-val" } });
    expect((screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement).disabled).toBe(false);

    await switchProfile("master");
    // Remount collapses manual section cleanly; re-opening must show empty fields.
    fireEvent.click(await screen.findByRole("button", { name: /手动填写/ }));
    expect((screen.getByLabelText(/Client ID/) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/Client Secret/) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("企业微信：切档案后清空手动填写的 Bot ID 与 Secret", async () => {
    const { switchProfile } = renderWithProviders(<WecomRoute />, "/im/wecom");
    fireEvent.click(await screen.findByRole("button", { name: /手动填写/ }));
    fireEvent.change(screen.getByLabelText(/Bot ID/), { target: { value: "wecom-bot-a" } });
    fireEvent.change(screen.getByLabelText(/Secret/), { target: { value: "wecom-secret-a" } });
    expect((screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement).disabled).toBe(false);

    await switchProfile("master");
    fireEvent.click(await screen.findByRole("button", { name: /手动填写/ }));
    expect((screen.getByLabelText(/Bot ID/) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/Secret/) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("QQ：切档案后清空手动填写的 AppID 与 AppSecret", async () => {
    const { switchProfile } = renderWithProviders(<QqRoute />, "/im/qq");
    fireEvent.click(await screen.findByRole("button", { name: /手动填写/ }));
    fireEvent.change(screen.getByLabelText(/AppID/), { target: { value: "qq-app-a" } });
    fireEvent.change(screen.getByLabelText(/AppSecret/), { target: { value: "qq-secret-a" } });
    expect((screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement).disabled).toBe(false);

    await switchProfile("master");
    fireEvent.click(await screen.findByRole("button", { name: /手动填写/ }));
    expect((screen.getByLabelText(/AppID/) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/AppSecret/) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("浏览器设置：切档案后丢弃未保存的 CDP 草稿并载入新档案值", async () => {
    const { switchProfile } = renderWithProviders(<BrowserSettingsRoute />, "/browser");
    const cdpInput = (await screen.findByLabelText("CDP 远程调试地址")) as HTMLInputElement;
    expect(cdpInput.value).toBe("http://127.0.0.1:9222");

    fireEvent.change(cdpInput, { target: { value: "http://127.0.0.1:7777" } });
    expect(cdpInput.value).toBe("http://127.0.0.1:7777");

    await switchProfile("master");
    await waitFor(() => {
      const nextInput = screen.getByLabelText("CDP 远程调试地址") as HTMLInputElement;
      expect(nextInput.value).toBe("http://127.0.0.1:9333");
    });
    expect(putJSON).not.toHaveBeenCalled();
  });

  it("原始配置：切档案后退出编辑态并丢弃旧档案未保存草稿", async () => {
    const { switchProfile } = renderWithProviders(<ConfigSection />, "/config");
    await screen.findByText("20");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const fieldInput = screen.getByDisplayValue("20") as HTMLInputElement;
    fireEvent.change(fieldInput, { target: { value: "777" } });
    expect(fieldInput.value).toBe("777");

    await switchProfile("master");
    await screen.findByText("99");
    expect(screen.queryByDisplayValue("777")).toBeNull();
    expect(putJSON).not.toHaveBeenCalled();
  });
});
