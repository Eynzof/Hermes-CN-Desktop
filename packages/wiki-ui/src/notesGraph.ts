/**
 * Pure graph dataset builder, deterministic sector community detection
 * (parent_uid inheritance + weighted Label Propagation), Orrery ring
 * classification, and Barnes-Hut quadtree O(N log N) physics kernel.
 * Zero DOM dependencies.
 */

import {
  indexNotesGraph,
  isBlockSuperseded,
  isDailyPage,
  resolvePageUidByName,
  type ClarifyItemDto,
  type IndexedNotesGraph,
  type NotesGraphDto,
  type WikiLinkDto,
} from "./notes";

/** Syntax marker pages excluded from the visual graph to prevent noise hubs. */
const SYNTAX_PAGES: ReadonlySet<string> = new Set(["TODO", "DONE", "clarify"]);
const HUB_KINDS: ReadonlySet<string> = new Set(["hub", "moc"]);
const SEDIMENT_MS = 90 * 24 * 60 * 60 * 1000;
const RECENT_24H_MS = 24 * 60 * 60 * 1000;
const GOLDEN_ANGLE = 2.399963229728653;

export type GraphEdgeKind = "page" | "block" | "mention";

export interface GraphSector {
  readonly id: string;
  readonly label: string;
  readonly angle: number;
  readonly nodeCount: number;
}

export interface GraphNode {
  readonly uid: string;
  readonly title: string;
  readonly degree: number;
  readonly inCount: number;
  readonly outCount: number;
  readonly blockCount: number;
  readonly activeBlockCount: number;
  readonly supersededBlockCount: number;
  readonly clarifyCount: number;
  readonly isShortcut: boolean;
  readonly isDaily: boolean;
  readonly isNorthStar: boolean;
  readonly isHub: boolean;
  readonly ring: 0 | 1 | 2;
  readonly kind: string;
  readonly pinned: boolean;
  readonly parentUid: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly isSediment: boolean;
  readonly isRecent24h: boolean;
  readonly sectorId: string;
  readonly sectorLabel: string;
  readonly sectorAngle: number;
  readonly radius: number;
}

export interface GraphEdge {
  readonly source: string;
  readonly target: string;
  readonly src: string;
  readonly dst: string;
  readonly kind: GraphEdgeKind;
  readonly weight: number;
}

export interface GraphDataset {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly nodeMap: ReadonlyMap<string, GraphNode>;
  readonly neighbors: ReadonlyMap<string, ReadonlySet<string>>;
  readonly sectors: readonly GraphSector[];
  readonly communityMap: ReadonlyMap<string, string>;
  readonly totalPages: number;
  readonly hiddenDailyCount: number;
  readonly hiddenOrphanCount: number;
}

export interface BuildGraphDatasetOptions {
  readonly includeDaily?: boolean | undefined;
  readonly hideOrphans?: boolean | undefined;
  readonly maxNodes?: number | undefined;
  readonly links?: readonly WikiLinkDto[] | undefined;
  readonly clarifyItems?: readonly ClarifyItemDto[] | undefined;
  readonly nowMs?: number | undefined;
  readonly prevCommunityMap?: ReadonlyMap<string, string> | undefined;
}

