import { normalizeThemeVariant, type ThemeVariant } from "@hermes/shared-ui";

/**
 * 内置头像「小团子」：智能体、档案没上传图片时用。一共 20 个，SVG 放在 `assets/blob-avatars/`
 * （64×64、透明背景、扁平纯色，设计稿由 Gemini 出，见 PR 说明）。
 *
 * 用户在「编辑智能体」里挑一个，存进 `ui_meta['hermes-bots'].blob`（例如 `"blob-07"`）；
 * 没挑过就按档案名稳定地分一个（`blobIdOf`），同一个档案在侧栏、对话、群聊里都是同一个。
 * 注意：分配靠「哈希 % 个数」，加减团子会让没挑过的档案换头像，要加就一起改这里的说明。
 */

const files = import.meta.glob<string>("../../assets/blob-avatars/blob-*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

export type BlobEyeKind = "open" | "wink" | "arc";
export type BlobSingleEyeKind = "open" | "arc";

export type BlobSvgShape =
  | {
      tag: "path";
      d: string;
      fill?: string;
      stroke?: string;
      strokeWidth?: string;
      strokeLinecap?: string;
    }
  | {
      tag: "circle";
      cx: number;
      cy: number;
      r: number;
      fill?: string;
      opacity?: string;
    }
  | {
      tag: "ellipse";
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      fill?: string;
      opacity?: string;
    };

export interface BlobEyeLayer {
  html: string;
  glintHtml: string;
  cx: number;
  cy: number;
  kind: BlobSingleEyeKind;
  shape: BlobSvgShape;
  glintShapes: readonly BlobSvgShape[];
}

export interface BlobLayers {
  id: string;
  /** 身体主轮廓 + 底部月牙阴影 */
  bodyHtml: string;
  /** 腮红（可选） */
  blushHtml: string;
  /** 微笑嘴部（可选） */
  mouthHtml: string;
  bodyShapes: readonly BlobSvgShape[];
  blushShapes: readonly BlobSvgShape[];
  mouthShapes: readonly BlobSvgShape[];
  leftEye: BlobEyeLayer;
  rightEye: BlobEyeLayer;
  eyeKind: BlobEyeKind;
  /** 0..1 确定性错峰相位 */
  phaseSeed: number;
}

export interface BlobAvatar {
  /** `blob-01` … `blob-20`。 */
  id: string;
  /** 序号（1 起），界面上叫「团子 N」。 */
  index: number;
  /** 原始 SVG（透明背景）。 */
  svg: string;
  /** 透明背景的图片地址，界面里放在方框容器上。 */
  src: string;
  /** 模块加载期一次性解析缓存的结构化矢量图层。 */
  layers: BlobLayers;
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function fnv1a32(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseSvgAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    attrs[match[1]!] = match[2]!;
  }
  return attrs;
}

function parseQuadraticArcCenter(d: string): { cx: number; cy: number } {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (nums.length >= 6) {
    const cx = round2((nums[0]! + nums[2]! + nums[4]!) / 3);
    const cy = round2((nums[1]! + nums[3]! + nums[5]!) / 3);
    return { cx, cy };
  }
  return { cx: 32, cy: 31 };
}

interface ParsedSvgNode {
  raw: string;
  shape: BlobSvgShape;
  attrs: Record<string, string>;
}

function parseInnerSvgNodes(svg: string): ParsedSvgNode[] {
  const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  const nodes: ParsedSvgNode[] = [];
  const tagRe = /<(path|circle|ellipse)\b([^>]*?)\/>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(inner)) !== null) {
    const tag = match[1] as "path" | "circle" | "ellipse";
    const attrs = parseSvgAttributes(match[2] ?? "");
    const raw = match[0];
    if (tag === "path") {
      nodes.push({
        raw,
        attrs,
        shape: {
          tag: "path",
          d: attrs.d ?? "",
          fill: attrs.fill,
          stroke: attrs.stroke,
          strokeWidth: attrs["stroke-width"],
          strokeLinecap: attrs["stroke-linecap"],
        },
      });
    } else if (tag === "circle") {
      nodes.push({
        raw,
        attrs,
        shape: {
          tag: "circle",
          cx: Number(attrs.cx ?? 0),
          cy: Number(attrs.cy ?? 0),
          r: Number(attrs.r ?? 0),
          fill: attrs.fill,
          opacity: attrs.opacity,
        },
      });
    } else {
      nodes.push({
        raw,
        attrs,
        shape: {
          tag: "ellipse",
          cx: Number(attrs.cx ?? 0),
          cy: Number(attrs.cy ?? 0),
          rx: Number(attrs.rx ?? 0),
          ry: Number(attrs.ry ?? 0),
          fill: attrs.fill,
          opacity: attrs.opacity,
        },
      });
    }
  }
  return nodes;
}

