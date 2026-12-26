import type { ArtifactThemeMessage } from "@hermes/protocol";

export type SlideAspect = "16:9" | "4:3";

export interface ParsedSlide {
  index: number;
  title: string;
  markdown: string;
  notes: string | null;
  isCover: boolean;
}

export interface ParsedSlidesDeck {
  aspect: SlideAspect;
  slides: ParsedSlide[];
}

const ASPECT_DIRECTIVE_RE = /<!--\s*aspect\s*:\s*(16:9|4:3)\s*-->/i;
const NOTE_MARKER_RE = /^(?:note|notes|备注|演讲备注)\s*[:：]\s*(.*)$/i;

function matchFenceDelimiter(line: string): { marker: "`" | "~"; length: number } | null {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
  if (!m) return null;
  return { marker: m[1][0] as "`" | "~", length: m[1].length };
}

function isFenceCloser(line: string, open: { marker: "`" | "~"; length: number }): boolean {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  return m[1][0] === open.marker && m[1].length >= open.length;
}

/**
 * Split slides on `---` surrounded by blank lines (`\n\n---\n\n`), ignoring any
 * `---` that appears inside a fenced code block.
 */
function splitRawSlides(source: string): string[] {
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const slides: string[] = [];
  let current: string[] = [];
  let openFence: { marker: "`" | "~"; length: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";

    if (openFence) {
      current.push(line);
      if (isFenceCloser(line, openFence)) {
        openFence = null;
      }
      continue;
    }

    const fence = matchFenceDelimiter(line);
    if (fence) {
      openFence = fence;
      current.push(line);
      continue;
    }

    const isSeparator = /^[ \t]*---[ \t]*$/.test(line);
    if (isSeparator) {
      const prevLine = i > 0 ? lines[i - 1] ?? "" : "";
      const nextLine = i + 1 < lines.length ? lines[i + 1] ?? "" : "";
      const prevBlank = i === 0 || prevLine.trim() === "";
      const nextBlank = i + 1 >= lines.length || nextLine.trim() === "";
      if (prevBlank && nextBlank) {
        slides.push(current.join("\n"));
        current = [];
        continue;
      }
    }

    current.push(line);
  }

  slides.push(current.join("\n"));
  return slides.map((s) => s.trim()).filter((s) => s.length > 0);
}

/**
 * Extract trailing speaker notes (`Note:` / `Notes:` / `备注:` / `演讲备注:`) from
 * a single slide without touching content inside fenced code blocks.
 */
function extractSlideNotes(rawSlide: string): { markdown: string; notes: string | null } {
  const lines = rawSlide.split("\n");
  let openFence: { marker: "`" | "~"; length: number } | null = null;
  let noteLineIndex = -1;
  let firstNoteRest = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (openFence) {
      if (isFenceCloser(line, openFence)) openFence = null;
      continue;
    }
    const fence = matchFenceDelimiter(line);
    if (fence) {
      openFence = fence;
      continue;
    }
    const trimmed = line.trim();
    const match = trimmed.match(NOTE_MARKER_RE);
    if (match) {
      // Only treat as speaker notes when preceded by start of slide or a blank line.
      const prevBlank = i === 0 || (lines[i - 1] ?? "").trim() === "";
      if (prevBlank) {
        noteLineIndex = i;
        firstNoteRest = (match[1] ?? "").trim();
      }
    }
  }

  if (noteLineIndex < 0) {
    return { markdown: rawSlide.trim(), notes: null };
  }

  const body = lines.slice(0, noteLineIndex).join("\n").trim();
  const tailLines = lines.slice(noteLineIndex + 1);
  const noteParts = [firstNoteRest, ...tailLines].join("\n").trim();
  return {
    markdown: body,
    notes: noteParts.length > 0 ? noteParts : null,
  };
}

function firstHeadingOf(markdown: string, fallbackIndex: number): { title: string; startsWithH1: boolean } {
  const lines = markdown.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("<!--")) continue;
    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (h1) {
      return { title: h1[1].trim(), startsWithH1: true };
    }
    const heading = trimmed.match(/^#{2,6}\s+(.+)$/);
    if (heading) {
      return { title: heading[1].trim(), startsWithH1: false };
    }
    return { title: trimmed.slice(0, 48), startsWithH1: false };
  }
  return { title: `第 ${fallbackIndex + 1} 页`, startsWithH1: false };
}

/**
 * Parse a `slides.md` deck according to the frozen Artifact MVP spec:
 * - Page break on `---` surrounded by blank lines
 * - Optional `<!-- aspect: 4:3 -->` on slide 1 (default `16:9`)
 * - Cover layout when slide 1 begins with `# `
 * - Trailing `Note:` speaker notes extracted per slide
 */
