import { useEffect, useRef, useState } from "react";

/** 定稿态最多回看最后 12 句进行规则打分（0 LLM 调用）。 */
export const THINKING_HEADLINE_LOOKBACK = 12;

/** 流式思考切换标题的最小驻留时长（ms），避免逐字或高频抖动。 */
export const THINKING_HEADLINE_DWELL_MS = 1500;

const HEADLINE_MAX_WIDTH = 64;
const HEADLINE_MIN_WIDTH = 6;
const SETTLE_MIN_WIDTH = 12;
const HEADLINE_SCAN_CHARS = 6000;

const IS_PURE_HEADING_RE = /^\*\*[^*]+\*\*$/;
const SENTENCE_END_RE = /[。！？]|[.!?…](?=\s|$)/g;
const ABBREVIATION_RE = /(?:^|[\s(（])(?:e\.g|i\.e|vs|etc|cf|approx)\.$/i;
const LIST_MARK_RE = /^\s*(?:[-*+•·]|\d{1,3}[.)、]|[(（]\d{1,3}[)）])\s+/;
const LEADING_FILLER_RE =
  /^(?:好的?|好吧|行|嗯+|哦+|噢|啊|呃|那么?|所以|然后|接下来|现在|首先|其次|另外|此外|不过|但是?|等等|对了|okay|ok|alright|all right|hmm+|um+|uh+|well|wait|so|now|right|great|good|oh|ah|yes|yeah|first|next|then|also|actually|anyway)\s*[，,、。．.！!：:；;—–-]+\s*/i;
const TRAILING_PUNCT_RE = /[\s,，、:：;；\-–—(（。！？.!?]+$/;

/** 空泛过渡句 / 下一步动手口头禅：跳过，不让折叠标题沦为“让我来写代码”。 */
const TRANSITION_RE =
  /^(?:(?:actually|ok(?:ay)?|so|alright|right|now|first|then|wait|good|great|fine|perfect)[,.!:]?\s+)?(?:let me|let's|let us|now\b|i'll|i will|i'm going to|i am going to|i need to|i should|i must|we need to|we should|next\b|then\b|time to|ready to|proceed|go ahead|done\b|write\b|run\b|read\b|edit\b|check\b|look at\b|apply\b|implement\b|do (?:it|the|that|this)|wrap up|all good|好[的吧]?(?:[，,。！]|$)|行[，,。]|开始|现在|接下来|然后|下一步|下面(?:我|来|先)|最后|先(?:读|看|跑|改|写|查|测|试|做|确认|检查)|再(?:读|看|跑|改|写|查|测|试|做|确认)|我(?:先|来|去|再|要|需要|得|应该|会)?(?:读|看|跑|改|写|查|测|试|做|开始|动手|运行|执行|编辑|实现|更新|检查|确认|验证)|让我|动手|写(?:吧|代码|入|进|一下)|改(?:吧|一下)|跑(?:一下|测试|吧)|收尾)/i;

/** 根因 / 判断 / 结论句：高优先级提炼为标题。 */
const FINDING_RE =
  /(?:\b(?:so the|so it'?s|so this|so that's|that means|this means|which means|the (?:issue|problem|bug|cause|culprit|reason|error|failure|root cause) (?:is|was|here is|lies)|root cause|turns out|that's why|that is why|therefore|thus|hence|the fix is|the solution is|confirmed|it's because|is because|was because|i'll go with|i'll use|i decided|decision:|conclusion:|the plan is|plan:)\b)|所以|因此|原来|问题(?:就)?(?:出)?在|问题是|根因|根本原因|原因是|原因在|关键是|关键在|说明|意味着|也就是说|结论|判断|确认了|定位到|发现|看来|果然|就是因为|我倾向|决定|方案是|最小改动是|核心是/i;

/** 旁枝补充句。 */
const SIDE_RE =
  /^(?:also|additionally|another|note\b|one (?:more|consideration|thing)|btw|by the way|plus\b|and\b|but\b|however\b|另外|同时|还有|顺便|此外|注意[:：]|并且|而且|但是?)/i;

/** 开放式自问句。 */
const QUESTION_RE =
  /[?？]$|^(?:should i|do i|does it|is it|is there|are there|can i|could i|would|要不要|是否|需不需要|该不该)|吗$/i;

/** 规则/系统提示复述：绝不能暴露到折叠标题。 */
const RULE_RE =
  /\b(?:(?:the|my|system|these|those)\s+)?(?:instructions?|system prompt|guidelines?|rules?|policy)\s+(?:say|says|said|state|states|require|requires|tell|tells|is clear|are clear)\b|\bper (?:the )?(?:instructions?|system prompt|guidelines?|rules?)\b|\baccording to (?:the |my )?(?:instructions?|system prompt|guidelines?|rules?)\b|按(?:照)?(?:规则|指令|规矩|系统提示)|(?:规则|指令|规矩|系统提示词?)(?:说|要求|写着|规定|里说|明确)|根据(?:规则|指令|规矩)/i;

const QUOTED_RE = /["“「『'‘][^"”」』'’]{8,}["”」』'’]/;
const INWORD_APOSTROPHE_RE = /(\p{L})['’](\p{L})/gu;

function isWideChar(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6)
  );
}

function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += isWideChar(ch) ? 2 : 1;
  return width;
}

