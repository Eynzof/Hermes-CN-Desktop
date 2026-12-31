// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatFrostedHeader } from "../chat-frosted-header";
import { GooseComposer } from "../goose-composer";
import type { ComposerSessionYoloProps } from "../composer-types";
import { ComposerYoloPill } from "./composer-yolo-pill";

afterEach(cleanup);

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
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("data-state")).toBe("default");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.getAttribute("aria-label")).toContain("默认审批");
    expect(btn.textContent).toContain("默认审批");
    expect(btn.querySelector('[data-hermes-icon="sys-shield"]')).toBeTruthy();

    const tipId = btn.getAttribute("aria-describedby");
    expect(tipId).toBeTruthy();
    const tooltip = document.getElementById(tipId!);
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
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("data-state")).toBe("session");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.getAttribute("aria-label")).toContain("完全权限");
    expect(btn.textContent).toContain("完全权限");
    expect(btn.querySelector('[data-hermes-icon="sys-shield-alert"]')).toBeTruthy();

    const tooltip = document.getElementById(btn.getAttribute("aria-describedby")!);
    expect(tooltip?.textContent).toContain("免重启");
    expect(tooltip?.textContent).toContain("仅作用于本会话");
    expect(tooltip?.textContent).toContain("再次点击恢复默认审批");

    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("renders global YOLO state with external arrow and navigates to global settings instead of toggling", () => {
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
    expect(btn.getAttribute("aria-pressed")).toBe("true");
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
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-state")).toBe("readonly");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.textContent).toContain("默认审批");

    const tooltip = document.getElementById(btn.getAttribute("aria-describedby")!);
    expect(tooltip?.textContent).toContain("只读");
    expect(tooltip?.textContent).not.toMatch(/\bIM\b/);

    fireEvent.click(btn);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("renders disabled unsupported state for older kernels with dashed style and update hint", () => {
    const onToggle = vi.fn();
    render(
      <ComposerYoloPill
        sessionYolo={makeSessionYolo({ unsupported: true, onToggle })}
      />,
    );

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-state")).toBe("unsupported");
    expect(btn.getAttribute("title")).toContain("更新内置内核");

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

  it("uses native button Enter/Space semantics with key-repeat guard and Escape tooltip dismissal", () => {
    const onToggle = vi.fn();
    render(<ComposerYoloPill sessionYolo={makeSessionYolo({ onToggle })} />);

    const btn = screen.getByTestId("composer-yolo-toggle") as HTMLButtonElement;
    const anchor = btn.closest('[data-testid="composer-yolo-anchor"]') as HTMLElement;

    expect(btn.tagName).toBe("BUTTON");
    expect(btn.type).toBe("button");

    // Non-repeat Enter and Space are NOT prevented so native <button> click fires once.
    const enterOnce = fireEvent.keyDown(btn, { key: "Enter", repeat: false });
    expect(enterOnce).toBe(true);
    const spaceOnce = fireEvent.keyDown(btn, { key: " ", repeat: false });
    expect(spaceOnce).toBe(true);

    // Held repeat Enter / Space ARE prevented to avoid rapid flip-flopping.
    const enterRepeat = fireEvent.keyDown(btn, { key: "Enter", repeat: true });
    expect(enterRepeat).toBe(false);
    const spaceRepeat = fireEvent.keyDown(btn, { key: " ", repeat: true });
    expect(spaceRepeat).toBe(false);

    fireEvent.keyDown(btn, { key: "Escape" });
    expect(anchor.getAttribute("data-tooltip-dismissed")).toBe("true");

    fireEvent.blur(btn);
    expect(anchor.getAttribute("data-tooltip-dismissed")).toBeNull();
  });
});

describe("GooseComposer + ChatFrostedHeader integration for ComposerYoloPill", () => {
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

    // Toggle ON from composer -> header options menu toggle reflects active state.
    fireEvent.click(composerBtn);
    expect(composerBtn.getAttribute("aria-pressed")).toBe("true");
    expect(composerBtn.textContent).toContain("完全权限");

    fireEvent.click(screen.getByTestId("chat-options-menu-trigger"));
    const menuToggle = screen.getByTestId("session-yolo-toggle");
    expect(menuToggle.getAttribute("aria-pressed")).toBe("true");
    expect(menuToggle.textContent).toBe("完全权限");

    // Toggle OFF from header menu -> composer pill returns to default immediately.
    fireEvent.click(menuToggle);
    expect(composerBtn.getAttribute("aria-pressed")).toBe("false");
    expect(composerBtn.textContent).toContain("默认审批");
  });
});

describe("ComposerYoloPill CSS & copy contracts", () => {
  it("uses only semantic tokens/color-mix with zero hardcoded colors, zero shadows, and zero bare IM copy", () => {
    const css = readFileSync(resolve(__dirname, "composer-yolo-pill.module.css"), "utf8");
    const tsx = readFileSync(resolve(__dirname, "composer-yolo-pill.tsx"), "utf8");

    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bbox-shadow\s*:/i);
    expect(css).not.toMatch(/outline\s*:\s*(?!none|0)/i);
    expect(css).toContain("flex-shrink: 0;");
    expect(css).toContain("white-space: nowrap;");
    expect(css).toContain("display: block;");
    expect(css).toContain("line-height: normal;");
    expect(tsx).not.toMatch(/\bIM\b/);
  });
});
