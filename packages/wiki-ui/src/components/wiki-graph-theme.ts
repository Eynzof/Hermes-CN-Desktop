/**
 * Dynamic Canvas 2D color resolution strictly derived from `@hermes/shared-ui`
 * CSS custom properties (`--h-*`) with CSS system-color fallbacks (zero hardcoded hex).
 * Includes an offscreen radial-glow sprite cache and an O(1) spatial hash grid
 * for collision-avoiding label placement.
 */

export interface GraphThemeColors {
  readonly isDark: boolean;
  readonly bg: string;
  readonly ink: string;
  readonly ink2: string;
  readonly ink3: string;
  readonly ink4: string;
  readonly edge: string;
  readonly edgeMention: string;
  readonly accent: string;
  readonly accentHalo: string;
  readonly info: string;
  readonly ok: string;
  readonly warn: string;
  readonly err: string;
  readonly pillBg: string;
  readonly pillBorder: string;
  readonly ringSolid: string;
  readonly ringDashed: string;
  readonly tether: string;
  readonly sectorText: string;
  readonly gridDotRgb: readonly [number, number, number];
  readonly gridCross: string;
  readonly keyLight: string;
  readonly meGlow: string;
  readonly meRing: string;
  readonly reticleInfo: string;
  readonly reticleWarn: string;
  readonly treeRing: string;
  readonly northStarRing: string;
}

export function parseRgb(color: string): readonly [number, number, number] | null {
  const s = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const h = hex[1]!;
    if (h.length === 3) {
      return [
        Number.parseInt(h[0]! + h[0]!, 16),
        Number.parseInt(h[1]! + h[1]!, 16),
        Number.parseInt(h[2]! + h[2]!, 16),
      ];
    }
    return [
      Number.parseInt(h.slice(0, 2), 16),
      Number.parseInt(h.slice(2, 4), 16),
      Number.parseInt(h.slice(4, 6), 16),
    ];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
}

export function withAlpha(color: string, alpha: number): string {
  const rgb = parseRgb(color);
  return rgb ? `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})` : color;
}

