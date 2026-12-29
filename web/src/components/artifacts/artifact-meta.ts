import {
  buildArtifactSandboxUrl,
  type ArtifactKind,
  type ArtifactSandboxInfo,
  type ArtifactSource,
  type ArtifactThemeMode,
} from "@hermes/protocol";
import { resolveDemoArtifactFileUrl } from "@/demo/flag";
import { runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";

export const ARTIFACT_KIND_LABELS: Record<ArtifactKind, string> = {
  page: "页面",
  slides: "幻灯片",
  markdown: "文档",
  code: "代码",
  svg: "矢量图",
  image: "图片",
  pdf: "PDF",
  files: "文件包",
  link: "链接",
};

export const ARTIFACT_SOURCE_LABELS: Record<ArtifactSource, string> = {
  published: "已发布",
  auto: "自动收纳",
};

export type ArtifactCategoryFilter =
  | "all"
  | "page"
  | "slides"
  | "markdown"
  | "code"
  | "image"
  | "pdf_files"
  | "link";

export interface ArtifactCategoryTab {
  id: ArtifactCategoryFilter;
  label: string;
  /** Comma-separated `kind` query param passed to Core `GET /api/artifacts`, or undefined for all. */
  kindParam?: string;
  kinds: readonly ArtifactKind[];
}

export const ARTIFACT_CATEGORY_TABS: readonly ArtifactCategoryTab[] = [
  { id: "all", label: "全部", kinds: ["page", "slides", "markdown", "code", "svg", "image", "pdf", "files", "link"] },
  { id: "page", label: "页面", kindParam: "page,svg", kinds: ["page", "svg"] },
  { id: "slides", label: "幻灯片", kindParam: "slides", kinds: ["slides"] },
  { id: "markdown", label: "文档", kindParam: "markdown", kinds: ["markdown"] },
  { id: "code", label: "代码", kindParam: "code", kinds: ["code"] },
  { id: "image", label: "图片", kindParam: "image", kinds: ["image"] },
  { id: "pdf_files", label: "PDF·文件", kindParam: "pdf,files", kinds: ["pdf", "files"] },
  { id: "link", label: "链接", kindParam: "link", kinds: ["link"] },
];

export function countForCategory(
  tab: ArtifactCategoryTab,
  countsByKind: Record<string, number> | undefined,
  total: number,
): number {
  if (tab.id === "all") {
    if (!countsByKind) return total;
    const values = Object.values(countsByKind);
    if (values.length === 0) return total;
    return values.reduce((sum, count) => sum + (Number.isFinite(count) ? count : 0), 0);
  }
  if (!countsByKind) return 0;
  return tab.kinds.reduce((sum, kind) => sum + (countsByKind[kind] ?? 0), 0);
}

/**
 * Resolve the preview/stream URL for a versioned artifact file.
 * Prefers the Rust loopback preview sandbox when available (required for HTML
 * CSP isolation + PDF Range streaming in Tauri), and falls back to Core's
 * `/api/artifacts/{slug}/versions/{version}/files/{path}` route in web mode.
 */
export function resolveArtifactFileUrl(
  sandboxInfo: ArtifactSandboxInfo | null | undefined,
  options: {
    slug: string;
    version: number;
    path: string;
    mode?: ArtifactThemeMode;
    theme?: string;
    profile?: string | null;
  },
): string {
  const demoUrl = resolveDemoArtifactFileUrl(options.slug, options.version, options.path);
  if (demoUrl !== null) {
    return demoUrl;
  }
  if (sandboxInfo) {
    return buildArtifactSandboxUrl(sandboxInfo, options);
  }
  const encodedPath = options.path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return runtime.getApiUrl(
    withProfileQuery(
      `/api/artifacts/${encodeURIComponent(options.slug)}/versions/${options.version}/files/${encodedPath}`,
      options.profile,
    ),
  );
}

export function sanitizeExportFilename(title: string, fallbackExt: string): string {
  const cleaned = title
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  const base = cleaned || "artifact";
  if (base.toLowerCase().endsWith(`.${fallbackExt.toLowerCase()}`)) {
    return base;
  }
  return `${base}.${fallbackExt}`;
}

export function formatArtifactTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function describeReportExportUnavailableReason(reason: string | undefined): string {
  switch (reason) {
    case "documents_env_missing":
      return "尚未安装 documents 文档导出环境，当前仅支持 Markdown 导出";
    case "remote_workspace":
      return "远程工作区不支持本机 Word/PDF 导出，可使用 Markdown 导出";
    case "helper_missing":
      return "当前内核未安装文档导出助手脚本，请更新内置技能或使用 Markdown 导出";
    default:
      return reason ? `暂不可用（${reason}）` : "当前环境暂不支持该格式导出";
  }
}

export function canToggleArtifactSourceView(kind: ArtifactKind): boolean {
  return (
    kind === "page" ||
    kind === "slides" ||
    kind === "markdown" ||
    kind === "svg" ||
    kind === "files"
  );
}
