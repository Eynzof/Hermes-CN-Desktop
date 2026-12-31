import type { HermesMessageMetadata, HermesMessagePart, HermesUIMessage } from "@hermes/protocol";

/**
 * 按回合编号合并历史（stored）和实时（live）。
 *
 * 内核给每个回合一个 turn_id，实时事件和落库的行都带它。这里只认这个编号：
 *   - 一个回合只有一条助手消息，中途补充的话是它里面的 steer part；
 *   - 顺序就是数据库的顺序，不看时间；历史里还没有的回合排在它后面那个已知回合之前，
 *     没有后续就排在最后；
 *   - 回合结束后内容以历史为准，和刷新页面后看到的一样；还在进行时以实时为准，
 *     实时那份缺了开头（重连、刷新）就用历史的前半截接上实时的后半截。
 * 正文、工具名、时间一律不参与判断。没有编号的旧内核走 message-adapter 里原来的合并。
 */

type ToolPart = Extract<HermesMessagePart, { type: "tool" }>;

export interface TurnMergeDeps {
  /** 没有编号的消息之间的合并（旧逻辑）。 */
  mergeWithoutIds: (stored: HermesUIMessage[], live: HermesUIMessage[]) => HermesUIMessage[];
  /** 同一条提问的历史行和实时行合成一条。 */
  mergePrompt: (stored: HermesUIMessage, live: HermesUIMessage) => HermesUIMessage;
  /** 两条提问内容是否相同；只用来认领旧内核还没编号的那一回合。 */
  samePrompt: (stored: HermesUIMessage, live: HermesUIMessage) => boolean;
  mergeMetadata: (
    base: HermesMessageMetadata | undefined,
    override: HermesMessageMetadata | undefined,
    forced?: Partial<HermesMessageMetadata>,
  ) => HermesMessageMetadata | undefined;
  mergeAssistant: (current: HermesUIMessage, incoming: HermesUIMessage) => HermesUIMessage;
}

/** 只描述“这条消息是谁”的字段。统计之类的旁路数据永远不能改写它们。 */
export const IDENTITY_KEYS = [
  "gatewayTurnId",
  "messageId",
  "persistedId",
  "persistedRowIds",
  "clientMessageId",
  "turnOpen",
  "joinedMidway",
  "displayKind",
  "historyBoundaryId",
  "promptQueued",
] as const;

export function turnIdOf(message: HermesUIMessage | undefined): string | undefined {
  return message?.metadata?.gatewayTurnId;
}

const isTool = (part: HermesMessagePart): part is ToolPart => part.type === "tool";
const comparable = (text: string) => text.replace(/\s+/g, "");
const textOf = (message: HermesUIMessage) =>
  message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

const isVisibleAssistantPart = (part: HermesMessagePart): boolean =>
  part.type === "tool" ||
  part.type === "image" ||
  part.type === "moa_reference" ||
  (part.type === "text" && Boolean(part.text.trim()));

const hasAssistantContent = (parts: readonly HermesMessagePart[]): boolean =>
  parts.some(isVisibleAssistantPart);

const isSystemTriggerUser = (message: HermesUIMessage): boolean => {
  const kind = message.metadata?.displayKind;
  return kind === "process_complete" || kind === "async_delegation_complete";
};

const isSameUserText = (message: HermesUIMessage | undefined, text: string): boolean => {
  if (!message || message.role !== "user") return false;
  const left = comparable(textOf(message));
  const right = comparable(text);
  return Boolean(left && right && left === right);
};

const sameUserPrompt = (prev: HermesUIMessage | undefined, next: HermesUIMessage): boolean => {
  if (!prev || prev.role !== "user" || next.role !== "user") return false;
  const prevImages = prev.parts.filter((part) => part.type === "image").length;
  const nextImages = next.parts.filter((part) => part.type === "image").length;
  if (prevImages !== nextImages) return false;
  return isSameUserText(prev, textOf(next));
};

/**
 * 清理助手消息开头的前置 steer 块：
 * 1. 前面没有任何助手正文/工具调用时，steer 本质是回复前的普通用户提问，归位为独立 user 气泡；
 * 2. 若与紧邻的前一条独立 user 气泡同文本，直接去重，严禁重复渲染。
 */
