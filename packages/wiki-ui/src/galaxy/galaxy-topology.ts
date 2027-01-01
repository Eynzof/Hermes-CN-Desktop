/** Pure viewer layout. No database mutations, time reads or storage access. */
import type { GraphNode } from "../notesGraph";
import { compare, polar } from "./galaxy-math";
import { layout, catalogue } from "./galaxy-layout";
import type {
  Birth,
  GalaxyInput,
  LayoutCache,
  Page,
  Relation,
  RGB,
  System,
  Topology,
  Vertex,
} from "./galaxy-types";

class Topic implements Page {
  system!: System;
  owner: Page = this;
  position = polar(0, 0);
  children: Page[] = [];
  star = false;
  drift = false;
  outside = new Map<System, number>();
  facts = 0;
  incoming = 0;
  index = 0;
  slot = 0;
  orbit = 0;
  angle = 0;
  material = 0;
  tilt = 0;
  constructor(
    readonly uid: string,
    readonly title: string,
    readonly createdAt: number,
    readonly node?: GraphNode,
  ) {}
}
const hues: RGB[] = [
  [0.51, 0.78, 1],
  [1, 0.62, 0.235],
  [0.72, 0.62, 1],
  [0.39, 0.78, 1],
];
function star(page: Page, index: number): System {
  const system = Object.assign(page, {
    star: true,
    index,
    mass: 0,
    recent: 0,
    affinity: new Map<System, number>(),
    hue: index ? hues[index % 4] : ([1, 0.55, 0.137] as RGB),
    pitch: 0,
    span: 0,
    anchor: { angle: 0, radius: 0, z: 0 },
  });
  page.system = system;
  return system;
}
const born = (a: Pick<Birth, "uid" | "createdAt">, b: Pick<Birth, "uid" | "createdAt">) =>
  a.createdAt - b.createdAt || compare(a.uid, b.uid);
const priority = (a: Page, b: Page) => b.incoming + b.facts - a.incoming - a.facts || born(a, b);
const add = <K>(map: Map<K, number>, key: K, w: number) => map.set(key, (map.get(key) ?? 0) + w);

