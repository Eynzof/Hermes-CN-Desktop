// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextInventoryResult } from "@hermes/protocol";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  state: undefined as unknown,
  isError: false,
  refetch: vi.fn(),
  save: vi.fn(),
  flip: vi.fn(),
}));
vi.mock("@/hooks/use-context-inventory", () => ({
  useContextInventory: () => ({ state: mocks.state, isError: mocks.isError, refetch: mocks.refetch }),
  useContextItemText: (_session: string, item: string) => ({ data: { text: `原文 ${item}`, masked: true }, isError: false }),
  useSaveCompressionThreshold: () => ({ mutate: mocks.save, isPending: false, isError: false }),
}));
vi.mock("@/hooks/use-context-toggles", () => ({
  useContextToggles: () => ({
    toggleFor: (item: { kind: string }) => item.kind === "skill" ? { on: true, pending: false, flip: mocks.flip } : null,
    closedToolsets: [],
    error: "",
  }),
}));
vi.mock("@/hooks/use-config", () => ({ useConfig: () => ({ data: { compression: { threshold: 0.5 } } }) }));

import { ContextAnalyzer } from "./context-analyzer";

const data = ContextInventoryResult.parse({
  status: "ready",
  context_max: 200_000,
  context_used: 13_000,
  groups: [
    { id: "skills", tokens: 60, items: [
      { id: "skill:small", kind: "skill", name: "small", tokens: 10, has_text: true, on_demand_tokens: 900 },
      { id: "skill:large", kind: "skill", name: "large", tokens: 50, has_text: true, on_demand_tokens: 900 },
    ] },
  ],
  compression: { enabled: true, threshold_tokens: 150_000, min_threshold_percent: 75, count: 0, last_at: null },
});

let root: Root;
let host: HTMLElement;
function Path() { const { pathname, search } = useLocation(); return <output>{pathname + search}</output>; }
function render(busy = false, onCompress?: () => Promise<void>) {
  act(() => root.render(
    <MemoryRouter>
      <ContextAnalyzer inspector={{ key: "k", resolveSession: async () => "s", onCompress }} busy={busy} fallback={<b>简单占用</b>} />
      <Path />
    </MemoryRouter>,
  ));
}
const button = (label: string) => [...host.querySelectorAll("button")]
  .find((node) => node.getAttribute("aria-label") === label || node.textContent?.includes(label))!;