export function sanitizeSteerMessages(
  messages: HermesUIMessage[],
  options: { preserveMidway?: boolean } = {},
): HermesUIMessage[] {
  if (!messages.some((message) => message.role === "assistant" && message.parts.some((part) => part.type === "steer"))) {
    return messages;
  }
  const out: HermesUIMessage[] = [];
  let changed = false;
  for (const message of messages) {
    if (
      message.role !== "assistant" ||
      !message.parts.some((part) => part.type === "steer") ||
      (options.preserveMidway && message.metadata?.joinedMidway === true)
    ) {
      out.push(message);
      continue;
    }
    const firstContentAt = message.parts.findIndex(isVisibleAssistantPart);
    const hasLeadingSteer = message.parts.some(
      (part, index) => part.type === "steer" && (firstContentAt === -1 || index < firstContentAt),
    );
    if (!hasLeadingSteer) {
      out.push(message);
      continue;
    }
    changed = true;
    const remaining: HermesMessagePart[] = [];
    message.parts.forEach((part, index) => {
      if (part.type === "steer" && (firstContentAt === -1 || index < firstContentAt)) {
        const text = part.text.trim();
        if (text && !isSameUserText(out.at(-1), text)) {
          const turnId = turnIdOf(message);
          out.push({
            id: `${message.id}-leading-steer-${index}`,
            sessionId: message.sessionId,
            role: "user",
            createdAt: message.createdAt,
            status: "complete",
            parts: [{ type: "text", text }],
            ...(turnId ? { metadata: { gatewayTurnId: turnId } } : {}),
          });
        }
        return;
      }
      remaining.push(part);
    });
    if (remaining.length > 0 || message.status === "streaming") {
      out.push({ ...message, parts: remaining });
    }
  }
  return changed ? out : messages;
}

/** 内核给同一回合里第二句及以后的用户消息编号 `<turn>:user:<n>`。 */
function isCorrection(message: HermesUIMessage): boolean {
  if (message.role !== "user") return false;
  const kind = message.metadata?.displayKind;
  if (kind === "steer") return true;
  return !kind && /:user:\d+$/.test(message.metadata?.messageId ?? "");
}

const isNotice = (message: HermesUIMessage) =>
  message.role === "system" && message.parts.some((part) => part.type === "notice");

function correctionParts(message: HermesUIMessage): HermesMessagePart[] {
  const text = textOf(message).trim();
  return [
    ...(text ? [{ type: "steer", text } as HermesMessagePart] : []),
    ...message.parts.filter((part) => part.type === "image"),
  ];
}

/** 把同一回合的多条助手行收成一条，中途补充的话放进它原来的位置。没有编号的消息原样保留。 */
export function foldTurns(messages: HermesUIMessage[], deps: Pick<TurnMergeDeps, "mergeAssistant">): HermesUIMessage[] {
  if (!messages.some(turnIdOf)) return sanitizeSteerMessages(messages, { preserveMidway: true });
  const out: HermesUIMessage[] = [];
  const replyAt = new Map<string, number>();
  const opened = new Set<string>();
  for (const message of messages) {
    const turn = turnIdOf(message);
    if (!turn) {
      out.push(message);
      continue;
    }
    const at = replyAt.get(turn);
    const correction = isCorrection(message) ||
      (message.role === "user" && !message.metadata?.displayKind && (opened.has(turn) || at !== undefined));
    if (message.role !== "assistant" && !correction) {
      if (message.role === "user" || isNotice(message)) opened.add(turn);
      out.push(message);
      continue;
    }
    if (correction) {
      const existingReply = at !== undefined ? out[at] : undefined;
      if (existingReply && (hasAssistantContent(existingReply.parts) || existingReply.metadata?.joinedMidway === true)) {
        const parts = correctionParts(message);
        if (parts.length > 0) {
          out[at!] = { ...existingReply, parts: [...existingReply.parts, ...parts] };
        }
        continue;
      }
      // 助手尚无任何可见正文或工具调用（如后台进程通知回合被用户抢先打断，空 hidden 助手行已丢弃）：
      // 保持独立用户气泡（或与前一条相同用户消息去重），避免在助手头像下出现前置「回复途中补充」。
      const userMessage: HermesUIMessage = message.metadata?.displayKind === "steer"
        ? { ...message, metadata: { ...message.metadata, displayKind: undefined } }
        : message;
      if (at !== undefined) {
        if (!sameUserPrompt(out[at - 1], userMessage)) {
          out.splice(at, 0, userMessage);
          for (const [key, idx] of replyAt.entries()) {
            if (idx >= at) replyAt.set(key, idx + 1);
          }
        }
      } else if (!sameUserPrompt(out.at(-1), userMessage)) {
        out.push(userMessage);
      }
      opened.add(turn);
      continue;
    }
    if (at === undefined) {
      replyAt.set(turn, out.length);
      out.push(message);
    } else {
      out[at] = deps.mergeAssistant(out[at]!, message);
    }
  }
  return sanitizeSteerMessages(out, { preserveMidway: true });
}

