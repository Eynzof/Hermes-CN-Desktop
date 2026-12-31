/**
 * High-craft Canvas 2D renderer for the Memory Observatory v2 Star-Map:
 * - Zero opaque fillRect(bg); camera-coupled 2-octave pinhole grid (24px/48px)
 *   + 120px crosses + radial desk-lamp Key Light via offscreen glow sprites
 * - Self-anchored "我" breathing core + concentric Orrery orbital guides
 * - Batched 2-pass monochrome background edges (solid explicit + dotted mention)
 * - Curved luminous focused incident edges with real src -> dst directional flow
 * - Rotating Optical Astrolabe Reticle (18° -> 0° spring lock)
 * - Live Recall Comets + 1-ring cobalt bloom
 * - Achromatic rest stars with 90-day sediment (0.70), Evolution Tree-Ring arcs,
 *   North Star gyroscope ticks, amber conflict orbits & Sovereignty healing shockwaves
 * - O(1) SpatialLabelGrid collision culling & privacy mask support
 */

import {
  ORRERY_RING_RADII,
  type GraphSector,
  type SimGraphEdge,
  type SimGraphNode,
} from "../notesGraph";
import type { HudInsets } from "./wiki-canvas-camera";
import {
  GlowSpriteCache,
  SpatialLabelGrid,
  roundRectPath,
  screenRadius,
  withAlpha,
  type GraphThemeColors,
} from "./wiki-graph-theme";

export interface LiveRecallComet {
  readonly target: SimGraphNode;
  p: number;
}

export interface DrawObservatoryParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly w: number;
  readonly h: number;
  readonly cam: { readonly x: number; readonly y: number; readonly scale: number };
  readonly nodes: readonly SimGraphNode[];
  readonly edges: readonly SimGraphEdge[];
  readonly sectors: readonly GraphSector[];
  readonly colors: GraphThemeColors;
  readonly sprites: GlowSpriteCache;
  readonly neighbors: ReadonlyMap<string, ReadonlySet<string>>;
  readonly selectedUid: string | null;
  readonly hoverUid: string | null;
  readonly visualFocusUid: string | null;
  readonly focusMix: number;
  readonly reticleAngle: number;
  readonly matchSet: ReadonlySet<string> | null;
  readonly filterMode: "all" | "pinned" | "clarify";
  readonly showMentions: boolean;
  readonly cutoffMs: number | null;
  readonly privacyMasked: boolean;
  readonly drawerOpen: boolean;
  readonly reducedMotion: boolean;
  readonly animTime: number;
  readonly comets: readonly LiveRecallComet[];
  readonly hudInsets?: HudInsets | undefined;
}

function safeDrawSprite(
  ctx: CanvasRenderingContext2D,
  sprite: HTMLCanvasElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (!sprite || typeof ctx.drawImage !== "function") return;
  ctx.drawImage(sprite, x, y, w, h);
}