const FALLBACK_LEFT_EYE: BlobEyeLayer = {
  html: '<circle cx="24" cy="31" r="3.5" fill="#2b2420"/>',
  glintHtml: "",
  cx: 24,
  cy: 31,
  kind: "open",
  shape: { tag: "circle", cx: 24, cy: 31, r: 3.5, fill: "#2b2420" },
  glintShapes: [],
};

const FALLBACK_RIGHT_EYE: BlobEyeLayer = {
  html: '<circle cx="40" cy="31" r="3.5" fill="#2b2420"/>',
  glintHtml: "",
  cx: 40,
  cy: 31,
  kind: "open",
  shape: { tag: "circle", cx: 40, cy: 31, r: 3.5, fill: "#2b2420" },
  glintShapes: [],
};

/**
 * 将 64×64 团子原始 SVG 解析为身体、腮红、嘴部、左右眼与高光分层描述。
 * 全程仅在模块加载时对 20 份资产各执行一次，不修改原始 `.svg` 文件。
 */
export function parseBlobSvgLayers(id: string, svg: string): BlobLayers {
  const nodes = parseInnerSvgNodes(svg.trim());
  const bodyNodes = nodes.slice(0, 2);
  const faceNodes = nodes.slice(2);

  const blushNodes: ParsedSvgNode[] = [];
  const mouthNodes: ParsedSvgNode[] = [];
  const glintNodes: Array<{ node: ParsedSvgNode; cx: number; cy: number }> = [];
  const rawEyes: Array<{
    node: ParsedSvgNode;
    cx: number;
    cy: number;
    kind: BlobSingleEyeKind;
    glints: ParsedSvgNode[];
  }> = [];

  for (const node of faceNodes) {
    const fill = (node.attrs.fill ?? "").toLowerCase();
    const opacity = node.attrs.opacity;

    if (node.shape.tag === "ellipse" && (opacity === "0.5" || fill === "#ff8a9a")) {
      blushNodes.push(node);
      continue;
    }

    if (node.shape.tag === "circle" && fill === "#ffffff") {
      glintNodes.push({ node, cx: node.shape.cx, cy: node.shape.cy });
      continue;
    }

    if (node.shape.tag === "circle" || node.shape.tag === "ellipse") {
      rawEyes.push({
        node,
        cx: node.shape.cx,
        cy: node.shape.cy,
        kind: "open",
        glints: [],
      });
      continue;
    }

    if (node.shape.tag === "path" && fill === "none") {
      const { cx, cy } = parseQuadraticArcCenter(node.shape.d);
      const strokeWidth = Number(node.attrs["stroke-width"] ?? 0);
      // 微笑嘴部线条较细（2.5）且位置偏下（y >= 35），弯弧眼线条较粗（3.3–3.4）且位置偏上。
      if ((strokeWidth > 0 && strokeWidth <= 2.8) || cy >= 34.5) {
        mouthNodes.push(node);
      } else {
        rawEyes.push({
          node,
          cx,
          cy,
          kind: "arc",
          glints: [],
        });
      }
    }
  }

  rawEyes.sort((a, b) => a.cx - b.cx);

  for (const glint of glintNodes) {
    let closest = rawEyes[0];
    let bestDist = Infinity;
    for (const eye of rawEyes) {
      const dist = Math.hypot(glint.cx - eye.cx, glint.cy - eye.cy);
      if (dist < bestDist) {
        bestDist = dist;
        closest = eye;
      }
    }
    closest?.glints.push(glint.node);
  }

  const toEyeLayer = (
    entry: (typeof rawEyes)[number] | undefined,
    fallback: BlobEyeLayer,
  ): BlobEyeLayer => {
    if (!entry) return fallback;
    return {
      html: entry.node.raw,
      glintHtml: entry.glints.map((g) => g.raw).join(""),
      cx: entry.cx,
      cy: entry.cy,
      kind: entry.kind,
      shape: entry.node.shape,
      glintShapes: entry.glints.map((g) => g.shape),
    };
  };

  const leftEye = toEyeLayer(rawEyes[0], FALLBACK_LEFT_EYE);
  const rightEye = toEyeLayer(rawEyes[1], FALLBACK_RIGHT_EYE);
  const eyeKind: BlobEyeKind =
    leftEye.kind === "open" && rightEye.kind === "open"
      ? "open"
      : leftEye.kind === "arc" && rightEye.kind === "arc"
        ? "arc"
        : "wink";

  return {
    id,
    bodyHtml: bodyNodes.map((n) => n.raw).join(""),
    blushHtml: blushNodes.map((n) => n.raw).join(""),
    mouthHtml: mouthNodes.map((n) => n.raw).join(""),
    bodyShapes: bodyNodes.map((n) => n.shape),
    blushShapes: blushNodes.map((n) => n.shape),
    mouthShapes: mouthNodes.map((n) => n.shape),
    leftEye,
    rightEye,
    eyeKind,
    phaseSeed: (fnv1a32(id) % 10000) / 10000,
  };
}

