import { CtrlChevronRightIcon } from "@hermes/icons";
import { contextItemTitle } from "@/lib/context-inventory";
import { formatCostUsd, formatDurationMs, formatTokPerSec, formatTokens } from "@/lib/format";
import {
  formatExactMs,
  formatTimestampMs,
  type TraceSessionView,
  type TraceSpan,
} from "@/lib/trace-model";
import {
  GenerationTokensView,
  JsonSyntaxBlock,
  SectionHeader,
  StatusIndicator,
  SubagentConsoleButton,
  TokenBreakdownBar,
} from "./trace-inspector-views";
import s from "./trace-inspector.module.css";

interface SectionCommonProps {
  view: TraceSessionView;
  span: TraceSpan;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  parentSpan?: TraceSpan;
  childSpans: readonly TraceSpan[];
  onSelectSpan: (spanId: string) => void;
  onOpenSubagents?: () => void;
}

export function GenerationInspectorContent({
  view,
  span,
  activeTab,
  setActiveTab,
  childSpans,
  onSelectSpan,
}: SectionCommonProps) {
  if (activeTab === "overview") {
    return (
      <>
        <div className={s.metaGrid} data-testid="trace-inspector-meta">
          <div className={s.metaCell}>
            <span className={s.metaKey}>层级</span>
            <span className={s.metaVal}>第 {span.turnIndex} 轮</span>
          </div>
          <div className={s.metaCell}>
            <span className={s.metaKey}>状态</span>
            <StatusIndicator
              status={span.status}
              suffix={
                span.finishReason
                  ? `（${({ stop: "正常结束", tool_calls: "调用工具", length: "达到长度上限", content_filter: "安全过滤" } as Record<string, string>)[span.finishReason] ?? span.finishReason}）`
                  : undefined
              }
            />
          </div>
          <div className={`${s.metaCell} ${s.metaCellWide}`}>
            <span className={s.metaKey}>模型</span>
            <span className={s.metaVal} title={span.model ?? undefined}>
              {span.model ?? "—"}
            </span>
          </div>
          <div className={`${s.metaCell} ${s.metaCellWide}`}>
            <span className={s.metaKey}>子调用</span>
            {childSpans.length > 0 ? (
              <button
                type="button"
                className={s.crumbChip}
                title={`${childSpans.length} 个并行工具`}
                onClick={() => onSelectSpan(childSpans[0]!.spanId)}
              >
                <span className={s.crumbChipLabel}>{childSpans.length} 个并行工具</span>
                <CtrlChevronRightIcon size={12} className={s.crumbChipIcon} aria-hidden="true" />
              </button>
            ) : (
              <span className={s.metaVal}>无</span>
            )}
          </div>
        </div>

        <div className={s.sectionCard}>
          <SectionHeader
            title="Token 与缓存拆解"
            meta={[
              view.kpi.cacheHitPct !== undefined ? `缓存命中 ${view.kpi.cacheHitPct}%` : "",
              span.costUsd !== undefined ? formatCostUsd(span.costUsd) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
            onJump={() => setActiveTab("tokens")}
          />
          <TokenBreakdownBar span={span} />
        </div>

        {view.systemSpan ? (
          <div className={s.sectionCard}>
            <SectionHeader
              title="系统提示词与当步上下文"
              meta={[
                view.systemSpan.contextHash ? `提示词 #${view.systemSpan.contextHash}` : "",
                view.systemSpan.toolSchemaCount ? `${view.systemSpan.toolSchemaCount} 个工具定义` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
              onJump={() => setActiveTab("context")}
            />
            {view.systemSpan.contextGroups?.length ? (
              <div className={s.chipRow}>
                {view.systemSpan.contextGroups
                  .filter((g) => g.id !== "conversation")
                  .map((g) => {
                    const groupLabel =
                      ({
                        system_prompt: "系统提示词",
                        tools: "工具定义",
                        skills: "技能说明",
                        memory: "长期记忆",
                        user_context: "用户画像",
                        context_files: "项目规则",
                      } as Record<string, string>)[g.id] ?? g.id;
                    return (
                      <span key={g.id} className={s.contextChip} title={g.id}>
                        {groupLabel} {formatTokens(g.tokens)}
                      </span>
                    );
                  })}
              </div>
            ) : (
              <p className={s.noteText}>{view.systemSpan.summary}</p>
            )}
          </div>
        ) : null}

        <div className={s.sectionCard}>
          <SectionHeader
            title="推理过程与工具调用"
            meta={[
              span.reasoningTokens ? `推理 ${span.reasoningTokens} tok` : "",
              span.parallelToolCalls?.length ? `${span.parallelToolCalls.length} 个并行调用` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
            onJump={() => setActiveTab("reasoning")}
          />
          {span.reasoning ? (
            <div className={`${s.quoteBlock} ${s.selectable}`}>
              {span.reasoning.slice(0, 420)}
              {span.reasoning.length > 420 ? "…" : ""}
            </div>
          ) : null}
          {span.parallelToolCalls?.length ? (
            <JsonSyntaxBlock
              text={JSON.stringify(
                span.parallelToolCalls.map((c) => ({ name: c.name, args: c.args ?? {} })),
                null,
                2,
              )}
            />
          ) : span.outputText ? (
            <pre className={`${s.codeBlock} ${s.selectable}`}>
              {span.outputText.slice(0, 600)}
              {span.outputText.length > 600 ? "…" : ""}
            </pre>
          ) : (
            <p className={s.noteText}>本步暂无推理或文本输出。</p>
          )}
        </div>

        <div className={s.timingStrip}>
          <div className={s.timingCell}>
            <span className={s.timingLabel}>开始时间</span>
            <span className={s.timingValue}>{formatTimestampMs(span.startedAtMs, true)}</span>
          </div>
          <div className={s.timingCell}>
            <span className={s.timingLabel}>TTFT</span>
            <span className={s.timingValue}>{formatExactMs(span.ttftMs)}</span>
          </div>
          <div className={s.timingCell}>
            <span className={s.timingLabel}>总时长</span>
            <span className={s.timingValue}>
              {formatExactMs(span.durationMs)}
              {span.timingEstimated ? " 估算" : ""}
            </span>
          </div>
          <div className={s.timingCell}>
            <span className={s.timingLabel}>生成速率</span>
            <span className={s.timingValue}>
              {span.tokPerSec !== undefined ? `${formatTokPerSec(span.tokPerSec)} tok/s` : "—"}
            </span>
          </div>
        </div>
      </>
    );
  }

  if (activeTab === "context") {
    return (
      <div className={s.sectionCard}>
        <SectionHeader title="当前回合上下文摘要" />
        {view.systemSpan ? (
          <>
            <p className={s.noteText}>{view.systemSpan.summary}</p>
            <button type="button" className={s.smallBtn} onClick={() => onSelectSpan(view.systemSpan!.spanId)}>
              查看初始系统提示词分项清单 →
            </button>
          </>
        ) : (
          <p className={s.noteText}>当前会话尚未加载系统提示词清单。</p>
        )}
      </div>
    );
  }

  if (activeTab === "reasoning") {
    return (
      <>
        {span.reasoning ? (
          <div className={s.sectionCard}>
            <SectionHeader title="思考过程 (Reasoning)" />
            <div className={`${s.quoteBlock} ${s.selectable}`}>{span.reasoning}</div>
          </div>
        ) : null}
        {span.outputText ? (
          <div className={s.sectionCard}>
            <SectionHeader title="回复正文" />
            <pre className={`${s.codeBlock} ${s.codeBlockTall} ${s.selectable}`}>{span.outputText}</pre>
          </div>
        ) : null}
        {childSpans.length > 0 ? (
          <div className={s.sectionCard}>
            <SectionHeader title={`触发的工具调用 (${childSpans.length})`} />
            <div className={s.subList}>
              {childSpans.map((child) => (
                <button
                  key={child.spanId}
                  type="button"
                  className={s.subListBtn}
                  onClick={() => onSelectSpan(child.spanId)}
                >
                  <span>{child.summary}</span>
                  <span className={s.metaVal}>{formatDurationMs(child.durationMs)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </>
    );
  }

  if (activeTab === "tokens") return <GenerationTokensView span={span} />;
  return null;
}

export function SubagentInspectorContent({
  span,
  activeTab,
  setActiveTab,
  parentSpan,
  childSpans,
  onSelectSpan,
  onOpenSubagents,
}: SectionCommonProps) {
  if (activeTab === "overview") {
    return (
      <>
        <div className={s.metaGrid} data-testid="trace-inspector-meta">
          <div className={`${s.metaCell} ${s.metaCellWide}`}>
            <span className={s.metaKey}>层级</span>
            {parentSpan ? (
              <button
                type="button"
                className={s.crumbChip}
                data-testid="trace-parent-crumb"
                title={parentSpan.name}
                onClick={() => onSelectSpan(parentSpan.spanId)}
              >
                <span className={s.crumbChipLabel}>{parentSpan.name}</span>
                <CtrlChevronRightIcon size={12} className={s.crumbChipIcon} aria-hidden="true" />
              </button>
            ) : (
              <span className={s.metaVal}>第 {span.turnIndex} 轮</span>
            )}
          </div>
          <div className={s.metaCell}>
            <span className={s.metaKey}>状态</span>
            <StatusIndicator status={span.status} />
          </div>
          <div className={s.metaCell}>
            <span className={s.metaKey}>子步骤</span>
            <span className={s.metaVal}>{childSpans.length} 步</span>
          </div>
          <div className={`${s.metaCell} ${s.metaCellWide}`}>
            <span className={s.metaKey}>模型</span>
            <span className={s.metaVal} title={span.model ?? undefined}>
              {span.model ?? "—"}
            </span>
          </div>
        </div>

        <div className={s.sectionCard}>
          <SectionHeader title="目标与约束" onJump={() => setActiveTab("task")} />
          <p className={s.noteText}>{span.subagentGoal ?? span.name}</p>
          {span.subagentSummary ? (
            <div className={`${s.quoteBlock} ${s.selectable}`}>{span.subagentSummary}</div>
          ) : null}
          <div className={s.actionRow}>
            <span className={s.sectionMeta}>
              工具 {span.subagentToolCount ?? childSpans.length} 次 · 读 {span.subagentFilesRead?.length ?? 0} · 写{" "}
              {span.subagentFilesWritten?.length ?? 0}
            </span>
            <SubagentConsoleButton onOpenSubagents={onOpenSubagents} />
          </div>
        </div>
      </>
    );
  }

  if (activeTab === "task") {
    return (
      <div className={s.sectionCard}>
        <div className={s.actionRow}>
          <SectionHeader title="子 Agent 任务明细" />
          <SubagentConsoleButton onOpenSubagents={onOpenSubagents} />
        </div>
        <p className={s.noteText}>{span.subagentGoal ?? span.name}</p>
        {span.subagentFilesRead?.length ? (
          <>
            <span className={s.metaKey}>读取文件 ({span.subagentFilesRead.length})</span>
            <pre className={`${s.codeBlock} ${s.selectable}`}>{span.subagentFilesRead.join("\n")}</pre>
          </>
        ) : null}
        {span.subagentFilesWritten?.length ? (
          <>
            <span className={s.metaKey}>写入文件 ({span.subagentFilesWritten.length})</span>
            <pre className={`${s.codeBlock} ${s.selectable}`}>{span.subagentFilesWritten.join("\n")}</pre>
          </>
        ) : null}
      </div>
    );
  }

  if (activeTab === "subtrace") {
    return (
      <div className={s.sectionCard}>
        <SectionHeader title={`子轨迹节点 (${childSpans.length})`} />
        {childSpans.length === 0 ? (
          <p className={s.noteText}>暂无嵌套子轨迹记录。</p>
        ) : (
          <div className={s.subList}>
            {childSpans.map((child) => (
              <button
                key={child.spanId}
                type="button"
                className={s.subListBtn}
                onClick={() => onSelectSpan(child.spanId)}
              >
                <span>
                  [{child.badgeLabel}] {child.summary}
                </span>
                <span className={s.metaVal}>{formatDurationMs(child.durationMs)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (activeTab === "tokens") return <GenerationTokensView span={span} />;
  return null;
}

export function ContextInspectorContent({
  view,
  span,
  activeTab,
  setActiveTab,
  gatewaySessionId,
  selectedContextItemId,
  onSelectContextItem,
  contextTextQuery,
}: {
  view: TraceSessionView;
  span: TraceSpan;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  gatewaySessionId?: string;
  selectedContextItemId: string | null;
  onSelectContextItem: (id: string) => void;
  contextTextQuery: { isLoading: boolean; isError: boolean; error: unknown; data?: { text: string; masked: boolean } };
}) {
  if (activeTab === "overview") {
    return (
      <>
        <div className={s.metaGrid} data-testid="trace-inspector-meta">
          <div className={s.metaCell}>
            <span className={s.metaKey}>类型</span>
            <span className={s.metaVal} title={span.contextSubtype ?? "context_inject"}>
              {({ context_inject: "上下文注入", system_prompt: "系统提示词", compaction: "压缩摘要" } as Record<string, string>)[span.contextSubtype ?? "context_inject"] ?? span.contextSubtype ?? "上下文注入"}
            </span>
          </div>
          <div className={s.metaCell}>
            <span className={s.metaKey}>前缀哈希</span>
            <span className={s.metaVal}>{span.contextHash ? `#${span.contextHash}` : "—"}</span>
          </div>
          <div className={s.metaCell}>
            <span className={s.metaKey}>估算占用</span>
            <span className={s.metaVal}>{formatTokens(span.tokensTotal)} tok</span>
          </div>
          <div className={s.metaCell}>
            <span className={s.metaKey}>工具 / 技能</span>
            <span className={s.metaVal}>
              {span.toolSchemaCount ?? 0} 个工具 · {span.skillCount ?? 0} 个技能
            </span>
          </div>
        </div>
        {span.contextGroups?.length ? (
          <div className={s.sectionCard}>
            <SectionHeader title="上下文分组占用" onJump={() => setActiveTab("groups")} />
            <div className={s.chipRow}>
              {span.contextGroups.map((g) => (
                <span key={g.id} className={s.contextChip}>
                  {g.label} {formatTokens(g.tokens)}
                </span>
              ))}
            </div>
          </div>
        ) : null}
        {span.contextText ? (
          <div className={s.sectionCard}>
            <SectionHeader title="内容预览" onJump={() => setActiveTab("raw")} />
            <pre className={`${s.codeBlock} ${s.selectable}`}>{span.contextText.slice(0, 1200)}</pre>
          </div>
        ) : null}
      </>
    );
  }

  if (activeTab === "groups") {
    return (
      <div className={s.sectionCard}>
        <SectionHeader title="上下文分项清单" />
        {span.contextGroups?.length ? (
          <div className={s.subList}>
            {span.contextGroups.map((group) => (
              <div key={group.id} className={s.sectionCard}>
                <SectionHeader title={group.label} meta={`${formatTokens(group.tokens)} tok`} />
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={s.subListBtn}
                    disabled={!item.hasText || !gatewaySessionId}
                    onClick={() => {
                      onSelectContextItem(item.id);
                      setActiveTab("raw");
                    }}
                  >
                    <span>{contextItemTitle(item)}</span>
                    <span className={s.metaVal}>{formatTokens(item.tokens)}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <p className={s.noteText}>历史对话未记录分组明细。</p>
        )}
      </div>
    );
  }

  if (activeTab === "raw") {
    return (
      <div className={s.sectionCard}>
        <SectionHeader
          title="脱敏原文"
          meta={contextTextQuery.data?.masked ? "已脱敏" : selectedContextItemId ?? undefined}
        />
        {selectedContextItemId && gatewaySessionId ? (
          contextTextQuery.isLoading ? (
            <p className={s.noteText}>正在读取脱敏原文…</p>
          ) : contextTextQuery.isError ? (
            <div className={s.errorBox}>
              读取失败：{contextTextQuery.error instanceof Error ? contextTextQuery.error.message : "未知错误"}
            </div>
          ) : (
            <pre className={`${s.codeBlock} ${s.codeBlockTall} ${s.selectable}`}>
              {contextTextQuery.data?.text ?? ""}
            </pre>
          )
        ) : span.contextText ? (
          <pre className={`${s.codeBlock} ${s.codeBlockTall} ${s.selectable}`}>{span.contextText}</pre>
        ) : (
          <p className={s.noteText}>请先在「分项清单」中选择可查看原文的项目。</p>
        )}
      </div>
    );
  }

  if (activeTab === "cache") {
    return (
      <dl className={s.kvTable}>
        <dt>冻结前缀 Hash</dt>
        <dd>{span.contextHash ? `#${span.contextHash}` : "—"}</dd>
        <dt>会话缓存命中率</dt>
        <dd>{view.kpi.cacheHitPct !== undefined ? `${view.kpi.cacheHitPct}%` : "—"}</dd>
        <dt>累计 Cache Read</dt>
        <dd>{formatTokens(view.kpi.cacheReadTokens)}</dd>
        <dt>累计 Cache Write</dt>
        <dd>{formatTokens(view.kpi.cacheWriteTokens)}</dd>
      </dl>
    );
  }

  return null;
}

export function UserInspectorContent({
  span,
  activeTab,
  setActiveTab,
  turnSpans,
  onSelectSpan,
}: {
  span: TraceSpan;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  turnSpans: readonly TraceSpan[];
  onSelectSpan: (spanId: string) => void;
}) {
  if (activeTab === "overview") {
    return (
      <div className={s.sectionCard}>
        <SectionHeader title="用户输入内容" onJump={() => setActiveTab("input")} />
        <pre className={`${s.codeBlock} ${s.selectable}`}>{span.outputText ?? span.summary}</pre>
      </div>
    );
  }
  if (activeTab === "input") {
    return (
      <div className={s.sectionCard}>
        <SectionHeader title="完整用户输入" />
        <pre className={`${s.codeBlock} ${s.codeBlockTall} ${s.selectable}`}>{span.outputText ?? span.summary}</pre>
      </div>
    );
  }
  if (activeTab === "turn") {
    return (
      <div className={s.sectionCard}>
        <SectionHeader title={`第 ${span.turnIndex} 轮全部节点 (${turnSpans.length})`} />
        <div className={s.subList}>
          {turnSpans.map((item) => (
            <button
              key={item.spanId}
              type="button"
              className={s.subListBtn}
              onClick={() => onSelectSpan(item.spanId)}
            >
              <span>
                [{item.badgeLabel}] {item.summary}
              </span>
              <span className={s.metaVal}>{formatDurationMs(item.durationMs)}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  return null;
}
