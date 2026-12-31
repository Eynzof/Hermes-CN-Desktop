/// <reference path="../styles.d.ts" />
/**
 * Memory Observatory v2 workspace panel powered by `WikiDataAdapter`.
 * Coordinates graceful 404 degradation for Observatory endpoints, Arrival Replay,
 * live WS Recall Comets, minimal-field North Star toggle, exact-batch Sovereignty
 * Undo, offline Memory Plate, Archive Plaques, global Privacy Mask, and Migration Awakening.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { WikiDataAdapter } from "../adapter";
import {
  formatFreshnessBanner,
  getPageBacklinks,
  indexNotesGraph,
  parsePageGovernance,
  resolvePageUidByName,
  type ClarifyItemDto,
  type NotePageDto,
  type NotesGraphDto,
  type UserNameMap,
  type WikiActivityDto,
  type WikiJournalDto,
  type WikiJourneyDto,
  type WikiLinkDto,
  type WikiLiveRecallEvent,
  type WikiSearchHitDto,
  type WikiStatusDto,
} from "../notes";
import { buildGraphDataset } from "../notesGraph";
import { defaultPrivacyShortcutLabel } from "../observatory-helpers";
import "../styles/wiki-ui.css";
import type { NoteRenderContext, ResolveImageDataUrlFn } from "./NoteBlockContent";
import { WikiArchivePlaquesModal } from "./WikiArchivePlaquesModal";
import { WikiClarifyInbox } from "./WikiClarifyInbox";
import {
  WikiKnowledgeGraph,
  type WikiKnowledgeGraphHandle,
  type WikiWhisperState,
} from "./WikiKnowledgeGraph";
import { WikiMemoryPlateModal } from "./WikiMemoryPlateModal";
import { WikiObservatoryBar } from "./WikiObservatoryBar";
import { WikiPageReader } from "./WikiPageReader";
import type { NodePositionSnapshot } from "./useWikiGraphCanvas";
import {
  MAX_PENDING_GRAPH_ACTIONS,
  MAX_SEEN_RECALL_IDS,
  RECALL_EVENT_TTL_MS,
  evaluateArrivalReplay,
  isConflictError,
  isEditableShortcutTarget,
  recordBoundedId,
  resolveExactHumanBatchId,
} from "./wiki-workspace-utils";

export type WikiWorkspaceView = "read" | "graph" | "clarify";

export interface WikiWorkspacePanelProps {
  readonly adapter: WikiDataAdapter;
  readonly profileKey?: string | undefined;
  readonly title?: string | undefined;
  readonly userNames?: UserNameMap | undefined;
  readonly resolveImageDataUrl?: ResolveImageDataUrlFn | undefined;
  readonly maintenanceModelHref?: string | undefined;
  readonly privacyShortcutLabel?: string | undefined;
  readonly liveRecallEvents?: readonly WikiLiveRecallEvent[] | undefined;
  readonly onConfigureMaintenanceModel?: (() => void) | undefined;
  readonly onRollbackToBuiltin?: (() => void) | undefined;
  readonly onOpenExternalLinkUrl?: ((url: string) => void | Promise<void>) | undefined;
  readonly onOpenDeepLink?: ((canonicalPath: string) => void | Promise<void>) | undefined;
  readonly initialView?: WikiWorkspaceView | undefined;
  readonly initialPageUid?: string | null | undefined;
}

export function WikiWorkspacePanel({
  adapter,
  profileKey = "default",
  title = "个人记忆星图",
  userNames,
  resolveImageDataUrl,
  maintenanceModelHref,
  privacyShortcutLabel,
  liveRecallEvents,
  onConfigureMaintenanceModel,
  onRollbackToBuiltin,
  onOpenExternalLinkUrl,
  onOpenDeepLink,
  initialView = "graph",
  initialPageUid = null,
}: WikiWorkspacePanelProps) {
  const [view, setView] = useState<WikiWorkspaceView>(initialView);
  const [status, setStatus] = useState<WikiStatusDto | null>(null);
  const [graph, setGraph] = useState<NotesGraphDto | null>(null);
  const [links, setLinks] = useState<readonly WikiLinkDto[] | undefined>(undefined);
  const [journal, setJournal] = useState<WikiJournalDto | null>(null);
  const [activity, setActivity] = useState<WikiActivityDto | null>(null);
  const [journey, setJourney] = useState<WikiJourneyDto | null>(null);
  const [graphLoaded, setGraphLoaded] = useState(false);
  const [clarifyItems, setClarifyItems] = useState<readonly ClarifyItemDto[]>([]);
  const [clarifyLoaded, setClarifyLoaded] = useState(false);
  const [selectedPageUid, setSelectedPageUid] = useState<string | null>(initialPageUid);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<readonly WikiSearchHitDto[] | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [maintaining, setMaintaining] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [togglingPin, setTogglingPin] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [lastUndoBatchId, setLastUndoBatchId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [whisper, setWhisper] = useState<WikiWhisperState | null>(null);
  const [submittingClarifyUid, setSubmittingClarifyUid] = useState<string | null>(null);
  const [clarifyError, setClarifyError] = useState<string | null>(null);
  const [justLockedPageUid, setJustLockedPageUid] = useState<string | null>(null);
  const [privacyMasked, setPrivacyMasked] = useState(false);
  const [plateModalOpen, setPlateModalOpen] = useState(false);
  const [platePositions, setPlatePositions] = useState<readonly NodePositionSnapshot[]>([]);
  const [plaquesModalOpen, setPlaquesModalOpen] = useState(false);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const graphHandleRef = useRef<WikiKnowledgeGraphHandle>(null);
  const viewRef = useRef<WikiWorkspaceView>(view);
  viewRef.current = view;
  const pendingGraphActionsRef = useRef<Array<(handle: WikiKnowledgeGraphHandle) => void>>([]);
  const lockTimerRef = useRef<number | null>(null);
  const arrivalEvaluatedRef = useRef(false);
  const awakeningHandledRef = useRef(false);
  const seenRecallIdsRef = useRef<Set<string>>(new Set());
  const effectiveShortcutLabel = privacyShortcutLabel ?? defaultPrivacyShortcutLabel();

  const runOrQueueGraphAction = useCallback((action: (handle: WikiKnowledgeGraphHandle) => void) => {
    if (viewRef.current === "graph" && graphHandleRef.current) {
      action(graphHandleRef.current);
      return;
    }
    const q = pendingGraphActionsRef.current;
    q.push(action);
    if (q.length > MAX_PENDING_GRAPH_ACTIONS) q.splice(0, q.length - MAX_PENDING_GRAPH_ACTIONS);
  }, []);

  const queueGraphActionAfterCommit = useCallback(
    (action: (handle: WikiKnowledgeGraphHandle) => void) => {
      const q = pendingGraphActionsRef.current;
      q.push(action);
      if (q.length > MAX_PENDING_GRAPH_ACTIONS) q.splice(0, q.length - MAX_PENDING_GRAPH_ACTIONS);
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
      if (lockTimerRef.current !== null) {
        window.clearTimeout(lockTimerRef.current);
        lockTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (initialPageUid) {
      setSelectedPageUid(initialPageUid);
      setView("graph");
      runOrQueueGraphAction((h) => h.selectAndCenterPage(initialPageUid));
    }
  }, [initialPageUid, runOrQueueGraphAction]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isEditableShortcutTarget(e.target)) return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        setPrivacyMasked((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const runArrivalCheck = useCallback(
    async (
      nextStatus: WikiStatusDto,
      nextGraph: NotesGraphDto,
      nextClarify: readonly ClarifyItemDto[],
      nextJournal: WikiJournalDto | null,
      reqSeq: number,
      signal?: AbortSignal,
      force = false,
    ) => {
      const plan = await evaluateArrivalReplay({
        adapter,
        profileKey,
        nextStatus,
        nextGraph,
        nextClarify,
        nextJournal,
        signal,
        force,
        isStillCurrent: () =>
          mountedRef.current && !signal?.aborted && reqSeq === loadSeqRef.current,
      });
      if (!plan || !plan.shouldTrigger) return;

      const firstClarify = nextClarify.find((c) => c.status === "open");
      const openClarifyCta = firstClarify
        ? () => {
            setWhisper(null);
            if (firstClarify.pageUid) {
              setView("graph");
              runOrQueueGraphAction((h) => h.selectAndCenterPage(firstClarify.pageUid!));
            } else {
              setView("clarify");
            }
          }
        : undefined;

      if (plan.mode === "crystallize") {
        runOrQueueGraphAction((h) => h.startArrivalAnimation(plan.highlightPageUids));
      }
      setWhisper({
        text: plan.whisperText,
        tone: "ok",
        ctaLabel: openClarifyCta ? "去看待决定" : undefined,
        onCta: openClarifyCta,
      });
    },
    [adapter, profileKey, runOrQueueGraphAction],
  );

  const loadAll = useCallback(async (): Promise<NotesGraphDto | null> => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setLoading(true);
    setLoadFailed(false);
    try {
      const [nextStatus, nextGraph, nextClarify, nextLinks, nextJournal, nextActivity, nextJourney] =
        await Promise.all([
          adapter.getStatus(controller.signal),
          adapter.getGraph(controller.signal),
          adapter.getClarifyItems("open", controller.signal),
          adapter.getLinks ? adapter.getLinks(controller.signal).catch(() => null) : Promise.resolve(null),
          adapter.getJournal ? adapter.getJournal({ limit: 40, signal: controller.signal }).catch(() => null) : Promise.resolve(null),
          adapter.getActivity ? adapter.getActivity({ days: 92, signal: controller.signal }).catch(() => null) : Promise.resolve(null),
          adapter.getJourney ? adapter.getJourney(controller.signal).catch(() => null) : Promise.resolve(null),
        ]);
      if (!mountedRef.current || controller.signal.aborted || seq !== loadSeqRef.current) return null;

      setStatus(nextStatus);
      setGraph(nextGraph);
      setLinks(nextLinks?.links);
      setJournal(nextJournal);
      setActivity(nextActivity);
      setJourney(nextJourney);
      setGraphLoaded(true);
      setClarifyItems(nextClarify);
      setClarifyLoaded(true);
      setSelectedPageUid((prev) => {
        if (prev && nextGraph.pages.some((p) => p.uid === prev)) return prev;
        const pinned = nextGraph.pages.find((p) => p.pinned);
        return pinned?.uid ?? nextGraph.pages[0]?.uid ?? null;
      });

      if (nextJourney?.migrationAwakened && !awakeningHandledRef.current) {
        awakeningHandledRef.current = true;
        queueGraphActionAfterCommit((h) => h.startMigrationSweep());
        setWhisper({
          text: `旧版内置记忆已无损迁入本星图（当前共 ${nextJourney.activeBlocks} 条活跃记录 · 原文件完整保留）。`,
          tone: "ok",
        });
        // Isolate write-lock / network throws so awakening ack NEVER contaminates read state (P1-7).
        try {
          void Promise.resolve(adapter.acknowledgeAwakening?.()).catch(() => {});
        } catch {
          // Non-fatal: read succeeded even if profile write authority is temporarily locked.
        }
      } else if (!arrivalEvaluatedRef.current) {
        arrivalEvaluatedRef.current = true;
        void runArrivalCheck(nextStatus, nextGraph, nextClarify, nextJournal, seq, controller.signal, false);
      }
      return nextGraph;
    } catch {
      if (!mountedRef.current || controller.signal.aborted || seq !== loadSeqRef.current) return null;
      setLoadFailed(true);
      return null;
    } finally {
      if (mountedRef.current && !controller.signal.aborted && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [adapter, queueGraphActionAfterCommit, runArrivalCheck]);

  useEffect(() => {
    arrivalEvaluatedRef.current = false;
    awakeningHandledRef.current = false;
    setLastUndoBatchId(null);
    void loadAll();
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [loadAll]);

  const indexed = useMemo(() => (graph ? indexNotesGraph(graph) : null), [graph]);

  // Flush any queued graph animations/focuses once the graph view and canvas mount.
  useEffect(() => {
    if (view !== "graph" || !indexed || !graphHandleRef.current) return;
    if (pendingGraphActionsRef.current.length === 0) return;
    const queued = pendingGraphActionsRef.current.splice(0);
    for (const action of queued) {
      action(graphHandleRef.current);
    }
  }, [indexed, view]);

  useEffect(() => {
    if (view !== "graph" || !liveRecallEvents || liveRecallEvents.length === 0) return;
    const now = Date.now();
    const freshUids: string[] = [];
    for (const ev of liveRecallEvents) {
      if (seenRecallIdsRef.current.has(ev.id)) continue;
      const isFresh = Number.isFinite(ev.at) && ev.at > 0 && now - ev.at <= RECALL_EVENT_TTL_MS;
      recordBoundedId(seenRecallIdsRef.current, ev.id, MAX_SEEN_RECALL_IDS);
      if (!isFresh) continue;
      for (const uid of ev.pageUids) freshUids.push(uid);
    }
    if (freshUids.length === 0) return;
    runOrQueueGraphAction((h) => h.launchRecallComets(freshUids));
    setWhisper({ text: `对话刚刚调用了 ${new Set(freshUids).size} 条记忆。`, tone: "info" });
  }, [liveRecallEvents, runOrQueueGraphAction, view]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      setSearchLoading(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      void adapter
        .search(q, { limit: 20, signal: controller.signal })
        .then((hits) => {
          if (!mountedRef.current || controller.signal.aborted) return;
          setSearchHits(hits);
        })
        .catch(() => {
          if (!mountedRef.current || controller.signal.aborted) return;
          setSearchHits([]);
        })
        .finally(() => {
          if (mountedRef.current && !controller.signal.aborted) setSearchLoading(false);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [adapter, searchQuery]);

  const plateDataset = useMemo(
    () => (indexed ? buildGraphDataset(indexed, { links, clarifyItems }) : null),
    [clarifyItems, indexed, links],
  );

  const currentPage: NotePageDto | null = useMemo(() => {
    if (!indexed) return null;
    if (selectedPageUid && indexed.pages.has(selectedPageUid)) {
      return indexed.pages.get(selectedPageUid) ?? null;
    }
    return graph?.pages[0] ?? null;
  }, [graph, indexed, selectedPageUid]);

  const topBlocks = useMemo(
    () => (indexed && currentPage ? (indexed.kids.get(currentPage.uid) ?? []) : []),
    [currentPage, indexed],
  );
  const freshnessBanner = useMemo(() => {
    const info = parsePageGovernance(topBlocks);
    return info ? formatFreshnessBanner(info) : null;
  }, [topBlocks]);
  const backlinks = useMemo(
    () => (indexed && currentPage ? getPageBacklinks(indexed, currentPage.uid) : []),
    [currentPage, indexed],
  );

  const openPage = useCallback((pageUid: string) => {
    setSelectedPageUid(pageUid);
    setView("read");
  }, []);

  const renderCtx = useMemo<NoteRenderContext | null>(() => {
    if (!indexed) return null;
    return {
      indexed,
      userNames,
      isReadOnly: true,
      privacyMasked,
      resolveImageDataUrl,
      onNavigatePageTitle: (pageTitle) => {
        const uid = resolvePageUidByName(indexed, pageTitle);
        if (uid) openPage(uid);
      },
      onNavigatePageUid: (pageUid) => {
        if (indexed.pages.has(pageUid)) openPage(pageUid);
      },
      onOpenExternalLinkUrl,
      onOpenDeepLink,
    };
  }, [indexed, onOpenDeepLink, onOpenExternalLinkUrl, openPage, privacyMasked, resolveImageDataUrl, userNames]);

  const handleMaintainNow = async () => {
    if (maintaining) return;
    setMaintaining(true);
    setNotice(null);
    try {
      const res = await adapter.triggerMaintain({ maxItems: 10 });
      if (!mountedRef.current) return;
      if (res.ok) {
        setNotice({
          tone: "ok",
          text: `整理完成：处理 ${res.processed ?? 0} 条输入，更新 ${res.appliedOps ?? 0} 项，新增 ${res.clarifyCreated ?? 0} 条待决定事项。`,
        });
        await loadAll();
      } else {
        setNotice({ tone: "err", text: "本次整理未能完成，请检查辅助模型配置后重试。" });
      }
    } catch {
      if (mountedRef.current) setNotice({ tone: "err", text: "触发后台整理失败，请稍后重试。" });
    } finally {
      if (mountedRef.current) setMaintaining(false);
    }
  };

  const handleUndoBatch = useCallback(
    async (batchId: string) => {
      const cleanBatchId = batchId.trim();
      if (!adapter.undoBatch || undoing || !cleanBatchId) return;
      setUndoing(true);
      try {
        const res = await adapter.undoBatch(cleanBatchId);
        if (!mountedRef.current) return;
        if (res.ok) {
          setLastUndoBatchId((prev) => (prev === cleanBatchId ? null : prev));
          setWhisper({ text: "已撤回该次操作。", tone: "ok" });
          await loadAll();
        } else {
          setNotice({ tone: "err", text: "暂时无法撤回该次操作，可能已被后续变更覆盖。" });
        }
      } catch {
        if (mountedRef.current) setNotice({ tone: "err", text: "撤回操作失败，请稍后重试。" });
      } finally {
        if (mountedRef.current) setUndoing(false);
      }
    },
    [adapter, loadAll, undoing],
  );

  const handleToggleNorthStar = async (page: NotePageDto) => {
    if (!adapter.commitOps || togglingPin) return;
    setTogglingPin(true);
    setNotice(null);
    const nextPinned = !Boolean(page.pinned);
    const currentEpoch = graph?.epoch ?? status?.epoch;
    try {
      const res = await adapter.commitOps({
        actor: "human",
        baseEpoch: currentEpoch,
        ops: [{ op: "page.upsert", uid: page.uid, pinned: nextPinned }],
      });
      if (!mountedRef.current) return;
      if (res.applied === 0 || (res.conflicts && res.conflicts.length > 0)) {
        setNotice({ tone: "err", text: "该记忆刚有更新，已刷新最新内容，请确认后重试。" });
        await loadAll();
        return;
      }
      const batchId = await resolveExactHumanBatchId(adapter, res, res.epoch ?? currentEpoch);
      if (!mountedRef.current) return;
      // Clear any previous undo target when the new pin batch cannot be proved (P0-1).
      setLastUndoBatchId(batchId);
      runOrQueueGraphAction((h) => h.triggerSonar(page.uid, "ok"));
      const refreshedGraph = await loadAll();
      if (!mountedRef.current) return;
      const latestTitle =
        refreshedGraph?.pages.find((p) => p.uid === page.uid)?.title ?? page.title;
      setWhisper({
        text: nextPinned ? `已将《${latestTitle}》设为常驻北极星。` : `已取消《${latestTitle}》北极星置顶。`,
        tone: "ok",
        ctaLabel: adapter.undoBatch && batchId ? "撤回" : undefined,
        onCta: adapter.undoBatch && batchId ? () => void handleUndoBatch(batchId) : undefined,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      if (isConflictError(err)) {
        setNotice({ tone: "err", text: "该记忆刚有更新，已刷新最新内容，请确认后重试。" });
        await loadAll();
      } else {
        setNotice({ tone: "err", text: "更新北极星状态失败，请稍后重试。" });
      }
    } finally {
      if (mountedRef.current) setTogglingPin(false);
    }
  };

  const handleResolveClarify = async (uid: string, answer: string, pageUid?: string) => {
    setSubmittingClarifyUid(uid);
    setClarifyError(null);
    const currentEpoch = graph?.epoch ?? status?.epoch;
    try {
      const res = await adapter.resolveClarify(uid, { answer, answeredBy: "human" });
      if (!mountedRef.current) return;
      const exactBatchId = await resolveExactHumanBatchId(adapter, res, currentEpoch);
      if (!mountedRef.current) return;
      setClarifyItems((prev) => prev.filter((item) => item.uid !== uid));
      setClarifyLoaded(true);
      // Always overwrite lastUndoBatchId (clearing stale pin/earlier targets on miss, P0-1).
      setLastUndoBatchId(exactBatchId);
      if (pageUid) {
        runOrQueueGraphAction((h) => h.triggerSonar(pageUid, "heal"));
        setJustLockedPageUid(pageUid);
        if (lockTimerRef.current !== null) window.clearTimeout(lockTimerRef.current);
        lockTimerRef.current = window.setTimeout(() => {
          lockTimerRef.current = null;
          if (mountedRef.current) setJustLockedPageUid(null);
        }, 1200);
      }
      const nextDecisions = (journey?.humanDecisions ?? 0) + 1;
      setWhisper({
        text: `已按你的决定记录，累计亲自决定 ${nextDecisions} 次。`,
        tone: "ok",
        ctaLabel: adapter.undoBatch && exactBatchId ? "撤回" : undefined,
        onCta: adapter.undoBatch && exactBatchId ? () => void handleUndoBatch(exactBatchId) : undefined,
      });
      await loadAll();
    } catch {
      if (mountedRef.current) setClarifyError("提交决定失败，请稍后重试。");
      throw new Error("resolve_failed");
    } finally {
      if (mountedRef.current) setSubmittingClarifyUid(null);
    }
  };

  const handleMigrateLegacy = async () => {
    if (!adapter.migrate || migrating) return;
    setMigrating(true);
    try {
      const res = await adapter.migrate({ includeLegacy: true });
      if (!mountedRef.current) return;
      if (res.ok) {
        // Queue sweep AFTER new migrated graph commits into the Canvas simulation (P1-3).
        queueGraphActionAfterCommit((h) => h.startMigrationSweep());
        await loadAll();
        setWhisper({
          text: `已从旧记忆无损迁移 ${res.importedBlocks ?? res.imported ?? 0} 条记录，原文件完整保留。`,
          tone: "ok",
        });
      } else {
        setNotice({ tone: "err", text: "旧记忆迁移未能完成，请稍后重试。" });
      }
    } catch {
      if (mountedRef.current) setNotice({ tone: "err", text: "旧记忆迁移失败，请稍后重试。" });
    } finally {
      if (mountedRef.current) setMigrating(false);
    }
  };

  const openClarifyCount = clarifyLoaded ? clarifyItems.length : (status?.counts.openClarify ?? 0);
  const canReplay = Boolean(graph && graph.pages.length > 0);
  // Strictly bind drawer Undo to the latest proved human batchId — never fall back to journal head (P0-1).
  const drawerUndoBatchId = lastUndoBatchId;
  const canUndo = Boolean(adapter.undoBatch && drawerUndoBatchId);

  return (
    <div
      className={privacyMasked ? "wk-workspace wk-privacy-mask" : "wk-workspace"}
      data-testid="wiki-workspace-panel"
    >
      <WikiObservatoryBar
        title={title}
        view={view}
        status={status}
        journey={journey}
        openClarifyCount={openClarifyCount}
        loading={loading}
        maintaining={maintaining}
        privacyMasked={privacyMasked}
        privacyShortcutLabel={effectiveShortcutLabel}
        canReplay={canReplay}
        maintenanceModelHref={maintenanceModelHref}
        onChangeView={setView}
        onReplayGrowth={() => {
          if (!status || !graph) return;
          setView("graph");
          void runArrivalCheck(status, graph, clarifyItems, journal, loadSeqRef.current, undefined, true);
        }}
        onOpenPlaques={() => setPlaquesModalOpen(true)}
        onOpenPlate={() => {
          setPlatePositions(graphHandleRef.current?.getNodePositions() ?? []);
          setPlateModalOpen(true);
        }}
        onTogglePrivacyMask={() => setPrivacyMasked((prev) => !prev)}
        onMaintainNow={() => void handleMaintainNow()}
        onRefresh={() => void loadAll()}
        onConfigureMaintenanceModel={onConfigureMaintenanceModel}
        onRollbackToBuiltin={onRollbackToBuiltin}
      />

      {notice ? (
        <div
          className={notice.tone === "ok" ? "wk-notice-bar wk-notice-bar--ok" : "wk-inline-error"}
          role={notice.tone === "err" ? "alert" : "status"}
          data-testid="wiki-maintain-notice"
        >
          <span className={privacyMasked ? "wk-maskable" : undefined}>{notice.text}</span>
        </div>
      ) : null}

      {whisper && view !== "graph" ? (
        <div
          className="wk-notice-bar wk-notice-bar--ok"
          role="status"
          data-testid="wiki-decision-banner"
        >
          <span className={privacyMasked ? "wk-maskable" : undefined}>{whisper.text}</span>
          {whisper.ctaLabel && whisper.onCta ? (
            <button
              type="button"
              className="wk-btn wk-btn--xs"
              data-testid="wiki-decision-undo-btn"
              disabled={undoing}
              onClick={whisper.onCta}
            >
              {undoing ? "撤回中…" : whisper.ctaLabel}
            </button>
          ) : null}
          <button
            type="button"
            className="wk-icon-btn"
            aria-label="关闭提示"
            onClick={() => setWhisper(null)}
          >
            ✕
          </button>
        </div>
      ) : null}

      {loadFailed ? (
        <div className="wk-inline-error" role="alert" data-testid="wiki-error-banner">
          记忆数据暂时无法读取，请检查本地插件状态后重试。
        </div>
      ) : null}

      {view === "graph" ? (
        <div className="wk-graph-pane">
          {indexed ? (
            <WikiKnowledgeGraph
              graphRef={graphHandleRef}
              graphId={profileKey}
              graphName={title}
              indexed={indexed}
              links={links}
              clarifyItems={clarifyItems}
              activity={activity}
              journey={journey}
              userNames={userNames}
              isReadOnly
              initialFocusUid={initialPageUid}
              privacyMasked={privacyMasked}
              whisper={whisper}
              canToggleNorthStar={Boolean(adapter.commitOps)}
              togglingNorthStar={togglingPin}
              resolvingClarifyUid={submittingClarifyUid}
              canUndo={canUndo}
              undoing={undoing}
              justLockedPageUid={justLockedPageUid}
              migrating={migrating}
              canMigrate={Boolean(adapter.migrate)}
              resolveImageDataUrl={resolveImageDataUrl}
              onOpenFullPage={openPage}
              onDismissWhisper={() => setWhisper(null)}
              onSkipArrival={() => graphHandleRef.current?.skipAnimations()}
              onToggleNorthStar={handleToggleNorthStar}
              onResolveClarify={(uid, answer, pageUid) => handleResolveClarify(uid, answer, pageUid)}
              onUndoLast={drawerUndoBatchId ? () => handleUndoBatch(drawerUndoBatchId) : undefined}
              onMigrateLegacy={handleMigrateLegacy}
              onStartChatWithContext={adapter.onStartChatWithContext}
              onStartChatWithPrompt={adapter.onStartChatWithPrompt}
              onOpenSession={adapter.onOpenSession}
              onOpenExternalLinkUrl={onOpenExternalLinkUrl}
              onOpenDeepLink={onOpenDeepLink}
            />
          ) : loadFailed && !graphLoaded ? (
            <div className="wk-empty-box" data-testid="wiki-graph-error-state">
              <p className="wk-empty-title">记忆星图加载失败</p>
              <p className="wk-empty-hint">请确认个人记忆插件已启动，然后重试刷新。</p>
              <button
                type="button"
                className="wk-btn wk-btn--xs wk-retry-btn"
                data-testid="wiki-error-retry-btn"
                onClick={() => void loadAll()}
              >
                重试
              </button>
            </div>
          ) : (
            <div className="wk-empty-box">
              <p className="wk-empty-hint">{loading ? "正在加载记忆星图…" : "暂无星图数据。"}</p>
            </div>
          )}
        </div>
      ) : view === "clarify" ? (
        <div className="wk-clarify-wrap">
          {loadFailed && !clarifyLoaded ? (
            <div className="wk-empty-box" data-testid="wiki-clarify-error-state">
              <p className="wk-empty-title">待决定事项加载失败</p>
              <p className="wk-empty-hint">请检查本地记忆服务状态后重试。</p>
              <button
                type="button"
                className="wk-btn wk-btn--xs wk-retry-btn"
                data-testid="wiki-error-retry-btn"
                onClick={() => void loadAll()}
              >
                重试
              </button>
            </div>
          ) : (
            <WikiClarifyInbox
              items={clarifyItems}
              pagesByUid={indexed?.pages ?? new Map()}
              loading={loading}
              submittingUid={submittingClarifyUid}
              error={clarifyError}
              privacyMasked={privacyMasked}
              onResolve={(uid, answer, pageUid) => handleResolveClarify(uid, answer, pageUid)}
              onNavigatePage={openPage}
            />
          )}
        </div>
      ) : (
        <WikiPageReader
          title={title}
          pages={graph?.pages ?? []}
          currentPage={currentPage}
          topBlocks={topBlocks}
          freshnessBanner={freshnessBanner}
          backlinks={backlinks}
          renderCtx={renderCtx}
          userNames={userNames}
          loading={loading}
          loadFailed={loadFailed}
          graphLoaded={graphLoaded}
          privacyMasked={privacyMasked}
          searchQuery={searchQuery}
          searchHits={searchHits}
          searchLoading={searchLoading}
          onSearchQueryChange={setSearchQuery}
          onSelectPage={openPage}
          onRetryLoad={() => void loadAll()}
          onStartChatWithContext={adapter.onStartChatWithContext}
        />
      )}

      {plateDataset ? (
        <WikiMemoryPlateModal
          open={plateModalOpen}
          title={title}
          dataset={plateDataset}
          positions={platePositions}
          journey={journey}
          onClose={() => setPlateModalOpen(false)}
          onExported={() => {
            setWhisper({ text: "已离线生成高清星图名片图片。", tone: "ok" });
          }}
        />
      ) : null}

      <WikiArchivePlaquesModal
        open={plaquesModalOpen}
        journey={journey}
        onClose={() => setPlaquesModalOpen(false)}
        onSelectTargetPage={(pageUid) => {
          setView("graph");
          runOrQueueGraphAction((h) => h.selectAndCenterPage(pageUid));
        }}
      />
    </div>
  );
}
