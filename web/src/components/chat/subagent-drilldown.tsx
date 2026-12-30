import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useAtom } from "jotai";
import { CtrlChevronLeftIcon, CtrlChevronRightIcon } from "@hermes/icons";
import { useSubagentControl } from "@/hooks/use-gateway";
import { useSubagentTranscript } from "@/hooks/use-subagent-transcript";
import { formatTokens } from "@/lib/format";
import { humanizeGatewayError } from "@/lib/gateway-result";
import {
  hasBlockingOverlay,
  isEditableTarget,
  isImeComposingEvent,
  registerEscapeHandler,
  registerGlobalShortcut,
} from "@/lib/shortcut-registry";
import { SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE } from "@/lib/subagent-rpc";
import { subagentDrilldownLayoutAtom } from "@/stores/subagent-drilldown-layout";
import {
  buildSubagentTree,
  flattenSubagents,
  isSyntheticSubagentId,
  subagentsForProfile,
  triageSubagentRoots,
  type SubagentProgress,
  type SubagentStatus,
} from "@/stores/subagents";
import { SubagentTranscriptView } from "./subagent-transcript-view";
import { formatSubagentDuration, formatSubagentModelName } from "./subagent-trace-format";
import s from "./subagent-drilldown.module.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface SubagentDrilldownProps {
  activeId: string;
  subagents: readonly SubagentProgress[];
  /** Optional fallback snapshot when drilling into a historical delegate_task row absent from live store. */
  fallbackSubagent?: SubagentProgress | null;
  sessionId?: string;
  ownerProfile?: string | null;
  onSelectSubagent: (subagentId: string) => void;
  onClose: () => void;
  onQuoteToMain?: (text: string) => void;
  onSubagentContinued?: () => void;
}

interface ComposerNotice {
  text: string;
  tone?: "normal" | "warn" | "err";
}

function statusBadgeLabel(status: SubagentStatus): string {
  switch (status) {
    case "running":
      return "运行中";
    case "queued":
      return "排队中";
    case "failed":
      return "已中止";
    case "interrupted":
      return "已停止";
    case "completed":
      return "已完成";
  }
}

/**
 * Layer 3: Full-Fidelity Subagent Drill-Down Overlay covering the chat column
 * (default full-width in-canvas, toggleable to wide right slide-over drawer,
 * persisted via ui-store). Features sibling stepper (`‹ 2 / 5 ›`, `[` / `]`),
 * structured `session.transcript(subagent_id)` rendering, and direct bottom
 * `subagent.steer` (running) / `subagent.continue` (finished) interaction.
 */
