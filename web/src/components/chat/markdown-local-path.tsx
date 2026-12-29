import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChatCopyIcon, CtrlCheckIcon, DocFolderOpenIcon, NavExternalIcon } from "@hermes/icons";
import {
  decodeVerifiedLocalLinkHref,
  encodeVerifiedLocalLinkHref,
  extractClickableLocalFilePath,
  findBareLocalPathsInText,
  isExecutableLocalPath,
  isHomeRelativePath,
  isSafeLocalOpenDefaultPath,
  isSafeLocalRevealPath,
  isSuspiciousUnverifiedLinkUrl,
} from "@/lib/markdown-local-path";
export { decodeVerifiedLocalLinkHref, extractClickableLocalFilePath };
import { runtime } from "@/lib/runtime";
import s from "./markdown-local-path.module.css";

interface MdastNode {
  type: string;
  url?: string;
  identifier?: string;
  children?: MdastNode[];
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const SKIP_TAGS = new Set(["pre", "a", "svg", "math", "script", "style"]);

function collectImageRefIds(node: MdastNode, ids: Set<string>): void {
  if (node.type === "imageReference" && typeof node.identifier === "string") {
    ids.add(node.identifier.toLowerCase());
  }
  if (node.children) {
    for (const child of node.children) collectImageRefIds(child, ids);
  }
}

function rewriteMdastLocalLinks(node: MdastNode, imageRefIds: Set<string>): void {
  if (node.type === "code" || node.type === "inlineCode" || node.type === "image" || node.type === "html") {
    return;
  }

  if (
    (node.type === "link" ||
      (node.type === "definition" &&
        typeof node.identifier === "string" &&
        !imageRefIds.has(node.identifier.toLowerCase()))) &&
    typeof node.url === "string"
  ) {
    const resolved = extractClickableLocalFilePath(node.url);
    if (resolved) {
      node.url = encodeVerifiedLocalLinkHref(resolved);
    } else if (isSuspiciousUnverifiedLinkUrl(node.url)) {
      // Neutralize before rehype-harden can normalize `//server/...` or `..` into a local path.
      node.url = "";
    }
  }

  if (node.children) {
    for (const child of node.children) rewriteMdastLocalLinks(child, imageRefIds);
  }
}

/**
 * Remark plugin that inspects parsed MDAST `link` (and non-image `definition`)
 * nodes BEFORE `rehype-sanitize` / `rehype-harden` normalize URLs, while never
 * touching fenced code blocks, inline code, or image nodes.
 */
export function remarkLocalFileLinks() {
  return (tree: MdastNode) => {
    const imageRefIds = new Set<string>();
    collectImageRefIds(tree, imageRefIds);
    rewriteMdastLocalLinks(tree, imageRefIds);
  };
}

function hasKatexClass(properties?: Record<string, unknown>): boolean {
  const cls = properties?.className;
  if (typeof cls === "string") return /\bkatex\b/.test(cls);
  if (Array.isArray(cls)) return cls.some((entry) => typeof entry === "string" && /\bkatex\b/.test(entry));
  return false;
}

function isBlockCodeNode(node: HastNode): boolean {
  const props = node.properties;
  if (!props) return false;
  return "data-block" in props || "dataBlock" in props;
}

function plainTextOf(node: HastNode): string | null {
  if (!node.children || node.children.length === 0) return null;
  let out = "";
  for (const child of node.children) {
    if (child.type !== "text" || typeof child.value !== "string") return null;
    out += child.value;
  }
  return out;
}

function transformHastNode(node: HastNode, inSkip: boolean, inCode: boolean): void {
  if (!node.children || node.children.length === 0) return;

  const nextChildren: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === "element") {
      const tag = child.tagName?.toLowerCase() ?? "";
      const isSkippedTag = inSkip || SKIP_TAGS.has(tag) || hasKatexClass(child.properties);

      if (tag === "code" && !isSkippedTag && !inCode && !isBlockCodeNode(child)) {
        const text = plainTextOf(child);
        const resolved = text ? extractClickableLocalFilePath(text) : null;
        if (text && resolved) {
          nextChildren.push({
            type: "element",
            tagName: "span",
            properties: {
              "data-local-path": resolved,
              "data-local-variant": "code",
            },
            children: [{ type: "text", value: text }],
          });
          continue;
        }
      }

      if (!isSkippedTag) {
        transformHastNode(child, false, inCode || tag === "code");
      }
      nextChildren.push(child);
      continue;
    }

