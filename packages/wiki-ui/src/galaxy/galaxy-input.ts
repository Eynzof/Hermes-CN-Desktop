import { insideCrystal } from "./crystal-geometry";
import { clamp } from "./galaxy-math";
import type { Page, Topology } from "./galaxy-types";
import type { Camera, Marker, Projection } from "./galaxy-scene";

export function hitTest(projection: Projection, topology: Topology, x: number, y: number) {
  let closest: Page | undefined,
    score = Infinity;
  for (const { x: cx, y: cy, r, page, crystal } of projection.markers) {
    const u = x - cx,
      v = cy - y,
      l = Math.hypot(u, v);
    if (l < score && (crystal ? insideCrystal(crystal, u, v) : l < Math.max(12, r + 4))) {
      score = l;
      closest = page;
    }
  }
  const { disk: d } = projection;
  if (closest || d.fade < 0.75) return closest;
  // Resolve a micro-star only on pointer input, with no per-fact DOM elements.
  const m = d.axes,
    v = topology.catalogue;
  let best = 25;
  for (let i = 0; i < d.count * 8; i += 8) {
    const dx = d.x + d.k * (m[0] * v[i] + m[3] * v[i + 1] + m[6] * v[i + 2]) - x;
    if (Math.abs(dx) > 5) continue;
    const dy = d.y + d.k * (m[1] * v[i] + m[4] * v[i + 1] + m[7] * v[i + 2]) - y;
    const sq = dx * dx + dy * dy;
    if (sq < best) {
      best = sq;
      closest = topology.vertices[i / 8].page;
    }
  }
  return closest;
}

interface InputHost {
  target: Camera;
  zoom: (delta: number, x: number, y: number) => void;
  interact: () => void;
  pick: (x: number, y: number) => void;
  open: (x: number, y: number) => void;
  hover: (x?: number, y?: number) => void;
  wake: () => void;
}
interface Drag {
  id: number;
  x: number;
  y: number;
  px: number;
  py: number;
  pan: boolean;
  moved: boolean;
  stamp: number;
  vx: number;
  vy: number;
}
export function attachInput(canvas: HTMLCanvasElement, host: InputHost, signal: AbortSignal) {
  const fingers = new Map<number, [number, number]>();
  const { target } = host;
  let pinch = 0,
    pointer: Drag | undefined;
  const distance = () => {
    const [a, b] = [...fingers.values()];
    return Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]));
  };
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      host.interact();
      host.hover();
      canvas.setPointerCapture(e.pointerId);
      const { offsetX: x, offsetY: y } = e;
      fingers.set(e.pointerId, [x, y]);
      if (fingers.size >= 2) {
        pinch = distance();
        pointer = undefined;
        return;
      }
      pointer = {
        id: e.pointerId,
        x,
        y,
        px: x,
        py: y,
        pan: e.button !== 0 || e.shiftKey || e.altKey,
        moved: false,
        stamp: performance.now(),
        vx: 0,
        vy: 0,
      };
    },
    { signal },
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      const { offsetX: x, offsetY: y } = e;
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, [x, y]);
      if (fingers.size === 2 && pinch) {
        const [a, b] = [...fingers.values()],
          next = distance();
        host.zoom(Math.log(next / pinch) * 0.84, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        pinch = next;
        return;
      }
      if (!pointer) {
        if (!fingers.size) host.hover(x, y);
        return;
      }
      const t = performance.now(),
        d = Math.max(8, t - pointer.stamp),
        dx = x - pointer.px,
        dy = y - pointer.py;
      if (!pointer.moved && Math.hypot(x - pointer.x, y - pointer.y) < 3) return;
      if (pointer.pan) {
        target.panX += dx;
        target.panY += dy;
      } else {
        target.yaw -= dx * 0.0062;
        target.pitch = clamp(target.pitch + dy * 0.005, -1.48, 1.48);
      }
      Object.assign(pointer, { moved: true, px: x, py: y, vx: dx / d, vy: dy / d, stamp: t });
      host.wake();
    },
    { signal },
  );
  function drop(e: PointerEvent) {
    fingers.delete(e.pointerId);
    if (fingers.size < 2) pinch = 0;
    if (!pointer || pointer.id !== e.pointerId) return;
    const ref = pointer;
    pointer = undefined;
    if (e.type !== "pointerup") return;
    if (ref.moved) {
      if (performance.now() - ref.stamp < 85) {
        if (ref.pan) {
          target.panX += clamp(ref.vx * 71, -96, 96);
          target.panY += clamp(ref.vy * 71, -96, 96);
        } else {
          target.yaw -= clamp(ref.vx * 0.29, -0.42, 0.42);
          target.pitch = clamp(target.pitch + clamp(ref.vy * 0.24, -0.36, 0.36), -1.48, 1.48);
        }
        host.wake();
      }
    } else if (!ref.pan && e.detail < 2) host.pick(e.offsetX, e.offsetY);
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
    canvas.addEventListener(type, drop, { signal });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
  canvas.addEventListener("pointerleave", () => host.hover(), { signal });
  canvas.addEventListener("dblclick", (e) => host.open(e.offsetX, e.offsetY), { signal });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      host.interact();
      if (e.shiftKey) {
        target.panX -= e.deltaX || e.deltaY;
        host.wake();
        return;
      }
      host.zoom(
        clamp(-e.deltaY * (e.ctrlKey ? 0.008 : e.deltaMode ? 0.04 : 0.00265), -0.77, 0.77),
        e.offsetX,
        e.offsetY,
      );
    },
    { signal, passive: false },
  );
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w + 5 && a.x + a.w + 5 > b.x && a.y < b.y + b.h + 5 && a.y + a.h + 5 > b.y;

