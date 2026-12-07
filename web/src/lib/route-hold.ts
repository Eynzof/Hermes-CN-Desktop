// "Keep the old screen" navigation (still.fail's showKept, spec §6).
//
// Every in-app navigation goes through history.push. The wrapped history
// starts whatever the target route needs (its lazy chunk, its first query) the
// moment the user presses, keeps the current screen, and commits the URL
// change once that work is done — or after ROUTE_HOLD_MS, whichever comes
// first. Fast loads therefore change the screen exactly once (old -> new, no
// skeleton); slow ones still move after 300ms and show their own loading UI.
//
// Route changes made with replace/go are never held. go() (back/forward)
// cancels a pending held push so a stale press can't land after it; replace()
// does not, because pages call it on their own (e.g. syncing search params)
// and that must not swallow the user's press.

export const ROUTE_HOLD_MS = 300;

/** Returns work the route at `pathname` needs before it can render, or null. */
export type RoutePrefetcher = (pathname: string) => Promise<unknown> | null | undefined;

const prefetchers = new Set<RoutePrefetcher>();

export function registerRoutePrefetcher(prefetcher: RoutePrefetcher): () => void {
  prefetchers.add(prefetcher);
  return () => {
    prefetchers.delete(prefetcher);
  };
}

/** Kick off every registered prefetcher for `pathname`; returns the pending work. */
export function prefetchRoute(pathname: string): Promise<unknown>[] {
  const pending: Promise<unknown>[] = [];
  for (const prefetcher of prefetchers) {
    try {
      const work = prefetcher(pathname);
      if (work) pending.push(work);
    } catch {
      // A broken prefetcher must never block navigation.
    }
  }
  return pending;
}

let bypassHold = 0;

/**
 * Run `navigate` with every push inside it committed at once. For callers that
 * already held the old screen themselves (useOpenSession), so a timed-out
 * prefetch isn't waited for a second time.
 */
export function pushWithoutHold<T>(navigate: () => T): T {
  bypassHold += 1;
  try {
    return navigate();
  } finally {
    bypassHold -= 1;
  }
}

export function pathnameOf(to: unknown): string {
  if (typeof to === "string") {
    const end = to.search(/[?#]/);
    return end === -1 ? to : to.slice(0, end);
  }
  if (to && typeof to === "object" && "pathname" in to) {
    const pathname = (to as { pathname?: unknown }).pathname;
    return typeof pathname === "string" ? pathname : "";
  }
  return "";
}

interface PushableHistory {
  push(...args: never[]): void;
  replace(...args: never[]): void;
  go(delta: number): void;
}

export interface HoldOptions {
  holdMs?: number;
  /** Current pathname; a push to the same pathname is never held. */
  currentPathname?: () => string;
}

/**
 * Wrap a react-router history so push() holds the old screen while the target
 * route warms up. All other members (location, listen, createHref, …) are
 * inherited unchanged from the original history.
 */
export function holdHistory<H extends PushableHistory>(history: H, options: HoldOptions = {}): H {
  const holdMs = options.holdMs ?? ROUTE_HOLD_MS;
  let seq = 0;
  const held = Object.create(history) as H;

  held.push = ((...args: never[]) => {
    const token = ++seq;
    const pathname = pathnameOf(args[0]);
    const current = options.currentPathname?.();
    const pending = bypassHold === 0 && pathname && pathname !== current ? prefetchRoute(pathname) : [];
    if (pending.length === 0) {
      history.push(...args);
      return;
    }
    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      clearTimeout(timer);
      if (token === seq) history.push(...args);
    };
    const timer = setTimeout(commit, holdMs);
    void Promise.allSettled(pending).then(commit);
  }) as H["push"];

  held.go = (delta: number) => {
    seq += 1;
    history.go(delta);
  };

  return held;
}

/**
 * Wait for `work` but never longer than `holdMs`. Used by callers that switch
 * screens through state rather than the URL (e.g. the active-session atom).
 */
export function holdFor(work: Promise<unknown>[] | Promise<unknown> | null | undefined, holdMs = ROUTE_HOLD_MS): Promise<void> {
  const list = Array.isArray(work) ? work : work ? [work] : [];
  if (list.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, holdMs);
    void Promise.allSettled(list).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
