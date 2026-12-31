// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextInventoryResult } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";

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

  it("uses normal speed collapsibles and transitions smoothly via Monoid Move rAF when toggling categories and deferred tools", async () => {
    let now = 1_000;
    let nextRafId = 1;
    const rafMap = new Map<number, FrameRequestCallback>();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextRafId++;
      rafMap.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafMap.delete(id);
    });
    const stepRaf = (dtMs: number) => {
      now += dtMs;
      const batch = Array.from(rafMap.values());
      rafMap.clear();
      batch.forEach((cb) => cb(now));
    };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.parentElement?.hasAttribute("data-collapsible")) {
        return { top: 0, left: 0, bottom: 160, right: 320, width: 320, height: 160, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      if (this.hasAttribute("data-collapsible")) {
        const h = Number.parseFloat(this.style.height);
        const resolved = Number.isFinite(h) ? h : 160;
        return { top: 0, left: 0, bottom: resolved, right: 320, width: 320, height: resolved, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      return { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });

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

      // Click "技能" -> mounts synchronously at 0px in "opening" state, moves immediately on frame 1 (no double-rAF dead wait)
      await click("技能");
      const skillsPanel = host.querySelector<HTMLElement>("[data-collapsible]")!;
      expect(skillsPanel.getAttribute("data-speed")).toBe("normal");
      expect(skillsPanel.getAttribute("data-state")).toBe("opening");
      expect(skillsPanel.getAttribute("data-open")).toBe("true");
      expect(skillsPanel.getAttribute("data-duration-ms")).toBe("300");
      expect(skillsPanel.style.height).toBe("0px");
      expect(button("技能").querySelector("[data-collapsible-chevron]")?.getAttribute("data-open")).toBe("true");

      act(() => {
        stepRaf(16);
      });
      expect(Number.parseFloat(skillsPanel.style.height)).toBeGreaterThan(0);

      act(() => {
        stepRaf(300);
      });
      expect(skillsPanel.getAttribute("data-state")).toBe("open");
      expect(skillsPanel.style.height).toBe("auto");

      // Switch to "用到才加载" -> previous panel stays mounted while closing and deferred opens smoothly
      await click("用到才加载");
      expect(skillsPanel.getAttribute("data-state")).toBe("closing");
      expect(skillsPanel.getAttribute("data-open")).toBe("false");
      expect(skillsPanel.hasAttribute("inert")).toBe(true);
      const panels = [...host.querySelectorAll<HTMLElement>("[data-collapsible]")];
      expect(panels).toHaveLength(2);
      const deferredPanel = panels[1]!;
      expect(deferredPanel.getAttribute("data-speed")).toBe("normal");
      expect(deferredPanel.getAttribute("data-state")).toBe("opening");
      expect(deferredPanel.getAttribute("data-open")).toBe("true");

      // Mid-flight: both panels stay mounted
      act(() => {
        stepRaf(150);
      });
      expect(host.querySelectorAll("[data-collapsible]")).toHaveLength(2);

      // After Monoid Move(160px -> 300ms) completes, previous category unmounts while deferred settles open
      act(() => {
        stepRaf(160);
      });
      expect(host.querySelectorAll("[data-collapsible]")).toHaveLength(1);
      expect(host.querySelector("[data-collapsible]")?.getAttribute("data-state")).toBe("open");
      expect(host.querySelector("[data-collapsible]")?.getAttribute("data-open")).toBe("true");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("unlocks MCP/memory links for same-profile sessions and shows a clear Chinese hint for cross-profile sessions", async () => {
    mocks.state = {
      status: "ready",
      detailed: true,
      sessionId: "s",
      data: ContextInventoryResult.parse({
        ...data,
        groups: [
          { id: "mcp", tokens: 80, items: [{ id: "mcp:github", kind: "mcp_server", name: "github", tokens: 80, has_text: true }] },
          { id: "memory", tokens: 40, items: [{ id: "memory:main", kind: "memory", name: "MEMORY.md", tokens: 40, has_text: true }] },
        ],
      }),
    };

    const sameStore = createStore();
    sameStore.set(activeProfileAtom, "master");
    act(() => root.render(
      <JotaiProvider store={sameStore}>
        <MemoryRouter>
          <ContextAnalyzer
            inspector={{ key: "master:s", resolveSession: async () => "s", profile: "master" }}
            busy={false}
            fallback={<b>简单占用</b>}
          />
          <Path />
        </MemoryRouter>
      </JotaiProvider>,
    ));
    await click("MCP 工具");
    expect(host.querySelector('[data-testid="context-cross-profile-hint"]')).toBeNull();
    await click("打开「MCP · github」所在的页面");
    expect(host.querySelector("output")!.textContent).toBe("/mcp?server=github");

    const crossStore = createStore();
    crossStore.set(activeProfileAtom, "master");
    act(() => root.render(
      <JotaiProvider store={crossStore}>
        <MemoryRouter>
          <ContextAnalyzer
            inspector={{ key: "default:s", resolveSession: async () => "s", profile: "default" }}
            busy={false}
            fallback={<b>简单占用</b>}
          />
          <Path />
        </MemoryRouter>
      </JotaiProvider>,
    ));
    expect(host.querySelector('[data-testid="context-cross-profile-hint"]')?.textContent).toContain(
      "默认档案",
    );
    expect(button("打开「MCP · github」所在的页面")).toBeUndefined();
  });
});
