// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { useRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blobMotionModeAtom } from "@/stores/ui";
import { BlobAvatar } from "./blob-avatar";
import { blobPointerTracker, getBlobPointerTrackerStats } from "./blob-pointer-tracker";
import { useChatBlobMotionState, type ChatBlobMotionInput } from "./use-blob-motion-state";

function dispatchPointer(
  target: EventTarget,
  type: "pointerenter" | "pointerleave" | "pointermove" | "pointerdown" | "pointerup",
  coords?: { clientX: number; clientY: number; button?: number },
) {
  const evt = new MouseEvent(type, {
    bubbles: type !== "pointerenter" && type !== "pointerleave",
    clientX: coords?.clientX ?? 0,
    clientY: coords?.clientY ?? 0,
    button: coords?.button ?? 0,
  });
  target.dispatchEvent(evt);
}

function mockMatchMedia(reducedMotion: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mockChipRect(el: Element, left = 100, top = 100, width = 32, height = 32) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  });
}

let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
let nextRafId = 1;
let nowMs = 1000;

function flushRafFrames(count: number, stepMs = 16.67) {
  for (let i = 0; i < count; i += 1) {
    const current = rafQueue.splice(0, rafQueue.length);
    if (current.length === 0) break;
    nowMs += stepMs;
    for (const entry of current) {
      entry.cb(nowMs);
    }
  }
}

beforeEach(() => {
  rafQueue = [];
  nextRafId = 1;
  nowMs = 1000;
  document.documentElement.removeAttribute("data-blob-motion");
  mockMatchMedia(false);
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    rafQueue = rafQueue.filter((item) => item.id !== id);
  });
});

afterEach(() => {
  cleanup();
  blobPointerTracker.reset();
  vi.restoreAllMocks();
});