export const BLOB_AVATARS: readonly BlobAvatar[] = Object.entries(files)
  .map(([path, svg]) => ({ id: path.replace(/^.*\/(blob-\d+)\.svg$/, "$1"), svg: svg.trim() }))
  .sort((a, b) => a.id.localeCompare(b.id))
  .map(({ id, svg }, i) => ({
    id,
    index: i + 1,
    svg,
    src: svgDataUrl(svg),
    layers: parseBlobSvgLayers(id, svg),
  }));

const BY_ID = new Map(BLOB_AVATARS.map((blob) => [blob.id, blob]));

/** 获取指定团子的结构化图层描述（模块加载期已缓存）。 */
export function blobLayers(id: string): BlobLayers {
  return blobAvatar(id).layers;
}

/** 认得的团子 id；别的写法（旧数据、别的客户端写的）当没选。 */
export function normalizeBlobId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return BY_ID.has(id) ? id : undefined;
}

/** 按名字稳定地分一个团子（FNV-1a）。 */
export function blobIdOf(seed: string): string {
  return BLOB_AVATARS[fnv1a32(seed) % BLOB_AVATARS.length]!.id;
}

export function blobAvatar(id: string): BlobAvatar {
  return BY_ID.get(id) ?? BLOB_AVATARS[0]!;
}

const THEME_CHIP_FALLBACK: Readonly<Record<ThemeVariant, string>> = {
  "light-modern": "#ececeb",
  "dark-modern": "#2a2a2a",
};

/** 方框容器的底色：跟着主题（`--h-bg-chip`）。取不到（测试/SSR 环境）时按主题名回退。 */
export function blobBackground(theme?: string): string {
  const normalized = theme ? normalizeThemeVariant(theme) : undefined;
  if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const domTheme = document.documentElement.getAttribute("data-theme");
    if (!normalized || !domTheme || domTheme === normalized) {
      const value = getComputedStyle(document.documentElement).getPropertyValue("--h-bg-chip").trim();
      if (value && !value.startsWith("var(")) return value;
    }
  }
  return (normalized && THEME_CHIP_FALLBACK[normalized]) || THEME_CHIP_FALLBACK["light-modern"];
}

/**
 * 带方框底色的团子图片地址，给只能放一张图的地方用（比如对话里的头像位）。
 * 底色在生成时按当前主题取，所以要在渲染时调用。
 */
export function blobAvatarImageUrl(id: string, background = blobBackground()): string {
  const inner = blobAvatar(id).svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  const fill = background.replace(/[<>&"']/g, "");
  return svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">`
    + `<rect width="64" height="64" fill="${fill}"/>${inner}</svg>`,
  );
}
