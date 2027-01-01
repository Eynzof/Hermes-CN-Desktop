import type { ComposerAttachment } from "@/components/chat/composer-types";

export const WEB_DIRECTORY_DROP_ERROR = "网页端暂不支持直接拖入文件夹，请改选其中的具体文件。";

interface WebkitEntryLike {
  isDirectory?: boolean;
}

type DataTransferItemWithEntry = {
  webkitGetAsEntry?: () => WebkitEntryLike | null;
};

/**
 * Inspect HTML5 drop payload in Web mode so directories (which browsers expose
 * as 0-byte pseudo-files in `dataTransfer.files`) are detected via
 * `webkitGetAsEntry()?.isDirectory` and surfaced with a clear Chinese hint.
 */
export function splitBrowserDroppedFiles(dataTransfer: DataTransfer): {
  files: File[];
  hasDirectory: boolean;
} {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  if (items.length > 0) {
    const files: File[] = [];
    let hasDirectory = false;
    for (const item of items) {
      if (item.kind !== "file") continue;
      const entry = (item as DataTransferItemWithEntry).webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        hasDirectory = true;
        continue;
      }
      const file = item.getAsFile?.();
      if (file) files.push(file);
    }
    if (hasDirectory || files.length > 0) {
      return { files, hasDirectory };
    }
  }
  return { files: Array.from(dataTransfer.files ?? []), hasDirectory: false };
}

export function validateBrowserDroppedFiles(
  files: File[] | FileList,
  maxBytes: number,
  extraError?: string,
): { accepted: File[]; error: string } {
  const accepted: File[] = [];
  const rejected: string[] = extraError ? [extraError] : [];
  for (const file of Array.from(files)) {
    if (file.size === 0) {
      rejected.push(`${file.name || "未命名文件"} 是空文件`);
      continue;
    }
    if (file.size > maxBytes) {
      rejected.push(`${file.name || "未命名文件"} 超过 50 MB`);
      continue;
    }
    accepted.push(file);
  }
  return { accepted, error: rejected.length ? rejected.slice(0, 2).join("；") : "" };
}

export function mergeAttachmentDrafts(
  current: readonly ComposerAttachment[],
  drafts: readonly ComposerAttachment[],
  identityOf: (attachment: ComposerAttachment) => string,
  onDuplicate?: (attachment: ComposerAttachment) => void,
): { next: ComposerAttachment[]; additions: ComposerAttachment[] } {
  const existing = new Set(current.map(identityOf));
  const additions: ComposerAttachment[] = [];
  for (const draft of drafts) {
    const identity = identityOf(draft);
    if (existing.has(identity)) {
      onDuplicate?.(draft);
      continue;
    }
    existing.add(identity);
    additions.push(draft);
  }
  return {
    next: additions.length ? [...current, ...additions] : [...current],
    additions,
  };
}

export function filterAvailableAttachments(
  attachments: readonly ComposerAttachment[],
  pendingSubmissions: ReadonlyMap<number, ReadonlySet<string>>,
): ComposerAttachment[] {
  if (!pendingSubmissions.size) return [...attachments];
  const pendingSets = Array.from(pendingSubmissions.values());
  return attachments.filter((item) => !pendingSets.some((ids) => ids.has(item.id)));
}

export function validatePostDropSend(args: {
  submitText: string;
  attachments: readonly ComposerAttachment[];
  isBtwCommand: boolean;
  busyQueueMode: boolean;
  queueing: boolean;
  isAttachmentBusy: (attachment: ComposerAttachment) => boolean;
  canPersistQueuedAttachment: (attachment: ComposerAttachment) => boolean;
}): { ok: true } | { ok: false; error?: string } {
  if (!args.submitText.length && !args.attachments.length) return { ok: false };
  if (args.attachments.some(args.isAttachmentBusy)) return { ok: false };
  if (args.isBtwCommand && args.attachments.length > 0) {
    return { ok: false, error: "侧边提问不能带附件，请先移除附件。" };
  }
  if (args.busyQueueMode && !args.queueing && !args.isBtwCommand && args.attachments.length > 0) {
    return { ok: false, error: "压缩指令不能带附件，请先移除附件。" };
  }
  if (args.queueing && args.attachments.some((item) => !args.canPersistQueuedAttachment(item))) {
    return { ok: false, error: "这个附件无法排队发送，请等这次回复结束后再发。" };
  }
  return { ok: true };
}

