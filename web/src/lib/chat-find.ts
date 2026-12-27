// Pure helpers & safe DOM highlight utilities for in-conversation FindBar (⌘F / Ctrl+F).

export type FindBarKeyAction = "close" | "next" | "previous" | null;

export interface FindKeyEventLike {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

export function isFindEventComposing(event: FindKeyEventLike, tracked = false): boolean {
  if (tracked) return true;
  if (event.isComposing || event.nativeEvent?.isComposing) return true;
  if (event.key === "Process") return true;
  const code = event.keyCode ?? event.nativeEvent?.keyCode;
  return code === 229;
}

/** True for ⌘F (macOS) or Ctrl+F (Windows/Linux) without Alt or Shift. */
export function isOpenFindShortcut(event: FindKeyEventLike, trackedComposing = false): boolean {
  if (isFindEventComposing(event, trackedComposing)) return false;
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === "f";
}

/**
 * Route keyboard events while FindBar is open:
 * - Escape (unmodified) → close
 * - ⌘G / Ctrl+G → next, ⌘⇧G / Ctrl+Shift+G → previous (from anywhere)
 * - Enter / Shift+Enter (inInput) → next / previous
 */
export function findBarKeyAction(
  event: FindKeyEventLike,
  options: { inInput?: boolean; trackedComposing?: boolean } = {},
): FindBarKeyAction {
  if (event.altKey || isFindEventComposing(event, options.trackedComposing)) {
    return null;
  }

  const mod = Boolean(event.metaKey || event.ctrlKey);

  if (event.key === "Escape") {
    return mod ? null : "close";
  }

  if (mod && event.key.toLowerCase() === "g") {
    return event.shiftKey ? "previous" : "next";
  }

  if (event.key === "Enter" && !mod && options.inInput) {
    return event.shiftKey ? "previous" : "next";
  }

  return null;
}

/**
 * Format match counter for Chinese UI:
 * - empty query → ""
 * - 0 matches → "0 / 0"
 * - matches → "第 X / 共 Y 处" (1-indexed)
 */
export function formatFindCounter(query: string, activeIndex: number, total: number): string {
  if (!query.trim()) return "";
  const count = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  if (count === 0) return "0 / 0";
  const clamped = Math.min(Math.max(Math.floor(activeIndex), 0), count - 1);
  return `第 ${clamped + 1} / 共 ${count} 处`;
}

export function stepFindIndex(current: number, total: number, direction: "next" | "previous"): number {
  if (total <= 0) return 0;
  const safe = ((current % total) + total) % total;
  return direction === "next" ? (safe + 1) % total : (safe - 1 + total) % total;
}

const FIND_MARK_ATTR = "data-find-match";
const FIND_ACTIVE_ATTR = "data-find-active";
const SKIP_TAG_NAMES = new Set(["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "SELECT", "NOSCRIPT"]);

/** Remove every `<mark data-find-match>` inserted by `applyFindMarks` and merge adjacent text nodes. */
export function clearFindMarks(root: HTMLElement | null): void {
  if (!root) return;
  const marks = root.querySelectorAll<HTMLElement>(`mark[${FIND_MARK_ATTR}="true"]`);
  if (marks.length === 0) return;

  const dirtyParents = new Set<Node>();
  for (const mark of Array.from(marks)) {
    try {
      const parent = mark.parentNode;
      if (!parent) continue;
      dirtyParents.add(parent);
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
    } catch {
      // Defensive: ignore detached nodes during rapid unmount.
    }
  }

  for (const parent of dirtyParents) {
    try {
      parent.normalize();
    } catch {
      // Ignore normalization errors on detached nodes.
    }
  }
}

function shouldSkipTextNode(node: Text, root: HTMLElement): boolean {
  let parent = node.parentElement;
  let insideSearchable = false;
  while (parent && parent !== root) {
    if (SKIP_TAG_NAMES.has(parent.tagName)) return true;
    if (parent.hasAttribute(FIND_MARK_ATTR)) return true;
    if (parent.getAttribute("data-streaming") === "true") return true;
    if (parent.getAttribute("data-find-ignore") === "true") return true;
    if (parent.getAttribute("data-find-searchable") === "true") insideSearchable = true;
    parent = parent.parentElement;
  }
  if (root.getAttribute("data-find-searchable") === "true") insideSearchable = true;
  return !insideSearchable;
}

/**
 * Wrap all case-insensitive occurrences of `query` inside `[data-find-searchable="true"]`
 * descendants of `root` (skipping active streaming bubbles to stay 100% safe for React
 * reconciliation). Always unwraps prior marks first.
 */
export function applyFindMarks(
  root: HTMLElement | null,
  query: string,
  markClassName?: string,
): HTMLElement[] {
  if (!root) return [];
  clearFindMarks(root);

  const needle = query.trim();
  if (!needle) return [];
  const lowerNeedle = needle.toLowerCase();

  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (textNode.nodeValue && textNode.nodeValue.toLowerCase().includes(lowerNeedle)) {
      if (!shouldSkipTextNode(textNode, root)) {
        textNodes.push(textNode);
      }
    }
    current = walker.nextNode();
  }

  const createdMarks: HTMLElement[] = [];

  for (const textNode of textNodes) {
    const raw = textNode.nodeValue ?? "";
    const lowerRaw = raw.toLowerCase();
    const parent = textNode.parentNode;
    if (!parent) continue;

    const fragment = document.createDocumentFragment();
    let cursor = 0;
    let index = lowerRaw.indexOf(lowerNeedle, cursor);
    if (index === -1) continue;

    while (index !== -1) {
      if (index > cursor) {
        fragment.appendChild(document.createTextNode(raw.slice(cursor, index)));
      }
      const mark = document.createElement("mark");
      mark.setAttribute(FIND_MARK_ATTR, "true");
      if (markClassName) mark.className = markClassName;
      mark.textContent = raw.slice(index, index + needle.length);
      fragment.appendChild(mark);
      createdMarks.push(mark);

      cursor = index + needle.length;
      index = lowerRaw.indexOf(lowerNeedle, cursor);
    }

    if (cursor < raw.length) {
      fragment.appendChild(document.createTextNode(raw.slice(cursor)));
    }
    parent.replaceChild(fragment, textNode);
  }

  return createdMarks;
}

export interface FindMatchItem {
  index: number;
  messageId: string;
  role: "user" | "assistant" | "system" | "teammate";
  before: string;
  match: string;
  after: string;
}

const SNIPPET_BEFORE_CHARS = 24;
const SNIPPET_AFTER_CHARS = 48;
const SNIPPET_BLOCK_SELECTOR =
  'p, li, td, th, pre, blockquote, h1, h2, h3, h4, h5, h6, [data-part="message-bubble"]';

function normalizeSnippetSpaces(text: string): string {
  return text.replace(/\s+/g, " ");
}

function extractContextAroundMark(mark: HTMLElement): { before: string; match: string; after: string } {
  const match = mark.textContent ?? "";
  const block = mark.closest<HTMLElement>(SNIPPET_BLOCK_SELECTOR) ?? mark.parentElement;
  if (!block) return { before: "", match, after: "" };

  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let beforeRaw = "";
  let afterRaw = "";
  let passedMark = false;
  let node = walker.nextNode();
  while (node) {
    if (mark.contains(node)) {
      passedMark = true;
    } else {
      const value = node.nodeValue ?? "";
      if (!passedMark) {
        beforeRaw += value;
      } else {
        afterRaw += value;
        if (afterRaw.length > SNIPPET_AFTER_CHARS + 24) break;
      }
    }
    node = walker.nextNode();
  }

  const normalizedBefore = normalizeSnippetSpaces(beforeRaw);
  const normalizedAfter = normalizeSnippetSpaces(afterRaw);
  const before =
    normalizedBefore.length > SNIPPET_BEFORE_CHARS
      ? `…${normalizedBefore.slice(-SNIPPET_BEFORE_CHARS).trimStart()}`
      : normalizedBefore.trimStart();
  const after =
    normalizedAfter.length > SNIPPET_AFTER_CHARS
      ? `${normalizedAfter.slice(0, SNIPPET_AFTER_CHARS).trimEnd()}…`
      : normalizedAfter.trimEnd();

  return { before, match, after };
}

/** Build preview snippets for every DOM `<mark>` produced by `applyFindMarks`. */
export function extractFindMatchItems(marks: readonly HTMLElement[]): FindMatchItem[] {
  return marks.map((mark, index) => {
    const row = mark.closest<HTMLElement>('[data-part="message-row"]');
    const rawRole = row?.getAttribute("data-role");
    const role: FindMatchItem["role"] =
      rawRole === "user" || rawRole === "assistant" || rawRole === "system" || rawRole === "teammate"
        ? rawRole
        : "assistant";
    const messageId = row?.getAttribute("data-message-id") ?? "";
    const { before, match, after } = extractContextAroundMark(mark);
    return { index, messageId, role, before, match, after };
  });
}

export function setActiveFindMark(marks: readonly HTMLElement[], activeIndex: number): HTMLElement | null {
  let activeMark: HTMLElement | null = null;
  marks.forEach((mark, index) => {
    const isActive = index === activeIndex;
    if (isActive) {
      mark.setAttribute(FIND_ACTIVE_ATTR, "true");
      activeMark = mark;
    } else {
      mark.removeAttribute(FIND_ACTIVE_ATTR);
    }
  });
  return activeMark;
}

/** Smoothly scroll the active match mark to the center of the timeline viewport. */
export function scrollFindMarkToCenter(
  mark: HTMLElement | null,
  scrollContainer: HTMLElement | null,
  scrollToPosition?: (top: number, behavior: ScrollBehavior, historical: boolean) => void,
): void {
  if (!mark) return;
  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const behavior: ScrollBehavior = reducedMotion ? "instant" : "smooth";

  if (scrollContainer && scrollToPosition) {
    const containerRect = scrollContainer.getBoundingClientRect();
    const markRect = mark.getBoundingClientRect();
    if (containerRect.height > 0 && (markRect.height > 0 || markRect.top !== 0)) {
      const targetTop =
        scrollContainer.scrollTop +
        markRect.top -
        containerRect.top -
        containerRect.height / 2 +
        markRect.height / 2;
      const maxTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
      scrollToPosition(Math.min(Math.max(0, targetTop), maxTop), behavior, true);
      return;
    }
  }

  if (typeof mark.scrollIntoView === "function") {
    mark.scrollIntoView({ block: "center", behavior });
  }
}