export function buildTopology(
  input: GalaxyInput,
  cache: LayoutCache = { epoch: 0, anchors: new Map() },
): Topology {
  const list: Page[] = [...input.pages].sort(born).map((n) => new Topic(n.uid, n.title, n.createdAt, n));
  const pages = new Map(list.map((p) => [p.uid, p]));
  const adjacent = new Map(list.map((p) => [p, new Map<Page, number>()]));
  const childCounts = new Map<Page, number>();
  const parent = (p: Page) => pages.get(p.node?.parentUid ?? "");
  const connect = (a: Page, b: Page, w: number) => {
    add(adjacent.get(a)!, b, w);
    add(adjacent.get(b)!, a, w);
  };
  const vertices: Vertex[] = list.map((page) => ({
    uid: page.uid,
    pageUid: page.uid,
    createdAt: page.createdAt,
    page,
    fact: false,
  }));
  for (const fact of input.facts) {
    const page = pages.get(fact.pageUid);
    if (!page) continue;
    page.facts++;
    vertices.push({ ...fact, createdAt: Math.max(page.createdAt, fact.createdAt), page, fact: true });
  }
  vertices.sort((a, b) => born(a, b) || Number(a.fact) - Number(b.fact));
  for (const page of list) {
    const root = parent(page);
    if (root && root !== page) {
      add(childCounts, root, 1);
      connect(page, root, 16);
    }
  }
  const references: Relation[] = [];
  const sortedLinks = [...input.links].sort(
    (a, b) => compare(a.src, b.src) || compare(a.dst, b.dst) || compare(a.kind, b.kind) || a.count - b.count,
  );
  for (const { src, dst, kind, count } of sortedLinks) {
    const from = pages.get(src),
      to = pages.get(dst);
    if (!from || !to || from === to) continue;
    const citations = Number.isFinite(count) ? Math.max(1, count) : 1;
    const weight = citations * (kind === "mention" ? 0.5 : kind === "block" ? 1.5 : 1);
    to.incoming += citations;
    connect(from, to, weight);
    references.push({
      from,
      to,
      weight,
      mention: kind === "mention",
      createdAt: Math.max(from.createdAt, to.createdAt),
    });
  }
  const kind = (p: Page) => p.node?.kind.toLowerCase();
  const profile = list.find((p) => kind(p) === "profile");
  const home = star(profile ?? new Topic("@home", "我的主星系", input.firstAt), 0);
  const personal = (p: Page) =>
    p === home ||
    p.node?.pinned ||
    ["profile", "rule", "preference", "personal_rule"].includes(kind(p) ?? "");
  const systems = [home];
  const assigned = new Map<Page, System>([[home, home]]);
  for (const p of list) {
    if (personal(p)) assigned.set(p, home);
    else if (kind(p) === "hub" || kind(p) === "moc" || (!parent(p) && (childCounts.get(p) ?? 0) >= 2)) {
      const seed = star(p, systems.length);
      systems.push(seed);
      assigned.set(p, seed);
    }
  }
  // Resolve ancestry once, including dangling parents and malformed cycles.
  const unfiled = new Set<Page>();
  for (const p of list) {
    let cursor: Page | undefined = p;
    const path = new Set<Page>();
    while (cursor && !path.has(cursor) && !assigned.has(cursor) && !unfiled.has(cursor)) {
      path.add(cursor);
      cursor = parent(cursor);
    }
    const root = cursor && assigned.get(cursor);
    for (const child of path)
      if (root) assigned.set(child, root);
      else unfiled.add(child);
  }
  const free = [...unfiled].sort(priority);
  const labels = new Map<Page, Page>(list.map((p) => [p, assigned.get(p) ?? p]));
  // Asynchronous weighted label propagation. One weak mention cannot annex an orphan.
  for (let round = 0; round < 24; round++) {
    let changed = false;
    for (const p of free) {
      const votes = new Map<Page, number>();
      for (const [neighbor, w] of adjacent.get(p)!) add(votes, labels.get(neighbor)!, w);
      const next =
        [...votes]
          .filter(([seed, w]) => !seed.star || w >= 2)
          .sort(([a, x], [b, y]) => y - x || Number(b.star) - Number(a.star) || priority(a, b))[0]?.[0] ?? p;
      if (next !== labels.get(p)) {
        labels.set(p, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const clusters = new Map<Page, Page[]>();
  for (const p of free) {
    const label = labels.get(p)!;
    if (label.star) {
      assigned.set(p, label.system);
      continue;
    }
    const group = clusters.get(label) ?? [];
    group.push(p);
    clusters.set(label, group);
  }
  const drift: Page[] = [];
  for (const group of clusters.values()) {
    if (group.length < 3) {
      for (const p of group) {
        p.drift = true;
        drift.push(p);
        assigned.set(p, home);
      }
      continue;
    }
    // Navigation-only proxies are never included in the catalogue or the plate.
    const first = [...group].sort(born)[0];
    const seed = star(new Topic("@" + first.uid, group[0].title, first.createdAt), systems.length);
    systems.push(seed);
    for (const p of group) assigned.set(p, seed);
  }
  drift.sort(born);
  const planets: Page[] = [];
  for (const p of list) p.system = assigned.get(p)!;
  for (const p of list) {
    if (p.star) continue;
    let top = p;
    const path = new Set<Page>();
    while (!personal(p) && !p.drift) {
      path.add(top);
      const next = parent(top);
      if (!next || next.star || next.drift || next.system !== p.system) break;
      if (path.has(next)) {
        top = p;
        break;
      }
      top = next;
    }
    p.owner = top;
    if (top === p) {
      p.index = planets.length;
      planets.push(p);
      if (!p.drift) p.system.children.push(p);
    } else {
      p.slot = top.children.length;
      top.children.push(p);
    }
  }
  for (const v of vertices) {
    if (v.page.drift) continue;
    const s = v.page.system;
    s.mass++;
    if (v.fact && v.createdAt >= input.recentSince) s.recent++;
  }
  for (const { from, to, weight } of references) {
    const a = from.owner,
      b = to.owner;
    if (a.system === b.system || a.drift || b.drift) continue;
    if (!a.star) add(a.outside, b.system, weight);
    if (!b.star) add(b.outside, a.system, weight);
  }
  for (const { from, to, weight } of references) {
    const a = from.owner,
      b = to.owner;
    if (a.system === b.system || a.drift || b.drift) continue;
    // Discount citations concentrated on a single widely used topic.
    const concentration = Math.max(a.outside.get(b.system) ?? 1, b.outside.get(a.system) ?? 1);
    const affinity = weight / Math.sqrt(concentration);
    add(a.system.affinity, b.system, affinity);
    add(b.system.affinity, a.system, affinity);
  }
  const view: Topology = {
    stage: vertices.length < 30 ? "solar" : vertices.length < 300 ? "cluster" : "spiral",
    home,
    domains: systems.slice(1),
    systems,
    groups: [],
    pages,
    planets,
    drift,
    bridges: [],
    references,
    vertices,
    catalogue: new Float32Array(vertices.length * 8),
    firstAt: input.firstAt,
    lastAt: input.lastAt,
    cache,
  };
  layout(view);
  catalogue(view);
  return view;
}

/** Inclusive birth cutoff shared by the GPU density field and hit testing. */
export function visiblePrefix(vertices: readonly Vertex[], cutoff: number | null) {
  if (cutoff === null) return vertices.length;
  let lo = 0,
    hi = vertices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (vertices[mid].createdAt <= cutoff) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
