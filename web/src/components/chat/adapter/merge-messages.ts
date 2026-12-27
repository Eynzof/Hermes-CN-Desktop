import type {
  HermesMessagePart,
  HermesUIMessage,
} from "@hermes/protocol";
import { foldTurns, mergeByTurn, turnIdOf, type TurnMergeDeps } from "../turn-merge";
import {
  mergeAssistantMessages,
  mergeMessageMetadata,
  mergeParts,
  normalizeContent,
  reasoningFromParts,
  splitSteerInjections,
  textFromParts,
} from "./part-helpers";
import {
  canonicalText,
  comparableText,
  hasSamePersistedId,
  isCorruptedLiveCompletionSupersededByStored,
  isInterruptedLiveSuperset,
  isReplayDuplicateLiveMessage,
  isSameCanonicalMessage,
  isStaleInterruptedLiveMessage,
  isSupersededByStoredTurn,
  looseComparableText,
  mergeMatchedMessage,
  overlayLiveContinuation,
  sameStableMessage,
  toolSnapshotSource,
} from "./canonical-match";

export function expandPersistedSteers(
  stored: HermesUIMessage[],
  live: HermesUIMessage[],
): HermesUIMessage[] {
  if (!live.some((message) => message.parts.some((part) => part.type === "steer"))) return live;
  const storedUsers = stored
    .filter((message) => message.role === "user")
    .map((message) => ({ text: canonicalText(message), createdAt: message.createdAt }));
  const used = new Set<number>();
  // 返回落库那条 user 行的时间：合并结果按 createdAt 排序，拆出来的 user /
  // 后半段 assistant 必须排在前半段之后。
  const persistedAt = (text: string): number | undefined => {
    const comparable = comparableText(normalizeContent(text));
    const index = storedUsers.findIndex((candidate, at) => !used.has(at) && candidate.text === comparable);
    if (index === -1) return undefined;
    used.add(index);
    return storedUsers[index]!.createdAt;
  };

  return live.flatMap((message) => {
    if (message.role !== "assistant" || !message.parts.some((part) => part.type === "steer")) return [message];
    const out: HermesUIMessage[] = [];
    let segment: HermesMessagePart[] = [];
    let segmentIndex = 0;
    let segmentCreatedAt = message.createdAt;
    const pushAssistant = (status: HermesUIMessage["status"]) => {
      if (segment.length === 0) return;
      out.push({
        ...message,
        id: segmentIndex === 0 ? message.id : `${message.id}-after-steer-${segmentIndex}`,
        createdAt: segmentCreatedAt,
        status,
        parts: segment,
      });
      segment = [];
    };
    message.parts.forEach((part, index) => {
      const storedAt = part.type === "steer" ? persistedAt(part.text) : undefined;
      if (part.type !== "steer" || storedAt === undefined) {
        segment.push(part);
        return;
      }
      pushAssistant("complete");
      segmentIndex += 1;
      segmentCreatedAt = Math.max(storedAt, segmentCreatedAt);
      out.push({
        id: `${message.id}-steer-${index}`,
        sessionId: message.sessionId,
        role: "user",
        createdAt: segmentCreatedAt,
        status: "complete",
        parts: [{ type: "text", text: part.text }],
      });
    });
    pushAssistant(message.status);
    return out;
  });
}


// ─── 单一事实源：按回合归一的合并 ─────────────────────────────────────────
//
// 历史（stored）与实时（live）不再逐条做文本猜测，而是先按「回合」归一：
// 一个回合 = 一条 user + 其后直到下一条 user 的所有 assistant/其它消息。
//   1. 回合身份：live user 用 persistedId / historyBoundaryId（提交时记下的
//      历史边界）对上落库的 user 行；老快照没有边界时才退回文本匹配。
//   2. 回合内：toolCallId 是后端唯一键。live 是落库内容的超集（正常流式）
//      时以 live 为准；落库已写完且 live 内容全被覆盖时以落库为准——刷新
//      前后渲染完全一致；resume 后的孤立续写以共同的工具 id 为锚接在落库
//      内容后面。
//   3. 对不上任何回合的 live 回合按时间插入，不会和已有回合各显示一份。

