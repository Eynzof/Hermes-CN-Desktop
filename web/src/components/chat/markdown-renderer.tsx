import { cjk } from "@streamdown/cjk";
import { createMathPlugin } from "@streamdown/math";
import {
  cloneElement,
  createContext,
  createElement,
  isValidElement,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";
import { harden } from "rehype-harden";
import { defaultRemarkPlugins, Streamdown, type DiagramPlugin } from "streamdown";
import type { MermaidConfig } from "mermaid";
import "katex/dist/katex.min.css";
import { MessageImage, MessageImageLinkContext } from "./message-image";
import {
  decodeVerifiedLocalLinkHref, MarkdownLocalPath, rehypeLocalFilePaths, remarkLocalFileLinks,
} from "./markdown-local-path";
import { remarkSoftBreaks } from "./remark-soft-breaks";
import { ArtifactCard } from "@/components/artifacts/artifact-card";
import { splitMarkdownWithArtifacts } from "@/components/artifacts/artifact-detection";
import {
  lezerCodeHighlighterPlugin,
  scheduleCommonHighlightPrewarm,
} from "./code-highlight";
import {
  hasReferenceOrFootnoteConstruct,
  normalizeMarkdownImageDestinations,
  normalizeTexMathDelimiters,
  repairStreamingTail,
  splitStableMarkdownBlocks,
} from "./markdown-stream-blocks";
import s from "./markdown-renderer.module.css";

export {
  hasReferenceOrFootnoteConstruct,
  normalizeTexMathDelimiters,
  repairStreamingTail,
  splitStableMarkdownBlocks,
};

const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

interface MarkdownTextProps {
  text: string;
  streaming?: boolean;
}

type RichInlineProps<T extends "span" | "small" | "time" | "mark"> = Omit<
  ComponentProps<T>,
  "className" | "style"
> & {
  className?: string;
  node?: unknown;
  style?: unknown;
};

const ALLOWED_LINK_PROTOCOLS = ["http", "https", "irc", "ircs", "mailto", "xmpp", "tel", "obsidian"];
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:", "obsidian:"]);
const BLOCKED_EXTERNAL_PROTOCOLS = /^(?:javascript|data|file|vbscript|tauri):/i;
const KatexSpanContext = createContext(false);

// Structural match for streamdown's (non-exported) MermaidInstance interface.
interface LazyMermaidInstance {
  initialize(config?: MermaidConfig): void;
  render(id: string, source: string): Promise<{ svg: string }>;
}

// The mermaid diagram plugin is a lazy proxy: ``@streamdown/mermaid`` eagerly
// imports the full ``mermaid`` library (~2.8 MB minified), so importing it here
// would drag ~2.8 MB into every chat render — even for messages with no
// diagrams. The proxy registers the same DiagramPlugin shape; streamdown only
// calls ``getMermaid()`` when a mermaid code fence actually renders, which
// triggers the dynamic import at that moment (the diagram then appears after a
// short load — streamdown shows a "Loading diagram…" skeleton meanwhile).
const lazyMermaidPlugin: DiagramPlugin = (() => {
  let loading: Promise<DiagramPlugin> | null = null;
  const load = () => (loading ??= import("@streamdown/mermaid").then(({ createMermaidPlugin }) => {
    // Mermaid measures labels and writes the font into its SVG, including exported copies.
    const fontFamily = getComputedStyle(document.documentElement).getPropertyValue("--h-font-ui").trim();
    return createMermaidPlugin({ config: { fontFamily } });
  }));
  return {
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid(config?: MermaidConfig) {
      let real: LazyMermaidInstance | null = null;
      const ensure = async () => {
        const plugin = await load();
        real = plugin.getMermaid(config);
        return real;
      };
      void ensure();
      return {
        initialize(cfg?: MermaidConfig) {
          void load().then((plugin) => {
            const inst = plugin.getMermaid(cfg);
            if (cfg) inst.initialize(cfg);
          });
        },
        async render(id: string, source: string) {
          const inst = real ?? (await ensure());
          return inst.render(id, source);
        },
      };
    },
  };
})();

const streamdownPlugins = {
  cjk,
  code: lezerCodeHighlighterPlugin,
  math: createMathPlugin({ singleDollarTextMath: true }),
  mermaid: lazyMermaidPlugin,
};

const streamdownLinkSafety: ComponentProps<typeof Streamdown>["linkSafety"] = {
  enabled: false,
};

// controls 传对象时，省略的键默认为开启，table/mermaid 必须显式关闭
// 才能保持原 controls={false} 的行为。
const streamdownControls: ComponentProps<typeof Streamdown>["controls"] = {
  code: { copy: true, download: false },
  table: false,
  mermaid: false,
};

const streamdownTranslations: ComponentProps<typeof Streamdown>["translations"] = {
  copyCode: "复制代码",
};

const markdownSanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: Array.from(new Set([...(defaultSchema.protocols?.href ?? []), ...ALLOWED_LINK_PROTOCOLS])),
  },
  tagNames: Array.from(new Set([...(defaultSchema.tagNames ?? []), "small", "time", "mark"])),
  attributes: {
    ...defaultSchema.attributes,
    a: Array.from(new Set([...(defaultSchema.attributes?.a ?? []), "title"])),
    span: ["dataTone", "dataSize", "data-tone", "data-size", "style", "title"],
    small: ["dataTone", "dataSize", "data-tone", "data-size", "style", "title"],
    time: ["dateTime", "datetime", "dataTone", "dataSize", "data-tone", "data-size", "style", "title"],
    mark: ["dataTone", "dataSize", "data-tone", "data-size", "style", "title"],
  },
};

