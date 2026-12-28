import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChatCopyIcon,
  CtrlArrowDownIcon,
  CtrlArrowLeftIcon,
  CtrlArrowUpIcon,
  CtrlCheckIcon,
  CtrlChevronRightIcon,
} from "@hermes/icons";
import type { ContextInventoryResult } from "@hermes/protocol";
import { useContextItemText } from "@/hooks/use-context-inventory";
import {
  fetchSessionMessageFull,
  formatExactMs,
  formatSpanJson,
  formatTimestampMs,
  type TraceSessionView,
  type TraceSpan,
} from "@/lib/trace-model";
import {
  ContextInspectorContent,
  GenerationInspectorContent,
  SubagentInspectorContent,
  UserInspectorContent,
} from "./trace-inspector-sections";
import {
  JsonSyntaxBlock,
  SectionHeader,
  StatusIndicator,
  tabsForSpanKind,
  TimingDetailView,
} from "./trace-inspector-views";
import { spanTone } from "./trace-list";
import listStyles from "./trace-tab.module.css";
import s from "./trace-inspector.module.css";

export interface TraceInspectorProps {
  view: TraceSessionView;
  span: TraceSpan;
  sessionId: string;
  gatewaySessionId?: string;
  ownerProfile?: string | null;
  contextInventory?: ContextInventoryResult | null;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onBackToList: () => void;
  onSelectSpan: (spanId: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  onOpenSubagents?: () => void;
}

function resolveToolSchemaItemKey(
  toolName: string | undefined,
  contextInventory?: ContextInventoryResult | null,
): string | null {
  if (!toolName) return null;
  if (contextInventory?.deferred?.length) {
    const isDeferred = contextInventory.deferred.some(
      (item) =>
        item.id === `deferred:tool:${toolName}` ||
        item.tools?.some((t) => t.name === toolName || t.id === `deferred:tool:${toolName}`),
    );
    if (isDeferred) return `deferred:tool:${toolName}`;
  }
  return `tool:${toolName}`;
}

function summarizeSchemaText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const fn = (parsed.function as Record<string, unknown> | undefined) ?? parsed;
    const desc = typeof fn.description === "string" ? fn.description : undefined;
    if (desc) return desc.slice(0, 180) + (desc.length > 180 ? "…" : "");
  } catch {
    // Plain text schema
  }
  return text.slice(0, 180) + (text.length > 180 ? "…" : "");
}

