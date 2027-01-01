import type { Anchor, LayoutCache } from "./galaxy-types";

const key = (graphId: string) => "wiki:galaxy:v3:" + graphId;

export function readAnchors(graphId: string): LayoutCache {
  const anchors = new Map<string, Anchor>();
  try {
    const value = JSON.parse(localStorage.getItem(key(graphId)) ?? "null");
    if (Number.isSafeInteger(value?.epoch) && Array.isArray(value.anchors)) {
      for (const row of value.anchors) {
        if (!Array.isArray(row)) continue;
        const [uid, angle, radius, z] = row;
        if (
          typeof uid === "string" &&
          [angle, radius, z].every(Number.isFinite) &&
          radius >= 0 &&
          radius <= 2 &&
          Math.abs(z) < 1
        )
          anchors.set(uid, { angle, radius, z });
      }
      return { epoch: value.epoch, anchors };
    }
  } catch {
    // Storage can be disabled or stale. The in-memory map remains authoritative.
  }
  return { epoch: 0, anchors };
}

export function saveAnchors(graphId: string, cache: LayoutCache) {
  try {
    const anchors = Array.from(cache.anchors, ([uid, a]) => [uid, a.angle, a.radius, a.z]);
    localStorage.setItem(key(graphId), JSON.stringify({ epoch: cache.epoch, anchors }));
  } catch {
    // Private browsing and over-quota profiles still support re-layout.
  }
}
