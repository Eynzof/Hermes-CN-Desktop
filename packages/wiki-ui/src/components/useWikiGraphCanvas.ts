/**
 * Canvas 2D + Barnes-Hut Orrery simulation controller hook for `WikiKnowledgeGraph`.
 * Delegates math/stepping to `wiki-canvas-camera.ts`, drawing to `wiki-canvas-draw.ts`,
 * and pointer/wheel handlers to `wiki-canvas-interactions.ts`.
 */

import { useEffect, useMemo, useRef, type MutableRefObject, type RefObject } from "react";

import {
  computeOrreryInitialPosition,
  hashNodeUid,
  stepGraphPhysics,
  type GraphDataset,
  type SimGraphEdge,
  type SimGraphNode,
} from "../notesGraph";
import { prefersReducedMotion } from "./Collapsible";
import {
  applyCenterOnNode,
  applyFitView,
  applyZoomBy,
  computeVisibleMetrics,
  stepObservatoryFrame,
  type HudInsets,
  type ObservatoryCamera,
} from "./wiki-canvas-camera";
import { drawObservatoryCanvas, type LiveRecallComet } from "./wiki-canvas-draw";
import { attachCanvasInteractions, type HoveredNodeTip } from "./wiki-canvas-interactions";
import {
  GlowSpriteCache,
  readGraphThemeColors,
  type GraphThemeColors,
} from "./wiki-graph-theme";

export type { HoveredNodeTip } from "./wiki-canvas-interactions";

export interface NodePositionSnapshot {
  readonly uid: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly isNorthStar: boolean;
  readonly isHub: boolean;
  readonly degree: number;
}

export interface WikiGraphCameraControls {
  readonly fitViewRef: MutableRefObject<((animate?: boolean) => void) | null>;
  readonly zoomByRef: MutableRefObject<((factor: number, animate?: boolean) => void) | null>;
  readonly centerOnNodeRef: MutableRefObject<((uid: string, animate?: boolean) => void) | null>;
  readonly ensureNodeVisibleRef: MutableRefObject<((uid: string) => void) | null>;
  readonly triggerSonarRef: MutableRefObject<((uid: string, color?: "ok" | "warn" | "heal") => void) | null>;
  readonly launchCometsRef: MutableRefObject<((pageUids: readonly string[]) => void) | null>;
  readonly startArrivalAnimRef: MutableRefObject<((pageUids: readonly string[]) => void) | null>;
  readonly startMigrationSweepRef: MutableRefObject<(() => void) | null>;
  readonly skipAnimsRef: MutableRefObject<(() => void) | null>;
  readonly getPositionsRef: MutableRefObject<(() => readonly NodePositionSnapshot[]) | null>;
}

interface UseWikiGraphCanvasArgs {
  readonly enabled?: boolean;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly dataset: GraphDataset;
  readonly layoutSeed: number;
  readonly selectedUid: string | null;
  readonly matchSet: ReadonlySet<string> | null;
  readonly filterMode: "all" | "pinned" | "clarify";
  readonly showMentions: boolean;
  readonly cutoffMs: number | null;
  readonly privacyMasked: boolean;
  readonly selectedRef: MutableRefObject<string | null>;
  readonly matchSetRef: MutableRefObject<ReadonlySet<string> | null>;
  readonly neighborsRef: MutableRefObject<ReadonlyMap<string, ReadonlySet<string>>>;
  readonly selectNodeRef: MutableRefObject<
    (uid: string | null, opts?: { readonly pushHistory?: boolean; readonly center?: boolean; readonly ensureVisible?: boolean }) => void
  >;
  readonly onOpenFullPageRef: MutableRefObject<(pageUid: string) => void>;
  readonly onDismissSelection: () => void;
  readonly onHoverTipChange?: ((tip: HoveredNodeTip | null) => void) | undefined;
  readonly onUserInteract?: (() => void) | undefined;
}

interface SimState {
  nodes: SimGraphNode[];
  nodeByUid: Map<string, SimGraphNode>;
  edges: SimGraphEdge[];
  sectors: GraphDataset["sectors"];
  cam: ObservatoryCamera;
  hoverUid: string | null;
  dragUid: string | null;
  focusMix: number;
  visualFocusUid: string | null;
  reticleAngle: number;
  alpha: number;
  colors: GraphThemeColors;
  w: number;
  h: number;
  hudInsets: HudInsets;
  animTime: number;
  breatheUntilMs: number;
  physicsAccum: number;
  dragReleasedAtMs: number | null;
  comets: LiveRecallComet[];
  filterMode: "all" | "pinned" | "clarify";
  showMentions: boolean;
  cutoffMs: number | null;
  privacyMasked: boolean;
}

