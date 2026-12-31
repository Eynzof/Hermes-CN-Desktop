import { toolDisplayLabel } from "../tool-catalog";

export interface LocalizedSystemBoundary {
  text: string;
  error?: boolean;
}

// Core `agent/turn_failure_copy.py:59-72` exact boundary strings.
// Do NOT alter Core's persisted strings; map them cleanly at the Desktop display boundary
// so both live turns and existing SQLite history render in restrained Chinese.
const FAILED_TURN_EXACT_ZH: Readonly<Record<string, string>> = {
  "Your request was not processed. Send it again if you still want me to carry it out.":
    "请求未处理，如需继续请重新发送。",
  "This turn did not complete. Some actions may already have run; verify their effects before resending.":
    "本轮回复未完成，部分操作可能已执行，请确认后再重新发送。",
  "An automated delivery was interrupted and was not run again. Some actions may already have run; verify their effects.":
    "自动投递已中断且未重试，部分操作可能已执行，请确认当前状态。",
};

const CONTENT_REFUSED_TEXT_ZH = "该消息触发了模型安全过滤，未予处理，请调整表述后重试。";

const CONTENT_REFUSED_RE =
  /^This message was refused by the model(?:'s|’s)? safety filter\s*[—–-]\s*try a different query\.?$/i;

// Core `agent/agent_runtime_helpers_placeholders.py` wire placeholders.
const INTERRUPT_PLACEHOLDER_EXACT = new Set([
  "[interrupt: no assistant output for this turn]",
  "[response interrupted]",
]);

const GROUP_REPLY_TRUNCATED_RE =
  /\[Reply truncated\.\s*Ask the Bot to share the full result as a file\.\]/gi;

const INLINE_STREAM_DROP_RE =
  /⚠(?:️)?\s*Connection dropped mid tool-call;\s*reconnecting…?/gi;

const INLINE_STREAM_STALL_RE =
  /⚠(?:️)?\s*Stream stalled mid tool-call(?:\s*\(([^)]+)\))?\.?/gi;

export function isHiddenDisplayKind(displayKind: unknown): boolean {
  return displayKind === "hidden";
}

export function isInterruptPlaceholderText(text: string | undefined | null): boolean {
  if (!text) return false;
  return INTERRUPT_PLACEHOLDER_EXACT.has(text.trim().toLowerCase());
}

/** Localize inline Core English suffixes/warnings appended to normal assistant text. */
export function localizeReplyInlineSuffix(text: string): string {
  if (!text) return text;
  let next = text;
  if (GROUP_REPLY_TRUNCATED_RE.test(next)) {
    GROUP_REPLY_TRUNCATED_RE.lastIndex = 0;
    next = next.replace(
      GROUP_REPLY_TRUNCATED_RE,
      "[回复内容过长已截断，可让智能体将完整结果以文件形式发送。]",
    );
  }
  if (INLINE_STREAM_DROP_RE.test(next)) {
    INLINE_STREAM_DROP_RE.lastIndex = 0;
    next = next.replace(INLINE_STREAM_DROP_RE, "⚠️ 工具调用期间连接中断，正在重连…");
  }
  if (INLINE_STREAM_STALL_RE.test(next)) {
    INLINE_STREAM_STALL_RE.lastIndex = 0;
    next = next.replace(INLINE_STREAM_STALL_RE, "⚠️ 工具调用期间流式输出停滞，正在重试…");
  }
  return next;
}

/**
 * Localize known Core system terminal / failure / refusal sentences (P0-01, P0-02, P0-05, P0-11).
 * Returns `null` when the text is ordinary conversation content.
 */
