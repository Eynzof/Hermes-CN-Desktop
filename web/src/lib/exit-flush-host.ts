import { detectHostOS, runtime } from "./runtime";
import { flushUiStore, hasPendingUiWrites } from "./ui-store";

type DraftFlusher = () => Promise<void> | void;
const draftFlushers = new Set<DraftFlusher>();
const writes = new Set<Promise<void>>();
let exiting = false;

/** Editors with storage outside the UI KV queue, e.g. the SOUL editor. */
export function registerDraftFlusher(flush: DraftFlusher): () => void {
  draftFlushers.add(flush);
  return () => { draftFlushers.delete(flush); };
}

/** Keep writes observable across editor unmount/profile changes. */
export function trackDraftWrite(write: Promise<void>): Promise<void> {
  writes.add(write);
  const settled = () => { writes.delete(write); };
  void write.then(settled, settled);
  return write;
}

export function pageHasPendingWrites(): boolean {
  return exiting || writes.size > 0 || hasPendingUiWrites();
}

/** Chat drafts are debounced UI KV writes. Drain those even if an independent
 * editor fails, and surface any failure before acknowledging or swapping. */
export async function flushPageState(): Promise<void> {
  // One slow editor must not consume the entire native exit deadline before
  // the composer even starts saving. Include writes queued during the flush.
  let pending = Array.from(draftFlushers, async (flush) => flush());
  do {
    const results = await Promise.allSettled([...pending, ...writes, flushUiStore()]);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
    pending = [];
  } while (hasPendingUiWrites() || writes.size > 0);
}

export async function installExitFlushHost(): Promise<() => void> {
  const ack = typeof window !== "undefined" && window.hermesDesktop?.exitFlushAck;
  if (!ack || runtime.platform !== "tauri" || detectHostOS() !== "macos") return () => {};
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const unlisten = await getCurrentWebviewWindow().listen("app-will-exit", async () => {
    if (exiting) return;
    exiting = true;
    try {
      try {
        await ack(false);
      } finally {
        await flushPageState();
      }
      await ack(true);
    } catch (error) {
      // Leave completion to the native deadline. Never report a failed save as done.
      console.warn("Could not confirm desktop exit flush", error);
    }
  });
  return () => {
    exiting = false;
    unlisten();
  };
}