const MAX_CONCURRENT_COMETS = 6;
const BREATHE_EMPTY_WINDOW_MS = 18_000;
const BREATHE_NORMAL_WINDOW_MS = 3_000;
const BREATHE_LARGE_WINDOW_MS = 2_400;
const LARGE_GRAPH_NODE_THRESHOLD = 150;

function breatheWindowForNodeCount(nodeCount: number): number {
  if (nodeCount === 0) return BREATHE_EMPTY_WINDOW_MS;
  if (nodeCount >= LARGE_GRAPH_NODE_THRESHOLD) return BREATHE_LARGE_WINDOW_MS;
  return BREATHE_NORMAL_WINDOW_MS;
}

function measureStageHudInsets(stage: HTMLElement, h: number): HudInsets {
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.height <= 0 || h <= 0) {
    return { top: 56, bottom: 72 };
  }
  const toolbar = stage.querySelector<HTMLElement>(".wk-graph-toolbar");
  const dock = stage.querySelector<HTMLElement>(".wk-bottom-dock");
  const toolbarRect = toolbar?.getBoundingClientRect();
  const dockRect = dock?.getBoundingClientRect();
  const top =
    toolbarRect && toolbarRect.height > 0
      ? Math.max(0, Math.min(h * 0.45, toolbarRect.bottom - stageRect.top))
      : 56;
  const bottom =
    dockRect && dockRect.height > 0
      ? Math.max(0, Math.min(h * 0.45, stageRect.bottom - dockRect.top))
      : 72;
  return { top, bottom };
}

