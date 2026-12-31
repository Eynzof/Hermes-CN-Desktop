import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { debugBus, type DebugEntry, type DebugEntryLevel, type DebugEntryType } from "@/lib/debug-bus";
import { retainBackendLogTail } from "@/lib/debug-install";
import { Button, Input } from "@hermes/shared-ui";
import { CopyButton } from "@/components/ui/copy-button";
import ds from "./debug.module.css";
import s from "./settings.module.css";

const TYPE_OPTIONS: { id: DebugEntryType | "all"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "gateway", label: "网关" },
  { id: "rest", label: "接口请求" },
  { id: "backend", label: "内核日志" },
  { id: "console", label: "控制台" },
  { id: "exception", label: "异常" },
];

const TYPE_LABEL_MAP: Record<DebugEntryType, string> = {
  gateway: "网关",
  rest: "接口请求",
  backend: "内核日志",
  console: "控制台",
  exception: "异常",
};

const LEVEL_OPTIONS: { id: DebugEntryLevel | "all"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "info", label: "信息" },
  { id: "warn", label: "警告" },
  { id: "error", label: "错误" },
];

function formatTs(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function useDebugEntries(): DebugEntry[] {
  return useSyncExternalStore(
    (cb) => debugBus.subscribe(() => cb()),
    () => debugBus.snapshot(),
    () => debugBus.snapshot(),
  );
}

interface DebugSectionProps {
  showHeading?: boolean;
  fillHeight?: boolean;
}

export function DebugSection({ showHeading = true, fillHeight = false }: DebugSectionProps) {
  const entries = useDebugEntries();
  const [typeFilter, setTypeFilter] = useState<DebugEntryType | "all">("all");
  const [levelFilter, setLevelFilter] = useState<DebugEntryLevel | "all">("all");
  const [search, setSearch] = useState("");
  const [paused, setPaused] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());

  // Backend log lines are only fetched while this view is open (P0-6).
  useEffect(() => retainBackendLogTail(), []);

  useEffect(() => {
    debugBus.setPaused(paused);
  }, [paused]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (typeFilter !== "all" && entry.type !== typeFilter) return false;
      if (levelFilter !== "all" && entry.level !== levelFilter) return false;
      if (q && !entry.summary.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, typeFilter, levelFilter, search]);

  const counts = useMemo(() => {
    let errors = 0;
    let restFailures = 0;
    for (const e of entries) {
      if (e.level === "error") errors += 1;
      if (e.type === "rest") restFailures += 1;
    }
    return { total: entries.length, errors, restFailures };
  }, [entries]);

  const toggleExpanded = (id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className={fillHeight ? ds.debugSection : undefined}>
      <div className={fillHeight ? ds.debugChrome : undefined}>
        {showHeading && <h2 className={s.heading}>调试事件</h2>}
        <p className={s.desc}>
          实时记录网关事件、接口请求失败、控制台日志与异常。
          最近 {entries.length} 条 · 错误 {counts.errors} · 请求失败 {counts.restFailures}。
          仅保存在内存中，刷新页面后清空。
        </p>

        <div className={s.filterBar}>
          <div className={s.filterGroup}>
            <span className={s.filterLabel}>类型</span>
            <div className={s.segmented}>
              {TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={s.segmentBtn}
                  data-active={opt.id === typeFilter}
                  onClick={() => setTypeFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className={s.filterGroup}>
            <span className={s.filterLabel}>级别</span>
            <div className={s.segmented}>
              {LEVEL_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={s.segmentBtn}
                  data-active={opt.id === levelFilter}
                  onClick={() => setLevelFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={s.logToolbar}>
          <Input
            placeholder="搜索摘要…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            style={{ flex: 1, minWidth: 160 }}
          />
          <label className={s.autoRefreshLabel}>
            <button
              type="button"
              className={s.toggle}
              data-on={paused}
              onClick={() => setPaused(!paused)}
              title="暂停后新事件不会被记录"
            >
              <span className={s.toggleThumb} />
            </button>
            <span>暂停采集</span>
          </label>
          <Button variant="outline" onClick={() => debugBus.clear()}>清空</Button>
          <CopyButton variant="outline" size="md" text={() => safeStringify(debugBus.snapshot())}>复制 JSON</CopyButton>
        </div>
      </div>

      <div
        className={fillHeight ? `${s.logBlock} ${ds.logScroll}` : s.logBlock}
        data-testid="debug-log-scroll"
        style={fillHeight ? undefined : { maxHeight: "calc(100vh - 340px)", minHeight: 300 }}
      >
        {filtered.length === 0 ? (
          <div className={s.logLine}>没有匹配的记录</div>
        ) : (
          filtered
            .slice()
            .reverse()
            .map((entry) => {
              const isOpen = expanded.has(entry.id);
              const levelClass =
                entry.level === "error"
                  ? s.logLine_error
                  : entry.level === "warn"
                    ? s.logLine_warning
                    : "";
              return (
                <div key={entry.id} className={`${s.logLine} ${levelClass}`}>
                  <button
                    type="button"
                    onClick={() => toggleExpanded(entry.id)}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "inherit",
                      font: "inherit",
                      cursor: "pointer",
                      padding: 0,
                      textAlign: "left",
                      display: "block",
                      width: "100%",
                    }}
                  >
                    <span style={{ opacity: 0.65, marginRight: 8 }}>{formatTs(entry.ts)}</span>
                    <span style={{ marginRight: 8, fontWeight: 600 }}>[{TYPE_LABEL_MAP[entry.type] ?? entry.type}]</span>
                    <span>{entry.summary}</span>
                  </button>
                  {isOpen && entry.payload !== undefined ? (
                    <pre
                      style={{
                        marginTop: 4,
                        padding: "8px 8px",
                        background: "var(--h-bg-pane)",
                        border: "4px solid var(--h-line-soft)",
                        borderRadius: "var(--h-radius-sm)",
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-all",
                        fontSize: 11,
                      }}
                    >
                      {safeStringify(entry.payload)}
                    </pre>
                  ) : null}
                </div>
              );
            })
        )}
      </div>
    </div>
  );
}