function isDarkColor(color: string, el: HTMLElement | null): boolean {
  const attr =
    el?.closest("[data-theme]")?.getAttribute("data-theme") ??
    (typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") : null);
  if (attr?.includes("dark")) return true;
  if (attr?.includes("light")) return false;
  const rgb = parseRgb(color);
  if (!rgb) return false;
  const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return lum < 128;
}

export function readGraphThemeColors(el: HTMLElement | null): GraphThemeColors {
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  const target = el ?? docEl;
  const cs = typeof getComputedStyle === "function" && target ? getComputedStyle(target) : null;
  const v = (name: string) => cs?.getPropertyValue(name).trim() || "";

  const bg = v("--h-bg-canvas") || v("--h-color-bg-surface") || "Canvas";
  const surface = v("--h-bg-elevated") || v("--h-bg-pane") || bg;
  const ink = v("--h-text") || v("--h-color-fg-default") || "CanvasText";
  const ink2 = v("--h-text-2") || v("--h-color-fg-muted") || ink;
  const ink3 = v("--h-text-3") || v("--h-color-fg-subtle") || "GrayText";
  const ink4 = v("--h-text-4") || ink3;
  const info = v("--h-info") || v("--h-color-info-fg") || "Highlight";
  const ok = v("--h-ok") || v("--h-color-success-fg") || info;
  const warn = v("--h-warn") || v("--h-color-warning-fg") || info;
  const err = v("--h-err") || v("--h-color-danger-fg") || warn;
  const border = v("--h-line-strong") || v("--h-color-border-strong") || withAlpha(ink, 0.16);
  const dark = isDarkColor(bg, el);
  const dotRgb = parseRgb(ink) ?? (dark ? ([241, 241, 239] as const) : ([24, 24, 27] as const));

  return {
    isDark: dark,
    bg,
    ink,
    ink2,
    ink3,
    ink4,
    edge: withAlpha(ink, dark ? 0.13 : 0.12),
    edgeMention: withAlpha(ink, dark ? 0.1 : 0.1),
    accent: info,
    accentHalo: withAlpha(info, dark ? 0.24 : 0.16),
    info,
    ok,
    warn,
    err,
    pillBg: withAlpha(surface, dark ? 0.94 : 0.96),
    pillBorder: border,
    ringSolid: withAlpha(ink, dark ? 0.065 : 0.075),
    ringDashed: withAlpha(ink, dark ? 0.04 : 0.05),
    tether: withAlpha(ink, dark ? 0.14 : 0.12),
    sectorText: withAlpha(ink, dark ? 0.22 : 0.26),
    gridDotRgb: dotRgb,
    gridCross: withAlpha(ink, dark ? 0.065 : 0.075),
    keyLight: withAlpha(ink, dark ? 0.04 : 0.028),
    meGlow: withAlpha(ink, dark ? 0.22 : 0.12),
    meRing: withAlpha(ink, dark ? 0.34 : 0.28),
    reticleInfo: withAlpha(info, dark ? 0.24 : 0.2),
    reticleWarn: withAlpha(warn, dark ? 0.26 : 0.22),
    treeRing: withAlpha(ink, dark ? 0.28 : 0.24),
    northStarRing: withAlpha(ink, dark ? 0.44 : 0.38),
  };
}

export function screenRadius(baseR: number, scale: number): number {
  return Math.min(7.8, Math.max(2.0, baseR * Math.pow(Math.max(0.2, scale), 0.34)));
}

export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Pre-rendered radial glow sprite cache to avoid per-frame gradient allocations. */
export class GlowSpriteCache {
  private readonly cache = new Map<string, HTMLCanvasElement | null>();

  get(color: string, size = 64): HTMLCanvasElement | null {
    const key = `${color}:${size}`;
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    if (typeof document === "undefined") {
      this.cache.set(key, null);
      return null;
    }
    try {
      const c = document.createElement("canvas");
      c.width = size;
      c.height = size;
      const g = c.getContext("2d");
      if (!g || typeof g.createRadialGradient !== "function") {
        this.cache.set(key, null);
        return null;
      }
      const r = size / 2;
      const grad = g.createRadialGradient(r, r, 0, r, r, r);
      grad.addColorStop(0, color);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
      this.cache.set(key, c);
      return c;
    } catch {
      this.cache.set(key, null);
      return null;
    }
  }

  clear(): void {
    this.cache.clear();
  }
}

type Box = readonly [number, number, number, number];

/** O(1) spatial hash grid for collision-avoiding label culling. */
export class SpatialLabelGrid {
  private readonly cellSize: number;
  private readonly cells = new Map<string, Box[]>();

  constructor(cellSize = 64) {
    this.cellSize = cellSize;
  }

  private cellRange(x1: number, y1: number, x2: number, y2: number) {
    return {
      cx0: Math.floor(x1 / this.cellSize),
      cx1: Math.floor(x2 / this.cellSize),
      cy0: Math.floor(y1 / this.cellSize),
      cy1: Math.floor(y2 / this.cellSize),
    };
  }

  overlaps(x1: number, y1: number, x2: number, y2: number): boolean {
    const { cx0, cx1, cy0, cy1 } = this.cellRange(x1, y1, x2, y2);
    for (let cx = cx0; cx <= cx1; cx += 1) {
      for (let cy = cy0; cy <= cy1; cy += 1) {
        const list = this.cells.get(`${cx},${cy}`);
        if (!list) continue;
        for (const b of list) {
          if (x1 < b[2] && x2 > b[0] && y1 < b[3] && y2 > b[1]) return true;
        }
      }
    }
    return false;
  }

  insert(x1: number, y1: number, x2: number, y2: number): void {
    const box: Box = [x1, y1, x2, y2];
    const { cx0, cx1, cy0, cy1 } = this.cellRange(x1, y1, x2, y2);
    for (let cx = cx0; cx <= cx1; cx += 1) {
      for (let cy = cy0; cy <= cy1; cy += 1) {
        const key = `${cx},${cy}`;
        let list = this.cells.get(key);
        if (!list) {
          list = [];
          this.cells.set(key, list);
        }
        list.push(box);
      }
    }
  }
}