interface Block {
  turn?: string;
  messages: HermesUIMessage[];
}

/** 相邻的同一回合收成一块；同一回合后来又出现的消息并回它的第一块。 */
function blocksOf(messages: HermesUIMessage[], turnOf: (message: HermesUIMessage, index: number) => string | undefined): Block[] {
  const blocks: Block[] = [];
  const byTurn = new Map<string, Block>();
  messages.forEach((message, index) => {
    const turn = turnOf(message, index);
    const known = turn ? byTurn.get(turn) : undefined;
    const last = blocks.at(-1);
    if (known) known.messages.push(message);
    else if (last && !turn && !last.turn) last.messages.push(message);
    else {
      const block: Block = { turn, messages: [message] };
      blocks.push(block);
      if (turn) byTurn.set(turn, block);
    }
  });
  return blocks;
}

/** 每条实时消息属于哪个回合。提问自己可能还没有编号：看客户端编号，再看紧跟着的回复。 */
function liveTurns(stored: HermesUIMessage[], live: HermesUIMessage[]): (string | undefined)[] {
  const byClientId = new Map<string, string>();
  for (const message of stored) {
    const clientId = message.metadata?.clientMessageId;
    const turn = turnIdOf(message);
    if (typeof clientId === "string" && turn) byClientId.set(clientId, turn);
  }
  const claimed = new Set<string>();
  const turns: (string | undefined)[] = [];
  live.forEach((message, index) => {
    const clientId = message.metadata?.clientMessageId;
    let turn = turnIdOf(message) ?? (typeof clientId === "string" ? byClientId.get(clientId) : undefined);
    if (!turn && message.role === "user") {
      const reply = turnIdOf(live[index + 1]);
      if (live[index + 1]?.role === "assistant" && reply && !claimed.has(reply)) turn = reply;
    }
    // 提示和错误卡跟着它前面那一回合走。
    if (!turn && message.role === "system") turn = turns[index - 1];
    if (turn) claimed.add(turn);
    turns.push(turn);
  });
  return turns;
}

const toolIds = (messages: HermesUIMessage[]) =>
  new Set(messages.flatMap((message) => message.parts.filter(isTool).map((part) => part.toolCallId)));

/** 同一调用优先用已完成的结果。结果到达前，实时事件已经带有包装调用的实际工具名。 */
function reconcileTools(parts: HermesMessagePart[], other: HermesMessagePart[]): HermesMessagePart[] {
  const byId = new Map(other.filter(isTool).map((part) => [part.toolCallId, part]));
  return parts.map((part) => {
    if (!isTool(part) || part.state !== "running") return part;
    const match = byId.get(part.toolCallId);
    if (!match) return part;
    if (match.state !== "running") {
      return { ...match, input: match.input ?? part.input, startedAt: match.startedAt ?? part.startedAt };
    }
    return part.name === "tool_call" && Boolean(match.name) && match.name !== part.name
      ? { ...part, name: match.name, input: match.input ?? part.input }
      : part;
  });
}

/** 历史里的每一段都是写完的，实时那份可能只收到它的一部分。 */
function alreadySaved(saved: HermesMessagePart, live: HermesMessagePart): boolean {
  if (saved.type === "steer" && live.type === "steer") return comparable(saved.text) === comparable(live.text);
  if ((saved.type === "text" && live.type === "text") || (saved.type === "reasoning" && live.type === "reasoning")) {
    return comparable(saved.text).includes(comparable(live.text));
  }
  return false;
}

