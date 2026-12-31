// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { getDefaultStore } from "jotai";
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AutoScrollOptions,
  ClientRect,
  DragCancelEvent,
  DragEndEvent,
  DragStartEvent,
  Modifiers,
} from "@dnd-kit/core";
import type { Transform } from "@dnd-kit/utilities";
import { groupRoomsSnapshotAtom, groupRoomSummariesAtom } from "@/stores/group-chat-ui";
import {
  RAIL_NAV_CONFIG_STORAGE_KEY,
  RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS,
  __resetRailNavOrderForTests,
  pinRailShortcut,
  unpinRailShortcut,
} from "@/lib/rail-nav-order";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  forgetRememberedChatSessions,
  resetTopTabMemoryForTests,
} from "./use-active-top-tab";

const railState = vi.hoisted(() => ({
  activeProfile: "default",
  preloadRoute: vi.fn(),
  statusOnline: true,
  statusLoading: false,
  gatewayState: "running" as string | undefined,
  pendingMemoryCount: 0,
  lastDndOnDragStart: null as null | ((event: DragStartEvent) => void),
  lastDndOnDragEnd: null as null | ((event: DragEndEvent) => void),
  lastDndOnDragCancel: null as null | ((event: DragCancelEvent) => void),
  lastDndModifiers: null as null | Modifiers,
  lastDndAutoScroll: null as null | boolean | AutoScrollOptions,
  sortableTransformById: {} as Record<string, Transform | null>,
}));

vi.mock("@dnd-kit/core", async () => {
  const actual = await vi.importActual<typeof import("@dnd-kit/core")>("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      railState.lastDndOnDragStart = props.onDragStart ?? null;
      railState.lastDndOnDragEnd = props.onDragEnd ?? null;
      railState.lastDndOnDragCancel = props.onDragCancel ?? null;
      railState.lastDndModifiers = props.modifiers ?? null;
      railState.lastDndAutoScroll = props.autoScroll ?? null;
      return <actual.DndContext {...props} />;
    },
  };
});

vi.mock("@dnd-kit/sortable", async () => {
  const actual = await vi.importActual<typeof import("@dnd-kit/sortable")>("@dnd-kit/sortable");
  return {
    ...actual,
    useSortable: (args: Parameters<typeof actual.useSortable>[0]) => {
      const result = actual.useSortable(args);
      const key = String(args.id);
      if (Object.prototype.hasOwnProperty.call(railState.sortableTransformById, key)) {
        return { ...result, transform: railState.sortableTransformById[key] };
      }
      return result;
    },
  };
});

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({
    data:
      railState.statusOnline && !railState.statusLoading
        ? { version: "1.0.9", gateway_state: railState.gatewayState }
        : undefined,
    isError: !railState.statusOnline && !railState.statusLoading,
    isLoading: railState.statusLoading,
  }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({
    data: { pendingCount: railState.pendingMemoryCount },
  }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => railState.activeProfile,
}));

vi.mock("@/lib/route-preload", () => ({
  preloadRoute: (path: string) => railState.preloadRoute(path),
}));

import {
  WorkbenchRailNav,
  createRestrictRailDragToZoneModifier,
  restrictRailDragToVerticalAxis,
} from "./workbench-rail-nav";

function StateProbe() {
  const location = useLocation();
  return (
    <>
      <div data-testid="location">{location.pathname}</div>
      <div data-testid="location-full">{`${location.pathname}${location.search}`}</div>
    </>
  );
}

