// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WikiKnowledgeGraph, type WikiKnowledgeGraphHandle } from "../components/WikiKnowledgeGraph";
import { readAnchors, saveAnchors } from "../galaxy/galaxy-anchors";
import { drawScene } from "../galaxy/galaxy-scene";
import { hitTest, placeLabels } from "../galaxy/galaxy-input";
import type { Frame } from "../galaxy/galaxy-renderer";
import { crystal as makeCrystal, equator } from "../galaxy/crystal-geometry";
import { indexNotesGraph, type ClarifyItemDto } from "../notes";
import { installCanvas2DMock } from "./canvas-mock";

// Only replace the GL driver. Use the real lazy import, topology, input, camera,
// context lifecycle, HUD, plate snapshot and selection paths.
const createRenderer = vi.hoisted(() => vi.fn());
const renderer = vi.hoisted(() => ({
  dispose: vi.fn(),
  load: vi.fn(),
  filter: vi.fn(),
  render: vi.fn(),
  reset: vi.fn(),
  dot: vi.fn(),
  path: vi.fn(),
}));
vi.mock("../galaxy/galaxy-scene", { spy: true });
vi.mock("../galaxy/galaxy-renderer", () => ({ GalaxyRenderer: { create: createRenderer } }));

const pages = [
  { uid: "home", title: "个人资料", kind: "profile", createdAt: 10, updatedAt: 10, shortcut: null },
  { uid: "root", title: "工作记录", kind: "hub", createdAt: 20, updatedAt: 20, shortcut: null },
  { uid: "planet", title: "方案", parentUid: "root", createdAt: 30, updatedAt: 30, shortcut: null },
];
const indexed = indexNotesGraph({
  pages,
  blocks: [
    {
      uid: "fact",
      pageUid: "planet",
      parentUid: "planet",
      createdAt: 40,
      updatedAt: 40,
      order: 0,
      string: "草图",
      heading: 0,
      open: true,
    },
  ],
});
const canvas = () => screen.getByTestId("knowledge-graph-canvas");
let restore: () => void;
let lost = false;
beforeEach(() => {
  localStorage.clear();
  lost = false;
  createRenderer.mockImplementation(() => renderer);
  vi.stubGlobal("WebGL2RenderingContext", class {});
  restore = installCanvas2DMock();
  const ctx = document.createElement("canvas").getContext("2d");
  const gl = { createShader: () => null, NO_ERROR: 0, getError: () => 0, isContextLost: () => lost };
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation((kind) =>
    kind === "webgl2" ? (gl as unknown as WebGL2RenderingContext) : ctx,
  );
});
afterEach(() => {
  cleanup();
  restore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
describe("galaxy lifecycle", () => {
  it("keeps early focus, real page positions, day-one progress, masked navigation and a bounded label pool", async () => {
    const graphRef = createRef<WikiKnowledgeGraphHandle>();
    const ui = (masked = false) => (
      <WikiKnowledgeGraph
        graphRef={graphRef}
        indexed={indexed}
        graphId="alpha"
        privacyMasked={masked}
        onOpenFullPage={vi.fn()}
      />
    );
    const view = render(ui());
    act(() => graphRef.current!.selectAndCenterPage("planet"));
    await waitFor(() => expect(canvas().dataset.renderer).toBe("webgl2"));
    expect(renderer.load.mock.calls[0][0]).toHaveLength(4 * 8);
    expect(graphRef.current!.getNodePositions().map((p) => p.title)).toEqual(pages.map((p) => p.title));
    expect(screen.getByTestId("graph-drawer-crumb").textContent).toContain("工作记录");
    expect(screen.getByRole("navigation").textContent).toContain("方案");
    expect(document.querySelectorAll(".wk-galaxy-label")).toHaveLength(14);
    view.rerender(ui(true));
    expect(document.querySelector(".wk-galaxy-labels")?.hasAttribute("hidden")).toBe(true);
    expect(screen.getByRole("navigation").textContent).not.toContain("方案");
    fireEvent.click(screen.getByTestId("galaxy-playback"));
    expect(screen.getByTestId("graph-stats").textContent).toContain("星节点 1");
    expect(screen.getByTestId("graph-stats").textContent).toContain("记得的事 0");
    fireEvent.click(screen.getByTestId("galaxy-playback"));
    expect(screen.getByTestId("galaxy-playback").textContent).toBe("播放");
    fireEvent.click(screen.getByTestId("galaxy-showcase"));
    expect(screen.getByText("退出展示")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("galaxy-showcase")).toBeTruthy();
    const before = readAnchors("alpha");
    fireEvent.click(screen.getByTestId("graph-relayout"));
    expect(readAnchors("alpha").epoch).toBe(before.epoch + 1);
    expect(readAnchors("alpha").anchors.get("root")).not.toEqual(before.anchors.get("root"));
    expect(readAnchors("beta").anchors.size).toBe(0);
    view.unmount();
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a restored context, then falls back on a fresh canvas if recovery times out", async () => {
    const error = vi.spyOn(console, "error"),
      warn = vi.spyOn(console, "warn");
    const graphRef = createRef<WikiKnowledgeGraphHandle>();
    render(<WikiKnowledgeGraph graphRef={graphRef} indexed={indexed} onOpenFullPage={vi.fn()} />);
    await waitFor(() => expect(canvas().dataset.renderer).toBe("webgl2"));
    const original = canvas();
    lost = true;
    const e = new Event("webglcontextlost", { cancelable: true });
    fireEvent(original, e);
    expect(e.defaultPrevented).toBe(true);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    lost = false;
    fireEvent(original, new Event("webglcontextrestored"));
    await waitFor(() => expect(canvas().dataset.renderer).toBe("webgl2"));
    expect(createRenderer).toHaveBeenCalledTimes(2);
    expect(canvas()).toBe(original);
    vi.useFakeTimers();
    lost = true;
    fireEvent(original, new Event("webglcontextlost", { cancelable: true }));
    act(() => vi.advanceTimersByTime(3501));
    expect(canvas()).not.toBe(original);
    expect(canvas().dataset.renderer).toBe("2d");
    expect(graphRef.current!.getNodePositions()).toHaveLength(3);
    expect(graphRef.current!.getPlateSnapshot!().onExportGalaxy).toBeUndefined();
    expect(screen.queryByTestId("galaxy-showcase")).toBeNull();
    fireEvent(original, new Event("webglcontextrestored"));
    expect(createRenderer).toHaveBeenCalledTimes(2);
    expect(renderer.dispose).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("cleans up failed renderer initialization and ignores stale storage", async () => {
    renderer.load.mockImplementationOnce(() => {
      throw new Error("shader");
    });
    localStorage.setItem("wiki:galaxy:v3:broken", "{");
    expect(readAnchors("broken").anchors.size).toBe(0);
    localStorage.setItem(
      "wiki:galaxy:v3:broken",
      JSON.stringify({
        epoch: 3,
        anchors: [
          ["a", 2, null, 0],
          ["b", 0, 9, 0],
        ],
      }),
    );
    expect(readAnchors("broken").anchors.size).toBe(0);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => saveAnchors("broken", { epoch: 0, anchors: new Map() })).not.toThrow();
    render(<WikiKnowledgeGraph indexed={indexed} onOpenFullPage={vi.fn()} />);
    await waitFor(() => expect(canvas().dataset.renderer).toBe("2d"));
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
  });
});

// Step real controller frames explicitly to inspect signals before they expire.
async function mountDrivenGraph(data = indexed, clarifyItems?: ClarifyItemDto[]) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1368);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(847);
  let tick: FrameRequestCallback | undefined;
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    tick = fn;
    return 1;
  });
  const graphRef = createRef<WikiKnowledgeGraphHandle>();
  const onInteract = vi.fn(() => graphRef.current?.skipAnimations());
  const view = render(
    <WikiKnowledgeGraph
      graphRef={graphRef}
      indexed={data}
      onOpenFullPage={vi.fn()}
      clarifyItems={clarifyItems}
      onSkipArrival={onInteract}
    />,
  );
  await waitFor(() => expect(tick).toBeDefined());
  const step = (elapsed = 16) => {
    const cb = tick!;
    tick = undefined;
    now += elapsed;
    act(() => cb(now));
    return vi.mocked(drawScene).mock.lastCall![0];
  };
  const first = step();
  expect(canvas().dataset.renderer).toBe("webgl2");
  return { first, step, onInteract, view, api: graphRef.current! };
}