describe("BlobAvatar & 全局单一指针调度器", () => {
  it("渲染内联分层 SVG（无 img 标签），并暴露正确的 3 类眼型标记", () => {
    const { container } = render(
      <>
        <BlobAvatar id="blob-01" size={32} tier="hero" state="thinking" />
        <BlobAvatar id="blob-05" size={32} tier="interactive" state="idle" />
        <BlobAvatar id="blob-17" size={24} tier="subtle" state="sleep" />
      </>,
    );

    expect(container.querySelector("img")).toBeNull();

    const chips = container.querySelectorAll<HTMLElement>("[data-blob]");
    expect(chips).toHaveLength(3);

    expect(chips[0]?.dataset.eyeKind).toBe("open");
    expect(chips[0]?.dataset.tier).toBe("hero");
    expect(chips[0]?.dataset.state).toBe("thinking");
    expect(chips[0]?.querySelector('svg[viewBox="0 0 64 64"]')).toBeTruthy();
    expect(chips[0]?.querySelector('[data-part="body"]')).toBeTruthy();
    expect(chips[0]?.querySelector('[data-part="face"]')).toBeTruthy();
    expect(chips[0]?.querySelector('[data-part="blush-mouth"]')).toBeTruthy();
    expect(chips[0]?.querySelector('[data-part="eyes"]')).toBeTruthy();
    expect(chips[0]?.querySelector('[data-part="eye-left"]')?.getAttribute("data-eye-kind")).toBe("open");
    expect(chips[0]?.querySelector('[data-part="eye-right"]')?.getAttribute("data-eye-kind")).toBe("open");
    expect(chips[0]?.querySelector('[data-part="glint-left"] circle')).toBeTruthy();

    expect(chips[1]?.dataset.eyeKind).toBe("wink");
    expect(chips[1]?.querySelector('[data-part="eye-left"]')?.getAttribute("data-eye-kind")).toBe("open");
    expect(chips[1]?.querySelector('[data-part="eye-right"]')?.getAttribute("data-eye-kind")).toBe("arc");

    expect(chips[2]?.dataset.eyeKind).toBe("arc");
    expect(chips[2]?.querySelector('[data-part="eye-left"]')?.getAttribute("data-eye-kind")).toBe("arc");
    expect(chips[2]?.querySelector('[data-part="eye-right"]')?.getAttribute("data-eye-kind")).toBe("arc");
  });

  it("静息态零 rAF / 零全局 pointermove；hover 共享行触发 2.5D 视差，移出收敛后停摆且卸载零泄漏", () => {
    function GroupRowHarness() {
      const rowRef = useRef<HTMLDivElement | null>(null);
      return (
        <div ref={rowRef} data-testid="group-row">
          <BlobAvatar id="blob-01" size={24} tier="interactive" trackRef={rowRef} enterDelayMs={0} />
          <BlobAvatar id="blob-05" size={24} tier="interactive" trackRef={rowRef} enterDelayMs={40} />
          <BlobAvatar id="blob-17" size={24} tier="interactive" trackRef={rowRef} enterDelayMs={80} />
        </div>
      );
    }

    const { container, getByTestId, unmount } = render(<GroupRowHarness />);

    // 静息态：3 个实例共享 1 个 trackEl，0 活跃，无 rAF，无全局 pointermove。
    expect(getBlobPointerTrackerStats()).toEqual({
      registeredCount: 3,
      activeCount: 0,
      trackedElementCount: 1,
      hasRaf: false,
      hasGlobalPointerMove: false,
      hasWindowListeners: true,
    });

    const chips = container.querySelectorAll<HTMLElement>("[data-blob]");
    chips.forEach((chip, i) => mockChipRect(chip, 100 + i * 20, 100, 24, 24));

    const row = getByTestId("group-row");
    dispatchPointer(row, "pointerenter", { clientX: 220, clientY: 80 });

    const hoveredStats = getBlobPointerTrackerStats();
    expect(hoveredStats.activeCount).toBe(3);
    expect(hoveredStats.hasRaf).toBe(true);
    expect(hoveredStats.hasGlobalPointerMove).toBe(true);

    // 触发指针移动并推进若干帧，验证 2.5D 视差（body / face 0.55x / eyes +0.45x / glint +0.15x）非零且比例准确。
    dispatchPointer(window, "pointermove", { clientX: 260, clientY: 50 });
    flushRafFrames(16);

    const firstChip = chips[0]!;
    const bodyT = firstChip.querySelector('[data-part="body"]')?.getAttribute("transform") ?? "";
    const faceT = firstChip.querySelector('[data-part="face"]')?.getAttribute("transform") ?? "";
    const eyesT = firstChip.querySelector('[data-part="eyes"]')?.getAttribute("transform") ?? "";
    const glintT = firstChip.querySelector('[data-part="glint-left"]')?.getAttribute("transform") ?? "";

    expect(bodyT).toContain("rotate(");
    const eyesMatch = eyesT.match(/translate\((-?\d+\.\d+) (-?\d+\.\d+)\)/);
    const glintMatch = glintT.match(/translate\((-?\d+\.\d+) (-?\d+\.\d+)\)/);
    expect(eyesMatch).toBeTruthy();
    expect(glintMatch).toBeTruthy();
    // 鼠标在右上方（x=260 > 112, y=50 < 112）：eyes 与 glint 均向右上位移，且 glint:eyes ≈ 0.15:0.45 (1/3)。
    const eyesDx = Number(eyesMatch![1]);
    const eyesDy = Number(eyesMatch![2]);
    const glintDx = Number(glintMatch![1]);
    expect(eyesDx).toBeGreaterThan(0.5);
    expect(eyesDy).toBeLessThan(-0.1);
    expect(glintDx).toBeGreaterThan(0.15);
    expect(Math.abs(glintDx / eyesDx - 1 / 3)).toBeLessThan(0.08);
    expect(faceT).toContain("translate(");

    // 按压与回弹确认眨眼。
    dispatchPointer(row, "pointerdown", { clientX: 260, clientY: 50, button: 0 });
    flushRafFrames(3);
    dispatchPointer(window, "pointerup", { clientX: 260, clientY: 50 });
    flushRafFrames(6);

    // 移出后平滑回正并在收敛后自动停止 rAF、清理内联 transform。
    dispatchPointer(row, "pointerleave");
    expect(getBlobPointerTrackerStats().hasGlobalPointerMove).toBe(false);
    flushRafFrames(90);

    const settledStats = getBlobPointerTrackerStats();
    expect(settledStats.activeCount).toBe(0);
    expect(settledStats.hasRaf).toBe(false);
    expect(firstChip.querySelector('[data-part="body"]')?.getAttribute("transform")).toBeNull();
    expect(firstChip.querySelector('[data-part="eyes"]')?.getAttribute("transform")).toBeNull();

    // 卸载后零残留监听与注册。
    unmount();
    expect(getBlobPointerTrackerStats()).toEqual({
      registeredCount: 0,
      activeCount: 0,
      trackedElementCount: 0,
      hasRaf: false,
      hasGlobalPointerMove: false,
      hasWindowListeners: false,
    });
  });

  it("窗口失焦时立即停摆并清理内联 transform", () => {
    const { container } = render(<BlobAvatar id="blob-01" size={32} tier="hero" />);
    const chip = container.querySelector<HTMLElement>("[data-blob]")!;
    mockChipRect(chip);

    dispatchPointer(chip, "pointerenter", { clientX: 200, clientY: 120 });
    flushRafFrames(4);
    expect(getBlobPointerTrackerStats().hasRaf).toBe(true);
    expect(chip.querySelector('[data-part="body"]')?.getAttribute("transform")).toBeTruthy();

    fireEvent.blur(window);
    expect(getBlobPointerTrackerStats().activeCount).toBe(0);
    expect(getBlobPointerTrackerStats().hasRaf).toBe(false);
    expect(chip.querySelector('[data-part="body"]')?.getAttribute("transform")).toBeNull();
  });

  it("useChatBlobMotionState 按优先级派生 attention > error > done > tool > thinking > idle", () => {
    vi.useFakeTimers();
    let latestState = "";
    function Probe(props: ChatBlobMotionInput) {
      latestState = useChatBlobMotionState(props);
      return null;
    }

    const { rerender } = render(
      <Probe sessionKey="s1" streamStatus="idle" busy={false} hasAttention={false} messages={[]} />,
    );
    expect(latestState).toBe("idle");

    rerender(
      <Probe
        sessionKey="s1"
        streamStatus="streaming"
        busy={true}
        hasAttention={false}
        messages={[{ id: "a1", role: "assistant", createdAt: 1, status: "streaming", text: "思考中" }]}
      />,
    );
    expect(latestState).toBe("thinking");

    rerender(
      <Probe
        sessionKey="s1"
        streamStatus="streaming"
        busy={true}
        hasAttention={false}
        messages={[
          {
            id: "a1",
            role: "assistant",
            createdAt: 1,
            status: "streaming",
            tools: [{ tool_id: "t1", name: "read_file", status: "running", startedAt: 1 }],
          },
        ]}
      />,
    );
    expect(latestState).toBe("tool");

    rerender(
      <Probe sessionKey="s1" streamStatus="streaming" busy={true} hasAttention={true} messages={[]} />,
    );
    expect(latestState).toBe("attention");

    rerender(
      <Probe sessionKey="s1" streamStatus="complete" busy={false} hasAttention={false} messages={[]} />,
    );
    expect(latestState).toBe("done");

    act(() => {
      vi.advanceTimersByTime(550);
    });
    expect(latestState).toBe("idle");

    rerender(
      <Probe sessionKey="s1" streamStatus="error" busy={false} hasAttention={false} messages={[]} />,
    );
    expect(latestState).toBe("error");
    vi.useRealTimers();
  });

  it("全局 blobMotionModeAtom 同步写入根元素 data-blob-motion 属性", () => {
    const store = createStore();
    store.set(blobMotionModeAtom, "lively");
    expect(document.documentElement.dataset.blobMotion).toBe("lively");
    store.set(blobMotionModeAtom, "off");
    expect(document.documentElement.dataset.blobMotion).toBe("off");
    store.set(blobMotionModeAtom, "restrained");
    expect(document.documentElement.dataset.blobMotion).toBe("restrained");
  });

  it("遵循 prefers-reduced-motion: reduce 与 data-blob-motion=off 降级，不启动 rAF", () => {
    mockMatchMedia(true);
    const { container, rerender } = render(<BlobAvatar id="blob-01" size={32} tier="hero" />);
    const chip = container.querySelector<HTMLElement>("[data-blob]")!;
    mockChipRect(chip);

    fireEvent.pointerEnter(chip, { clientX: 200, clientY: 120 });
    expect(getBlobPointerTrackerStats().hasRaf).toBe(false);
    expect(getBlobPointerTrackerStats().activeCount).toBe(0);
    expect(chip.querySelector('[data-part="body"]')?.getAttribute("transform")).toBeNull();
    fireEvent.pointerLeave(chip);

    // 恢复系统动效但全局设置关闭动效。
    mockMatchMedia(false);
    document.documentElement.dataset.blobMotion = "off";
    rerender(<BlobAvatar id="blob-01" size={32} tier="hero" />);
    fireEvent.pointerEnter(chip, { clientX: 200, clientY: 120 });
    expect(getBlobPointerTrackerStats().hasRaf).toBe(false);
    expect(getBlobPointerTrackerStats().activeCount).toBe(0);
  });

  it("动效样式严格零硬编码色值、零 lucide-react、零 margin-left 动画", () => {
    const cssFiles = [
      "src/components/bots/blob-avatar.module.css",
      "src/components/app-shell/workbench-groups-pane.module.css",
      "src/routes/groups.module.css",
    ];
    for (const rel of cssFiles) {
      const css = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(css).not.toMatch(/\brgba?\s*\(/);
      expect(css).not.toMatch(/transition[^;]*margin-left/);
      expect(css).not.toMatch(/@keyframes[\s\S]*margin-left/);
    }

    const tsxFiles = [
      "src/components/bots/blob-avatar.tsx",
      "src/components/bots/blob-pointer-tracker.ts",
      "src/components/bots/use-blob-motion-state.ts",
    ];
    for (const rel of tsxFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("lucide-react");
    }
  });
});
