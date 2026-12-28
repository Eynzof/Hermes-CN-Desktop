// @vitest-environment jsdom
import fs from "node:fs";
import { getDefaultStore } from "jotai";
import { groupRoomsSnapshotAtom, groupRoomSummariesAtom } from "@/stores/group-chat-ui";
import path from "node:path";
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DragCancelEvent, DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { __resetRailNavOrderForTests } from "@/lib/rail-nav-order";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  forgetRememberedChatSessions,
  resetTopTabMemoryForTests,
} from "./use-active-top-tab";

const railState = vi.hoisted(() => ({
  activeProfile: "default",
  preloadRoute: vi.fn(),
  restartGateway: vi.fn(),
  restartPhase: "idle" as "idle" | "restarting" | "success" | "error",
  restartBusy: false,
  statusOnline: true,
  pendingMemoryCount: 0,
  lastDndOnDragStart: null as null | ((event: DragStartEvent) => void),
  lastDndOnDragEnd: null as null | ((event: DragEndEvent) => void),
  lastDndOnDragCancel: null as null | ((event: DragCancelEvent) => void),
}));

vi.mock("@dnd-kit/core", async () => {
  const actual = await vi.importActual<typeof import("@dnd-kit/core")>("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      railState.lastDndOnDragStart = props.onDragStart ?? null;
      railState.lastDndOnDragEnd = props.onDragEnd ?? null;
      railState.lastDndOnDragCancel = props.onDragCancel ?? null;
      return <actual.DndContext {...props} />;
    },
  };
});