    if (child.type === "text" && !inSkip && !inCode && typeof child.value === "string") {
      const hits = findBareLocalPathsInText(child.value);
      if (hits.length > 0) {
        let cursor = 0;
        for (const hit of hits) {
          if (hit.start > cursor) {
            nextChildren.push({ type: "text", value: child.value.slice(cursor, hit.start) });
          }
          nextChildren.push({
            type: "element",
            tagName: "span",
            properties: {
              "data-local-path": hit.path,
              "data-local-variant": "text",
            },
            children: [{ type: "text", value: hit.raw }],
          });
          cursor = hit.end;
        }
        if (cursor < child.value.length) {
          nextChildren.push({ type: "text", value: child.value.slice(cursor) });
        }
        continue;
      }
    }

    nextChildren.push(child);
  }

  node.children = nextChildren;
}

/**
 * Rehype plugin (runs after `rehype-sanitize` and `rehype-harden`) that turns
 * validated local file paths in inline `<code>` spans and bare prose into
 * structured `<span data-local-path="...">` markers without touching fenced
 * code blocks, links, or KaTeX math.
 */
export function rehypeLocalFilePaths() {
  return (tree: HastNode) => {
    transformHastNode(tree, false, false);
  };
}

type FeedbackState = { tone: "ok" | "error"; label: string } | null;

export interface MarkdownLocalPathProps {
  path: string;
  variant: "code" | "link" | "text";
  children: ReactNode;
}

function canInvokeLocalFileOpen(): boolean {
  if (typeof window === "undefined") return false;
  if (runtime.isRemote() || runtime.isGatewayWebapp()) return false;
  return typeof window.hermesDesktop?.openWorkspacePath === "function";
}

async function tryCopyPath(path: string): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(path);
    return true;
  } catch {
    return false;
  }
}

export function MarkdownLocalPath({ path, variant, children }: MarkdownLocalPathProps) {
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flash = useCallback((next: FeedbackState) => {
    setFeedback(next);
    if (typeof window === "undefined") return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setFeedback(null), 1800);
  }, []);

  const homeRelative = isHomeRelativePath(path);
  const localOpenAvailable = canInvokeLocalFileOpen() && !homeRelative;
  const executable = isExecutableLocalPath(path);
  const safeDefaultOpen = isSafeLocalOpenDefaultPath(path);

  const handleClick = useCallback(async () => {
    if (homeRelative || !canInvokeLocalFileOpen()) {
      const copied = await tryCopyPath(path);
      flash(
        copied
          ? { tone: "ok", label: "已复制路径" }
          : { tone: "error", label: homeRelative ? "不支持直接打开主目录相对路径" : "仅本地桌面端支持打开" },
      );
      return;
    }

    if (executable || !safeDefaultOpen) {
      const reveal = window.hermesDesktop?.revealInFileManager;
      if (isSafeLocalRevealPath(path) && typeof reveal === "function") {
        try {
          await reveal(path);
          flash({ tone: "ok", label: "已在文件夹中显示" });
          return;
        } catch {
          // Fall through to copy fallback below.
        }
      }
      const copied = await tryCopyPath(path);
      flash(
        copied
          ? { tone: "ok", label: "已复制路径" }
          : { tone: "error", label: "无法定位目标文件" },
      );
      return;
    }

    try {
      const res = await window.hermesDesktop?.openWorkspacePath?.({ path });
      if (res && res.ok === false) {
        throw new Error(res.body || "open failed");
      }
      flash({ tone: "ok", label: "已打开" });
    } catch {
      const copied = await tryCopyPath(path);
      flash(
        copied
          ? { tone: "error", label: "打开失败，已复制路径" }
          : { tone: "error", label: "无法打开本地路径" },
      );
    }
  }, [executable, flash, homeRelative, path, safeDefaultOpen]);

  const title = homeRelative
    ? `主目录相对路径不支持直接打开，点击复制路径：${path}`
    : !localOpenAvailable
      ? `当前模式不支持直接打开本机文件，点击复制路径：${path}`
      : executable || !safeDefaultOpen
        ? `安全提示：点击在文件管理器中定位该目标（不直接运行）：${path}`
        : `点击用系统默认程序打开：${path}`;

  return (
    <button
      type="button"
      className={s.pathButton}
      data-variant={variant}
      data-local-path={path}
      title={title}
      onClick={() => void handleClick()}
    >
      <span className={s.pathText}>{children}</span>
      {feedback ? (
        <span className={s.pathBadge} data-tone={feedback.tone} role="status">
          {feedback.tone === "ok" ? <CtrlCheckIcon size={12} aria-hidden="true" /> : null}
          {feedback.label}
        </span>
      ) : !localOpenAvailable ? (
        <ChatCopyIcon size={12} className={s.pathIcon} aria-hidden="true" />
      ) : executable || !safeDefaultOpen ? (
        <DocFolderOpenIcon size={12} className={s.pathIcon} aria-hidden="true" />
      ) : (
        <NavExternalIcon size={12} className={s.pathIcon} aria-hidden="true" />
      )}
    </button>
  );
}
