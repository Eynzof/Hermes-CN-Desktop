/// <reference path="../styles.d.ts" />
/** Shared graph, drawer and HUD contracts for the WebGL and Canvas 2D views. */

import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from "react";

import {
  formatFreshnessBanner,
  isBlockSuperseded,
  parsePageGovernance,
  resolvePageUidByName,
  type ClarifyItemDto,
  type IndexedNotesGraph,
  type NotePageDto,
  type UserNameMap,
  type WikiActivityDto,
  type WikiChatContext,
  type WikiJourneyDto,
  type WikiLinkDto,
} from "../notes";
import { buildGraphDataset, type GraphNode } from "../notesGraph";
import { findOnThisDayMemory, onThisDayDismissKey } from "../observatory-helpers";
import "../styles/wiki-ui.css";
import type { NoteRenderContext, ResolveImageDataUrlFn } from "./NoteBlockContent";
import {
  useWikiGraphCanvas,
  type HoveredNodeTip,
  type NodePositionSnapshot,
} from "./useWikiGraphCanvas";
import { WikiGalaxyCanvas } from "../galaxy/WikiGalaxyCanvas";
import type { Navigation } from "../galaxy/galaxy-types";
import type { WikiMemoryPlateModalProps } from "./WikiMemoryPlateModal";
import type { GalaxyController } from "../galaxy/galaxy-controller";
import { WikiGraphDrawer } from "./WikiGraphDrawer";
import { WikiGraphHud, type WikiWhisperState } from "./WikiGraphHud";

export type { WikiWhisperState } from "./WikiGraphHud";

export type WikiPlateSnapshot = Pick<WikiMemoryPlateModalProps, "dataset" | "positions" | "onExportGalaxy">;

export interface WikiKnowledgeGraphHandle {
  readonly getPlateSnapshot?: () => WikiPlateSnapshot;
  readonly triggerSonar: (uid: string, color?: "ok" | "warn" | "heal") => void;
  readonly launchRecallComets: (pageUids: readonly string[]) => void;
  readonly startArrivalAnimation: (pageUids: readonly string[]) => void;
  readonly startMigrationSweep: () => void;
  readonly skipAnimations: () => void;
  readonly selectAndCenterPage: (pageUid: string) => void;
  readonly getNodePositions: () => readonly NodePositionSnapshot[];
}

export interface WikiKnowledgeGraphProps {
  readonly graphRef?: Ref<WikiKnowledgeGraphHandle> | undefined;
  readonly graphId?: string | undefined;
  readonly graphName?: string | undefined;
  readonly indexed: IndexedNotesGraph;
  readonly links?: readonly WikiLinkDto[] | undefined;
  readonly clarifyItems?: readonly ClarifyItemDto[] | undefined;
  readonly activity?: WikiActivityDto | null | undefined;
  readonly journey?: WikiJourneyDto | null | undefined;
  readonly userNames?: UserNameMap | undefined;
  readonly isReadOnly?: boolean | undefined;
  readonly initialFocusUid?: string | null | undefined;
  readonly privacyMasked?: boolean | undefined;
  readonly whisper?: WikiWhisperState | null | undefined;
  readonly canToggleNorthStar?: boolean | undefined;
  readonly togglingNorthStar?: boolean | undefined;
  readonly resolvingClarifyUid?: string | null | undefined;
  readonly canUndo?: boolean | undefined;
  readonly undoing?: boolean | undefined;
  readonly justLockedPageUid?: string | null | undefined;
  readonly migrating?: boolean | undefined;
  readonly canMigrate?: boolean | undefined;
  readonly resolveImageDataUrl?: ResolveImageDataUrlFn | undefined;
  readonly onOpenFullPage: (pageUid: string) => void;
  readonly onDismissWhisper?: (() => void) | undefined;
  readonly onSkipArrival?: (() => void) | undefined;
  readonly onToggleNorthStar?: ((page: NotePageDto) => void | Promise<void>) | undefined;
  readonly onResolveClarify?: ((uid: string, answer: string, pageUid: string) => Promise<void>) | undefined;
  readonly onUndoLast?: (() => void | Promise<void>) | undefined;
  readonly onMigrateLegacy?: (() => void | Promise<void>) | undefined;
  readonly onStartChatWithContext?: ((context: WikiChatContext) => void | Promise<void>) | undefined;
  readonly onStartChatWithPrompt?: ((prompt: string) => void | Promise<void>) | undefined;
  readonly onOpenSession?: ((sessionId: string, messageId?: string | number) => void | Promise<void>) | undefined;
  readonly onOpenExternalLinkUrl?: ((url: string) => void | Promise<void>) | undefined;
  readonly onOpenDeepLink?: ((canonicalPath: string) => void | Promise<void>) | undefined;
}

