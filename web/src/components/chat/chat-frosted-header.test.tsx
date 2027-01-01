// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShellToolbarSlotProvider } from "@/components/app-shell/shell-toolbar-slot-context";
import { ShellFloatingToolbar } from "@/components/app-shell/shell-floating-toolbar";
import { ChatFrostedHeader } from "./chat-frosted-header";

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

vi.mock("@/components/app-shell/help-menu", () => ({
  HelpMenu: ({ triggerClassName }: { triggerClassName?: string }) => (
    <button type="button" className={triggerClassName} aria-label="帮助">
      ?
    </button>
  ),
}));

afterEach(cleanup);

describe("ChatFrostedHeader + ShellFloatingToolbar top-right order", () => {
  it("renders [global capsule] on the left, then [⋯] options trigger, then [◫] preview rail button on the far right", () => {
    render(
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <ShellToolbarSlotProvider>
          <ShellFloatingToolbar />
          <ChatFrostedHeader
            title="测试会话"
            previewOpen={false}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={{
              sessionYolo: false,
              globalYolo: false,
              busy: false,
              unsupported: false,
              onToggle: vi.fn(),
              onOpenGlobalSettings: vi.fn(),
            }}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen={false}
            onToggleCheckpoints={vi.fn()}
          />
        </ShellToolbarSlotProvider>
      </MemoryRouter>,
    );

    const cluster = screen.getByTestId("shell-top-right-cluster");
    const globalCapsule = screen.getByTestId("shell-floating-toolbar");
    const moreBtn = screen.getByTestId("chat-options-menu-trigger");
    const previewBtn = screen.getByTestId("topbar-preview-rail-btn");

    expect(cluster.contains(globalCapsule)).toBe(true);
    expect(cluster.contains(moreBtn)).toBe(true);
    expect(cluster.contains(previewBtn)).toBe(true);
    // P0-2: Popover trigger must not carry colliding native HTML title
    expect(moreBtn.getAttribute("title")).toBeNull();
    expect(moreBtn.getAttribute("aria-label")).toBe("会话选项");

    // Verify exact DOM order left-to-right: globalCapsule -> moreBtn -> previewBtn
    expect(
      Boolean(globalCapsule.compareDocumentPosition(moreBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      Boolean(moreBtn.compareDocumentPosition(previewBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
  });

  it("marks data-right-pane-open when checkpoints drawer is open even if preview rail is closed", () => {
    render(
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <ShellToolbarSlotProvider>
          <ShellFloatingToolbar />
          <ChatFrostedHeader
            title="测试会话"
            previewOpen={false}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={{
              sessionYolo: false,
              globalYolo: false,
              busy: false,
              unsupported: false,
              onToggle: vi.fn(),
              onOpenGlobalSettings: vi.fn(),
            }}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen
            onToggleCheckpoints={vi.fn()}
          />
        </ShellToolbarSlotProvider>
      </MemoryRouter>,
    );

    const header = screen.getByTestId("chat-frosted-header");
    expect(header.getAttribute("data-preview-open")).toBe("false");
    expect(header.getAttribute("data-right-pane-open")).toBe("true");
  });

  it("H282b: marks data-preview-overlay and sets overlay right inset when right panel floats over chat column", () => {
    render(
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <ShellToolbarSlotProvider>
          <ShellFloatingToolbar />
          <ChatFrostedHeader
            title="窄窗覆层测试"
            previewOpen
            previewOverlay
            rightOverlayInset={476}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={{
              sessionYolo: false,
              globalYolo: false,
              busy: false,
              unsupported: false,
              onToggle: vi.fn(),
              onOpenGlobalSettings: vi.fn(),
            }}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen={false}
            onToggleCheckpoints={vi.fn()}
          />
        </ShellToolbarSlotProvider>
      </MemoryRouter>,
    );

    const header = screen.getByTestId("chat-frosted-header");
    expect(header.getAttribute("data-preview-overlay")).toBe("true");
    expect(header.style.getPropertyValue("--h-header-overlay-right-inset")).toBe("476px");
  });

  it("does NOT render a Bot identity strip on regular sessions, and renders botIdentity when provided", () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={["/tasks/s-regular"]}>
        <ShellToolbarSlotProvider>
          <ShellFloatingToolbar />
          <ChatFrostedHeader
            title="普通任务会话"
            previewOpen={false}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={{
              sessionYolo: false,
              globalYolo: false,
              busy: false,
              unsupported: false,
              onToggle: vi.fn(),
              onOpenGlobalSettings: vi.fn(),
            }}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen={false}
            onToggleCheckpoints={vi.fn()}
          />
        </ShellToolbarSlotProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "普通任务会话" })).toBeTruthy();
    expect(screen.queryByTestId("bot-chat-identity-bar")).toBeNull();

    rerender(
      <MemoryRouter initialEntries={["/tasks/bot-memo-2?profile=memo"]}>
        <ShellToolbarSlotProvider>
          <ShellFloatingToolbar />
          <ChatFrostedHeader
            title="备忘官"
            botIdentity={<div data-testid="bot-chat-identity-bar">备忘官 · @memo</div>}
            previewOpen={false}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={{
              sessionYolo: false,
              globalYolo: false,
              busy: false,
              unsupported: false,
              onToggle: vi.fn(),
              onOpenGlobalSettings: vi.fn(),
            }}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen={false}
            onToggleCheckpoints={vi.fn()}
          />
        </ShellToolbarSlotProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("bot-chat-identity-bar").textContent).toContain("备忘官");
    expect(screen.getByTestId("topbar-preview-rail-btn")).toBeTruthy();
  });

  it("H356b: does not duplicate Composer YOLO pill in the header while keeping SessionYoloToggle inside the options popover", () => {
    const onToggle = vi.fn();
    const onOpenGlobalSettings = vi.fn();

    const { rerender } = render(
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <ShellToolbarSlotProvider>
          <ShellFloatingToolbar />
          <ChatFrostedHeader
            title="测试会话"
            previewOpen={false}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={{
              sessionYolo: true,
              globalYolo: false,
              busy: false,
              unsupported: false,
              onToggle,
              onOpenGlobalSettings,
            }}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen={false}
            onToggleCheckpoints={vi.fn()}
          />
        </ShellToolbarSlotProvider>
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("session-yolo-active-pill")).toBeNull();
    expect(screen.queryByTestId("session-yolo-global-badge")).toBeNull();

    // Options popover still exposes SessionYoloToggle for per-session toggle.
    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));
    const sessionToggle = screen.getByTestId("session-yolo-toggle");
    expect(sessionToggle.textContent).toBe("完全权限");
    fireEvent.click(sessionToggle);
    expect(onToggle).toHaveBeenCalledWith(false);
    // Close popover before switching to global YOLO mode.
    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));

    rerender(
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <ShellToolbarSlotProvider>
          <ShellFloatingToolbar />
          <ChatFrostedHeader
            title="测试会话"
            previewOpen={false}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={{
              sessionYolo: false,
              globalYolo: true,
              busy: false,
              unsupported: false,
              onToggle,
              onOpenGlobalSettings,
            }}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen={false}
            onToggleCheckpoints={vi.fn()}
          />
        </ShellToolbarSlotProvider>
      </MemoryRouter>,
    );

    // Header bar itself still does not render a duplicate global YOLO badge.
    const header = screen.getByTestId("chat-frosted-header");
    expect(header.querySelector('[data-testid="session-yolo-global-badge"]')).toBeNull();
    expect(header.querySelector('[data-testid="session-yolo-active-pill"]')).toBeNull();

    // Options popover still exposes the global YOLO entry to jump to settings.
    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));
    const globalBadgeInPopover = screen.getByTestId("session-yolo-global-badge");
    expect(globalBadgeInPopover.textContent).toBe("全局完全权限");
    fireEvent.click(globalBadgeInPopover);
    expect(onOpenGlobalSettings).toHaveBeenCalledTimes(1);
  });
});
