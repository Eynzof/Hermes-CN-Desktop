import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { Link, useSearchParams } from "react-router-dom";
import {
  ChatCopyIcon,
  ChatSearchIcon,
  DocCodeIcon,
  DocDownloadIcon,
  ImRefreshIcon,
  ImResetIcon,
  SysShieldOkIcon,
} from "@hermes/icons";
import { LoadingIndicator, LoadingState } from "@hermes/shared-ui";
import { CopyButton } from "@/components/ui/copy-button";
import { useLogs } from "@/hooks/use-logs";
import { emitFileExportSaved, saveTextExport } from "@/lib/file-export";
import {
  DEFAULT_LOGS_QUERY,
  LOG_COMPONENT_OPTIONS,
  LOG_FILE_OPTIONS,
  LOG_LEVEL_OPTIONS,
  LOG_LINE_COUNT_OPTIONS,
  buildLogJsonl,
  buildLogText,
  classifyLogLine,
  createLogExportFileName,
  filterLogLines,
  logsQueryToSearchParams,
  parseLogsSearchParams,
  type LogComponentOption,
  type LogExportFormat,
  type LogFileOption,
  type LogLevelOption,
  type LogsQueryState,
} from "@/lib/logs-viewer";
import { DiagnosticsTabs } from "@/components/app-shell/advanced-hub-tabs";
import { SectionShell } from "./section-shell";
import s from "./logs.module.css";

const LOG_FILE_LABELS: Record<LogFileOption, string> = {
  agent: "Agent",
  errors: "错误",
  gateway: "网关",
};

const LOG_LEVEL_LABELS: Record<LogLevelOption, string> = {
  ALL: "全部",
  DEBUG: "Debug",
  INFO: "Info",
  WARNING: "Warn",
  ERROR: "Error",
};

const LOG_COMPONENT_LABELS: Record<LogComponentOption, string> = {
  all: "全部",
  gateway: "网关",
  agent: "Agent",
  tools: "工具",
  cli: "CLI",
  cron: "Cron",
  gui: "界面服务",
};

