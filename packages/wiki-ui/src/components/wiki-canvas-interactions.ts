/**
 * Pointer, drag, pan, zoom, hover, and double-click interaction binding for
 * the Memory Observatory Canvas 2D stage.
 */

import type { GraphNode, SimGraphNode } from "../notesGraph";
import type { ObservatoryCamera } from "./wiki-canvas-camera";
import { screenRadius } from "./wiki-graph-theme";

export interface HoveredNodeTip {
  readonly node: GraphNode;
  readonly x: number;
  readonly y: number;
}

export interface CanvasInteractionHost {
  readonly canvas: HTMLCanvasElement;
  readonly getNodes: () => readonly SimGraphNode[];
  readonly getCamera: () => ObservatoryCamera;
  readonly getCutoffMs: () => number | null;
  readonly getSelectedUid: () => string | null;
  readonly getHoverUid: () => string | null;
  readonly setHoverUid: (uid: string | null) => void;
  readonly getDragUid: () => string | null;
  readonly setDragUid: (uid: string | null) => void;
  readonly bumpAlpha: (minAlpha: number, cap?: boolean) => void;
  readonly setDragReleasedNow: (atMs: number | null) => void;
  readonly zoomAt: (factor: number, sx: number, sy: number) => void;
  readonly markDirtyAndSchedule: () => void;
  readonly extendBreathe: () => void;
  readonly skipAnimations: () => void;
  readonly onUserInteract: () => void;
  readonly onHoverTip: (tip: HoveredNodeTip | null) => void;
  readonly onSelectNode: (uid: string) => void;
  readonly onOpenFullPage: (uid: string) => void;
  readonly onDismissSelection: () => void;
}

export function attachCanvasInteractions(host: CanvasInteractionHost): () => void {
  const { canvas } = host;
  let pointerDown = false;
  let activePointerId: number | null = null;
  let panStart = { sx: 0, sy: 0, cx: 0, cy: 0 };
  let downNode: SimGraphNode | null = null;
  let moved = false;
  let lastClick = { uid: "", at: 0 };
  let hoverLeaveTimer = 0;

  const getPos = (e: PointerEvent | WheelEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  };

  const hitNode = (sx: number, sy: number): SimGraphNode | null => {
    const nodes = host.getNodes();
    const cam = host.getCamera();
    const cutoff = host.getCutoffMs();
    let best: SimGraphNode | null = null;
    let bestDist2 = Infinity;
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i]!;
      if (cutoff !== null && n.createdAt > cutoff) continue;
      const dx = sx - (n.x * cam.scale + cam.x);
      const dy = sy - (n.y * cam.scale + cam.y);
      const hitR = Math.max(13, screenRadius(n.radius, cam.scale) + 7);
      const d2 = dx * dx + dy * dy;
      if (d2 <= hitR * hitR && d2 < bestDist2) {
        bestDist2 = d2;
        best = n;
      }
    }
    return best;
  };

  const setHover = (node: SimGraphNode | null, sx?: number, sy?: number) => {
    if (hoverLeaveTimer) {
      window.clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = 0;
    }
    const uid = node?.uid ?? null;
    if (node && sx !== undefined && sy !== undefined && node.uid !== host.getSelectedUid()) {
      host.onHoverTip({ node, x: sx, y: sy });
    } else {
      host.onHoverTip(null);
    }
    if (uid === host.getHoverUid()) return;
    if (uid !== null) {
      host.setHoverUid(uid);
      canvas.style.cursor = "pointer";
      host.extendBreathe();
      host.markDirtyAndSchedule();
    } else {
      hoverLeaveTimer = window.setTimeout(() => {
        hoverLeaveTimer = 0;
        if (!pointerDown && host.getHoverUid() !== null) {
          host.setHoverUid(null);
          canvas.style.cursor = "grab";
          host.markDirtyAndSchedule();
        }
      }, 55);
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    host.onUserInteract();
    host.skipAnimations();
    host.extendBreathe();
    const { sx, sy } = getPos(e);
    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events without capture support.
    }
    const cam = host.getCamera();
    pointerDown = true;
    moved = false;
    host.setDragReleasedNow(null);
    panStart = { sx, sy, cx: cam.x, cy: cam.y };
    cam.targetX = cam.targetY = cam.targetScale = null;
    downNode = hitNode(sx, sy);
    canvas.style.cursor = downNode ? "pointer" : "grabbing";
  };

  const onPointerMove = (e: PointerEvent) => {
    const { sx, sy } = getPos(e);
    if (!pointerDown) {
      setHover(hitNode(sx, sy), sx, sy);
      return;
    }
    host.onHoverTip(null);
    const dx = sx - panStart.sx;
    const dy = sy - panStart.sy;
    if (!moved && dx * dx + dy * dy > 20) {
      moved = true;
      if (downNode) {
        host.setDragUid(downNode.uid);
        host.bumpAlpha(0.12);
        host.setDragReleasedNow(null);
        canvas.style.cursor = "grabbing";
      }
    }
    if (!moved) return;
    const cam = host.getCamera();
    if (downNode) {
      downNode.x = (sx - cam.x) / cam.scale;
      downNode.y = (sy - cam.y) / cam.scale;
      downNode.vx = 0;
      downNode.vy = 0;
    } else {
      cam.x = panStart.cx + dx;
      cam.y = panStart.cy + dy;
    }
    host.markDirtyAndSchedule();
  };

  const onPointerUp = () => {
    if (!pointerDown) return;
    pointerDown = false;
    if (activePointerId !== null && typeof canvas.releasePointerCapture === "function") {
      try {
        if (typeof canvas.hasPointerCapture !== "function" || canvas.hasPointerCapture(activePointerId)) {
          canvas.releasePointerCapture(activePointerId);
        }
      } catch {
        // Ignore synthetic pointer handles.
      }
    }
    activePointerId = null;
    const wasDragging = host.getDragUid() !== null;
    host.setDragUid(null);
    const clicked = downNode;
    downNode = null;
    canvas.style.cursor = host.getHoverUid() ? "pointer" : "grab";
    if (!moved) {
      if (clicked) {
        const now = Date.now();
        if (lastClick.uid === clicked.uid && now - lastClick.at < 320) {
          lastClick = { uid: "", at: 0 };
          host.onOpenFullPage(clicked.uid);
        } else {
          lastClick = { uid: clicked.uid, at: now };
          host.onSelectNode(clicked.uid);
        }
      } else if (host.getSelectedUid()) {
        host.onDismissSelection();
      }
    } else if (wasDragging) {
      host.bumpAlpha(0.12, true);
      host.setDragReleasedNow(performance.now());
      host.markDirtyAndSchedule();
    }
  };

  const onPointerLeave = () => {
    if (!pointerDown) setHover(null);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    host.onUserInteract();
    host.skipAnimations();
    host.extendBreathe();
    const { sx, sy } = getPos(e);
    const dy = Math.max(-85, Math.min(85, e.deltaY));
    host.zoomAt(Math.exp(-dy * (e.ctrlKey ? 0.0085 : 0.0018)), sx, sy);
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);
  window.addEventListener("mouseup", onPointerUp);
  window.addEventListener("blur", onPointerUp);

  return () => {
    if (hoverLeaveTimer) window.clearTimeout(hoverLeaveTimer);
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointercancel", onPointerUp);
    canvas.removeEventListener("pointerleave", onPointerLeave);
    canvas.removeEventListener("wheel", onWheel);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
    window.removeEventListener("mouseup", onPointerUp);
    window.removeEventListener("blur", onPointerUp);
  };
}
