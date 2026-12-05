import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { Bot, Bug, ChevronDown, Download, History, LoaderCircle, X } from "lucide-react";
import { CopyButton } from "@hermes/shared-ui";
import {
  filterHistory,
  formatClock,
  formatSpan,
  formatTokens,
  groupHistory,
  splitTurns,
  summarizeTurn,
  type ActivityAgent,
  type ActivityEvent,
  type ActivityUsage,
  type HistoryFilter,
  type HistoryItem as HistoryItemData,
} from "@/lib/activity";
import { ActivityLine } from "./activity-line";
import { HistoryItem } from "./history-item";
import s from "./activity-panel.module.css";

/** 一次最多渲染最近这么多项；更早的点「显示更早的」再补。长会话打开也不卡。 */
const WINDOW_STEP = 200;
/** 离底部这么近算「在底部」：新内容到达时跟着滚。 */
const STICK_PX = 24;
const FOCUS_FLASH_MS = 1600;

const FILTERS: { value: HistoryFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "io", label: "只看收发" },
  { value: "edits", label: "改动" },
  { value: "errors", label: "出错" },
];

const FILTER_EMPTY: Record<HistoryFilter, string> = {
  all: "",
  io: "还没有收发的消息",
  edits: "这个会话还没有改动文件",
  errors: "没有出错的步骤",
};

interface PanelMemory {
  filter: HistoryFilter;
  expanded: string[];
  scrollTop: number;
  atBottom: boolean;
  windowSize: number;
}

/** 按会话记住筛选、展开的组、滚动位置：切走再切回来原样恢复。 */
const MEMORY = new Map<string, PanelMemory>();
const MEMORY_LIMIT = 50;

function remember(sessionId: string | undefined, memory: PanelMemory): void {
  if (!sessionId) return;
  MEMORY.delete(sessionId);
  MEMORY.set(sessionId, memory);
  if (MEMORY.size > MEMORY_LIMIT) {
    const oldest = MEMORY.keys().next().value;
    if (oldest !== undefined) MEMORY.delete(oldest);
  }
}

/** 测试用：清掉按会话记住的状态。 */
export function resetActivityPanelMemory(): void {
  MEMORY.clear();
}

function containsEvent(item: HistoryItemData, id: string): boolean {
  if (item.id === id) return true;
  if (item.type === "group") {
    return item.rows.some(
      (row) => row.event.id === id || (row.type === "step" && row.children.some((child) => child.id === id)),
    );
  }
  return "event" in item && item.event.id === id;
}

function findByData(root: HTMLElement | null, attr: "itemId" | "eventId", id: string): HTMLElement | null {
  if (!root) return null;
  const selector = attr === "itemId" ? "[data-item-id]" : "[data-event-id]";
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
    if (el.dataset[attr] === id) return el;
  }
  return null;
}

/** 回合结束（done）那一项后面接的总结，按 state 事件 id 查。 */
function turnSummaries(events: readonly ActivityEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const turn of splitTurns(events)) {
    const done = turn.filter((e) => e.kind === "state" && e.state === "done");
    if (done.length === 0) continue;
    const { text } = summarizeTurn(turn);
    if (!text) continue;
    for (const event of done) out.set(event.id, text);
  }
  return out;
}

interface PanelStats {
  turns: number;
  tools: number;
  failures: number;
  durationMs: number;
}

function panelStats(events: readonly ActivityEvent[]): PanelStats {
  const turns = splitTurns(events);
  let tools = 0;
  let failures = 0;
  for (const event of events) {
    if (event.kind !== "tool" || event.parentId) continue;
    tools += 1;
    if (event.status === "error") failures += 1;
  }
  const durationMs = turns.reduce((sum, turn) => sum + (summarizeTurn(turn).durationMs ?? 0), 0);
  return { turns: turns.filter((turn) => turn.some((e) => e.kind === "user" && !e.steer)).length, tools, failures, durationMs };
}

