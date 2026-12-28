import { useEffect, useLayoutEffect, useRef, useState } from "react";

const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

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

// Initial mount burst thresholds (P1-3):
// - Short first chunks (<= 24 chars) render immediately (0ms TTFT).
// - Medium first bursts (25..600 chars, e.g. 150-char first delta when
//   <MessageText> mounts on first text) show a grapheme-safe prefix immediately
//   (0ms TTFT) and smoothly reveal the rest over rAF.
// - Long existing streams (> 600 chars, e.g. switching into an in-progress
//   session) snap immediately so we never replay already-written history.
const INITIAL_BURST_MIN_LEN = 24;
const INITIAL_BURST_MAX_LEN = 600;
const INITIAL_BURST_PREFIX_LEN = 12;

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
 * Characters guaranteed to have Grapheme_Cluster_Break=Other, Emoji=No,
 * Extended_Pictographic=No, InCB=None (so two adjacent anchors ALWAYS break
 * and reset all stateful UAX #29 rules: RI flag parity, ZWJ, keycaps, Indic,
 * Hangul, CR/LF). Note ASCII digits, `#`, and `*` are intentionally excluded
 * because they participate in keycap emoji sequences (`1️⃣`, `#️⃣`, `*️⃣`).
 */
function isSafeGraphemeAnchor(code: number): boolean {
  return (
    code === 0x20 || // space
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x4e00 && code <= 0x9fff) // BMP CJK Unified Ideographs
  );
}

function isGuaranteedGraphemeBreakBefore(text: string, idx: number): boolean {
  if (idx <= 0 || idx >= text.length) return true;
  const prev = text.charCodeAt(idx - 1);
  // UAX #29 GB4: Control (LF / TAB) ÷ Any.
  if (prev === 0x0a || prev === 0x09) return true;
  const cur = text.charCodeAt(idx);
  return isSafeGraphemeAnchor(prev) && isSafeGraphemeAnchor(cur);
}

/**
 * Align `target` onto an exact UAX #29 grapheme cluster boundary >= `target`.
 *
 * - O(1) fast path for ordinary ASCII letters / spaces / CJK ideographs.
 * - For emoji, Regional Indicator flag runs (`🇨🇳...`), long ZWJ sequences
 *   (`👩‍...💻`), keycaps, combining marks, etc., walks back to a guaranteed
 *   UAX #29 state reset boundary and extends forward until the cluster
 *   containing `target` closes cleanly, preserving exact RI parity and never
 *   splitting surrogate pairs or long ZWJ clusters.
 */
function alignToGraphemeBoundary(text: string, target: number): number {
  if (target <= 0) return 0;
  if (target >= text.length) return text.length;
  if (isGuaranteedGraphemeBreakBefore(text, target)) return target;

  const segmenter = getGraphemeSegmenter();
  if (!segmenter) {
    if (
      isHighSurrogate(text.charCodeAt(target - 1)) &&
      isLowSurrogate(text.charCodeAt(target))
    ) {
      return Math.min(text.length, target + 1);
    }
    return target;
  }

  // Walk backwards to a guaranteed grapheme-break boundary so Regional
  // Indicator pair parity and long ZWJ/combining prefixes are always exact.
  let winStart = target - 1;
  while (winStart > 0 && !isGuaranteedGraphemeBreakBefore(text, winStart)) {
    winStart -= 1;
  }

  let lookahead = 32;
  for (;;) {
    let winEnd = Math.min(text.length, target + lookahead);
    // Never terminate the segmenter slice between a UTF-16 high and low surrogate:
    // an unpaired trailing high surrogate breaks UAX #29 GB11 ZWJ chains and creates
    // a spurious cluster boundary right before the lone surrogate (P1-3).
    if (
      winEnd < text.length &&
      isHighSurrogate(text.charCodeAt(winEnd - 1)) &&
      isLowSurrogate(text.charCodeAt(winEnd))
    ) {
      winEnd += 1;
    }

    const slice = text.slice(winStart, winEnd);
    const relTarget = target - winStart;

    let resolved: number | null = null;
    for (const seg of segmenter.segment(slice)) {
      const segEnd = seg.index + seg.segment.length;
      if (segEnd >= relTarget) {
        const absEnd = winStart + segEnd;
        const closedInsideWindow =
          winEnd === text.length ||
          (absEnd < winEnd &&
            text.charCodeAt(absEnd - 1) !== 0x200d &&
            (isGuaranteedGraphemeBreakBefore(text, absEnd) || winEnd - absEnd >= 4));
        if (closedInsideWindow) {
          resolved = Math.min(text.length, absEnd);
        }
        break;
      }
    }

    if (resolved !== null) return resolved;
    if (winEnd >= text.length) return text.length;
    lookahead *= 2;
  }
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

/**
 * Find the matching closing `)` for a Markdown link destination starting at
 * `from` (immediately after `](`), balancing nested parentheses (e.g.
 * `[t](a(b)c)`), respecting backslash escapes (e.g. `[t](a\)b)`), and handling
 * angle-bracketed destinations (`[t](<a)b>)`).
 */
function findBalancedLinkCloseParen(text: string, from: number, maxEnd: number): number {
  let i = from;
  while (i < maxEnd && (text[i] === " " || text[i] === "\t")) i += 1;

  if (i < maxEnd && text[i] === "<") {
    i += 1;
    let escaped = false;
    while (i < maxEnd) {
      const ch = text[i]!;
      if (ch === "\n") return -1;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === ">") {
        i += 1;
        while (i < maxEnd && (text[i] === " " || text[i] === "\t")) i += 1;
        return i < maxEnd && text[i] === ")" ? i : -1;
      }
      i += 1;
    }
    return -1;
  }

  let depth = 0;
  let escaped = false;
  while (i < maxEnd) {
    const ch = text[i]!;
    if (ch === "\n") return -1;
    if (escaped) {
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      if (depth === 0) return i;
      depth -= 1;
    }
    i += 1;
  }
  return -1;
}