function headingTextOf(line: string): string {
  const trimmed = line.trim();
  if (IS_PURE_HEADING_RE.test(trimmed)) return trimmed.slice(2, -2).trim();
  const mdHeading = /^#{1,6}\s+(\S.*)$/.exec(trimmed);
  return mdHeading ? mdHeading[1]!.trim() : "";
}

interface TailBlock {
  line: string;
  code: boolean;
  open: boolean;
}

function extractTailBlocks(text: string): TailBlock[] {
  let raw = String(text ?? "").replace(/\r\n?/g, "\n");
  let insideCode = false;

  if (raw.length > HEADLINE_SCAN_CHARS) {
    const head = raw.slice(0, raw.length - HEADLINE_SCAN_CHARS);
    raw = raw.slice(-HEADLINE_SCAN_CHARS);
    const nl = raw.indexOf("\n");
    const skipped = head + (nl >= 0 ? raw.slice(0, nl) : "");
    const fenceCount = (skipped.match(/^\s*(?:```|~~~)/gm) ?? []).length;
    insideCode = fenceCount % 2 === 1;
    if (nl >= 0) {
      raw = raw.slice(nl + 1);
    } else {
      // 单行超 6,000 字符且无换行：优先从首个完整句边界之后截取；若无句末标点则跳过残缺首词。
      const firstBoundary = /[。！？]|[.!?…](?=\s|$)/.exec(raw);
      const afterBoundary = firstBoundary
        ? raw.slice(firstBoundary.index + firstBoundary[0].length).trimStart()
        : "";
      if (afterBoundary) {
        raw = afterBoundary;
      } else {
        const afterPartialWord = raw.replace(/^[^\s，,；;：:。！？.!?]+[\s，,；;：:]+/, "");
        if (afterPartialWord) raw = afterPartialWord;
      }
    }
  }

  const blocks: TailBlock[] = [];
  const lines = raw.split("\n");
  let inCodeBlock = insideCode;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*(?:```|~~~)/.test(line)) {
      inCodeBlock = !inCodeBlock;
      if (!inCodeBlock) {
        blocks.push({ line: "", code: true, open: false });
      }
      continue;
    }
    if (inCodeBlock || !line.trim()) continue;
    blocks.push({
      line,
      code: false,
      open: i === lines.length - 1,
    });
  }

  if (inCodeBlock) blocks.push({ line: "", code: true, open: false });
  return blocks;
}

interface SentencePart {
  text: string;
  ended: boolean;
}

function splitSentences(line: string): SentencePart[] {
  const parts: SentencePart[] = [];
  let start = 0;
  SENTENCE_END_RE.lastIndex = 0;

  for (let match: RegExpExecArray | null; (match = SENTENCE_END_RE.exec(line)); ) {
    if (
      match[0] === "." &&
      ABBREVIATION_RE.test(line.slice(Math.max(0, match.index - 7), match.index + 1))
    ) {
      continue;
    }
    const piece = line.slice(start, match.index).trim();
    if (piece) parts.push({ text: piece, ended: true });
    start = match.index + match[0].length;
  }

  const tail = line.slice(start).trim();
  if (tail) parts.push({ text: tail, ended: false });
  return parts;
}

function cleanSentence(raw: string): string {
  let out = raw
    .replace(LIST_MARK_RE, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

  let stripped = false;
  for (let i = 0; i < 2; i += 1) {
    const next = out.replace(LEADING_FILLER_RE, "");
    if (next === out || displayWidth(next) < HEADLINE_MIN_WIDTH) break;
    out = next;
    stripped = true;
  }
  if (stripped) out = out.replace(/^[a-z]/, (c) => c.toUpperCase());
  return out.replace(TRAILING_PUNCT_RE, "");
}

function looksLikeProse(text: string): boolean {
  if (!/\p{L}/u.test(text)) return false;
  const symbols = (text.match(/[{}[\]();=<>$\\|]/g) ?? []).length;
  return symbols <= Math.max(2, text.length * 0.12);
}

function fitHeadlineWidth(text: string): string {
  if (displayWidth(text) <= HEADLINE_MAX_WIDTH) return text;
  const chars = Array.from(text);
  let width = 0;
  let cut = 0;
  let softBreak = -1;
  let spaceBreak = -1;

  for (; cut < chars.length; cut += 1) {
    const ch = chars[cut]!;
    const cw = isWideChar(ch) ? 2 : 1;
    if (width + cw > HEADLINE_MAX_WIDTH - 1) break;
    if (width >= HEADLINE_MAX_WIDTH * 0.55) {
      if (/[，,；;：:、—–(（]/.test(ch)) softBreak = cut;
      else if (ch === " ") spaceBreak = cut;
    }
    width += cw;
  }

  if (softBreak > 0) {
    return chars.slice(0, softBreak).join("").replace(TRAILING_PUNCT_RE, "");
  }
  const end = spaceBreak > 0 ? spaceBreak : cut;
  return `${chars.slice(0, end).join("").replace(TRAILING_PUNCT_RE, "")}…`;
}

function acceptableHeadline(raw: string): { clean: string; fitted: string } | null {
  const clean = cleanSentence(raw);
  if (displayWidth(clean) < HEADLINE_MIN_WIDTH || !looksLikeProse(clean)) return null;
  return { clean, fitted: fitHeadlineWidth(clean) };
}

/**
 * 给单句思考内容打分：
 * -3: 规则/提示词复述（绝不展示）
 * -2: 长引号摘录或过短碎句
 * -1: 纯数字算式或空泛过渡句（“让我来写/好的/接下来…”）
 *  0: 旁枝补充 / 开放式自问
 * +1: 正常陈述
 * +3: 根因 / 判断 / 结论句
 */
function stripInwordApostrophes(text: string): string {
  // 不使用正向后行断言 (?<=...)，兼容 Safari 15 / 旧版 WKWebView。
  let out = text;
  for (let i = 0; i < 2; i += 1) {
    const next = out.replace(INWORD_APOSTROPHE_RE, "$1$2");
    if (next === out) break;
    out = next;
  }
  return out;
}

export function scoreThinkingSentence(clean: string): number {
  if (!clean || RULE_RE.test(clean)) return -3;
  const quoted = QUOTED_RE.exec(stripInwordApostrophes(clean));
  if (quoted && displayWidth(quoted[0]) >= 16) return -2;
  if (displayWidth(clean) < SETTLE_MIN_WIDTH) return -2;
  if ((clean.match(/[\d+*/=×≈<>%]/g) ?? []).length > clean.length * 0.3) return -1;
  if (TRANSITION_RE.test(clean)) return -1;
  if (SIDE_RE.test(clean) || QUESTION_RE.test(clean)) return 0;
  return FINDING_RE.test(clean) ? 3 : 1;
}

interface ScoredCandidate {
  text: string;
  score: number;
}

function collectSettledCandidates(blocks: TailBlock[]): ScoredCandidate[] {
  const candidates: ScoredCandidate[] = [];
  for (const block of blocks) {
    if (block.code) continue;
    const heading = headingTextOf(block.line);
    if (heading) {
      const ok = acceptableHeadline(heading);
      // 短标题/被拒标题同样占尾部 12 句槽位，与流式 live 行为一致，绝不复活窗口外旧句。
      candidates.push(
        ok ? { text: ok.fitted, score: scoreThinkingSentence(ok.clean) } : { text: "", score: -2 },
      );
      continue;
    }
    const strippedLine = block.line.replace(LIST_MARK_RE, "");
    for (const part of splitSentences(strippedLine)) {
      const ok = acceptableHeadline(part.text);
      if (!ok) {
        candidates.push({ text: "", score: -2 });
        continue;
      }
      candidates.push({ text: ok.fitted, score: scoreThinkingSentence(ok.clean) });
    }
  }
  return candidates;
}

function settledHeadline(text: string): string {
  const blocks = extractTailBlocks(text);
  const all = collectSettledCandidates(blocks);
  if (all.length === 0) return "";

  // 严格仅在末尾最多 12 句内挑选；若全部是空泛过渡句/规则复述/噪声则回退默认文案，不再往前翻旧句。
  const tailWindow = all.slice(-THINKING_HEADLINE_LOOKBACK);
  let best: ScoredCandidate | null = null;
  for (const candidate of tailWindow) {
    // 同分取更靠后的念头，反映最新判断。
    if (!best || candidate.score >= best.score) {
      best = candidate;
    }
  }

  return best && best.score >= 0 ? best.text : "";
}

interface LiveCandidate {
  text: string;
  valid: boolean;
}

function collectLiveCandidates(blocks: TailBlock[]): LiveCandidate[] {
  const entries: LiveCandidate[] = [];
  for (const block of blocks) {
    if (block.code) continue;
    const heading = headingTextOf(block.line);
    if (heading) {
      const ok = acceptableHeadline(heading);
      const valid = Boolean(ok && !RULE_RE.test(ok.clean) && !TRANSITION_RE.test(ok.clean));
      entries.push({ text: valid && ok ? ok.fitted : "", valid });
      continue;
    }
    const parts = splitSentences(block.line.replace(LIST_MARK_RE, ""));
    for (const part of parts) {
      const ok = acceptableHeadline(part.text);
      if (!ok) {
        entries.push({ text: "", valid: false });
        continue;
      }
      if (block.open && !part.ended && displayWidth(ok.clean) < HEADLINE_MAX_WIDTH) {
        // 正在流式吐出的未完残句不计入可用标题，但仍占尾部槽位防止越界翻旧句。
        entries.push({ text: "", valid: false });
        continue;
      }
      const valid = !RULE_RE.test(ok.clean) && !TRANSITION_RE.test(ok.clean);
      entries.push({ text: valid ? ok.fitted : "", valid });
    }
  }
  return entries;
}

/**
 * 零成本提炼思考过程折叠标题（0 LLM 调用）：
 * - `live: false`（默认/定稿态）：严格在末尾最多 12 句内打分，跳过规则复述与空泛过渡句，优先提炼根因/判断/结论句。
 * - `live: true`（流式思考中）：与完成态一致严格截尾最多 12 句，取窗口内最新一句已完整结束的有效念头。
 * - 无有效内容时返回空串，由调用方优雅回退默认文案（“思考” / “正在思考”）。
 */
export function thinkingHeadline(
  text: string | null | undefined,
  options: { live?: boolean } = {},
): string {
  const raw = String(text ?? "");
  if (!raw.trim()) return "";

  if (!options.live) return settledHeadline(raw);

  const blocks = extractTailBlocks(raw);
  const tailWindow = collectLiveCandidates(blocks).slice(-THINKING_HEADLINE_LOOKBACK);
  for (let i = tailWindow.length - 1; i >= 0; i -= 1) {
    const entry = tailWindow[i]!;
    if (entry.valid && entry.text) return entry.text;
  }

  return "";
}

/**
 * React Hook：为 `ReasoningBlock` 提供流式驻留防抖动的智能标题。
 * - 非流式完成态：直接同步返回定稿打分标题（零定时器开销）。
 * - 流式态：首次有效标题立即出现，后续切换至少驻留 `dwellMs`（默认 1.5s），
 *   且中途进入代码块/未完整句时不闪回空态。
 */
export function useThinkingHeadline(
  text: string,
  streaming = false,
  dwellMs = THINKING_HEADLINE_DWELL_MS,
): string {
  const candidate = thinkingHeadline(text, { live: streaming });
  const [liveShown, setLiveShown] = useState<string>(() => (streaming ? candidate : ""));
  const lastCommitAtRef = useRef<number>(streaming && candidate ? Date.now() : 0);
  const timerRef = useRef<number | null>(null);
  const latestCandidateRef = useRef<string>(candidate);
  latestCandidateRef.current = candidate;

  useEffect(() => {
    if (!streaming) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setLiveShown("");
      lastCommitAtRef.current = 0;
      return;
    }

    if (!candidate) {
      // 全空输入时回退空串；如果原本已有思考文本只是尾部正在输出代码块，保留上一条有效念头。
      if (!text.trim()) {
        setLiveShown("");
        lastCommitAtRef.current = 0;
      }
      return;
    }

    if (candidate === liveShown) return;

    const now = Date.now();
    const elapsed = now - lastCommitAtRef.current;

    if (!liveShown || elapsed >= dwellMs) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setLiveShown(candidate);
      lastCommitAtRef.current = now;
      return;
    }

    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const latest = latestCandidateRef.current;
        if (latest) {
          setLiveShown(latest);
          lastCommitAtRef.current = Date.now();
        }
      }, dwellMs - elapsed);
    }
  }, [candidate, dwellMs, liveShown, streaming, text]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );

  return streaming ? liveShown : candidate;
}