function subtitleOf(stats: PanelStats, running: boolean): string {
  const parts: string[] = [];
  if (stats.turns > 0) parts.push(`${stats.turns} 轮`);
  if (stats.tools > 0) parts.push(`${stats.tools} 次调用`);
  if (running) parts.push("进行中");
  return parts.join(" · ");
}

/** 「复制全部记录」用的纯文本：一项一行，带时间。 */
export function historyAsText(items: readonly HistoryItemData[]): string {
  const lines: string[] = [];
  for (const item of items) {
    switch (item.type) {
      case "divider":
        lines.push(`— ${item.label} —`);
        break;
      case "received":
        lines.push(`[${formatClock(item.at)}] 收到：${item.event.text.trim()}`);
        break;
      case "sent":
        lines.push(`[${formatClock(item.at)}] 发出：${item.event.text.trim()}`);
        break;
      case "narration":
        lines.push(`[${formatClock(item.at)}] ${item.event.text.trim()}`);
        break;
      case "state":
        lines.push(`[${formatClock(item.at)}] 状态：${item.event.state}${item.event.detail ? `（${item.event.detail}）` : ""}`);
        break;
      case "group":
        lines.push(`[${formatClock(item.at)}] ${item.summary}`);
        break;
    }
  }
  return lines.join("\n");
}

/** 有回调用回调；没有时在路由里就跳到 to，都没有就不给动作。 */
function NavigateTo({ to, children }: { to: string; children: (open: () => void) => ReactNode }) {
  const navigate = useNavigate();
  return <>{children(() => navigate(to))}</>;
}

function Action({
  onAction,
  to,
  children,
}: {
  onAction?: () => void;
  to: string;
  children: (open: (() => void) | undefined) => ReactNode;
}) {
  const inRouter = useInRouterContext();
  if (onAction) return <>{children(onAction)}</>;
  if (inRouter) return <NavigateTo to={to}>{children}</NavigateTo>;
  return <>{children(undefined)}</>;
}