/**
 * 历史的前半截 + 实时的后半截。
 *
 * 接缝之前的都在历史里：先用两边共有的最后一个工具定位，再看紧跟着的几段正文历史里有没有。
 * 历史里没有的工具一定是后来才有的，所以找到它就停。
 */
function continueSaved(saved: HermesMessagePart[], live: HermesMessagePart[]): HermesMessagePart[] {
  const savedAt = new Map(saved.flatMap((part, index) => (isTool(part) ? [[part.toolCallId, index] as const] : [])));
  let seam = -1;
  let savedSeam = -1;
  live.forEach((part, index) => {
    const at = isTool(part) ? savedAt.get(part.toolCallId) : undefined;
    if (at === undefined) return;
    seam = index;
    savedSeam = at;
  });
  const later = saved.slice(savedSeam + 1);
  for (let index = seam + 1; index < live.length; index += 1) {
    const part = live[index]!;
    if (isTool(part)) break;
    if (later.some((candidate) => alreadySaved(candidate, part))) seam = index;
  }
  return [...reconcileTools(saved, live), ...live.slice(seam + 1)]
    .filter((part) => part.type !== "text" || part.text !== "");
}

/** 历史里这条回复已经写到最后（不是停在工具调用上）。 */
function endsWithText(message: HermesUIMessage): boolean {
  const last = message.parts.filter((part) => part.type !== "progress").at(-1);
  return last?.type === "text" && Boolean(comparable(last.text));
}

function mergeReply(
  saved: HermesUIMessage,
  live: HermesUIMessage,
  context: { open: boolean; savedHasOpening: boolean },
  deps: TurnMergeDeps,
): HermesUIMessage {
  const liveIds = toolIds([live]);
  const liveIsWhole = live.metadata?.joinedMidway !== true && [...toolIds([saved])].every((id) => liveIds.has(id));
  const identity = {
    id: live.id,
    createdAt: saved.createdAt,
    metadata: deps.mergeMetadata(saved.metadata, live.metadata, {
      persistedId: saved.metadata?.persistedId ?? live.metadata?.persistedId,
      ...(saved.metadata?.finishReason && !context.open ? { finishReason: saved.metadata.finishReason } : {}),
    }),
  };
  // 历史已经记下这个回合结束了，实时那份可能只是没收到结束事件。
  const settled = live.status === "streaming" ? saved.status : live.status;
  const fromLive = {
    ...live,
    ...identity,
    status: context.open ? live.status : settled,
    parts: reconcileTools(live.parts, saved.parts)
      .filter((part) => context.open || part.type !== "progress"),
  };
  if (liveIsWhole) {
    if (context.open) return fromLive;
    // 历史只翻到这一回合的后半截（分页、压缩）时，实时那份才是完整的。
    if (!context.savedHasOpening) return fromLive;
    if (live.status !== "streaming" && !endsWithText(saved)) return fromLive;
    // 出错或被停止的回合，已经显示的半截正文不一定落库，不能凭空消失。
    if (live.status === "error" && !comparable(textOf(saved)).includes(comparable(textOf(live)))) return fromLive;
  }
  if (!context.open) {
    return { ...saved, ...identity, status: live.status === "error" ? live.status : saved.status };
  }
  return {
    ...saved,
    ...identity,
    status: live.status === "complete" ? saved.status : live.status,
    parts: continueSaved(saved.parts, live.parts),
  };
}