interface MessageTurn {
  user?: HermesUIMessage;
  items: HermesUIMessage[];
}

function splitIntoTurns(messages: HermesUIMessage[]): { turns: MessageTurn[]; userIndexToTurn: Map<number, number> } {
  const turns: MessageTurn[] = [];
  const userIndexToTurn = new Map<number, number>();
  messages.forEach((message, index) => {
    if (message.role === "user") {
      userIndexToTurn.set(index, turns.length);
      turns.push({ user: message, items: [] });
      return;
    }
    if (turns.length === 0) turns.push({ items: [] });
    turns[turns.length - 1]!.items.push(message);
  });
  return { turns, userIndexToTurn };
}

function lastContentPart(message: HermesUIMessage): HermesMessagePart | undefined {
  return message.parts.filter((part) => part.type !== "progress").at(-1);
}

/** 落库的这条 assistant 已经写到最终正文（不是停在工具调用上）。 */
function isFinishedStoredAssistant(message: HermesUIMessage): boolean {
  if (message.role !== "assistant" || message.status === "streaming") return false;
  const reason = message.metadata?.finishReason;
  if (reason === "tool_calls" || reason === "function_call") return false;
  const last = lastContentPart(message);
  return last?.type === "text" && Boolean(comparableText(last.text));
}

/** live 的每个工具和每段正文都已经在落库消息里。 */
function isCoveredByStored(stored: HermesUIMessage, live: HermesUIMessage): boolean {
  const storedTools = new Set(stored.parts.flatMap((part) => (part.type === "tool" ? [part.toolCallId] : [])));
  if (live.parts.some((part) => part.type === "tool" && !storedTools.has(part.toolCallId))) return false;
  const storedText = looseComparableText(canonicalText(stored));
  return live.parts.every((part) => {
    if (part.type !== "text") return true;
    const text = looseComparableText(part.text);
    return !text || storedText.includes(text);
  });
}

function withLiveOutcome(merged: HermesUIMessage, live: HermesUIMessage): HermesUIMessage {
  // 错误只存在于实时流里（不入库）：落库内容胜出时也要保住错误状态。
  return live.status === "error" && merged.status !== "error" ? { ...merged, status: "error" } : merged;
}

/** 合并结果沿用 live 的 id：流式→完成→重新拉取历史，React key 不变、不重挂载。 */
function combineTurnAssistant(
  stored: HermesUIMessage,
  live: HermesUIMessage,
  mode: "first" | "identity" | "orphan" = "first",
): HermesUIMessage | null {
  const storedTurn = stored.metadata?.gatewayTurnId;
  const liveTurn = live.metadata?.gatewayTurnId;
  if (storedTurn && liveTurn && storedTurn !== liveTurn) return null;
  if (sameStableMessage(stored, live) === true) {
    // 同一条消息：落库已写完且 live 已结束时内容以落库为准，否则以 live 为准。
    const preferStored = isFinishedStoredAssistant(stored) && live.status !== "streaming";
    return withLiveOutcome(mergeMatchedMessage(stored, live, preferStored), live);
  }
  if (mode === "identity") {
    if (stored.id === live.id || hasSamePersistedId(stored, live) || isSameCanonicalMessage(stored, live)) {
      return mergeMatchedMessage(stored, live);
    }
    return null;
  }
  return combineTurnAssistantContent(stored, live, mode === "orphan");
}

