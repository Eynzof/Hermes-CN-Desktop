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

export interface BlobAvatar {
  /** `blob-01` … `blob-20`。 */
  id: string;
  /** 序号（1 起），界面上叫「团子 N」。 */
  index: number;
  /** 原始 SVG（透明背景）。 */
  svg: string;
  /** 透明背景的图片地址，界面里放在方框容器上。 */
  src: string;
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const BLOB_AVATARS: readonly BlobAvatar[] = Object.entries(files)
  .map(([path, svg]) => ({ id: path.replace(/^.*\/(blob-\d+)\.svg$/, "$1"), svg: svg.trim() }))
  .sort((a, b) => a.id.localeCompare(b.id))
  .map(({ id, svg }, i) => ({ id, index: i + 1, svg, src: svgDataUrl(svg) }));

const BY_ID = new Map(BLOB_AVATARS.map((blob) => [blob.id, blob]));

/** 认得的团子 id；别的写法（旧数据、别的客户端写的）当没选。 */
export function normalizeBlobId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return BY_ID.has(id) ? id : undefined;
}

/** 按名字稳定地分一个团子（FNV-1a）。 */
export function blobIdOf(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return BLOB_AVATARS[hash % BLOB_AVATARS.length]!.id;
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