const click = async (label: string) => act(async () => button(label).click());

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isError = false;
  mocks.state = { status: "ready", detailed: true, sessionId: "s", data };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("ContextAnalyzer", () => {
  it("lists a category's items largest first, with their switch", async () => {
    render();
    await click("技能");
    const names = [...host.querySelectorAll('[aria-label^="看「"]')].map((node) => node.getAttribute("aria-label"));
    expect(names).toEqual(["看「large」的原文", "看「small」的原文"]);
    await act(async () => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    expect(mocks.flip).toHaveBeenCalledTimes(1);
  });

  it("jumps to the skill on the skills page", async () => {
    render();
    await click("技能");
    await click("打开「large」所在的页面");
    expect(host.querySelector("output")!.textContent).toBe("/skills?skill=large");
  });

  it("separates what is sent at startup from what loads on use", async () => {
    render();
    await click("技能");
    await click("看「large」的原文");
    expect(host.querySelector("pre")!.textContent).toBe("原文 skill:large");
    expect(host.textContent).toContain("密钥和令牌已经遮住");
    await click("调用时加载");
    expect(host.querySelector("pre")!.textContent).toBe("原文 skill_file:large");
    expect(host.textContent).toContain("现在不在上下文里");
  });

  it("shows the threshold the kernel really uses, not a lower configured one", () => {
    render();
    const select = host.querySelector("select")!;
    expect(select.value).toBe("75");
    expect([...select.options].map((option) => option.value)).toEqual(["75", "80", "85", "90"]);
  });

  it("offers compaction only for a conversation, and not mid-reply", () => {
    render();
    expect(button("立即压缩")).toBeUndefined();
    render(true, async () => {});
    expect(button("立即压缩").disabled).toBe(true);
  });

  it("shows totals without expanding on a kernel that has no items", () => {
    mocks.state = { status: "ready", detailed: false, sessionId: "s", data: { ...data, compression: null, groups: [{ id: "skills", tokens: 60, items: [] }] } };
    render();
    expect(host.querySelectorAll("[aria-expanded]")).toHaveLength(0);
    expect(host.textContent).toContain("更新 Hermes 后可以看到每一项");
  });

  it("keeps the simple reading when there is nothing to analyse", () => {
    mocks.state = { status: "unsupported" };
    render();
    expect(host.textContent).toContain("简单占用");
    expect(host.textContent).toContain("更新 Hermes 后可以看到");
  });

  it("refreshes the inventory after saving a new compression threshold even without onSettingsChanged", async () => {
    mocks.save.mockImplementation((_percent: number, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    render();
    const select = host.querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      select.value = "85";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(mocks.save).toHaveBeenCalledWith(85, expect.objectContaining({ onSuccess: expect.any(Function) }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });

  it("calls onSettingsChanged after saving a new compression threshold when provided", async () => {
    const onSettingsChanged = vi.fn();
    mocks.save.mockImplementation((_percent: number, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    act(() => root.render(
      <MemoryRouter>
        <ContextAnalyzer
          inspector={{ key: "k", resolveSession: async () => "s", onSettingsChanged }}
          busy={false}
          fallback={<b>简单占用</b>}
        />
        <Path />
      </MemoryRouter>,
    ));
    const select = host.querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      select.value = "85";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onSettingsChanged).toHaveBeenCalledTimes(1);
    expect(mocks.refetch).not.toHaveBeenCalled();
  });

  it("uses normal speed collapsibles and transitions smoothly when toggling categories and deferred tools", async () => {
    vi.useFakeTimers();
    const origGetComputedStyle = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => ({
      ...origGetComputedStyle(el),
      transitionDuration: "0.2s, 0.2s",
    }));
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    mocks.state = {
      status: "ready",
      detailed: true,
      sessionId: "s",
      data: ContextInventoryResult.parse({
        ...data,
        groups: [
          ...data.groups,
          { id: "tools", tokens: 120, items: [{ id: "tool:web", kind: "toolset", name: "web", tokens: 120, has_text: true }] },
        ],
        deferred: [{ id: "deferred:browser", kind: "tool", name: "browser_open", tokens: 90, has_text: true }],
      }),
    };

    try {
      render();
      const chevrons = [...host.querySelectorAll("[data-collapsible-chevron]")];
      expect(chevrons.length).toBeGreaterThanOrEqual(3);
      for (const chevron of chevrons) {
        expect(chevron.getAttribute("data-speed")).toBe("normal");
        expect(chevron.getAttribute("data-open")).toBe("false");
      }

      // Click "技能" -> mounts at 0fr, then double-rAF reveals to data-open="true"
      await click("技能");
      const skillsPanel = host.querySelector("[data-collapsible]")!;
      expect(skillsPanel.getAttribute("data-speed")).toBe("normal");
      expect(skillsPanel.getAttribute("data-open")).toBe("false");
      expect(button("技能").querySelector("[data-collapsible-chevron]")?.getAttribute("data-open")).toBe("true");

      act(() => {
        rafQueue.shift()?.(16);
      });
      expect(skillsPanel.getAttribute("data-open")).toBe("false");

      act(() => {
        rafQueue.shift()?.(32);
      });
      expect(skillsPanel.getAttribute("data-open")).toBe("true");

      // Switch to "用到才加载" -> previous panel starts closing while deferred opens
      await click("用到才加载");
      expect(skillsPanel.getAttribute("data-open")).toBe("false");
      const panels = [...host.querySelectorAll("[data-collapsible]")];
      expect(panels).toHaveLength(2);
      const deferredPanel = panels[1]!;
      expect(deferredPanel.getAttribute("data-speed")).toBe("normal");
      expect(deferredPanel.getAttribute("data-open")).toBe("false");

      act(() => {
        rafQueue.shift()?.(48);
        rafQueue.shift()?.(64);
      });
      expect(deferredPanel.getAttribute("data-open")).toBe("true");

      // After 260ms fallback, previous category unmounts while deferred stays open
      act(() => {
        vi.advanceTimersByTime(260);
      });
      expect(host.querySelectorAll("[data-collapsible]")).toHaveLength(1);
      expect(host.querySelector("[data-collapsible]")?.getAttribute("data-open")).toBe("true");
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