export function TraceInspector({
  view,
  span,
  sessionId,
  gatewaySessionId,
  ownerProfile,
  contextInventory,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onBackToList,
  onSelectSpan,
  onJumpToMessage,
  onOpenSubagents,
}: TraceInspectorProps) {
  const tabs = useMemo(() => tabsForSpanKind(span.kind), [span.kind]);
  const [activeTab, setActiveTab] = useState("overview");
  const [copied, setCopied] = useState(false);
  const [fullFetchRequested, setFullFetchRequested] = useState(false);
  const [selectedContextItemId, setSelectedContextItemId] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab("overview");
    setFullFetchRequested(false);
    setCopied(false);
    if (span.kind === "context_inject" && span.contextGroups?.length) {
      const firstReadable = span.contextGroups.flatMap((g) => g.items).find((i) => i.hasText);
      setSelectedContextItemId(firstReadable?.id ?? null);
    } else {
      setSelectedContextItemId(null);
    }
  }, [span.spanId, span.kind, span.contextGroups]);

  const parentSpan = span.parentSpanId ? view.spanById[span.parentSpanId] : undefined;
  const childSpans = useMemo(
    () => view.spans.filter((item) => item.parentSpanId === span.spanId),
    [span.spanId, view.spans],
  );
  const turnSpans = useMemo(
    () => (span.turnIndex > 0 ? view.spans.filter((item) => item.turnIndex === span.turnIndex) : []),
    [span.turnIndex, view.spans],
  );

  // Lazy load tool JSON Schema via P-151 session.context_inventory("tool:<name>")
  const schemaItemKey =
    span.kind === "tool" && gatewaySessionId && (activeTab === "schema" || activeTab === "overview")
      ? resolveToolSchemaItemKey(span.toolName, contextInventory)
      : null;
  const schemaQuery = useContextItemText(gatewaySessionId ?? "", schemaItemKey, ownerProfile);

  // Lazy load context item redacted text for context_inject spans
  const ctxItemKey =
    span.kind === "context_inject" && gatewaySessionId && activeTab === "raw" ? selectedContextItemId : null;
  const contextTextQuery = useContextItemText(gatewaySessionId ?? "", ctxItemKey, ownerProfile);

  // Lazy load full untruncated tool output via GET /api/sessions/{id}/messages/{msgId}
  const fullMessageQuery = useQuery({
    queryKey: ["trace-full-message", sessionId, ownerProfile ?? "", span.persistedMessageId ?? 0],
    queryFn: ({ signal }) => fetchSessionMessageFull(sessionId, span.persistedMessageId!, ownerProfile, signal),
    enabled: fullFetchRequested && Boolean(span.persistedMessageId) && Boolean(sessionId),
    retry: false,
    staleTime: 60_000,
  });

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard?.writeText(formatSpanJson(span));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in headless/insecure context
    }
  };

  const titleText =
    span.turnIndex === 0
      ? "会话上下文 · 冻结前缀"
      : span.kind === "generation"
        ? `第 ${span.turnIndex} 轮 · 第 ${span.stepIndex} 步 (Generation)`
        : `第 ${span.turnIndex} 轮 · 第 ${span.stepIndex} 步`;

  const resolvedOutput = fullMessageQuery.data?.content ?? span.toolOutput ?? "";
  const schemaSummary = summarizeSchemaText(schemaQuery.data?.text);
  const tone = spanTone(span);

  return (
    <section className={s.pane} aria-label="Span 详情检查器" data-testid="trace-inspector">
      <header className={s.head}>
        <div className={s.titleGroup}>
          <button type="button" className={s.backBtn} data-testid="trace-inspector-back" onClick={onBackToList}>
            <CtrlArrowLeftIcon size={12} aria-hidden="true" />
            <span>列表</span>
          </button>
          <span className={listStyles.rolePill} data-tone={tone}>
            {span.badgeLabel}
          </span>
          <span className={s.title} title={titleText}>
            {titleText}
          </span>
        </div>

        <div className={s.actions}>
          <button type="button" className={s.smallBtn} aria-label="上一步" title="上一步" disabled={!hasPrev} onClick={onPrev}>
            <CtrlArrowUpIcon size={12} aria-hidden="true" />
          </button>
          <button type="button" className={s.smallBtn} aria-label="下一步" title="下一步" disabled={!hasNext} onClick={onNext}>
            <CtrlArrowDownIcon size={12} aria-hidden="true" />
          </button>
          <button type="button" className={s.smallBtn} data-testid="trace-copy-json" onClick={() => void handleCopyJson()}>
            {copied ? <CtrlCheckIcon size={12} aria-hidden="true" /> : <ChatCopyIcon size={12} aria-hidden="true" />}
            <span>{copied ? "已复制" : "复制 JSON"}</span>
          </button>
          {span.messageId && onJumpToMessage ? (
            <button type="button" className={s.smallBtn} data-testid="trace-jump-message" onClick={() => onJumpToMessage(span.messageId!)}>
              定位对话
            </button>
          ) : null}
        </div>
      </header>

      <div className={s.tabs} role="tablist" aria-label="检查器标签页" data-no-floating-scrollbar="">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            data-active={activeTab === tab.id ? "true" : undefined}
            className={s.tab}
            data-testid={`trace-inspector-tab-${tab.id}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className={s.body}>
        {span.kind === "tool" && activeTab === "overview" ? (
          <>
            <div className={s.metaGrid} data-testid="trace-inspector-meta">
              <div className={`${s.metaCell} ${s.metaCellWide}`}>
                <span className={s.metaKey}>层级</span>
                {parentSpan ? (
                  <button
                    type="button"
                    className={s.crumbChip}
                    data-testid="trace-parent-crumb"
                    title={parentSpan.kind === "generation" ? "助手消息" : parentSpan.name}
                    onClick={() => onSelectSpan(parentSpan.spanId)}
                  >
                    <span className={s.crumbChipLabel}>
                      {parentSpan.kind === "generation" ? "助手消息" : parentSpan.name}
                    </span>
                    <CtrlChevronRightIcon size={12} className={s.crumbChipIcon} aria-hidden="true" />
                  </button>
                ) : (
                  <span className={s.metaVal}>第 {span.turnIndex} 轮</span>
                )}
              </div>
              <div className={s.metaCell}>
                <span className={s.metaKey}>状态</span>
                <StatusIndicator status={span.status} suffix={span.toolExitCode !== undefined ? `exit ${span.toolExitCode}` : undefined} />
              </div>
              <div className={s.metaCell}>
                <span className={s.metaKey}>工具</span>
                <span className={s.metaVal} title={span.toolName ?? span.name}>
                  {span.toolName ?? span.name}
                </span>
              </div>
              <div className={`${s.metaCell} ${s.metaCellWide}`}>
                <span className={s.metaKey}>Span ID</span>
                <span className={s.metaVal} title={span.spanId}>
                  {span.spanId}
                </span>
              </div>
            </div>

            <div className={s.sectionCard}>
              <SectionHeader title="参数" meta={span.toolCallId ? `tool_call_id: ${span.toolCallId}` : undefined} onJump={() => setActiveTab("args")} />
              {span.toolArgsRaw ? <JsonSyntaxBlock text={span.toolArgsRaw} /> : <p className={s.noteText}>本次调用未附带参数。</p>}
            </div>

            <div className={s.sectionCard}>
              <SectionHeader
                title="结果"
                meta={span.toolOutputTruncated ? `已截断 · ${span.toolOutputLineCount ?? 0} 行` : `${span.toolOutputLineCount ?? 0} 行`}
                onJump={() => setActiveTab("result")}
              />
              {span.toolError ? <div className={s.errorBox}>{span.toolError}</div> : null}
              {resolvedOutput ? (
                <pre className={`${s.codeBlock} ${s.selectable}`} tabIndex={0}>
                  {resolvedOutput.slice(0, 1200)}
                  {resolvedOutput.length > 1200 ? "\n…" : ""}
                </pre>
              ) : (
                <p className={s.noteText}>暂无工具返回文本。</p>
              )}
              {span.toolTruncatedPath ? <p className={s.noteText}>完整输出落盘路径：{span.toolTruncatedPath}</p> : null}
            </div>

            <div className={s.sectionCard}>
              <SectionHeader title="Schema" meta={gatewaySessionId ? `tool:${span.toolName ?? span.name}` : "需在线会话"} onJump={() => setActiveTab("schema")} />
              <p className={s.noteText}>
                <strong>{span.toolName ?? span.name}</strong>{" "}
                {schemaSummary ??
                  (gatewaySessionId
                    ? schemaQuery.isLoading
                      ? "正在读取传给模型的工具 Schema…"
                      : "点击进入 Schema 标签查看完整定义。"
                    : "当前为历史离线会话，续聊或激活网关会话后可查看实时工具 Schema。")}
              </p>
            </div>

            <div className={s.sectionCard}>
              <SectionHeader title="计时" meta={span.timingEstimated ? "估算" : "本地单调时钟"} onJump={() => setActiveTab("timing")} />
              <div className={s.actionRow}>
                <span className={s.metaVal}>开始时间 {formatTimestampMs(span.startedAtMs)}</span>
                <span className={s.metaVal}>
                  时长 {formatExactMs(span.durationMs)}
                  {span.timingEstimated ? "（估算）" : ""}
                </span>
              </div>
            </div>
          </>
        ) : null}

        {span.kind === "tool" && activeTab === "args" ? (
          <div className={s.sectionCard}>
            <SectionHeader title="完整调用参数 (JSON)" meta={span.toolCallId} />
            {span.toolArgsRaw ? <JsonSyntaxBlock text={span.toolArgsRaw} tall /> : <p className={s.noteText}>本次工具调用无参数对象。</p>}
          </div>
        ) : null}

        {span.kind === "tool" && activeTab === "result" ? (
          <div className={s.sectionCard}>
            <div className={s.actionRow}>
              <SectionHeader
                title="工具返回结果"
                meta={fullMessageQuery.data ? "已加载无截断全文" : span.toolOutputTruncated ? "当前为截断预览" : `${span.toolOutputLineCount ?? 0} 行`}
              />
              {span.persistedMessageId && !fullMessageQuery.data ? (
                <button
                  type="button"
                  className={s.smallBtn}
                  disabled={fullMessageQuery.isFetching}
                  data-testid="trace-load-full-result"
                  onClick={() => setFullFetchRequested(true)}
                >
                  {fullMessageQuery.isFetching ? "正在拉取完整输出…" : "加载无截断完整结果"}
                </button>
              ) : null}
            </div>
            {fullMessageQuery.isError ? (
              <div className={s.errorBox}>
                拉取完整结果失败：{fullMessageQuery.error instanceof Error ? fullMessageQuery.error.message : "未知错误"}
              </div>
            ) : null}
            {span.toolError ? <div className={s.errorBox}>{span.toolError}</div> : null}
            {resolvedOutput ? (
              <pre className={`${s.codeBlock} ${s.codeBlockTall} ${s.selectable}`} data-testid="trace-tool-result-pre" tabIndex={0}>
                {resolvedOutput}
              </pre>
            ) : (
              <p className={s.noteText}>无输出内容。</p>
            )}
          </div>
        ) : null}

        {span.kind === "tool" && activeTab === "schema" ? (
          <div className={s.sectionCard} data-testid="trace-tool-schema-pane">
            <SectionHeader title={`工具 JSON Schema · ${span.toolName ?? span.name}`} meta={schemaQuery.data?.masked ? "已脱敏" : schemaItemKey ?? "离线"} />
            {!gatewaySessionId ? (
              <p className={s.noteText}>
                当前为历史离线会话，未持有活跃网关上下文。发送续聊消息或打开活跃会话后，将通过 `session.context_inventory` 自动拉取真实传给模型的工具 JSON Schema。
              </p>
            ) : schemaQuery.isLoading ? (
              <p className={s.noteText}>正在从会话上下文读取 `tool:{span.toolName ?? span.name}` Schema…</p>
            ) : schemaQuery.isError ? (
              <div className={s.errorBox}>
                未能读取工具 Schema：{schemaQuery.error instanceof Error ? schemaQuery.error.message : "当前工具不在活跃上下文中"}
              </div>
            ) : schemaQuery.data?.text ? (
              <JsonSyntaxBlock text={schemaQuery.data.text} tall />
            ) : (
              <p className={s.noteText}>未找到该工具的 Schema 定义。</p>
            )}
          </div>
        ) : null}

        {span.kind === "generation" ? (
          <GenerationInspectorContent
            view={view}
            span={span}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            parentSpan={parentSpan}
            childSpans={childSpans}
            onSelectSpan={onSelectSpan}
          />
        ) : null}

        {span.kind === "subagent" ? (
          <SubagentInspectorContent
            view={view}
            span={span}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            parentSpan={parentSpan}
            childSpans={childSpans}
            onSelectSpan={onSelectSpan}
            onOpenSubagents={onOpenSubagents}
          />
        ) : null}

        {span.kind === "context_inject" ? (
          <ContextInspectorContent
            view={view}
            span={span}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            gatewaySessionId={gatewaySessionId}
            selectedContextItemId={selectedContextItemId}
            onSelectContextItem={setSelectedContextItemId}
            contextTextQuery={contextTextQuery}
          />
        ) : null}

        {span.kind === "user" ? (
          <UserInspectorContent
            span={span}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            turnSpans={turnSpans}
            onSelectSpan={onSelectSpan}
          />
        ) : null}

        {activeTab === "timing" ? <TimingDetailView span={span} view={view} /> : null}
      </div>
    </section>
  );
}