export function useWikiGraphCanvas({
  enabled = true,
  stageRef,
  canvasRef,
  dataset,
  layoutSeed,
  selectedUid,
  matchSet,
  filterMode,
  showMentions,
  cutoffMs,
  privacyMasked,
  selectedRef,
  matchSetRef,
  neighborsRef,
  selectNodeRef,
  onOpenFullPageRef,
  onDismissSelection,
  onHoverTipChange,
  onUserInteract,
}: UseWikiGraphCanvasArgs): WikiGraphCameraControls {
  const fitViewRef = useRef<((animate?: boolean) => void) | null>(null);
  const zoomByRef = useRef<((factor: number, animate?: boolean) => void) | null>(null);
  const centerOnNodeRef = useRef<((uid: string, animate?: boolean) => void) | null>(null);
  const ensureNodeVisibleRef = useRef<((uid: string) => void) | null>(null);
  const triggerSonarRef = useRef<((uid: string, color?: "ok" | "warn" | "heal") => void) | null>(null);
  const launchCometsRef = useRef<((pageUids: readonly string[]) => void) | null>(null);
  const startArrivalAnimRef = useRef<((pageUids: readonly string[]) => void) | null>(null);
  const startMigrationSweepRef = useRef<(() => void) | null>(null);
  const skipAnimsRef = useRef<(() => void) | null>(null);
  const getPositionsRef = useRef<(() => readonly NodePositionSnapshot[]) | null>(null);
  const wakeRef = useRef<((alpha?: number) => void) | null>(null);
  const appliedSeedRef = useRef(0);
  const prevSelectedRef = useRef<string | null>(selectedUid);
  const onDismissRef = useRef(onDismissSelection);
  onDismissRef.current = onDismissSelection;
  const onHoverTipRef = useRef(onHoverTipChange);
  onHoverTipRef.current = onHoverTipChange;
  const onInteractRef = useRef(onUserInteract);
  onInteractRef.current = onUserInteract;

  const spritesRef = useRef<GlowSpriteCache | null>(null);
  if (!spritesRef.current) spritesRef.current = new GlowSpriteCache();

  const initialColors = useMemo(() => readGraphThemeColors(null), []);
  const simRef = useRef<SimState>({
    nodes: [],
    nodeByUid: new Map(),
    edges: [],
    sectors: [],
    cam: { x: 0, y: 0, scale: 1, targetX: null, targetY: null, targetScale: null },
    hoverUid: null,
    dragUid: null,
    focusMix: 0,
    visualFocusUid: null,
    reticleAngle: 0,
    alpha: 0,
    colors: initialColors,
    w: 800,
    h: 560,
    hudInsets: { top: 56, bottom: 72 },
    animTime: 0,
    breatheUntilMs: Date.now() + breatheWindowForNodeCount(dataset.nodes.length),
    physicsAccum: 0,
    dragReleasedAtMs: null,
    comets: [],
    filterMode,
    showMentions,
    cutoffMs,
    privacyMasked,
  });

  simRef.current.filterMode = filterMode;
  simRef.current.showMentions = showMentions;
  simRef.current.cutoffMs = cutoffMs;
  simRef.current.privacyMasked = privacyMasked;

  useEffect(() => {
    if (!enabled) return;
    const forceRelayout = layoutSeed !== appliedSeedRef.current;
    appliedSeedRef.current = layoutSeed;
    const prevMap = simRef.current.nodeByUid;
    const nCount = dataset.nodes.length;
    const ring0Total = dataset.nodes.filter((n) => n.ring === 0).length;
    let ring0Seen = 0;

    const simNodes: SimGraphNode[] = dataset.nodes.map((n, i) => {
      const r0Idx = n.ring === 0 ? ring0Seen++ : 0;
      const old = forceRelayout ? undefined : prevMap.get(n.uid);
      if (old) {
        return {
          ...n,
          x: old.x,
          y: old.y,
          vx: 0,
          vy: 0,
          sx: old.sx,
          sy: old.sy,
          sr: old.sr,
          birthAnim: old.birthAnim ?? 1,
          sonarT: old.sonarT,
          sonarColor: old.sonarColor,
          recalledT: old.recalledT,
        };
      }
      const pos = computeOrreryInitialPosition(n, i, nCount, r0Idx, ring0Total);
      return { ...n, x: pos.x, y: pos.y, vx: 0, vy: 0, sx: 0, sy: 0, sr: n.radius, birthAnim: 1 };
    });

    const nodeByUid = new Map(simNodes.map((n) => [n.uid, n]));
    const simEdges: SimGraphEdge[] = [];
    for (const e of dataset.edges) {
      const a = nodeByUid.get(e.source);
      const b = nodeByUid.get(e.target);
      if (a && b) {
        simEdges.push({
          a,
          b,
          srcUid: e.src,
          dstUid: e.dst,
          kind: e.kind,
          weight: e.weight,
          curve: (hashNodeUid(`${e.source}:${e.target}`) - 0.5) * 0.18,
          drawProgress: 1,
        });
      }
    }

    simRef.current.nodes = simNodes;
    simRef.current.nodeByUid = nodeByUid;
    simRef.current.edges = simEdges;
    simRef.current.sectors = dataset.sectors;

    const hasFreshNodes =
      forceRelayout || prevMap.size === 0 || simNodes.some((n) => !prevMap.has(n.uid));
    if (hasFreshNodes) {
      if (simNodes.length >= 8) {
        const preSteps = simNodes.length <= 160 ? 78 : simNodes.length <= 450 ? 52 : 34;
        for (let step = 0; step < preSteps; step += 1) {
          stepGraphPhysics(simNodes, simEdges, null, 0.85 * Math.pow(0.972, step));
        }
        simRef.current.alpha = 0.1;
      } else {
        simRef.current.alpha = 0;
      }
      fitViewRef.current?.(forceRelayout);
      wakeRef.current?.(simRef.current.alpha);
    } else {
      wakeRef.current?.(0);
    }
  }, [dataset, layoutSeed, enabled]);

  useEffect(() => {
    if (selectedUid && selectedUid !== prevSelectedRef.current) {
      simRef.current.reticleAngle = prefersReducedMotion() ? 0 : 0.314;
    }
    prevSelectedRef.current = selectedUid;
    wakeRef.current?.(0);
  }, [selectedUid, matchSet, filterMode, showMentions, cutoffMs, privacyMasked]);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    canvas.dataset.renderer = "2d";

    const st = simRef.current;
    const sprites = spritesRef.current!;
    st.colors = readGraphThemeColors(stage);

    let rafId = 0;
    let alive = true;
    let dirtyDraw = true;
    let lastFrameTime = 0;
    const replayTimers = new Set<number>();
    const cometTimers = new Set<number>();

    const clearTimerSet = (set: Set<number>) => {
      for (const id of set) window.clearTimeout(id);
      set.clear();
    };

    const scheduleTimer = (set: Set<number>, fn: () => void, delayMs: number) => {
      let timerId = 0;
      timerId = window.setTimeout(() => {
        set.delete(timerId);
        if (!alive) return;
        fn();
      }, delayMs);
      set.add(timerId);
    };

    const draw = () => {
      const selUid = selectedRef.current;
      const activeFocusUid = st.hoverUid ?? selUid;
      if (activeFocusUid) st.visualFocusUid = activeFocusUid;
      drawObservatoryCanvas({
        ctx: ctx!,
        w: st.w,
        h: st.h,
        cam: st.cam,
        nodes: st.nodes,
        edges: st.edges,
        sectors: st.sectors,
        colors: st.colors,
        sprites,
        neighbors: neighborsRef.current,
        selectedUid: selUid,
        hoverUid: st.hoverUid,
        visualFocusUid: st.visualFocusUid,
        focusMix: st.focusMix,
        reticleAngle: st.reticleAngle,
        matchSet: matchSetRef.current,
        filterMode: st.filterMode,
        showMentions: st.showMentions,
        cutoffMs: st.cutoffMs,
        privacyMasked: st.privacyMasked,
        drawerOpen: Boolean(selUid),
        reducedMotion: prefersReducedMotion(),
        animTime: st.animTime,
        comets: st.comets,
        hudInsets: st.hudInsets,
      });
    };

    const directTick = (now: number) => {
      rafId = 0;
      if (!alive) return;
      const dt = Math.min(0.05, Math.max(0.001, lastFrameTime ? (now - lastFrameTime) / 1000 : 1 / 60));
      lastFrameTime = now;
      const reduced = prefersReducedMotion();
      const hidden = typeof document !== "undefined" && document.hidden;
      const frameCtx = st as SimState & { selectedUid: string | null };
      frameCtx.selectedUid = selectedRef.current;
      const res = stepObservatoryFrame(frameCtx, dt, reduced, hidden);
      if (res.dirtyDraw) dirtyDraw = true;
      if (dirtyDraw) {
        dirtyDraw = false;
        draw();
      }
      if (res.needMore && !hidden) rafId = requestAnimationFrame(directTick);
      else {
        lastFrameTime = 0;
        st.physicsAccum = 0;
      }
    };

    const schedule = () => {
      if (!rafId && alive) rafId = requestAnimationFrame(directTick);
    };

    const extendBreathe = () => {
      st.breatheUntilMs = Date.now() + breatheWindowForNodeCount(st.nodes.length);
    };

    const observedHudEls = new Set<Element>();
    const hudRo =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const next = measureStageHudInsets(stage, st.h);
            if (
              Math.abs(next.top - st.hudInsets.top) > 0.5 ||
              Math.abs(next.bottom - st.hudInsets.bottom) > 0.5
            ) {
              st.hudInsets = next;
              dirtyDraw = true;
              schedule();
            }
          })
        : null;
    const observeHudElements = () => {
      if (!hudRo) return;
      for (const selector of [".wk-graph-toolbar", ".wk-bottom-dock"]) {
        const el = stage.querySelector(selector);
        if (el && !observedHudEls.has(el)) {
          observedHudEls.add(el);
          hudRo.observe(el);
        }
      }
    };
    const syncHudInsets = () => {
      observeHudElements();
      st.hudInsets = measureStageHudInsets(stage, st.h);
    };

    const resize = () => {
      const rect = stage.getBoundingClientRect();
      const newW = Math.max(1, rect.width || 800);
      const newH = Math.max(1, rect.height || 540);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (st.w > 1 && st.h > 1 && (Math.abs(newW - st.w) > 0.5 || Math.abs(newH - st.h) > 0.5)) {
        st.cam.x += (newW - st.w) / 2;
        st.cam.y += (newH - st.h) / 2;
        if (st.cam.targetX !== null) st.cam.targetX += (newW - st.w) / 2;
        if (st.cam.targetY !== null) st.cam.targetY += (newH - st.h) / 2;
      }
      st.w = newW;
      st.h = newH;
      syncHudInsets();
      const bw = Math.round(newW * dpr);
      const bh = Math.round(newH * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
        canvas.style.width = `${newW}px`;
        canvas.style.height = `${newH}px`;
      }
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      dirtyDraw = false;
      draw();
    };

    const fitView = (animate = false) => {
      syncHudInsets();
      applyFitView(
        st.cam,
        st.nodes,
        st.w,
        st.h,
        Boolean(selectedRef.current),
        animate,
        prefersReducedMotion(),
        st.hudInsets,
      );
      dirtyDraw = true;
      schedule();
    };

    const zoomBy = (factor: number, animate = false, px?: number, py?: number) => {
      applyZoomBy(st.cam, st.w, st.h, Boolean(selectedRef.current), factor, animate, prefersReducedMotion(), px, py);
      dirtyDraw = true;
      schedule();
    };

    const centerOnNode = (uid: string, animate = true) => {
      const node = st.nodeByUid.get(uid);
      if (!node) return;
      applyCenterOnNode(st.cam, node, st.w, st.h, Boolean(selectedRef.current), animate, prefersReducedMotion());
      dirtyDraw = true;
      schedule();
    };

    const ensureNodeVisible = (uid: string) => {
      const n = st.nodeByUid.get(uid);
      if (!n) return;
      const { visW } = computeVisibleMetrics(st.w, st.h, Boolean(selectedRef.current));
      const sx = n.x * st.cam.scale + st.cam.x;
      const sy = n.y * st.cam.scale + st.cam.y;
      const coveredX = sx > visW - 60 || sx < 60;
      const coveredY = sy > st.h - 76 || sy < 72;
      if (!coveredX && !coveredY) return;
      st.cam.targetScale = st.cam.scale;
      st.cam.targetX = coveredX ? visW * 0.5 - n.x * st.cam.scale : st.cam.x;
      st.cam.targetY = coveredY ? st.h * 0.5 - n.y * st.cam.scale : st.cam.y;
      dirtyDraw = true;
      schedule();
    };

    const triggerSonar = (uid: string, color: "ok" | "warn" | "heal" = "ok") => {
      const node = st.nodeByUid.get(uid);
      if (!node || prefersReducedMotion()) return;
      node.sonarT = 0;
      node.sonarColor = color;
      extendBreathe();
      dirtyDraw = true;
      schedule();
    };

    const launchComets = (pageUids: readonly string[]) => {
      const unique = [...new Set(pageUids)]
        .map((uid) => st.nodeByUid.get(uid))
        .filter((n): n is SimGraphNode => Boolean(n));
      if (unique.length === 0) return;
      extendBreathe();
      if (prefersReducedMotion()) {
        for (const node of unique) node.recalledT = 0.25;
        dirtyDraw = true;
        schedule();
        return;
      }
      unique.slice(0, MAX_CONCURRENT_COMETS).forEach((node, idx) => {
        scheduleTimer(cometTimers, () => {
          if (st.comets.length < MAX_CONCURRENT_COMETS) st.comets.push({ target: node, p: 0 });
          else node.recalledT = 0;
          dirtyDraw = true;
          schedule();
        }, idx * 120);
      });
      for (const node of unique.slice(MAX_CONCURRENT_COMETS)) node.recalledT = 0;
      dirtyDraw = true;
      schedule();
    };

    const startArrivalAnim = (pageUids: readonly string[]) => {
      clearTimerSet(replayTimers);
      const targetSet = new Set(pageUids.filter((uid) => st.nodeByUid.has(uid)));
      if (targetSet.size === 0 || prefersReducedMotion()) return;
      extendBreathe();
      for (const uid of targetSet) {
        const node = st.nodeByUid.get(uid)!;
        node.birthAnim = 0.08;
        node.sonarT = undefined;
      }
      for (const e of st.edges) {
        if (targetSet.has(e.a.uid) || targetSet.has(e.b.uid)) e.drawProgress = 0;
      }
      const ordered = [...targetSet];
      const stepMs = Math.min(480, Math.floor(4200 / Math.max(1, ordered.length)));
      ordered.forEach((uid, idx) => {
        scheduleTimer(replayTimers, () => {
          const node = st.nodeByUid.get(uid);
          if (!node) return;
          node.birthAnim = 0.12;
          node.sonarT = 0;
          node.sonarColor = node.clarifyCount > 0 ? "warn" : "ok";
          for (const e of st.edges) {
            if (e.a.uid === uid || e.b.uid === uid) e.drawProgress = 0.04;
          }
          dirtyDraw = true;
          schedule();
        }, 200 + idx * stepMs);
      });
      dirtyDraw = true;
      schedule();
    };

    const startMigrationSweep = () => {
      clearTimerSet(replayTimers);
      if (prefersReducedMotion() || st.nodes.length === 0) return;
      extendBreathe();
      st.nodes.slice(0, 18).forEach((node, idx) => {
        node.birthAnim = 0.1;
        scheduleTimer(replayTimers, () => {
          node.sonarT = 0;
          node.sonarColor = "ok";
          dirtyDraw = true;
          schedule();
        }, idx * 90);
      });
      dirtyDraw = true;
      schedule();
    };

    const skipAnims = () => {
      clearTimerSet(replayTimers);
      for (const n of st.nodes) n.birthAnim = 1;
      for (const e of st.edges) e.drawProgress = 1;
      dirtyDraw = true;
      schedule();
    };

    const getPositions = (): readonly NodePositionSnapshot[] =>
      st.nodes.map((n) => ({
        uid: n.uid,
        title: n.title,
        x: n.x,
        y: n.y,
        isNorthStar: n.isNorthStar,
        isHub: n.isHub,
        degree: n.degree,
      }));

    const wake = (alpha = 0) => {
      if (alpha > st.alpha) st.alpha = alpha;
      extendBreathe();
      dirtyDraw = true;
      schedule();
    };

    fitViewRef.current = fitView;
    zoomByRef.current = (factor: number, animate = false) => zoomBy(factor, animate);
    centerOnNodeRef.current = centerOnNode;
    ensureNodeVisibleRef.current = ensureNodeVisible;
    triggerSonarRef.current = triggerSonar;
    launchCometsRef.current = launchComets;
    startArrivalAnimRef.current = startArrivalAnim;
    startMigrationSweepRef.current = startMigrationSweep;
    skipAnimsRef.current = skipAnims;
    getPositionsRef.current = getPositions;
    wakeRef.current = wake;

    const detachInteractions = attachCanvasInteractions({
      canvas,
      getNodes: () => st.nodes,
      getCamera: () => st.cam,
      getCutoffMs: () => st.cutoffMs,
      getSelectedUid: () => selectedRef.current,
      getHoverUid: () => st.hoverUid,
      setHoverUid: (uid) => { st.hoverUid = uid; },
      getDragUid: () => st.dragUid,
      setDragUid: (uid) => { st.dragUid = uid; },
      bumpAlpha: (minAlpha, cap) => {
        st.alpha = cap ? Math.min(st.alpha, minAlpha) : Math.max(st.alpha, minAlpha);
      },
      setDragReleasedNow: (atMs) => { st.dragReleasedAtMs = atMs; },
      zoomAt: (factor, sx, sy) => {
        zoomBy(factor, false, sx, sy);
      },
      markDirtyAndSchedule: () => {
        dirtyDraw = true;
        schedule();
      },
      extendBreathe,
      skipAnimations: skipAnims,
      onUserInteract: () => onInteractRef.current?.(),
      onHoverTip: (tip) => onHoverTipRef.current?.(tip),
      onSelectNode: (uid) => selectNodeRef.current(uid, { pushHistory: true, ensureVisible: true }),
      onOpenFullPage: (uid) => onOpenFullPageRef.current(uid),
      onDismissSelection: () => onDismissRef.current(),
    });

    const onVisibilityChange = () => {
      if (!document.hidden) {
        extendBreathe();
        dirtyDraw = true;
        schedule();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(stage);
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            st.colors = readGraphThemeColors(stage);
            sprites.clear();
            dirtyDraw = true;
            schedule();
          })
        : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const onMq = () => {
      st.colors = readGraphThemeColors(stage);
      sprites.clear();
      dirtyDraw = true;
      schedule();
    };
    mq?.addEventListener?.("change", onMq);

    resize();
    fitView(false);

    return () => {
      alive = false;
      wakeRef.current = null;
      clearTimerSet(replayTimers);
      clearTimerSet(cometTimers);
      cancelAnimationFrame(rafId);
      detachInteractions();
      ro?.disconnect();
      hudRo?.disconnect();
      observedHudEls.clear();
      mo?.disconnect();
      mq?.removeEventListener?.("change", onMq);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, canvasRef, matchSetRef, neighborsRef, onOpenFullPageRef, selectNodeRef, selectedRef, stageRef]);

  return {
    fitViewRef,
    zoomByRef,
    centerOnNodeRef,
    ensureNodeVisibleRef,
    triggerSonarRef,
    launchCometsRef,
    startArrivalAnimRef,
    startMigrationSweepRef,
    skipAnimsRef,
    getPositionsRef,
  };
}
