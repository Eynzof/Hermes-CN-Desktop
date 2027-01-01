/**
 * Prevents `wheel` and `touchmove` events inside portaled floating layers
 * from bubbling to `document`, where Radix Dialog's `react-remove-scroll`
 * listener calls `preventDefault()` on events outside its dialog shard.
 * Pinch-zoom gestures (`ctrlKey` or multi-touch) still pass through.
 */
export function stopScrollLockPropagation(event: {
  stopPropagation: () => void;
  ctrlKey?: boolean;
  touches?: { length: number };
}): void {
  if (typeof document === "undefined" || !document.body?.hasAttribute("data-scroll-locked")) {
    return;
  }
  if (event.ctrlKey) return;
  if (event.touches && event.touches.length > 1) return;
  event.stopPropagation();
}