/** 同一回合内的一条落库 assistant 与一条 live assistant；无法证明是同一内容时返回 null。 */
function combineTurnAssistantContent(stored: HermesUIMessage, live: HermesUIMessage, orphan: boolean): HermesUIMessage | null {
  if (stored.role !== "assistant" || live.role !== "assistant") {
    return isSameCanonicalMessage(stored, live) ? mergeMatchedMessage(stored, live) : null;
  }
  if (stored.id === live.id || hasSamePersistedId(stored, live)) return mergeMatchedMessage(stored, live);
  // 落库已写完，live 的内容全部落库：以落库为准（刷新前后完全一致）。
  // 身份与统计沿用 live（React key 稳定），内容用落库的。
  if (isFinishedStoredAssistant(stored) && live.status !== "streaming" && isCoveredByStored(stored, live)) {
    const persisted = mergeMatchedMessage(stored, live, true);
    const identity = mergeMatchedMessage(stored, live);
    return withLiveOutcome({ ...identity, parts: persisted.parts }, live);
  }
  // 孤立续写没有提问锚点：先按同一内容对齐（与旧行为一致）。
  if (orphan && isSameCanonicalMessage(stored, live)) return mergeMatchedMessage(stored, live);
  // 正常流式：live 拥有完整回合，落库只是它的前缀。
  const snapshot = toolSnapshotSource(stored, live);
  if (snapshot === "live") return live;
  if (snapshot) return mergeMatchedMessage(stored, live, true);
  if (isSameCanonicalMessage(stored, live)) return mergeMatchedMessage(stored, live);
  // resume 后的孤立续写：以共同工具 id 为锚接在落库内容之后。
  // 只有 resume 清空运行时后的孤立续写需要（同一回合内 live 本来就拥有整轮）。
  const overlay = orphan ? overlayLiveContinuation(stored, live) : null;
  if (overlay) return overlay;
  if (orphan && isCoveredByStored(stored, live)) {
    return withLiveOutcome(mergeMatchedMessage(stored, live, true), live);
  }
  return null;
}

/** 已证明属于同一回合的落库消息与 live 消息。 */
function mergeTurnItems(storedItems: HermesUIMessage[], liveItems: HermesUIMessage[]): HermesUIMessage[] {
  if (liveItems.length === 0) return storedItems;
  if (storedItems.length === 0) return liveItems;
  const merged = [...storedItems];
  const consumed = new Set<number>();
  const extras: HermesUIMessage[] = [];
  const firstStored = storedItems.findIndex((item) => item.role === "assistant");
  const firstLive = liveItems.findIndex((item) => item.role === "assistant");
  for (const [liveIndex, live] of liveItems.entries()) {
    // 没有线上回合编号时，只有提问之后的第一条回复能按结构证明是同一条；
    // 其余（后台续发的回复）只按身份/同一内容对齐。
    let placed = false;
    for (let index = merged.length - 1; index >= 0; index -= 1) {
      if (consumed.has(index)) continue;
      const candidate = merged[index]!;
      if (candidate.role !== live.role) continue;
      const structural = liveIndex === firstLive && index === firstStored;
      const combined = combineTurnAssistant(candidate, live, structural ? "first" : "identity");
      if (!combined) continue;
      merged[index] = combined;
      consumed.add(index);
      placed = true;
      break;
    }
    if (placed) continue;
    if (isStaleInterruptedLiveMessage(live, storedItems)) continue;
    if (isReplayDuplicateLiveMessage(live, storedItems, (saved) => {
      const savedTurn = saved.metadata?.gatewayTurnId;
      const activeTurn = live.metadata?.gatewayTurnId;
      return !(savedTurn && activeTurn && savedTurn !== activeTurn);
    })) continue;
    if (isSupersededByStoredTurn(live, storedItems)) continue;
    extras.push(live);
  }
  return [...merged, ...extras];
}

function turnMessages(turn: MessageTurn): HermesUIMessage[] {
  return turn.user ? [turn.user, ...turn.items] : turn.items;
}

function turnCreatedAt(turn: MessageTurn): number {
  return (turn.user ?? turn.items[0])?.createdAt ?? 0;
}

/**
 * 线上提问 → 历史提问的对应关系，键和值都是各自数组里的下标。
 * 找不到对应历史行的线上提问不在结果里。
 */
