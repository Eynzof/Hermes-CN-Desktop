// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getRegisteredShortcutIds } from "@/lib/shortcut-registry";
import { classicModeAtom } from "@/stores/ui";
import { ChatFrostedHeader } from "../chat-frosted-header";
import { GooseComposer } from "../goose-composer";
import type { ComposerSessionYoloProps } from "../composer-types";
import { ComposerYoloPill } from "./composer-yolo-pill";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeSessionYolo(
  overrides: Partial<ComposerSessionYoloProps> = {},
): ComposerSessionYoloProps {
  return {
    sessionYolo: false,
    globalYolo: false,
    busy: false,
    unsupported: false,
    disabled: false,
    onToggle: vi.fn(),
    onOpenGlobalSettings: vi.fn(),
    ...overrides,
  };
}

describe("ComposerYoloPill — 5 visual states, interactions & accessibility", () => {
  it("renders default approval state with neutral shield, aria-pressed=false, and toggles on click", () => {
    const onToggle = vi.fn();
    render(<ComposerYoloPill sessionYolo={makeSessionYolo({ onToggle })} />);

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    const anchor = screen.getByTestId("composer-yolo-anchor");
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("data-state")).toBe("default");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.getAttribute("aria-label")).toContain("默认审批");
    expect(btn.textContent).toBe("默认审批");
    expect(btn.querySelector('[data-hermes-icon="sys-shield"]')).toBeTruthy();

    // Tooltip is closed initially and does not register Escape handler.
    expect(screen.queryByTestId("composer-yolo-tooltip")).toBeNull();
    expect(btn.getAttribute("aria-describedby")).toBeNull();
    expect(getRegisteredShortcutIds()).not.toContain("composer.yolo-pill-tooltip");

    // Hovering opens portal tooltip in document.body with aria-describedby link.
    fireEvent.mouseEnter(anchor);
    const tipId = btn.getAttribute("aria-describedby");
    expect(tipId).toBeTruthy();
    const tooltip = document.getElementById(tipId!);
    expect(tooltip?.parentElement).toBe(document.body);
    expect(tooltip?.getAttribute("role")).toBe("tooltip");
    expect(tooltip?.textContent).toContain("默认审批");
    expect(tooltip?.textContent).toContain("免重启");

    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it("renders active per-session YOLO state with alert shield, aria-pressed=true, and restores default on click", () => {
    const onToggle = vi.fn();
    render(<ComposerYoloPill sessionYolo={makeSessionYolo({ sessionYolo: true, onToggle })} />);

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    const anchor = screen.getByTestId("composer-yolo-anchor");
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("data-state")).toBe("session");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.getAttribute("aria-label")).toContain("完全权限");
    expect(btn.textContent).toBe("完全权限");
    expect(btn.querySelector('[data-hermes-icon="sys-shield-alert"]')).toBeTruthy();

    fireEvent.mouseEnter(anchor);
    const tooltip = document.getElementById(btn.getAttribute("aria-describedby")!);
    expect(tooltip?.textContent).toContain("免重启");
    expect(tooltip?.textContent).toContain("仅作用于本会话");
    expect(tooltip?.textContent).toContain("再次点击恢复默认审批");

    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("renders global YOLO state without aria-pressed (P2-1) and navigates to global settings instead of toggling", () => {
    const onToggle = vi.fn();
    const onOpenGlobalSettings = vi.fn();
    render(
      <ComposerYoloPill
        sessionYolo={makeSessionYolo({
          globalYolo: true,
          sessionYolo: false,
          onToggle,
          onOpenGlobalSettings,
        })}
      />,
    );

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("data-state")).toBe("global");
    expect(btn.getAttribute("aria-pressed")).toBeNull();
    expect(btn.textContent).toContain("全局完全权限");
    expect(btn.textContent).toContain("↗");
    expect(btn.querySelector('[data-hermes-icon="sys-shield-alert"]')).toBeTruthy();

    fireEvent.click(btn);
    expect(onOpenGlobalSettings).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("renders disabled readonly state for mirrored sessions and blocks clicks", () => {
    const onToggle = vi.fn();
    render(
      <ComposerYoloPill
        sessionYolo={makeSessionYolo({ disabled: true, onToggle })}
      />,
    );

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    const anchor = screen.getByTestId("composer-yolo-anchor");
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-state")).toBe("readonly");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.textContent).toBe("默认审批");

    fireEvent.mouseEnter(anchor);
    const tooltip = document.getElementById(btn.getAttribute("aria-describedby")!);
    expect(tooltip?.textContent).toContain("只读");
    expect(tooltip?.textContent).not.toMatch(/\bIM\b/);

    fireEvent.click(btn);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("renders disabled unsupported state without colliding native title (P2-2) and shows kernel update hint in tooltip", () => {
    const onToggle = vi.fn();
    render(
      <ComposerYoloPill
        sessionYolo={makeSessionYolo({ unsupported: true, onToggle })}
      />,
    );

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    const anchor = screen.getByTestId("composer-yolo-anchor");
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-state")).toBe("unsupported");
    expect(btn.getAttribute("title")).toBeNull();
    expect(btn.getAttribute("aria-label")).toContain("更新内置内核");

    fireEvent.mouseEnter(anchor);
    const tooltip = document.getElementById(btn.getAttribute("aria-describedby")!);
    expect(tooltip?.textContent).toContain("更新内置内核");

    fireEvent.click(btn);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("prevents re-entrant toggles while busy is true", () => {
    const onToggle = vi.fn();
    render(
      <ComposerYoloPill
        sessionYolo={makeSessionYolo({ busy: true, sessionYolo: false, onToggle })}
      />,
    );

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-busy")).toBe("true");
    expect(btn.getAttribute("aria-busy")).toBe("true");

    fireEvent.click(btn);
    fireEvent.keyDown(btn, { key: "Enter" });
    fireEvent.keyUp(btn, { key: " " });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("uses native button Enter/Space semantics with key-repeat guard and Escape dismissal via shortcut registry", () => {
    const onToggle = vi.fn();
    render(<ComposerYoloPill sessionYolo={makeSessionYolo({ onToggle })} />);

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    expect(btn.tagName).toBe("BUTTON");
    expect(btn.type).toBe("button");

    const enterOnce = fireEvent.keyDown(btn, { key: "Enter", repeat: false });
    expect(enterOnce).toBe(true);
    const spaceOnce = fireEvent.keyDown(btn, { key: " ", repeat: false });
    expect(spaceOnce).toBe(true);

    const enterRepeat = fireEvent.keyDown(btn, { key: "Enter", repeat: true });
    expect(enterRepeat).toBe(false);
    const spaceRepeat = fireEvent.keyDown(btn, { key: " ", repeat: true });
    expect(spaceRepeat).toBe(false);

    // Focus opens tooltip and registers Escape handler; Escape closes it cleanly.
    act(() => {
      btn.focus();
    });
    expect(screen.getByTestId("composer-yolo-tooltip")).toBeTruthy();
    expect(getRegisteredShortcutIds()).toContain("composer.yolo-pill-tooltip");

    fireEvent.keyDown(btn, { key: "Escape" });
    expect(screen.queryByTestId("composer-yolo-tooltip")).toBeNull();
    expect(getRegisteredShortcutIds()).not.toContain("composer.yolo-pill-tooltip");

    // Blur resets dismissal so next focus opens tooltip again.
    act(() => {
      btn.blur();
    });
    act(() => {
      btn.focus();
    });
    expect(screen.getByTestId("composer-yolo-tooltip")).toBeTruthy();
  });

  it("clears focusVisible when becoming disabled/busy (silent browser blur) and keeps Escape dismissal on mouseLeave while still focused", () => {
    const { rerender } = render(<ComposerYoloPill sessionYolo={makeSessionYolo()} />);
    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    const anchor = screen.getByTestId("composer-yolo-anchor");

    // Both focused and hovered -> Escape dismisses -> mouseLeave while focused keeps it dismissed.
    act(() => {
      btn.focus();
    });
    fireEvent.mouseEnter(anchor);
    expect(screen.getByTestId("composer-yolo-tooltip")).toBeTruthy();
    fireEvent.keyDown(btn, { key: "Escape" });
    expect(screen.queryByTestId("composer-yolo-tooltip")).toBeNull();
    fireEvent.mouseLeave(anchor);
    expect(screen.queryByTestId("composer-yolo-tooltip")).toBeNull();

    // Reset via blur, re-focus, then transition to busy=true (browser drops focus without blur).
    act(() => {
      btn.blur();
    });
    act(() => {
      btn.focus();
    });
    expect(screen.getByTestId("composer-yolo-tooltip")).toBeTruthy();

    rerender(<ComposerYoloPill sessionYolo={makeSessionYolo({ busy: true })} />);
    expect(screen.queryByTestId("composer-yolo-tooltip")).toBeNull();
    expect(getRegisteredShortcutIds()).not.toContain("composer.yolo-pill-tooltip");
  });

  it("portals tooltip to document.body and clamps fixed coordinates to composer box and viewport (P1-2)", () => {
    render(
      <div data-part="composer-box">
        <ComposerYoloPill sessionYolo={makeSessionYolo()} />
      </div>,
    );

    const box = document.querySelector('[data-part="composer-box"]') as HTMLElement;
    const anchor = screen.getByTestId("composer-yolo-anchor");

    vi.spyOn(box, "getBoundingClientRect").mockReturnValue({
      left: 100,
      right: 420,
      top: 500,
      bottom: 620,
      width: 320,
      height: 120,
      x: 100,
      y: 500,
      toJSON: () => {},
    });
    vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue({
      left: 330,
      right: 416,
      top: 580,
      bottom: 608,
      width: 86,
      height: 28,
      x: 330,
      y: 580,
      toJSON: () => {},
    });

    fireEvent.mouseEnter(anchor);
    const tooltip = screen.getByTestId("composer-yolo-tooltip");
    expect(tooltip.parentElement).toBe(document.body);
    expect(anchor.contains(tooltip)).toBe(false);

    vi.spyOn(tooltip, "getBoundingClientRect").mockReturnValue({
      left: 0,
      right: 304,
      top: 0,
      bottom: 68,
      width: 304,
      height: 68,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    fireEvent(window, new Event("resize"));
    // Clamped inside [box.left + 8 = 108, box.right - 8 - 304 = 108]
    expect(tooltip.style.getPropertyValue("--yolo-tip-left")).toBe("108px");
    expect(tooltip.style.getPropertyValue("--yolo-tip-max-w")).toBe("304px");
    expect(tooltip.style.getPropertyValue("--yolo-tip-bottom")).not.toBe("");
  });
});

describe("GooseComposer + ChatFrostedHeader integration for ComposerYoloPill", () => {
  it("P1-1: consumes Escape to close visible tooltip without triggering classicMode escStopsGeneration, then allows next Escape to stop", () => {
    const store = createStore();
    store.set(classicModeAtom, { escStopsGeneration: true });
    const onStop = vi.fn();

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <GooseComposer
            loading
            onStop={onStop}
            sessionWorkspacePath="/Users/enzo/Hermes-CN-Desktop"
            modelPicker={{
              selected: { model: "claude-sonnet-4-6", provider: "anthropic" },
              onSelect: async () => {},
            }}
            sessionYolo={makeSessionYolo()}
          />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const pill = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    const anchor = screen.getByTestId("composer-yolo-anchor");

    // 1. Focus-opened tooltip: first Escape closes tooltip and does NOT stop generation.
    act(() => {
      pill.focus();
    });
    expect(screen.getByTestId("composer-yolo-tooltip")).toBeTruthy();
    fireEvent.keyDown(pill, { key: "Escape" });
    expect(screen.queryByTestId("composer-yolo-tooltip")).toBeNull();
    expect(onStop).not.toHaveBeenCalled();

    // Second Escape (tooltip closed) falls through to classicMode Esc-to-stop.
    fireEvent.keyDown(pill, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);

    // 2. Hover-only tooltip (pill blurred): Escape closes tooltip without stopping generation.
    act(() => {
      pill.blur();
    });
    fireEvent.mouseEnter(anchor);
    expect(screen.getByTestId("composer-yolo-tooltip")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("composer-yolo-tooltip")).toBeNull();
    expect(onStop).toHaveBeenCalledTimes(1);

    // Subsequent Escape (tooltip already closed) triggers onStop normally.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("omits ComposerYoloPill when sessionYolo prop is not provided", () => {
    render(
      <MemoryRouter>
        <GooseComposer
          modelPicker={{
            selected: { model: "claude-sonnet-4-6", provider: "anthropic" },
            onSelect: async () => {},
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("composer-yolo-toggle")).toBeNull();
  });

  it("mounts ComposerYoloPill directly after the model picker button in leftTools (Scheme B)", () => {
    const onToggle = vi.fn();
    render(
      <MemoryRouter>
        <GooseComposer
          sessionWorkspacePath="/Users/enzo/Hermes-CN-Desktop"
          modelPicker={{
            selected: { model: "claude-sonnet-4-6", provider: "anthropic" },
            onSelect: async () => {},
          }}
          sessionYolo={makeSessionYolo({ onToggle })}
        />
      </MemoryRouter>,
    );

    const modelBtn = document.querySelector('[data-role="model-picker"]') as HTMLElement;
    const yoloBtn = screen.getByTestId("composer-yolo-toggle");
    expect(modelBtn).toBeTruthy();
    expect(
      Boolean(modelBtn.compareDocumentPosition(yoloBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(modelBtn.parentElement?.contains(yoloBtn)).toBe(true);

    fireEvent.click(yoloBtn);
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it("keeps ComposerYoloPill and header options menu SessionYoloToggle synchronized on shared state", () => {
    function SyncedHarness() {
      const [enabled, setEnabled] = useState(false);
      const shared: ComposerSessionYoloProps = {
        sessionYolo: enabled,
        globalYolo: false,
        busy: false,
        unsupported: false,
        disabled: false,
        onToggle: (next) => setEnabled(next),
        onOpenGlobalSettings: vi.fn(),
      };
      return (
        <MemoryRouter>
          <ChatFrostedHeader
            title="同步测试"
            previewOpen={false}
            previewToggleTitle="预览面板"
            subagentActive={0}
            onTogglePreview={vi.fn()}
            sessionYolo={shared}
            conversationWidthMode="large"
            onConversationWidthChange={vi.fn()}
            checkpointsOpen={false}
            onToggleCheckpoints={vi.fn()}
          />
          <GooseComposer
            sessionWorkspacePath="/Users/enzo/Hermes-CN-Desktop"
            modelPicker={{
              selected: { model: "claude-sonnet-4-6", provider: "anthropic" },
              onSelect: async () => {},
            }}
            sessionYolo={shared}
          />
        </MemoryRouter>
      );
    }

    render(<SyncedHarness />);

    const composerBtn = screen.getByTestId("composer-yolo-toggle");
    expect(composerBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(composerBtn);
    expect(composerBtn.getAttribute("aria-pressed")).toBe("true");
    expect(composerBtn.textContent).toBe("完全权限");

    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));
    const menuToggle = screen.getByTestId("session-yolo-toggle");
    expect(menuToggle.getAttribute("aria-pressed")).toBe("true");
    expect(menuToggle.textContent).toBe("完全权限");

    fireEvent.click(menuToggle);
    expect(composerBtn.getAttribute("aria-pressed")).toBe("false");
    expect(composerBtn.textContent).toBe("默认审批");
  });
});

describe("ComposerYoloPill CSS & copy contracts", () => {
  it("uses semantic tokens/color-mix with zero shadows, fixed portal tooltip, zero bare IM copy, and leaves leftTools overflow hidden", () => {
    const css = readFileSync(resolve(__dirname, "composer-yolo-pill.module.css"), "utf8");
    const tsx = readFileSync(resolve(__dirname, "composer-yolo-pill.tsx"), "utf8");
    const composerCss = readFileSync(resolve(__dirname, "../goose-composer.module.css"), "utf8");
    const leftToolsBlock = composerCss.split("\n.leftTools {")[1]?.split("}")[0] ?? "";

    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bbox-shadow\s*:/i);
    expect(css).not.toMatch(/outline\s*:\s*(?!none|0)/i);
    expect(css).toContain("flex-shrink: 0;");
    expect(css).toContain("white-space: nowrap;");
    expect(css).toContain("display: block;");
    expect(css).toContain("line-height: normal;");
    expect(css).toContain("position: fixed;");
    expect(tsx).not.toMatch(/\bIM\b/);
    expect(leftToolsBlock).toContain("overflow: hidden;");
  });
});
