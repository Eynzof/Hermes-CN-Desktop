import type { HermesMessageMetadata, HermesUIMessage } from "@hermes/protocol";
import { stableTextHash, type UiTurnStats } from "@/lib/ui-store";
import { IDENTITY_KEYS, turnIdOf } from "../turn-merge";
import {
  imagesFromParts,
  mergeMessageMetadata,
  normalizeContent,
  reasoningFromParts,
  textFromParts,
  type HermesToolPart,
} from "./part-helpers";

function displayUnknown(value: unknown): string | undefined {
  if (typeof value === "string") return normalizeContent(value);
  if (value === undefined || value === null) return undefined;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function statsHashFromMessage(message: HermesUIMessage): string | undefined {
  const toolText = message.parts
    .filter((part): part is HermesToolPart => part.type === "tool")
    .map((tool) => `${tool.name}\n${displayUnknown(tool.output) ?? ""}`)
    .join("\n");
  return stableTextHash([
    textFromParts(message.parts),
    reasoningFromParts(message.parts),
    imagesFromParts(message.parts)
      ?.map((image) => [image.url, image.name, image.alt].filter(Boolean).join(" "))
      .join("\n"),
    toolText,
  ].filter(Boolean).join("\n"));
}

function metadataFromTurnStats(stat: UiTurnStats): HermesMessageMetadata | undefined {
  const metadata: HermesMessageMetadata = { ...(stat.metadata ?? {}) };
  // 统计只补用量和耗时，不能改写这条消息属于哪个回合。
  for (const key of IDENTITY_KEYS) delete metadata[key];
  const usage: NonNullable<HermesMessageMetadata["usage"]> = {};
  const timing: NonNullable<HermesMessageMetadata["timing"]> = {};

  if (typeof stat.tokensInput === "number") usage.tokensInput = stat.tokensInput;
  if (typeof stat.tokensOutput === "number") usage.tokensOutput = stat.tokensOutput;
  if (typeof stat.tokensTotal === "number") usage.tokensTotal = stat.tokensTotal;
  if (typeof stat.cacheRead === "number") usage.cacheRead = stat.cacheRead;
  if (typeof stat.cacheWrite === "number") usage.cacheWrite = stat.cacheWrite;
  const reasoning = stat.reasoningTokens ?? (stat.metadata as { turnUsage?: { reasoning?: unknown } } | undefined)?.turnUsage?.reasoning;
  if (typeof reasoning === "number") usage.reasoningTokens = reasoning;
  if (typeof stat.apiCalls === "number") usage.apiCalls = stat.apiCalls;
  if (typeof stat.contextUsed === "number") usage.contextUsed = stat.contextUsed;
  if (typeof stat.contextMax === "number") usage.contextMax = stat.contextMax;

  if (typeof stat.startedAt === "number") timing.startedAt = stat.startedAt;
  if (typeof stat.firstTokenAt === "number") timing.firstTokenAt = stat.firstTokenAt;
  if (typeof stat.completedAt === "number") timing.completedAt = stat.completedAt;
  if (typeof stat.ttftMs === "number") timing.ttftMs = stat.ttftMs;
  if (typeof stat.durationMs === "number") timing.durationMs = stat.durationMs;

  if (Object.keys(usage).length > 0) {
    metadata.usage = { ...metadata.usage, ...usage };
  }
  if (Object.keys(timing).length > 0) {
    metadata.timing = { ...metadata.timing, ...timing };
  }
  if (!metadata.model && stat.model) metadata.model = stat.model;
  if (!metadata.finishReason && stat.finishReason) metadata.finishReason = stat.finishReason;
  if (metadata.costUsd === undefined && typeof stat.costUsd === "number") metadata.costUsd = stat.costUsd;
  if (!metadata.costStatus && stat.costStatus) metadata.costStatus = stat.costStatus;

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

const turnStatsAttachCache = new WeakMap<HermesUIMessage[], WeakMap<UiTurnStats[], HermesUIMessage[]>>();

export function attachTurnStatsMetadata(
  messages: HermesUIMessage[],
  stats: UiTurnStats[],
): HermesUIMessage[] {
  if (stats.length === 0) return messages;

  let byStats = turnStatsAttachCache.get(messages);
  const cached = byStats?.get(stats);
  if (cached) return cached;

  // O(N + S) 索引匹配：按 gatewayTurnId -> contentHash -> turnIndex 三级索引，
  // 保持完全一致的优先级语义，同时避免 O(N * S) 嵌套 findIndex 与无谓的 JSON.stringify 哈希。
  const used = new Set<number>();
  const statByMessage = new Map<number, number>();
  const statTurn = (stat: UiTurnStats) => stat.metadata?.gatewayTurnId;

  const byTurnId = new Map<string, number[]>();
  const byContentHash = new Map<string, number[]>();
  const byTurnIndex = new Map<number, number[]>();
  let totalHashCandidates = 0;

  stats.forEach((stat, index) => {
    const turn = statTurn(stat);
    if (turn) {
      const list = byTurnId.get(turn);
      if (list) list.push(index);
      else byTurnId.set(turn, [index]);
    }
    if (stat.contentHash) {
      totalHashCandidates += 1;
      const list = byContentHash.get(stat.contentHash);
      if (list) list.push(index);
      else byContentHash.set(stat.contentHash, [index]);
    }
    if (!turn && typeof stat.turnIndex === "number") {
      const list = byTurnIndex.get(stat.turnIndex);
      if (list) list.push(index);
      else byTurnIndex.set(stat.turnIndex, [index]);
    }
  });

  // Pass 1: 有回合编号就只按编号对。
  messages.forEach((message, messageIndex) => {
    const turn = turnIdOf(message);
    if (message.role !== "assistant" || !turn) return;
    const candidates = byTurnId.get(turn);
    if (!candidates) return;
    const statIndex = candidates.find((index) => !used.has(index));
    if (statIndex === undefined) return;
    used.add(statIndex);
    statByMessage.set(messageIndex, statIndex);
  });

  // Pass 2: 仅当仍有未消耗的 contentHash 候选时才计算 statsHashFromMessage。
  if (totalHashCandidates > 0 && used.size < stats.length) {
    messages.forEach((message, messageIndex) => {
      if (message.role !== "assistant" || statByMessage.has(messageIndex)) return;
      const hash = statsHashFromMessage(message);
      if (!hash) return;
      const candidates = byContentHash.get(hash);
      if (!candidates) return;
      const msgTurn = turnIdOf(message);
      const statIndex = candidates.find(
        (index) => !used.has(index) && !(msgTurn && statTurn(stats[index]!)),
      );
      if (statIndex !== undefined) {
        used.add(statIndex);
        statByMessage.set(messageIndex, statIndex);
      }
    });
  }

  // Pass 3: turnIndex 兜底按"回合"计数，落在连续 assistant 段的最后一条。
  if (byTurnIndex.size > 0 && used.size < stats.length) {
    let turnOrdinal = 0;
    messages.forEach((message, messageIndex) => {
      if (message.role !== "assistant") return;
      if (messages[messageIndex - 1]?.role !== "assistant") turnOrdinal += 1;
      const endsTurn = messages[messageIndex + 1]?.role !== "assistant";
      if (!endsTurn || statByMessage.has(messageIndex) || turnIdOf(message)) return;
      const candidates = byTurnIndex.get(turnOrdinal);
      if (!candidates) return;
      const statIndex = candidates.find((index) => !used.has(index));
      if (statIndex !== undefined) {
        used.add(statIndex);
        statByMessage.set(messageIndex, statIndex);
      }
    });
  }

  const result = statByMessage.size === 0
    ? messages
    : messages.map((message, messageIndex) => {
        const statIndex = statByMessage.get(messageIndex);
        if (statIndex === undefined) return message;
        const metadata = metadataFromTurnStats(stats[statIndex]!);
        if (!metadata) return message;
        return {
          ...message,
          metadata: mergeMessageMetadata(message.metadata, metadata),
        };
      });

  if (!byStats) {
    byStats = new WeakMap();
    turnStatsAttachCache.set(messages, byStats);
  }
  byStats.set(stats, result);
  return result;
}
