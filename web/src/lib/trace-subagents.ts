import type { CliDelegationEntry } from "@/stores/cli-delegations";
import { buildSubagentTree, type SubagentNode, type SubagentProgress } from "@/stores/subagents";
import { compactLine, findLastItem, normalizeEpochMs, type TraceSpan, type TraceSpanStatus } from "./trace-types";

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
    const childStepsCount = node.stream.length + node.children.length;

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
      subagentStream: node.stream,
    });

    const streamCount = node.stream.length;
    const stepSliceMs = streamCount > 0 ? Math.max(80, Math.round(durationMs / streamCount)) : 0;
    node.stream.forEach((entry, sIdx) => {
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
      name: `${cli.agent}: ${compactLine(cli.promptExcerpt, 48)}`,
      badgeLabel: "子调用",
      summary: `${cli.agent} · ${compactLine(cli.promptExcerpt, 60)}`,
      status: cli.status === "completed" ? "ok" : cli.status === "failed" ? "error" : "running",
      startedAtMs,
      endedAtMs: Math.max(startedAtMs, endedAtMs),
      durationMs: Math.max(0, endedAtMs - startedAtMs),
      timingEstimated: cli.completedAt == null,
      subagentId: cli.id,
      subagentGoal: cli.promptExcerpt,
      subagentSummary: cli.outputTail || undefined,
    });
  }
}
