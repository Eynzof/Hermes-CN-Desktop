import { CLI_AGENT_LABELS } from "@/lib/cli-delegation";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import {
  buildSubagentTree,
  type SubagentNode,
  type SubagentProgress,
  type SubagentStreamEntry,
} from "@/stores/subagents";
import { compactLine, findLastItem, normalizeEpochMs, type TraceSpan, type TraceSpanStatus } from "./trace-types";

const SPINNER_WAIT_VERBS = new Set([
  "pondering",
  "contemplating",
  "musing",
  "cogitating",
  "ruminating",
  "deliberating",
  "mulling",
  "reflecting",
  "processing",
  "reasoning",
  "analyzing",
  "computing",
  "synthesizing",
  "formulating",
  "brainstorming",
  "thinking",
  "waiting",
  "working",
  "forging",
  "marching",
  "sizing the field",
  "holding the line",
  "hammering plans",
  "tempering steel",
  "plotting impact",
  "raising the shield",
  "decrypting",
  "jacking in",
  "plotting",
  "finding traction",
  "measuring the grade",
  "resetting the boulder",
  "counting the ascent",
  "testing leverage",
  "setting the shoulder",
  "pushing uphill",
  "enduring the loop",
  "思考中",
  "分析中",
  "推理中",
  "沉思中",
  "计算中",
  "处理中",
  "构思中",
  "琢磨中",
  "头脑风暴中",
  "深思中",
  "反思中",
  "斟酌中",
  "综合分析中",
]);

/**
 * Filter decorative CLI spinner / kaomoji waiting lines (e.g. `ಠ_ಠ brainstorming...`,
 * `°□°) contemplating...`, `deliberating...`) out of subagent trace generation spans
 * while keeping real tool calls, summaries, errors, and substantive prose progress.
 */
export function isSubagentSpinnerNoise(
  entry: Pick<SubagentStreamEntry, "kind" | "text" | "isError">,
): boolean {
  if (entry.kind === "tool" || entry.kind === "summary" || entry.isError) return false;
  const trimmed = entry.text.replace(/\s+/g, " ").trim();
  if (!trimmed) return true;
  const withoutEllipsis = trimmed.replace(/(?:\.{2,}|…)+\s*$/u, "").trim();
  if (!withoutEllipsis) return true;

  const lower = withoutEllipsis.toLowerCase();
  if (SPINNER_WAIT_VERBS.has(lower)) return true;

  for (const verb of SPINNER_WAIT_VERBS) {
    if (!lower.endsWith(verb)) continue;
    const prefix = withoutEllipsis.slice(0, withoutEllipsis.length - verb.length);
    if (prefix.length === 0) return true;
    if (!/\s$/u.test(prefix)) continue;
    const trimmedPrefix = prefix.trim();
    if (
      trimmedPrefix.length <= 24 &&
      !/[A-Za-z]{2,}/.test(trimmedPrefix) &&
      !/[\u4E00-\u9FFF]{2,}/.test(trimmedPrefix)
    ) {
      return true;
    }
  }

  return false;
}

function mapSubagentStatus(status: SubagentProgress["status"]): TraceSpanStatus {
  if (status === "completed") return "ok";
  if (status === "failed") return "error";
  if (status === "interrupted") return "interrupted";
  return "running";
}