/** 同一回合的历史消息和实时消息。 */
function mergeTurn(saved: HermesUIMessage[], live: HermesUIMessage[], deps: TurnMergeDeps): HermesUIMessage[] {
  const open = saved.some((message) => message.metadata?.turnOpen === true);
  const isPrompt = (message: HermesUIMessage) => message.role === "user" && !isSystemTriggerUser(message);
  const livePrompt = live.find(isPrompt);
  const savedPrompt =
    (livePrompt ? saved.find((message) => isPrompt(message) && deps.samePrompt(message, livePrompt)) : undefined) ??
    saved.find(isPrompt);
  const savedReply = saved.find((message) => message.role === "assistant");
  const liveReply = live.find((message) => message.role === "assistant");
  const context = {
    open,
    savedHasOpening: Boolean(savedPrompt) || saved.some(isNotice) || saved.some(isSystemTriggerUser),
  };

  const out = saved.map((message) => {
    if (message === savedPrompt && livePrompt) {
      return { ...deps.mergePrompt(message, livePrompt), createdAt: message.createdAt };
    }
    if (message === savedReply && liveReply) return mergeReply(message, liveReply, context, deps);
    return message;
  });
  if (livePrompt && !savedPrompt) {
    const replyIndex = savedReply ? out.findIndex((message) => message.role === "assistant") : -1;
    if (replyIndex > 0) out.splice(replyIndex, 0, livePrompt);
    else out.unshift(livePrompt);
  }
  const savedIds = new Set(out.map((message) => message.id));
  const existingSteers = new Set(
    out.flatMap((message) =>
      message.role === "assistant"
        ? message.parts.flatMap((part) => (part.type === "steer" ? [comparable(part.text)] : []))
        : [],
    ),
  );
  const rest = live.filter((message) => {
    if (message === livePrompt || (message === liveReply && savedReply) || savedIds.has(message.id)) return false;
    if (message.role === "user" && existingSteers.has(comparable(textOf(message)))) return false;
    return true;
  });
  return sanitizeSteerMessages([...out, ...rest]);
}

interface TurnMergeCacheEntry {
  saved: HermesUIMessage[];
  live: HermesUIMessage[];
  deps: TurnMergeDeps;
  out: HermesUIMessage[];
}

const turnMergeCache = new WeakMap<HermesUIMessage, TurnMergeCacheEntry>();
const sameRefs = (a: HermesUIMessage[], b: HermesUIMessage[]) =>
  a.length === b.length && a.every((message, index) => message === b[index]);

function mergeTurnCached(saved: HermesUIMessage[], live: HermesUIMessage[], deps: TurnMergeDeps): HermesUIMessage[] {
  const key = saved[0]!;
  const hit = turnMergeCache.get(key);
  if (hit && hit.deps === deps && sameRefs(hit.saved, saved) && sameRefs(hit.live, live)) return hit.out;
  const out = mergeTurn(saved, live, deps);
  turnMergeCache.set(key, { saved, live, deps, out });
  return out;
}

const isOpening = (message: HermesUIMessage) => message.role === "user" || isNotice(message);

/**
 * 旧内核（cn.6）在回合结束前不给落库的行编号，所以历史末尾可能有一段没有编号的行，
 * 它们属于当时正在进行的那个回合。找出实时的这个回合从哪一行开始；认不出来返回 -1。
 */
function openTurnStart(saved: HermesUIMessage[], block: Block, followsNumbered: boolean, first: boolean, deps: TurnMergeDeps): number {
  const prompt = block.messages.find((message) => message.role === "user");
  const ids = toolIds(block.messages);
  const sharedTool = saved.findIndex((message) => [...toolIds([message])].some((id) => ids.has(id)));

  // 前面的回合都有编号，那么没有编号的这一整段就是一个回合。
  if (followsNumbered) {
    if (sharedTool !== -1) return 0;
    if (prompt) return saved[0]!.role === "user" && deps.samePrompt(saved[0]!, prompt) ? 0 : -1;
    return first && continuesTail(saved, block) ? 0 : -1;
  }

  let at = -1;
  if (sharedTool !== -1) {
    at = sharedTool;
    while (at > 0 && !isOpening(saved[at]!)) at -= 1;
  } else if (prompt) {
    const boundary = prompt.metadata?.historyBoundaryId;
    const after = typeof boundary === "string" ? saved.findIndex((message) => message.id === boundary) : -1;
    for (let index = saved.length - 1; index > after && at === -1; index -= 1) {
      if (saved[index]!.role === "user" && deps.samePrompt(saved[index]!, prompt)) at = index;
    }
    return at;
  } else if (first && continuesTail(saved, block)) {
    at = saved.length - 1;
    while (at > 0 && !isOpening(saved[at]!)) at -= 1;
  }
  // 停在工具调用上的回复还没写完，后面那句话是中途补充，不是新回合。
  while (at > 0 && saved[at - 1]!.role === "assistant" && !endsWithText(saved[at - 1]!)) {
    at -= 1;
    while (at > 0 && !isOpening(saved[at]!)) at -= 1;
  }
  return at;
}