function renderRail(initialPath = "/", activeRailView: "chats" | "agents" | "groups" = "chats") {
  const onSelectRailView = vi.fn();
  const view = render(
    <MemoryRouter initialEntries={[initialPath]}>
      <WorkbenchRailNav activeRailView={activeRailView} onSelectRailView={onSelectRailView} />
      <Routes>
        <Route path="*" element={<StateProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return { ...view, onSelectRailView };
}

describe("WorkbenchRailNav (H241 Scheme A Global Rail 1)", () => {
  beforeEach(() => {
    __resetRailNavOrderForTests();
    __resetUiStoreForTests();
    resetTopTabMemoryForTests();
    delete window.__HERMES_RUNTIME__;
    railState.activeProfile = "default";
    railState.preloadRoute.mockReset();
    railState.statusOnline = true;
    railState.statusLoading = false;
    railState.gatewayState = "running";
    railState.pendingMemoryCount = 0;
    railState.lastDndOnDragStart = null;
    railState.lastDndOnDragEnd = null;
    railState.lastDndOnDragCancel = null;
    railState.lastDndModifiers = null;
    railState.lastDndAutoScroll = null;
    railState.sortableTransformById = {};
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
    getDefaultStore().set(groupRoomsSnapshotAtom, undefined);
    getDefaultStore().set(groupRoomSummariesAtom, {});
    delete window.__HERMES_RUNTIME__;
    __resetRailNavOrderForTests();
    __resetUiStoreForTests();
  });

  it.each(["MacIntel", "Win32"])("leaves browser tabs alone and runs the five desktop view actions on %s", (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const mod = platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true };
    const { onSelectRailView } = renderRail("/common");
    for (const key of ["1", "2", "3", "4", "5"]) expect(fireEvent.keyDown(window, { key, ...mod })).toBe(true);
    expect(screen.getByTestId("location").textContent).toBe("/common");
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    for (const [key, path] of [["1", "/"], ["2", "/agents"], ["3", "/groups"], ["4", "/kanban"], ["5", "/artifacts"]]) {
      expect(fireEvent.keyDown(window, { key, ...mod })).toBe(false);
      expect(screen.getByTestId("location").textContent).toBe(path);
    }
    expect(onSelectRailView.mock.calls.map(([view]) => view)).toEqual(["chats", "agents", "groups"]);
  });

  it("renders 3-zone default order with 记忆星图 between 产物库 and 看板, two dividers, and removes retired 重启 button", () => {
    railState.pendingMemoryCount = 4;
    const { container } = renderRail("/");

    const orderedLabels = Array.from(container.querySelectorAll("[data-rail-item]")).map(
      (el) => el.getAttribute("aria-label"),
    );
    expect(orderedLabels).toEqual([
      "对话",
      "智能体",
      "群聊",
      "产物库",
      "记忆星图",
      "看板",
      "模型",
      "技能",
      "消息",
      "档案",
      "MCP",
      "配置",
      "高级",
    ]);

    const wikiBtn = screen.getByRole("button", { name: "记忆星图" });
    expect(wikiBtn.getAttribute("title")).toBe("记忆星图（Wander Memory）");

    // Hidden coming-soon 知识库 & retired bottom-left 重启 button are completely absent
    expect(screen.queryByRole("button", { name: /知识库/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "重启网关" })).toBeNull();
    expect(container.querySelector('[data-rail-action="restart-gateway"]')).toBeNull();
    expect(screen.queryByTestId("rail-advanced-status-dot")).toBeNull();

    // Two clean dividers separating Workbench / Shortcuts / System
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav.querySelectorAll('[data-testid="rail-group-divider"]')).toHaveLength(2);

    // Clicking 记忆星图 navigates to /knowledge
    fireEvent.click(wikiBtn);
    expect(screen.getByTestId("location").textContent).toBe("/knowledge");

    // Pending memory badge sits on 配置 by default
    expect(screen.getByTestId("nav-memory-pending-badge").textContent).toBe("4");

    // Clicking 配置 lands on /capabilities (NOT /models)
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location").textContent).toBe("/capabilities");

    // Clicking 高级 lands on /common
    fireEvent.click(screen.getByRole("button", { name: "高级" }));
    expect(screen.getByTestId("location").textContent).toBe("/common");
  });

  it("enforces mutually exclusive single highlight for pinned shortcuts (模型/技能 NEVER double-highlight 配置) and falls back cleanly on unpin", () => {
    const { container } = renderRail("/models");

    const activeButtons = () =>
      Array.from(container.querySelectorAll('[data-rail-item][data-active="true"]')).map((el) =>
        el.getAttribute("data-rail-item"),
      );

    expect(activeButtons()).toEqual(["shortcut:models"]);
    expect(screen.getByRole("button", { name: "模型" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBeNull();

    // Navigating to /subscriptions or /models/moa keeps ONLY 模型 highlighted
    cleanup();
    const subsView = renderRail("/subscriptions");
    expect(
      Array.from(subsView.container.querySelectorAll('[data-rail-item][data-active="true"]')).map(
        (el) => el.getAttribute("data-rail-item"),
      ),
    ).toEqual(["shortcut:models"]);

    // Unpinning 模型 immediately falls back to highlighting 配置 on /subscriptions
    act(() => {
      unpinRailShortcut("models");
    });
    expect(
      Array.from(subsView.container.querySelectorAll('[data-rail-item][data-active="true"]')).map(
        (el) => el.getAttribute("data-rail-item"),
      ),
    ).toEqual(["config"]);

    // Clicking 技能 highlights ONLY 技能 and NEVER 配置
    fireEvent.click(screen.getByRole("button", { name: "技能" }));
    expect(screen.getByTestId("location").textContent).toBe("/skills");
    expect(
      Array.from(subsView.container.querySelectorAll('[data-rail-item][data-active="true"]')).map(
        (el) => el.getAttribute("data-rail-item"),
      ),
    ).toEqual(["shortcut:skills"]);
  });

  it("routes pending memory badge to 记忆 shortcut when pinned instead of duplicating on 配置", () => {
    railState.pendingMemoryCount = 7;
    act(() => {
      pinRailShortcut("memory");
    });
    renderRail("/");

    const memoryBtn = screen.getByRole("button", { name: "记忆" });
    const configBtn = screen.getByRole("button", { name: "配置" });
    expect(memoryBtn.querySelector('[data-testid="nav-memory-pending-badge"]')?.textContent).toBe("7");
    expect(configBtn.querySelector('[data-testid="nav-memory-pending-badge"]')).toBeNull();
  });

  it("shows subtle error indicator dot on 高级 when backend is offline or gateway is errored", () => {
    railState.statusOnline = false;
    renderRail("/");
    const offlineDot = screen.getByTestId("rail-advanced-status-dot");
    expect(offlineDot.getAttribute("data-tone")).toBe("offline");
    expect(screen.getByRole("button", { name: "高级" }).getAttribute("title")).toContain("内核离线");

    cleanup();
    railState.statusOnline = true;
    railState.statusLoading = true;
    renderRail("/");
    expect(screen.queryByTestId("rail-advanced-status-dot")).toBeNull();

    cleanup();
    railState.statusOnline = true;
    railState.statusLoading = false;
    railState.gatewayState = "error";
    renderRail("/");
    const warnDot = screen.getByTestId("rail-advanced-status-dot");
    expect(warnDot.getAttribute("data-tone")).toBe("busy");
    expect(screen.getByRole("button", { name: "高级" }).getAttribute("title")).toContain("消息网关状态异常");
  });

  it("restricts DnD sorting to the middle shortcut zone, auto-heals legacy mixed orders, collapses to one divider when empty, and supports unpin/reset", () => {
    // Seed a legacy mixed order where 档案 was dragged between 配置 and 高级.
    window.localStorage.setItem(
      RAIL_NAV_CONFIG_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        order: [
          "chats",
          "agents",
          "groups",
          "artifacts",
          "kanban",
          "shortcut:models",
          "shortcut:skills",
          "shortcut:im",
          "shortcut:mcp",
          "config",
          "shortcut:profiles",
          "advanced",
        ],
        pinned: ["models", "skills", "im", "mcp", "profiles"],
      }),
    );

    const { container } = renderRail("/");

    const itemIds = () =>
      Array.from(container.querySelectorAll("[data-rail-item]")).map((el) =>
        el.getAttribute("data-rail-item"),
      );

    // Auto-healed back into 3 clean zones with 2 dividers.
    expect(itemIds()).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "knowledge",
      "kanban",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:mcp",
      "shortcut:profiles",
      "config",
      "advanced",
    ]);
    expect(screen.getAllByTestId("rail-group-divider")).toHaveLength(2);

    // Cross-zone drag attempts (top/bottom or shortcut->core) are ignored.
    act(() => {
      railState.lastDndOnDragEnd?.({
        active: { id: "config" },
        over: { id: "agents" },
      } as unknown as DragEndEvent);
      railState.lastDndOnDragEnd?.({
        active: { id: "shortcut:models" },
        over: { id: "config" },
      } as unknown as DragEndEvent);
    });
    expect(itemIds().slice(0, 6)).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "knowledge",
      "kanban",
    ]);
    expect(itemIds().slice(-2)).toEqual(["config", "advanced"]);

    // Dragging inside the middle shortcut zone reorders only shortcuts.
    act(() => {
      railState.lastDndOnDragEnd?.({
        active: { id: "shortcut:profiles" },
        over: { id: "shortcut:models" },
      } as unknown as DragEndEvent);
    });
    expect(itemIds().slice(6, 11)).toEqual([
      "shortcut:profiles",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:mcp",
    ]);

    // Right-click a pinned shortcut offers both "从主栏取消固定" and "恢复默认导航"
    fireEvent.contextMenu(screen.getByRole("button", { name: "模型" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "从主栏取消固定" }));
    expect(screen.queryByRole("button", { name: "模型" })).toBeNull();

    // Right-clicking core top/bottom items does NOT offer unpin, but keeps reset enabled.
    fireEvent.contextMenu(screen.getByRole("button", { name: "配置" }));
    expect(screen.queryByRole("menuitem", { name: "从主栏取消固定" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "恢复默认导航" }));

    expect(itemIds()).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "knowledge",
      "kanban",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:profiles",
      "shortcut:mcp",
      "config",
      "advanced",
    ]);

    // Unpinning every middle shortcut keeps exactly 1 divider between top workbench and bottom system.
    act(() => {
      for (const id of RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS) {
        unpinRailShortcut(id);
      }
    });
    expect(screen.getAllByTestId("rail-group-divider")).toHaveLength(1);
  });

  it("highlights 高级 (not 配置) when visiting /background or /security, and highlights 配置 (not 高级) on /mobile-access", () => {
    for (const route of ["/background", "/security"]) {
      cleanup();
      renderRail(route);
      const configBtn = screen.getByRole("button", { name: "配置" });
      const advancedBtn = screen.getByRole("button", { name: "高级" });
      expect(advancedBtn.getAttribute("data-active")).toBe("true");
      expect(advancedBtn.getAttribute("aria-current")).toBe("page");
      expect(configBtn.getAttribute("data-active")).toBeNull();
    }

    cleanup();
    const mobileView = renderRail("/mobile-access");
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "高级" }).getAttribute("data-active")).toBeNull();

    // Pinning connection must NOT claim /mobile-access; pinning mobile-access claims it exclusively
    act(() => {
      pinRailShortcut("connection");
    });
    expect(screen.getByRole("button", { name: "连接" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");

    act(() => {
      pinRailShortcut("mobile-access");
    });
    expect(
      Array.from(mobileView.container.querySelectorAll('[data-rail-item][data-active="true"]')).map(
        (el) => el.getAttribute("data-rail-item"),
      ),
    ).toEqual(["shortcut:mobile-access"]);
    const mobileShortcutBtn = screen.getByRole("button", { name: "手机" });
    expect(mobileShortcutBtn.getAttribute("title")).toBe("手机访问");
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBeNull();

    act(() => {
      unpinRailShortcut("mobile-access");
    });
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");
  });

  it("highlights 配置 on /wiki without memory collision while Level-1 记忆星图 stays dedicated to /knowledge", () => {
    const wikiView = renderRail("/wiki");
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "高级" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByRole("button", { name: "记忆星图" }).getAttribute("data-active")).toBeNull();

    act(() => {
      pinRailShortcut("memory");
    });
    expect(screen.getByRole("button", { name: "记忆" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");

    act(() => {
      unpinRailShortcut("memory");
    });
    expect(
      Array.from(wikiView.container.querySelectorAll('[data-rail-item][data-active="true"]')).map(
        (el) => el.getAttribute("data-rail-item"),
      ),
    ).toEqual(["config"]);
  });

  it("triggers one-shot icon hover animation on inactive items, suppresses on active/touch/reduced-motion/drag", () => {
    vi.useFakeTimers();
    renderRail("/");

    // Active button ("对话") does not replay hover icon motion
    const chatsBtn = screen.getByRole("button", { name: "对话" });
    const chatsIcon = chatsBtn.querySelector('[data-icon-anim="chats"]') as HTMLElement;
    fireEvent.pointerEnter(chatsBtn, { pointerType: "mouse" });
    expect(chatsIcon.getAttribute("data-icon-animating")).toBeNull();

    for (const [label, animId] of [
      ["智能体", "agents"],
      ["群聊", "groups"],
      ["产物库", "artifacts"],
      ["看板", "kanban"],
      ["模型", "shortcut:models"],
      ["技能", "shortcut:skills"],
      ["消息", "shortcut:im"],
      ["档案", "shortcut:profiles"],
      ["MCP", "shortcut:mcp"],
      ["配置", "config"],
      ["高级", "advanced"],
    ] as Array<[string, string]>) {
      const btn = screen.getByRole("button", { name: label });
      const iconWrap = btn.querySelector(`[data-icon-anim="${animId}"]`) as HTMLElement;
      expect(iconWrap).not.toBeNull();
      fireEvent.pointerEnter(btn, { pointerType: "mouse" });
      expect(iconWrap.getAttribute("data-icon-animating")).toBe("true");
      // Bubbled child SVG animationEnd must not prematurely cancel the container animation.
      const svgChild = iconWrap.querySelector("svg g > *") as Element | null;
      if (svgChild) {
        fireEvent.animationEnd(svgChild);
        expect(iconWrap.getAttribute("data-icon-animating")).toBe("true");
      }
      fireEvent.animationEnd(iconWrap);
      expect(iconWrap.getAttribute("data-icon-animating")).toBeNull();
    }

    // Touch does not trigger hover motion
    const agentsBtn = screen.getByRole("button", { name: "智能体" });
    const agentsIcon = agentsBtn.querySelector('[data-icon-anim="agents"]') as HTMLElement;
    const touchEnter = createEvent.pointerEnter(agentsBtn);
    Object.defineProperty(touchEnter, "pointerType", { value: "touch" });
    fireEvent(agentsBtn, touchEnter);
    expect(agentsIcon.getAttribute("data-icon-animating")).toBeNull();

    // Fallback timer clears animation state
    fireEvent.pointerEnter(agentsBtn, { pointerType: "mouse" });
    expect(agentsIcon.getAttribute("data-icon-animating")).toBe("true");
    act(() => {
      vi.advanceTimersByTime(550);
    });
    expect(agentsIcon.getAttribute("data-icon-animating")).toBeNull();

    // Dragging clears active hover motion
    fireEvent.pointerEnter(agentsBtn, { pointerType: "mouse" });
    act(() => {
      railState.lastDndOnDragStart?.({ active: { id: "shortcut:models" } } as unknown as DragStartEvent);
    });
    expect(agentsIcon.getAttribute("data-icon-animating")).toBeNull();
    act(() => {
      railState.lastDndOnDragCancel?.({ active: { id: "shortcut:models" } } as unknown as DragCancelEvent);
    });
  });

  it("declares token-driven styles and zero hardcoded color literals across rail CSS modules", () => {
    const cssFiles = [
      "src/components/app-shell/workbench-rail-nav.module.css",
      "src/components/app-shell/rail-shortcut-motion-config.module.css",
      "src/components/app-shell/rail-shortcut-motion-advanced.module.css",
    ];
    const mainCss = fs.readFileSync(path.resolve(process.cwd(), cssFiles[0]), "utf8");

    expect(mainCss).toContain("--rail-hover-duration: 140ms;");
    expect(mainCss).toContain("color-mix(in srgb, var(--h-sidebar-fg-active) 7%, transparent)");
    expect(mainCss).toContain("@media (max-height: 756px)");
    const shortViewportBlock =
      mainCss.match(/@media\s*\(max-height:\s*756px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(shortViewportBlock).toContain("height: 40px;");
    expect(mainCss).not.toContain('[data-icon-anim^="shortcut:"]');
    const railPrimaryBlock = mainCss.match(/\.railPrimary\s*\{[^}]*\}/)?.[0] ?? "";
    expect(railPrimaryBlock).toContain("overflow-x: hidden;");
    expect(railPrimaryBlock).toContain("overflow-y: auto;");

    for (const rel of cssFiles) {
      const css = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(css).toContain("@media (prefers-reduced-motion: reduce)");
      expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(css).not.toMatch(/\brgba?\s*\(/);
    }
  });

  it("remembers last chat route and group route across tab switches and clears on forget/profile/connection change", () => {
    renderRail("/tasks/sess-1?profile=work");

    // Switch away to 配置 (/capabilities)
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/capabilities");

    // Hovering 对话 preloads the remembered chat detail chunk
    railState.preloadRoute.mockReset();
    const chatsBtn = screen.getByRole("button", { name: "对话" });
    fireEvent.mouseEnter(chatsBtn);
    expect(railState.preloadRoute).toHaveBeenCalledWith("/tasks/sess-1?profile=work");

    // Clicking 对话 navigates straight back
    fireEvent.click(chatsBtn);
    expect(screen.getByTestId("location-full").textContent).toBe("/tasks/sess-1?profile=work");

    // Forgetting session falls back to /
    fireEvent.click(screen.getByRole("button", { name: "模型" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/models");
    forgetRememberedChatSessions(["sess-1"]);
    fireEvent.click(chatsBtn);
    expect(screen.getByTestId("location-full").textContent).toBe("/");

    // Explicit move to / is remembered
    cleanup();
    function NavControls() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate("/")}>
          新建对话
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={["/tasks/sess-2"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={vi.fn()} />
        <NavControls />
        <Routes>
          <Route path="*" element={<StateProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "新建对话" }));
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/capabilities");
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/");

    // Group room memory survives switching to 配置
    cleanup();
    renderRail("/groups/room-pricing", "groups");
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/capabilities");
    fireEvent.click(screen.getByRole("button", { name: "群聊" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/groups/room-pricing");
  });

  it("ignores removed and disbanded rooms when showing group activity", () => {
    const store = getDefaultStore();
    const room = { room_id: "a", name: "A", members: [], revision: 1, created_at: 1, updated_at: 1 };
    store.set(groupRoomsSnapshotAtom, [room]);
    store.set(groupRoomSummariesAtom, {
      a: { roomId: "a", working: true, pendingCount: 0, blocked: false, updatedAt: 1 },
      gone: { roomId: "gone", working: false, pendingCount: 1, blocked: true, updatedAt: 1 },
    });
    renderRail();
    expect(screen.getByTestId("rail-groups-live-dot").dataset.tone).toBe("working");
    act(() => store.set(groupRoomsSnapshotAtom, [{ ...room, disbanded_at: 42 }]));
    expect(screen.queryByTestId("rail-groups-live-dot")).toBeNull();
  });

  it("restricts rail drag to the vertical axis within the shortcut zone intersection and disables horizontal auto-scroll", () => {
    renderRail("/");

    expect(railState.lastDndModifiers).toHaveLength(1);
    expect(railState.lastDndAutoScroll).toMatchObject({
      threshold: { x: 0, y: 0.2 },
    });

    const modifier = restrictRailDragToVerticalAxis;
    const railRect: ClientRect = {
      top: 40,
      bottom: 640,
      left: 0,
      right: 72,
      width: 72,
      height: 600,
    };
    const slotRect: ClientRect = {
      top: 300,
      bottom: 348,
      left: 0,
      right: 72,
      width: 72,
      height: 48,
    };
    const baseArgs = {
      activatorEvent: null,
      active: null,
      activeNodeRect: slotRect,
      draggingNodeRect: slotRect,
      containerNodeRect: slotRect,
      over: null,
      overlayNodeRect: null,
      scrollableAncestors: [],
      scrollableAncestorRects: [railRect],
      windowRect: null,
    };

    // Legacy restrictRailDragToVerticalAxis export stays backward compatible
    expect(
      modifier({
        ...baseArgs,
        transform: { x: 120, y: 36, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 36, scaleX: 1, scaleY: 1 });
    expect(
      modifier({
        ...baseArgs,
        transform: { x: -180, y: -500, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: -260, scaleX: 1, scaleY: 1 });
    expect(
      modifier({
        ...baseArgs,
        transform: { x: 160, y: 500, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 292, scaleX: 1, scaleY: 1 });
    expect(
      modifier({
        ...baseArgs,
        scrollableAncestorRects: [],
        containerNodeRect: railRect,
        transform: { x: 120, y: 500, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 292, scaleX: 1, scaleY: 1 });
    expect(
      modifier({
        ...baseArgs,
        draggingNodeRect: null,
        scrollableAncestorRects: [],
        containerNodeRect: null,
        transform: { x: 120, y: 36, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 36, scaleX: 1, scaleY: 1 });

    // Zone-clamped modifier intersects shortcutZoneRect with scrollable nav rect
    const zoneRect: ClientRect = {
      top: 240,
      bottom: 496,
      left: 0,
      right: 72,
      width: 72,
      height: 256,
    };
    const zoneModifier = createRestrictRailDragToZoneModifier(() => zoneRect);
    expect(
      zoneModifier({
        ...baseArgs,
        transform: { x: 160, y: -300, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: -60, scaleX: 1, scaleY: 1 });
    expect(
      zoneModifier({
        ...baseArgs,
        transform: { x: 160, y: 300, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 148, scaleX: 1, scaleY: 1 });

    // Short scrolling viewport: intersection restricts bottom to scroll nav bottom
    const shortNavRect: ClientRect = {
      top: 40,
      bottom: 360,
      left: 0,
      right: 72,
      width: 72,
      height: 320,
    };
    expect(
      zoneModifier({
        ...baseArgs,
        scrollableAncestorRects: [shortNavRect],
        transform: { x: 40, y: 300, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 12, scaleX: 1, scaleY: 1 });

    // Very short viewport where visible intersection height < dragged slot height (minY > maxY):
    // must still pin top to bounds.top instead of letting y pass through unclamped.
    const tinyClippedZone: ClientRect = {
      top: 317,
      bottom: 533,
      left: 0,
      right: 72,
      width: 72,
      height: 216,
    };
    const tinyNavRect: ClientRect = {
      top: 48,
      bottom: 352,
      left: 0,
      right: 72,
      width: 72,
      height: 304,
    };
    const tinySlotRect: ClientRect = {
      top: 317,
      bottom: 357,
      left: 0,
      right: 72,
      width: 72,
      height: 40,
    };
    const tinyZoneModifier = createRestrictRailDragToZoneModifier(() => tinyClippedZone);
    expect(
      tinyZoneModifier({
        ...baseArgs,
        draggingNodeRect: tinySlotRect,
        scrollableAncestorRects: [tinyNavRect],
        transform: { x: 80, y: -220, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1 });

    // Top-edge clipped case (zoneRect.top < scrollBounds.top && zoneRect.bottom <= scrollBounds.bottom)
    // where minY > maxY: must fall back to zoneRect bounds so trailing item never crosses zoneRect.bottom.
    const topClippedZone: ClientRect = {
      top: -80,
      bottom: 80,
      left: 0,
      right: 72,
      width: 72,
      height: 160,
    };
    const topClippedSlot: ClientRect = {
      top: 40,
      bottom: 80,
      left: 0,
      right: 72,
      width: 72,
      height: 40,
    };
    const topClippedModifier = createRestrictRailDragToZoneModifier(() => topClippedZone);
    expect(
      topClippedModifier({
        ...baseArgs,
        draggingNodeRect: topClippedSlot,
        scrollableAncestorRects: [tinyNavRect],
        transform: { x: 40, y: 120, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1 });
    expect(
      topClippedModifier({
        ...baseArgs,
        draggingNodeRect: topClippedSlot,
        scrollableAncestorRects: [tinyNavRect],
        transform: { x: 40, y: -200, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: -120, scaleX: 1, scaleY: 1 });

    // Live mounted modifier uses the rendered [data-rail-zone="shortcuts"] DOM element
    const zoneEl = document.querySelector('[data-rail-zone="shortcuts"]') as HTMLElement;
    vi.spyOn(zoneEl, "getBoundingClientRect").mockReturnValue(zoneRect as DOMRect);
    expect(
      railState.lastDndModifiers![0]({
        ...baseArgs,
        transform: { x: 160, y: -300, scaleX: 1, scaleY: 1 },
      }),
    ).toEqual({ x: 0, y: -60, scaleX: 1, scaleY: 1 });
  });

  it("defensively clamps SortableRailButton transform x to 0 while preserving vertical y offset", () => {
    railState.sortableTransformById["shortcut:im"] = {
      x: 120,
      y: 36,
      scaleX: 1,
      scaleY: 1,
    };

    renderRail("/");

    const imButton = screen.getByRole("button", { name: "消息" });
    const itemWrap = imButton.parentElement as HTMLElement;
    expect(itemWrap.style.transform).toContain("translate3d(0px, 36px, 0)");
    expect(itemWrap.style.transform).not.toContain("120px");
  });
});