const control = (id: string) => fireEvent.click(screen.getByTestId(id));

describe("WebGL2 graph controls", () => {
  it("keeps sonar and live recall while replacing an arrival with a migration sweep and skipping only arrivals", async () => {
    const { api, step } = await mountDrivenGraph();
    api.triggerSonar("home");
    api.triggerSonar("root", "warn");
    api.triggerSonar("planet", "heal");
    api.launchRecallComets(["planet", "planet", "unknown"]);
    api.startArrivalAnimation(["home", "root"]);
    const first = step().signals;
    expect(first.map((s) => [s.kind, s.uid])).toEqual([
      ["ok", "home"],
      ["warn", "root"],
      ["heal", "planet"],
      ["recall", "planet"],
      ["arrival", "home"],
      ["arrival", "root"],
    ]);
    expect(first[5].start - first[4].start).toBe(120);
    api.startMigrationSweep();
    expect(
      step()
        .signals.filter((s) => s.kind === "arrival")
        .map((s) => s.uid),
    ).toEqual(["home", "root", "planet"]);
    api.skipAnimations();
    expect(step().signals.map((s) => s.kind)).toEqual(["ok", "warn", "heal", "recall"]);
    expect(step(1600).signals).toHaveLength(0);
  });

  it("keeps playback and sonar through a drag and wheel, using the last birth as the timeline end", async () => {
    const { api, onInteract, step } = await mountDrivenGraph();
    expect(screen.queryByRole("navigation")).toBeNull();
    const play = screen.getByTestId("galaxy-playback");
    expect(play.closest(".wk-hud-timeline")).not.toBeNull();
    expect(screen.getByTestId("galaxy-showcase").closest(".wk-graph-controls")).not.toBeNull();
    expect(screen.queryByTestId("galaxy-export")).toBeNull();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "50" } });
    expect(step().options.cutoffMs).toBe(25);
    expect(screen.getByTestId("graph-stats").textContent).toContain("星节点 2");
    fireEvent.click(play);
    api.startArrivalAnimation(["root"]);
    api.triggerSonar("home", "warn");
    const el = canvas();
    el.setPointerCapture = vi.fn();
    // jsdom 26 has no PointerEvent constructor. MouseEvent supplies the
    // canvas-local offsets and button that the pointer handlers consume.
    const pointer = (type: string, clientX: number, clientY: number) =>
      fireEvent(el, Object.assign(new MouseEvent(type, { clientX, clientY, button: 0 }), { pointerId: 4 }));
    pointer("pointerdown", 210, 200);
    pointer("pointermove", 250, 220);
    pointer("pointerup", 250, 220);
    const scene = step(120);
    expect(scene.signals.map((s) => s.kind)).toEqual(["warn"]);
    expect(scene.camera.yaw).not.toBe(0);
    expect(play.textContent).toBe("暂停");
    fireEvent.wheel(el, { deltaY: -140 });
    expect(step(240).signals[0].kind).toBe("warn");
    expect(onInteract).toHaveBeenCalledTimes(2);
    expect(play.textContent).toBe("暂停");
    expect(Number((screen.getByRole("slider") as HTMLInputElement).value)).toBeGreaterThan(51);
    fireEvent.click(play);
    expect(play.textContent).toBe("播放");
  });

  it("exits cinema for slash search, an arrival or migration and preserves the input focus", async () => {
    const { api, step } = await mountDrivenGraph();
    control("galaxy-showcase");
    expect(step().cinema).toBe(true);
    fireEvent.keyDown(window, { key: "/" });
    expect(step().cinema).toBe(false);
    expect(document.activeElement).toBe(screen.getByTestId("graph-node-search-input"));
    for (const begin of [() => api.startArrivalAnimation(["home"]), () => api.startMigrationSweep()]) {
      control("galaxy-showcase");
      expect(step().cinema).toBe(true);
      act(begin);
      const scene = step();
      expect(scene.cinema).toBe(false);
      expect(scene.signals[0].kind).toBe("arrival");
    }
  });

  it("attenuates bodies and facts with the intersection of search and pin filters without reloading topology", async () => {
    const data = indexNotesGraph({
      pages: [{ ...pages[0], pinned: true }, ...pages.slice(1)],
      blocks: [...indexed.blocks.values()],
    });
    const { step } = await mountDrivenGraph(data);
    const mask = () => renderer.filter.mock.lastCall![0];
    const bodies = () => (renderer.render.mock.lastCall![0] as Frame).bodies;
    expect(mask()).toBeNull();
    control("graph-filter-pinned");
    step();
    expect(mask()).toEqual(Uint8Array.of(0, 1, 1, 1));
    expect(bodies().some((b) => b.opacity === 0.14)).toBe(true);
    expect(bodies().some((b) => b.opacity === 1)).toBe(true);
    const search = screen.getByTestId("graph-node-search-input");
    fireEvent.change(search, { target: { value: "方案" } });
    expect(step().matches?.size).toBe(0);
    expect(mask()).toEqual(Uint8Array.of(1, 1, 1, 1));
    control("graph-filter-all");
    expect(step().matches?.size).toBe(1);
    expect(mask()).toEqual(Uint8Array.of(1, 1, 0, 0));
    fireEvent.change(search, { target: { value: "" } });
    expect(step().matches).toBeNull();
    expect(mask()).toBeNull();
    expect(renderer.load).toHaveBeenCalledTimes(1);
  });

  it("keeps the amber ring and dot on a large clarify planet after flying to its block", async () => {
    const clarify: ClarifyItemDto = {
      uid: "q",
      pageUid: null,
      blockUid: "fact",
      status: "open",
      question: "哪个时间？",
      options: [],
      evidence: [],
      answer: null,
      answeredBy: null,
      createdAt: 40,
      updatedAt: 40,
    };
    const { step } = await mountDrivenGraph(indexed, [clarify]);
    control("graph-filter-clarify");
    renderer.path.mockClear();
    renderer.dot.mockClear();
    const scene = step(1800);
    expect(renderer.filter.mock.lastCall![0]).toEqual(Uint8Array.of(1, 1, 0, 0));
    expect(scene.focus?.uid).toBe("planet");
    const body = (renderer.render.mock.lastCall![0] as Frame).bodies.find((b) => !b.hub)!;
    expect(body.r).toBeGreaterThan(100);
    expect(renderer.dot).toHaveBeenCalledWith(body.x + body.r + 4, body.y, body.z, 9, expect.any(Array), 1);
    const ring = renderer.path.mock.calls.find(([path]) => path[0].x === body.x + body.r + 7);
    expect(ring?.[1]).toEqual(renderer.dot.mock.lastCall![4]);
  });

  it("maps a tilted crystal and equator using upward-positive shader coordinates and rejects the mirrored gap", async () => {
    const { first } = await mountDrivenGraph();
    const page = { ...first.topology.pages.get("planet")!, incoming: 8, tilt: Math.PI / 6 };
    const disk = vi.mocked(drawScene).mock.results[0].value.disk;
    const body = makeCrystal({ x: 300, y: 240, z: 0, r: 100, opacity: 1 }, page, 39, 0, 0, 0, false, 0);
    const { radius } = equator(body);
    const projection = { disk, markers: [{ ...body, crystal: body, page }] };
    const x = body.x + radius * Math.cos(body.tilt),
      dy = radius * Math.sin(body.tilt);
    expect(hitTest(projection, first.topology, body.x, body.y)).toBe(page);
    expect(hitTest(projection, first.topology, x, body.y - dy)).toBe(page);
    expect(hitTest(projection, first.topology, x, body.y + dy)).toBeUndefined();
  });

  it("hands a single label slot to a matched page even beside a brighter unrelated star", async () => {
    const { first } = await mountDrivenGraph();
    const star = first.topology.home;
    const page = { ...first.topology.pages.get("planet")!, title: "AI方案" };
    const pool = document.createElement("div");
    pool.appendChild(document.createElement("button"));
    placeLabels(
      pool,
      [
        { x: 240, y: 250, z: 0, r: 19, opacity: 1, page: star },
        { x: 239, y: 250, z: 0, r: 4, opacity: 1, page },
      ],
      600,
      500,
      40,
      60,
      undefined,
      new Set([page]),
    );
    expect(pool.textContent).toBe("AI方案");
    expect(pool.children[0].getAttribute("data-uid")).toBe("planet");
    expect((pool.children[0] as HTMLElement).style.width).toBe("46px");
  });

  it("re-reads the theme on OS palette changes and releases the media listener", async () => {
    const palette = new EventTarget();
    const add = vi.spyOn(palette, "addEventListener");
    vi.stubGlobal("matchMedia", (query: string) =>
      query === "(prefers-color-scheme: dark)" ? palette : { matches: false },
    );
    const { view, step } = await mountDrivenGraph();
    const options = add.mock.calls.find(([name]) => name === "change")?.[2] as AddEventListenerOptions;
    expect(options.signal?.aborted).toBe(false);
    const stage = canvas().parentElement!;
    stage.style.setProperty("--h-bg-canvas", "rgb(15, 15, 15)");
    palette.dispatchEvent(new Event("change"));
    expect(step().white).toBe(false);
    stage.style.setProperty("--h-bg-canvas", "rgb(250, 250, 250)");
    palette.dispatchEvent(new Event("change"));
    expect(step().white).toBe(true);
    view.unmount();
    expect(options.signal?.aborted).toBe(true);
  });

  it("attenuates unrelated edges and restores their opacity after clearing the query", async () => {
    const data = indexNotesGraph({
      pages: [...pages, { ...pages[1], uid: "other", title: "阅读计划" }],
      blocks: Array.from({ length: 32 }, (_, i) => ({
        ...indexed.blocks.get("fact")!,
        uid: "b" + i,
        string: i === 0 ? "[[阅读计划]]" : "笔记",
      })),
    });
    const { step } = await mountDrivenGraph(data);
    const edgeOpacity = () => renderer.path.mock.calls.find(([, , width]) => width === 0.87)?.[3];
    const original = edgeOpacity();
    expect(original).toBeGreaterThan(0);
    const search = screen.getByTestId("graph-node-search-input");
    for (const [value, scale] of [
      ["个人资料", 0.14],
      ["阅读计划", 1],
      ["", 1],
    ] as const) {
      renderer.path.mockClear();
      fireEvent.change(search, { target: { value } });
      step();
      expect(edgeOpacity()).toBeCloseTo(original * scale);
    }
  });

  it("exports only the canvas as a fresh PNG, revokes its URL and reports failures", async () => {
    const { api } = await mountDrivenGraph();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const createObjectURL = vi.fn(() => "blob:test"),
      revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const blob = new Blob(["image"], { type: "image/png" });
    const encode = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementation((callback) => callback(blob));
    const snapshot = api.getPlateSnapshot!();
    const frames = renderer.render.mock.calls.length;
    act(() => snapshot.onExportGalaxy!());
    expect(renderer.render).toHaveBeenCalledTimes(frames + 1);
    expect(encode).toHaveBeenCalledWith(expect.any(Function), "image/png");
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(download.mock.instances[0]).toMatchObject({ download: "WanderMemory-星图.png" });
    expect(screen.getByRole("status").textContent).toBe("已生成无字星图");
    act(() => vi.advanceTimersByTime(3000));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test");
    expect(screen.queryByRole("status")).toBeNull();
    encode.mockImplementationOnce((callback) => callback(null));
    act(() => snapshot.onExportGalaxy!());
    expect(download).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("暂时无法");
  });

  it("retains every visible plate node and relationship above the Canvas 2D cap", async () => {
    const many = Array.from({ length: 1205 }, (_, i) => ({
      ...pages[0],
      uid: "page" + i,
      title: "话题" + i,
      kind: "topic",
    }));
    const data = indexNotesGraph({
      pages: many,
      blocks: [
        {
          ...indexed.blocks.get("fact")!,
          parentUid: "page1204",
          pageUid: "page1204",
          string: "[[话题1203]]",
        },
      ],
    });
    const { api } = await mountDrivenGraph(data);
    const { positions, dataset } = api.getPlateSnapshot!();
    expect(dataset.nodes).toHaveLength(1205);
    expect(positions.map((p) => p.uid)).toEqual(dataset.nodes.map((p) => p.uid));
    expect(dataset.edges.some((e) => e.src === "page1204" && e.dst === "page1203")).toBe(true);
  });
});
