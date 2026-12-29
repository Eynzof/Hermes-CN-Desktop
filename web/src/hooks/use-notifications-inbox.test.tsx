// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CronJob, SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { gatewayActiveSessionsAtom } from "@/stores/gateway-active-sessions";
import { groupRoomsSnapshotAtom, groupRoomSummariesAtom } from "@/stores/group-chat-ui";
import { scopedSessionKey } from "@/lib/session-key";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  clearRemoteConfigLkgCache,
  getRemoteConfigState,
  setRemoteConfigState,
} from "@/lib/remote-config";
import { useNotificationsInbox } from "./use-notifications-inbox";

const mockMarkSessionRead = vi.fn().mockResolvedValue(undefined);
const mockMarkCronSeen = vi.fn();
const mockFetchExternalProbe = vi.fn();

let mockSessions: SessionSummary[] = [];
let mockUnseenCronJobs: CronJob[] = [];
let mockPendingMemoryCount = 0;

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({ data: { sessions: mockSessions, total: mockSessions.length, limit: 50, offset: 0 } }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { supported: true, pendingCount: mockPendingMemoryCount } }),
}));

vi.mock("@/hooks/use-cron-results", () => ({
  useUnseenCronJobs: () => ({
    unseen: mockUnseenCronJobs,
    markSeen: mockMarkCronSeen,
  }),
}));

vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({
    data: {
      mode: "managed",
      platform: "darwin",
      arch: "arm64",
      current: { kernelVersion: "1.0.3-cn.15", runtimeVersion: "1.0.3-cn.15" },
    },
  }),
}));

vi.mock("@/lib/session-unread", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-unread")>();
  return {
    ...actual,
    markSessionRead: (...args: unknown[]) => mockMarkSessionRead(...args),
  };
});

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchExternalProbe: (...args: unknown[]) => mockFetchExternalProbe(...args),
  };
});

function createWrapper(store: ReturnType<typeof createStore>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </JotaiProvider>
    );
  };
}

beforeEach(() => {
  localStorage.clear();
  clearRemoteConfigLkgCache();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  mockSessions = [];
  mockUnseenCronJobs = [];
  mockPendingMemoryCount = 0;
  mockMarkSessionRead.mockClear();
  mockMarkCronSeen.mockClear();
  mockFetchExternalProbe.mockReset();
  mockFetchExternalProbe.mockResolvedValue({
    status: 200,
    headers: { ETag: '"empty-1"' },
    body: JSON.stringify({ schemaVersion: 1, items: [] }),
  });
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  clearRemoteConfigLkgCache();
  localStorage.clear();
});

