// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexNotesGraph } from "../notes";
import { WikiKnowledgeGraph, type WikiKnowledgeGraphHandle } from "../components/WikiKnowledgeGraph";
import { installCanvas2DMock } from "./canvas-mock";

let restoreCanvas: (() => void) | undefined;
beforeEach(() => {
  restoreCanvas = installCanvas2DMock();
});
afterEach(() => {
  cleanup();
  restoreCanvas?.();
  restoreCanvas = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WikiKnowledgeGraph", () => {
  const indexed = indexNotesGraph({
    epoch: "e1",
    seq: 1,
    pages: [
      { uid: "p1", title: "架构蓝图", createdAt: 1, updatedAt: 1, shortcut: null, aliases: ["Blueprint"] },
      { uid: "p2", title: "安全边界", createdAt: 1, updatedAt: 1, shortcut: null },
      { uid: "p3", title: "孤立备注", createdAt: 1, updatedAt: 1, shortcut: null },
    ],
    blocks: [
      { uid: "b1", pageUid: "p1", parentUid: "p1", order: 0, string: "约束见 [[安全边界]]", open: true, heading: 0, createdAt: 1, updatedAt: 1 },
    ],
  });

  it("renders de-geeked stats, toggles orphans, searches by alias, and opens overlay reading drawer", () => {
    const onOpenFullPage = vi.fn();
    render(
      <WikiKnowledgeGraph
        indexed={indexed}
        isReadOnly
        onOpenFullPage={onOpenFullPage}
      />,
    );

    const stats = screen.getByTestId("graph-stats").textContent ?? "";
    expect(stats).toContain("星节点 3");
    expect(stats).toContain("关联 1");
    expect(screen.getByTestId("graph-toolbar")).toBeTruthy();

    fireEvent.click(screen.getByTestId("graph-toggle-orphans"));
    const statsNoOrphan = screen.getByTestId("graph-stats").textContent ?? "";
    expect(statsNoOrphan).toContain("星节点 2");
    expect(statsNoOrphan).toContain("关联 1");

    const input = screen.getByTestId("graph-node-search-input");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Blueprint" } });
    fireEvent.click(screen.getByTestId("graph-search-option-p1"));

    expect(screen.getByTestId("graph-page-drawer")).toBeTruthy();
    expect(screen.getByTestId("graph-neighbor-p2")).toBeTruthy();
    fireEvent.click(screen.getByTestId("graph-drawer-open-full"));
    expect(onOpenFullPage).toHaveBeenCalledWith("p1");
  });

  it("uses the existing Canvas 2D graph without emitting errors when the WebGL2 context is denied", () => {
    vi.stubGlobal("WebGL2RenderingContext", class {});
    const ctx = document.createElement("canvas").getContext("2d");
    const contexts = vi.mocked(HTMLCanvasElement.prototype.getContext);
    contexts.mockClear().mockImplementation((kind) => kind === "2d" ? ctx : null);
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    const graphRef = createRef<WikiKnowledgeGraphHandle>();
    render(<WikiKnowledgeGraph graphRef={graphRef} indexed={indexed} onOpenFullPage={vi.fn()} />);
    expect(contexts.mock.calls.some(([kind]) => kind === "webgl2")).toBe(true);
    expect(screen.getByTestId("knowledge-graph-canvas").dataset.renderer).toBe("2d");
    expect(screen.queryByTestId("galaxy-playback")).toBeNull();
    const api = graphRef.current!;
    act(() => {
      api.triggerSonar("p1", "warn");
      api.launchRecallComets(["p1", "p2"]);
      api.startArrivalAnimation(["p2"]);
      api.startMigrationSweep();
      api.skipAnimations();
      api.selectAndCenterPage("p2");
    });
    expect(screen.getByTestId("graph-page-drawer").textContent).toContain("安全边界");
    expect(api.getNodePositions().map(p => p.uid).sort()).toEqual(["p1", "p2", "p3"]);
    expect(api.getNodePositions().every(p => Number.isFinite(p.x + p.y))).toBe(true);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not request a GL context on the empty onboarding screen", () => {
    vi.stubGlobal("WebGL2RenderingContext", class {});
    const contexts = vi.mocked(HTMLCanvasElement.prototype.getContext);
    render(<WikiKnowledgeGraph indexed={indexNotesGraph({pages:[],blocks:[]})} onOpenFullPage={vi.fn()} />);
    expect(screen.getByTestId("graph-cold-start-card")).toBeTruthy();
    expect(contexts.mock.calls.some(([kind]) => kind === "webgl2")).toBe(false);
  });

  it("keeps the selected real page, its child pages and history through a data refresh", () => {
    const pages = [...indexed.pages.values()].map(p => p.uid === "p2" ? {...p,parentUid:"p1"} : p);
    const data = {pages, blocks:[...indexed.blocks.values()]};
    const onOpen = vi.fn();
    const graphRef = createRef<WikiKnowledgeGraphHandle>();
    const ui = (privacyMasked = false) => (
      <WikiKnowledgeGraph graphRef={graphRef} indexed={indexNotesGraph(data)}
        privacyMasked={privacyMasked} onOpenFullPage={onOpen} />
    );
    const view = render(ui());
    act(() => graphRef.current!.selectAndCenterPage("p1"));
    const children = screen.getByTestId("graph-child-pages");
    expect(children.textContent).toContain("安全边界");
    fireEvent.click(children.querySelector("button")!);
    view.rerender(ui(true));
    expect(screen.getByTestId("wiki-knowledge-graph").dataset.privacyMasked).toBe("true");
    expect(screen.getByTestId("graph-page-drawer").textContent).toContain("安全边界");
    fireEvent.click(screen.getByTestId("graph-drawer-back"));
    fireEvent.click(screen.getByTestId("graph-drawer-open-full"));
    expect(onOpen).toHaveBeenCalledWith("p1");
  });
});
