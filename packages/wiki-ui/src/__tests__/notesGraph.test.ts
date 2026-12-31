import { describe, expect, it } from "vitest";
import type { ClarifyItemDto, NotesGraphDto, WikiLinkDto } from "../notes";
import {
  buildGraphDatasetFromNotesGraph,
  computeOrreryInitialPosition,
  getNeighborhoodUids,
  stepGraphPhysics,
  type SimGraphNode,
} from "../notesGraph";

function makeSimNode(uid: string, x: number, y: number, overrides: Partial<SimGraphNode> = {}): SimGraphNode {
  return {
    uid,
    title: uid,
    degree: 1,
    inCount: 0,
    outCount: 1,
    blockCount: 1,
    activeBlockCount: 1,
    supersededBlockCount: 0,
    clarifyCount: 0,
    isShortcut: false,
    isDaily: false,
    isNorthStar: false,
    isHub: false,
    ring: 2,
    kind: "topic",
    pinned: false,
    parentUid: null,
    createdAt: 1,
    updatedAt: 1,
    isSediment: false,
    isRecent24h: false,
    sectorId: "s0",
    sectorLabel: "记忆",
    sectorAngle: 0,
    radius: 5,
    x,
    y,
    vx: 0,
    vy: 0,
    sx: 0,
    sy: 0,
    sr: 5,
    ...overrides,
  };
}

