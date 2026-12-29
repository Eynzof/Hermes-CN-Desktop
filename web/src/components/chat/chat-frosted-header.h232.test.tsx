// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatFrostedHeader } from "./chat-frosted-header";

afterEach(() => cleanup());

describe("ChatFrostedHeader H232 topbar additions (Home channel & #475 export)", () => {
  it("renders homeChannelAction in topbar and Markdown/JSON export items in options menu", () => {
    const onExport = vi.fn();
    render(
      <ChatFrostedHeader
        title="飞书群聊"
        homeChannelAction={<button data-testid="mock-home-action">设为 Home 频道</button>}
        sessionExport={{ busyFormat: null, onExport }}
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
      />,
    );

    expect(screen.getByTestId("mock-home-action")).toBeTruthy();

    // Open options popover and click Markdown export
    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));
    fireEvent.click(screen.getByTestId("topbar-export-markdown-btn"));
    expect(onExport).toHaveBeenCalledWith("markdown");

    // Re-open options popover and click JSON export
    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));
    fireEvent.click(screen.getByTestId("topbar-export-json-btn"));
    expect(onExport).toHaveBeenCalledWith("json");
  });

  it("P1-1: disables both topbar YOLO pill and popover YOLO toggle when sessionYolo.disabled is true", () => {
    const onToggle = vi.fn();
    render(
      <ChatFrostedHeader
        title="飞书群聊"
        previewOpen={false}
        previewToggleTitle="预览面板"
        subagentActive={0}
        onTogglePreview={vi.fn()}
        sessionYolo={{
          sessionYolo: true,
          globalYolo: false,
          busy: false,
          unsupported: false,
          disabled: true,
          onToggle,
          onOpenGlobalSettings: vi.fn(),
        }}
        conversationWidthMode="large"
        onConversationWidthChange={vi.fn()}
        checkpointsOpen={false}
        onToggleCheckpoints={vi.fn()}
      />,
    );

    const pill = screen.getByTestId("session-yolo-active-pill") as HTMLButtonElement;
    expect(pill.disabled).toBe(true);
    fireEvent.click(pill);
    expect(onToggle).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));
    const toggle = screen.getByTestId("session-yolo-toggle") as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(onToggle).not.toHaveBeenCalled();
  });
});