export function resolvePostDropSnapshot(args: {
  hadPendingDrop: boolean;
  submitText: string;
  pastedRefText: () => string;
  fallbackAttachments: readonly ComposerAttachment[];
  allAttachments: readonly ComposerAttachment[];
  pendingSubmissions: ReadonlyMap<number, ReadonlySet<string>>;
  isBtwCommand: boolean;
  busyQueueMode: boolean;
  queueing: boolean;
  isAttachmentBusy: (attachment: ComposerAttachment) => boolean;
  canPersistQueuedAttachment: (attachment: ComposerAttachment) => boolean;
}): { ok: true; text: string; attachments: ComposerAttachment[]; steerable: boolean } | { ok: false; error?: string } {
  const text = args.hadPendingDrop ? args.pastedRefText() : args.submitText;
  const attachments = args.hadPendingDrop
    ? filterAvailableAttachments(args.allAttachments, args.pendingSubmissions)
    : [...args.fallbackAttachments];
  if (args.hadPendingDrop) {
    const check = validatePostDropSend({
      submitText: text,
      attachments,
      isBtwCommand: args.isBtwCommand,
      busyQueueMode: args.busyQueueMode,
      queueing: args.queueing,
      isAttachmentBusy: args.isAttachmentBusy,
      canPersistQueuedAttachment: args.canPersistQueuedAttachment,
    });
    if (!check.ok) return check;
  }
  const steerable = args.queueing && !attachments.length && Boolean(text) && !text.startsWith("/");
  return { ok: true, text, attachments, steerable };
}

export interface DroppedPathTracker {
  enqueue(
    paths: string[],
    onResolved: (dirs: ReadonlySet<string>) => void,
    isCurrent?: () => boolean,
  ): void;
  hasPending(): boolean;
  /**
   * Wait until every currently in-flight drop classification settles.
   * Returns `false` if another send is already waiting (deduping rapid double
   * Enter) or if the tracker was reset while awaiting.
   */
  waitForSend(): Promise<boolean>;
  /** Invalidate in-flight drop callbacks and reset pending wait state. */
  reset(silent?: boolean): void;
}

/**
 * Track asynchronous Tauri `classifyDroppedPaths` calls so `send()` can await
 * any in-flight folder classification before snapshotting `attachments`,
 * preventing drop + immediate Enter from sending `attachments: []` and leaking
 * the late folder chip into the cleared next draft.
 */
export function createDroppedPathTracker(
  onPendingChange?: (pending: boolean) => void,
): DroppedPathTracker {
  const inFlight = new Set<Promise<void>>();
  let epoch = 0;
  let waitingForSend = false;
  let lastNotified = false;

  const notify = (silent = false) => {
    const next = inFlight.size > 0;
    if (next === lastNotified) return;
    lastNotified = next;
    if (!silent) onPendingChange?.(next);
  };

  return {
    enqueue(paths, onResolved, isCurrent) {
      const classify = typeof window !== "undefined" ? window.hermesDesktop?.classifyDroppedPaths : undefined;
      if (typeof classify !== "function") {
        onResolved(new Set());
        return;
      }
      const capturedEpoch = epoch;
      const valid = () => epoch === capturedEpoch && (!isCurrent || isCurrent());
      const task = Promise.resolve(classify(paths))
        .then(
          (classified) => {
            if (!valid()) return;
            onResolved(new Set((classified ?? []).filter((item) => item.isDirectory).map((item) => item.path)));
          },
          () => {
            if (!valid()) return;
            onResolved(new Set());
          },
        )
        .finally(() => {
          inFlight.delete(task);
          notify();
        });
      inFlight.add(task);
      notify();
    },
    hasPending() {
      return inFlight.size > 0;
    },
    async waitForSend() {
      if (inFlight.size === 0) return true;
      if (waitingForSend) return false;
      waitingForSend = true;
      const capturedEpoch = epoch;
      try {
        while (inFlight.size > 0 && epoch === capturedEpoch) {
          await Promise.all([...inFlight]);
        }
        return epoch === capturedEpoch;
      } finally {
        waitingForSend = false;
      }
    },
    reset(silent = false) {
      epoch += 1;
      inFlight.clear();
      waitingForSend = false;
      notify(silent);
    },
  };
}