type ExportState = { tone: "normal" | "error"; message: string } | null;

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 72;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function LogsRoute() {
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useMemo(() => parseLogsSearchParams(searchParams), [searchParams]);
  const [searchText, setSearchText] = useState(query.q);
  const [exportState, setExportState] = useState<ExportState>(null);
  const [exportingFormat, setExportingFormat] = useState<LogExportFormat | null>(null);
  const [followingTail, setFollowingTail] = useState(true);
  const [hasNewLogs, setHasNewLogs] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const lastVisibleSignatureRef = useRef("");

  const logs = useLogs(query.file, query.lines, query.level, query.component, { live: query.live });
  const rawLines = logs.data?.lines ?? [];
  const visibleLines = useMemo(() => filterLogLines(rawLines, query.q), [rawLines, query.q]);
  const visibleSignature = useMemo(() => visibleLines.join("\n"), [visibleLines]);
  const lastUpdated = logs.dataUpdatedAt ? new Date(logs.dataUpdatedAt).toLocaleTimeString("zh-CN") : "—";
  const hasDesktopExport =
    typeof window !== "undefined" &&
    Boolean(window.hermesDesktop?.exportLogSnapshot || window.hermesDesktop?.saveArtifactExport);

  const patchQuery = useCallback((patch: Partial<LogsQueryState>, replace = false) => {
    const current = parseLogsSearchParams(searchParams);
    const next = { ...current, ...patch };
    setSearchParams(logsQueryToSearchParams(next), { replace });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    setSearchText(query.q);
  }, [query.q]);

  useEffect(() => {
    const nextQuery = searchText.trim();
    if (nextQuery === query.q) return;
    const timer = window.setTimeout(() => {
      patchQuery({ q: nextQuery }, true);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [patchQuery, query.q, searchText]);

  useEffect(() => {
    stickToBottomRef.current = true;
    setFollowingTail(true);
    setHasNewLogs(false);
  }, [query.file, query.level, query.component, query.lines, query.q]);

  useEffect(() => {
    if (lastVisibleSignatureRef.current === visibleSignature) return;
    lastVisibleSignatureRef.current = visibleSignature;
    const element = scrollRef.current;
    if (!element) return;
    if (stickToBottomRef.current) {
      const frame = window.requestAnimationFrame(() => {
        element.scrollTop = element.scrollHeight;
        setHasNewLogs(false);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    setHasNewLogs(true);
  }, [visibleSignature]);

  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const nextFollowing = isNearBottom(element);
    stickToBottomRef.current = nextFollowing;
    setFollowingTail(nextFollowing);
    if (nextFollowing) setHasNewLogs(false);
  }, []);

  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
    stickToBottomRef.current = true;
    setFollowingTail(true);
    setHasNewLogs(false);
  }, []);

  const copyVisibleLogs = useCallback(() => buildLogText(visibleLines, { redact: query.redact }), [query.redact, visibleLines]);

  const handleExport = useCallback(async (format: LogExportFormat) => {
    const content = format === "jsonl"
      ? buildLogJsonl(visibleLines, { file: query.file, redact: query.redact })
      : buildLogText(visibleLines, { redact: query.redact });

    if (!content) {
      setExportState({ tone: "error", message: "没有可以导出的日志。" });
      return;
    }

    const fileName = createLogExportFileName({ file: query.file, format });
    setExportingFormat(format);
    setExportState(null);

    try {
      if (window.hermesDesktop?.exportLogSnapshot) {
        const result = await window.hermesDesktop.exportLogSnapshot({ fileName, content, format });
        if (result.canceled) {
          setExportState({ tone: "normal", message: "已取消导出。" });
        } else if (!result.ok) {
          throw new Error(result.error ?? "导出日志失败");
        } else {
          const savedTarget = result.path ?? fileName;
          emitFileExportSaved({ mode: "desktop", fileName, savedPath: savedTarget });
          setExportState({
            tone: "normal",
            message: `已保存至 ${savedTarget}（${formatBytes(result.bytes)}）`,
          });
        }
      } else {
        const mime =
          format === "jsonl" ? "application/x-ndjson;charset=utf-8" : "text/plain;charset=utf-8";
        const hasNativeSave = typeof window.hermesDesktop?.saveArtifactExport === "function";
        const saved = await saveTextExport(fileName, content, mime);
        if (saved === null) {
          setExportState({ tone: "normal", message: "已取消导出。" });
        } else {
          const byteSize = new TextEncoder().encode(content).byteLength;
          setExportState({
            tone: "normal",
            message: hasNativeSave
              ? `已保存至 ${saved}（${formatBytes(byteSize)}）`
              : `已开始下载 ${fileName}（${formatBytes(byteSize)}，请到浏览器默认下载目录查看）`,
          });
        }
      }
    } catch (error) {
      setExportState({
        tone: "error",
        message: formatOperationError(error, "导出日志"),
      });
    } finally {
      setExportingFormat(null);
    }
  }, [query.file, query.redact, visibleLines]);

  const clearFilters = useCallback(() => {
    patchQuery(DEFAULT_LOGS_QUERY);
  }, [patchQuery]);

  const errorMessage = logs.error ? formatOperationError(logs.error, "读取日志") : "";
  const showBlockingError = logs.isError && !logs.data;

  return (
    <SectionShell
      title="运行日志"
      sub="查看 Agent、网关和错误日志，可以复制或导出。"
      tabs={<DiagnosticsTabs active="logs" />}
    >
      <div className={s.page}>
        <section className={s.toolbar} aria-label="日志筛选">
          <FilterGroup label="文件">
            {LOG_FILE_OPTIONS.map((file) => (
              <button
                key={file}
                type="button"
                className={s.segmentButton}
                data-active={file === query.file}
                aria-pressed={file === query.file}
                onClick={() => patchQuery({ file })}
              >
                {LOG_FILE_LABELS[file]}
              </button>
            ))}
          </FilterGroup>

          <FilterGroup label="级别">
            {LOG_LEVEL_OPTIONS.map((level) => (
              <button
                key={level}
                type="button"
                className={s.segmentButton}
                data-active={level === query.level}
                aria-pressed={level === query.level}
                onClick={() => patchQuery({ level })}
              >
                {LOG_LEVEL_LABELS[level]}
              </button>
            ))}
          </FilterGroup>

          <FilterGroup label="来源">
            {LOG_COMPONENT_OPTIONS.map((component) => (
              <button
                key={component}
                type="button"
                className={s.segmentButton}
                data-active={component === query.component}
                aria-pressed={component === query.component}
                onClick={() => patchQuery({ component })}
              >
                {LOG_COMPONENT_LABELS[component]}
              </button>
            ))}
          </FilterGroup>

          <FilterGroup label="行数">
            {LOG_LINE_COUNT_OPTIONS.map((lines) => (
              <button
                key={lines}
                type="button"
                className={s.segmentButton}
                data-active={lines === query.lines}
                aria-pressed={lines === query.lines}
                onClick={() => patchQuery({ lines })}
              >
                {lines}
              </button>
            ))}
          </FilterGroup>

          <label className={s.searchBox}>
            <ChatSearchIcon size={16} aria-hidden="true" />
            <input
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="搜索已加载的日志…"
              aria-label="搜索日志"
            />
          </label>
        </section>

        <section className={s.actions} aria-label="日志操作">
          <button
            type="button"
            className={s.toggleButton}
            data-on={query.live}
            onClick={() => patchQuery({ live: !query.live }, true)}
          >
            <span className={s.toggleDot} />
            {query.live ? "自动刷新：开" : "自动刷新：关"}
          </button>
          <button
            type="button"
            className={s.toggleButton}
            data-on={query.redact}
            onClick={() => patchQuery({ redact: !query.redact }, true)}
            title="作用于“复制可见日志”和导出；手动选中复制的内容不受影响。"
          >
            <SysShieldOkIcon size={12} />
            {query.redact ? "复制和导出时隐藏敏感信息" : "复制和导出时保留原文"}
          </button>
          <button type="button" className={s.actionButton} onClick={() => void logs.refetch()} disabled={logs.isFetching}>
            {logs.isFetching ? <LoadingIndicator size="xs" /> : <ImRefreshIcon size={12} />}
            刷新
          </button>
          <CopyButton className={s.actionButton} text={copyVisibleLogs} disabled={visibleLines.length === 0}>
            <ChatCopyIcon size={12} />
            复制可见日志
          </CopyButton>
          <button
            type="button"
            className={s.actionButton}
            onClick={() => void handleExport("log")}
            disabled={visibleLines.length === 0 || exportingFormat !== null}
          >
            <DocDownloadIcon size={12} />
            {exportingFormat === "log" ? "导出中…" : "导出 .log"}
          </button>
          <button
            type="button"
            className={s.actionButton}
            onClick={() => void handleExport("jsonl")}
            disabled={visibleLines.length === 0 || exportingFormat !== null}
          >
            <DocCodeIcon size={12} />
            {exportingFormat === "jsonl" ? "导出中…" : "导出 JSONL"}
          </button>
          <button type="button" className={s.actionButton} onClick={clearFilters}>
            <ImResetIcon size={12} />
            清空筛选
          </button>
        </section>

        <div className={s.metaLine}>
          <span>显示 {visibleLines.length}/{rawLines.length} 行</span>
          <span>最后更新 {lastUpdated}</span>
          <span>{followingTail ? "自动滚动到最新" : "已暂停自动滚动"}</span>
          <span>{hasDesktopExport ? "导出时可选择保存位置" : "导出为浏览器下载"}</span>
          {query.q && <span>只在已加载的 {rawLines.length} 行中搜索</span>}
        </div>

        {exportState && (
          <div className={s.feedback} data-tone={exportState.tone === "error" ? "error" : undefined}>
            {exportState.message}
          </div>
        )}
        {logs.isError && logs.data && (
          <div className={s.feedback} data-tone="error">
            刷新失败，下面是上次读取到的日志：{errorMessage || "未知错误"}
          </div>
        )}

        {showBlockingError ? (
          <div className={s.errorCard}>
            <b>日志加载失败</b>
            <p>{errorMessage || "未知错误"}</p>
            <div className={s.errorActions}>
              <button type="button" className={s.actionButton} onClick={() => void logs.refetch()}>
                重试
              </button>
              <Link className={s.actionLink} to="/debug">
                去“调试”页导出诊断包
              </Link>
            </div>
          </div>
        ) : (
          <div className={s.viewerWrap}>
            {hasNewLogs && (
              <button type="button" className={s.newLogsButton} onClick={scrollToBottom}>
                有新日志，回到底部
              </button>
            )}
            <div
              ref={scrollRef}
              className={s.logViewport}
              onScroll={handleScroll}
              role="log"
              aria-live={query.live && followingTail ? "polite" : "off"}
            >
              {visibleLines.map((line, index) => {
                const tone = classifyLogLine(line);
                return (
                  <div key={`${index}-${line}`} className={s.logLine} data-tone={tone}>
                    <span className={s.lineNumber}>{index + 1}</span>
                    <span className={s.lineText}>{line}</span>
                  </div>
                );
              })}
              {logs.isLoading && visibleLines.length === 0 && <LoadingState variant="block" label="正在加载日志…" />}
              {!logs.isLoading && rawLines.length === 0 && <EmptyLine>还没有日志，Hermes 可能刚刚启动。</EmptyLine>}
              {!logs.isLoading && rawLines.length > 0 && visibleLines.length === 0 && (
                <EmptyLine>没有符合条件的日志，换个关键词或清空筛选试试。</EmptyLine>
              )}
            </div>
          </div>
        )}
      </div>
    </SectionShell>
  );
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.filterGroup}>
      <span className={s.filterLabel}>{label}</span>
      <div className={s.segmented}>{children}</div>
    </div>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <div className={s.emptyLine}>{children}</div>;
}