export function localizeKnownCoreBoundaryText(text: string | undefined | null): LocalizedSystemBoundary | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;

  const exactFailed = FAILED_TURN_EXACT_ZH[trimmed];
  if (exactFailed) {
    return { text: exactFailed, error: false };
  }

  if (CONTENT_REFUSED_RE.test(trimmed)) {
    return { text: CONTENT_REFUSED_TEXT_ZH, error: false };
  }

  const waitingInterrupted =
    /^Operation interrupted:\s*waiting for model response(?:\s*\((\d+(?:\.\d+)?)s\s+elapsed\))?\.?$/i.exec(
      trimmed,
    );
  if (waitingInterrupted) {
    const secs = waitingInterrupted[1];
    return {
      text: secs
        ? `操作已中断：等待模型响应（已等待 ${secs} 秒）。`
        : "操作已中断：等待模型响应。",
      error: false,
    };
  }

  if (
    /^Context was compacted\.\s*The previous response is complete\s*[—–-]\s*awaiting your next message\.?$/i.test(
      trimmed,
    )
  ) {
    return {
      text: "上下文已压缩，上一轮回复已完成，等待你的下一条消息。",
      error: false,
    };
  }

  if (
    /^I reached the iteration limit and couldn't generate a summary\.?$/i.test(trimmed) ||
    /^I ran out of steps for this turn and couldn't generate a summary\.?$/i.test(trimmed)
  ) {
    return {
      text: "已达到单轮最大执行步数上限，未能生成总结。",
      error: false,
    };
  }

  const iterationLimit = /^(?:I reached the iteration limit|I ran out of steps for this turn)\b/i.exec(trimmed);
  if (iterationLimit && trimmed.length < 220) {
    return {
      text: "已达到单轮最大执行步数上限。",
      error: false,
    };
  }

  const stoppedRetrying =
    /^I stopped retrying because I kept running\s+`?([A-Za-z0-9_.-]+)`?\s+(\d+)\s+times without making progress/i.exec(
      trimmed,
    );
  if (stoppedRetrying) {
    const toolLabel = toolDisplayLabel(stoppedRetrying[1]!);
    const count = stoppedRetrying[2]!;
    return {
      text: `已停止重试：连续执行「${toolLabel}」${count} 次但未取得进展。`,
      error: false,
    };
  }

  const ollamaSmallContext =
    /^Ollama loaded\s+.+?\s+with only\s+(\d+)\s+tokens of runtime context/i.exec(trimmed);
  if (ollamaSmallContext) {
    return {
      text: `Ollama 加载该模型时的运行时上下文仅 ${ollamaSmallContext[1]} Token，不足以完成当前对话，请调大 Ollama 上下文窗口后重试。`,
      error: false,
    };
  }

  if (
    /^Stopped waiting for another Hermes process on this session\.\s*Your message was not processed\.?$/i.test(
      trimmed,
    )
  ) {
    return {
      text: "已停止等待该会话上的另一个 Hermes 进程，你的消息未被处理，请稍后重试。",
      error: false,
    };
  }

  if (
    /^(?:⚠️?\s*)?(?:\*\*)?Thinking Budget Exhausted(?:\*\*)?/i.test(trimmed) ||
    /exhausted its thinking budget/i.test(trimmed)
  ) {
    return {
      text: "模型思考额度已耗尽，本轮未能输出正文回复。可以重试、降低思考深度或切换模型。",
      error: false,
    };
  }

  if (/^(?:⚠️?\s*)?(?:\*\*)?Context window full(?:\*\*)?/i.test(trimmed)) {
    return {
      text: "对话上下文窗口已满，请先执行 /compress 压缩上下文或新建对话后重试。",
      error: false,
    };
  }

  if (/^(?:⚠️?\s*)?(?:\*\*)?Response Stopped\s*[—–-]\s*Repetition Detected(?:\*\*)?/i.test(trimmed)) {
    return {
      text: "模型输出陷入重复循环，已自动停止。可以重新发送消息，或切换模型后重试。",
      error: false,
    };
  }

  return null;
}

/**
 * Resolve display-layer system boundary replacement for a message row.
 * Covers both explicit `displayKind` markers and untyped legacy rows.
 */
export function resolveSystemBoundaryNotice(
  text: string | undefined | null,
  displayKind?: unknown,
): LocalizedSystemBoundary | null {
  if (displayKind === "content_refused") {
    return { text: CONTENT_REFUSED_TEXT_ZH, error: false };
  }

  const known = localizeKnownCoreBoundaryText(text);
  if (known) return known;

  if (displayKind === "failed_turn") {
    const trimmed = text?.trim();
    return {
      text: trimmed && /[\u4e00-\u9fff]/.test(trimmed) ? trimmed : "本轮回复未完成，请确认后重新发送。",
      error: false,
    };
  }

  return null;
}