/** 刷新或切回来以后，实时只有后半截、没有提问：历史末尾没写完，或者已经含有实时的内容。 */
function continuesTail(saved: HermesUIMessage[], block: Block): boolean {
  if (!block.messages.some((message) => message.role === "assistant")) return false;
  const last = saved.at(-1)!;
  if (last.role !== "assistant" || !endsWithText(last)) return true;
  const text = comparable(block.messages.map(textOf).join(""));
  return !text || comparable(textOf(last)).includes(text);
}

/** 历史消息的 id 以数据库行号结尾。 */
const rowOf = (id: string) => Number(/(\d+)$/.exec(id)?.[1] ?? Number.NaN);

/** 历史里没有编号的一段，和对应位置上历史里没有的实时回合。 */
function mergeUnlabelled(saved: HermesUIMessage[], blocks: Block[], followsNumbered: boolean, deps: TurnMergeDeps): HermesUIMessage[] {
  const flat = (list: Block[]) => list.flatMap((block) => block.messages);
  if (saved.length === 0) return flat(blocks);
  const firstNumbered = blocks.findIndex((block) => block.turn);
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    if (!block.turn) continue;
    const at = openTurnStart(saved, block, followsNumbered, index === firstNumbered, deps);
    if (at === -1) continue;
    const claimed = foldTurns(
      saved.slice(at).map((message) => ({
        ...message,
        metadata: { ...message.metadata, gatewayTurnId: block.turn, turnOpen: true },
      })),
      deps,
    );
    return [
      ...mergeUnlabelled(saved.slice(0, at), blocks.slice(0, index), followsNumbered, deps),
      ...mergeTurn(claimed, block.messages, deps),
      ...flat(blocks.slice(index + 1)),
    ];
  }
  // 有编号的实时回合在历史里还没有，接在后面；没有编号的按旧办法对齐。
  const firstRow = rowOf(saved[0]!.id);
  const loose = flat(firstNumbered === -1 ? blocks : blocks.slice(0, firstNumbered)).map((message) => {
    const boundary = message.metadata?.historyBoundaryId;
    // 提交时看到的最后一条历史在前面的回合里，对这一段来说就是从头开始。
    // 按行号比，因为那一行可能已经并进所属回合，单独找不到了。
    return typeof boundary === "string" && rowOf(boundary) < firstRow
      ? { ...message, metadata: { ...message.metadata, historyBoundaryId: null } }
      : message;
  });
  const rest = firstNumbered === -1 ? [] : flat(blocks.slice(firstNumbered));
  return [...(loose.length === 0 ? saved : deps.mergeWithoutIds(saved, loose)), ...rest];
}

