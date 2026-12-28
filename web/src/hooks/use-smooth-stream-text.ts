import { useEffect, useRef, useState } from "react";

const TARGET_LAG_SEC = 0.18;
const FAST_CATCHUP_LAG_SEC = 0.08;
const FAST_CATCHUP_THRESHOLD = 400;
const MIN_CHARS_PER_SEC = 55;
const MAX_CHARS_PER_SEC = 4000;
const INITIAL_EMA_CHARS_PER_SEC = 180;
const MIN_FRAME_DT_MS = 4;
const MAX_FRAME_DT_MS = 50;
const MAX_WORD_LOOKAHEAD = 6;
const MAX_LINK_LOOKAHEAD = 60;
const MAX_LINK_TOTAL_LEN = 80;
const MAX_MATH_LOOKAHEAD = 24;
const MAX_FENCE_HEADER_LOOKAHEAD = 48;
const MAX_TABLE_SEP_LOOKAHEAD = 120;

interface GraphemeSegmenterLike {
  segment(input: string): Iterable<{ index: number; segment: string }>;
}

let cachedSegmenter: GraphemeSegmenterLike | null | undefined;

function getGraphemeSegmenter(): GraphemeSegmenterLike | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  try {
    const IntlWithSegmenter = Intl as unknown as {
      Segmenter?: new (
        locale?: string,
        options?: { granularity: "grapheme" },
      ) => GraphemeSegmenterLike;
    };
    cachedSegmenter =
      typeof IntlWithSegmenter.Segmenter === "function"
        ? new IntlWithSegmenter.Segmenter(undefined, { granularity: "grapheme" })
        : null;
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isAsciiWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

/**
 * Align `target` onto a safe grapheme cluster boundary >= `target` using a
 * bounded local window around `target` (O(1) per frame, never splits UTF-16
 * surrogate pairs or ZWJ emoji sequences).
 */
function alignToGraphemeBoundary(text: string, target: number): number {
  if (target <= 0) return 0;
  if (target >= text.length) return text.length;

  const segmenter = getGraphemeSegmenter();
  if (!segmenter) {
    // Fallback without Intl.Segmenter: never split a surrogate pair.
    if (
      isHighSurrogate(text.charCodeAt(target - 1)) &&
      isLowSurrogate(text.charCodeAt(target))
    ) {
      return Math.min(text.length, target + 1);
    }
    return target;
  }

  let winStart = Math.max(0, target - 16);
  // Avoid starting the local window on a trailing low surrogate or ZWJ joiner.
  while (winStart > 0 && isLowSurrogate(text.charCodeAt(winStart))) {
    winStart -= 1;
  }
  const winEnd = Math.min(text.length, target + 32);
  const slice = text.slice(winStart, winEnd);
  const relTarget = target - winStart;

  for (const seg of segmenter.segment(slice)) {
    const segEnd = seg.index + seg.segment.length;
    if (segEnd >= relTarget) {
      return Math.min(text.length, winStart + segEnd);
    }
  }
  return target;
}

function snapCodeFenceHeader(text: string, target: number): number {
  const lineStart = text.lastIndexOf("\n", target - 1) + 1;
  let i = lineStart;
  let indent = 0;
  while (i < text.length && indent < 3 && (text[i] === " " || text[i] === "\t")) {
    i += 1;
    indent += 1;
  }
  const marker = text[i];
  if (marker !== "`" && marker !== "~") return target;
  let run = 0;
  while (i + run < text.length && text[i + run] === marker) run += 1;
  if (run < 3) return target;

  const lineEnd = text.indexOf("\n", i + run);
  if (lineEnd !== -1 && lineEnd >= target && lineEnd - target <= MAX_FENCE_HEADER_LOOKAHEAD) {
    return lineEnd + 1;
  }
  return target;
}

const TABLE_SEP_LINE_RE =
  /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/;

function snapTableSeparatorLine(text: string, target: number): number {
  const lineStart = text.lastIndexOf("\n", target - 1) + 1;
  const lineEnd = text.indexOf("\n", target);
  if (lineEnd === -1 || lineEnd - target > MAX_TABLE_SEP_LOOKAHEAD) return target;
  const line = text.slice(lineStart, lineEnd);
  if (line.includes("|") && line.includes("-") && TABLE_SEP_LINE_RE.test(line)) {
    return lineEnd + 1;
  }
  return target;
}

function snapInlineDelimiterRun(text: string, currentLen: number, target: number): number {
  if (target <= 0 || target >= text.length) return target;

  // Never split `\(`, `\)`, `\[`, `\]`.
  if (text[target - 1] === "\\" && "()[]".includes(text[target]!)) {
    target += 1;
  }

  // Never split contiguous emphasis / code / math delimiter runs (`**`, `~~`, `` `` ``, `$$`).
  const prev = text[target - 1];
  if (prev === "*" || prev === "_" || prev === "~" || prev === "`" || prev === "$") {
    while (target < text.length && text[target] === prev) {
      target += 1;
    }
  }

  // If a short inline math span `\(...\)` or `$$...$$` opens right before `target`
  // and already closes within a small lookahead on the same line, reveal it atomically.
  const lineStart = text.lastIndexOf("\n", target - 1) + 1;
  const scanFrom = Math.max(lineStart, target - MAX_MATH_LOOKAHEAD);
  const inlineTexOpen = text.lastIndexOf("\\(", target - 1);
  if (inlineTexOpen >= scanFrom) {
    const close = text.indexOf("\\)", inlineTexOpen + 2);
    if (close !== -1 && close >= target - 1 && close - target <= MAX_MATH_LOOKAHEAD) {
      const nl = text.indexOf("\n", inlineTexOpen);
      if (nl === -1 || nl > close) {
        return close + 2;
      }
    }
  }

  const blockMathOpen = text.lastIndexOf("$$", target - 1);
  if (blockMathOpen >= scanFrom && blockMathOpen >= currentLen - 2) {
    const close = text.indexOf("$$", blockMathOpen + 2);
    if (close !== -1 && close >= target - 1 && close - target <= MAX_MATH_LOOKAHEAD) {
      const nl = text.indexOf("\n", blockMathOpen);
      if (nl === -1 || nl > close) {
        return close + 2;
      }
    }
  }

  return target;
}

function snapShortMarkdownLink(text: string, currentLen: number, target: number): number {
  if (target <= 0 || target >= text.length) return target;
  const lineStart = text.lastIndexOf("\n", target - 1) + 1;
  const searchFrom = Math.max(lineStart, target - MAX_LINK_LOOKAHEAD);
  const openBracket = text.lastIndexOf("[", target - 1);
  if (openBracket < searchFrom) return target;

  // Include optional image `!` prefix.
  const tokenStart = openBracket > 0 && text[openBracket - 1] === "!" ? openBracket - 1 : openBracket;
  const closeBracket = text.indexOf("](", openBracket + 1);
  if (closeBracket === -1 || closeBracket - openBracket > MAX_LINK_LOOKAHEAD) return target;

  const nlBeforeMid = text.indexOf("\n", openBracket);
  if (nlBeforeMid !== -1 && nlBeforeMid < closeBracket) return target;

  const closeParen = text.indexOf(")", closeBracket + 2);
  if (closeParen === -1) return target;
  if (closeParen < target) return target; // Already past the link.

  const nlInside = text.indexOf("\n", closeBracket + 2);
  if (nlInside !== -1 && nlInside < closeParen) return target;

  const linkEnd = closeParen + 1;
  if (linkEnd - tokenStart > MAX_LINK_TOTAL_LEN) return target;

  // Reveal the full short link atomically when it fits within our frame lookahead,
  // or pause cleanly right before `[` if it still guarantees forward progress.
  if (linkEnd - target <= MAX_LINK_LOOKAHEAD) {
    return linkEnd;
  }
  if (tokenStart > currentLen) {
    return tokenStart;
  }
  return target;
}

/**
 * Snap a proposed cursor position onto a clean grapheme, word, and Markdown
 * construct boundary while strictly guaranteeing forward progress (`> currentLen`).
 */
export function snapRevealBoundary(
  text: string,
  currentLen: number,
  rawTargetLen: number,
): number {
  if (currentLen >= text.length) return text.length;
  let target = Math.min(text.length, Math.max(currentLen + 1, rawTargetLen));
  if (target >= text.length) return text.length;

  target = alignToGraphemeBoundary(text, target);
  if (target >= text.length) return text.length;

  // For ASCII/Latin words with multi-char steps, finish short word tails so words
  // do not visibly tear in half. CJK characters are untouched and flow char-by-char.
  if (
    target - currentLen >= 3 &&
    isAsciiWordChar(text[target - 1]) &&
    isAsciiWordChar(text[target])
  ) {
    let end = target;
    const limit = Math.min(text.length, target + MAX_WORD_LOOKAHEAD);
    while (end < limit && isAsciiWordChar(text[end])) {
      end += 1;
    }
    if (end === text.length || !isAsciiWordChar(text[end])) {
      target = end;
    }
  }

  target = snapCodeFenceHeader(text, target);
  target = snapTableSeparatorLine(text, target);
  target = snapInlineDelimiterRun(text, currentLen, target);
  target = snapShortMarkdownLink(text, currentLen, target);
  target = alignToGraphemeBoundary(text, target);

  if (target <= currentLen) {
    return alignToGraphemeBoundary(text, Math.min(text.length, currentLen + 1));
  }
  return Math.min(text.length, target);
}

/**
 * Compute how many characters to reveal in the current frame based on backlog
 * depth, measured arrival rate, and frame delta time (60Hz / 120Hz invariant).
 */
export function computeRevealStep(
  backlog: number,
  dtMs: number,
  emaCharsPerSec: number,
  carry: number,
): { step: number; nextCarry: number } {
  if (backlog <= 0) return { step: 0, nextCarry: 0 };
  const clampedDtMs = Math.min(MAX_FRAME_DT_MS, Math.max(MIN_FRAME_DT_MS, dtMs));
  const lagTargetSec =
    backlog > FAST_CATCHUP_THRESHOLD ? FAST_CATCHUP_LAG_SEC : TARGET_LAG_SEC;
  const rawRate = Math.max(
    MIN_CHARS_PER_SEC,
    emaCharsPerSec * 1.05,
    backlog / lagTargetSec,
  );
  const drainRate = Math.min(MAX_CHARS_PER_SEC, rawRate);
  const exactChars = drainRate * (clampedDtMs / 1000) + carry;
  const whole = Math.floor(exactChars);
  if (whole >= backlog) {
    return { step: backlog, nextCarry: 0 };
  }
  return { step: whole, nextCarry: exactChars - whole };
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

function hasAnimationFrame(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function" &&
    typeof window.cancelAnimationFrame === "function"
  );
}

/**
 * Pure presentation-layer adaptive rAF reveal cursor for streaming assistant text.
 *
 * - Never mutates canonical store text (copy/search/stats/dedup always read full text).
 * - Preserves 0ms TTFT on initial mount (starts at `targetText.length`) and smoothly
 *   drains subsequent bursty chunks across 60Hz–120Hz frames.
 * - Snaps instantaneously (0ms added tail latency) on `streaming === false`,
 *   `document.hidden === true`, `prefers-reduced-motion: reduce`, `resetKey` change,
 *   or non-prefix text rewrites.
 */
export function useSmoothStreamingText(
  targetText: string,
  streaming: boolean,
  resetKey?: string,
): string {
  const [displayedLen, setDisplayedLen] = useState<number>(() => targetText.length);

  const stateRef = useRef({
    targetText,
    displayedLen: targetText.length,
    streaming,
    resetKey,
    emaCharsPerSec: INITIAL_EMA_CHARS_PER_SEC,
    lastGrowthTs: 0,
    lastFrameTs: 0,
    carry: 0,
    rafId: null as number | null,
  });

  const prevTarget = stateRef.current.targetText;
  const prevResetKey = stateRef.current.resetKey;
  const resetKeyChanged = prevResetKey !== resetKey;
  const isPrefixContinuation =
    !resetKeyChanged &&
    targetText.length >= prevTarget.length &&
    targetText.startsWith(prevTarget);

  const shouldSnapNow =
    !streaming ||
    !hasAnimationFrame() ||
    isDocumentHidden() ||
    prefersReducedMotion() ||
    resetKeyChanged ||
    !isPrefixContinuation ||
    targetText.length <= stateRef.current.displayedLen;

  // Synchronously track target growth rate and snap conditions before commit so
  // non-streaming / hidden / reduced-motion / non-prefix updates have 0ms lag.
  if (targetText !== prevTarget || resetKeyChanged || stateRef.current.streaming !== streaming) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (isPrefixContinuation && targetText.length > prevTarget.length && streaming) {
      const added = targetText.length - prevTarget.length;
      if (stateRef.current.lastGrowthTs > 0) {
        const elapsedSec = (now - stateRef.current.lastGrowthTs) / 1000;
        if (elapsedSec >= 0.015 && elapsedSec <= 1.5) {
          const observed = Math.min(2500, Math.max(MIN_CHARS_PER_SEC, added / elapsedSec));
          stateRef.current.emaCharsPerSec =
            stateRef.current.emaCharsPerSec * 0.65 + observed * 0.35;
        }
      }
      stateRef.current.lastGrowthTs = now;
    } else if (resetKeyChanged || !isPrefixContinuation || !streaming) {
      stateRef.current.emaCharsPerSec = INITIAL_EMA_CHARS_PER_SEC;
      stateRef.current.lastGrowthTs = 0;
      stateRef.current.carry = 0;
    }

    stateRef.current.targetText = targetText;
    stateRef.current.resetKey = resetKey;
    stateRef.current.streaming = streaming;
  }

  const effectiveDisplayedLen = shouldSnapNow
    ? targetText.length
    : Math.min(stateRef.current.displayedLen, targetText.length);
  stateRef.current.displayedLen = effectiveDisplayedLen;

  useEffect(() => {
    const st = stateRef.current;

    const cancelLoop = () => {
      if (st.rafId !== null) {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = null;
      }
      st.lastFrameTs = 0;
    };

    if (shouldSnapNow || effectiveDisplayedLen >= targetText.length) {
      cancelLoop();
      if (displayedLen !== targetText.length) {
        st.displayedLen = targetText.length;
        st.carry = 0;
        setDisplayedLen(targetText.length);
      }
      return;
    }

    const tick = (now: number) => {
      st.rafId = null;
      if (!st.streaming || isDocumentHidden() || prefersReducedMotion()) {
        st.displayedLen = st.targetText.length;
        st.carry = 0;
        st.lastFrameTs = 0;
        setDisplayedLen(st.targetText.length);
        return;
      }

      const target = st.targetText;
      const cur = Math.min(st.displayedLen, target.length);
      const backlog = target.length - cur;
      if (backlog <= 0) {
        st.carry = 0;
        st.lastFrameTs = 0;
        return;
      }

      const dtMs = st.lastFrameTs > 0 ? now - st.lastFrameTs : 16.67;
      st.lastFrameTs = now;

      const { step, nextCarry } = computeRevealStep(
        backlog,
        dtMs,
        st.emaCharsPerSec,
        st.carry,
      );
      st.carry = nextCarry;

      if (step > 0) {
        const nextLen =
          cur + step >= target.length
            ? target.length
            : snapRevealBoundary(target, cur, cur + step);
        st.displayedLen = nextLen;
        setDisplayedLen(nextLen);
        if (nextLen >= target.length) {
          st.carry = 0;
          st.lastFrameTs = 0;
          return;
        }
      }

      st.rafId = window.requestAnimationFrame(tick);
    };

    if (st.rafId === null) {
      st.rafId = window.requestAnimationFrame(tick);
    }

    const handleVisibilityChange = () => {
      if (isDocumentHidden()) {
        cancelLoop();
        st.displayedLen = st.targetText.length;
        st.carry = 0;
        setDisplayedLen(st.targetText.length);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [displayedLen, effectiveDisplayedLen, shouldSnapNow, targetText]);

  // Always cancel any pending animation frame on unmount.
  useEffect(() => {
    return () => {
      const st = stateRef.current;
      if (st.rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = null;
      }
    };
  }, []);

  return effectiveDisplayedLen >= targetText.length
    ? targetText
    : targetText.slice(0, effectiveDisplayedLen);
}