export function mountSubagents(
  sessionId: string,
  spans: TraceSpan[],
  subagents: readonly SubagentProgress[],
  cliDelegations: readonly CliDelegationEntry[],
  now: number,
): void {
  const tree = buildSubagentTree(subagents);
  const delegateTools = spans.filter((s) => s.kind === "tool" && s.toolName === "delegate_task");

  const findHost = (node: SubagentNode): { parent: TraceSpan | null; turnIndex: number; traceId: string } => {
    const synthMatch = node.id.match(/^delegate-tool:([^:]+):/);
    if (synthMatch) {
      const hit = delegateTools.find((t) => t.toolCallId === synthMatch[1]);
      if (hit) return { parent: hit, turnIndex: hit.turnIndex, traceId: hit.traceId };
    }
    const goalLower = node.goal.toLowerCase();
    const goalHit = delegateTools.find((t) => {
      const raw = t.toolArgsRaw?.toLowerCase() ?? "";
      return goalLower.length >= 4 && raw.includes(goalLower.slice(0, Math.min(20, goalLower.length)));
    });
    if (goalHit) return { parent: goalHit, turnIndex: goalHit.turnIndex, traceId: goalHit.traceId };
    const timeHit = delegateTools.find(
      (t) => node.startedAt >= t.startedAtMs - 10_000 && node.startedAt <= t.endedAtMs + 10_000,
    );
    if (timeHit) return { parent: timeHit, turnIndex: timeHit.turnIndex, traceId: timeHit.traceId };
    const turnSpans = spans.filter((s) => s.turnIndex > 0);
    const nearest = findLastItem(turnSpans, (s) => s.startedAtMs <= node.startedAt) ?? turnSpans.at(-1);
    return { parent: null, turnIndex: nearest?.turnIndex ?? 1, traceId: nearest?.traceId ?? "turn-1" };
  };

  const insertAfterParent = (parentId: string | null, newSpans: TraceSpan[]) => {
    if (!newSpans.length) return;
    if (!parentId) {
      spans.push(...newSpans);
      return;
    }
    const idx = spans.findIndex((s) => s.spanId === parentId);
    if (idx === -1) {
      spans.push(...newSpans);
      return;
    }
    let insertAt = idx + 1;
    const parentDepth = spans[idx]!.depth;
    while (insertAt < spans.length && spans[insertAt]!.depth > parentDepth) {
      insertAt += 1;
    }
    spans.splice(insertAt, 0, ...newSpans);
  };

  const buildNodeSpans = (
    node: SubagentNode,
    parentSpanId: string | null,
    parentSpan: TraceSpan | null,
    turnIndex: number,
    traceId: string,
    depth: number,
  ): TraceSpan[] => {
    const out: TraceSpan[] = [];
    const rawStartedAtMs = normalizeEpochMs(node.startedAt, now);
    const exactDur =
      node.durationSeconds !== undefined ? Math.round(node.durationSeconds * 1000) : undefined;
    const rawEndedAtMs =
      exactDur !== undefined
        ? rawStartedAtMs + exactDur
        : Math.max(rawStartedAtMs, normalizeEpochMs(node.updatedAt, now));
    const durationMs = Math.max(0, rawEndedAtMs - rawStartedAtMs);
    // Anchor mounted subagent inside parent delegate_task window if replayed/clock-skewed
    const parentSkewed =
      parentSpan !== null &&
      (rawStartedAtMs < parentSpan.startedAtMs - 30_000 || rawStartedAtMs > parentSpan.endedAtMs + 30_000);
    const startedAtMs = parentSkewed ? parentSpan!.startedAtMs : rawStartedAtMs;
    const endedAtMs = startedAtMs + durationMs;
    const spanId = `span-subagent-${node.id}`;
    const visibleStream = node.stream.filter((entry) => !isSubagentSpinnerNoise(entry));
    const childStepsCount = visibleStream.length + node.children.length;

    out.push({
      spanId,
      traceId,
      parentSpanId,
      sessionId,
      turnIndex,
      stepIndex: 0,
      depth,
      kind: "subagent",
      lane: "subagent",
      name: node.goal,
      badgeLabel: "子调用",
      summary: childStepsCount > 0 ? `${node.goal} · ${childStepsCount} 子步` : node.goal,
      status: mapSubagentStatus(node.status),
      startedAtMs,
      endedAtMs,
      durationMs,
      timingEstimated: exactDur === undefined && node.updatedAt <= node.startedAt,
      model: node.model,
      tokensInput: node.inputTokens,
      tokensOutput: node.outputTokens,
      tokensTotal:
        node.inputTokens !== undefined || node.outputTokens !== undefined
          ? (node.inputTokens ?? 0) + (node.outputTokens ?? 0)
          : undefined,
      costUsd: node.costUsd,
      subagentId: node.id,
      subagentGoal: node.goal,
      subagentToolCount: node.toolCount,
      subagentFilesRead: node.filesRead,
      subagentFilesWritten: node.filesWritten,
      subagentSummary: node.summary,
      subagentChildSpanCount: childStepsCount,
      subagentStream: visibleStream,
    });

    const streamCount = visibleStream.length;
    const stepSliceMs = streamCount > 0 ? Math.max(80, Math.round(durationMs / streamCount)) : 0;
    visibleStream.forEach((entry, sIdx) => {
      const entryStart =
        streamCount > 1 && entry.at >= startedAtMs && entry.at <= endedAtMs
          ? entry.at
          : startedAtMs + sIdx * stepSliceMs;
      const entryEnd = Math.min(endedAtMs, entryStart + Math.max(80, stepSliceMs));
      const isTool = entry.kind === "tool";
      const toolNameMatch = isTool ? entry.text.match(/^([^(]+)/)?.[1]?.trim() : undefined;
      out.push({
        spanId: `${spanId}-step-${sIdx}`,
        traceId,
        parentSpanId: spanId,
        sessionId,
        turnIndex,
        stepIndex: sIdx + 1,
        depth: depth + 1,
        kind: isTool ? "tool" : "generation",
        lane: isTool ? "tool" : "model",
        name: isTool ? (toolNameMatch || "tool") : entry.kind === "summary" ? "汇总" : "子推理",
        badgeLabel: isTool ? "工具" : "助手",
        summary: entry.text,
        status: entry.isError ? "error" : "ok",
        startedAtMs: entryStart,
        endedAtMs: Math.max(entryStart, entryEnd),
        durationMs: Math.max(0, entryEnd - entryStart),
        timingEstimated: true,
        toolName: isTool ? (toolNameMatch || "tool") : undefined,
        toolOutput: isTool ? entry.text : undefined,
        outputText: !isTool ? entry.text : undefined,
        subagentId: node.id,
      });
    });

    const parentSubSpan = out[0]!;
    for (const child of node.children) {
      out.push(...buildNodeSpans(child, spanId, parentSubSpan, turnIndex, traceId, depth + 1));
    }
    return out;
  };

  for (const root of tree) {
    const host = findHost(root);
    const built = buildNodeSpans(
      root,
      host.parent?.spanId ?? null,
      host.parent,
      host.turnIndex,
      host.traceId,
      host.parent ? host.parent.depth + 1 : 0,
    );
    insertAfterParent(host.parent?.spanId ?? null, built);
  }

  for (const cli of cliDelegations) {
    const turnSpans = spans.filter((s) => s.turnIndex > 0);
    const nearest = findLastItem(turnSpans, (s) => s.startedAtMs <= cli.startedAt) ?? turnSpans.at(-1);
    const startedAtMs = normalizeEpochMs(cli.startedAt, now);
    const endedAtMs = normalizeEpochMs(cli.completedAt ?? now, startedAtMs);
    const label = CLI_AGENT_LABELS[cli.agent] ?? cli.agent;
    const promptShort = compactLine(cli.promptExcerpt, 48);
    const promptMedium = compactLine(cli.promptExcerpt, 60);
    const cliStatus: TraceSpanStatus =
      cli.status === "completed" || cli.status === "detached"
        ? "ok"
        : cli.status === "failed" || cli.status === "lost"
          ? "error"
          : cli.status === "killed"
            ? "interrupted"
            : "running";
    const model =
      cli.result?.model ??
      (typeof cli.flags?.model === "string" && cli.flags.model ? cli.flags.model : undefined);
    const tokensTotal =
      cli.result?.totalTokens ??
      (cli.result?.inputTokens !== undefined || cli.result?.outputTokens !== undefined
        ? (cli.result.inputTokens ?? 0) + (cli.result.outputTokens ?? 0)
        : undefined);
    spans.push({
      spanId: `span-cli-${cli.id}`,
      traceId: nearest?.traceId ?? "turn-1",
      parentSpanId: null,
      sessionId,
      turnIndex: nearest?.turnIndex ?? 1,
      stepIndex: 0,
      depth: 0,
      kind: "subagent",
      lane: "subagent",
      name: promptShort ? `${label}: ${promptShort}` : label,
      badgeLabel: "子调用",
      summary: promptMedium ? `${label} · ${promptMedium}` : label,
      status: cliStatus,
      startedAtMs,
      endedAtMs: Math.max(startedAtMs, endedAtMs),
      durationMs: Math.max(0, endedAtMs - startedAtMs),
      timingEstimated: cli.completedAt == null,
      model,
      tokensInput: cli.result?.inputTokens,
      tokensOutput: cli.result?.outputTokens,
      tokensTotal,
      toolError: cli.errorText,
      subagentId: cli.id,
      subagentGoal: cli.promptExcerpt,
      subagentSummary: cli.errorText || cli.outputTail || undefined,
    });
  }
}