export function mergeByTurn(rawStored: HermesUIMessage[], rawLive: HermesUIMessage[], deps: TurnMergeDeps): HermesUIMessage[] {
  const live = foldTurns(rawLive, deps);
  const turns = liveTurns(rawStored, live);
  // H200 Batch 4: `message.complete.payload.persisted_turn` binds ALL SQLite row IDs
  // (`row_ids`, `user_row_id` / `user_row_ids`, `final_assistant_row_id`) and `submission_id`
  // onto live messages. Adopt that turn ID onto matching unlabelled stored rows BEFORE
  // `foldTurns` so multi-step IM tool-call turns fold in chronological order without splits.
  const turnByPersistedId = new Map<number, string>();
  const turnByClientId = new Map<string, string>();
  const streamingTurns = new Set<string>();
  live.forEach((message, index) => {
    const turn = turns[index];
    if (!turn) return;
    if (message.role === "assistant" && message.status === "streaming") streamingTurns.add(turn);
    if (typeof message.metadata?.persistedId === "number") {
      turnByPersistedId.set(message.metadata.persistedId, turn);
    }
    if (Array.isArray(message.metadata?.persistedRowIds)) {
      for (const rowId of message.metadata.persistedRowIds) {
        if (typeof rowId === "number" && Number.isFinite(rowId)) {
          turnByPersistedId.set(rowId, turn);
        }
      }
    }
    if (typeof message.metadata?.clientMessageId === "string" && message.metadata.clientMessageId) {
      turnByClientId.set(message.metadata.clientMessageId, turn);
    }
  });
  const storedTurnOf = (message: HermesUIMessage): string | undefined => {
    const explicit = turnIdOf(message);
    if (explicit) return explicit;
    if (typeof message.metadata?.persistedId === "number") {
      const byRow = turnByPersistedId.get(message.metadata.persistedId);
      if (byRow) return byRow;
    }
    if (typeof message.metadata?.clientMessageId === "string" && message.metadata.clientMessageId) {
      const bySub = turnByClientId.get(message.metadata.clientMessageId);
      if (bySub) return bySub;
    }
    return undefined;
  };
  const adoptedReplyTurns = new Set<string>();
  const normalizedStored =
    turnByPersistedId.size > 0 || turnByClientId.size > 0 || streamingTurns.size > 0
      ? rawStored.map((message, index) => {
          if (turnIdOf(message)) return message;
          let adopted = storedTurnOf(message);
          // 规范网关先写入带 submission_id 的提问，直到结束回执才给出回复的行号。
          // 只认领该提问紧邻的第一条回复，避免把实时回复插在无编号的工具记录前面。
          const prompt = rawStored[index - 1];
          if (!adopted && message.role === "assistant" && !message.metadata?.clientMessageId &&
              prompt?.role === "user" && !isSystemTriggerUser(prompt) && !isCorrection(prompt)) {
            const turn = storedTurnOf(prompt);
            if (turn && streamingTurns.has(turn)) adopted = turn;
          }
          if (!adopted) return message;
          if (message.role === "assistant") adoptedReplyTurns.add(adopted);
          return { ...message, metadata: { ...message.metadata, gatewayTurnId: adopted } };
        })
      : rawStored;
  let folded = foldTurns(normalizedStored, deps);
  if (adoptedReplyTurns.size > 0) {
    // 先折叠同回合的所有行。末行没有结束原因时，正文可能仍带着上一步的工具标记。
    folded = folded.map(message => {
      const turn = turnIdOf(message);
      if (message.role !== "assistant" || !turn || !adoptedReplyTurns.has(turn)) return message;
      const reason = message.metadata?.finishReason;
      const toolStage = (reason === "tool_calls" || reason === "function_call") && !endsWithText(message);
      return toolStage ? { ...message, metadata: { ...message.metadata, turnOpen: true } } : message;
    });
  }
  const stored = blocksOf(folded, turnIdOf);
  const liveBlocks = blocksOf(live, (_message, index) => turns[index]);
  const storedAt = new Map(stored.flatMap((block, index) => (block.turn ? [[block.turn, index] as const] : [])));

  const matched = new Map<number, Block>();
  // 下标 n：排在历史第 n 块之前；等于块数时排在最后。
  const waiting = new Map<number, Block[]>();
  let slot = stored.length;
  for (const block of [...liveBlocks].reverse()) {
    const at = block.turn ? storedAt.get(block.turn) : undefined;
    if (at !== undefined) {
      matched.set(at, block);
      slot = Math.min(slot, at);
    } else {
      waiting.set(slot, [block, ...(waiting.get(slot) ?? [])]);
    }
  }

  const out: HermesUIMessage[] = [];
  for (let index = 0; index <= stored.length; index += 1) {
    const block = stored[index];
    const extra = waiting.get(index) ?? [];
    const previous = stored[index - 1];
    // 没有编号的历史块留到这里，和紧跟着它的实时回合一起处理。
    if (previous && !previous.turn) out.push(...mergeUnlabelled(previous.messages, extra, index === stored.length && index > 1, deps));
    else out.push(...extra.flatMap((waitingBlock) => waitingBlock.messages));
    if (!block?.turn) continue;
    const mine = matched.get(index);
    out.push(...(mine ? mergeTurnCached(block.messages, mine.messages, deps) : block.messages));
  }
  return sanitizeSteerMessages(out);
}
