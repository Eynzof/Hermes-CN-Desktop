import type { EditorView } from "@codemirror/view";

const GUTTER_SELECTOR = ".cm-gutters, .cm-gutter, .cm-gutterElement";

function nodeAsElement(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

/**
 * Extract plain code text from a cloned DOM fragment while stripping any
 * CodeMirror gutter / line-number elements and preserving newlines across
 * `.cm-line` blocks.
 */
export function extractTextFromFragment(fragment: DocumentFragment): string {
  for (const gutter of Array.from(fragment.querySelectorAll(GUTTER_SELECTOR))) {
    gutter.remove();
  }

  const lines = Array.from(fragment.querySelectorAll(".cm-line"));
  if (lines.length > 0) {
    return lines.map((line) => line.textContent ?? "").join("\n");
  }

  return fragment.textContent ?? "";
}

/**
 * Extract clean code text from a browser `Selection` inside a CodeMirror view,
 * guaranteeing that line numbers from `.cm-gutters` are never included even if
 * the drag started in or crossed over the gutter column.
 */
export function extractCleanSelectionText(
  selection: Selection | null,
  editorRoot: Element,
  contentRoot: Element,
): string | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const parts: string[] = [];
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (range.collapsed) continue;

    const common = nodeAsElement(range.commonAncestorContainer);
    const touchesEditor =
      Boolean(common && (editorRoot.contains(common) || common.contains(contentRoot)));
    if (!touchesEditor) continue;

    // If the selection is wholly inside `.cm-gutters`, do not copy line numbers.
    const startEl = nodeAsElement(range.startContainer);
    const endEl = nodeAsElement(range.endContainer);
    if (startEl?.closest(GUTTER_SELECTOR) && endEl?.closest(GUTTER_SELECTOR)) {
      continue;
    }

    const fragment = range.cloneContents();
    const text = extractTextFromFragment(fragment);
    if (text.length > 0) {
      parts.push(text);
    }
  }

  return parts.length > 0 ? parts.join("\n") : null;
}

/**
 * Serialize plain code as a single minimal `<pre>` HTML block with no gutter
 * markup so pasting into rich-text targets (Mail, Docs, Feishu, Slack) never
 * carries line numbers or layout tables.
 */
export function serializePlainCopyHtml(text: string, doc: Document): string {
  const pre = doc.createElement("pre");
  pre.style.fontFamily = "monospace";
  pre.textContent = text;
  return pre.outerHTML;
}

/**
 * Copy handler shared by both editable and read-only CodeMirror views.
 * - Editable mode reads directly from `EditorState.doc` (never contains gutters).
 * - Read-only mode reads from the DOM selection inside `.cm-content` while
 *   stripping any `.cm-gutters` / `.cm-gutterElement` nodes.
 * Writes both `text/plain` and clean `<pre>` `text/html`.
 */
export function handleEditorCopyEvent(
  event: ClipboardEvent,
  view: EditorView,
  readOnly: boolean,
): boolean {
  const clipboard = event.clipboardData;
  if (!clipboard) return false;

  let text: string | null = null;

  if (!readOnly) {
    const ranges = view.state.selection.ranges.filter((range) => !range.empty);
    if (ranges.length > 0) {
      text = ranges
        .map((range) => view.state.sliceDoc(range.from, range.to))
        .join(view.state.lineBreak);
    }
  }

  if (text === null) {
    const selection = view.dom.ownerDocument.defaultView?.getSelection() ?? null;
    text = extractCleanSelectionText(selection, view.dom, view.contentDOM);
  }

  if (text === null) return false;

  clipboard.setData("text/plain", text);
  clipboard.setData("text/html", serializePlainCopyHtml(text, view.dom.ownerDocument));
  event.preventDefault();
  return true;
}
