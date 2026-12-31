// A React root can commit a redirect or the blank Suspense fallback before
// the first route. Also release on a rendered error boundary or extension
// gate: those are actionable screens in their own right.
export function onFirstScreen(root: HTMLElement, ready: () => void) {
  const check = () => {
    if (!root.firstElementChild || root.querySelector("[data-route-loading]")) return;
    const app = root.querySelector("[data-hermes-platform]");
    if (app && !app.firstElementChild) return;
    observer.disconnect();
    ready();
  };
  const observer = new MutationObserver(check);
  observer.observe(root, { childList: true, subtree: true });
  check();
  return () => observer.disconnect();
}

// Secondary work can start after the browser has painted the first route.
// Dispose both queued work and any cleanup it returns (including StrictMode).
export function afterFirstPaint(work: () => void | (() => void), delayMs = 0) {
  const root = document.getElementById("root");
  if (!root || typeof requestAnimationFrame !== "function") return work();
  let frame = 0;
  let timer: number | undefined;
  let cleanup: void | (() => void);
  const disconnect = onFirstScreen(root, () => {
    frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => { cleanup = work(); }, delayMs);
    });
  });
  return () => {
    disconnect();
    cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    cleanup?.();
  };
}
