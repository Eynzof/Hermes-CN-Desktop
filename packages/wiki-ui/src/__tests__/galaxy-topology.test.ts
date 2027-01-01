import { describe, expect, it } from "vitest";
import {
  indexNotesGraph,
  type NotePageDto,
  type NoteBlockDto,
  type WikiLinkDto,
  type ClarifyItemDto,
} from "../notes";
import { adaptGalaxy, DAY } from "../galaxy/galaxy-types";
import { buildTopology, visiblePrefix } from "../galaxy/galaxy-topology";
import { gap } from "../galaxy/galaxy-math";

const first = Date.UTC(2024, 0, 1);
const page = (uid: string, kind = "topic", parentUid: string | null = null): NotePageDto => ({
  uid,
  title: "主题" + uid,
  kind,
  parentUid,
  createdAt: first,
  updatedAt: first,
  shortcut: null,
});
const fact = (uid: string, pageUid: string, i: number): NoteBlockDto => ({
  uid,
  pageUid,
  parentUid: pageUid,
  string: "记忆" + i,
  order: i,
  open: true,
  heading: 0,
  createdAt: first + DAY * (i + 1),
  updatedAt: first + DAY * (i + 1),
});
const ref = (src: string, dst: string, count = 1, kind = "page"): WikiLinkDto => ({ src, dst, count, kind });
function graph(pages: NotePageDto[], blocks: NoteBlockDto[] = [], links: WikiLinkDto[] = []) {
  return adaptGalaxy({ indexed: indexNotesGraph({ pages, blocks }), links });
}
function hubs(masses: number[]) {
  const pages = [page("me", "profile")],
    blocks: NoteBlockDto[] = [];
  for (const [i, mass] of masses.entries()) {
    const id = "h" + i;
    pages.push(page(id, i % 2 ? "moc" : "hub"), page("p" + i, "topic", id));
    for (let n = 2; n < mass; n++) blocks.push(fact("b" + i + "-" + n, "p" + i, n));
  }
  return { pages, blocks };
}
describe("adaptive galaxy topology", () => {
  it("has no live data or selectable pages before the first write", () => {
    const view = buildTopology(graph([]));
    expect(view.pages.size).toBe(0);
    expect(view.catalogue.length).toBe(0);
    expect(visiblePrefix(view.vertices, null)).toBe(0);
  });
  it("keeps a single orphan selectable on the drift belt without fabricating a profile vertex", () => {
    const v = buildTopology(graph([page("single")]));
    expect(v.stage).toBe("solar");
    expect(v.vertices).toHaveLength(1);
    expect(v.drift.map((p) => p.uid)).toEqual(["single"]);
    expect(v.drift[0].owner).toBe(v.pages.get("single"));
    expect(v.home.node).toBeUndefined();
    expect(v.catalogue.every(Number.isFinite)).toBe(true);
  });

  it("terminates for a lollipop parent chain entering a two-page cycle", () => {
    const pages = [page("tail", "topic", "a"), page("a", "topic", "b"), page("b", "topic", "a")];
    const view = buildTopology(graph(pages));
    expect(view.catalogue).toEqual(buildTopology(graph([...pages].reverse())).catalogue);
    expect(view.vertices).toHaveLength(3);
    expect(view.catalogue.every(Number.isFinite)).toBe(true);
    expect(view.domains).toHaveLength(1);
    for (const p of view.pages.values()) {
      expect(p.owner.owner).toBe(p.owner);
      expect(p.system).toBe(view.domains[0]);
      expect(p.children).not.toContain(p);
    }
  });

  it("keeps twelve personal nodes in solar view and resolves moons and a child-defined domain", () => {
    const pages = [
      page("me", "profile"),
      page("r", "rule"),
      { ...page("pin"), pinned: true },
      page("root"),
      page("one", "topic", "root"),
      page("two", "topic", "root"),
      page("moon", "topic", "one"),
    ];
    const v = buildTopology(
      graph(
        pages,
        Array.from({ length: 5 }, (_, i) => fact("b" + i, "moon", i)),
      ),
    );
    expect(v.vertices).toHaveLength(12);
    expect(v.stage).toBe("solar");
    expect(v.domains.map((s) => s.uid)).toEqual(["root"]);
    expect(v.home.children.map((p) => p.uid)).toEqual(["pin", "r"]);
    expect(v.pages.get("moon")?.owner.uid).toBe("one");
    expect(v.domains[0].mass).toBe(9);
    expect(v.pages.get("moon")?.node?.parentUid).toBe("one");
  });
  it.each<[number, string]>([
    [29, "solar"],
    [30, "cluster"],
    [299, "cluster"],
    [300, "spiral"],
  ])("changes morphology at %i live vertices", (n, stage) => {
    const { pages, blocks } = hubs([n - 1]);
    expect(buildTopology(graph(pages, blocks)).stage).toBe(stage);
  });
  it("gives a specialist 1,200 of 1,500 live vertices on one asymmetric arm", () => {
    const { pages, blocks } = hubs([1200, 110, 100, 89]);
    const view = buildTopology(graph(pages, blocks));
    expect(view.stage).toBe("spiral");
    expect(view.vertices).toHaveLength(1500);
    expect(view.groups.map((g) => g.map((s) => s.uid))).toEqual([["h0"]]);
    expect(view.domains[0].mass).toBe(1200);
    expect(view.domains[0].pitch).toBeGreaterThan(1);
    expect(view.domains.filter((s) => s.group == null)).toHaveLength(3);
  });
  it("keeps unlinked pages and isolated pairs on the belt in a fragmented cluster", () => {
    const { pages, blocks } = hubs([60, 54]);
    for (let i = 0; i < 65; i++) pages.push(page("loose" + i));
    const view = buildTopology(
      graph(pages, blocks, [ref("loose0", "loose1"), ref("loose3", "h0", 1, "mention")]),
    );
    expect(view.vertices).toHaveLength(180);
    expect(view.stage).toBe("cluster");
    expect(view.drift).toHaveLength(65);
    expect(view.drift.every((p) => gap(p.position, view.home.position) > 0.89)).toBe(true);
    expect(view.drift.every((p) => p.node?.uid === p.uid)).toBe(true);
  });
  it("pulls a filed bridge between arms without changing its breadcrumb ancestry at 1,800 vertices", () => {
    const { pages, blocks } = hubs([480, 420, 450, 449]);
    const refs = [ref("h0", "h1", 39), ref("h2", "h3", 42)];
    const before = buildTopology(graph(pages, blocks, refs));
    const after = buildTopology(graph(pages, blocks, [...refs, ref("p0", "h2", 12)]), before.cache);
    expect(after.vertices).toHaveLength(1800);
    expect(after.groups.length).toBe(2);
    expect(before.bridges).toHaveLength(0);
    const p = after.pages.get("p0")!;
    expect(p.bridge?.to.uid).toBe("h2");
    expect(p.system.uid).toBe("h0");
    const a = p.system.position,
      b = p.bridge!.to.position;
    const along = ((p.position.x - a.x) * (b.x - a.x) + (p.position.y - a.y) * (b.y - a.y)) / gap(a, b) ** 2;
    expect(along).toBeGreaterThan(0.5);
    expect(along).toBeLessThan(0.65);
  });
  it("propagates independent citation communities without a cap, with byte-identical reversed input", () => {
    const pages: NotePageDto[] = [],
      blocks: NoteBlockDto[] = [],
      links: WikiLinkDto[] = [];
    for (let i = 0; i < 52; i++) {
      const ids = ["a", "b", "c"].map((x) => x + i);
      pages.push(...ids.map((id) => page(id)));
      links.push(ref(ids[0], ids[1]), ref(ids[2], ids[1]), ref(ids[2], ids[0], 2, "block"));
    }
    for (let i = 0; i < 10000 - pages.length; i++)
      blocks.push(fact("b" + i, pages[i % pages.length].uid, i % 580));
    const view = buildTopology(graph(pages, blocks, links));
    const reversed = buildTopology(graph([...pages].reverse(), [...blocks].reverse(), [...links].reverse()));
    expect(view.vertices).toHaveLength(10000);
    expect(view.domains).toHaveLength(52);
    expect(view.drift).toHaveLength(0);
    expect(view.catalogue.byteLength).toBe(320000);
    expect(view.catalogue.every(Number.isFinite)).toBe(true);
    expect(view.catalogue.every((n, i) => Object.is(n, reversed.catalogue[i]))).toBe(true);
    expect(view.cache).toEqual(reversed.cache);
    expect(visiblePrefix(view.vertices, first + 400 * DAY)).toBeGreaterThan(
      visiblePrefix(view.vertices, first + 365 * DAY),
    );
    const extra = Array.from({ length: 10 }, (_, i) => fact("extra" + i, "b1", 600 + i));
    const appended = buildTopology(graph(pages, [...blocks, ...extra], links), view.cache);
    expect(appended.vertices).toHaveLength(10010);
    expect(appended.domains).toHaveLength(52);
    for (const system of appended.domains) {
      const angle = view.cache.anchors.get(system.uid)!.angle;
      expect(Math.abs(Math.atan2(system.position.y, system.position.x) - angle)).toBeLessThan(0.01);
    }
    const reset = buildTopology(graph(pages, blocks, links), { epoch: 1, anchors: new Map() });
    expect(reset.domains[0].anchor.angle).not.toBe(view.domains[0].anchor.angle);
  });
  it("retains all pages above the legacy 1,200-page limit and tolerates broken parents", () => {
    const pages = Array.from({ length: 1510 }, (_, i) => page("single" + i));
    pages.push(page("x", "topic", "y"), page("y", "topic", "x"));
    const view = buildTopology(graph(pages));
    expect(view.drift.length).toBe(1512);
    expect(view.catalogue.every(Number.isFinite)).toBe(true);
  });
  it("uses real block-aware clarification, activity, birth and weighted link data, excluding superseded records", () => {
    const pages = [page("a", "hub"), page("b"), page("c")];
    const blocks = [fact("f", "b", 9), { ...fact("old", "b", 0), props: { status: "superseded" } }];
    const item: ClarifyItemDto = {
      uid: "q",
      blockUid: "f",
      pageUid: null,
      status: "open",
      question: "选哪项？",
      options: [],
      evidence: [],
      answer: null,
      answeredBy: null,
      createdAt: first,
      updatedAt: first,
    };
    const source = adaptGalaxy({
      indexed: indexNotesGraph({ pages, blocks }),
      links: [ref("b", "a", 1, "block"), ref("b", "a", 1, "mention"), ref("c", "missing")],
      clarifyItems: [item],
      activity: {
        days: 1,
        seq: 1,
        epoch: "e",
        buckets: [{ day: "2024-02-28", ops: 1, created: 1, human: 1, migration: 0, superseded: 0 }],
      },
    });
    const view = buildTopology(source);
    expect(view.vertices).toHaveLength(4);
    expect(view.pages.get("b")?.node?.clarifyCount).toBe(1);
    expect(view.pages.get("b")?.system.uid).toBe("a");
    expect(view.domains[0].recent).toBe(0);
    expect(view.drift.map((p) => p.uid)).toEqual(["c"]);
    expect(visiblePrefix(view.vertices, first + 9 * DAY)).toBe(3);
    expect(visiblePrefix(view.vertices, first + 10 * DAY)).toBe(4);
    expect(view.references.map((r) => r.weight)).toEqual([1.5, 0.5]);
  });
});
