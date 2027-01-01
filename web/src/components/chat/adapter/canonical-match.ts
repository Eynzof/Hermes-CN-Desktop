import type {
  HermesMessagePart,
  HermesUIMessage,
} from "@hermes/protocol";
import {
  extractUserMessageAttachments,
  readMetadataStringList,
  readMetadataUserAttachments,
} from "@/lib/user-attachments";
import {
  imagesFromParts,
  mergeMessageMetadata,
  mergeParts,
  normalizeContent,
  noticeTextFromParts,
  rawTextFromParts,
  reasoningFromParts,
  textFromParts,
  type HermesToolPart,
} from "./part-helpers";

export function comparableText(value: string | undefined): string {
  // Strip ALL whitespace (not just collapse) for canonical dedup
  // comparison. The two paths that produce assistant message text have
  // subtly different separators: `legacySessionMessagesToHermesUIMessages`
  // builds text parts that are non-adjacent (tools between turns) and
  // `textFromParts` joins them with `""`; the live streaming path can leave
  // adjacent text parts that `mergeParts` folds with `\n\n`. After
  // collapsing `\s+ -> " "` you still have a one-space gap on the live
  // side but a no-space seam on the stored side — `===` fails and the
  // dedup miss renders the same assistant twice. Removing whitespace
  // entirely makes both paths converge. See issue #11.
  return (value ?? "").replace(/\s+/g, "");
}