export function SubagentDrilldown({
  activeId,
  subagents,
  fallbackSubagent,
  sessionId,
  ownerProfile,
  onSelectSubagent,
  onClose,
  onQuoteToMain,
  onSubagentContinued,
}: SubagentDrilldownProps) {
  const [layout, setLayout] = useAtom(subagentDrilldownLayoutAtom);
  const { steer, stop, continueSubagent } = useSubagentControl(sessionId, ownerProfile);

  const [inputText, setInputText] = useState("");
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<ComposerNotice | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [reconciledFallback, setReconciledFallback] = useState<{
    key: string;
    running: boolean;
  } | null>(null);

  const actionSeqRef = useRef(0);
  const imeComposingRef = useRef(false);
  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const pendingScrollAnchorRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
    rowCount: number;
  } | null>(null);

  useEffect(
    () => () => {
      actionSeqRef.current += 1;
    },
    [],
  );

  // Lock drill-down to the scope it mounted in: once sessionId (after initial bind) or
  // ownerProfile changes, stay inert until unmounted so internal hook state resets can
  // NEVER re-enable a stray `session.transcript` RPC for the new scope.
  const mountedScopeRef = useRef({ sessionId, ownerProfile });
  if (
    !mountedScopeRef.current.sessionId &&
    sessionId &&
    mountedScopeRef.current.ownerProfile === ownerProfile
  ) {
    mountedScopeRef.current = { sessionId, ownerProfile };
  }
  const scopeMismatch =
    mountedScopeRef.current.ownerProfile !== ownerProfile ||
    Boolean(mountedScopeRef.current.sessionId && mountedScopeRef.current.sessionId !== sessionId);
  const scopeCloseFiredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!scopeMismatch) return;
    const key = `${ownerProfile ?? ""}\0${sessionId ?? ""}`;
    if (scopeCloseFiredRef.current === key) return;
    scopeCloseFiredRef.current = key;
    onClose();
  }, [onClose, ownerProfile, scopeMismatch, sessionId]);

  const scopedSubagents = useMemo(
    () =>
      ownerProfile !== undefined ? subagentsForProfile(subagents, ownerProfile) : [...subagents],
    [ownerProfile, subagents],
  );

  const scopedFallback = useMemo(() => {
    if (!fallbackSubagent) return null;
    if (ownerProfile === undefined) return fallbackSubagent;
    return subagentsForProfile([fallbackSubagent], ownerProfile)[0] ?? null;
  }, [fallbackSubagent, ownerProfile]);

  const liveMatch = useMemo(
    () => scopedSubagents.some((item) => item.id === activeId),
    [activeId, scopedSubagents],
  );

  const ordered = useMemo(() => {
    const tree = buildSubagentTree(scopedSubagents);
    const list = flattenSubagents(triageSubagentRoots(tree).ordered);
    if (scopedFallback && scopedFallback.id === activeId && !liveMatch) {
      return [...list, scopedFallback];
    }
    return list;
  }, [activeId, liveMatch, scopedFallback, scopedSubagents]);

  const currentIdx = ordered.findIndex((item) => item.id === activeId);
  const rawActiveItem = !scopeMismatch && currentIdx >= 0 ? ordered[currentIdx]! : null;
  const itemScopeKey = `${sessionId ?? ""}\0${ownerProfile ?? ""}\0${activeId}`;
  const rawIsRunning = rawActiveItem
    ? rawActiveItem.status === "running" || rawActiveItem.status === "queued"
    : false;

  // For fallback historical snapshots not in the live store, reconcile running state against
  // Core's authoritative `session.transcript.running` so finished rows immediately switch to
  // `order: "latest"` + `subagent.continue` and stop polling.
  const reconciledFallbackRunning =
    !liveMatch && reconciledFallback?.key === itemScopeKey ? reconciledFallback.running : null;
  const isRunning = liveMatch ? rawIsRunning : (reconciledFallbackRunning ?? rawIsRunning);

  const activeItem = useMemo<SubagentProgress | null>(() => {
    if (!rawActiveItem) return null;
    if (liveMatch || reconciledFallbackRunning === null) return rawActiveItem;
    if (!reconciledFallbackRunning && rawIsRunning) {
      return { ...rawActiveItem, status: "completed" };
    }
    if (reconciledFallbackRunning && !rawIsRunning) {
      return { ...rawActiveItem, status: "running" };
    }
    return rawActiveItem;
  }, [liveMatch, rawActiveItem, rawIsRunning, reconciledFallbackRunning]);

  const isSynthetic = activeItem ? isSyntheticSubagentId(activeItem.id) : true;
  const steerBlocked = activeItem?.acceptingSteer === false;

  const transcript = useSubagentTranscript({
    sessionId,
    subagentId: activeItem?.id ?? null,
    ownerProfile,
    enabled: !scopeMismatch && Boolean(activeItem && sessionId && !isSynthetic),
    running: isRunning,
  });

  useEffect(() => {
    if (liveMatch || scopeMismatch || !rawActiveItem) return;
    if (transcript.authoritativeRunning === null) return;
    setReconciledFallback((prev) =>
      prev?.key === itemScopeKey && prev.running === transcript.authoritativeRunning
        ? prev
        : { key: itemScopeKey, running: transcript.authoritativeRunning! },
    );
  }, [itemScopeKey, liveMatch, rawActiveItem, scopeMismatch, transcript.authoritativeRunning]);

  // Auto-close orphaned drill-down if the target disappears (e.g. cleared finished rows).
  useEffect(() => {
    if (!scopeMismatch && !activeItem) {
      onClose();
    }
  }, [activeItem, onClose, scopeMismatch]);

  // Reset transient composer state and scroll position when switching siblings or scope.
  useEffect(() => {
    actionSeqRef.current += 1;
    imeComposingRef.current = false;
    pendingScrollAnchorRef.current = null;
    setInputText("");
    setBusy(false);
    setStopping(false);
    setNotice(null);
    if (transcriptScrollRef.current) {
      transcriptScrollRef.current.scrollTop = 0;
    }
  }, [activeId, ownerProfile, sessionId]);

  // Preserve visual scroll position across `loadMore()` prepends via scrollHeight delta.
  useIsomorphicLayoutEffect(() => {
    const el = transcriptScrollRef.current;
    const anchor = pendingScrollAnchorRef.current;
    if (!el || !anchor) return;
    if (transcript.rows.length > anchor.rowCount) {
      pendingScrollAnchorRef.current = null;
      const delta = el.scrollHeight - anchor.scrollHeight;
      if (delta > 0) {
        el.scrollTop = anchor.scrollTop + delta;
      }
    }
  }, [transcript.rows.length]);

  const handleLoadMore = useCallback(async () => {
    if (!transcript.hasMore || transcript.loadingMore) return;
    const el = transcriptScrollRef.current;
    const anchor = el
      ? {
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
          rowCount: transcript.rows.length,
        }
      : null;
    pendingScrollAnchorRef.current = anchor;
    try {
      const added = await transcript.loadMore();
      if (!added && pendingScrollAnchorRef.current === anchor) {
        pendingScrollAnchorRef.current = null;
      }
    } catch {
      if (pendingScrollAnchorRef.current === anchor) {
        pendingScrollAnchorRef.current = null;
      }
    }
  }, [transcript]);

  useEffect(() => {
    if (!isRunning) {
      setStopping(false);
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  const stepBy = useCallback(
    (delta: -1 | 1) => {
      const nextIdx = currentIdx + delta;
      if (currentIdx < 0 || nextIdx < 0 || nextIdx >= ordered.length) return;
      onSelectSubagent(ordered[nextIdx]!.id);
    },
    [currentIdx, onSelectSubagent, ordered],
  );

  // Esc closes drill-down only while an active item is mounted, outside editable inputs & overlays.
  useEffect(() => {
    if (!activeItem) return;
    return registerEscapeHandler({
      id: "subagent-drilldown.escape",
      priority: 25,
      allowInEditable: false,
      handler: (event) => {
        if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
          return false;
        }
        if (hasBlockingOverlay()) return false;
        event.preventDefault();
        onClose();
        return true;
      },
    });
  }, [activeItem, onClose]);

  // `[` / `]` cycle siblings in triage order only while an active item is mounted & outside inputs.
  useEffect(() => {
    if (!activeItem) return;
    return registerGlobalShortcut({
      id: "subagent-drilldown.step",
      priority: 25,
      allowInEditable: false,
      handler: (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return false;
        if (event.key !== "[" && event.key !== "]") return false;
        if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
          return false;
        }
        if (hasBlockingOverlay()) return false;
        if (event.key === "[" && currentIdx > 0) {
          event.preventDefault();
          stepBy(-1);
          return true;
        }
        if (event.key === "]" && currentIdx >= 0 && currentIdx < ordered.length - 1) {
          event.preventDefault();
          stepBy(1);
          return true;
        }
        return false;
      },
    });
  }, [activeItem, currentIdx, ordered.length, stepBy]);

  if (!activeItem) return null;

  const durationSeconds =
    typeof activeItem.durationSeconds === "number"
      ? Math.max(0, Math.round(activeItem.durationSeconds))
      : isRunning
        ? Math.max(0, Math.round((now - activeItem.startedAt) / 1000))
        : undefined;
  const durationLabel = formatSubagentDuration(durationSeconds) || (isRunning ? "0s" : "");
  const totalTokens = (activeItem.inputTokens ?? 0) + (activeItem.outputTokens ?? 0);
  const shortModel = formatSubagentModelName(activeItem.model);
  const canControl = Boolean(sessionId) && !isSynthetic;

  const handleStop = async () => {
    if (!canControl || !isRunning || busy || stopping) return;
    const seq = (actionSeqRef.current += 1);
    setBusy(true);
    setNotice(null);
    try {
      const result = await stop(activeItem.id);
      if (actionSeqRef.current !== seq) return;
      setStopping(result.found);
      setNotice({
        text: result.found ? "已发送停止信号，等待子任务退出…" : "子任务已经结束或离线。",
      });
    } catch (error) {
      if (actionSeqRef.current !== seq) return;
      setNotice({ text: humanizeGatewayError(error), tone: "err" });
    } finally {
      if (actionSeqRef.current === seq) setBusy(false);
    }
  };

  const handleComposerSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || !canControl || busy) return;
    const seq = (actionSeqRef.current += 1);

    if (isRunning) {
      if (steerBlocked) return;
      setBusy(true);
      setNotice(null);
      try {
        const result = await steer(activeItem.id, trimmed);
        if (actionSeqRef.current !== seq) return;
        if (result.status === "queued") {
          setInputText("");
          setNotice({ text: "插话已排队，将在下一轮工具边界生效。" });
        } else {
          setNotice({ text: "插话未送达，子任务可能已结束。", tone: "warn" });
        }
      } catch (error) {
        if (actionSeqRef.current !== seq) return;
        setNotice({ text: humanizeGatewayError(error), tone: "err" });
      } finally {
        if (actionSeqRef.current === seq) setBusy(false);
      }
      return;
    }

    setBusy(true);
    setNotice(null);
    try {
      const result = await continueSubagent(activeItem.id, trimmed);
      if (actionSeqRef.current !== seq) return;
      if (result.unsupported) {
        setNotice({
          text: result.error || SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE,
          tone: "warn",
        });
      } else if (result.status === "continued") {
        setInputText("");
        setNotice({ text: "已恢复子会话上下文并继续执行…" });
        onSubagentContinued?.();
        void transcript.refresh({ quiet: true });
      } else {
        setNotice({
          text: result.error || "无法继续该子会话，请在主会话中继续追问。",
          tone: "warn",
        });
      }
    } catch (error) {
      if (actionSeqRef.current !== seq) return;
      setNotice({ text: humanizeGatewayError(error), tone: "err" });
    } finally {
      if (actionSeqRef.current === seq) setBusy(false);
    }
  };

  // Isolate Enter and Escape from main composer and global stop-generation handlers.
  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (imeComposingRef.current || isImeComposingEvent(event.nativeEvent)) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
      return;
    }
    if (event.key === "Enter") {
      event.stopPropagation();
    }
  };

  const toggleLayout = () => {
    setLayout(layout === "canvas" ? "drawer" : "canvas");
  };

  return (
    <section
      className={s.overlay}
      data-testid="subagent-drilldown"
      data-layout={layout}
      data-subagent-id={activeItem.id}
      aria-label={`子会话详情：${activeItem.goal}`}
    >
      <header className={s.head}>
        <div className={s.headLeft}>
          <button
            type="button"
            className={s.backBtn}
            data-testid="drilldown-back-btn"
            onClick={onClose}
          >
            ← 返回主会话
          </button>
          <h2 className={s.title} title={activeItem.goal}>
            {activeItem.goal}
          </h2>
        </div>

        <div className={s.headRight}>
          <div className={s.stepper} data-testid="drilldown-sibling-stepper">
            <button
              type="button"
              className={s.stepperBtn}
              aria-label="上一条子会话"
              disabled={currentIdx <= 0}
              onClick={() => stepBy(-1)}
            >
              <CtrlChevronLeftIcon size={12} aria-hidden="true" />
            </button>
            <span className={s.stepperPos} data-testid="drilldown-sibling-pos">
              {`${currentIdx + 1} / ${ordered.length}`}
            </span>
            <button
              type="button"
              className={s.stepperBtn}
              aria-label="下一条子会话"
              disabled={currentIdx >= ordered.length - 1}
              onClick={() => stepBy(1)}
            >
              <CtrlChevronRightIcon size={12} aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            className={s.miniBtn}
            data-testid="drilldown-layout-toggle"
            onClick={toggleLayout}
          >
            {layout === "canvas" ? "切右侧宽抽屉" : "切画布全宽"}
          </button>

          {canControl && isRunning ? (
            <button
              type="button"
              className={`${s.miniBtn} ${s.miniBtnDanger}`}
              data-testid="drilldown-stop-btn"
              disabled={busy || stopping}
              onClick={() => void handleStop()}
            >
              {stopping ? "停止中…" : "停止子任务"}
            </button>
          ) : null}
        </div>
      </header>

      <div className={s.metaStrip} data-testid="drilldown-meta-strip">
        <span className={s.statusBadge} data-status={activeItem.status}>
          {statusBadgeLabel(activeItem.status)}
        </span>
        {shortModel ? (
          <span>
            模型：<strong className={s.metaStrong}>{shortModel}</strong>
          </span>
        ) : null}
        {durationLabel ? <span>{`耗时 ${durationLabel}`}</span> : null}
        {totalTokens > 0 ? (
          <span className={s.metaMono}>{`${formatTokens(totalTokens)} tok`}</span>
        ) : null}
        {activeItem.toolCount ? <span>{`${activeItem.toolCount} 次调用`}</span> : null}
        <span className={s.metaMono} data-testid="drilldown-subagent-id">
          {activeItem.id}
        </span>
      </div>

      <div
        ref={transcriptScrollRef}
        className={s.transcriptScroll}
        data-testid="drilldown-transcript-scroll"
      >
        <SubagentTranscriptView
          key={activeItem.id}
          subagent={activeItem}
          transcript={transcript}
          onLoadMore={handleLoadMore}
          onQuoteToMain={onQuoteToMain}
          onClose={onClose}
        />
      </div>

      <div className={s.composerWrap}>
        <div className={s.composerInner}>
          {isSynthetic ? (
            <div className={s.readonlyHint} data-testid="drilldown-readonly-hint">
              此子任务为本地回退记录或历史失败快照，不支持直接插话或续聊，请在主会话中继续追问。
            </div>
          ) : (
            <>
              <form
                className={s.inputRow}
                onSubmit={(event) => void handleComposerSubmit(event)}
              >
                <input
                  type="text"
                  className={s.input}
                  data-testid="drilldown-composer-input"
                  value={inputText}
                  onChange={(event) => setInputText(event.target.value)}
                  onKeyDown={handleInputKeyDown}
                  onCompositionStart={() => {
                    imeComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    imeComposingRef.current = false;
                  }}
                  placeholder={
                    isRunning
                      ? steerBlocked
                        ? "当前子任务正在收尾，暂不接受插话"
                        : "给此子任务插话纠偏（下一轮工具边界生效）…"
                      : "基于此子任务的完整上下文与原工作目录继续追问…"
                  }
                  aria-label={isRunning ? "给此子任务插话纠偏" : "继续向此子任务追问"}
                  disabled={!canControl || busy || (isRunning && steerBlocked)}
                />
                <button
                  type="submit"
                  className={s.submitBtn}
                  data-testid="drilldown-composer-submit"
                  disabled={
                    !canControl ||
                    busy ||
                    !inputText.trim() ||
                    (isRunning && steerBlocked)
                  }
                >
                  {isRunning ? "插话纠偏" : "继续对话"}
                </button>
              </form>

              {notice || (isRunning && steerBlocked) ? (
                <p
                  className={s.composerNotice}
                  data-tone={notice?.tone}
                  role="status"
                >
                  {notice ? notice.text : "当前子任务正在收尾，暂不接受插话。"}
                </p>
              ) : null}

              <div className={s.composerHint}>
                <span>
                  {isRunning
                    ? "通道：subagent.steer（下一轮工具边界生效）"
                    : "通道：subagent.continue（恢复完整上下文与原工作目录）"}
                </span>
                <span>Esc 返回主会话 · [ / ] 切换兄弟</span>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
