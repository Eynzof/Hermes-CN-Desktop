import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { ThemeVariant } from "@hermes/shared-ui";

export const ALL_EDITOR_THEMES: readonly ThemeVariant[] = [
  "light",
  "light-modern",
  "dark",
  "dark-modern",
  "dracula",
  "catppuccin-mocha",
] as const;

const DARK_THEMES = new Set<ThemeVariant>([
  "dark",
  "dark-modern",
  "dracula",
  "catppuccin-mocha",
]);

export function isDarkThemeVariant(theme: ThemeVariant): boolean {
  return DARK_THEMES.has(theme);
}

/**
 * Token-driven syntax highlighting style. All colors resolve via `--cm-syn-*`
 * custom properties defined in `code-editor.module.css` from host design tokens,
 * so switching among any of the 6 themes updates colors immediately.
 */
export const TOKEN_HIGHLIGHT_STYLE = HighlightStyle.define([
  {
    tag: [
      t.keyword,
      t.modifier,
      t.controlKeyword,
      t.operatorKeyword,
      t.moduleKeyword,
      t.definitionKeyword,
    ],
    color: "var(--cm-syn-keyword)",
  },
  {
    tag: [t.string, t.special(t.string), t.attributeValue, t.inserted],
    color: "var(--cm-syn-string)",
  },
  {
    tag: [t.regexp, t.escape],
    color: "var(--cm-syn-regexp)",
  },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: "var(--cm-syn-comment)",
    fontStyle: "italic",
  },
  {
    tag: [
      t.function(t.variableName),
      t.function(t.propertyName),
      t.definition(t.function(t.variableName)),
      t.labelName,
    ],
    color: "var(--cm-syn-function)",
  },
  {
    tag: [t.number, t.integer, t.float, t.bool, t.atom],
    color: "var(--cm-syn-number)",
  },
  {
    tag: [t.constant(t.variableName), t.standard(t.variableName)],
    color: "var(--cm-syn-constant)",
  },
  {
    tag: [t.typeName, t.className, t.namespace, t.macroName],
    color: "var(--cm-syn-type)",
  },
  {
    tag: [t.tagName],
    color: "var(--cm-syn-tag)",
  },
  {
    tag: [t.attributeName, t.propertyName],
    color: "var(--cm-syn-attr)",
  },
  {
    tag: [t.variableName],
    color: "var(--cm-fg)",
  },
  {
    tag: [
      t.operator,
      t.punctuation,
      t.separator,
      t.bracket,
      t.angleBracket,
      t.derefOperator,
    ],
    color: "var(--cm-syn-operator)",
  },
  {
    tag: [t.meta, t.processingInstruction],
    color: "var(--cm-syn-comment)",
  },
  {
    tag: [t.link, t.url],
    color: "var(--cm-syn-link)",
    textDecoration: "underline",
  },
  {
    tag: [t.heading],
    color: "var(--cm-syn-heading)",
    fontWeight: "600",
  },
  {
    tag: [t.strong],
    fontWeight: "600",
  },
  {
    tag: [t.emphasis],
    fontStyle: "italic",
  },
  {
    tag: [t.strikethrough],
    textDecoration: "line-through",
  },
  {
    tag: [t.deleted, t.invalid],
    color: "var(--cm-syn-invalid)",
  },
]);

/**
 * Shared layout & chrome theme.
 * - Opaque sticky `.cm-gutters` (`backgroundColor: var(--cm-gutter-bg)` +
 *   `zIndex: 2`) ensures horizontally scrolled code NEVER bleeds through line
 *   numbers across any of the 6 themes.
 * - Every spatial dimension complies with the repository's 4px grid and
 *   restrained soft-radius geometry (`scripts/check-4px-grid.mjs`).
 */
