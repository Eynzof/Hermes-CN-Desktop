// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { pendingMemoryDialogAtom } from "@/stores/pending-memory";
import {
  __resetNotificationControlsForTests,
  setNotificationDndPreset,
  setNotificationPrivacyMode,
} from "@/lib/notification-dnd";
import { parseAnnouncementsFeed } from "@/lib/announcements-feed";
import {
  __resetRemoteConfigClientForTests,
  clearRemoteConfigLkgCache,
  getRemoteConfigState,
  setRemoteConfigState,
} from "@/lib/remote-config";
import { AdvancedRoute } from "@/routes/advanced";
import { NotificationInboxHost } from "./notification-inbox-host";
import { notificationInboxOpenAtom, notificationInboxTabAtom } from "./notifications-inbox-state";

const mockMarkSessionRead = vi.fn().mockResolvedValue(undefined);
const mockFetchExternalProbe = vi.fn();

let mockSessions: SessionSummary[] = [];
let mockPendingMemoryCount = 0;

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({ data: { sessions: mockSessions, total: mockSessions.length, limit: 50, offset: 0 } }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { supported: true, pendingCount: mockPendingMemoryCount } }),
}));

vi.mock("@/hooks/use-cron-results", () => ({
  useUnseenCronJobs: () => ({ unseen: [], markSeen: vi.fn() }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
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
    fetchExternalJSON: vi.fn().mockRejectedValue(new Error("offline")),
  };
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

function renderHost(store: ReturnType<typeof createStore>, initialRoute = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialRoute]}>
          <LocationProbe />
          <NotificationInboxHost initialDelayMs={0} />
          <Routes>
            <Route path="/" element={<div>HOME</div>} />
            <Route path="/tasks/:taskId" element={<div>TASK_PAGE</div>} />
            <Route path="/updates" element={<div>UPDATES_PAGE</div>} />
            <Route path="/notifications" element={<AdvancedRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  clearRemoteConfigLkgCache();
  __resetRemoteConfigClientForTests();
  __resetNotificationControlsForTests();
  mockSessions = [];
  mockPendingMemoryCount = 0;
  mockMarkSessionRead.mockClear();
  mockFetchExternalProbe.mockReset();
  mockFetchExternalProbe.mockResolvedValue({
    status: 200,
    headers: { ETag: '"empty-0"' },
    body: JSON.stringify({ schemaVersion: 1, items: [] }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  __resetRemoteConfigClientForTests();
  clearRemoteConfigLkgCache();
  localStorage.clear();
});

describe("Unified Notification Center & Monoid 1.13 UX", () => {
  it.each(["MacIntel", "Win32", "Linux"] as const)("opens with platform Shift+A only on %s and closes with Escape", (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const store = createStore();
    renderHost(store);

    expect(screen.queryByTestId("notification-inbox-drawer")).toBeNull();

    const mod = platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true };
    expect(fireEvent.keyDown(window, { key: "I", ...mod, shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "A", ...mod, shiftKey: true })).toBe(false);
    expect(screen.getByTestId("notification-inbox-drawer")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("notification-inbox-drawer")).toBeNull();
  });

  it("keeps Section A urgent blockers intact when clicking 全部已读 and jumps directly on click", () => {
    const store = createStore();
    store.set(notificationInboxOpenAtom, true);
    store.set(chatRuntimeBySessionAtom, {
      "sess-urgent-1": {
        ...createEmptyChatRuntime(),
        ownerProfile: "default",
        statusMessage: "请求执行：rm -rf ./dist",
        pendingApprovals: [
          {
            requestId: "apr-1",
            sessionId: "sess-urgent-1",
            command: "rm -rf ./dist",
            reason: "删除构建目录",
          },
        ],
      },
    });
    mockPendingMemoryCount = 2;
    mockSessions = [
      {
        id: "sess-urgent-1",
        profile: "default",
        source: "desktop",
        user_id: null,
        model: "gpt",
        title: "部署脚本排查",
        started_at: 1700000100,
        ended_at: null,
        message_count: 2,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
      },
      {
        id: "sess-recent-err",
        profile: "default",
        source: "desktop",
        user_id: null,
        model: "gpt",
        title: "失败导出任务",
        started_at: 1700000050,
        ended_at: 1700000080,
        end_reason: "error",
        message_count: 1,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
      },
    ];

    renderHost(store);

    expect(screen.getByTestId("inbox-urgent-section").textContent).toContain("部署脚本排查");
    expect(screen.getByTestId("inbox-urgent-section").textContent).toContain("待审记忆变更");
    expect(screen.getByTestId("inbox-recent-section").textContent).toContain("失败导出任务");

    // Mark all recent read MUST clear recent section while preserving Section A urgent blockers
    fireEvent.click(screen.getByTestId("inbox-mark-all-recent-read"));
    expect(screen.queryByText("失败导出任务")).toBeNull();
    expect(screen.getByTestId("inbox-urgent-section").textContent).toContain("部署脚本排查");
    expect(screen.getByTestId("inbox-urgent-section").textContent).toContain("待审记忆变更");

    // Clicking pending memory opens PendingMemoryDialogHost in place
    fireEvent.click(screen.getByText("待审记忆变更"));
    expect(store.get(pendingMemoryDialogAtom).open).toBe(true);

    // Re-open drawer and click pending approval -> jumps to /tasks/sess-urgent-1
    act(() => {
      store.set(notificationInboxOpenAtom, true);
    });
    fireEvent.click(screen.getByText("部署脚本排查"));
    expect(screen.getByTestId("location-probe").textContent).toBe("/tasks/sess-urgent-1");
    expect(store.get(notificationInboxOpenAtom)).toBe(false);
  });

  it("renders critical top safety banner with 1-click jump & dismiss, and renders sanitized Tab 2 announcements", async () => {
    const store = createStore();
    const feed = parseAnnouncementsFeed({
      schemaVersion: 1,
      updatedAt: "2026-12-30T00:00:00Z",
      items: [
        {
          id: "crit-hotfix-109",
          revision: 1,
          severity: "critical",
          category: "security",
          pinned: true,
          title: "紧急修复：升级至 v1.0.9",
          summary: "修复多档案切换时的配置覆盖风险。",
          highlights: ["内核升级至 `1.0.3-cn.17`"],
          action: { type: "route", label: "立即更新", target: "/updates" },
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-02-01T00:00:00Z",
        },
        {
          id: "release-brief-109",
          revision: 1,
          severity: "info",
          category: "release",
          title: "v1.0.9 版本简报 <script>alert(1)</script>",
          summary: "新增统一通知中心与免打扰隐私保护。",
          highlights: ["支持条件缓存 `If-None-Match`"],
          action: { type: "external", label: "非法外链", target: "javascript:alert(1)" },
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-02-01T00:00:00Z",
        },
      ],
    })!;
    setRemoteConfigState({
      ...getRemoteConfigState(),
      announcementsLoaded: true,
      announcementsVerified: true,
      announcements: feed,
    });

    renderHost(store);

    const banner = await screen.findByTestId("critical-announcement-banner");
    expect(banner.textContent).toContain("紧急修复：升级至 v1.0.9");

    // 1-click jump to /updates (also marks critical announcement read)
    fireEvent.click(screen.getByRole("button", { name: "立即更新" }));
    expect(screen.getByTestId("location-probe").textContent).toBe("/updates");

    // Dismiss critical banner
    fireEvent.click(screen.getByTestId("critical-banner-dismiss"));
    expect(screen.queryByTestId("critical-announcement-banner")).toBeNull();

    // Open Tab 2: unread announcement renders sanitized title/inline-code & strips javascript: action
    act(() => {
      store.set(notificationInboxTabAtom, "announcements");
      store.set(notificationInboxOpenAtom, true);
    });
    const drawer = screen.getByTestId("notification-inbox-drawer");
    expect(drawer.textContent).toContain("If-None-Match");
    expect(drawer.textContent).not.toContain("<script>");
    expect(screen.queryByRole("button", { name: "非法外链" })).toBeNull();

    // Expand read announcements collapsible to review critical highlight
    fireEvent.click(screen.getByRole("button", { name: "已读公告 (1)" }));
    expect(drawer.textContent).toContain("1.0.3-cn.17");
  });

  it("applies DND countdown badge and screen-share privacy redaction inside the Drawer", () => {
    const store = createStore();
    setNotificationDndPreset("30m");
    setNotificationPrivacyMode(true);
    store.set(notificationInboxOpenAtom, true);
    store.set(chatRuntimeBySessionAtom, {
      "sess-secret-proj": {
        ...createEmptyChatRuntime(),
        ownerProfile: "default",
        statusMessage: "psql -c 'DROP TABLE payroll'",
        pendingApprovals: [
          {
            requestId: "apr-secret",
            sessionId: "sess-secret-proj",
            command: "psql -c 'DROP TABLE payroll'",
            reason: "薪资库操作",
          },
        ],
      },
    });
    mockSessions = [
      {
        id: "sess-secret-proj",
        profile: "default",
        source: "desktop",
        user_id: null,
        model: "gpt",
        title: "机密薪资库核对",
        started_at: 1700000100,
        ended_at: null,
        message_count: 2,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
      },
    ];

    renderHost(store);

    const drawer = screen.getByTestId("notification-inbox-drawer");
    expect(screen.getByTestId("drawer-dnd-badge").textContent).toContain("免打扰中");
    expect(drawer.textContent).toContain("有待处理操作");
    expect(drawer.textContent).not.toContain("机密薪资库核对");
    expect(drawer.textContent).not.toContain("DROP TABLE payroll");

    // Clear DND directly from drawer header
    fireEvent.click(screen.getByTestId("drawer-dnd-clear"));
    expect(screen.queryByTestId("drawer-dnd-badge")).toBeNull();
  });

  it("renders Monoid 1.13 DND, privacy redaction, live preview card, and card-wrapped NotificationSection on /notifications", async () => {
    const store = createStore();
    renderHost(store, "/notifications");

    expect(screen.getByRole("heading", { name: "通知" })).toBeTruthy();
    expect(screen.getByTestId("notification-base-settings-card")).toBeTruthy();
    const previewCard = screen.getByTestId("notification-live-preview-card");
    expect(previewCard.textContent).toContain("部署脚本排查");

    // Activate 1h DND -> countdown badge appears and preview card reflects DND state
    fireEvent.click(screen.getByRole("button", { name: "1 小时" }));
    expect(screen.getByTestId("settings-dnd-countdown").textContent).toContain("免打扰中");
    expect(previewCard.textContent).toContain("免打扰中");

    // Clear DND
    fireEvent.click(screen.getByRole("button", { name: "立即解除" }));
    expect(screen.queryByTestId("settings-dnd-countdown")).toBeNull();

    // Toggle screen-share privacy mode -> live preview immediately redacts title & body
    fireEvent.click(screen.getByTestId("privacy-mode-on"));
    await waitFor(() => {
      expect(previewCard.textContent).toContain("有待处理操作");
      expect(previewCard.textContent).not.toContain("部署脚本排查");
    });

    // P0-2: no placebo urgent-slot toggle rendered in settings
    expect(screen.queryByTestId("urgent-slot-on")).toBeNull();
    expect(screen.queryByTestId("urgent-slot-off")).toBeNull();
  });

  it("redacts CriticalAnnouncementBanner under screen-share privacy mode (P0-2)", async () => {
    const store = createStore();
    setNotificationPrivacyMode(true);
    const feed = parseAnnouncementsFeed({
      schemaVersion: 1,
      items: [
        {
          id: "crit-secret-banner",
          revision: 1,
          severity: "critical",
          category: "security",
          title: "高危内部修复详情",
          summary: "具体漏洞触发路径说明",
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-02-01T00:00:00Z",
        },
      ],
    })!;
    setRemoteConfigState({
      ...getRemoteConfigState(),
      announcementsLoaded: true,
      announcementsVerified: true,
      announcements: feed,
    });

    renderHost(store);
    const banner = await screen.findByTestId("critical-announcement-banner");
    expect(banner.textContent).toContain("有待处理操作");
    expect(banner.textContent).not.toContain("高危内部修复详情");
    expect(banner.textContent).not.toContain("具体漏洞触发路径说明");
  });

  it("isolates Cmd/Ctrl+Shift+A from editable inputs, isolates Esc from higher-layer dialogs (P1-4), and restores focus on close (P2-6)", () => {
    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderTree = (showForeignModal: boolean) => (
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/"]}>
            <button type="button" data-testid="opener-btn">打开</button>
            <input data-testid="editor-input" />
            {showForeignModal && <div role="dialog" data-testid="foreign-modal" />}
            <NotificationInboxHost initialDelayMs={0} />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>
    );

    const { rerender } = render(renderTree(true));

    // 1. Cmd+Shift+A inside an <input> must NOT open drawer
    const input = screen.getByTestId("editor-input");
    input.focus();
    fireEvent.keyDown(input, { key: "A", ctrlKey: true, shiftKey: true });
    expect(screen.queryByTestId("notification-inbox-drawer")).toBeNull();

    // 2. Cmd+Shift+A while another modal dialog is open must NOT open drawer
    const openerBtn = screen.getByTestId("opener-btn");
    openerBtn.focus();
    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    expect(screen.queryByTestId("notification-inbox-drawer")).toBeNull();

    // 3. When drawer IS open AND a higher-layer dialog is open, Esc must NOT close drawer
    act(() => {
      store.set(notificationInboxOpenAtom, true);
    });
    expect(screen.getByTestId("notification-inbox-drawer")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId("notification-inbox-drawer"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("notification-inbox-drawer")).toBeTruthy();

    // 4. Once foreign dialog is gone, Esc closes drawer and restores focus to previous button (P2-6)
    rerender(renderTree(false));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("notification-inbox-drawer")).toBeNull();
    expect(document.activeElement).toBe(openerBtn);
  });

  it("auto-selects 系统公告 tab when opening drawer with unread critical announcement and empty inbox (P1-6), and blocks inner button Enter bubbling (P2-1)", async () => {
    const { toggleNotificationInboxAtom } = await import("./notifications-inbox-state");
    const store = createStore();
    const feed = parseAnnouncementsFeed({
      schemaVersion: 1,
      items: [
        {
          id: "crit-only-1",
          revision: 1,
          severity: "critical",
          category: "bugfix",
          title: "仅有一条紧急公告",
          summary: "收件箱为空时点开应直接进系统公告",
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-02-01T00:00:00Z",
        },
      ],
    })!;
    setRemoteConfigState({
      ...getRemoteConfigState(),
      announcementsLoaded: true,
      announcementsVerified: true,
      announcements: feed,
    });

    renderHost(store);
    await screen.findByTestId("critical-announcement-banner");

    act(() => {
      store.set(toggleNotificationInboxAtom);
    });
    expect(store.get(notificationInboxOpenAtom)).toBe(true);
    expect(store.get(notificationInboxTabAtom)).toBe("announcements");

    // P2-1: Enter on inner 忽略 button inside recentCard must NOT bubble & navigate to task
    cleanup();
    const store2 = createStore();
    store2.set(notificationInboxOpenAtom, true);
    store2.set(notificationInboxTabAtom, "inbox");
    mockSessions = [
      {
        id: "sess-err-kbd",
        profile: "default",
        source: "desktop",
        user_id: null,
        model: "gpt",
        title: "键盘冒泡测试",
        started_at: 1700000050,
        ended_at: 1700000080,
        end_reason: "error",
        message_count: 1,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
      },
    ];
    renderHost(store2, "/");
    const ignoreBtn = screen.getByRole("button", { name: "忽略" });
    fireEvent.keyDown(ignoreBtn, { key: "Enter" });
    expect(screen.getByTestId("location-probe").textContent).toBe("/");
  });
});