export function WikiKnowledgeGraph({
  graphRef,
  graphId = "default",
  graphName = "个人记忆星图",
  indexed,
  links,
  clarifyItems,
  activity,
  journey,
  userNames,
  isReadOnly = true,
  initialFocusUid = null,
  privacyMasked = false,
  whisper = null,
  canToggleNorthStar = false,
  togglingNorthStar = false,
  resolvingClarifyUid = null,
  canUndo = false,
  undoing = false,
  justLockedPageUid = null,
  migrating = false,
  canMigrate = false,
  resolveImageDataUrl,
  onOpenFullPage,
  onDismissWhisper,
  onSkipArrival,
  onToggleNorthStar,
  onResolveClarify,
  onUndoLast,
  onMigrateLegacy,
  onStartChatWithContext,
  onStartChatWithPrompt,
  onOpenSession,
  onOpenExternalLinkUrl,
  onOpenDeepLink,
}: WikiKnowledgeGraphProps) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchIdx, setSearchIdx] = useState(0);
  const [hideOrphans, setHideOrphans] = useState(false);
  const [includeDaily, setIncludeDaily] = useState(false);
  const [filterMode, setFilterMode] = useState<"all" | "pinned" | "clarify">("all");
  const [showMentions, setShowMentions] = useState(true);
  const [layoutSeed, setLayoutSeed] = useState(0);
  const [hoverTip, setHoverTip] = useState<HoveredNodeTip | null>(null);
  const [timelineProgress, setTimelineProgress] = useState(100);
  const [otdDismissed, setOtdDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(onThisDayDismissKey()) === "1";
    } catch {
      return false;
    }
  });

  const [selectedUid, setSelectedUid] = useState<string | null>(initialFocusUid);
  const [drawerHist, setDrawerHist] = useState<readonly string[]>(() =>
    initialFocusUid ? [initialFocusUid] : [],
  );
  const [drawerIdx, setDrawerIdx] = useState(initialFocusUid ? 0 : -1);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const prevCommunityRef = useRef<ReadonlyMap<string, string> | undefined>(undefined);

  const galaxyRef = useRef<GalaxyController | null>(null);
  const exportRef = useRef<(() => void) | null>(null);
  const [nav, setNav] = useState<Navigation>({ mode: "idle" });
  const [domain, setDomain] = useState<string>();
  const [fallback, setFallback] = useState(false);
  const supportsGalaxy = !fallback && typeof WebGL2RenderingContext !== "undefined";
  const dataset = useMemo(() => {
    const next = buildGraphDataset(indexed, {
      includeDaily,
      maxNodes: supportsGalaxy ? Infinity : undefined,
      hideOrphans,
      links,
      clarifyItems,
      prevCommunityMap: prevCommunityRef.current,
    });
    prevCommunityRef.current = next.communityMap;
    return next;
  }, [clarifyItems, hideOrphans, includeDaily, indexed, links, supportsGalaxy]);
  const useGalaxy = supportsGalaxy && dataset.nodes.length > 0;

  useEffect(() => {
    if (initialFocusUid) {
      setSelectedUid(initialFocusUid);
      setDrawerHist([initialFocusUid]);
      setDrawerIdx(0);
    } else {
      setSelectedUid(null);
      setDrawerHist([]);
      setDrawerIdx(-1);
    }
    setQuery("");
    setSearchOpen(false);
    setTimelineProgress(100);
  }, [graphId, initialFocusUid]);

  useEffect(() => {
    if (selectedUid && !indexed.pages.has(selectedUid)) setSelectedUid(null);
  }, [selectedUid, indexed.pages]);

  const timeBounds = useMemo(() => {
    let min = Infinity, max = 0;
    function track(t: number) {
      if (t > 0 && Number.isFinite(t)) {
        min = Math.min(min, t);
        max = Math.max(max, t);
      }
    }
    for (const page of dataset.nodes) track(page.createdAt);
    if (useGalaxy) {
      for (const block of indexed.blocks.values()) {
        if (dataset.nodeMap.has(block.pageUid) && !isBlockSuperseded(block)) track(block.createdAt);
      }
    }
    if (useGalaxy && journey?.firstAt) track(journey.firstAt);
    if (max <= min) return null;
    return { min, max };
  }, [dataset, indexed.blocks, journey?.firstAt, useGalaxy]);

  const cutoffMs = useMemo(() => {
    if (!timeBounds || timelineProgress >= 100) return null;
    return timeBounds.min + ((timeBounds.max - timeBounds.min) * timelineProgress) / 100;
  }, [timeBounds, timelineProgress]);

  const sparkBars = useMemo(() => {
    if (!activity || activity.buckets.length === 0) return [];
    const maxOps = Math.max(1, ...activity.buckets.map((b) => b.ops + b.created));
    return activity.buckets.slice(-31).map((b) => ({
      day: b.day,
      ratio: Math.max(0.18, (b.ops + b.created) / maxOps),
    }));
  }, [activity]);

  const searchMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: GraphNode[] = [];
    for (const n of dataset.nodes) {
      const page = indexed.pages.get(n.uid);
      const aliasHit = page?.aliases?.some((a) => a.toLowerCase().includes(q)) ?? false;
      if (n.title.toLowerCase().includes(q) || aliasHit) hits.push(n);
    }
    hits.sort((a, b) => {
      const al = a.title.toLowerCase();
      const bl = b.title.toLowerCase();
      const ar = al === q ? 0 : al.startsWith(q) ? 1 : 2;
      const br = bl === q ? 0 : bl.startsWith(q) ? 1 : 2;
      return ar - br || b.degree - a.degree || a.title.localeCompare(b.title, "zh-CN");
    });
    return hits;
  }, [dataset.nodes, indexed.pages, query]);

  const matchSet = useMemo(() => (query.trim() ? new Set(searchMatches.map((n) => n.uid)) : null), [query, searchMatches]);
  useEffect(() => { setSearchIdx(0); }, [query]);

  const selectedRef = useRef<string | null>(selectedUid);
  selectedRef.current = selectedUid;
  const drawerIdxRef = useRef(drawerIdx);
  drawerIdxRef.current = drawerIdx;
  const matchSetRef = useRef<ReadonlySet<string> | null>(matchSet);
  matchSetRef.current = matchSet;
  const neighborsRef = useRef(dataset.neighbors);
  neighborsRef.current = dataset.neighbors;
  const onOpenFullPageRef = useRef(onOpenFullPage);
  onOpenFullPageRef.current = onOpenFullPage;

  const selectNodeRef = useRef<
    (uid: string | null, opts?: { readonly pushHistory?: boolean; readonly center?: boolean; readonly ensureVisible?: boolean }) => void
  >(() => {});

  const canvasControls = useWikiGraphCanvas({
    enabled: !useGalaxy,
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
    onDismissSelection: () => setSelectedUid(null),
    onHoverTipChange: setHoverTip,
    onUserInteract: onSkipArrival,
  });

  const selectNode = (
    uid: string | null,
    opts: { readonly pushHistory?: boolean; readonly center?: boolean; readonly ensureVisible?: boolean } = {},
  ) => {
    const push = opts.pushHistory ?? true;
    selectedRef.current = uid;
    setSelectedUid(uid);
    if (uid && push) {
      setDrawerHist((prev) => {
        const curIdx = drawerIdxRef.current;
        const sliced = curIdx >= 0 ? prev.slice(0, curIdx + 1) : [];
        if (sliced[sliced.length - 1] === uid) return sliced;
        const next = [...sliced, uid];
        drawerIdxRef.current = next.length - 1;
        setDrawerIdx(next.length - 1);
        return next;
      });
    }
    if (uid && opts.center) canvasControls.centerOnNodeRef.current?.(uid, true);
    else if (uid && opts.ensureVisible) canvasControls.ensureNodeVisibleRef.current?.(uid);
  };
  selectNodeRef.current = selectNode;

  useImperativeHandle(
    graphRef,
    () => ({
      triggerSonar: (uid, color) => canvasControls.triggerSonarRef.current?.(uid, color),
      launchRecallComets: (pageUids) => canvasControls.launchCometsRef.current?.(pageUids),
      startArrivalAnimation: (pageUids) => canvasControls.startArrivalAnimRef.current?.(pageUids),
      startMigrationSweep: () => canvasControls.startMigrationSweepRef.current?.(),
      skipAnimations: () => canvasControls.skipAnimsRef.current?.(),
      selectAndCenterPage: (pageUid) => selectNodeRef.current(pageUid, { pushHistory: true, center: true }),
      getNodePositions: () => canvasControls.getPositionsRef.current?.() ?? [],
      getPlateSnapshot: () => ({
        dataset,
        positions: canvasControls.getPositionsRef.current?.() ?? [],
        onExportGalaxy: galaxyRef.current ? exportRef.current ?? undefined : undefined,
      }),
    }),
    [canvasControls, dataset],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const typing = Boolean(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable));
      if (e.key === "Escape") {
        if (searchOpen) {
          setSearchOpen(false);
          searchInputRef.current?.blur();
        } else if (!typing && selectedRef.current) {
          setSelectedUid(null);
        }
        return;
      }
      if (typing) return;
      if (e.key === "/") {
        e.preventDefault();
        galaxyRef.current?.exitCinema();
        setSearchOpen(true);
      } else if (e.key === "f" || e.key === "0") {
        e.preventDefault();
        canvasControls.fitViewRef.current?.(true);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        canvasControls.zoomByRef.current?.(1.25, true);
      } else if (e.key === "-") {
        e.preventDefault();
        canvasControls.zoomByRef.current?.(0.8, true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canvasControls.fitViewRef, canvasControls.zoomByRef, searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!searchWrapRef.current?.contains(e.target as Node)) setSearchOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [searchOpen]);

  const selectedNode = selectedUid ? (dataset.nodeMap.get(selectedUid) ?? null) : null;
  const selectedPage = selectedUid ? (indexed.pages.get(selectedUid) ?? null) : null;
  const selectedTopBlocks = selectedUid ? (indexed.kids.get(selectedUid) ?? []) : [];
  const selectedPageBlocks = useMemo(() => {
    if (!selectedUid) return [];
    const out = [];
    for (const b of indexed.blocks.values()) {
      if (b.pageUid === selectedUid) out.push(b);
    }
    return out.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  }, [indexed.blocks, selectedUid]);

  const selectedGovernance = useMemo(() => {
    const info = parsePageGovernance(selectedTopBlocks);
    return info ? formatFreshnessBanner(info) : null;
  }, [selectedTopBlocks]);

  const { explicitNeighbors, mentionNeighbors } = useMemo(() => {
    if (!selectedUid) return { explicitNeighbors: [] as GraphNode[], mentionNeighbors: [] as GraphNode[] };
    const expIds = new Set<string>();
    const menIds = new Set<string>();
    for (const e of dataset.edges) {
      if (e.source !== selectedUid && e.target !== selectedUid) continue;
      const other = e.source === selectedUid ? e.target : e.source;
      if (e.kind === "mention") menIds.add(other);
      else expIds.add(other);
    }
    for (const id of expIds) menIds.delete(id);
    const resolveSorted = (ids: Set<string>) =>
      [...ids]
        .map((uid) => dataset.nodeMap.get(uid))
        .filter((n): n is GraphNode => Boolean(n))
        .sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title, "zh-CN"));
    return { explicitNeighbors: resolveSorted(expIds), mentionNeighbors: resolveSorted(menIds) };
  }, [dataset.edges, dataset.nodeMap, selectedUid]);

  const pageClarifyItems = useMemo(() => {
    if (!selectedUid || !clarifyItems) return [];
    return clarifyItems.filter((item) => {
      if (item.status !== "open") return false;
      const uid = item.pageUid ?? (item.blockUid ? indexed.blocks.get(item.blockUid)?.pageUid ?? null : null);
      return uid === selectedUid;
    });
  }, [clarifyItems, indexed.blocks, selectedUid]);

  const onThisDayMatch = useMemo(() => {
    if (otdDismissed || !selectedUid) return null;
    return findOnThisDayMemory(indexed.pages, selectedPageBlocks, new Date(), selectedUid);
  }, [indexed.pages, otdDismissed, selectedPageBlocks, selectedUid]);

  const openClarifyTotal = useMemo(
    () => (clarifyItems ?? []).filter((c) => c.status === "open").length,
    [clarifyItems],
  );

  const visibleStats = useMemo(() => {
    const visNodes = cutoffMs === null ? dataset.nodes : dataset.nodes.filter((n) => n.createdAt <= cutoffMs);
    const visUids = new Set(visNodes.map((n) => n.uid));
    const visEdges = dataset.edges.filter(
      (e) => visUids.has(e.source) && visUids.has(e.target) && (showMentions || e.kind !== "mention"),
    );
    let facts = 0, evos = 0;
    if (useGalaxy && cutoffMs !== null) {
      for (const b of indexed.blocks.values()) {
        if (!visUids.has(b.pageUid) || b.createdAt > cutoffMs) continue;
        if (isBlockSuperseded(b)) evos++;
        else facts++;
      }
    } else {
      for (const n of visNodes) {
        facts += n.activeBlockCount;
        evos += n.supersededBlockCount;
      }
    }
    return {
      nodes: visNodes.length,
      edges: visEdges.length,
      facts,
      evos,
    };
  }, [cutoffMs, dataset.edges, dataset.nodes, showMentions, indexed.blocks, useGalaxy]);

  const canDrawerBack = drawerIdx > 0;
  const canDrawerForward = drawerIdx >= 0 && drawerIdx < drawerHist.length - 1;
  const stepDrawerHistory = (delta: -1 | 1) => {
    const nextIdx = drawerIdx + delta;
    if (nextIdx < 0 || nextIdx >= drawerHist.length) return;
    const uid = drawerHist[nextIdx]!;
    drawerIdxRef.current = nextIdx;
    setDrawerIdx(nextIdx);
    selectedRef.current = uid;
    setSelectedUid(uid);
    canvasControls.centerOnNodeRef.current?.(uid, true);
  };

  const dropdownList = searchMatches.slice(0, 8);
  const pickSearchNode = (uid: string) => {
    setSearchOpen(false);
    setQuery("");
    selectNode(uid, { pushHistory: true, center: true });
  };

  const handleSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setSearchOpen(false);
      if (query) setQuery("");
      searchInputRef.current?.blur();
    } else if (e.key === "ArrowDown" && dropdownList.length > 0) {
      e.preventDefault();
      setSearchOpen(true);
      setSearchIdx((i) => (i + 1) % dropdownList.length);
    } else if (e.key === "ArrowUp" && dropdownList.length > 0) {
      e.preventDefault();
      setSearchOpen(true);
      setSearchIdx((i) => (i - 1 + dropdownList.length) % dropdownList.length);
    } else if (e.key === "Enter" && dropdownList.length > 0) {
      e.preventDefault();
      const target = dropdownList[Math.min(searchIdx, dropdownList.length - 1)];
      if (target) pickSearchNode(target.uid);
    }
  };

  const drawerRenderCtx = useMemo<NoteRenderContext>(
    () => ({
      indexed,
      userNames,
      isReadOnly,
      privacyMasked,
      resolveImageDataUrl,
      onNavigatePageTitle: (title) => {
        const uid = resolvePageUidByName(indexed, title);
        if (uid) selectNodeRef.current(uid, { pushHistory: true, center: dataset.nodeMap.has(uid) });
      },
      onNavigatePageUid: (pageUid) => {
        if (indexed.pages.has(pageUid)) {
          selectNodeRef.current(pageUid, { pushHistory: true, center: dataset.nodeMap.has(pageUid) });
        }
      },
      onOpenExternalLinkUrl,
      onOpenDeepLink,
    }),
    [dataset.nodeMap, indexed, isReadOnly, onOpenDeepLink, onOpenExternalLinkUrl, privacyMasked, resolveImageDataUrl, userNames],
  );

  const drawerOpen = selectedUid !== null && selectedPage !== null;

  return (
    <div
      className={privacyMasked ? "wk-graph-shell wk-privacy-mask" : "wk-graph-shell"}
      data-testid="wiki-knowledge-graph"
      data-privacy-masked={privacyMasked ? "true" : undefined}
    >
      <div className="wk-graph-stage" ref={stageRef}>
        {useGalaxy ? (
          <WikiGalaxyCanvas
            key={graphId}
            graphId={graphId}
            controllerRef={galaxyRef}
            controls={canvasControls}
            dataset={dataset}
            indexed={indexed}
            links={links}
            clarifyItems={clarifyItems}
            activity={activity}
            journey={journey}
            layoutSeed={layoutSeed}
            selectedUid={selectedUid}
            privacyMasked={privacyMasked}
            showMentions={showMentions}
            hasBanner={Boolean(whisper)}
            filterMode={filterMode}
            matchSet={matchSet}
            cutoffMs={cutoffMs}
            nav={nav}
            exportRef={exportRef}
            onNavigation={setNav}
            timelineProgress={timelineProgress}
            onTimeline={setTimelineProgress}
            onDomain={setDomain}
            onSelect={(uid) => selectNodeRef.current(uid)}
            onHover={setHoverTip}
            onInteract={onSkipArrival}
            onOpen={onOpenFullPage}
            onFallback={() => { setHoverTip(null); setFallback(true); }}
          />
        ) : (
          <canvas ref={canvasRef} className="wk-graph-canvas" data-testid="knowledge-graph-canvas" />
        )}

        <WikiGraphHud
          drawerOpen={drawerOpen}
          privacyMasked={privacyMasked}
          hoverTip={hoverTip}
          whisper={whisper}
          query={query}
          searchOpen={searchOpen}
          searchIdx={searchIdx}
          dropdownList={dropdownList}
          searchWrapRef={searchWrapRef}
          searchInputRef={searchInputRef}
          filterMode={filterMode}
          openClarifyTotal={openClarifyTotal}
          showMentions={showMentions}
          hideOrphans={hideOrphans}
          includeDaily={includeDaily}
          isDay1ColdStart={dataset.totalPages === 0}
          isEmptyFiltered={dataset.totalPages > 0 && dataset.nodes.length === 0}
          canMigrate={canMigrate}
          migrating={migrating}
          visibleStats={visibleStats}
          timeBounds={timeBounds}
          cutoffMs={cutoffMs}
          timelineProgress={timelineProgress}
          sparkBars={sparkBars}
          onDismissWhisper={onDismissWhisper}
          onQueryChange={(next) => { setQuery(next); setSearchOpen(true); }}
          onSearchFocus={() => setSearchOpen(true)}
          onSearchKeyDown={handleSearchKeyDown}
          onHoverSearchIdx={setSearchIdx}
          onPickSearchNode={pickSearchNode}
          onSelectFilterMode={(mode) => {
            setFilterMode(mode);
            if (mode === "clarify") {
              const first = dataset.nodes.find((n) => n.clarifyCount > 0);
              if (first) selectNode(first.uid, { pushHistory: true, center: true });
            }
          }}
          onToggleMentions={() => setShowMentions((prev) => !prev)}
          onToggleOrphans={() => setHideOrphans((prev) => !prev)}
          onToggleDaily={() => setIncludeDaily((prev) => !prev)}
          onStartChatWithPrompt={onStartChatWithPrompt}
          onMigrateLegacy={onMigrateLegacy}
          onTimelineProgressChange={(p) => {
            if (galaxyRef.current) galaxyRef.current.seek(p);
            else setTimelineProgress(p);
          }}
          onZoomIn={() => canvasControls.zoomByRef.current?.(1.25, true)}
          onZoomOut={() => canvasControls.zoomByRef.current?.(0.8, true)}
          onFitView={() => canvasControls.fitViewRef.current?.(true)}
          {...(useGalaxy && {
            playing: nav.mode === "playing",
            onPlayback: () => galaxyRef.current?.playback(),
            onShowcase: () => galaxyRef.current?.showcase(),
          })}
          onRelayout={() => setLayoutSeed((s) => s + 1)}
        />

        {selectedUid !== null && selectedPage !== null ? (
          <WikiGraphDrawer
            graphName={graphName}
            domainLabel={useGalaxy ? domain : undefined}
            selectedNode={selectedNode}
            selectedPage={selectedPage}
            selectedTopBlocks={selectedTopBlocks}
            selectedPageBlocks={selectedPageBlocks}
            selectedGovernance={selectedGovernance}
            explicitNeighbors={explicitNeighbors}
            mentionNeighbors={mentionNeighbors}
            pageClarifyItems={pageClarifyItems}
            onThisDay={onThisDayMatch}
            journey={journey ?? null}
            canBack={canDrawerBack}
            canForward={canDrawerForward}
            canToggleNorthStar={canToggleNorthStar}
            togglingNorthStar={togglingNorthStar}
            resolvingClarifyUid={resolvingClarifyUid}
            canUndo={canUndo}
            undoing={undoing}
            justLocked={justLockedPageUid === selectedPage.uid}
            privacyMasked={privacyMasked}
            renderCtx={drawerRenderCtx}
            onBack={() => stepDrawerHistory(-1)}
            onForward={() => stepDrawerHistory(1)}
            onClose={() => setSelectedUid(null)}
            onSelectNeighbor={(uid) => selectNode(uid, { pushHistory: true, center: true })}
            onOpenFullPage={onOpenFullPage}
            onToggleNorthStar={onToggleNorthStar}
            onResolveClarify={onResolveClarify}
            onDismissOnThisDay={() => {
              setOtdDismissed(true);
              try {
                window.localStorage.setItem(onThisDayDismissKey(), "1");
              } catch {}
            }}
            onUndoLast={onUndoLast}
            onOpenSession={onOpenSession}
            onStartChatWithContext={onStartChatWithContext}
          />
        ) : null}
      </div>
    </div>
  );
}