export function createEditorTheme(theme: ThemeVariant, disableSyntax = false): Extension {
  const dark = isDarkThemeVariant(theme);

  const chromeTheme = EditorView.theme(
    {
      "&": {
        height: "100%",
        backgroundColor: "var(--cm-surface)",
        color: "var(--cm-fg)",
        fontFamily: "var(--h-font-mono)",
        fontSize: "12px",
        lineHeight: "20px",
      },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily: "var(--h-font-mono)",
        fontSize: "12px",
        lineHeight: "20px",
      },
      ".cm-content": {
        padding: "8px 0",
        caretColor: "var(--cm-caret)",
        fontFamily: "var(--h-font-mono)",
      },
      ".cm-line": {
        padding: "0 12px",
      },
      // Sticky opaque gutter: completely masks code scrolling beneath it.
      // CodeMirror's base gutter theme pins `position: sticky; left: 0`, and
      // `code-editor.module.css` reinforces it so horizontal scroll never bleeds through.
      ".cm-gutters": {
        position: "sticky",
        zIndex: "2",
        backgroundColor: "var(--cm-gutter-bg)",
        color: "var(--cm-gutter-fg)",
        border: "none",
        borderRight: "1px solid var(--cm-gutter-border)",
        fontFamily: "var(--h-font-mono)",
        fontSize: "11px",
        userSelect: "none",
        WebkitUserSelect: "none",
      },
      // Two-class specificity beats CodeMirror's base `.cm-lineNumbers .cm-gutterElement`.
      ".cm-lineNumbers .cm-gutterElement": {
        boxSizing: "border-box",
        minWidth: "40px",
        padding: "0 8px 0 8px",
        textAlign: "right",
        fontVariantNumeric: "tabular-nums",
        lineHeight: "20px",
        color: "var(--cm-gutter-fg)",
        userSelect: "none",
        WebkitUserSelect: "none",
      },
      ".cm-activeLineGutter": {
        backgroundColor: "var(--cm-gutter-bg)",
        color: "var(--cm-gutter-active-fg)",
      },
      ".cm-activeLine": {
        backgroundColor: "var(--cm-active-line)",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--cm-caret)",
      },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        {
          backgroundColor: "var(--cm-selection)",
        },
      "&:not(.cm-focused) > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
        backgroundColor: "var(--cm-selection-unfocused)",
      },
      ".cm-matchingBracket, .cm-nonmatchingBracket": {
        backgroundColor: "var(--cm-matching-bracket)",
        outline: "none",
      },
      ".cm-searchMatch": {
        backgroundColor: "var(--cm-search-match)",
      },
      ".cm-searchMatch.cm-searchMatch-selected": {
        backgroundColor: "var(--cm-search-match-selected)",
      },
      ".cm-panels": {
        backgroundColor: "var(--cm-panel-bg)",
        color: "var(--cm-fg)",
        borderColor: "var(--cm-panel-border)",
        zIndex: "3",
      },
      ".cm-panels.cm-panels-top": {
        borderBottom: "1px solid var(--cm-panel-border)",
      },
      ".cm-panel.cm-search": {
        padding: "4px 8px",
        gap: "4px",
        fontFamily: "var(--h-font-ui)",
        fontSize: "12px",
      },
      ".cm-panel.cm-search input, .cm-panel.cm-search button": {
        borderRadius: "var(--h-radius-sm)",
        border: "1px solid var(--cm-panel-border)",
        fontFamily: "var(--h-font-ui)",
        fontSize: "12px",
      },
      ".cm-panel.cm-search input[type=text], .cm-panel.cm-search input:not([type=checkbox])": {
        backgroundColor: "var(--cm-input-bg)",
        color: "var(--cm-fg)",
        padding: "4px 8px",
      },
      ".cm-panel.cm-search button": {
        backgroundColor: "var(--cm-button-bg)",
        color: "var(--cm-button-fg)",
        padding: "4px 8px",
        cursor: "pointer",
      },
      ".cm-panel.cm-search button[name=close]": {
        backgroundColor: "transparent",
        border: "none",
        color: "var(--cm-gutter-fg)",
        top: "4px",
        right: "4px",
      },
      ".cm-panel.cm-search label": {
        color: "var(--cm-button-fg)",
        fontSize: "11px",
      },
    },
    { dark },
  );

  return disableSyntax ? [chromeTheme] : [chromeTheme, syntaxHighlighting(TOKEN_HIGHLIGHT_STYLE)];
}