function drawOpticalPinholePlane(
  ctx: CanvasRenderingContext2D,
  colors: GraphThemeColors,
  sprites: GlowSpriteCache,
  w: number,
  h: number,
  cam: { readonly x: number; readonly y: number; readonly scale: number },
  focusX: number,
  focusY: number,
): void {
  const baseStep = cam.scale < 0.58 ? 48 : 24;
  const step = Math.max(12, baseStep * cam.scale);
  const major = step * 5;
  const ox = (((cam.x * 0.94) % step) + step) % step;
  const oy = (((cam.y * 0.94) % step) + step) % step;

  // Radial desk-lamp Key Light centered on focus or "我" origin.
  const keyR = 340;
  const keySprite = sprites.get(colors.keyLight, 128);
  safeDrawSprite(ctx, keySprite, focusX - keyR, focusY - keyR, keyR * 2, keyR * 2);

  // Two-octave camera-coupled pinhole dots with subtle radial boost around focus.
  const [dr, dg, db] = colors.gridDotRgb;
  const baseAlpha = colors.isDark ? 0.045 : 0.065;
  const boostScale = colors.isDark ? 0.1 : 0.07;

  // Batch far dots in one fillStyle, boost only dots inside the Key Light radius.
  ctx.fillStyle = `rgba(${dr},${dg},${db},${baseAlpha.toFixed(3)})`;
  for (let x = ox; x < w; x += step) {
    for (let y = oy; y < h; y += step) {
      const dx = x - focusX;
      const dy = y - focusY;
      if (dx * dx + dy * dy >= 360 * 360) {
        ctx.fillRect(x - 0.65, y - 0.65, 1.3, 1.3);
      }
    }
  }
  for (let x = ox; x < w; x += step) {
    for (let y = oy; y < h; y += step) {
      const d = Math.hypot(x - focusX, y - focusY);
      if (d < 360) {
        const a = baseAlpha + (1 - d / 360) * boostScale;
        ctx.fillStyle = `rgba(${dr},${dg},${db},${a.toFixed(3)})`;
        ctx.fillRect(x - 0.65, y - 0.65, 1.3, 1.3);
      }
    }
  }

  // 120px precision registration crosses.
  const mx0 = (((cam.x * 0.94) % major) + major) % major;
  const my0 = (((cam.y * 0.94) % major) + major) % major;
  ctx.strokeStyle = colors.gridCross;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = mx0; x < w; x += major) {
    for (let y = my0; y < h; y += major) {
      ctx.moveTo(x - 3.5, y);
      ctx.lineTo(x + 3.5, y);
      ctx.moveTo(x, y - 3.5);
      ctx.lineTo(x, y + 3.5);
    }
  }
  ctx.stroke();
}

