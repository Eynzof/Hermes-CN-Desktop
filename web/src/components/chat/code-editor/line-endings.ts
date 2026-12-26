import { invertedEffects } from "@codemirror/commands";
import { type EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";

export type LineEndingStyle = "\r\n" | "\n" | "\r";

/**
 * Detect the dominant line ending in `text`. Ties favor `\r\n` over `\n` only
 * when `\r\n` is strictly more frequent; files without line breaks return `\n`.
 */
export function dominantLineEnding(text: string): LineEndingStyle {
  const matches = text.match(/\r\n?|\n/g);
  if (!matches || matches.length === 0) return "\n";
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (const m of matches) {
    if (m === "\r\n") crlf += 1;
    else if (m === "\n") lf += 1;
    else cr += 1;
  }
  if (crlf > lf && crlf >= cr) return "\r\n";
  if (cr > lf && cr > crlf) return "\r";
  return "\n";
}

/**
 * CodeMirror normalizes document line breaks internally to `\n`. For files
 * containing `\r\n` or `\r`, track every line's original line break alongside
 * the document state (including across undo/redo via `invertedEffects`) so
 * spot edits never rewrite untouched lines' endings.
 */
export function keepLineEndings(text: string): {
  extension: Extension;
  read: (state: EditorState) => string;
} {
  if (!text.includes("\r")) {
    return {
      extension: [],
      read: (state) => state.doc.toString(),
    };
  }

  const original = text.match(/\r\n?|\n/g) ?? [];
  const usual = dominantLineEnding(text);
  const restore = StateEffect.define<readonly string[]>();

  const endings = StateField.define<readonly string[]>({
    create: () => original,
    update(value, tr) {
      if (!tr.docChanged) return value;

      // Undo/redo replays effects newest-first; the last restore effect is the
      // snapshot we are returning to. Reverse scan stays ES2020/Safari 15 safe.
      for (let i = tr.effects.length - 1; i >= 0; i -= 1) {
        const effect = tr.effects[i];
        if (effect.is(restore)) return effect.value;
      }

      const before = tr.startState.doc;
      const parts: Array<readonly string[]> = [];
      let kept = 0;

      tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
        const first = before.lineAt(from).number - 1;
        const last = before.lineAt(to).number - 1;

        parts.push(
          value.slice(kept, first),
          Array.from({ length: inserted.lines - 1 }, (_, index) =>
            first + index < last ? (value[first + index] ?? usual) : usual,
          ),
        );
        kept = last;
      });

      return [...parts, value.slice(kept)].flat();
    },
  });

  return {
    extension: [
      endings,
      invertedEffects.of((tr) =>
        tr.docChanged ? [restore.of(tr.startState.field(endings))] : [],
      ),
    ],
    read: (state) => {
      const breaks = state.field(endings);
      let out = "";
      let line = 0;
      for (const content of state.doc.iterLines()) {
        out += content + (breaks[line++] ?? "");
      }
      return out;
    },
  };
}
