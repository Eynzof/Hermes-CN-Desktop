// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DragEndEvent } from "@dnd-kit/core";
import { appSidebarVisibleAtom } from "@/stores/ui";
import { __resetRailNavOrderForTests } from "@/lib/rail-nav-order";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { FloatingSidebarProvider, useFloatingSidebar } from "./floating-sidebar-context";
import { resetTopTabMemoryForTests } from "./use-active-top-tab";

const railState = vi.hoisted(() => ({
  restartGateway: vi.fn(),
  restartPhase: "idle" as "idle" | "restarting" | "success" | "error",
  restartBusy: false,
  statusOnline: true,
  pendingMemoryCount: 0,
  lastDndOnDragEnd: null as null | ((event: DragEndEvent) => void),
}));

vi.mock("@dnd-kit/core", async () => {
  const actual = await vi.importActual<typeof import("@dnd-kit/core")>("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      railState.lastDndOnDragEnd = props.onDragEnd ?? null;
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

vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({
    state: INITIAL_UPDATE_STATE,
    supported: true,
  }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({
    data: { pendingCount: railState.pendingMemoryCount },
  }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

import { WorkbenchRailNav } from "./workbench-rail-nav";

function StateProbe() {
  const location = useLocation();
  const { pinned, floatingOpen } = useFloatingSidebar();
  return (
    <>
      <div data-testid="location">{location.pathname}</div>
      <div data-testid="pinned">{String(pinned)}</div>
      <div data-testid="floating-open">{String(floatingOpen)}</div>
    </>
  );
}

function renderRail(initialPath = "/") {
  const onSelectRailView = vi.fn();
  const view = render(
    <MemoryRouter initialEntries={[initialPath]}>
      <FloatingSidebarProvider>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={onSelectRailView} />
        <Routes>
          <Route path="*" element={<StateProbe />} />
        </Routes>
      </FloatingSidebarProvider>
    </MemoryRouter>,
  );
  return { ...view, onSelectRailView };
}

describe("WorkbenchRailNav (Global Rail 1)", () => {
  beforeEach(() => {
    __resetRailNavOrderForTests();
    __resetUiStoreForTests();
    resetTopTabMemoryForTests();
    getDefaultStore().set(appSidebarVisibleAtom, true);
    railState.restartGateway.mockReset();
    railState.restartPhase = "idle";
    railState.restartBusy = false;
    railState.statusOnline = true;
    railState.pendingMemoryCount = 0;
    railState.lastDndOnDragEnd = null;
  });

  afterEach(() => {
    cleanup();
    __resetRailNavOrderForTests();
    __resetUiStoreForTests();
  });

  it("renders all 7 (5+2) global nav items without projects plus only 2 bottom utility buttons (重启 with kernel dot + 设置)", () => {
    railState.pendingMemoryCount = 4;
    renderRail("/");

    for (const label of ["对话", "智能体", "群聊", "看板", "产物库", "配置", "高级"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "项目" })).toBeNull();
    expect(screen.getByTestId("nav-memory-pending-badge").textContent).toBe("4");

    // Bottom utility section has ONLY 重启 + 设置 (no duplicate 更新)
    const restartBtn = screen.getByRole("button", { name: "重启网关" });
    expect(restartBtn.getAttribute("title")).toContain("内核在线");
    expect(screen.getByTestId("rail-kernel-status-dot").getAttribute("data-tone")).toBe("online");
    expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "软件更新" })).toBeNull();

    fireEvent.click(restartBtn);
    expect(railState.restartGateway).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "配置" }));
    expect(screen.getByTestId("location").textContent).toBe("/models");

    fireEvent.click(screen.getByRole("button", { name: "高级" }));
    expect(screen.getByTestId("location").textContent).toBe("/health");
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

  it("re-clicking the active Rail 1 item toggles docked <-> floating mode", () => {
    renderRail("/");
    expect(screen.getByTestId("pinned").textContent).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("pinned").textContent).toBe("false");
    expect(screen.getByTestId("floating-open").textContent).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("pinned").textContent).toBe("true");
  });
});
