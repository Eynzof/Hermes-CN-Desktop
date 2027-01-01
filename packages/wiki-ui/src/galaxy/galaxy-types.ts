import {
  isBlockSuperseded,
  type IndexedNotesGraph,
  type ClarifyItemDto,
  type WikiActivityDto,
  type WikiJourneyDto,
  type WikiLinkDto,
} from "../notes";
import { buildGraphDataset, type GraphDataset, type GraphNode } from "../notesGraph";
import type { HoveredNodeTip } from "../components/useWikiGraphCanvas";

export interface GalaxySource {
  indexed: IndexedNotesGraph;
  links?: readonly WikiLinkDto[];
  clarifyItems?: readonly ClarifyItemDto[];
  journey?: WikiJourneyDto | null;
  activity?: WikiActivityDto | null;
  /** Respect the existing search, daily page and orphan filters. */
  dataset?: GraphDataset;
}

export interface GalaxyInput {
  pages: readonly GraphNode[];
  facts: readonly Birth[];
  links: readonly WikiLinkDto[];
  firstAt: number;
  lastAt: number;
  recentSince: number;
}

export interface Birth {
  uid: string;
  pageUid: string;
  createdAt: number;
}

export const DAY = 86_400_000;

export function adaptGalaxy(source: GalaxySource): GalaxyInput {
  const { indexed, links, clarifyItems, activity, journey } = source;
  const data = source.dataset ?? buildGraphDataset(indexed, { links, clarifyItems, maxNodes: Infinity });
  const facts: Birth[] = [];
  let firstAt = Infinity,
    lastAt = 0;
  function track(time: number) {
    if (time > 0 && Number.isFinite(time)) {
      firstAt = Math.min(firstAt, time);
      lastAt = Math.max(lastAt, time);
    }
  }
  for (const page of data.nodes) track(page.createdAt);
  for (const block of indexed.blocks.values()) {
    if (!data.nodeMap.has(block.pageUid) || isBlockSuperseded(block)) continue;
    const { uid, pageUid, createdAt } = block;
    facts.push({ uid, pageUid, createdAt });
    track(createdAt);
  }
  if (data.nodes.length && journey?.firstAt) track(journey.firstAt);
  // Activity defines the recent window, never the birth date of a page or a fact.
  let latest = lastAt;
  for (const bucket of activity?.buckets ?? []) {
    const time = Date.parse(bucket.day);
    if (Number.isFinite(time) && bucket.ops + bucket.created > 0) latest = Math.max(latest, time);
  }
  const references = links?.length
    ? links
    : data.edges.map(({ src, dst, kind, weight }) => ({ src, dst, kind, count: weight }));
  return {
    pages: data.nodes,
    facts,
    links: references,
    firstAt: firstAt === Infinity ? (journey?.firstAt ?? 0) : firstAt,
    lastAt,
    recentSince: latest - 30 * DAY,
  };
}

export interface Point {
  x: number;
  y: number;
  z: number;
}
export type RGB = readonly [number, number, number];
export interface Anchor {
  angle: number;
  radius: number;
  z: number;
}
export interface LayoutCache {
  epoch: number;
  anchors: ReadonlyMap<string, Anchor>;
}

export interface Page {
  uid: string;
  title: string;
  createdAt: number;
  node?: GraphNode;
  position: Point;
  system: System;
  owner: Page;
  children: Page[];
  star: boolean;
  drift: boolean;
  bridge?: { to: System; weight: number };
  outside: Map<System, number>;
  pull?: Point;
  facts: number;
  incoming: number;
  index: number;
  slot: number;
  orbit: number;
  angle: number;
  material: number;
  tilt: number;
}
export interface System extends Page {
  affinity: Map<System, number>;
  recent: number;
  mass: number;
  hue: RGB;
  group?: number;
  pitch: number;
  span: number;
  anchor: Anchor;
}
export interface Relation {
  from: Page;
  to: Page;
  weight: number;
  mention: boolean;
  createdAt: number;
}
export interface Vertex extends Birth {
  page: Page;
  fact: boolean;
}
export interface Topology {
  stage: "solar" | "cluster" | "spiral";
  home: System;
  domains: System[];
  systems: System[];
  groups: System[][];
  pages: Map<string, Page>;
  planets: Page[];
  drift: Page[];
  bridges: Page[];
  references: Relation[];
  vertices: Vertex[];
  catalogue: Float32Array<ArrayBuffer>;
  cache: LayoutCache;
  firstAt: number;
  lastAt: number;
}
export type Mode = "idle" | "playing" | "paused" | "cinema";
export interface Navigation {
  mode: Mode;
  domain?: string;
  planet?: string;
}
export interface GalaxyOptions extends GalaxySource {
  dataset: GraphDataset;
  graphId: string;
  layoutSeed: number;
  selectedUid: string | null;
  privacyMasked: boolean;
  showMentions: boolean;
  hasBanner: boolean;
  filterMode: "all" | "pinned" | "clarify";
  matchSet: ReadonlySet<string> | null;
  cutoffMs: number | null;
  timelineProgress: number;
  onTimeline: (progress: number) => void;
  onDomain: (name: string | undefined) => void;
  onNavigation: (next: Navigation) => void;
  onSelect: (uid: string | null) => void;
  onHover: (tip: HoveredNodeTip | null) => void;
  onInteract?: () => void;
  onOpen: (uid: string) => void;
  onFallback: () => void;
}