export function looseComparableText(value: string | undefined): string {
  return comparableText(value)
    .replace(/[*_`~]/g, "")
    .replace(/[，。！？、：；,.!?:;"'“”‘’（）()[\]{}<>《》\-—–]/g, "")
    .toLowerCase();
}

export function canonicalText(message: HermesUIMessage): string {
  return comparableText(normalizeContent(textFromParts(message.parts) ?? noticeTextFromParts(message.parts)));
}

export function canonicalReasoning(message: HermesUIMessage): string {
  return comparableText(reasoningFromParts(message.parts));
}

export function canonicalImages(message: HermesUIMessage): string {
  return comparableText(
    imagesFromParts(message.parts)
      ?.map((image) => [image.url, image.name, image.alt].filter(Boolean).join(" "))
      .join("\n"),
  );
}

function userAttachmentSignature(message: HermesUIMessage): string {
  if (message.role !== "user") return "";
  const meta = message.metadata as Record<string, unknown> | undefined;
  const parsed = extractUserMessageAttachments(rawTextFromParts(message.parts));
  const names = [
    ...readMetadataUserAttachments(meta).map((item) => item.name),
    ...parsed.attachments.map((item) => item.name),
    ...readMetadataStringList(meta, "clientImageLabels"),
    ...parsed.imageLabels,
  ]
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(names)].sort().join("|");
}

function stripLegacyAttachmentLine(value: string | undefined): string {
  return (value ?? "").replace(/(?:^|\n)附件：[^\n]*$/, "").trim();
}

export function canonicalToolIdentityComparable(message: HermesUIMessage): string {
  return message.parts
    .filter((part): part is HermesToolPart => part.type === "tool")
    // 只看编号：落库的调用行可能只写着包装名 tool_call，实时事件给的是真实工具名。
    .map((tool) => tool.toolCallId)
    .join("|");
}

export function hasInterruptedCompletion(message: HermesUIMessage, canonicalMessageText: string): boolean {
  if (message.metadata?.finishReason === "interrupted") return true;
  return canonicalMessageText.toLowerCase().includes("operationinterrupted:");
}

export function isStaleInterruptedLiveMessage(
  live: HermesUIMessage,
  storedMessages: HermesUIMessage[],
): boolean {
  if (live.role !== "assistant") return false;
  if (!hasInterruptedCompletion(live, canonicalText(live))) return false;
  return storedMessages.some((stored) =>
    stored.role === "assistant" &&
    stored.createdAt >= live.createdAt &&
    !hasInterruptedCompletion(stored, canonicalText(stored)),
  );
}

// A reconnect / session.resume can re-stream a turn whose canonical copy is
// already persisted. Gateway events carry no stable turn id (see
// packages/protocol message.start/complete), so the reducer mints a fresh
// client id and a *duplicate* assistant bubble appears. While that replay is
// mid-stream it often has only tool calls and no text yet, so
// isSameCanonicalMessage (which needs a text match once the stored turn has
// text) can't match it, and isStaleInterruptedLiveMessage ignores it because a
// reconnect replay is not "interrupted" — that is the recurring duplicate.
//
// Drop it by matching tool-call IDENTITY (`toolCallId`) against a stored
// COMPLETE assistant turn it is a prefix of. toolCallId is a reliable replay
// discriminator: a replay re-sends the SAME tool ids, whereas a genuinely new
// turn mints new ones — so this won't drop a real follow-up turn. Mirrors how
// the official desktop lets the canonical stored turn win after completion.
export function isReplayDuplicateLiveMessage(
  live: HermesUIMessage,
  storedMessages: HermesUIMessage[],
  sameTurn: (stored: HermesUIMessage, index: number) => boolean,
): boolean {
  if (live.role !== "assistant") return false;
  const liveTools = canonicalToolIdentityComparable(live);
  if (!liveTools) return false;
  const liveText = looseComparableText(canonicalText(live));
  return storedMessages.some((stored, index) => {
    if (!sameTurn(stored, index)) return false;
    if (stored.role !== "assistant" || stored.status !== "complete") return false;
    const storedTools = canonicalToolIdentityComparable(stored);
    if (!storedTools) return false;
    const toolsArePrefix = storedTools === liveTools || storedTools.startsWith(`${liveTools}|`);
    if (!toolsArePrefix) return false;
    // If the replay has already streamed some text, it must be a faithful
    // prefix of the stored canonical text — otherwise treat it as a genuinely
    // different turn and keep it.
    if (liveText) {
      const storedText = looseComparableText(canonicalText(stored));
      if (!storedText.startsWith(liveText)) return false;
    }
    return true;
  });
}

// A normally-completed agent turn is frequently persisted by the backend as
// SEVERAL assistant rows — leading commentary + a tool call, tool-only middle
// rows, then the final answer — whereas the live runtime consolidates the whole
// turn into ONE assistant message (a single `live-assistant-*` id). That single
// consolidated bubble's canonical text (commentary + final answer, concatenated)
// then exact-matches NEITHER the stored commentary row NOR the stored answer row,
// so isSameCanonicalMessage cannot merge it; it is not interrupted, and its tool
// identity spans the whole turn so it is not a prefix replay of any single stored
// row either. The un-matched live copy is appended, rendering the turn's text —
// including the final answer — a second time next to the stored rows.
//
// Recognize it: a COMPLETE, non-interrupted live assistant whose tool-call
// identity (`toolCallId`, backend-unique) is a contiguous run of the stored
// assistant rows' identities, and whose text is contained in those same rows'
// concatenated text, is already fully persisted — drop the live copy and let the
// canonical stored rows render (mirrors how completion lets the stored turn win).
export function isSupersededByStoredTurn(
  live: HermesUIMessage,
  storedMessages: HermesUIMessage[],
): boolean {
  if (live.role !== "assistant" || live.status !== "complete") return false;
  // Only multi-step (tool-bearing) turns get split across rows; a plain-text
  // turn is one stored row and already dedupes via isSameCanonicalMessage.
  const liveTools = canonicalToolIdentityComparable(live);
  if (!liveTools) return false;
  // Interrupted replays are handled by isStaleInterruptedLiveMessage / superset.
  if (hasInterruptedCompletion(live, canonicalText(live))) return false;

  const storedAssistants = storedMessages.filter((message) => message.role === "assistant");
  const storedTools = storedAssistants
    .map((message) => canonicalToolIdentityComparable(message))
    .filter(Boolean)
    .join("|");
  // Every live tool call (unique ids) must already be persisted, in order.
  if (!storedTools.includes(liveTools)) return false;

  const liveText = looseComparableText(canonicalText(live));
  if (liveText) {
    const storedText = looseComparableText(
      storedAssistants.map((message) => canonicalText(message)).join(" "),
    );
    if (!storedText.includes(liveText)) return false;
  }
  return true;
}

export function isInterruptedLiveSuperset(
  stored: HermesUIMessage,
  live: HermesUIMessage,
  storedText: string,
  liveText: string,
  storedImages: string,
  liveImages: string,
): boolean {
  if (!hasInterruptedCompletion(live, liveText)) return false;
  if ((storedImages || liveImages) && storedImages !== liveImages) return false;

  const storedTools = canonicalToolIdentityComparable(stored);
  const liveTools = canonicalToolIdentityComparable(live);
  if (!storedTools || storedTools !== liveTools) return false;

  if (!storedText) return true;
  return liveText.startsWith(storedText) && liveText.length > storedText.length;
}

export function hasSamePersistedId(stored: HermesUIMessage, live: HermesUIMessage): boolean {
  const storedPersisted = stored.metadata?.persistedId;
  const livePersisted = live.metadata?.persistedId;
  return storedPersisted !== undefined && livePersisted !== undefined && storedPersisted === livePersisted;
}

export function isCorruptedLiveCompletionSupersededByStored(
  stored: HermesUIMessage,
  live: HermesUIMessage,
): boolean {
  if (stored.role !== "assistant" || live.role !== "assistant") return false;
  if (stored.status !== "complete" || live.status !== "complete") return false;
  if (stored.metadata?.persistedId === undefined || live.metadata?.persistedId !== undefined) return false;

  const completedAt = live.metadata?.timing?.completedAt;
  if (typeof completedAt !== "number" || Math.abs(completedAt - stored.createdAt) > 5_000) return false;

  const storedText = looseComparableText(canonicalText(stored));
  const liveText = looseComparableText(canonicalText(live));
  if (!storedText || liveText.length <= storedText.length || !liveText.endsWith(storedText)) return false;

  return canonicalReasoning(stored) === canonicalReasoning(live) &&
    canonicalImages(stored) === canonicalImages(live) &&
    canonicalToolIdentityComparable(stored) === canonicalToolIdentityComparable(live);
}

/**
 * 稳定身份（P0-2：Core 在事件和落库行上都带 message_id）。相同即同一条，
 * 直接对齐、不做文本猜测。不同不能当否决：一条 live 回复可能跨多条落库
 * assistant 行（每行各有 message_id），合并后的历史消息只带第一行的 id。
 * 不同或任一边没有时，退回回合（turn_id / 提交边界）+ 工具 id 对齐。
 */
export function sameStableMessage(stored: HermesUIMessage, live: HermesUIMessage): boolean | undefined {
  const storedId = stored.metadata?.messageId;
  const liveId = live.metadata?.messageId;
  if (!storedId || !liveId) return undefined;
  return storedId === liveId;
}

export function isSameCanonicalMessage(stored: HermesUIMessage, live: HermesUIMessage): boolean {
  if (stored.id === live.id || hasSamePersistedId(stored, live)) return true;
  if (stored.role === "user" && live.role === "user" && stored.metadata?.clientMessageId && live.metadata?.clientMessageId) {
    return stored.metadata.clientMessageId === live.metadata.clientMessageId;
  }
  if (sameStableMessage(stored, live) === true) return true;
  if (stored.role !== live.role) return false;
  if (stored.metadata?.persistedId !== undefined && live.metadata?.persistedId !== undefined) return false;

  // Older Core runtimes could interleave a token batch with message.complete.
  // The reducer then appended the authoritative final text behind the corrupt
  // partial stream. Match that exact artifact to its persisted canonical row;
  // mergeMatchedMessage deliberately lets the stored text win below.
  if (isCorruptedLiveCompletionSupersededByStored(stored, live)) return true;

  const storedText = canonicalText(stored);
  const liveText = canonicalText(live);
  const storedReasoning = canonicalReasoning(stored);
  const liveReasoning = canonicalReasoning(live);
  const storedImages = canonicalImages(stored);
  const liveImages = canonicalImages(live);

  if (stored.role === "assistant") {
    // 工具身份守卫：toolCallId 是后端唯一的。两边都带工具调用而 id 集不同，
    // 必然是不同的回合——不能再进入下面的纯文本匹配。否则当多个回合的
    // assistant 文本完全相同时（委派/确认类模板化回复），早先回合的 stored
    // 行会吃掉后面回合的 live 消息：live 行顶替到早先位置（那一轮的工具卡
    // 凭空消失），真正对应的 stored 行落空后又整行追加（同一张工具卡双份）。
    // 只在双方都有工具身份时否决——live 流式早期还没有 tool part 的前缀
    // 匹配场景不受影响。
    const storedToolIdentity = canonicalToolIdentityComparable(stored);
    const liveToolIdentity = canonicalToolIdentityComparable(live);
    if (storedToolIdentity && liveToolIdentity && storedToolIdentity !== liveToolIdentity) {
      return false;
    }

    if (storedText || liveText) {
      if (storedText === liveText) return true;

      const storedLooseText = looseComparableText(storedText);
      const liveLooseText = looseComparableText(liveText);
      if (storedLooseText && liveLooseText && storedLooseText === liveLooseText) {
        return true;
      }

      if (isInterruptedLiveSuperset(stored, live, storedText, liveText, storedImages, liveImages)) {
        return true;
      }

      if (
        stored.status === "complete" &&
        live.status === "streaming" &&
        storedLooseText &&
        liveLooseText.length >= 4 &&
        storedLooseText.includes(liveLooseText)
      ) {
        return true;
      }

      return false;
    }
    if (storedImages || liveImages) return storedImages === liveImages;
    return Boolean(storedToolIdentity && storedToolIdentity === liveToolIdentity);
  }

  if (storedText === liveText && storedReasoning === liveReasoning && storedImages === liveImages) {
    if (stored.role === "user") {
      const storedAtt = userAttachmentSignature(stored);
      const liveAtt = userAttachmentSignature(live);
      if ((storedAtt || liveAtt) && storedAtt !== liveAtt) return false;
    }
    return true;
  }

  // Reconcile stored user turns with optimistic live user turns whose display
  // text may be pure prose (H367) or carry a legacy `附件：…` suffix while
  // stored rows carry wire markers / `@image:` refs.
  if (stored.role === "user") {
    const storedBody = comparableText(stripLegacyAttachmentLine(normalizeContent(textFromParts(stored.parts))));
    const liveBody = comparableText(stripLegacyAttachmentLine(normalizeContent(textFromParts(live.parts))));
    if (storedBody === liveBody) {
      const storedAtt = userAttachmentSignature(stored);
      const liveAtt = userAttachmentSignature(live);
      if (storedAtt && liveAtt && storedAtt === liveAtt) return true;
      if (storedImages && liveImages && Math.abs(stored.createdAt - live.createdAt) <= 5_000) return true;
      if (
        !liveAtt &&
        storedAtt &&
        (liveText.includes("附件：") || (storedImages && liveImages)) &&
        Math.abs(stored.createdAt - live.createdAt) <= 5_000
      ) {
        return true;
      }
    }
  }

  return false;
}

// The Core writes a tool-call row before the tool result or the final answer.
export function toolSnapshotSource(stored: HermesUIMessage, live: HermesUIMessage): "live" | "stored" | undefined {
  if (stored.role !== "assistant" || live.role !== "assistant") return;
  if (live.status !== "streaming" && live.status !== "complete") return;
  const saved = stored.parts.filter((p): p is HermesToolPart => p.type === "tool");
  if (!saved.length) return;
  const active = live.parts.filter((p): p is HermesToolPart => p.type === "tool");
  if (saved.length > active.length || !saved.every((p, i) =>
    p.toolCallId && p.toolCallId === active[i]?.toolCallId)) return;
  const reason = stored.metadata?.finishReason;
  if (stored.status === "error" || hasInterruptedCompletion(stored, canonicalText(stored)) ||
      (reason && reason !== "tool_calls" && reason !== "function_call")) {
    return live.status === "streaming" ? "stored" : undefined;
  }
  // Completion can reach the window before the next history fetch. A cached
  // tool-stage page must not reappear beside that completed gateway reply.
  if (live.status === "complete" && reason !== "tool_calls" && reason !== "function_call" &&
      !saved.some(part => part.state === "running")) return;
  const savedText = looseComparableText(canonicalText(stored));
  if (looseComparableText(canonicalText(live)).startsWith(savedText)) return "live";
}

export function mergeMatchedMessage(storedMessage: HermesUIMessage, liveMessage: HermesUIMessage, preferStored = false): HermesUIMessage {
  const storedCompletionWins = isCorruptedLiveCompletionSupersededByStored(
    storedMessage,
    liveMessage,
  );
  const liveWins = !preferStored && !storedCompletionWins && !(
    storedMessage.role === "assistant" &&
    storedMessage.status === "complete" &&
    liveMessage.status === "streaming"
  );
  const selected = liveWins ? liveMessage : storedMessage;
  const fallback = liveWins ? storedMessage : liveMessage;
  // A history snapshot may contain the call before Core saves its result.
  // Reconcile the tool independently from the choice of assistant text.
  const otherTools = new Map(
    fallback.parts.filter((part): part is HermesToolPart => part.type === "tool")
      .map((part) => [part.toolCallId, part] as const),
  );
  const parts = otherTools.size === 0 ? selected.parts : selected.parts.map((part) => {
    if (part.type !== "tool") return part;
    const other = otherTools.get(part.toolCallId);
    if (!other || other.state === "running") return part;
    if (part.state !== "running" && selected === storedMessage) return part;
    return { ...other, input: other.input ?? part.input, startedAt: other.startedAt ?? part.startedAt };
  });
  return {
    ...selected,
    parts,
    metadata: mergeMessageMetadata(fallback.metadata, selected.metadata, {
      persistedId: selected.metadata?.persistedId ?? fallback.metadata?.persistedId,
    }),
  };
}

function overlayMatches(stored: HermesMessagePart, live: HermesMessagePart): boolean {
  if (stored.type === "tool" && live.type === "tool") return stored.toolCallId === live.toolCallId;
  if (stored.type === "text" && live.type === "text") {
    const storedText = comparableText(stored.text);
    const liveText = comparableText(live.text);
    // live 正文可能还在流式输出（是落库正文的前缀），也可能空白略有出入。
    // resume 落在正文流中途时，live 只有后半截：落库正文包含它即视为已有。
    return Boolean(liveText) && (storedText.includes(liveText) || liveText.startsWith(storedText));
  }
  return false;
}

/**
 * 把「孤立的 live 续写」接到历史里正在进行的那条 assistant 后面。
 *
 * session.resume 会清空 live 运行时（resetChatSession）：回合进行中重新打开
 * 会话、F5、从别处切回来，之后的事件写进一条**没有对应 user 的** assistant。
 * 它只含回合的后半截，和历史里已经落库的前半截既不同文、工具集也不同，
 * 下面的常规合并对不上，于是同一个工具出现两次、正文跑到工具前后、一个
 * 回复裂成两个气泡，并且一直持续到回合结束（聊天窗口「顺序全乱」的根因）。
 *
 * 做法：以两边共有的、live 里最靠后的工具调用 id 为锚，历史 assistant 原样
 * 保留，只追加 live 里锚点之后、历史里还没有的部分。工具状态以较新的为准。
 * 没有共同工具（无法证明是同一回合）时不动，保持原有行为。
 */
function fresherTool(saved: HermesToolPart, fresher: HermesToolPart): HermesToolPart {
  return { ...fresher, input: fresher.input ?? saved.input, startedAt: fresher.startedAt ?? saved.startedAt };
}

export function overlayLiveContinuation(stored: HermesUIMessage, live: HermesUIMessage): HermesUIMessage | null {
  const storedToolIds = new Set(
    stored.parts.flatMap((part) => (part.type === "tool" ? [part.toolCallId] : [])),
  );
  let anchor = -1;
  live.parts.forEach((part, index) => {
    if (part.type === "tool" && storedToolIds.has(part.toolCallId)) anchor = index;
  });
  if (anchor === -1) {
    // 续写里还没有工具（resume 发生在最后一批工具之后，正文正在流式输出）。
    if (live.parts.some((part) => part.type === "tool")) return null;
    // 历史里已经有的正文（含 resume 后只收到后半截的残片）不再重复追加。
    const storedTexts = stored.parts.flatMap((part) => (part.type === "text" ? [comparableText(part.text)] : []));
    const continuation = live.parts.filter((part) => {
      if (part.type !== "text") return true;
      const text = comparableText(part.text);
      return !text || !storedTexts.some((storedText) => storedText.includes(text));
    });
    const lastStoredPart = stored.parts.filter((part) => part.type !== "progress").at(-1);
    const fullyCovered = !continuation.some((part) => part.type === "text");
    const liveHasText = live.parts.some((part) => part.type === "text" && comparableText(part.text));
    // 两种情况能断定是同一回合：历史停在工具调用上（回合显然还没写完正文），
    // 或 live 的正文已经全部落库（回合刚结束，历史先到）。
    if (lastStoredPart?.type !== "tool" && !(fullyCovered && liveHasText)) return null;
    return {
      ...stored,
      status: live.status === "error" || stored.status === "error" ? "error" : live.status,
      parts: lastStoredPart?.type === "tool" ? [...stored.parts, ...continuation] : stored.parts,
      metadata: mergeMessageMetadata(stored.metadata, live.metadata, {
        persistedId: stored.metadata?.persistedId,
      }),
    };
  }
  const anchorId = (live.parts[anchor] as HermesToolPart).toolCallId;
  const storedAnchor = stored.parts.findIndex((part) => part.type === "tool" && part.toolCallId === anchorId);

  const liveTools = new Map(
    live.parts.flatMap((part) => (part.type === "tool" ? [[part.toolCallId, part] as const] : [])),
  );
  const base = stored.parts.map((part) => {
    if (part.type !== "tool") return part;
    const fresher = liveTools.get(part.toolCallId);
    return fresher && part.state === "running" && fresher.state !== "running" ? fresherTool(part, fresher) : part;
  });

  const storedTail = stored.parts
    .slice(storedAnchor + 1)
    .filter((part) => part.type === "text" || part.type === "tool");
  const appended: HermesMessagePart[] = [];
  let cursor = 0;
  let matching = true;
  for (const part of live.parts.slice(anchor + 1)) {
    if (part.type !== "text" && part.type !== "tool") {
      if (!matching || cursor >= storedTail.length) appended.push(part);
      continue;
    }
    if (matching && cursor < storedTail.length && overlayMatches(storedTail[cursor]!, part)) {
      // 历史里已有：工具若历史还在运行而 live 已完成，用 live 的结果。
      if (part.type === "tool") {
        const index = base.findIndex((item) => item.type === "tool" && item.toolCallId === part.toolCallId);
        const current = base[index];
        if (current?.type === "tool" && current.state === "running" && part.state !== "running") base[index] = fresherTool(current, part);
      }
      cursor += 1;
      continue;
    }
    matching = false;
    appended.push(part);
  }

  return {
    ...stored,
    status: live.status === "error" || stored.status === "error" ? "error" : live.status,
    parts: [...base, ...appended],
    metadata: mergeMessageMetadata(stored.metadata, live.metadata, {
      persistedId: stored.metadata?.persistedId,
    }),
  };
}

/**
 * 「立即发送」走 session.redirect 时，Core 在模型生成中途把补充消息落库为
 * 一条真正的 user 行（见 Core agent/conversation_loop.py
 * _apply_active_turn_redirect），之前已经显示的半截回复是它前面的 assistant
 * 行。live 侧同一句话是挂在当前回复里的 steer part。历史一旦含有这条 user
 * 行，就把 live 回复在该 steer 处拆成「前半段 assistant / user / 后半段
 * assistant」，交给下面的常规合并逐条对齐——否则两边各显示一份。
 * 工具执行中送达的 steer 不会落成 user 行（它在工具结果里，重载时由
 * splitSteerInjections 还原成 steer part），这里保持原样。
 */