function matchLivePromptsToStored(stored: HermesUIMessage[], live: HermesUIMessage[]): Map<number, number> {
  const matches = new Map<number, number>();
  const prompts = [...live.entries()].filter(([, message]) => message.role === "user");
  // 提交时可见的最后一条历史：null 表示当时没有历史（-1），找不到也是 -1。
  const boundaryIndexOf = (boundaryId: unknown) =>
    boundaryId === null ? -1 : stored.findIndex((message) => message.id === boundaryId);
  const findStoredPrompt = (prompt: HermesUIMessage, accepts: (storedIndex: number) => boolean) =>
    stored.findIndex((message, storedIndex) =>
      message.role === "user" && accepts(storedIndex) && isSameCanonicalMessage(message, prompt));

  // 旧快照没有提交边界：从后往前按文本对齐，但不越过后一条提问的已知边界，
  // 因为第一条提问可能早于历史首次加载。
  let beforeStoredIndex = stored.length;
  for (const [index, prompt] of [...prompts].reverse()) {
    const boundaryId = prompt.metadata?.historyBoundaryId;
    if (boundaryId !== undefined) {
      beforeStoredIndex = Math.min(beforeStoredIndex, boundaryIndexOf(boundaryId) + 1);
      continue;
    }
    for (let storedIndex = beforeStoredIndex - 1; storedIndex >= 0; storedIndex--) {
      const candidate = stored[storedIndex]!;
      if (candidate.role !== "user" || !isSameCanonicalMessage(candidate, prompt)) continue;
      matches.set(index, storedIndex);
      beforeStoredIndex = storedIndex;
      break;
    }
  }

  // 有边界的提问从前往后对齐：几条排队或重复的提问可能共用同一个过时边界，
  // 要各自占用不同的历史行，只落库了一部分时也一样。
  let afterStoredIndex = -1;
  for (const [index, prompt] of prompts) {
    const boundaryId = prompt.metadata?.historyBoundaryId;
    if (boundaryId === undefined) {
      // 后一条提问的边界可能比这一条还旧（新对话里立刻得到回复），
      // 上一步就找不到它，这里再往后找一次。
      if (!matches.has(index)) {
        const claimed = new Set(matches.values());
        const found = findStoredPrompt(prompt, (at) => at > afterStoredIndex && !claimed.has(at));
        if (found >= 0) matches.set(index, found);
      }
      afterStoredIndex = matches.get(index) ?? afterStoredIndex;
      continue;
    }
    const boundaryIndex = boundaryIndexOf(boundaryId);
    // 历史不完整、缺了边界那一行时，文本相同也证明不了是同一条。
    if (boundaryId !== null && boundaryIndex < 0) continue;
    const found = findStoredPrompt(prompt, (at) => at > Math.max(afterStoredIndex, boundaryIndex));
    if (found < 0) continue;
    matches.set(index, found);
    afterStoredIndex = found;
  }

  // persistedId 是最强的身份：live user 已经知道自己落库的行。
  for (const [index, prompt] of prompts) {
    if (matches.has(index)) continue;
    const found = stored.findIndex((message) => message.role === "user" && hasSamePersistedId(message, prompt));
    if (found >= 0) matches.set(index, found);
  }
  return matches;
}

const TURN_MERGE_DEPS: TurnMergeDeps = {
  mergeWithoutIds: (stored, live) => mergeWithoutTurnIds(stored, live),
  mergePrompt: (stored, live) => mergeMatchedMessage(stored, live),
  samePrompt: (stored, live) => isSameCanonicalMessage(stored, live),
  mergeMetadata: mergeMessageMetadata,
  mergeAssistant: mergeAssistantMessages,
};

/**
 * 历史 + 实时 → 时间线。内核给了回合编号就只按编号合并（turn-merge.ts）；
 * 两边都没有编号（旧内核、别的平台写的会话）才按内容对齐。
 */
export function mergeHermesUIMessages(
  rawStored: HermesUIMessage[],
  rawLive: HermesUIMessage[],
): HermesUIMessage[] {
  if (rawLive.length === 0) return rawStored;
  if (rawStored.some(turnIdOf) || rawLive.some(turnIdOf)) return mergeByTurn(rawStored, rawLive, TURN_MERGE_DEPS);
  return mergeWithoutTurnIds(rawStored, rawLive);
}