/** Collect the focus node and all neighbor UIDs within `hops` graph steps. */
export function getNeighborhoodUids(
  dataset: GraphDataset,
  centerUid: string,
  hops = 1,
): Set<string> {
  const visited = new Set<string>();
  if (!dataset.nodeMap.has(centerUid)) return visited;
  visited.add(centerUid);
  let frontier = [centerUid];
  const depthLimit = Math.max(0, Math.floor(hops));
  for (let d = 0; d < depthLimit; d += 1) {
    const next: string[] = [];
    for (const uid of frontier) {
      const nb = dataset.neighbors.get(uid);
      if (!nb) continue;
      for (const target of nb) {
        if (!visited.has(target)) {
          visited.add(target);
          next.push(target);
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  return visited;
}

export function hashNodeUid(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function resolveRootAncestor(
  uid: string,
  parentByUid: ReadonlyMap<string, string | null>,
): string {
  let cur = uid;
  const seen = new Set<string>([uid]);
  while (true) {
    const parent = parentByUid.get(cur);
    if (!parent || !parentByUid.has(parent) || seen.has(parent)) return cur;
    seen.add(parent);
    cur = parent;
  }
}

/**
 * Deterministic sector/community detection combining `parentUid` inheritance
 * and weighted Label Propagation over `/v1/links` (or graph edges).
 * Warm-starts from `prevCommunityMap` when provided to minimize layout jumps.
 */
export function computeSectorCommunities(
  nodeUids: readonly string[],
  parentByUid: ReadonlyMap<string, string | null>,
  edges: readonly Pick<GraphEdge, "source" | "target" | "kind" | "weight">[],
  prevCommunityMap?: ReadonlyMap<string, string>,
): Map<string, string> {
  const sortedUids = [...nodeUids].sort();
  const labels = new Map<string, string>();
  const validSet = new Set(sortedUids);

  for (const uid of sortedUids) {
    const prev = prevCommunityMap?.get(uid);
    if (prev && validSet.has(prev)) {
      labels.set(uid, prev);
    } else {
      labels.set(uid, resolveRootAncestor(uid, parentByUid));
    }
  }

  const adj = new Map<string, Array<{ readonly to: string; readonly w: number }>>();
  for (const uid of sortedUids) adj.set(uid, []);
  for (const e of edges) {
    if (!validSet.has(e.source) || !validSet.has(e.target) || e.source === e.target) continue;
    const kindFactor = e.kind === "mention" ? 1 : 2;
    const w = Math.max(1, e.weight) * kindFactor;
    adj.get(e.source)!.push({ to: e.target, w });
    adj.get(e.target)!.push({ to: e.source, w });
  }
  // Parent-child links receive strong structural affinity.
  for (const uid of sortedUids) {
    const parent = parentByUid.get(uid);
    if (parent && validSet.has(parent) && parent !== uid) {
      adj.get(uid)!.push({ to: parent, w: 4 });
      adj.get(parent)!.push({ to: uid, w: 4 });
    }
  }

  for (let iter = 0; iter < 12; iter += 1) {
    let changed = false;
    for (const uid of sortedUids) {
      const neighbors = adj.get(uid);
      if (!neighbors || neighbors.length === 0) continue;
      const scores = new Map<string, number>();
      const curLabel = labels.get(uid)!;
      scores.set(curLabel, 0.5);
      for (const edge of neighbors) {
        const lbl = labels.get(edge.to)!;
        scores.set(lbl, (scores.get(lbl) ?? 0) + edge.w);
      }
      let bestLabel = curLabel;
      let bestScore = -1;
      for (const [lbl, score] of scores.entries()) {
        if (score > bestScore || (score === bestScore && lbl < bestLabel)) {
          bestScore = score;
          bestLabel = lbl;
        }
      }
      if (bestLabel !== curLabel) {
        labels.set(uid, bestLabel);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Collapse tiny singleton/pair communities into at most 6 top communities when graph is large.
  const sizes = new Map<string, number>();
  for (const lbl of labels.values()) sizes.set(lbl, (sizes.get(lbl) ?? 0) + 1);
  const ranked = [...sizes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (ranked.length > 6) {
    const keep = new Set(ranked.slice(0, 6).map(([lbl]) => lbl));
    const fallback = ranked[0]![0];
    for (const uid of sortedUids) {
      const lbl = labels.get(uid)!;
      if (keep.has(lbl)) continue;
      // Pick strongest kept neighbor community, else largest community.
      let bestKept = fallback;
      let bestW = -1;
      for (const nb of adj.get(uid) ?? []) {
        const nbLbl = labels.get(nb.to)!;
        if (keep.has(nbLbl) && nb.w > bestW) {
          bestW = nb.w;
          bestKept = nbLbl;
        }
      }
      labels.set(uid, bestKept);
    }
  }
  return labels;
}

export function buildGraphDataset(
  src: IndexedNotesGraph,
  opts: BuildGraphDatasetOptions = {},
): GraphDataset {
  const includeDaily = opts.includeDaily ?? false;
  const hideOrphans = opts.hideOrphans ?? false;
  const maxNodes = opts.maxNodes ?? 1200;
  const nowMs = opts.nowMs ?? Date.now();

  const blockCounts = new Map<string, number>();
  const activeBlockCounts = new Map<string, number>();
  const supersededBlockCounts = new Map<string, number>();
  for (const b of src.blocks.values()) {
    blockCounts.set(b.pageUid, (blockCounts.get(b.pageUid) ?? 0) + 1);
    if (isBlockSuperseded(b)) {
      supersededBlockCounts.set(b.pageUid, (supersededBlockCounts.get(b.pageUid) ?? 0) + 1);
    } else {
      activeBlockCounts.set(b.pageUid, (activeBlockCounts.get(b.pageUid) ?? 0) + 1);
    }
  }

  const clarifyCounts = new Map<string, number>();
  for (const item of opts.clarifyItems ?? []) {
    if (item.status !== "open") continue;
    const pageUid = item.pageUid ?? (item.blockUid ? src.blocks.get(item.blockUid)?.pageUid ?? null : null);
    if (pageUid) {
      clarifyCounts.set(pageUid, (clarifyCounts.get(pageUid) ?? 0) + 1);
    }
  }

  const childPageCounts = new Map<string, number>();
  for (const p of src.pages.values()) {
    if (p.parentUid) {
      childPageCounts.set(p.parentUid, (childPageCounts.get(p.parentUid) ?? 0) + 1);
    }
  }

  let hiddenDailyCount = 0;
  const candidateUids = new Set<string>();
  const dailyFlags = new Map<string, boolean>();

  for (const p of src.pages.values()) {
    if (SYNTAX_PAGES.has(p.title)) continue;
    const daily = isDailyPage(p);
    dailyFlags.set(p.uid, daily);
    const bCount = blockCounts.get(p.uid) ?? 0;
    if (daily && bCount === 0) {
      hiddenDailyCount += 1;
      continue;
    }
    if (daily && !includeDaily) {
      hiddenDailyCount += 1;
      continue;
    }
    candidateUids.add(p.uid);
  }

  const edgeMap = new Map<
    string,
    { source: string; target: string; src: string; dst: string; kind: GraphEdgeKind; weight: number }
  >();
  const outSet = new Map<string, Set<string>>();
  const inSet = new Map<string, Set<string>>();

  const addLink = (fromUid: string, toUid: string, kind: GraphEdgeKind, count = 1) => {
    if (fromUid === toUid) return;
    if (!candidateUids.has(fromUid) || !candidateUids.has(toUid)) return;
    let outBucket = outSet.get(fromUid);
    if (!outBucket) {
      outBucket = new Set();
      outSet.set(fromUid, outBucket);
    }
    outBucket.add(toUid);
    let inBucket = inSet.get(toUid);
    if (!inBucket) {
      inBucket = new Set();
      inSet.set(toUid, inBucket);
    }
    inBucket.add(fromUid);

    const a = fromUid < toUid ? fromUid : toUid;
    const b = fromUid < toUid ? toUid : fromUid;
    const key = `${a}\0${b}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.weight += count;
      // Explicit page/block links always take visual precedence over implicit mentions.
      if (existing.kind === "mention" && kind !== "mention") {
        existing.kind = kind;
        existing.src = fromUid;
        existing.dst = toUid;
      }
    } else {
      edgeMap.set(key, { source: a, target: b, src: fromUid, dst: toUid, kind, weight: count });
    }
  };

  if (opts.links && opts.links.length > 0) {
    for (const link of opts.links) {
      const normalizedKind: GraphEdgeKind =
        link.kind === "mention" ? "mention" : link.kind === "block" ? "block" : "page";
      addLink(link.src, link.dst, normalizedKind, Math.max(1, link.count));
    }
  } else {
    for (const [blockUid, titles] of src.refsOut.entries()) {
      const b = src.blocks.get(blockUid);
      if (!b || isBlockSuperseded(b)) continue;
      for (const title of titles) {
        const targetUid = resolvePageUidByName(src, title);
        if (targetUid) addLink(b.pageUid, targetUid, "page", 1);
      }
    }
    for (const [blockUid, targetBlocks] of src.blockRefsOut.entries()) {
      const b = src.blocks.get(blockUid);
      if (!b || isBlockSuperseded(b)) continue;
      for (const tbUid of targetBlocks) {
        const tb = src.blocks.get(tbUid);
        if (tb) addLink(b.pageUid, tb.pageUid, "block", 1);
      }
    }
  }

  const neighbors = new Map<string, Set<string>>();
  for (const e of edgeMap.values()) {
    let sa = neighbors.get(e.source);
    if (!sa) {
      sa = new Set();
      neighbors.set(e.source, sa);
    }
    sa.add(e.target);
    let sb = neighbors.get(e.target);
    if (!sb) {
      sb = new Set();
      neighbors.set(e.target, sb);
    }
    sb.add(e.source);
  }

  let hiddenOrphanCount = 0;
  const keptUids: string[] = [];
  for (const uid of candidateUids) {
    const deg = neighbors.get(uid)?.size ?? 0;
    if (hideOrphans && deg === 0) {
      hiddenOrphanCount += 1;
      continue;
    }
    keptUids.push(uid);
  }

  const parentByUid = new Map<string, string | null>();
  for (const uid of keptUids) {
    parentByUid.set(uid, src.pages.get(uid)?.parentUid ?? null);
  }

  const preliminaryEdges = [...edgeMap.values()].filter(
    (e) => parentByUid.has(e.source) && parentByUid.has(e.target),
  );
  const communityMap = computeSectorCommunities(
    keptUids,
    parentByUid,
    preliminaryEdges,
    opts.prevCommunityMap,
  );

  // Assign deterministic angles and representative titles for each community.
  const communityMembers = new Map<string, string[]>();
  for (const uid of keptUids) {
    const cid = communityMap.get(uid) ?? uid;
    let list = communityMembers.get(cid);
    if (!list) {
      list = [];
      communityMembers.set(cid, list);
    }
    list.push(uid);
  }
  const orderedCommunities = [...communityMembers.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );

  const sectorInfo = new Map<string, GraphSector>();
  const sectorCount = Math.max(1, orderedCommunities.length);
  orderedCommunities.forEach(([cid, members], idx) => {
    // Representative label: prefer root page itself or highest-degree member.
    let repUid = members[0]!;
    let bestRank = -1;
    for (const m of members) {
      const p = src.pages.get(m);
      const rank = (m === cid ? 100 : 0) + (p?.pinned ? 30 : 0) + (neighbors.get(m)?.size ?? 0);
      if (rank > bestRank) {
        bestRank = rank;
        repUid = m;
      }
    }
    const label = src.pages.get(repUid)?.title ?? "主题星群";
    const angle = -Math.PI * 0.72 + (idx / sectorCount) * Math.PI * 2;
    sectorInfo.set(cid, { id: cid, label, angle, nodeCount: members.length });
  });

  let nodes: GraphNode[] = [];
  for (const uid of keptUids) {
    const p = src.pages.get(uid);
    if (!p) continue;
    const deg = neighbors.get(uid)?.size ?? 0;
    const kind = (p.kind || "topic").trim();
    const kindLower = kind.toLowerCase();
    const pinned = Boolean(p.pinned);
    const isNorthStar = pinned;
    const isHub = !isNorthStar && (HUB_KINDS.has(kindLower) || (childPageCounts.get(uid) ?? 0) >= 2 || deg >= 6);
    const ring: 0 | 1 | 2 = isNorthStar ? 0 : isHub ? 1 : 2;
    const isShortcut = p.shortcut !== null || pinned;
    const activeBlockCount = activeBlockCounts.get(uid) ?? 0;
    const supersededBlockCount = supersededBlockCounts.get(uid) ?? 0;
    const clarifyCount = clarifyCounts.get(uid) ?? 0;
    const ageMs = Math.max(0, nowMs - p.updatedAt);
    const isSediment = p.updatedAt > 0 && ageMs >= SEDIMENT_MS && !isNorthStar && clarifyCount === 0;
    const isRecent24h = p.updatedAt > 0 && ageMs <= RECENT_24H_MS;
    const cid = communityMap.get(uid) ?? uid;
    const sec = sectorInfo.get(cid);
    const baseR = isNorthStar
      ? 5.4
      : isHub
        ? 4.9
        : Math.min(4.8, 2.2 + Math.sqrt(Math.max(1, activeBlockCount)) * 0.36 + Math.log1p(deg) * 0.48);

    nodes.push({
      uid,
      title: p.title,
      degree: deg,
      inCount: inSet.get(uid)?.size ?? 0,
      outCount: outSet.get(uid)?.size ?? 0,
      blockCount: blockCounts.get(uid) ?? 0,
      activeBlockCount,
      supersededBlockCount,
      clarifyCount,
      isShortcut,
      isDaily: dailyFlags.get(uid) ?? false,
      isNorthStar,
      isHub,
      ring,
      kind,
      pinned,
      parentUid: p.parentUid ?? null,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      isSediment,
      isRecent24h,
      sectorId: cid,
      sectorLabel: sec?.label ?? "个人记忆",
      sectorAngle: sec?.angle ?? 0,
      radius: Math.max(2.2, Math.min(6.4, baseR)),
    });
  }

  if (nodes.length > maxNodes) {
    nodes.sort((a, b) => {
      if (a.isNorthStar !== b.isNorthStar) return a.isNorthStar ? -1 : 1;
      if (b.clarifyCount !== a.clarifyCount) return b.clarifyCount - a.clarifyCount;
      if (b.degree !== a.degree) return b.degree - a.degree;
      return b.updatedAt - a.updatedAt;
    });
    nodes = nodes.slice(0, maxNodes);
  }

  const nodeMap = new Map(nodes.map((n) => [n.uid, n]));
  const edges: GraphEdge[] = preliminaryEdges.filter(
    (e) => nodeMap.has(e.source) && nodeMap.has(e.target),
  );
  const keptNeighbors = new Map<string, Set<string>>();
  for (const n of nodes) keptNeighbors.set(n.uid, new Set());
  for (const e of edges) {
    keptNeighbors.get(e.source)!.add(e.target);
    keptNeighbors.get(e.target)!.add(e.source);
  }

  // Only surface sector rim labels when nodes >= 12 and communities >= 2.
  const activeSectors: GraphSector[] =
    nodes.length >= 12 && orderedCommunities.length >= 2
      ? orderedCommunities
          .map(([cid]) => sectorInfo.get(cid)!)
          .filter((sec) => sec.nodeCount >= 2)
      : [];

  return {
    nodes,
    edges,
    nodeMap,
    neighbors: keptNeighbors,
    sectors: activeSectors,
    communityMap,
    totalPages: src.pages.size,
    hiddenDailyCount,
    hiddenOrphanCount,
  };
}

export function buildGraphDatasetFromNotesGraph(
  graph: NotesGraphDto,
  opts: BuildGraphDatasetOptions = {},
): GraphDataset {
  return buildGraphDataset(indexNotesGraph(graph), opts);
}

/* ── Orrery Initial Placement & Barnes-Hut Quadtree Physics ───────────── */

export interface SimGraphNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  sx: number;
  sy: number;
  sr: number;
  birthAnim?: number;
  sonarT?: number;
  sonarColor?: "ok" | "warn" | "heal";
  recalledT?: number;
}

export interface SimGraphEdge {
  readonly a: SimGraphNode;
  readonly b: SimGraphNode;
  readonly srcUid: string;
  readonly dstUid: string;
  readonly kind: GraphEdgeKind;
  readonly weight: number;
  readonly curve: number;
  drawProgress: number;
}

export const ORRERY_RING_RADII = [108, 204, 318] as const;

/**
 * Compute initial Orrery coordinates around the origin `"我"` core:
 * - `< 8` nodes: clean golden-angle choreographed placement (zero chaotic force soup).
 * - `>= 8` nodes: Ring-0 North Stars on inner orbit, Ring-1 hubs on mid orbit,
 *   Ring-2 sector leaves clustered around their deterministic `sectorAngle`.
 */
export function computeOrreryInitialPosition(
  node: GraphNode,
  index: number,
  totalNodes: number,
  ring0Index: number,
  ring0Total: number,
): { readonly x: number; readonly y: number } {
  if (totalNodes < 8) {
    const angle = -Math.PI / 2 + index * GOLDEN_ANGLE;
    const rad = node.ring === 0 ? 108 : 176;
    return { x: Math.cos(angle) * rad, y: Math.sin(angle) * rad };
  }
  const jitterA = hashNodeUid(`${node.uid}:ja`) - 0.5;
  const jitterR = hashNodeUid(`${node.uid}:jr`) - 0.5;
  if (node.ring === 0) {
    const angle = -Math.PI * 0.65 + (ring0Index / Math.max(1, ring0Total)) * Math.PI * 2;
    const rad = ORRERY_RING_RADII[0] + jitterR * 16;
    return { x: Math.cos(angle) * rad, y: Math.sin(angle) * rad };
  }
  if (node.ring === 1) {
    const angle = node.sectorAngle + jitterA * 0.62;
    const rad = ORRERY_RING_RADII[1] + jitterR * 34;
    return { x: Math.cos(angle) * rad, y: Math.sin(angle) * rad };
  }
  const angle = node.sectorAngle + jitterA * 0.94;
  const scaleOut = totalNodes > 180 ? Math.sqrt(totalNodes / 90) : 1;
  const rad = (284 + hashNodeUid(`${node.uid}:r2`) * 96) * Math.min(1.85, scaleOut);
  return { x: Math.cos(angle) * rad, y: Math.sin(angle) * rad };
}

interface QuadNode {
  x0: number;
  y0: number;
  size: number;
  mass: number;
  cx: number;
  cy: number;
  body: SimGraphNode | null;
  children: (QuadNode | null)[] | null;
}

function makeQuad(x0: number, y0: number, size: number): QuadNode {
  return { x0, y0, size, mass: 0, cx: 0, cy: 0, body: null, children: null };
}

function quadInsert(q: QuadNode, node: SimGraphNode, depth = 0): void {
  if (q.mass === 0) {
    q.body = node;
    q.mass = 1;
    q.cx = node.x;
    q.cy = node.y;
    return;
  }
  const nextMass = q.mass + 1;
  q.cx = (q.cx * q.mass + node.x) / nextMass;
  q.cy = (q.cy * q.mass + node.y) / nextMass;
  q.mass = nextMass;

  if (depth >= 16 || q.size < 1) return;

  const half = q.size * 0.5;
  const midX = q.x0 + half;
  const midY = q.y0 + half;

  const childIdx = (p: SimGraphNode) => (p.x >= midX ? 1 : 0) + (p.y >= midY ? 2 : 0);
  const putChild = (p: SimGraphNode) => {
    const idx = childIdx(p);
    let child = q.children![idx];
    if (!child) {
      const cx0 = idx & 1 ? midX : q.x0;
      const cy0 = idx & 2 ? midY : q.y0;
      child = makeQuad(cx0, cy0, half);
      q.children![idx] = child;
    }
    quadInsert(child, p, depth + 1);
  };

  if (!q.children) {
    q.children = [null, null, null, null];
    const existing = q.body;
    q.body = null;
    if (existing) putChild(existing);
  }
  putChild(node);
}

function applyBarnesHut(q: QuadNode, node: SimGraphNode, repulse: number, alpha: number): void {
  if (q.mass === 0) return;
  if (q.body === node && !q.children) return;

  let dx = q.cx - node.x;
  let dy = q.cy - node.y;
  let d2 = dx * dx + dy * dy;

  if (!q.children) {
    if (d2 < 25) {
      dx = (hashNodeUid(node.uid) - 0.5) * 6;
      dy = (hashNodeUid(`${node.uid}y`) - 0.5) * 6;
      d2 = Math.max(25, dx * dx + dy * dy);
    }
    const d = Math.sqrt(d2);
    const f = (repulse * q.mass * alpha) / d2;
    node.vx -= (dx / d) * f;
    node.vy -= (dy / d) * f;
    return;
  }

  if (q.size * q.size < 0.61 * d2) {
    const d = Math.sqrt(d2);
    const f = (repulse * q.mass * alpha) / d2;
    node.vx -= (dx / d) * f;
    node.vy -= (dy / d) * f;
    return;
  }

  for (let i = 0; i < 4; i += 1) {
    const c = q.children[i];
    if (c) applyBarnesHut(c, node, repulse, alpha);
  }
}

export function stepGraphPhysics(
  nodes: readonly SimGraphNode[],
  edges: readonly Pick<SimGraphEdge, "a" | "b" | "weight">[],
  pinnedUid: string | null,
  alpha: number,
): void {
  const n = nodes.length;
  if (n === 0) return;

  const repulse = n > 240 ? 3200 : 2200;
  const springLen = n > 240 ? 112 : 90;
  const springK = n > 240 ? 0.028 : 0.036;
  const scaleOut = n > 180 ? Math.min(1.85, Math.sqrt(n / 90)) : 1;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    if (node.x < minX) minX = node.x;
    if (node.x > maxX) maxX = node.x;
    if (node.y < minY) minY = node.y;
    if (node.y > maxY) maxY = node.y;
  }
  const span = Math.max(64, maxX - minX, maxY - minY) + 16;
  const root = makeQuad(minX - 8, minY - 8, span);
  for (const node of nodes) quadInsert(root, node);
  for (const node of nodes) applyBarnesHut(root, node, repulse, alpha);

  for (const e of edges) {
    const dx = e.b.x - e.a.x;
    const dy = e.b.y - e.a.y;
    const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    const target = springLen + Math.log1p(e.a.degree + e.b.degree) * 14;
    const force = (d - target) * springK * (1 + Math.min(1.6, e.weight - 1) * 0.1) * alpha;
    const fx = (dx / d) * force;
    const fy = (dy / d) * force;
    e.a.vx += fx;
    e.a.vy += fy;
    e.b.vx -= fx;
    e.b.vy -= fy;
  }

  const damp = 0.78;
  for (const node of nodes) {
    if (node.uid === pinnedUid) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    // Gentle Orrery radial orbit pull + clear central "我" zone (r >= 62).
    const r = Math.hypot(node.x, node.y) || 1;
    const baseTargetR = ORRERY_RING_RADII[node.ring] ?? ORRERY_RING_RADII[2];
    const targetR = node.ring === 2 ? baseTargetR * scaleOut : baseTargetR;
    const radialK = node.ring === 0 ? 0.042 : node.ring === 1 ? 0.026 : 0.018;
    const radialPull = (targetR - r) * radialK * alpha;
    node.vx += (node.x / r) * radialPull;
    node.vy += (node.y / r) * radialPull;

    if (r < 62) {
      const push = (62 - r) * 0.18 * alpha;
      node.vx += (node.x / r) * push;
      node.vy += (node.y / r) * push;
    }

    node.vx *= damp;
    node.vy *= damp;
    const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
    if (speed > 20) {
      node.vx = (node.vx / speed) * 20;
      node.vy = (node.vy / speed) * 20;
    }
    node.x += node.vx;
    node.y += node.vy;
  }
}