export function parseSlidesMarkdown(source: string): ParsedSlidesDeck {
  const rawSlides = splitRawSlides(source);
  let aspect: SlideAspect = "16:9";

  const slides: ParsedSlide[] = rawSlides.map((raw, index) => {
    let working = raw;
    if (index === 0) {
      const aspectMatch = working.match(ASPECT_DIRECTIVE_RE);
      if (aspectMatch) {
        aspect = aspectMatch[1] === "4:3" ? "4:3" : "16:9";
        working = working.replace(ASPECT_DIRECTIVE_RE, "").trim();
      }
    }
    const { markdown, notes } = extractSlideNotes(working);
    const { title, startsWithH1 } = firstHeadingOf(markdown, index);
    return {
      index,
      title,
      markdown,
      notes,
      isCover: index === 0 && startsWithH1,
    };
  });

  if (slides.length === 0) {
    return {
      aspect,
      slides: [
        {
          index: 0,
          title: "空白幻灯片",
          markdown: "",
          notes: null,
          isCover: false,
        },
      ],
    };
  }

  return { aspect, slides };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Lightweight self-contained Markdown → HTML converter for the standalone
 * exported HTML slide deck (zero external CDN dependencies, works offline).
 */
function renderBasicMarkdownHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  const inline = (raw: string) =>
    escapeHtml(raw)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      closeList();
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    const bullet = trimmed.match(/^[-*+]\s+(.+)$/);
    if (bullet) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(bullet[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${inline(trimmed)}</p>`);
  }
  closeList();
  if (inCode && codeLines.length > 0) {
    out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }
  return out.join("\n");
}

/**
 * Build a standalone, offline-ready single-file HTML presentation package with
 * keyboard navigation (`←`/`→`/`Space`/`N`), speaker notes drawer, and `@media print`
 * one-slide-per-page PDF printing support.
 */
export function buildStandaloneSlidesHtml(
  title: string,
  deck: ParsedSlidesDeck,
  themeMessage: ArtifactThemeMessage,
): string {
  const bg = themeMessage.tokens?.bg ?? "#111111";
  const fg = themeMessage.tokens?.fg ?? "#f1f1ef";
  const surface = themeMessage.tokens?.surface ?? "#181818";
  const accent = themeMessage.tokens?.accent ?? "#f1f1ef";
  const border = themeMessage.tokens?.border ?? "#3a3a3a";
  const ratio = deck.aspect === "4:3" ? "4 / 3" : "16 / 9";

  const slidesMarkup = deck.slides
    .map((slide, idx) => {
      const notesHtml = slide.notes
        ? `<aside class="slide-notes" hidden><strong>演讲备注</strong><div>${escapeHtml(slide.notes).replace(/\n/g, "<br>")}</div></aside>`
        : "";
      return `<section class="slide${slide.isCover ? " slide-cover" : ""}" data-slide="${idx}"${idx === 0 ? ' data-active="true"' : ""}>
  <div class="slide-inner">${renderBasicMarkdownHtml(slide.markdown)}</div>
  ${notesHtml}
</section>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="${escapeHtml(themeMessage.mode)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { --bg: ${bg}; --fg: ${fg}; --surface: ${surface}; --accent: ${accent}; --border: ${border}; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--fg); font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
  .deck { display: flex; flex-direction: column; height: 100vh; }
  .stage { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; overflow: hidden; }
  .slide { display: none; width: min(100%, 1080px); aspect-ratio: ${ratio}; max-height: 100%; background: var(--surface); border: 1px solid var(--border); padding: 48px 56px; overflow: auto; flex-direction: column; justify-content: flex-start; }
  .slide[data-active="true"] { display: flex; }
  .slide-cover .slide-inner { margin: auto; text-align: center; }
  .slide-cover h1 { font-size: 2.6rem; margin-bottom: 16px; }
  .slide h1, .slide h2, .slide h3 { margin-top: 0; color: var(--fg); }
  .slide p, .slide li { font-size: 1.15rem; line-height: 1.7; }
  .slide pre { padding: 16px; background: var(--bg); border: 1px solid var(--border); overflow: auto; font-size: 0.9rem; }
  .slide code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .slide-notes { margin-top: auto; padding-top: 16px; border-top: 1px dashed var(--border); font-size: 0.9rem; opacity: 0.85; }
  .hud { display: flex; align-items: center; justify-content: space-between; padding: 12px 24px; border-top: 1px solid var(--border); font-size: 13px; }
  .hud button { background: var(--surface); color: var(--fg); border: 1px solid var(--border); padding: 8px 12px; cursor: pointer; margin-left: 8px; }
  @media print {
    .hud { display: none !important; }
    .deck { height: auto; }
    .stage { display: block; padding: 0; }
    .slide { display: flex !important; width: 100%; max-height: none; page-break-after: always; break-after: page; margin-bottom: 16px; }
  }
</style>
</head>
<body>
<div class="deck">
  <main class="stage">${slidesMarkup}</main>
  <footer class="hud">
    <span id="counter">1 / ${deck.slides.length}</span>
    <div>
      <button type="button" id="prev">上一页 (←)</button>
      <button type="button" id="next">下一页 (→)</button>
      <button type="button" id="toggle-notes">演讲备注 (N)</button>
      <button type="button" id="print-pdf">打印 / PDF</button>
    </div>
  </footer>
</div>
<script>
(function(){
  var slides = Array.prototype.slice.call(document.querySelectorAll(".slide"));
  var counter = document.getElementById("counter");
  var idx = 0, showNotes = false;
  function render(){
    slides.forEach(function(el, i){
      if (i === idx) el.setAttribute("data-active", "true");
      else el.removeAttribute("data-active");
      var n = el.querySelector(".slide-notes");
      if (n) n.hidden = !showNotes;
    });
    if (counter) counter.textContent = (idx + 1) + " / " + slides.length;
  }
  function go(delta){ idx = Math.max(0, Math.min(slides.length - 1, idx + delta)); render(); }
  document.getElementById("prev").onclick = function(){ go(-1); };
  document.getElementById("next").onclick = function(){ go(1); };
  document.getElementById("toggle-notes").onclick = function(){ showNotes = !showNotes; render(); };
  document.getElementById("print-pdf").onclick = function(){ window.print(); };
  window.addEventListener("keydown", function(e){
    if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
    else if (e.key.toLowerCase() === "n") { showNotes = !showNotes; render(); }
  });
})();
</script>
</body>
</html>`;
}