/** 头部第二行「模型 · 提供商 · 推理深度 · 模式」。 */
export function agentLine(agent: ActivityAgent | undefined): string {
  if (!agent) return "";
  return [agent.model, agent.provider, agent.reasoning, agent.mode]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

const num = (value: number | null | undefined): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export interface UsageView {
  context?: { text: string; percent?: number; tone?: "warn" | "error" };
  calls?: string;
  cache?: string;
  cost?: string;
  compressions?: string;
}

/** 详情弹层里的用量行：`48.2K / 200K（24%）`、`37 次`、`读 1.2M · 写 88.2K`、`$1.84（估算）`。 */
export function usageView(usage: ActivityUsage | null | undefined): UsageView | null {
  if (!usage) return null;
  const view: UsageView = {};
  const used = num(usage.context_used);
  const max = num(usage.context_max);
  if (used !== undefined && used > 0) {
    const raw = num(usage.context_percent) ?? (max ? (used / max) * 100 : undefined);
    const percent = raw !== undefined ? Math.min(100, Math.max(0, Math.round(raw))) : undefined;
    const text = `${formatTokens(used)}${max ? ` / ${formatTokens(max)}` : ""}${percent !== undefined ? `（${percent}%）` : ""}`;
    const tone = percent === undefined ? undefined : percent >= 95 ? "error" : percent >= 80 ? "warn" : undefined;
    view.context = { text, ...(percent !== undefined ? { percent } : {}), ...(tone ? { tone } : {}) };
  }
  const calls = num(usage.calls);
  if (calls !== undefined) view.calls = `${calls} 次`;
  const read = num(usage.cache_read);
  const write = num(usage.cache_write);
  if (read !== undefined || write !== undefined) {
    view.cache = [read !== undefined ? `读 ${formatTokens(read)}` : "", write !== undefined ? `写 ${formatTokens(write)}` : ""]
      .filter(Boolean)
      .join(" · ");
  }
  const cost = num(usage.cost_usd);
  const status = usage.cost_status?.toLowerCase();
  if (cost !== undefined && status !== "stale_pricing" && status !== "unknown") {
    view.cost = `$${cost < 0.01 && cost > 0 ? cost.toFixed(4) : cost.toFixed(2)}${status === "estimated" ? "（估算）" : ""}`;
  }
  const compressions = num(usage.compressions);
  if (compressions !== undefined && compressions > 0) view.compressions = `${compressions} 次`;
  return Object.keys(view).length > 0 ? view : null;
}

function DetailsPopover({
  sessionId,
  stats,
  items,
  usage,
  onExport,
  onOpenDebug,
  onClose,
}: {
  sessionId?: string;
  stats: PanelStats;
  items: readonly HistoryItemData[];
  usage?: ActivityUsage | null;
  onExport?: () => void;
  onOpenDebug?: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const root = ref.current;
      if (!root || !(event.target instanceof Node)) return;
      if (root.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[data-activity-details-toggle]")) return;
      onClose();
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const exportText = useMemo(() => historyAsText(items), [items]);
  const view = useMemo(() => usageView(usage), [usage]);
  return (
    <div ref={ref} className={s.popover} role="dialog" aria-label="执行详情" data-motion="attach">
      <dl className={s.stats}>
        <div>
          <dt>回合</dt>
          <dd>{stats.turns}</dd>
        </div>
        <div>
          <dt>工具调用</dt>
          <dd>{stats.tools}</dd>
        </div>
        <div>
          <dt>失败</dt>
          <dd data-tone={stats.failures > 0 ? "error" : undefined}>{stats.failures}</dd>
        </div>
        <div>
          <dt>累计用时</dt>
          <dd>{stats.durationMs > 0 ? formatSpan(stats.durationMs) : "—"}</dd>
        </div>
      </dl>
      <div className={s.usage} aria-label="用量">
        {view ? (
          <>
            {view.context ? (
              <div className={s.usageRow}>
                <span className={s.popoverKey}>上下文</span>
                <span className={s.usageValue} data-tone={view.context.tone}>
                  {view.context.text}
                </span>
                {view.context.percent !== undefined ? (
                  <span
                    className={s.meter}
                    role="meter"
                    aria-label="上下文用量"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={view.context.percent}
                    data-tone={view.context.tone}
                  >
                    <span style={{ width: `${view.context.percent}%` }} />
                  </span>
                ) : null}
              </div>
            ) : null}
            {view.calls ? <UsageRow label="模型调用" value={view.calls} /> : null}
            {view.cache ? <UsageRow label="缓存命中" value={view.cache} /> : null}
            {view.cost ? <UsageRow label="花费" value={view.cost} /> : null}
            {view.compressions ? <UsageRow label="已压缩" value={view.compressions} /> : null}
          </>
        ) : (
          <UsageRow label="用量" value="还没有数据" faint />
        )}
      </div>
      {sessionId ? (
        <div className={s.popoverRow}>
          <span className={s.popoverKey}>会话 ID</span>
          <code className={s.popoverValue}>{sessionId}</code>
          <CopyButton text={sessionId} variant="ghost" size="xs" copiedLabel="已复制">
            复制
          </CopyButton>
        </div>
      ) : null}
      <div className={s.popoverRow}>
        <span className={s.popoverKey}>全部记录</span>
        <span className={s.popoverValue}>{items.length} 项，纯文本</span>
        <CopyButton text={exportText} variant="ghost" size="xs" copiedLabel="已复制">
          复制
        </CopyButton>
      </div>
      <div className={s.popoverActions}>
        {onExport ? (
          <button
            type="button"
            className={s.popoverAction}
            onClick={() => {
              onExport();
              onClose();
            }}
          >
            <Download size={16} aria-hidden="true" />
            导出对话
          </button>
        ) : null}
        <Action onAction={onOpenDebug} to="/debug">
          {(open) =>
            open ? (
              <button
                type="button"
                className={s.popoverAction}
                onClick={() => {
                  open();
                  onClose();
                }}
              >
                <Bug size={16} aria-hidden="true" />
                在调试页打开
              </button>
            ) : null
          }
        </Action>
      </div>
    </div>
  );
}

function UsageRow({ label, value, faint }: { label: string; value: string; faint?: boolean }) {
  return (
    <div className={s.usageRow}>
      <span className={s.popoverKey}>{label}</span>
      <span className={s.usageValue} data-tone={faint ? "faint" : undefined}>
        {value}
      </span>
    </div>
  );
}

export interface ActivityPanelProps {
  /** 这个会话的全部事件（session-2 的适配器 toActivityEvents 给出），按发生顺序。 */
  events: readonly ActivityEvent[];
  /** 回复是否在进行中：决定尾部那一行「正在…」。 */
  running?: boolean;
  /** 打开时定位到这个事件（回合第一条消息的 id 等）：滚过去，在组里就展开那一组。 */
  focusId?: string;
  onClose?: () => void;
  /** 传了就按会话记住筛选、展开、滚动位置，并在「详情」里显示。 */
  sessionId?: string;
  /** 收到/发出的消息上出现「在对话中定位」按钮。 */
  onJumpToMessage?: (eventId: string) => void;
  /**
   * 放进壳层右栏（`<RightPanel label="执行历史">`，#712）时传 true：不再自带 <aside>、
   * 固定宽度、左边线和底色，铺满宿主；宿主负责宽度、展开/收起。
   */
  embedded?: boolean;
  /** 头部第二行「模型 · 提供商 · 推理深度 · 模式」。 */
  agent?: ActivityAgent;
  /** 点第二行：打开 Agent 设置。不传时在路由里跳到模型设置页（/models）。 */
  onOpenAgentSettings?: () => void;
  /** 详情弹层里的用量：直接传 Core 的 session.usage（SessionUsageResult）。用量放这里，不进聊天流。 */
  usage?: ActivityUsage | null;
  /** 详情弹层里的「导出对话」。 */
  onExport?: () => void;
  /** 详情弹层里的「在调试页打开」。不传时在路由里跳到 /debug。 */
  onOpenDebug?: () => void;
  /** 最后一项是出错时，那一项上的「重试」。 */
  onRetry?: (eventId: string) => void;
  className?: string;
}

/** 右侧「执行历史」：一条竖线的时间线，工具调用折叠成组，三层展开。规格 §2。 */
export function ActivityPanel({
  events,
  running = false,
  focusId,
  onClose,
  sessionId,
  onJumpToMessage,
  embedded = false,
  agent,
  onOpenAgentSettings,
  usage,
  onExport,
  onOpenDebug,
  onRetry,
  className,
}: ActivityPanelProps) {
  const memory = sessionId ? MEMORY.get(sessionId) : undefined;
  const [filter, setFilter] = useState<HistoryFilter>(memory?.filter ?? "all");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(memory?.expanded));
  const [windowSize, setWindowSize] = useState(memory?.windowSize ?? WINDOW_STEP);
  const [focusedItem, setFocusedItem] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [focusTick, setFocusTick] = useState(0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const atBottomRef = useRef(memory?.atBottom ?? true);
  const scrollTopRef = useRef(memory?.scrollTop ?? 0);
  const pendingScrollRef = useRef<{ itemId: string; eventId: string } | null>(null);

  const items = useMemo(() => groupHistory(events), [events]);
  const visible = useMemo(() => filterHistory(items, filter), [items, filter]);
  const summaries = useMemo(() => turnSummaries(events), [events]);
  const stats = useMemo(() => panelStats(events), [events]);
  const errorCount = useMemo(
    () =>
      items.reduce(
        (n, item) =>
          n + (item.type === "group" ? item.failures : item.type === "state" && item.event.state === "error" ? 1 : 0),
        0,
      ),
    [items],
  );

  // 「重试」只给时间线最后一项（分隔不算）是出错、且回复没在进行的时候。
  const retryId = useMemo(() => {
    if (!onRetry || running) return null;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item.type === "divider") continue;
      return item.type === "state" && item.event.state === "error" ? item.id : null;
    }
    return null;
  }, [items, onRetry, running]);
  const agentText = agentLine(agent);

  const start = Math.max(0, visible.length - windowSize);
  const shown = useMemo(() => (start > 0 ? visible.slice(start) : visible), [visible, start]);

  // 首次渲染（或切换筛选）时已有的项不播进入动画，之后新到的才播。
  const baselineRef = useRef<{ filter: HistoryFilter; ids: Set<string> } | null>(null);
  if (!baselineRef.current || baselineRef.current.filter !== filter) {
    baselineRef.current = { filter, ids: new Set(visible.map((item) => item.id)) };
  }
  const baseline = baselineRef.current.ids;

  // 记住这个会话的面板状态（卸载时再存一次最后的滚动位置）。
  const latestRef = useRef({ sessionId, filter, expanded, windowSize });
  latestRef.current = { sessionId, filter, expanded, windowSize };
  useEffect(
    () => () => {
      const latest = latestRef.current;
      remember(latest.sessionId, {
        filter: latest.filter,
        expanded: Array.from(latest.expanded),
        scrollTop: scrollTopRef.current,
        atBottom: atBottomRef.current,
        windowSize: latest.windowSize,
      });
    },
    [],
  );

  const onToggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // 定位：只在 focusId 变化时做一次。
  useEffect(() => {
    if (!focusId) return undefined;
    const target = items.find((item) => containsEvent(item, focusId));
    if (!target) return undefined;
    let list = visible;
    if (!visible.some((item) => item.id === target.id)) {
      setFilter("all");
      list = items;
    }
    const index = list.findIndex((item) => item.id === target.id);
    if (index >= 0 && list.length - index > windowSize) setWindowSize(list.length - index + WINDOW_STEP / 4);
    if (target.type === "group" && target.id !== focusId) {
      setExpanded((prev) => (prev.has(target.id) ? prev : new Set(prev).add(target.id)));
    }
    pendingScrollRef.current = { itemId: target.id, eventId: focusId };
    setFocusTick((n) => n + 1);
    setFocusedItem(target.id);
    const timer = setTimeout(() => setFocusedItem(null), FOCUS_FLASH_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应 focusId 的变化
  }, [focusId]);

  // 打开时：有记住的位置就恢复，否则滚到底。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || pendingScrollRef.current) return;
    if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    else el.scrollTop = scrollTopRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时
  }, []);

  // 新内容到达（只看数据变化，不看展开、高亮）：原本在底部就跟着滚。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || pendingScrollRef.current) return;
    if (atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [shown]);

  // 定位：组已经展开、窗口已经放大之后，滚到那一步（找不到就滚到那一项）。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const pending = pendingScrollRef.current;
    if (!el || !pending) return;
    const node =
      findByData(listRef.current, "eventId", pending.eventId) ?? findByData(listRef.current, "itemId", pending.itemId);
    if (!node) return;
    pendingScrollRef.current = null;
    atBottomRef.current = false;
    node.scrollIntoView?.({ block: "start" });
    scrollTopRef.current = el.scrollTop;
  }, [focusTick]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    scrollTopRef.current = el.scrollTop;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX;
  }, []);

  // ↑↓ 在可展开的条目之间移动焦点，Home/End 到头尾；Enter/空格是按钮自带的。
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLUListElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const target = event.target as HTMLElement;
    if (!target.matches("[data-activity-nav]")) return;
    const nodes = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-activity-nav]") ?? []);
    const index = nodes.indexOf(target);
    if (index < 0) return;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? nodes.length - 1
          : Math.min(nodes.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
    event.preventDefault();
    nodes[next]?.focus();
  }, []);

  const closeDetails = useCallback(() => setDetailsOpen(false), []);
  // 壳层右栏本身已经是 <aside aria-label>，嵌进去时用 <section> 免得地标重复。
  const Root = embedded ? "section" : "aside";
  const subtitle = subtitleOf(stats, running);
  const empty = events.length === 0;

  return (
    <Root
      className={[s.panel, className].filter(Boolean).join(" ")}
      aria-label="执行历史"
      data-embedded={embedded ? "true" : undefined}
    >
      <header className={s.header}>
        <div className={s.titleRow}>
          <History className={s.titleIcon} size={16} aria-hidden="true" />
          <h2 className={s.title}>执行历史</h2>
          {subtitle ? <span className={s.subtitle}>{subtitle}</span> : null}
          <span className={s.spacer} />
          <button
            type="button"
            className={s.headerButton}
            aria-expanded={detailsOpen}
            aria-haspopup="dialog"
            data-activity-details-toggle=""
            onClick={() => setDetailsOpen((v) => !v)}
          >
            详情
            <ChevronDown className={s.headerChevron} size={16} aria-hidden="true" />
          </button>
          {onClose ? (
            <button type="button" className={s.iconButton} onClick={onClose} aria-label="关闭执行历史" title="关闭">
              <X size={16} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {agentText ? (
          <Action onAction={onOpenAgentSettings} to="/models">
            {(open) =>
              open ? (
                <button type="button" className={s.agent} onClick={open} title={`${agentText}（打开 Agent 设置）`}>
                  <Bot className={s.agentIcon} size={16} aria-hidden="true" />
                  <span className={s.agentText}>{agentText}</span>
                  <ChevronDown className={s.agentChevron} size={16} aria-hidden="true" />
                </button>
              ) : (
                <div className={s.agent} title={agentText}>
                  <Bot className={s.agentIcon} size={16} aria-hidden="true" />
                  <span className={s.agentText}>{agentText}</span>
                </div>
              )
            }
          </Action>
        ) : null}
        <div className={s.filters} role="toolbar" aria-label="筛选执行历史">
          {FILTERS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={s.chip}
              aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
              {option.value === "errors" && errorCount > 0 ? <span className={s.chipCount}>{errorCount}</span> : null}
            </button>
          ))}
        </div>
        {detailsOpen ? (
          <DetailsPopover
            sessionId={sessionId}
            stats={stats}
            items={items}
            usage={usage}
            onExport={onExport}
            onOpenDebug={onOpenDebug}
            onClose={closeDetails}
          />
        ) : null}
      </header>

      <div className={s.scroll} ref={scrollRef} onScroll={onScroll}>
        {empty ? (
          <p className={s.empty}>{running ? "已发送请求，等待模型响应…" : "这个会话还没有执行记录"}</p>
        ) : visible.length === 0 ? (
          <p className={s.empty}>{FILTER_EMPTY[filter]}</p>
        ) : null}
        {start > 0 ? (
          <button type="button" className={s.earlier} onClick={() => setWindowSize((n) => n + WINDOW_STEP)}>
            显示更早的 {Math.min(start, WINDOW_STEP)} 项（共 {visible.length} 项）
          </button>
        ) : null}
        {shown.length > 0 || running ? (
          <ul className={s.list} ref={listRef} onKeyDown={onKeyDown}>
            {shown.map((item) => (
              <HistoryItem
                key={item.id}
                item={item}
                expanded={expanded.has(item.id)}
                onToggle={onToggle}
                onJumpToMessage={onJumpToMessage}
                turnSummary={item.type === "state" ? summaries.get(item.event.id) : undefined}
                entering={!baseline.has(item.id)}
                focused={focusedItem === item.id}
                onRetry={item.id === retryId ? onRetry : undefined}
              />
            ))}
            {running && filter === "all" ? (
              <li className={s.tail}>
                <span className={s.tailIcon} aria-hidden="true">
                  <LoaderCircle className={s.spin} size={16} />
                </span>
                <ActivityLine events={events} running variant="list" sessionId={sessionId} className={s.tailLine} />
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </Root>
  );
}
