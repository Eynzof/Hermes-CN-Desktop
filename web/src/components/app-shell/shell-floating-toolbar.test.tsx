// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetNotificationControlsForTests,
  clearNotificationDnd,
  setNotificationDndPreset,
} from "@/lib/notification-dnd";
import {
  EMPTY_INBOX_BADGE,
  notificationInboxBadgeAtom,
  notificationInboxOpenAtom,
} from "@/components/notifications/notifications-inbox-state";
import { ShellToolbarSlotProvider } from "./shell-toolbar-slot-context";
import { sidebarCollapsedAtom } from "@/stores/sidebar-collapse";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { WorkbenchChatsToolbar } from "./workbench-chats-toolbar";
import { ShellFloatingToolbar } from "./shell-floating-toolbar";

vi.mock("@hermes/shared-ui", async () => {
  const actual = await vi.importActual<typeof import("@hermes/shared-ui")>("@hermes/shared-ui");
  return {
    ...actual,
    useTheme: () => ({
      config: { theme: "light-modern" },
      update: vi.fn(),
    }),
  };
});

vi.mock("@/components/command-palette", () => ({
  useCommandPalette: () => ({ openCommandPalette: vi.fn() }),
}));

vi.mock("@/components/sidebar/profile-selector", () => ({
  ProfileSelector: () => <button type="button">默认档案</button>,
}));

vi.mock("./help-menu", () => ({
  HelpMenu: ({ triggerClassName }: { triggerClassName?: string }) => (
    <button type="button" className={triggerClassName} aria-label="帮助">
      ?
    </button>
  ),
}));

beforeEach(() => {
  localStorage.clear();
  __resetNotificationControlsForTests();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __resetUiStoreForTests();
  clearNotificationDnd();
  localStorage.clear();
});

describe("ShellFloatingToolbar notification bell trigger (Monoid 1.11)", () => {
  it("renders floating bell trigger without nested title collisions and toggles inbox drawer", () => {
    const store = createStore();
    store.set(notificationInboxBadgeAtom, EMPTY_INBOX_BADGE);

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ShellToolbarSlotProvider>
            <ShellFloatingToolbar />
          </ShellToolbarSlotProvider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const bell = screen.getByTestId("floating-notifications-trigger");
    expect(bell.getAttribute("aria-label")).toContain("通知中心");
    expect(bell.querySelectorAll("[title]")).toHaveLength(0);
    expect(bell.getAttribute("data-badge-mode")).toBe("none");

    fireEvent.click(bell);
    expect(store.get(notificationInboxOpenAtom)).toBe(true);
    // Avoid native title tooltip collision while drawer is open
    expect(bell.getAttribute("title")).toBeNull();
  });

  it("shows urgent count badge with subtle pulse, caps at 99+, and suppresses pulse during DND", () => {
    const store = createStore();
    store.set(notificationInboxBadgeAtom, {
      urgentCount: 120,
      recentUnreadCount: 2,
      inboxItemCount: 122,
      announcementUnreadCount: 0,
      badgeMode: "urgent",
      hasCriticalBanner: false,
    });

    const { rerender } = render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ShellToolbarSlotProvider>
            <ShellFloatingToolbar />
          </ShellToolbarSlotProvider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const bell = screen.getByTestId("floating-notifications-trigger");
    expect(bell.getAttribute("data-badge-mode")).toBe("urgent");
    expect(bell.getAttribute("data-urgent-pulse")).toBe("true");
    expect(screen.getByTestId("floating-notifications-badge").textContent).toBe("99+");

    setNotificationDndPreset("30m");
    rerender(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ShellToolbarSlotProvider>
            <ShellFloatingToolbar />
          </ShellToolbarSlotProvider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    expect(bell.getAttribute("data-dnd")).toBe("true");
    expect(bell.getAttribute("data-urgent-pulse")).toBe("false");
  });

  it("renders low-noise unread dot when urgentCount is 0 and recentUnreadCount > 0", () => {
    const store = createStore();
    store.set(notificationInboxBadgeAtom, {
      urgentCount: 0,
      recentUnreadCount: 3,
      inboxItemCount: 3,
      announcementUnreadCount: 0,
      badgeMode: "dot",
      hasCriticalBanner: false,
    });

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ShellToolbarSlotProvider>
            <ShellFloatingToolbar />
          </ShellToolbarSlotProvider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const bell = screen.getByTestId("floating-notifications-trigger");
    expect(bell.getAttribute("data-badge-mode")).toBe("dot");
    expect(screen.getByTestId("floating-notifications-dot")).toBeTruthy();
    expect(screen.queryByTestId("floating-notifications-badge")).toBeNull();
    // V2.1: floating toolbar no longer renders the >_ terminal drawer button
    expect(screen.queryByTestId("floating-terminal-trigger")).toBeNull();
  });
});

it.each([
  ["MacIntel", "⌘⇧A", "⌘N", "⌘\\", "Meta"],
  ["Win32", "Ctrl+Shift+A", "Ctrl+N", "Ctrl+\\", "Control"],
])("renders native %s hints and keeps collapsed sidebar expand button out of top-right floating toolbar", (platform, bell, chat, toggle, mod) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  const store = createStore();
  render(
    <JotaiProvider store={store}>
      <MemoryRouter>
        <ShellToolbarSlotProvider><ShellFloatingToolbar /></ShellToolbarSlotProvider>
        <WorkbenchChatsToolbar
          searchQuery="" onSearchQueryChange={vi.fn()} statusFilter="all" onStatusFilterChange={vi.fn()}
          displayMode="standard" onDisplayModeChange={vi.fn()} sortMode="recent" onSortModeChange={vi.fn()}
          liveCounts={{ running: 0, needsHuman: 0, total: 0 }}
        />
      </MemoryRouter>
    </JotaiProvider>,
  );
  const inbox = screen.getByTestId("floating-notifications-trigger");
  expect(inbox.title).toContain(bell);
  expect(inbox.getAttribute("aria-keyshortcuts")).toBe(mod + "+Shift+A");
  const create = screen.getByRole("button", { name: "新建对话" });
  expect(create.title).toContain(chat);
  expect(create.getAttribute("aria-keyshortcuts")).toBe(mod + "+N");
  const collapse = screen.getByRole("button", { name: "折叠侧边栏" });
  expect(collapse.title).toContain(toggle);
  expect(collapse.getAttribute("aria-keyshortcuts")).toBe(mod + "+\\");
  fireEvent.click(collapse);
  expect(store.get(sidebarCollapsedAtom)).toBe(true);
  const toolbar = screen.getByTestId("shell-floating-toolbar");
  expect(toolbar.querySelector('[aria-label="展开侧边栏"]')).toBeNull();
  expect(toolbar.querySelector('[aria-controls="app-sidebar"]')).toBeNull();
  expect(screen.getByTestId("floating-command-palette-trigger")).toBeTruthy();
  expect(screen.getByTestId("floating-notifications-trigger")).toBeTruthy();
  expect(screen.getByTestId("floating-theme-toggle")).toBeTruthy();
  if (platform === "Win32") expect(document.body.innerHTML).not.toMatch(/[⌘⌥⌃⇧]/);
});