function mergeWithoutTurnIds(
  rawStored: HermesUIMessage[],
  rawLive: HermesUIMessage[],
): HermesUIMessage[] {
  if (rawLive.length === 0) return rawStored;
  if (rawStored.length === 0) return rawLive;
  const stored = rawStored;
  const live = expandPersistedSteers(rawStored, rawLive);

  const storedTurnByLiveTurn = matchLivePromptsToStored(stored, live);
  const storedSplit = splitIntoTurns(stored);
  const liveSplit = splitIntoTurns(live);
  const turns = storedSplit.turns.map((turn) => ({ ...turn, items: [...turn.items] }));
  const looseLive: HermesUIMessage[] = [];
  const newTurns: MessageTurn[] = [];
  let claimedHead = false;

  liveSplit.turns.forEach((liveTurn, liveTurnIndex) => {
    if (!liveTurn.user) {
      // 没有 user 的 live 消息：resume 清空运行时后的续写，或后台补发的回复。
      // 它属于历史里最后一个回合（若能证明），否则逐条处理。
      if (liveTurnIndex === 0 && turns.length > 0) {
        const last = turns[turns.length - 1]!;
        const lastAssistant = last.items.map((item) => item.role).lastIndexOf("assistant");
        const remaining: HermesUIMessage[] = [];
        for (const item of liveTurn.items) {
          const target = lastAssistant === -1 ? undefined : last.items[lastAssistant];
          const combined = target && item.metadata?.persistedId === undefined ? combineTurnAssistant(target, item, "orphan") : null;
          if (combined) last.items[lastAssistant] = combined;
          else remaining.push(item);
        }
        looseLive.push(...remaining);
      } else {
        looseLive.push(...liveTurn.items);
      }
      return;
    }
    const liveUserIndex = live.indexOf(liveTurn.user);
    const storedUserIndex = storedTurnByLiveTurn.get(liveUserIndex);
    const storedTurnIndex = storedUserIndex === undefined ? undefined : storedSplit.userIndexToTurn.get(storedUserIndex);
    if (storedTurnIndex === undefined) {
      // 历史只拉到了这一轮的回复、还没有对应的 user 行（或 user 行尚未落库）：
      // 回复能证明是同一条时，live user 补位成这一轮的 user。
      const head = turns[0];
      if (head && !head.user && !claimedHead && liveTurn.items.some((item) =>
        head.items.some((candidate) => candidate.role === item.role && combineTurnAssistant(candidate, item)))) {
        claimedHead = true;
        head.user = liveTurn.user;
        head.items = mergeTurnItems(head.items, liveTurn.items);
        return;
      }
      newTurns.push(liveTurn);
      return;
    }
    const target = turns[storedTurnIndex]!;
    target.user = mergeMatchedMessage(target.user!, liveTurn.user);
    target.items = mergeTurnItems(target.items, liveTurn.items);
  });

  // 无回合归属的 live 消息：先按身份（id / persistedId / 同一内容）找落库行，
  // 找不到再丢掉已落库的重放/中断残片，剩下的才是真正的新消息。
  const allStoredItems = () => turns.flatMap((turn) => turn.items);
  for (const item of looseLive) {
    let placed = false;
    for (const turn of turns) {
      const index = turn.items.findIndex((candidate) =>
        candidate.id === item.id || hasSamePersistedId(candidate, item) || isSameCanonicalMessage(candidate, item));
      if (index === -1) continue;
      const candidate = turn.items[index]!;
      const snapshot = toolSnapshotSource(candidate, item);
      turn.items[index] = snapshot === "live" ? item : mergeMatchedMessage(candidate, item, snapshot === "stored");
      placed = true;
      break;
    }
    if (placed) continue;
    const storedItems = allStoredItems();
    if (isStaleInterruptedLiveMessage(item, storedItems)) continue;
    if (isReplayDuplicateLiveMessage(item, storedItems, (_saved, savedIndex) => {
      // 没有回合归属时只认最后一个回合（不跨回合吞掉新回复）。
      const lastTurnItems = turns.at(-1)?.items ?? [];
      return savedIndex >= storedItems.length - lastTurnItems.length;
    })) continue;
    if (isSupersededByStoredTurn(item, turns.at(-1)?.items ?? [])) continue;
    newTurns.push({ items: [item] });
  }

  // 新回合按时间插入（同一时刻 user 在前），历史回合保持原有顺序。
  const ordered: MessageTurn[] = [...turns];
  for (const turn of newTurns) {
    const at = turnCreatedAt(turn);
    let insertAt = ordered.length;
    while (insertAt > 0 && turnCreatedAt(ordered[insertAt - 1]!) > at) insertAt -= 1;
    ordered.splice(insertAt, 0, turn);
  }
  return ordered.flatMap(turnMessages);
}