describe("useNotificationsInbox", () => {
  it("aggregates Section A urgent blockers separately from Section B recent items, and markAllRecentRead NEVER clears urgent blockers", async () => {
    const store = createStore();

    // Runtime with pending approval, clarification, and secret prompt across sessions
    const approvalRt = {
      ...createEmptyChatRuntime(),
      ownerProfile: "default",
      statusMessage: "请求执行 rm -rf ./dist",
      pendingApprovals: [
        {
          requestId: "req-1",
          sessionId: "sess-approval",
          command: "rm -rf ./dist",
          reason: "清理构建产物",
        },
      ],
    };
    const clarifyRt = {
      ...createEmptyChatRuntime(),
      ownerProfile: "work",
      pendingClarifications: [
        {
          requestId: "clar-1",
          sessionId: "sess-clarify",
          question: "请选择回调模式",
          choices: ["Webhook", "长连接"],
          multiSelect: false,
        },
      ],
    };
    const secretRt = {
      ...createEmptyChatRuntime(),
      ownerProfile: "default",
      pendingSecrets: [
        {
          requestId: "sec-1",
          sessionId: "sess-secret",
          kind: "sudo" as const,
          prompt: "需要输入 sudo 密码",
        },
      ],
    };

    store.set(chatRuntimeBySessionAtom, {
      "sess-approval": approvalRt,
      "sess-clarify": clarifyRt,
      "sess-secret": secretRt,
    });

    // Remote waiting session
    store.set(gatewayActiveSessionsAtom, {
      [scopedSessionKey({ id: "sess-remote-wait", profile: "default" })]: "needs_human",
    });

    // Blocked group room
    store.set(groupRoomsSnapshotAtom, [
      {
        room_id: "room-1",
        name: "架构评审群",
        members: [],
        revision: 1,
        created_at: 1000,
        updated_at: 2000,
      },
    ]);
    store.set(groupRoomSummariesAtom, {
      "room-1": {
        roomId: "room-1",
        working: false,
        blocked: true,
        pendingCount: 1,
        pendingMemberName: "架构师",
        updatedAt: Date.now(),
      },
    });

    mockPendingMemoryCount = 2;

    // Section B: unread finished chat + failed session + unseen cron
    mockSessions = [
      {
        id: "sess-approval",
        profile: "default",
        source: "desktop",
        user_id: null,
        model: "gpt",
        title: "部署脚本排查",
        started_at: 1700000100,
        ended_at: null,
        message_count: 3,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
      },
      {
        id: "sess-unread-im",
        profile: "default",
        source: "feishu",
        user_id: null,
        model: "gpt",
        title: "客户周报汇总",
        preview: "已完成整理 14 条交付项",
        started_at: 1700000200,
        ended_at: 1700000250,
        last_active: 1700000250,
        unread: true,
        message_count: 6,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
      },
      {
        id: "sess-error-1",
        profile: "default",
        source: "desktop",
        user_id: null,
        model: "gpt",
        title: "数据导出任务",
        started_at: 1700000050,
        ended_at: 1700000090,
        end_reason: "error",
        message_count: 2,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
      },
    ];

    mockUnseenCronJobs = [
      {
        id: "cron-daily",
        name: "每日竞品日报",
        schedule: { kind: "cron", expr: "0 9 * * *" },
        enabled: true,
        deliver: "local",
        last_run_at: "2026-12-30T01:00:00Z",
        last_status: "ok",
      } as CronJob,
    ];

    const { result } = renderHook(() => useNotificationsInbox({ initialDelayMs: 0 }), {
      wrapper: createWrapper(store),
    });

    // Section A should hold all 6 urgent blockers
    expect(result.current.urgentItems.map((i) => i.kind)).toEqual(
      expect.arrayContaining(["approval", "secret", "clarify", "memory", "group", "remote_waiting"]),
    );
    expect(result.current.urgentItems).toHaveLength(6);

    // Section B should hold unread chat, cron output, and error session
    expect(result.current.recentItems.map((i) => i.kind)).toEqual(
      expect.arrayContaining(["unread_chat", "cron", "error"]),
    );
    expect(result.current.recentItems).toHaveLength(3);
    expect(result.current.badge.badgeMode).toBe("urgent");
    expect(result.current.badge.urgentCount).toBe(6);

    // CRITICAL INVARIANT: markAllRecentRead clears Section B only; Section A stays 100% intact!
    act(() => {
      result.current.markAllRecentRead();
    });

    expect(mockMarkSessionRead).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "sess-unread-im", profile: "default" }),
    );
    expect(mockMarkCronSeen).toHaveBeenCalledWith(mockUnseenCronJobs);
    // Error session is immediately dismissed locally
    expect(result.current.recentItems.some((i) => i.id === "error:default:sess-error-1")).toBe(false);
    // All 6 urgent blockers MUST remain completely untouched!
    expect(result.current.urgentItems).toHaveLength(6);
  });

  it("fetches official announcements conditionally via explicit override URL in legacy mode (no remote-config manifest) and exposes active critical banner until dismissed", async () => {
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: true,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });
    const store = createStore();
    mockFetchExternalProbe.mockResolvedValueOnce({
      status: 200,
      headers: { ETag: '"crit-1"' },
      body: JSON.stringify({
        schemaVersion: 1,
        updatedAt: "2026-12-30T00:00:00Z",
        items: [
          {
            id: "crit-2026-12-30",
            revision: 1,
            severity: "critical",
            category: "security",
            pinned: true,
            title: "紧急安全补丁提醒",
            summary: "请尽快升级至最新桌面端版本。",
            action: { type: "route", label: "前往更新", target: "/updates" },
            publishedAt: "2026-12-30T00:00:00Z",
            expiresAt: "2027-01-30T00:00:00Z",
          },
        ],
      }),
    });

    const { result } = renderHook(
      () =>
        useNotificationsInbox({
          initialDelayMs: 0,
          announcementsUrl: "https://desktop.hermesagent.org.cn/announcements.json",
        }),
      {
        wrapper: createWrapper(store),
      },
    );

    await waitFor(() => {
      expect(result.current.announcements).toHaveLength(1);
    });

    expect(result.current.activeCriticalBanner?.id).toBe("crit-2026-12-30");
    expect(result.current.badge.badgeMode).toBe("urgent");
    expect(result.current.badge.urgentCount).toBe(1);

    act(() => {
      result.current.dismissActiveCriticalBanner();
    });
    expect(result.current.activeCriticalBanner).toBeNull();

    act(() => {
      result.current.markAllAnnouncementsRead();
    });
    expect(result.current.unreadAnnouncements).toHaveLength(0);
    expect(result.current.readAnnouncements).toHaveLength(1);
    expect(result.current.badge.badgeMode).toBe("none");
  });

  it("feeds H244 from unified remote-config store, gates critical banner on Ed25519 verification, and disables announcements on Enterprise/Pure builds", () => {
    const store = createStore();
    const critItem = {
      id: "crit-unified-2026",
      revision: 1,
      severity: "critical" as const,
      category: "security" as const,
      pinned: true,
      title: "统一引擎紧急告警",
      summary: "仅在验签通过后允许升级为顶栏横幅。",
      publishedAt: "2026-12-30T00:00:00Z",
      expiresAt: "2027-01-30T00:00:00Z",
    };

    // 1. Unverified unified announcements -> item visible in Tab 2, but critical banner stays GATED OFF!
    setRemoteConfigState({
      ...getRemoteConfigState(),
      announcementsLoaded: true,
      announcementsVerified: false,
      announcements: { schemaVersion: 1, items: [critItem] },
    });

    const { result, rerender } = renderHook(() => useNotificationsInbox(), {
      wrapper: createWrapper(store),
    });

    expect(result.current.announcements).toHaveLength(1);
    expect(result.current.activeCriticalBanner).toBeNull();
    expect(mockFetchExternalProbe).not.toHaveBeenCalled();

    // 2. Verified unified announcements -> critical banner escalates cleanly!
    act(() => {
      setRemoteConfigState({
        ...getRemoteConfigState(),
        announcementsLoaded: true,
        announcementsVerified: true,
        announcements: { schemaVersion: 1, items: [critItem] },
      });
    });
    rerender();
    expect(result.current.activeCriticalBanner?.id).toBe("crit-unified-2026");

    // 3. Enterprise / Pure build -> zero community announcements and zero fetches!
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });
    const enterpriseHook = renderHook(() => useNotificationsInbox({ initialDelayMs: 0 }), {
      wrapper: createWrapper(createStore()),
    });
    expect(enterpriseHook.result.current.announcements).toHaveLength(0);
    expect(enterpriseHook.result.current.activeCriticalBanner).toBeNull();
    expect(mockFetchExternalProbe).not.toHaveBeenCalled();
  });

  it("blocks unsigned critical banner escalation on legacy announcementsUrl override when remote-config verification is enabled (P2-11)", async () => {
    const store = createStore();
    mockFetchExternalProbe.mockResolvedValueOnce({
      status: 200,
      headers: { ETag: '"unsigned-crit-1"' },
      body: JSON.stringify({
        schemaVersion: 1,
        updatedAt: "2026-12-30T00:00:00Z",
        items: [
          {
            id: "crit-unsigned-legacy-2026",
            revision: 1,
            severity: "critical",
            category: "security",
            pinned: true,
            title: "未验签的旧通道紧急公告",
            summary: "启用统一远程配置验签后不得绕过验签弹出紧急顶栏。",
            publishedAt: "2026-12-30T00:00:00Z",
            expiresAt: "2027-01-30T00:00:00Z",
          },
        ],
      }),
    });

    const { result } = renderHook(
      () =>
        useNotificationsInbox({
          initialDelayMs: 0,
          announcementsUrl: "https://desktop.hermesagent.org.cn/announcements.json",
        }),
      {
        wrapper: createWrapper(store),
      },
    );

    await waitFor(() => {
      expect(result.current.announcements).toHaveLength(1);
    });
    // Announcement stays visible in Tab 2, but critical top banner MUST stay suppressed!
    expect(result.current.activeCriticalBanner).toBeNull();
    expect(result.current.badge.urgentCount).toBe(0);
  });

  it("preserves cross-profile ?profile=default via sessionRoute, resolves ownerProfile fallback, filters foreign connection keys, and separates inboxItemCount (P1-5, P1-6, P2-5)", async () => {
    const { activeProfileAtom } = await import("@/stores/ui");
    const { rememberSessionProfile, __resetSessionProfilesForTests } = await import("@/lib/session-profile");
    const { getDefaultStore } = await import("jotai");
    __resetSessionProfilesForTests();

    const store = createStore();
    // Simulate switched active profile = "work"
    getDefaultStore().set(activeProfileAtom, "work");
    store.set(activeProfileAtom, "work");
    rememberSessionProfile("sess-from-default", "default");

    // Runtime omits ownerProfile -> must recover "default" from session-profile registry, not active "work"!
    store.set(chatRuntimeBySessionAtom, {
      "sess-from-default": {
        ...createEmptyChatRuntime(),
        pendingApprovals: [
          {
            requestId: "req-xprof",
            sessionId: "sess-from-default",
            command: "ls -la",
            reason: "跨档案审批",
          },
        ],
      },
    });

    // Foreign connection scope remote session must be ignored (P2-5)
    store.set(gatewayActiveSessionsAtom, {
      [scopedSessionKey({ id: "sess-foreign", profile: "default", connection: "other-host\0other" })]: "needs_human",
    });

    const { result } = renderHook(() => useNotificationsInbox({ initialDelayMs: 0 }), {
      wrapper: createWrapper(store),
    });

    expect(result.current.urgentItems).toHaveLength(1);
    const urgent = result.current.urgentItems[0]!;
    expect(urgent.profile).toBe("default");
    // Because launch/active profile is "work", canonical sessionRoute MUST include ?profile=default!
    expect(urgent.route).toBe("/tasks/sess-from-default?profile=default");
    expect(result.current.badge.inboxItemCount).toBe(1);

    getDefaultStore().set(activeProfileAtom, "default");
    __resetSessionProfilesForTests();
  });
});
