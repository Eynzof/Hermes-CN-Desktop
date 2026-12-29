// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail } from "@hermes/protocol";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/lib/version-check", () => ({
  ensureBackendCompatible: vi.fn().mockResolvedValue(undefined),
}));

import {
  DetailHomeChannelAction,
  normalizeHomeChannelPlatform,
} from "./detail-home-channel-action";

function makeImSession(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: "im-sess-1",
    profile: "research",
    source: "feishu",
    user_id: "ou_1",
    chat_id: "oc_chat_1",
    thread_id: "omt_topic_2",
    chat_type: "group",
    model: "gemini-4-neon",
    title: "研发群",
    started_at: 1700000000,
    ended_at: null,
    message_count: 4,
    input_tokens: 10,
    output_tokens: 20,
    estimated_cost_usd: null,
    ...overrides,
  };
}

function setRuntime(config: Record<string, unknown>) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    connectionMode: "managed",
    apiBaseUrl: "http://127.0.0.1:9120",
    ...config,
  };
}

function renderWithQuery(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: qc }, ui));
}

describe("DetailHomeChannelAction (H200 Batch 3 detail topbar Home channel entry)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setRuntime({});
  });

  afterEach(() => {
    cleanup();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("normalizes IM source aliases to Core Home API platform identifiers", () => {
    expect(normalizeHomeChannelPlatform("lark")).toBe("feishu");
    expect(normalizeHomeChannelPlatform("wechat")).toBe("weixin");
    expect(normalizeHomeChannelPlatform("qq")).toBe("qqbot");
    expect(normalizeHomeChannelPlatform("tg")).toBe("telegram");
    expect(normalizeHomeChannelPlatform("wecom")).toBe("wecom");
    expect(normalizeHomeChannelPlatform("gui")).toBeNull();
    expect(normalizeHomeChannelPlatform("cli")).toBeNull();
  });

  it("shows Home badge when the current session (including thread_id) is already Home channel", async () => {
    transport.fetchJSON.mockResolvedValue({
      profile: "research",
      platforms: [
        {
          platform: "feishu",
          name: "飞书",
          home_channel: {
            chat_id: "oc_chat_1",
            thread_id: "omt_topic_2",
            name: "研发群",
            source: "auto_first_dm",
          },
          reachability: { cron: true, send_message: true, notices: true },
          reasons: {},
          candidates: [
            {
              chat_id: "oc_chat_1",
              thread_id: "omt_topic_2",
              name: "研发群",
              chat_type: "group",
              session_id: "im-sess-1",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
          ],
        },
      ],
    });

    renderWithQuery(
      <DetailHomeChannelAction
        sessionId="im-sess-1"
        ownerProfile="research"
        sessionData={makeImSession()}
        sessionTitle="研发群"
      />,
    );

    const badge = await screen.findByTestId("detail-home-channel-badge");
    expect(badge.textContent).toContain("Home 频道");
    expect(screen.queryByTestId("detail-set-home-channel-btn")).toBeNull();
  });

  it("submits profile-scoped PUT /api/messaging/home-channel preserving thread_id and enforces write fence", async () => {
    transport.fetchJSON.mockResolvedValue({
      profile: "research",
      platforms: [
        {
          platform: "feishu",
          name: "飞书",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
          candidates: [
            {
              chat_id: "oc_chat_1",
              thread_id: "omt_topic_2",
              name: "研发群",
              chat_type: "group",
              session_id: "im-sess-1",
              reachability: { cron: true, send_message: false, notices: false },
              reasons: { send_message: "shared_bot", notices: "shared_bot" },
            },
          ],
        },
      ],
    });
    transport.putJSON.mockResolvedValue({
      ok: true,
      profile: "research",
      platform: "feishu",
      home_channel: {
        chat_id: "oc_chat_1",
        thread_id: "omt_topic_2",
        name: "研发群",
        source: "explicit",
      },
      reachability: { cron: true, send_message: false, notices: false },
      reasons: { send_message: "shared_bot", notices: "shared_bot" },
      hot_served: true,
      live: { applied: true },
    });

    const onFeedback = vi.fn();
    renderWithQuery(
      <DetailHomeChannelAction
        sessionId="im-sess-1"
        ownerProfile="research"
        sessionData={makeImSession()}
        sessionTitle="研发群"
        onFeedback={onFeedback}
      />,
    );

    const btn = await screen.findByTestId("detail-set-home-channel-btn");
    fireEvent.click(btn);

    await waitFor(() => {
      expect(transport.putJSON).toHaveBeenCalledTimes(1);
    });
    const [url, body] = transport.putJSON.mock.calls[0]!;
    expect(String(url)).toContain("/api/messaging/home-channel?profile=research");
    expect(body).toEqual({
      platform: "feishu",
      chat_id: "oc_chat_1",
      thread_id: "omt_topic_2",
      name: "研发群",
    });
    expect("profile" in (body as Record<string, unknown>)).toBe(false);
    expect(onFeedback).toHaveBeenCalledWith(expect.objectContaining({ tone: "ok" }));
  });

  it("hides action cleanly on Remote read-only mode and degrades silently on cn.16 HTTP 404/405", async () => {
    // 1) Old Core cn.16 HTTP 404 -> renders nothing, zero errors
    transport.fetchJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));
    const onFeedback = vi.fn();
    const { unmount } = renderWithQuery(
      <DetailHomeChannelAction
        sessionId="im-sess-1"
        ownerProfile="default"
        sessionData={makeImSession({ profile: "default" })}
        sessionTitle="研发群"
        onFeedback={onFeedback}
      />,
    );
    await waitFor(() => expect(transport.fetchJSON).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("detail-set-home-channel-btn")).toBeNull();
    expect(screen.queryByTestId("detail-home-channel-badge")).toBeNull();
    expect(onFeedback).not.toHaveBeenCalled();
    unmount();

    // 2) Remote mode -> hides write button even when candidate is reachable
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote.example" });
    transport.fetchJSON.mockResolvedValueOnce({
      profile: "default",
      platforms: [
        {
          platform: "feishu",
          name: "飞书",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: {},
          candidates: [
            {
              chat_id: "oc_chat_1",
              thread_id: null,
              name: "研发群",
              chat_type: "group",
              session_id: "im-sess-1",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
          ],
        },
      ],
    });
    renderWithQuery(
      <DetailHomeChannelAction
        sessionId="im-sess-1"
        ownerProfile="default"
        sessionData={makeImSession({ profile: "default", thread_id: null })}
        sessionTitle="研发群"
      />,
    );
    await waitFor(() => expect(transport.fetchJSON).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("detail-set-home-channel-btn")).toBeNull();
  });

  it("aborts write cleanly via write fence when backend/profile switches mid-flight", async () => {
    transport.fetchJSON.mockResolvedValue({
      profile: "default",
      platforms: [
        {
          platform: "feishu",
          name: "飞书",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: {},
          candidates: [
            {
              chat_id: "oc_chat_1",
              thread_id: null,
              name: "研发群",
              chat_type: "group",
              session_id: "im-sess-1",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
          ],
        },
      ],
    });
    let resolvePut!: (v: unknown) => void;
    transport.putJSON.mockImplementation(
      () =>
        new Promise((res) => {
          resolvePut = res;
        }),
    );
    const onFeedback = vi.fn();

    renderWithQuery(
      <DetailHomeChannelAction
        sessionId="im-sess-1"
        ownerProfile="default"
        sessionData={makeImSession({ profile: "default", thread_id: null })}
        sessionTitle="研发群"
        onFeedback={onFeedback}
      />,
    );

    const btn = await screen.findByTestId("detail-set-home-channel-btn");
    fireEvent.click(btn);
    await waitFor(() => expect(transport.putJSON).toHaveBeenCalledTimes(1));

    // Simulate backend switch mid-flight before PUT resolves -> fence aborts feedback cleanly!
    setRuntime({ apiBaseUrl: "http://127.0.0.1:9999" });
    resolvePut({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: { chat_id: "oc_chat_1", thread_id: null, name: "研发群", source: "explicit" },
      reachability: { cron: true, send_message: true, notices: true },
      reasons: {},
      hot_served: true,
      live: { applied: true },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(onFeedback).not.toHaveBeenCalled();
  });

  it("Minor #1 & #2: excludes non-messaging Core surfaces and sanitizes/omits invalid HomeSelection names", async () => {
    for (const surface of ["acp", "tool", "oneshot", "relay", "subagent"]) {
      expect(normalizeHomeChannelPlatform(surface)).toBeNull();
    }

    // Rendering an acp session MUST NOT issue any /api/messaging/channels GET requests
    renderWithQuery(
      <DetailHomeChannelAction
        sessionId="acp-sess-1"
        ownerProfile="default"
        sessionData={makeImSession({ id: "acp-sess-1", source: "acp" })}
        sessionTitle="ACP 任务"
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(transport.fetchJSON).not.toHaveBeenCalled();

    // Direct chat target with `${ENV}` template syntax or newlines/control chars or >256 chars:
    // `${...}` MUST be omitted so Core never returns HTTP 422!
    transport.fetchJSON.mockResolvedValue({
      profile: "default",
      platforms: [
        {
          platform: "feishu",
          name: "飞书",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: {},
          candidates: [],
        },
      ],
    });
    transport.putJSON.mockResolvedValue({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: { chat_id: "oc_chat_1", thread_id: null, name: "oc_chat_1", source: "explicit" },
      reachability: { cron: true, send_message: true, notices: true },
      reasons: {},
      hot_served: true,
      live: { applied: true },
    });

    renderWithQuery(
      <DetailHomeChannelAction
        sessionId="im-tpl-1"
        ownerProfile="default"
        sessionData={makeImSession({
          id: "im-tpl-1",
          chat_id: "oc_chat_1",
          thread_id: null,
          display_name: "危险标题 ${SECRET_TOKEN}\n第二行",
        })}
        sessionTitle="危险标题 ${SECRET_TOKEN}"
      />,
    );

    const btn = await screen.findByTestId("detail-set-home-channel-btn");
    fireEvent.click(btn);
    await waitFor(() => expect(transport.putJSON).toHaveBeenCalledTimes(1));
    const putBody = transport.putJSON.mock.calls[0]?.[1] as Record<string, unknown>;
    expect("name" in putBody).toBe(false);
  });

  it("Minor #3: handleSetHome captures updated sessionKey after switching sessionId", async () => {
    transport.fetchJSON.mockResolvedValue({
      profile: "default",
      platforms: [
        {
          platform: "feishu",
          name: "飞书",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: {},
          candidates: [
            {
              chat_id: "oc_chat_1",
              thread_id: null,
              name: "研发群",
              chat_type: "group",
              session_id: "im-sess-1",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
            {
              chat_id: "oc_chat_2",
              thread_id: null,
              name: "产品群",
              chat_type: "group",
              session_id: "im-sess-2",
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
            },
          ],
        },
      ],
    });
    transport.putJSON.mockResolvedValue({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: { chat_id: "oc_chat_2", thread_id: null, name: "产品群", source: "explicit" },
      reachability: { cron: true, send_message: true, notices: true },
      reasons: {},
      hot_served: true,
      live: { applied: true },
    });
    const onFeedback = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <DetailHomeChannelAction
          sessionId="im-sess-1"
          ownerProfile="default"
          sessionData={makeImSession({ id: "im-sess-1", chat_id: "oc_chat_1", thread_id: null })}
          sessionTitle="研发群"
          onFeedback={onFeedback}
        />
      </QueryClientProvider>,
    );
    await screen.findByTestId("detail-set-home-channel-btn");

    rerender(
      <QueryClientProvider client={qc}>
        <DetailHomeChannelAction
          sessionId="im-sess-2"
          ownerProfile="default"
          sessionData={makeImSession({ id: "im-sess-2", chat_id: "oc_chat_2", thread_id: null })}
          sessionTitle="产品群"
          onFeedback={onFeedback}
        />
      </QueryClientProvider>,
    );
    const btn2 = await screen.findByTestId("detail-set-home-channel-btn");
    fireEvent.click(btn2);
    await waitFor(() => expect(onFeedback).toHaveBeenCalledTimes(1));
  });
});