function snapShortMarkdownLink(text: string, currentLen: number, target: number): number {
  if (target <= 0 || target >= text.length) return target;
  const lineStart = text.lastIndexOf("\n", target - 1) + 1;
  const searchFrom = Math.max(lineStart, target - MAX_LINK_LOOKAHEAD);
  const openBracket = text.lastIndexOf("[", target - 1);
  if (openBracket < searchFrom) return target;

  // Include optional image `!` prefix.
  const tokenStart =
    openBracket > 0 && text[openBracket - 1] === "!" ? openBracket - 1 : openBracket;
  const closeBracket = text.indexOf("](", openBracket + 1);
  if (closeBracket === -1 || closeBracket - openBracket > MAX_LINK_LOOKAHEAD) return target;

  const nlBeforeMid = text.indexOf("\n", openBracket);
  if (nlBeforeMid !== -1 && nlBeforeMid < closeBracket) return target;

  const maxEnd = Math.min(text.length, tokenStart + MAX_LINK_TOTAL_LEN);
  const closeParen = findBalancedLinkCloseParen(text, closeBracket + 2, maxEnd);
  if (closeParen === -1) return target;
  if (closeParen < target) return target; // Already past the link.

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

function computeInitialRevealLen(targetText: string, streaming: boolean): number {
  if (
    !streaming ||
    !hasAnimationFrame() ||
    isDocumentHidden() ||
    prefersReducedMotion() ||
    targetText.length <= INITIAL_BURST_MIN_LEN ||
    targetText.length > INITIAL_BURST_MAX_LEN
  ) {
    return targetText.length;
  }
  return snapRevealBoundary(targetText, 0, INITIAL_BURST_PREFIX_LEN);
}

interface CursorSnapshot {
  len: number;
  anchorText: string;
  anchorKey: string | undefined;
}

interface CommittedStreamState {
  initialized: boolean;
  targetText: string;
  displayedLen: number;
  streaming: boolean;
  resetKey: string | undefined;
  emaCharsPerSec: number;
  lastGrowthTs: number;
  lastFrameTs: number;
  carry: number;
  rafId: number | null;
}

/**
 * Pure presentation-layer adaptive rAF reveal cursor for streaming assistant text.
 *
 * - Never mutates canonical store text (copy/search/stats/dedup always read full text).
 * - Render phase is strictly pure (zero ref reads or writes) so React 19 concurrent
 *   transitions that suspend or abort can never corrupt or stall the committed cursor.
 * - Preserves 0ms TTFT on initial mount (short chunks reveal immediately; first-burst
 *   mounts of 25..600 chars show a grapheme-safe prefix immediately and smoothly drain
 *   the remainder; >600-char existing streams snap immediately without history replay).
 * - Snaps instantaneously (0ms added tail latency) on `streaming === false`,
 *   `document.hidden === true`, `prefers-reduced-motion: reduce`, `resetKey` change,
 *   or non-prefix text rewrites.
 */
export function useSmoothStreamingText(
  targetText: string,
  streaming: boolean,
  resetKey?: string,
): string {
  const [cursor, setCursor] = useState<CursorSnapshot>(() => ({
    len: computeInitialRevealLen(targetText, streaming),
    anchorText: targetText,
    anchorKey: resetKey,
  }));

  const stateRef = useRef<CommittedStreamState>({
    initialized: false,
    targetText: "",
    displayedLen: 0,
    streaming: false,
    resetKey: undefined,
    emaCharsPerSec: INITIAL_EMA_CHARS_PER_SEC,
    lastGrowthTs: 0,
    lastFrameTs: 0,
    carry: 0,
    rafId: null,
  });

  // Pure render derivation: only reads props and React state.
  const resetKeyChanged = cursor.anchorKey !== resetKey;
  const isPrefixContinuation =
    !resetKeyChanged &&
    targetText.length >= cursor.anchorText.length &&
    targetText.startsWith(cursor.anchorText);

  const shouldSnapInRender =
    !streaming ||
    !hasAnimationFrame() ||
    isDocumentHidden() ||
    prefersReducedMotion() ||
    resetKeyChanged ||
    !isPrefixContinuation ||
    targetText.length <= cursor.len;

  const visibleLen = shouldSnapInRender
    ? targetText.length
    : Math.min(cursor.len, targetText.length);

  // Publish committed props into the rAF loop strictly after React commits,
  // preventing aborted/suspended concurrent renders from mutating shared refs.
  useIsomorphicLayoutEffect(() => {
    const st = stateRef.current;

    const cancelLoop = () => {
      if (st.rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = null;
      }
      st.lastFrameTs = 0;
    };

    const syncCursorToEnd = () => {
      cancelLoop();
      st.displayedLen = targetText.length;
      st.carry = 0;
      setCursor((prev) =>
        prev.len === targetText.length &&
        prev.anchorText === targetText &&
        prev.anchorKey === resetKey
          ? prev
          : { len: targetText.length, anchorText: targetText, anchorKey: resetKey },
      );
    };

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();

    if (!st.initialized) {
      st.initialized = true;
      st.targetText = targetText;
      st.resetKey = resetKey;
      st.streaming = streaming;
      st.displayedLen = visibleLen;
      st.lastGrowthTs = streaming && targetText.length > 0 ? now : 0;
    } else {
      const committedKeyChanged = st.resetKey !== resetKey;
      const committedPrefix =
        !committedKeyChanged &&
        targetText.length >= st.targetText.length &&
        targetText.startsWith(st.targetText);

      if (committedPrefix && targetText.length > st.targetText.length && streaming) {
        const added = targetText.length - st.targetText.length;
        if (st.lastGrowthTs > 0) {
          const elapsedSec = (now - st.lastGrowthTs) / 1000;
          if (elapsedSec >= 0.015 && elapsedSec <= 1.5) {
            const observed = Math.min(
              2500,
              Math.max(MIN_CHARS_PER_SEC, added / elapsedSec),
            );
            st.emaCharsPerSec = st.emaCharsPerSec * 0.65 + observed * 0.35;
          }
        }
        st.lastGrowthTs = now;
      } else if (committedKeyChanged || !committedPrefix || !streaming) {
        st.emaCharsPerSec = INITIAL_EMA_CHARS_PER_SEC;
        st.lastGrowthTs = 0;
        st.carry = 0;
      }

      st.targetText = targetText;
      st.resetKey = resetKey;
      st.streaming = streaming;

      if (committedKeyChanged || !committedPrefix) {
        syncCursorToEnd();
        return;
      }
    }

    if (
      !streaming ||
      !hasAnimationFrame() ||
      isDocumentHidden() ||
      prefersReducedMotion() ||
      st.displayedLen >= targetText.length
    ) {
      syncCursorToEnd();
      return;
    }

    const tick = (frameNow: number) => {
      st.rafId = null;
      if (!st.streaming || isDocumentHidden() || prefersReducedMotion()) {
        st.displayedLen = st.targetText.length;
        st.carry = 0;
        st.lastFrameTs = 0;
        setCursor({
          len: st.targetText.length,
          anchorText: st.targetText,
          anchorKey: st.resetKey,
        });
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

      const dtMs = st.lastFrameTs > 0 ? frameNow - st.lastFrameTs : 16.67;
      st.lastFrameTs = frameNow;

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
        setCursor({
          len: nextLen,
          anchorText: target,
          anchorKey: st.resetKey,
        });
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
  }, [targetText, streaming, resetKey]);

  // Snap immediately on document hide or reduced-motion toggle, and cancel rAF on unmount.
  useEffect(() => {
    const snapCommittedToEnd = () => {
      const st = stateRef.current;
      if (st.rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = null;
      }
      st.lastFrameTs = 0;
      st.carry = 0;
      if (st.displayedLen < st.targetText.length) {
        st.displayedLen = st.targetText.length;
        setCursor({
          len: st.targetText.length,
          anchorText: st.targetText,
          anchorKey: st.resetKey,
        });
      }
    };

    const handleVisibilityChange = () => {
      if (isDocumentHidden()) snapCommittedToEnd();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    let mediaQuery: MediaQueryList | null = null;
    const handleMotionChange = () => {
      if (prefersReducedMotion()) snapCommittedToEnd();
    };
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      try {
        mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        mediaQuery.addEventListener?.("change", handleMotionChange);
      } catch {
        mediaQuery = null;
      }
    }

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      mediaQuery?.removeEventListener?.("change", handleMotionChange);
      const st = stateRef.current;
      if (st.rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = null;
      }
      st.lastFrameTs = 0;
    };
  }, []);

  return visibleLen >= targetText.length ? targetText : targetText.slice(0, visibleLen);
}