export function drawObservatoryCanvas(params: DrawObservatoryParams): void {
  const {
    ctx,
    w,
    h,
    cam,
    nodes,
    edges,
    sectors,
    colors,
    sprites,
    neighbors,
    selectedUid,
    hoverUid,
    visualFocusUid,
    focusMix,
    reticleAngle,
    matchSet,
    filterMode,
    showMentions,
    cutoffMs,
    privacyMasked,
    drawerOpen,
    reducedMotion,
    animTime,
    comets,
    hudInsets,
  } = params;

  // Transparent clear so --h-bg-canvas CSS surface stays unmasked (zero opaque fillRect).
  ctx.clearRect(0, 0, w, h);

  const visibleUids = new Set<string>();
  for (const n of nodes) {
    n.sx = n.x * cam.scale + cam.x;
    n.sy = n.y * cam.scale + cam.y;
    const birth = n.birthAnim ?? 1;
    n.sr = screenRadius(n.radius, cam.scale) * Math.max(0.05, birth);
    if (cutoffMs === null || n.createdAt <= cutoffMs) {
      visibleUids.add(n.uid);
    }
  }

  const focusUid = focusMix > 0.01 ? visualFocusUid : null;
  let focusNode: SimGraphNode | null = null;
  if (focusUid && visibleUids.has(focusUid)) {
    for (const n of nodes) {
      if (n.uid === focusUid) {
        focusNode = n;
        break;
      }
    }
  }
  const focusNeighbors = focusNode ? (neighbors.get(focusNode.uid) ?? null) : null;

  const meX = cam.x;
  const meY = cam.y;
  const lightX = focusNode ? focusNode.sx : meX;
  const lightY = focusNode ? focusNode.sy : meY;

  // 1. Optical pinhole plane + radial Key Light.
  drawOpticalPinholePlane(ctx, colors, sprites, w, h, cam, lightX, lightY);

  // 2. Concentric Orrery guide rings around "我".
  ctx.save?.();
  ORRERY_RING_RADII.forEach((radius, idx) => {
    ctx.beginPath();
    ctx.setLineDash?.(idx > 0 ? [2, 6] : []);
    ctx.arc(meX, meY, radius * cam.scale, 0, Math.PI * 2);
    ctx.strokeStyle = idx === 0 ? colors.ringSolid : colors.ringDashed;
    ctx.lineWidth = 1;
    ctx.stroke();
  });
  ctx.restore?.();

  // Low-contrast sector rim labels (only when dataset.sectors is populated: nodes >= 12 & communities >= 2).
  if (sectors.length >= 2) {
    ctx.save?.();
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
    ctx.fillStyle = colors.sectorText;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const safeRight = drawerOpen ? w - 412 : w - 56;
    for (const sec of sectors) {
      const lx = meX + Math.cos(sec.angle) * 384 * cam.scale;
      const ly = Math.max(76, Math.min(h - 92, meY + Math.sin(sec.angle) * 362 * cam.scale));
      if (lx > 56 && lx < safeRight) {
        const text = privacyMasked
          ? "· · ·"
          : sec.label.length > 10
            ? `${sec.label.slice(0, 9)}…`
            : sec.label;
        ctx.fillText(text, lx, ly);
      }
    }
    ctx.restore?.();
  }

  // 3. Batched 2-pass background edges (explicit solid + dotted monochrome mention).
  ctx.save?.();
  ctx.lineWidth = edges.length > 1000 ? 0.65 : 0.85;
  ctx.strokeStyle = colors.edge;
  ctx.globalAlpha = matchSet !== null ? 0.42 : 1 - focusMix * 0.68;
  ctx.beginPath();
  for (const e of edges) {
    if (e.kind === "mention") continue;
    if (!visibleUids.has(e.a.uid) || !visibleUids.has(e.b.uid)) continue;
    if (focusNode && (e.a.uid === focusNode.uid || e.b.uid === focusNode.uid)) continue;
    if (matchSet && !matchSet.has(e.a.uid) && !matchSet.has(e.b.uid)) continue;
    const { sx: ax, sy: ay } = e.a;
    const { sx: bx, sy: by } = e.b;
    if ((ax < -40 && bx < -40) || (ax > w + 40 && bx > w + 40) || (ay < -40 && by < -40) || (ay > h + 40 && by > h + 40)) {
      continue;
    }
    const dp = e.drawProgress;
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax + (bx - ax) * dp, ay + (by - ay) * dp);
  }
  ctx.stroke();

  if (showMentions) {
    ctx.setLineDash?.([2, 4.5]);
    ctx.strokeStyle = colors.edgeMention;
    ctx.globalAlpha = matchSet !== null ? 0.32 : (1 - focusMix * 0.72) * 0.9;
    ctx.beginPath();
    for (const e of edges) {
      if (e.kind !== "mention") continue;
      if (!visibleUids.has(e.a.uid) || !visibleUids.has(e.b.uid)) continue;
      if (focusNode && (e.a.uid === focusNode.uid || e.b.uid === focusNode.uid)) continue;
      if (matchSet && !matchSet.has(e.a.uid) && !matchSet.has(e.b.uid)) continue;
      const dp = e.drawProgress;
      ctx.moveTo(e.a.sx, e.a.sy);
      ctx.lineTo(e.a.sx + (e.b.sx - e.a.sx) * dp, e.a.sy + (e.b.sy - e.a.sy) * dp);
    }
    ctx.stroke();
  }
  ctx.restore?.();

  // Subtle hairline tethers from "我" origin core to Ring-0 North Stars.
  ctx.save?.();
  ctx.strokeStyle = colors.tether;
  ctx.lineWidth = 0.85;
  ctx.globalAlpha = focusNode ? 0.45 : 0.9;
  ctx.beginPath();
  for (const n of nodes) {
    if (n.ring === 0 && visibleUids.has(n.uid)) {
      ctx.moveTo(meX, meY);
      ctx.lineTo(n.sx, n.sy);
    }
  }
  ctx.stroke();
  ctx.restore?.();

  // 4. Focused incident edges (curved Bezier + directional flow along real src -> dst).
  if (focusNode) {
    const edgeColor = focusNode.clarifyCount > 0 ? colors.warn : colors.info;
    for (const e of edges) {
      if (!visibleUids.has(e.a.uid) || !visibleUids.has(e.b.uid)) continue;
      if (e.kind === "mention" && !showMentions) continue;
      if (e.a.uid !== focusNode.uid && e.b.uid !== focusNode.uid) continue;

      const srcNode = e.a.uid === e.srcUid ? e.a : e.b;
      const dstNode = srcNode === e.a ? e.b : e.a;
      const mx = (srcNode.sx + dstNode.sx) / 2;
      const my = (srcNode.sy + dstNode.sy) / 2;
      const dx = dstNode.sx - srcNode.sx;
      const dy = dstNode.sy - srcNode.sy;
      const cpx = mx - dy * e.curve;
      const cpy = my + dx * e.curve;

      ctx.save?.();
      ctx.beginPath();
      ctx.moveTo(srcNode.sx, srcNode.sy);
      if (typeof ctx.quadraticCurveTo === "function") {
        ctx.quadraticCurveTo(cpx, cpy, dstNode.sx, dstNode.sy);
      } else {
        ctx.lineTo(dstNode.sx, dstNode.sy);
      }
      ctx.strokeStyle = edgeColor;
      ctx.lineWidth = e.kind === "mention" ? 1.15 : 1.6;
      if (e.kind === "mention") {
        ctx.setLineDash?.([2.5, 4]);
        ctx.globalAlpha = 0.72 * focusMix;
      } else {
        ctx.globalAlpha = (colors.isDark ? 0.86 : 0.78) * focusMix;
      }
      ctx.stroke();

      if (e.kind !== "mention" && !reducedMotion) {
        ctx.setLineDash?.([6, 22]);
        ctx.lineDashOffset = -animTime * 24;
        ctx.strokeStyle = colors.isDark ? colors.ink : edgeColor;
        ctx.globalAlpha = (colors.isDark ? 0.45 : 0.36) * focusMix;
        ctx.lineWidth = 1.05;
        ctx.stroke();
      }
      ctx.restore?.();
    }
  }

  // 5. Optical Astrolabe Reticle around focused star (rotates 18° -> 0° on selection lock).
  if (focusNode) {
    ctx.save?.();
    ctx.translate?.(focusNode.sx, focusNode.sy);
    ctx.rotate?.(reducedMotion ? 0 : reticleAngle);
    const r1 = 80 * cam.scale;
    const r2 = 148 * cam.scale;
    ctx.strokeStyle = focusNode.clarifyCount > 0 ? colors.reticleWarn : colors.reticleInfo;
    ctx.lineWidth = 1;
    ctx.globalAlpha = focusMix;
    ctx.beginPath();
    ctx.arc(0, 0, r1, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    for (let k = 0; k < 4; k += 1) {
      const a = (k * Math.PI) / 2;
      ctx.moveTo(Math.cos(a) * (r1 - 4), Math.sin(a) * (r1 - 4));
      ctx.lineTo(Math.cos(a) * (r1 + 4), Math.sin(a) * (r1 + 4));
    }
    ctx.stroke();

    ctx.setLineDash?.([3, 7]);
    ctx.globalAlpha = 0.55 * focusMix;
    ctx.beginPath();
    ctx.arc(0, 0, r2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore?.();
  }

  // 6. Center "我" core (6s calm sine breathing; static under prefers-reduced-motion).
  const breathe = reducedMotion ? 1 : 1 + Math.sin(animTime * ((Math.PI * 2) / 6)) * 0.045;
  const meR = 8.5 * breathe;
  const meSprite = sprites.get(colors.meGlow, 64);
  safeDrawSprite(ctx, meSprite, meX - 28, meY - 28, 56, 56);
  ctx.save?.();
  ctx.beginPath();
  ctx.arc(meX, meY, meR + 5.5, 0, Math.PI * 2);
  ctx.strokeStyle = colors.meRing;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(meX, meY, meR, 0, Math.PI * 2);
  ctx.fillStyle = colors.ink;
  ctx.fill();
  ctx.font = '700 9.5px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
  ctx.fillStyle = colors.bg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("我", meX, meY + 0.5);
  ctx.restore?.();

  // 7. Live Recall Comets ("我" -> hit memory stars).
  for (const comet of comets) {
    if (!visibleUids.has(comet.target.uid)) continue;
    const tx = comet.target.sx;
    const ty = comet.target.sy;
    const mx = (meX + tx) / 2;
    const my = (meY + ty) / 2;
    const dx = tx - meX;
    const dy = ty - meY;
    const cpx = mx - dy * 0.16;
    const cpy = my + dx * 0.16;
    const pt = (t: number): readonly [number, number] => [
      (1 - t) * (1 - t) * meX + 2 * (1 - t) * t * cpx + t * t * tx,
      (1 - t) * (1 - t) * meY + 2 * (1 - t) * t * cpy + t * t * ty,
    ];

    ctx.save?.();
    const segs = 12;
    for (let s = 0; s < segs; s += 1) {
      const u1 = Math.max(0, comet.p - s * 0.02);
      const u0 = Math.max(0, comet.p - (s + 1) * 0.02);
      const [x1, y1] = pt(u1);
      const [x0, y0] = pt(u0);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = colors.info;
      ctx.lineWidth = colors.isDark ? Math.max(0.7, 2.5 * (1 - s / segs)) : 2;
      ctx.globalAlpha = (1 - s / segs) * (colors.isDark ? 0.88 : 0.92);
      ctx.stroke();
    }
    const [hx, hy] = pt(comet.p);
    ctx.beginPath();
    ctx.arc(hx, hy, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = colors.isDark ? colors.ink : colors.info;
    ctx.globalAlpha = 1;
    ctx.fill();
    ctx.restore?.();
  }

  // 8. Nodes (achromatic at rest; <= 2 status hues simultaneously).
  const labelsFocus: SimGraphNode[] = [];
  const labelsNeighbor: SimGraphNode[] = [];
  const labelsNormal: SimGraphNode[] = [];

  const matchesMode = (n: SimGraphNode): boolean => {
    if (matchSet && !matchSet.has(n.uid)) return false;
    if (filterMode === "pinned") return n.isNorthStar;
    if (filterMode === "clarify") return n.clarifyCount > 0;
    return true;
  };

  for (const n of nodes) {
    if (!visibleUids.has(n.uid)) continue;
    if (n.sx < -36 || n.sx > w + 36 || n.sy < -36 || n.sy > h + 36) continue;

    const isSel = n.uid === selectedUid;
    const isHov = n.uid === hoverUid;
    const isActive = isSel || isHov;
    const isNb = Boolean(focusNeighbors?.has(n.uid));
    const okFilter = matchesMode(n);
    const hasClarify = n.clarifyCount > 0;

    let alpha = n.isSediment ? 0.7 : 1;
    if (!okFilter) alpha = 0.14;
    else if (hasClarify) alpha = 0.98;
    else if (focusNode && !isActive && !isNb) alpha = (n.isSediment ? 0.24 : 0.34) * focusMix + alpha * (1 - focusMix);

    ctx.save?.();
    ctx.globalAlpha = alpha;

    // Event sonar / Sovereignty healing shockwave (amber -> emerald).
    if (n.sonarT !== undefined && n.sonarT >= 0 && n.sonarT <= 1) {
      ctx.save?.();
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, n.sr + n.sonarT * 38, 0, Math.PI * 2);
      const col =
        n.sonarColor === "warn"
          ? colors.warn
          : n.sonarColor === "heal"
            ? n.sonarT < 0.36
              ? colors.warn
              : colors.ok
            : colors.ok;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(0.8, 2.2 * (1 - n.sonarT));
      ctx.globalAlpha = (1 - n.sonarT) * 0.8;
      ctx.stroke();
      ctx.restore?.();
    }

    // Recall 1-ring cobalt bloom.
    if (n.recalledT !== undefined && n.recalledT >= 0 && n.recalledT <= 1) {
      ctx.save?.();
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, n.sr + n.recalledT * 28, 0, Math.PI * 2);
      ctx.strokeStyle = colors.info;
      ctx.lineWidth = Math.max(0.8, 1.9 * (1 - n.recalledT));
      ctx.globalAlpha = (1 - n.recalledT) * 0.85;
      ctx.stroke();
      ctx.restore?.();
    }

    // Selected / hover offscreen sprite halo.
    if (isActive || (matchSet && matchSet.has(n.uid))) {
      const glowCol = hasClarify
        ? withAlpha(colors.warn, colors.isDark ? 0.28 : 0.18)
        : withAlpha(colors.info, colors.isDark ? 0.28 : 0.18);
      const sp = sprites.get(glowCol, 64);
      const sz = (n.sr + 14) * 2;
      safeDrawSprite(ctx, sp, n.sx - sz / 2, n.sy - sz / 2, sz, sz);
    }

    // Evolution Tree-Ring arcs: min(3, supersededBlockCount).
    if (n.supersededBlockCount > 0 && !isSel) {
      const arcs = Math.min(3, n.supersededBlockCount);
      ctx.strokeStyle = colors.treeRing;
      ctx.lineWidth = 0.9;
      for (let k = 0; k < arcs; k += 1) {
        const a0 = -0.8 + k * 2.09;
        ctx.beginPath();
        ctx.arc(n.sx, n.sy, n.sr + 3.2, a0, a0 + 1.05);
        ctx.stroke();
      }
    }

    // Ring-0 North Star gyroscope compass ticks.
    if (n.isNorthStar && !hasClarify) {
      ctx.strokeStyle = isSel ? colors.info : colors.northStarRing;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, n.sr + 3.4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      for (let k = 0; k < 4; k += 1) {
        const a = (k * Math.PI) / 2;
        ctx.moveTo(n.sx + Math.cos(a) * (n.sr + 4.4), n.sy + Math.sin(a) * (n.sr + 4.4));
        ctx.lineTo(n.sx + Math.cos(a) * (n.sr + 7.2), n.sy + Math.sin(a) * (n.sr + 7.2));
      }
      ctx.stroke();
    }

    // Open Clarify amber dashed orbit ring.
    if (hasClarify) {
      ctx.save?.();
      ctx.translate?.(n.sx, n.sy);
      if (!reducedMotion) ctx.rotate?.(-animTime * 0.35);
      ctx.setLineDash?.([3, 3]);
      ctx.beginPath();
      ctx.arc(0, 0, n.sr + 5.2, 0, Math.PI * 2);
      ctx.strokeStyle = colors.warn;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore?.();
    }

    // Main star body.
    ctx.beginPath();
    ctx.arc(n.sx, n.sy, isSel ? n.sr + 1.1 : n.sr, 0, Math.PI * 2);
    if (isSel) ctx.fillStyle = hasClarify ? colors.warn : colors.info;
    else if (hasClarify) ctx.fillStyle = colors.warn;
    else if (n.isNorthStar || n.isHub) ctx.fillStyle = colors.ink;
    else if (isNb) ctx.fillStyle = colors.ink2;
    else ctx.fillStyle = colors.ink3;
    ctx.fill();

    // Hub pinpoint core.
    if ((n.isHub || isSel) && !n.isNorthStar) {
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = colors.bg;
      ctx.fill();
    }

    // Quiet 24h emerald residual dot for recently updated stars.
    if (n.isRecent24h && !hasClarify) {
      ctx.beginPath();
      ctx.arc(n.sx + n.sr + 2.3, n.sy - n.sr - 2.0, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = colors.ok;
      ctx.fill();
    }

    ctx.restore?.();

    if (isActive) labelsFocus.push(n);
    else if ((isNb && focusMix > 0.3) || hasClarify || (matchSet && matchSet.has(n.uid))) {
      labelsNeighbor.push(n);
    } else if (okFilter && focusMix < 0.35) {
      labelsNormal.push(n);
    }
  }

  // 9. O(1) Spatial-Grid Label Culling + Depth-of-Field Fade + Privacy Mask.
  const grid = new SpatialLabelGrid(64);
  const safeRight = drawerOpen ? Math.max(220, w - 404) : w - 16;

  const drawLabel = (
    n: SimGraphNode,
    tier: "focus" | "clarify" | "neighbor" | "normal",
    mustDraw: boolean,
  ) => {
    const isPill = tier === "focus" || tier === "clarify";
    const maxChars = isPill ? 28 : 16;
    const raw = n.title.length > maxChars ? `${n.title.slice(0, maxChars - 1)}…` : n.title;
    const text = privacyMasked ? "••••••" : raw;
    const fs = tier === "focus" ? 12 : tier === "neighbor" || n.isNorthStar ? 11.2 : 10.5;
    const fw = tier === "focus" ? 600 : n.isNorthStar || tier === "neighbor" ? 500 : 400;
    ctx.font = `${fw} ${fs}px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif`;
    const bw = ctx.measureText(text).width + (isPill ? 16 : 6);
    const bh = isPill ? 22 : 16;
    const x1 = n.sx - bw / 2;
    const yBelow = n.sy + n.sr + (isPill ? 8 : 5);
    const yAbove = n.sy - n.sr - bh - (isPill ? 8 : 5);
    const labelTop = hudInsets ? Math.max(0, hudInsets.top) + 4 : 56;
    const labelBottom = hudInsets ? h - Math.max(0, hudInsets.bottom) - 4 : h - 80;
    const inBounds = (y: number) =>
      x1 >= 16 && x1 + bw <= safeRight && y >= labelTop && y + bh <= labelBottom;

    let y1 = yBelow;
    if (!mustDraw) {
      if (!inBounds(y1) || grid.overlaps(x1 - 6, y1 - 4, x1 + bw + 6, y1 + bh + 4)) {
        if (inBounds(yAbove) && !grid.overlaps(x1 - 6, yAbove - 4, x1 + bw + 6, yAbove + bh + 4)) {
          y1 = yAbove;
        } else {
          return;
        }
      }
    } else if (
      grid.overlaps(x1 - 4, y1 - 2, x1 + bw + 4, y1 + bh + 2) &&
      !grid.overlaps(x1 - 4, yAbove - 2, x1 + bw + 4, yAbove + bh + 2)
    ) {
      y1 = yAbove;
    }

    grid.insert(x1, y1, x1 + bw, y1 + bh);

    ctx.save?.();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (isPill) {
      roundRectPath(ctx, x1, y1, bw, bh, 6);
      ctx.fillStyle = colors.pillBg;
      ctx.fill();
      ctx.strokeStyle =
        n.clarifyCount > 0 ? colors.warn : tier === "focus" ? colors.info : colors.pillBorder;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle =
        n.clarifyCount > 0 ? colors.warn : tier === "focus" ? colors.info : colors.ink;
      ctx.fillText(text, n.sx, y1 + bh / 2 + 0.5);
    } else {
      const dist = Math.hypot(n.sx - lightX, n.sy - lightY);
      const dof = Math.max(0.22, 1 - dist / 460);
      ctx.globalAlpha = tier === "neighbor" ? 0.94 : dof * 0.84 * (1 - focusMix * 0.85);
      if (ctx.globalAlpha < 0.05) {
        ctx.restore?.();
        return;
      }
      ctx.lineJoin = "round";
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = colors.bg;
      ctx.strokeText(text, n.sx, y1 + bh / 2);
      ctx.fillStyle = tier === "neighbor" || n.isNorthStar ? colors.ink : colors.ink2;
      ctx.fillText(text, n.sx, y1 + bh / 2);
    }
    ctx.restore?.();
  };

  for (const n of labelsFocus) drawLabel(n, "focus", true);
  labelsNeighbor.sort(
    (a, b) => (b.clarifyCount > 0 ? 100 : 0) + b.degree - ((a.clarifyCount > 0 ? 100 : 0) + a.degree),
  );
  for (const n of labelsNeighbor.slice(0, 36)) {
    drawLabel(n, n.clarifyCount > 0 ? "clarify" : "neighbor", n.clarifyCount > 0);
  }
  if (!focusNode) {
    labelsNormal.sort(
      (a, b) =>
        (b.isNorthStar ? 80 : 0) +
        (b.isHub ? 40 : 0) +
        b.degree -
        ((a.isNorthStar ? 80 : 0) + (a.isHub ? 40 : 0) + a.degree),
    );
    const maxNormal = cam.scale >= 1.5 ? 48 : cam.scale >= 0.9 ? 24 : 16;
    for (const n of labelsNormal.slice(0, maxNormal)) {
      drawLabel(n, "normal", false);
    }
  }
  ctx.globalAlpha = 1;
}