/** Reuse the same buttons. Fixed CSS boxes avoid a layout read on each camera frame. */
export function placeLabels(
  pool: HTMLElement,
  markers: Marker[],
  width: number,
  height: number,
  top: number,
  bottom: number,
  hover?: Page,
  matches: ReadonlySet<Page> | null = null,
) {
  const occupied: Box[] = [];
  let used = 0;
  const priority = ({ page, r }: Marker) =>
    page === hover
      ? Infinity
      : page.bridge
        ? 900
        : page.star
          ? 200 + Math.sqrt(page.system.mass)
          : page.drift
            ? 1
            : r;
  const candidates = markers.filter(
    (o) =>
      (!matches || matches.has(o.page) || o.page === hover) &&
      o.opacity > 0.62 &&
      o.x > 0 &&
      o.x < width &&
      o.y > top &&
      o.y < height - bottom &&
      o.r < 108,
  );
  candidates.sort((a, b) => priority(b) - priority(a));
  // A close-up body needs clearance even though its own title is in the breadcrumb.
  const bodies = markers
    .filter(
      (m) =>
        m.opacity > 0.62 && (m.r >= 108 || ((!matches || matches.has(m.page)) && (m.page.star || m.r > 10))),
    )
    .slice(0, 64)
    .map((m) => {
      const rx = m.crystal ? 1.2 * m.r : m.r;
      return { x: m.x - rx, y: m.y - m.r, w: rx * 2, h: m.r * 2 };
    });
  for (const { x, y, r, page, crystal } of candidates) {
    if (used >= pool.childElementCount) break;
    if (!matches && (page.owner !== page || r < 6 || page.drift) && page !== hover && candidates.length > 10)
      continue;
    const label = page.title;
    let widthPx = 8;
    for (const ch of label) {
      widthPx += ch.charCodeAt(0) < 128 ? 7 : 12;
      if (widthPx >= 152) break;
    }
    const w = clamp(widthPx, 24, 152),
      h = 24,
      g = r + 8;
    const placements = [
      [x + g + (crystal ? r * 0.2 : 0), y - h / 2],
      [x - w - g - (crystal ? r * 0.2 : 0), y - h / 2],
      [x - w / 2, y + g],
      [x - w / 2, y - h - g],
    ];
    const places = crystal ? [placements[2], placements[3], placements[0], placements[1]] : placements;
    if (crystal) {
      // The open drawer can leave only a half-column beside a small system.
      // Keep a label near its tip, then try sliding it along the side.
      const inset = clamp(x - w / 2, 12, width - 12 - w);
      places.push([inset, y + g], [inset, y - h - g]);
      for (const [left, middle] of placements.slice(0, 2))
        places.push([left, middle - h], [left, middle + h]);
    }
    if (crystal || matches || page.owner !== page) {
      places.push([x + g, y + g], [x - w - g, y + g], [x + g, y - h - g], [x - w - g, y - h - g]);
    }
    for (const [left, upper] of places) {
      const box = { x: Math.round(left), y: Math.round(upper), w, h };
      if (left < 12 || left + w > width - 12 || upper < top || upper + h > height - bottom) continue;
      if (occupied.some((b) => overlap(box, b)) || bodies.some((b) => overlap(box, b))) continue;
      occupied.push(box);
      const el = pool.children[used++] as HTMLButtonElement;
      el.hidden = false;
      if (el.textContent !== label) el.textContent = label;
      if (el.dataset.uid !== page.uid) el.dataset.uid = page.uid;
      const kind = page.star ? "hub" : "topic";
      if (!crystal) delete el.dataset.cut;
      else if (el.dataset.cut !== kind) el.dataset.cut = kind;
      el.style.width = w + "px";
      el.style.transform = "translate(" + box.x + "px," + box.y + "px)";
      break;
    }
  }
  for (let i = used; i < pool.childElementCount; i++) {
    const el = pool.children[i] as HTMLButtonElement;
    el.hidden = true;
    if (el.textContent) el.textContent = "";
    delete el.dataset.uid;
  }
}