const streamdownRehypePlugins: ComponentProps<typeof Streamdown>["rehypePlugins"] = [
  rehypeRaw,
  [rehypeSanitize, markdownSanitizeSchema],
  [
    harden,
    {
      allowedImagePrefixes: ["*"],
      allowedLinkPrefixes: ["*"],
      allowedProtocols: ["tel:", "obsidian:"],
      allowDataImages: true,
    },
  ],
  rehypeLocalFilePaths,
];

function safeHref(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || BLOCKED_EXTERNAL_PROTOCOLS.test(trimmed)) return undefined;

  try {
    const url = new URL(trimmed);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(url.protocol)) return undefined;
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.hostname) return undefined;
    if (url.protocol === "mailto:" && !url.pathname.trim()) return undefined;
    if (url.protocol === "obsidian:" && !url.hostname) return undefined;
    return url.href;
  } catch {
    if (trimmed.startsWith("#")) return trimmed;
    if ((trimmed.startsWith("/") && !trimmed.startsWith("//")) || trimmed.startsWith("./") || trimmed.startsWith("../")) {
      return trimmed;
    }
    return undefined;
  }
}

function isExternalHref(value: string): boolean {
  try {
    const url = new URL(value);
    return ALLOWED_EXTERNAL_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
}

function decodeHashId(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function footnoteTargetCandidates(id: string): string[] {
  const decoded = decodeHashId(id);
  const candidates = new Set([id, decoded]);

  for (const candidate of Array.from(candidates)) {
    if (candidate.startsWith("user-content-")) {
      candidates.add(`user-content-${candidate}`);
    } else {
      candidates.add(`user-content-${candidate}`);
    }
  }

  return Array.from(candidates).filter(Boolean);
}

function scrollToHashTarget(hash: string): boolean {
  if (typeof document === "undefined" || !hash.startsWith("#")) return false;
  const id = hash.slice(1);
  if (!id) return false;

  for (const candidate of footnoteTargetCandidates(id)) {
    const target = document.getElementById(candidate);
    if (!target) continue;
    target.scrollIntoView({ block: "start", behavior: "smooth" });
    return true;
  }

  return false;
}

function handleHashAnchorClick(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0) return;
  event.preventDefault();
  scrollToHashTarget(href);
}

function MarkdownAnchor({
  href, children, node: _node, ...props
}: ComponentProps<"a"> & { node?: unknown }) {
  const localPath = decodeVerifiedLocalLinkHref(href);
  if (localPath) return <MarkdownLocalPath path={localPath} variant="link"><MessageImageLinkContext.Provider value>{children}</MessageImageLinkContext.Provider></MarkdownLocalPath>;
  const safe = safeHref(href);
  if (!safe) return <span>{children}</span>;
  const external = isExternalHref(safe);
  const isHashAnchor = safe.startsWith("#");
  return (
    <a
      {...props}
      href={safe}
      onClick={isHashAnchor ? (event) => handleHashAnchorClick(event, safe) : props.onClick}
      rel={external ? "noreferrer" : undefined}
      target={external && /^https?:\/\//i.test(safe) ? "_blank" : undefined}
    >
      <MessageImageLinkContext.Provider value>{children}</MessageImageLinkContext.Provider>
    </a>
  );
}

function MarkdownImage({
  src,
  alt,
  title,
  node: _node,
  ..._props
}: ComponentProps<"img"> & { node?: unknown }) {
  return (
    <MessageImage
      image={{
        url: typeof src === "string" ? src : undefined,
        alt: typeof alt === "string" && alt ? alt : undefined,
        title: typeof title === "string" && title ? title : undefined,
        name: typeof alt === "string" && alt ? alt : undefined,
      }}
    />
  );
}

function classNames(...values: Array<string | false | null | undefined>): string | undefined {
  const joined = values.filter(Boolean).join(" ");
  return joined || undefined;
}

function dataValue(props: Record<string, unknown>, dashed: string, camel: string): string | undefined {
  const value = props[dashed] ?? props[camel];
  return typeof value === "string" ? value.trim().toLowerCase() : undefined;
}

function toneClass(tone: string | undefined, fallback?: "muted" | "accent" | "subtle") {
  const value = tone || fallback;
  switch (value) {
    case "muted":
    case "secondary":
      return s.toneMuted;
    case "subtle":
    case "faint":
      return s.toneSubtle;
    case "accent":
    case "primary":
      return s.toneAccent;
    default:
      return undefined;
  }
}

function sizeClass(size: string | undefined, fallback?: "small" | "tiny") {
  const value = size || fallback;
  switch (value) {
    case "small":
    case "sm":
      return s.sizeSmall;
    case "tiny":
    case "xs":
      return s.sizeTiny;
    default:
      return undefined;
  }
}

function sanitizeStyleValue(name: string, value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const raw = String(value).trim();
  if (!raw || /url\s*\(|expression\s*\(|[<>]/i.test(raw)) return undefined;

  switch (name) {
    case "color": {
      if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(raw)) return raw;
      if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(raw)) return raw;
      if (/^hsla?\(\s*\d{1,3}\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(raw)) return raw;
      if (/^var\(--[a-z0-9-]+\)$/i.test(raw)) return raw;
      if (/^(?:currentcolor|inherit|initial|unset)$/i.test(raw)) return raw;
      return undefined;
    }
    case "fontSize": {
      const px = raw.match(/^(\d+(?:\.\d+)?)px$/i);
      if (px) {
        const valuePx = Number(px[1]);
        return valuePx >= 10 && valuePx <= 18 ? raw : undefined;
      }
      const relative = raw.match(/^(\d+(?:\.\d+)?)(em|rem)$/i);
      if (relative) {
        const valueRelative = Number(relative[1]);
        return valueRelative >= 0.65 && valueRelative <= 1.2 ? raw : undefined;
      }
      const percent = raw.match(/^(\d+(?:\.\d+)?)%$/);
      if (percent) {
        const valuePercent = Number(percent[1]);
        return valuePercent >= 65 && valuePercent <= 120 ? raw : undefined;
      }
      return undefined;
    }
    case "opacity": {
      const opacity = Number(raw);
      return Number.isFinite(opacity) && opacity >= 0.35 && opacity <= 1 ? String(opacity) : undefined;
    }
    case "fontWeight": {
      if (/^(?:normal|bold|lighter|bolder)$/i.test(raw)) return raw;
      const weight = Number(raw);
      return Number.isInteger(weight) && weight >= 300 && weight <= 800 ? String(weight) : undefined;
    }
    case "fontStyle": {
      return /^(?:normal|italic)$/i.test(raw) ? raw : undefined;
    }
    case "lineHeight": {
      const lineHeight = Number(raw);
      return Number.isFinite(lineHeight) && lineHeight >= 1 && lineHeight <= 2 ? String(lineHeight) : undefined;
    }
    default:
      return undefined;
  }
}

const CAMEL_STYLE_MAP: Record<string, keyof CSSProperties> = {
  color: "color",
  "font-size": "fontSize",
  fontsize: "fontSize",
  opacity: "opacity",
  "font-weight": "fontWeight",
  fontweight: "fontWeight",
  "font-style": "fontStyle",
  fontstyle: "fontStyle",
  "line-height": "lineHeight",
  lineheight: "lineHeight",
};

function toCamelStyleName(name: string): keyof CSSProperties | null {
  return CAMEL_STYLE_MAP[name.trim().toLowerCase()] ?? null;
}

function sanitizeInlineStyle(style: unknown): CSSProperties | undefined {
  const entries: Array<[string, unknown]> = [];

  if (typeof style === "string") {
    for (const declaration of style.split(";")) {
      const separator = declaration.indexOf(":");
      if (separator === -1) continue;
      entries.push([declaration.slice(0, separator), declaration.slice(separator + 1)]);
    }
  } else if (style && typeof style === "object") {
    entries.push(...Object.entries(style as Record<string, unknown>));
  }

  const sanitized: CSSProperties = {};
  for (const [rawName, rawValue] of entries) {
    const name = toCamelStyleName(rawName);
    if (!name) continue;
    const value = sanitizeStyleValue(name, rawValue);
    if (value) {
      (sanitized as Record<string, string>)[name] = value;
    }
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function richInlineClassName(
  props: Record<string, unknown>,
  className: string | undefined,
  defaults: { size?: "small" | "tiny"; tone?: "muted" | "accent" | "subtle" } = {},
) {
  return classNames(
    s.richInline,
    toneClass(dataValue(props, "data-tone", "dataTone"), defaults.tone),
    sizeClass(dataValue(props, "data-size", "dataSize"), defaults.size),
    className,
  );
}

function hasRichInlineData(props: Record<string, unknown>): boolean {
  return Boolean(
    dataValue(props, "data-tone", "dataTone") ||
      dataValue(props, "data-size", "dataSize") ||
      props.style ||
      props.title,
  );
}

function MarkdownSpan({ children, className, node: _node, style, ...props }: RichInlineProps<"span">) {
  const insideKatex = useContext(KatexSpanContext);
  const isKatexRoot = typeof className === "string" && /\bkatex\b/.test(className);

  if (insideKatex || isKatexRoot) {
    const span = (
      <span {...props} className={className} style={style as CSSProperties | undefined}>
        {children}
      </span>
    );

    return isKatexRoot ? <KatexSpanContext.Provider value>{span}</KatexSpanContext.Provider> : span;
  }

  const record = props as Record<string, unknown>;
  if (typeof record["data-local-path"] === "string") {
    return <MarkdownLocalPath path={record["data-local-path"]} variant={record["data-local-variant"] === "text" ? "text" : "code"}>{children}</MarkdownLocalPath>;
  }
  if (className && !hasRichInlineData(record)) {
    return (
      <span {...props} className={className} style={style as CSSProperties | undefined}>
        {children}
      </span>
    );
  }

  return (
    <span
      {...props}
      className={richInlineClassName(record, className)}
      style={sanitizeInlineStyle(style)}
    >
      {children}
    </span>
  );
}

function MarkdownSmall({ children, className, node: _node, style, ...props }: RichInlineProps<"small">) {
  return (
    <small
      {...props}
      className={richInlineClassName(props as Record<string, unknown>, className, { size: "small", tone: "muted" })}
      style={sanitizeInlineStyle(style)}
    >
      {children}
    </small>
  );
}

function MarkdownTime({ children, className, node: _node, style, ...props }: RichInlineProps<"time">) {
  return (
    <time
      {...props}
      className={richInlineClassName(props as Record<string, unknown>, className, { size: "small", tone: "muted" })}
      style={sanitizeInlineStyle(style)}
    >
      {children}
    </time>
  );
}

function MarkdownMark({ children, className, node: _node, style, ...props }: RichInlineProps<"mark">) {
  return (
    <mark
      {...props}
      className={classNames(s.mark, toneClass(dataValue(props as Record<string, unknown>, "data-tone", "dataTone"), "accent"), className)}
      style={sanitizeInlineStyle(style)}
    >
      {children}
    </mark>
  );
}

function MarkdownStrong({
  children,
  node: _node,
  ...props
}: ComponentProps<"strong"> & { node?: unknown }) {
  return (
    <strong {...props} data-streamdown="strong">
      {children}
    </strong>
  );
}

function MarkdownParagraph({
  children,
  node: _node,
  ...props
}: ComponentProps<"p"> & { node?: unknown }) {
  // Mirror Streamdown's single-image / block-code paragraph unwrapping without
  // its position-only React.memo comparator, which otherwise skips updating
  // earlier paragraphs when a late-arriving reference-link or footnote
  // definition resolves them at the same source line/column range.
  const list = (Array.isArray(children) ? children : [children]).filter(
    (child) => child != null && child !== "",
  );
  if (list.length === 1 && isValidElement(list[0])) {
    const childProps = list[0].props as {
      node?: { tagName?: string };
      "data-block"?: unknown;
    };
    const tag = childProps.node?.tagName;
    if (tag === "img" || (tag === "code" && "data-block" in childProps)) {
      return <>{children}</>;
    }
  }
  return <p {...props}>{children}</p>;
}

function createContentAwareTag<K extends "ol" | "ul" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote" | "thead" | "tbody" | "tr" | "th" | "td" | "sup" | "sub">(
  tag: K,
  streamdownName: string,
) {
  return function ContentAwareMarkdownTag({
    children,
    node: _node,
    ...props
  }: ComponentProps<K> & { node?: unknown }) {
    return createElement(tag, { ...props, "data-streamdown": streamdownName }, children);
  };
}

const MarkdownOl = createContentAwareTag("ol", "ordered-list");

function MarkdownTable({
  children,
  node: _node,
  ...props
}: ComponentProps<"table"> & { node?: unknown }) {
  return (
    <div data-streamdown="table-wrapper">
      <div>
        <table {...props} data-streamdown="table">
          {children}
        </table>
      </div>
    </div>
  );
}

function isEmptyFootnoteItem(node: ReactNode): boolean {
  if (!isValidElement(node)) return false;
  let hasContent = false;
  let hasBackref = false;
  const visit = (value: ReactNode): void => {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (!child) continue;
      if (typeof child === "string") {
        if (child.trim() !== "") hasContent = true;
      } else if (isValidElement(child)) {
        const p = child.props as { children?: ReactNode; "data-footnote-backref"?: unknown };
        if (p["data-footnote-backref"] !== undefined) hasBackref = true;
        else if (p.children !== undefined) visit(p.children);
        else hasContent = true;
      }
    }
  };
  visit((node.props as { children?: ReactNode }).children);
  return hasBackref && !hasContent;
}

function MarkdownSection({
  children,
  node: _node,
  ...props
}: ComponentProps<"section"> & { node?: unknown; "data-footnotes"?: unknown }) {
  if (!("data-footnotes" in props)) return <section {...props}>{children}</section>;
  const filtered = Array.isArray(children)
    ? children.map((item) => {
        if (!isValidElement(item) || item.type !== MarkdownOl) return item;
        const raw = (item.props as { children?: ReactNode }).children;
        const items = (Array.isArray(raw) ? raw : [raw]).filter((e) => !isEmptyFootnoteItem(e));
        return items.length === 0 ? null : cloneElement(item, undefined, ...items);
      })
    : children;
  const keep = Array.isArray(filtered) ? filtered.some((x) => x !== null) : filtered !== null;
  return keep ? <section {...props}>{filtered}</section> : null;
}

const streamdownRemarkPlugins: ComponentProps<typeof Streamdown>["remarkPlugins"] = [
  ...Object.values(defaultRemarkPlugins),
  remarkSoftBreaks,
  remarkLocalFileLinks,
];

// Override Streamdown's position-only memo containers so late-arriving reference
// links and growing footnotes update in place across all block/table/list types.
const streamdownComponents = {
  a: MarkdownAnchor, blockquote: createContentAwareTag("blockquote", "blockquote"),
  h1: createContentAwareTag("h1", "heading-1"), h2: createContentAwareTag("h2", "heading-2"),
  h3: createContentAwareTag("h3", "heading-3"), h4: createContentAwareTag("h4", "heading-4"),
  h5: createContentAwareTag("h5", "heading-5"), h6: createContentAwareTag("h6", "heading-6"),
  img: MarkdownImage, li: createContentAwareTag("li", "list-item"), mark: MarkdownMark,
  ol: MarkdownOl, p: MarkdownParagraph, section: MarkdownSection, small: MarkdownSmall,
  span: MarkdownSpan, strong: MarkdownStrong, sub: createContentAwareTag("sub", "subscript"),
  sup: createContentAwareTag("sup", "superscript"), table: MarkdownTable,
  tbody: createContentAwareTag("tbody", "table-body"), td: createContentAwareTag("td", "table-cell"),
  th: createContentAwareTag("th", "table-header-cell"), thead: createContentAwareTag("thead", "table-header"),
  time: MarkdownTime, tr: createContentAwareTag("tr", "table-row"),
  ul: createContentAwareTag("ul", "unordered-list"),
};

interface MarkdownBlockProps {
  content: string;
  isAnimating: boolean;
  animateEnter: boolean;
}

/**
 * Memoized static Streamdown block. Using `mode="static"` per block renders
 * synchronously (eliminating Streamdown 2.5's `useTransition` starvation) while
 * closed prefix blocks remain frozen across subsequent streaming deltas and
 * stay mounted without remounting when streaming finishes.
 */
const MemoMarkdownBlock = memo(function MarkdownBlock({
  content,
  isAnimating,
  animateEnter,
}: MarkdownBlockProps) {
  return (
    <div
      className={s.markdownBlock}
      data-stream-enter={animateEnter ? "true" : undefined}
    >
      <Streamdown
        className={s.blockRoot}
        components={streamdownComponents}
        controls={streamdownControls}
        dir="auto"
        isAnimating={isAnimating}
        lineNumbers={false}
        linkSafety={streamdownLinkSafety}
        mode="static"
        plugins={streamdownPlugins}
        rehypePlugins={streamdownRehypePlugins}
        remarkPlugins={streamdownRemarkPlugins}
        translations={streamdownTranslations}
      >
        {content}
      </Streamdown>
    </div>
  );
});

const MarkdownSegmentView = memo(function MarkdownSegmentView({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  const blocks = useMemo(() => splitStableMarkdownBlocks(text), [text]);
  const [enterBaseline, setEnterBaseline] = useState<number>(() => blocks.length);

  // Sync baseline strictly after commit when non-streaming updates append blocks
  // or when block count shrinks, so non-streaming additions never animate in.
  useIsomorphicLayoutEffect(() => {
    if (!streaming || blocks.length < enterBaseline) {
      if (enterBaseline !== blocks.length) {
        setEnterBaseline(blocks.length);
      }
    }
  }, [blocks.length, enterBaseline, streaming]);

  return (
    <div className={s.markdownSegment}>
      {blocks.map((block, blockIndex) => {
        const isLast = blockIndex === blocks.length - 1;
        const isTailStreaming = streaming && isLast;
        const content = isTailStreaming ? repairStreamingTail(block) : block;
        return (
          <MemoMarkdownBlock
            key={`block-${blockIndex}`}
            content={content}
            isAnimating={isTailStreaming}
            animateEnter={streaming && blockIndex >= enterBaseline}
          />
        );
      })}
    </div>
  );
});

// memo：Markdown 解析（streamdown + KaTeX + mermaid）是重量级渲染，父组件
// 与正文无关的 state 变化（编辑器字符计数、保存状态等）不应触发整篇重解析。
export const MarkdownText = memo(function MarkdownText({
  text,
  streaming = false,
}: MarkdownTextProps) {
  useEffect(() => {
    scheduleCommonHighlightPrewarm();
  }, []);

  const segments = useMemo(
    () => splitMarkdownWithArtifacts(text, streaming),
    [streaming, text],
  );

  const renderedSegments = useMemo(
    () =>
      segments.map((part) =>
        part.type === "markdown"
          ? {
              type: "markdown" as const,
              text: normalizeTexMathDelimiters(normalizeMarkdownImageDestinations(part.text)),
            }
          : part,
      ),
    [segments],
  );

  // 接着往下写时沿用同一棵子树（已闭合块保持 memo 冻结不卸载重挂）；
  // 整段换成另一段（历史补到前面、各段顺移）时重建，防止残留旧块。
  const segment = useRef({ text, generation: 0, sawStream: streaming });
  if (segment.current.text !== text) {
    const continued = text.startsWith(segment.current.text);
    const sawStream = streaming || (continued && segment.current.sawStream);
    segment.current = { text, generation: segment.current.generation + (continued ? 0 : 1), sawStream };
  } else if (streaming) {
    segment.current.sawStream = true;
  }

  return (
    <div key={segment.current.generation} className={s.markdownRoot}>
      {renderedSegments.map((part, index) => {
        if (part.type === "artifact") {
          return (
            <ArtifactCard
              key={`artifact-${part.artifact.kind}-${index}`}
              artifact={part.artifact}
              streaming={streaming}
              fromLiveStream={segment.current.sawStream}
            />
          );
        }
        return (
          <MarkdownSegmentView
            key={`md-${index}`}
            text={part.text}
            streaming={streaming && index === renderedSegments.length - 1}
          />
        );
      })}
    </div>
  );
});