describe("@hermes/wiki-ui notesGraph", () => {
  const sampleGraph: NotesGraphDto = {
    epoch: "e1",
    seq: 1,
    pages: [
      { uid: "hub", title: "总览", createdAt: 1, updatedAt: 1, shortcut: null, pinned: true, aliases: ["Hub"] },
      { uid: "a", title: "模块 A", createdAt: 1, updatedAt: 1, shortcut: null },
      { uid: "b", title: "模块 B", createdAt: 1, updatedAt: 1, shortcut: null },
      { uid: "orphan", title: "孤立页", createdAt: 1, updatedAt: 1, shortcut: null },
      { uid: "12-30-2026", title: "December 30th, 2026", createdAt: 1, updatedAt: 1, shortcut: null },
      { uid: "todo_syn", title: "TODO", createdAt: 1, updatedAt: 1, shortcut: null },
    ],
    blocks: [
      { uid: "b1", pageUid: "a", parentUid: "a", order: 0, string: "关联 [[Hub]]", open: true, heading: 0, createdAt: 1, updatedAt: 1 },
      { uid: "b2", pageUid: "b", parentUid: "b", order: 0, string: "依赖 [[模块 A]]", open: true, heading: 0, createdAt: 1, updatedAt: 1 },
      { uid: "b3", pageUid: "12-30-2026", parentUid: "12-30-2026", order: 0, string: "今日记录", open: true, heading: 0, createdAt: 1, updatedAt: 1 },
    ],
  };

  it("excludes syntax pages, resolves alias links, hides daily by default, and filters orphans", () => {
    const ds = buildGraphDatasetFromNotesGraph(sampleGraph);
    expect(ds.nodeMap.has("todo_syn")).toBe(false);
    expect(ds.nodeMap.has("12-30-2026")).toBe(false);
    expect(ds.nodeMap.get("hub")?.isShortcut).toBe(true);
    expect(ds.nodeMap.get("hub")?.isNorthStar).toBe(true);
    expect(ds.nodeMap.get("hub")?.ring).toBe(0);
    expect(ds.neighbors.get("a")?.has("hub")).toBe(true);
    expect(ds.nodeMap.has("orphan")).toBe(true);

    const noOrphans = buildGraphDatasetFromNotesGraph(sampleGraph, { hideOrphans: true, includeDaily: true });
    expect(noOrphans.nodeMap.has("orphan")).toBe(false);
    expect(noOrphans.nodeMap.has("12-30-2026")).toBe(false); // daily page is orphan here too
    expect(noOrphans.hiddenOrphanCount).toBe(2);
  });

  it("computes multi-hop neighborhood focus sets", () => {
    const ds = buildGraphDatasetFromNotesGraph(sampleGraph);
    expect([...getNeighborhoodUids(ds, "hub", 0)]).toEqual(["hub"]);
    expect(getNeighborhoodUids(ds, "hub", 1)).toEqual(new Set(["hub", "a"]));
    expect(getNeighborhoodUids(ds, "hub", 2)).toEqual(new Set(["hub", "a", "b"]));
  });

  it("classifies Orrery rings, integrates /v1/links, sediment, evolution counts, and open clarify items", () => {
    const now = 1_800_000_000_000;
    const oldTs = now - 100 * 24 * 60 * 60 * 1000;
    const freshTs = now - 2 * 60 * 60 * 1000;
    const graph: NotesGraphDto = {
      epoch: "e2",
      seq: 10,
      pages: [
        { uid: "p_rule", title: "沟通原则", kind: "rule", pinned: true, createdAt: oldTs, updatedAt: freshTs, shortcut: null },
        { uid: "p_unpinned_rule", title: "未置顶规则", kind: "rule", pinned: false, createdAt: oldTs, updatedAt: freshTs, shortcut: null },
        { uid: "p_hub", title: "项目中心", kind: "hub", createdAt: oldTs, updatedAt: freshTs, shortcut: null },
        { uid: "p_old", title: "历史沉淀", kind: "topic", parentUid: "p_hub", createdAt: oldTs, updatedAt: oldTs, shortcut: null },
        { uid: "p_leaf", title: "最新实验", kind: "topic", parentUid: "p_hub", createdAt: freshTs, updatedAt: freshTs, shortcut: null },
      ],
      blocks: [
        { uid: "b_a", pageUid: "p_hub", parentUid: "p_hub", order: 0, string: "当前方案", open: true, heading: 0, createdAt: freshTs, updatedAt: freshTs },
        { uid: "b_s1", pageUid: "p_hub", parentUid: "p_hub", order: 1, string: "旧方案", open: true, heading: 0, createdAt: oldTs, updatedAt: oldTs, props: { status: "superseded", superseded_by: "b_a" } },
      ],
    };
    const backendLinks: readonly WikiLinkDto[] = [
      { src: "p_leaf", dst: "p_rule", kind: "page", count: 2 },
      { src: "p_old", dst: "p_leaf", kind: "mention", count: 1 },
    ];
    const clarify: readonly ClarifyItemDto[] = [
      {
        uid: "c1",
        pageUid: "p_leaf",
        blockUid: null,
        question: "沿用哪套方案？",
        options: ["A", "B"],
        evidence: [],
        answer: null,
        answeredBy: null,
        status: "open",
        createdAt: freshTs,
        updatedAt: freshTs,
      },
    ];

    const ds = buildGraphDatasetFromNotesGraph(graph, {
      links: backendLinks,
      clarifyItems: clarify,
      nowMs: now,
    });

    expect(ds.nodeMap.get("p_rule")?.ring).toBe(0);
    expect(ds.nodeMap.get("p_rule")?.isNorthStar).toBe(true);
    // Unpinned rule/profile pages must NEVER be falsely marked as North Stars (P0-2)
    expect(ds.nodeMap.get("p_unpinned_rule")?.isNorthStar).toBe(false);
    expect(ds.nodeMap.get("p_unpinned_rule")?.ring).not.toBe(0);
    expect(ds.nodeMap.get("p_hub")?.ring).toBe(1);
    expect(ds.nodeMap.get("p_hub")?.isHub).toBe(true);
    expect(ds.nodeMap.get("p_hub")?.supersededBlockCount).toBe(1);
    expect(ds.nodeMap.get("p_old")?.isSediment).toBe(true);
    expect(ds.nodeMap.get("p_leaf")?.isRecent24h).toBe(true);
    expect(ds.nodeMap.get("p_leaf")?.clarifyCount).toBe(1);

    const mentionEdge = ds.edges.find((e) => e.kind === "mention");
    expect(mentionEdge).toBeDefined();
    expect(mentionEdge?.src).toBe("p_old");
    expect(mentionEdge?.dst).toBe("p_leaf");
  });

  it("runs weighted Label Propagation sector detection when nodes >= 12 & warm-starts deterministically", () => {
    const pages = [
      { uid: "c_a", title: "工程集群", kind: "hub", createdAt: 1, updatedAt: 1, shortcut: null },
      { uid: "c_b", title: "生活集群", kind: "hub", createdAt: 1, updatedAt: 1, shortcut: null },
      ...Array.from({ length: 6 }, (_, i) => ({
        uid: `a_${i}`,
        title: `工程页 ${i}`,
        parentUid: "c_a",
        createdAt: 1,
        updatedAt: 1,
        shortcut: null,
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        uid: `b_${i}`,
        title: `生活页 ${i}`,
        parentUid: "c_b",
        createdAt: 1,
        updatedAt: 1,
        shortcut: null,
      })),
    ];
    const backendLinks: WikiLinkDto[] = [
      ...Array.from({ length: 6 }, (_, i) => ({ src: `a_${i}`, dst: "c_a", kind: "page" as const, count: 2 })),
      ...Array.from({ length: 6 }, (_, i) => ({ src: `b_${i}`, dst: "c_b", kind: "page" as const, count: 2 })),
    ];

    const first = buildGraphDatasetFromNotesGraph({ epoch: "e", seq: 1, pages, blocks: [] }, { links: backendLinks });
    expect(first.sectors.length).toBeGreaterThanOrEqual(2);
    expect(first.nodeMap.get("a_0")?.sectorId).toBe(first.nodeMap.get("a_3")?.sectorId);
    expect(first.nodeMap.get("a_0")?.sectorId).not.toBe(first.nodeMap.get("b_0")?.sectorId);

    const warm = buildGraphDatasetFromNotesGraph(
      { epoch: "e", seq: 2, pages, blocks: [] },
      { links: backendLinks, prevCommunityMap: first.communityMap },
    );
    expect(warm.communityMap.get("a_0")).toBe(first.communityMap.get("a_0"));
    expect(warm.communityMap.get("b_0")).toBe(first.communityMap.get("b_0"));
  });

  it("uses golden-angle placement when nodes < 8 and keeps center '我' clear during Barnes-Hut physics", () => {
    const smallDs = buildGraphDatasetFromNotesGraph(sampleGraph);
    expect(smallDs.sectors.length).toBe(0);
    const p0 = computeOrreryInitialPosition(smallDs.nodes[0]!, 0, smallDs.nodes.length, 0, 1);
    const p1 = computeOrreryInitialPosition(smallDs.nodes[1]!, 1, smallDs.nodes.length, 0, 1);
    expect(Math.hypot(p0.x, p0.y)).toBeGreaterThanOrEqual(90);
    expect(Math.hypot(p1.x - p0.x, p1.y - p0.y)).toBeGreaterThan(20);

    const nodes: SimGraphNode[] = [
      makeSimNode("n1", 0, 0),
      makeSimNode("n2", 10, 0),
    ];
    stepGraphPhysics(
      nodes,
      [{ a: nodes[0]!, b: nodes[1]!, weight: 1 }],
      "n1",
      0.5,
    );
    expect(nodes[0]!.x).toBe(0);
    expect(nodes[0]!.y).toBe(0);
    expect(nodes[1]!.x).not.toBe(10);

    // Unpinned node placed near center (0,0) gets pushed outward beyond core clearance
    const centerNode = makeSimNode("near_core", 5, 2, { ring: 2 });
    for (let i = 0; i < 15; i += 1) {
      stepGraphPhysics([centerNode], [], null, 0.8);
    }
    expect(Math.hypot(centerNode.x, centerNode.y)).toBeGreaterThan(50);
  });
});