vi.mock("@/hooks/use-gateway-restart", () => ({
  useGatewayRestartAction: () => ({
    restart: railState.restartGateway,
    phase: railState.restartPhase,
    busy: railState.restartBusy,
    locked: railState.restartBusy,
    message: null,
  }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({
    data: railState.statusOnline ? { version: "1.0.6" } : undefined,
    isError: !railState.statusOnline,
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

import { WorkbenchRailNav } from "./workbench-rail-nav";

function StateProbe() {
  const location = useLocation();
  return (
    <>
      <div data-testid="location">{location.pathname}</div>
      <div data-testid="location-full">{`${location.pathname}${location.search}`}</div>
    </>
  );
}

function renderRail(initialPath = "/") {
  const onSelectRailView = vi.fn();
  const view = render(
    <MemoryRouter initialEntries={[initialPath]}>
      <WorkbenchRailNav activeRailView="chats" onSelectRailView={onSelectRailView} />
      <Routes>
        <Route path="*" element={<StateProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return { ...view, onSelectRailView };
}

describe("WorkbenchRailNav (Global Rail 1)", () => {
  beforeEach(() => {
    __resetRailNavOrderForTests();
    __resetUiStoreForTests();
    resetTopTabMemoryForTests();
    delete window.__HERMES_RUNTIME__;
    railState.activeProfile = "default";
    railState.preloadRoute.mockReset();
    railState.restartGateway.mockReset();
    railState.restartPhase = "idle";
    railState.restartBusy = false;
    railState.statusOnline = true;
    railState.pendingMemoryCount = 0;
    railState.lastDndOnDragStart = null;
    railState.lastDndOnDragEnd = null;
    railState.lastDndOnDragCancel = null;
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

  it("renders all 7 (5+2) global nav items with gear icon on 高级 and ONLY 重启 at the bottom (no 设置 button)", () => {
    railState.pendingMemoryCount = 4;
    renderRail("/");

    for (const label of ["对话", "智能体", "群聊", "看板", "产物库", "配置", "高级"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "项目" })).toBeNull();
    expect(screen.getByTestId("nav-memory-pending-badge").textContent).toBe("4");

    // 高级 uses the @hermes/icons Settings gear icon
    const advancedBtn = screen.getByRole("button", { name: "高级" });
    expect(advancedBtn.querySelector('[data-hermes-icon="ui-settings"]')).not.toBeNull();

    // Bottom utility section has ONLY 重启 with live kernel dot (no 设置 or 更新)
    const restartBtn = screen.getByRole("button", { name: "重启网关" });
    expect(restartBtn.getAttribute("title")).toContain("内核在线");
    expect(screen.getByTestId("rail-kernel-status-dot").getAttribute("data-tone")).toBe("online");
    expect(screen.queryByRole("button", { name: "设置" })).toBeNull();
    expect(screen.queryByRole("button", { name: "软件更新" })).toBeNull();

    fireEvent.click(restartBtn);
    expect(railState.restartGateway).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location").textContent).toBe("/models");

    fireEvent.click(screen.getByRole("button", { name: "高级" }));
    expect(screen.getByTestId("location").textContent).toBe("/common");
  });

  it("supports vertical DnD sorting with localStorage persistence and right-click reset", () => {
    const { container } = renderRail("/");

    act(() => {
      railState.lastDndOnDragEnd?.({
        active: { id: "config" },
        over: { id: "agents" },
      } as unknown as DragEndEvent);
    });

    const ordered = Array.from(container.querySelectorAll("[data-rail-item]")).map((el) =>
      el.getAttribute("data-rail-item"),
    );
    expect(ordered.slice(0, 3)).toEqual(["chats", "config", "agents"]);

    // Right-click any item opens context menu with "恢复默认顺序"
    fireEvent.contextMenu(screen.getByRole("button", { name: "配置" }));
    const resetItem = screen.getByRole("menuitem", { name: "恢复默认顺序" });
    fireEvent.click(resetItem);

    const restored = Array.from(container.querySelectorAll("[data-rail-item]")).map((el) =>
      el.getAttribute("data-rail-item"),
    );
    expect(restored).toEqual([
      "chats",
      "agents",
      "groups",
      "kanban",
      "artifacts",
      "config",
      "advanced",
    ]);
  });

  it("keeps fixed dual-rail sidebar without floating toggle when re-clicking the active item", () => {
    const { onSelectRailView } = renderRail("/");
    const chatsBtn = screen.getByRole("button", { name: "对话" });
    expect(chatsBtn.getAttribute("title")).toBe("对话");

    fireEvent.click(chatsBtn);
    expect(onSelectRailView).toHaveBeenCalledWith("chats");
    expect(screen.queryByTestId("rail-collapsed-logo")).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("highlights 高级 (not 配置) when visiting /background or /security", () => {
    renderRail("/background");

    const configBtn = screen.getByRole("button", { name: "配置" });
    const advancedBtn = screen.getByRole("button", { name: "高级" });
    expect(advancedBtn.getAttribute("data-active")).toBe("true");
    expect(advancedBtn.getAttribute("aria-current")).toBe("page");
    expect(configBtn.getAttribute("data-active")).toBeNull();
    expect(configBtn.getAttribute("aria-current")).toBeNull();

    cleanup();
    renderRail("/security");
    expect(screen.getByRole("button", { name: "高级" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBeNull();
  });

  it("triggers one-shot icon hover animation on inactive primary, config/advanced, and restart buttons, but stays still on the active button", () => {
    renderRail("/");

    // Active button ("对话") does not replay hover icon motion
    const chatsBtn = screen.getByRole("button", { name: "对话" });
    const chatsIcon = chatsBtn.querySelector('[data-icon-anim="chats"]') as HTMLElement;
    expect(chatsIcon).not.toBeNull();
    fireEvent.pointerEnter(chatsBtn, { pointerType: "mouse" });
    expect(chatsIcon.getAttribute("data-icon-animating")).toBeNull();

    // All remaining 4 top entries, 2 config/advanced entries, and bottom restart button trigger once
    const inactiveEntries: Array<[string, string]> = [
      ["智能体", "agents"],
      ["群聊", "groups"],
      ["看板", "kanban"],
      ["产物库", "artifacts"],
      ["配置", "config"],
      ["高级", "advanced"],
      ["重启网关", "restart-gateway"],
    ];

    for (const [label, animId] of inactiveEntries) {
      const btn = screen.getByRole("button", { name: label });
      const iconWrap = btn.querySelector(`[data-icon-anim="${animId}"]`) as HTMLElement;
      expect(iconWrap).not.toBeNull();
      expect(iconWrap.getAttribute("data-icon-animating")).toBeNull();

      fireEvent.pointerEnter(btn, { pointerType: "mouse" });
      expect(iconWrap.getAttribute("data-icon-animating")).toBe("true");

      // Bubbled animationEnd from inner SVG does not cut off wrapper animation early
      const innerSvg = iconWrap.querySelector("svg")!;
      fireEvent.animationEnd(innerSvg);
      expect(iconWrap.getAttribute("data-icon-animating")).toBe("true");

      // Wrapper animationEnd completes and resets cleanly
      fireEvent.animationEnd(iconWrap);
      expect(iconWrap.getAttribute("data-icon-animating")).toBeNull();
    }

    // Navigating away makes "对话" inactive and eligible for hover icon motion
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");
    expect(chatsBtn.getAttribute("data-active")).toBeNull();

    fireEvent.pointerEnter(chatsBtn, { pointerType: "mouse" });
    expect(chatsIcon.getAttribute("data-icon-animating")).toBe("true");
    fireEvent.animationEnd(chatsIcon);
    expect(chatsIcon.getAttribute("data-icon-animating")).toBeNull();
  });

  it("suppresses hover icon motion on touch, reduced motion, busy restart, and active rail drag", () => {
    vi.useFakeTimers();
    renderRail("/");

    const agentsBtn = screen.getByRole("button", { name: "智能体" });
    const agentsIcon = agentsBtn.querySelector('[data-icon-anim="agents"]') as HTMLElement;

    // Touch pointers do not trigger mouse hover icon animations
    const touchEnter = createEvent.pointerEnter(agentsBtn);
    Object.defineProperty(touchEnter, "pointerType", { value: "touch" });
    fireEvent(agentsBtn, touchEnter);
    expect(agentsIcon.getAttribute("data-icon-animating")).toBeNull();

    // Mouse enter triggers and clears via fallback timer if animationend does not fire
    fireEvent.pointerEnter(agentsBtn, { pointerType: "mouse" });
    expect(agentsIcon.getAttribute("data-icon-animating")).toBe("true");
    act(() => {
      vi.advanceTimersByTime(550);
    });
    expect(agentsIcon.getAttribute("data-icon-animating")).toBeNull();

    // Dragging suppresses rail hover states and clears running icon motion
    const rail = screen.getByTestId("workbench-rail-nav");
    fireEvent.pointerEnter(agentsBtn, { pointerType: "mouse" });
    expect(agentsIcon.getAttribute("data-icon-animating")).toBe("true");
    act(() => {
      railState.lastDndOnDragStart?.({ active: { id: "agents" } } as unknown as DragStartEvent);
    });
    expect(rail.getAttribute("data-dragging")).toBe("true");
    expect(agentsIcon.getAttribute("data-icon-animating")).toBeNull();

    fireEvent.pointerEnter(screen.getByRole("button", { name: "看板" }), { pointerType: "mouse" });
    expect(
      screen
        .getByRole("button", { name: "看板" })
        .querySelector('[data-icon-anim="kanban"]')
        ?.getAttribute("data-icon-animating"),
    ).toBeNull();

    act(() => {
      railState.lastDndOnDragCancel?.({ active: { id: "agents" } } as unknown as DragCancelEvent);
    });
    expect(rail.getAttribute("data-dragging")).toBeNull();

    // prefers-reduced-motion: reduce suppresses icon motion trigger
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      fireEvent.pointerEnter(agentsBtn, { pointerType: "mouse" });
      expect(agentsIcon.getAttribute("data-icon-animating")).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("keeps busy restart button spinning without hover icon conflict", () => {
    railState.restartBusy = true;
    railState.restartPhase = "restarting";
    renderRail("/");

    const restartBtn = screen.getByRole("button", { name: "重启网关" });
    const restartIcon = restartBtn.querySelector('[data-icon-anim="restart-gateway"]') as HTMLElement;
    expect(restartBtn.hasAttribute("disabled")).toBe(true);
    expect(restartBtn.getAttribute("aria-busy")).toBe("true");

    fireEvent.pointerEnter(restartBtn, { pointerType: "mouse" });
    expect(restartIcon.getAttribute("data-icon-animating")).toBeNull();
  });

  it("declares token-driven light/dark hover, press sink, active state, icon keyframes, and reduced-motion rules in CSS", () => {
    const cssPath = path.resolve(
      process.cwd(),
      "src/components/app-shell/workbench-rail-nav.module.css",
    );
    const css = fs.readFileSync(cssPath, "utf8");

    expect(css).toContain("--rail-hover-duration: 140ms;");
    expect(css).toContain("--rail-hover-ease: cubic-bezier(0.2, 0.7, 0.2, 1);");
    expect(css).toContain("color-mix(in srgb, var(--h-sidebar-fg-active) 7%, transparent)");
    expect(css).toContain("color-mix(in srgb, var(--h-sidebar-fg-active) 10%, transparent)");
    expect(css).toContain("color-mix(in srgb, var(--h-sidebar-fg-active) 13%, transparent)");
    expect(css).toContain(".railBtn:active:not(:disabled)");
    expect(css).toContain("transform: scale(0.955);");
    expect(css).toContain(".railBtn[aria-disabled=\"true\"]");
    expect(css).toContain(".railTooltip");
    expect(css).toContain("position: fixed;");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");

    for (const key of [
      "chats",
      "agents",
      "groups",
      "kanban",
      "artifacts",
      "config",
      "advanced",
      "restart-gateway",
    ]) {
      expect(css).toContain(`[data-icon-anim="${key}"]`);
    }

    // No hardcoded hex/rgb color literals inside the component module stylesheet
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/);
  });

  it("returns to the last visited chat detail route (with query params) and preloads it on hover when coming back from another rail tab", () => {
    renderRail("/tasks/sess-1?profile=work");

    // Switch away to 配置 (/models)
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/models");

    // Hovering 对话 preloads the remembered chat detail chunk
    railState.preloadRoute.mockReset();
    const chatsBtn = screen.getByRole("button", { name: "对话" });
    fireEvent.mouseEnter(chatsBtn);
    expect(railState.preloadRoute).toHaveBeenCalledWith("/tasks/sess-1?profile=work");

    // Clicking 对话 navigates straight back to the remembered chat detail route
    fireEvent.click(chatsBtn);
    expect(screen.getByTestId("location-full").textContent).toBe("/tasks/sess-1?profile=work");

    // Switching to another workbench rail tab (看板) and returning also restores the chat detail
    fireEvent.click(screen.getByRole("button", { name: "看板" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/kanban");
    fireEvent.click(chatsBtn);
    expect(screen.getByTestId("location-full").textContent).toBe("/tasks/sess-1?profile=work");
  });

  it("stays on /tasks/:id when clicking 对话 while already viewing a conversation", () => {
    const { onSelectRailView } = renderRail("/tasks/sess-1");
    const chatsBtn = screen.getByRole("button", { name: "对话" });

    fireEvent.click(chatsBtn);
    expect(onSelectRailView).toHaveBeenCalledWith("chats");
    expect(screen.getByTestId("location-full").textContent).toBe("/tasks/sess-1");
  });

  it("clears the remembered chat path and falls back to / when that session is archived or deleted", () => {
    renderRail("/tasks/sess-1");

    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/models");

    forgetRememberedChatSessions(["sess-1"]);

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/");
  });

  it("resets the remembered chat path when switching profiles or backend connections", () => {
    const onSelectRailView = vi.fn();
    const { rerender } = render(
      <MemoryRouter initialEntries={["/tasks/sess-1"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={onSelectRailView} />
        <Routes>
          <Route path="*" element={<StateProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    // Switching profile while standing on /tasks/sess-1 must NOT re-remember sess-1 under the new profile
    railState.activeProfile = "work";
    rerender(
      <MemoryRouter initialEntries={["/tasks/sess-1"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={onSelectRailView} />
        <Routes>
          <Route path="*" element={<StateProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/models");
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/");

    // Even switching back to the previous profile must stay reset
    railState.activeProfile = "default";
    rerender(
      <MemoryRouter initialEntries={["/models"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={onSelectRailView} />
        <Routes>
          <Route path="*" element={<StateProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/");
  });

  it("remembers / when the user intentionally moves from a chat to new chat before leaving", () => {
    function NavControls() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate("/")}>
          新建对话
        </button>
      );
    }

    render(
      <MemoryRouter initialEntries={["/tasks/sess-1"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={vi.fn()} />
        <NavControls />
        <Routes>
          <Route path="*" element={<StateProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    // Explicitly move to new chat (/)
    fireEvent.click(screen.getByRole("button", { name: "新建对话" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/");

    // Switch to 配置 and back to 对话 -> stays on /
    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/models");
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/");
  });

  it("resets remembered chat path on backend connection change", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      apiBaseUrl: "http://127.0.0.1:9120",
    };
    renderRail("/tasks/sess-1");

    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/models");

    act(() => {
      window.__HERMES_RUNTIME__ = {
        platform: "tauri",
        connectionMode: "remote",
        dashboardApiBaseUrl: "https://remote.example",
      };
      window.dispatchEvent(new Event("hermes-runtime-changed"));
    });

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/");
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

  it("remembers the last visited group room when switching away from 群聊 and back", () => {
    renderRail("/groups/room-pricing");

    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/models");

    fireEvent.click(screen.getByRole("button", { name: "群聊" }));
    expect(screen.getByTestId("location-full").textContent).toBe("/groups/room-pricing");
  });

  it("renders disabled 知识库 placeholder before the group divider with portaled 研发中 tooltip and blocks navigation", () => {
    const { container, onSelectRailView } = renderRail("/artifacts");

    const nav = screen.getByRole("navigation", { name: "主导航" });
    const knowledgeBtn = screen.getByRole("button", { name: "知识库（研发中）" });
    expect(nav.contains(knowledgeBtn)).toBe(true);
    expect(knowledgeBtn.getAttribute("aria-disabled")).toBe("true");
    expect(knowledgeBtn.hasAttribute("disabled")).toBe(false);
    expect(knowledgeBtn.getAttribute("data-coming-soon")).toBe("true");
    expect(knowledgeBtn.getAttribute("data-rail-item")).toBeNull();
    expect(knowledgeBtn.getAttribute("title")).toBe("知识库 · 研发中");
    expect(knowledgeBtn.textContent).toBe("知识库");
    expect(knowledgeBtn.querySelector('[data-hermes-icon="nav-docs"]')).not.toBeNull();
    expect(knowledgeBtn.querySelector("[data-icon-anim]")).toBeNull();

    // Positioned directly after 产物库 and before the group divider / 配置
    const artifactsBtn = screen.getByRole("button", { name: "产物库" });
    const configBtn = screen.getByRole("button", { name: "配置" });
    const divider = nav.querySelector('[class*="railGroupDivider"]');
    expect(divider).not.toBeNull();
    expect(
      Boolean(
        artifactsBtn.compareDocumentPosition(knowledgeBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(knowledgeBtn.compareDocumentPosition(divider!) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      Boolean(divider!.compareDocumentPosition(configBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    // Hover opens a portaled tooltip in document.body (never clipped by railPrimary overflow)
    fireEvent.mouseEnter(knowledgeBtn);
    const hoveredTooltip = screen.getByRole("tooltip");
    expect(hoveredTooltip.textContent).toBe("研发中");
    expect(hoveredTooltip.parentElement).toBe(document.body);
    expect(container.contains(hoveredTooltip)).toBe(false);
    expect(knowledgeBtn.getAttribute("aria-describedby")).toBe(hoveredTooltip.id);

    // Escape dismisses tooltip cleanly
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(knowledgeBtn.getAttribute("aria-describedby")).toBeNull();

    // Clicking does not navigate or call onSelectRailView, and reveals the 研发中 tooltip
    fireEvent.click(knowledgeBtn);
    expect(screen.getByTestId("location").textContent).toBe("/artifacts");
    expect(onSelectRailView).not.toHaveBeenCalled();
    expect(screen.getByRole("tooltip").textContent).toBe("研发中");

    // Mouse leave closes the tooltip
    fireEvent.mouseLeave(knowledgeBtn);
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Focus opens tooltip; active rail drag suppresses and closes it
    fireEvent.focus(knowledgeBtn);
    expect(screen.getByRole("tooltip").textContent).toBe("研发中");
    act(() => {
      railState.lastDndOnDragStart?.({ active: { id: "agents" } } as unknown as DragStartEvent);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => {
      railState.lastDndOnDragCancel?.({ active: { id: "agents" } } as unknown as DragCancelEvent);
    });
  });

  it("places 知识库 placeholder at the end of railPrimary when custom mixed order hides the group divider", () => {
    const { container } = renderRail("/");

    act(() => {
      railState.lastDndOnDragEnd?.({
        active: { id: "config" },
        over: { id: "agents" },
      } as unknown as DragEndEvent);
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav.querySelector('[class*="railGroupDivider"]')).toBeNull();

    const knowledgeSlot = nav.querySelector('[data-rail-placeholder-slot="knowledge"]');
    expect(knowledgeSlot).not.toBeNull();
    expect(nav.lastElementChild).toBe(knowledgeSlot);

    // Sortable rail item list remains strictly the 7 sortable entries
    const ordered = Array.from(container.querySelectorAll("[data-rail-item]")).map((el) =>
      el.getAttribute("data-rail-item"),
    );
    expect(ordered).toHaveLength(7);
  });
});
