import type { RollbackCheckpoint, RollbackDiffResult } from "@hermes/protocol";
import {
  classifyDiffLine,
  type ParsedUnifiedDiffLine,
} from "@/components/chat/approval/approval-file-diff";
import type { ChatMessage } from "@/components/chat/chat-types";

export interface NormalizedCheckpoint {
  /** 1-based index in Core's newest-first list (matches `/rollback <N>`). */
  index: number;
  hash: string;
  shortHash: string;
  rawTimestamp: string;
  timestampMs: number | null;
  reason: string;
  reasonLabel: string;
  cwd?: string;
  /** Matched conversation turn if bound via `display_metadata.checkpoint` (P-190). */
  linkedTurn?: {
    ordinal: number;
    messageId: string;
    rowId?: number;
    preview: string;
  };
}

export interface ParsedDiffFileSection {
  path: string;
  oldPath?: string;
  status: "modified" | "added" | "deleted" | "renamed";
  added: number;
  removed: number;
  lines: ParsedUnifiedDiffLine[];
  /** True when the file was listed in `stat` but its full diff hunk was truncated by Core. */
  truncatedOnly?: boolean;
}

const REASON_LABELS: Array<[RegExp, string]> = [
  [/before\s+patch/i, "补丁编辑前"],
  [/before\s+write_file/i, "写入文件前"],
  [/before\s+delete/i, "删除文件前"],
  [/before\s+terminal|before\s+exec|before\s+shell/i, "终端命令前"],
  [/manual|user/i, "手动快照"],
  [/session\s+start|initial/i, "会话初始"],
];

export function localizeCheckpointReason(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "自动快照";
  for (const [pattern, label] of REASON_LABELS) {
    if (pattern.test(clean)) return label;
  }
  return clean;
}

export function parseCheckpointTimestampMs(raw: string | number | undefined): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : Math.round(raw * 1000);
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const num = Number(str);
    return num > 1e12 ? Math.round(num) : Math.round(num * 1000);
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

const CHECKPOINT_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function formatCheckpointTime(timestampMs: number | null, fallback = ""): string {
  if (timestampMs === null || !Number.isFinite(timestampMs)) {
    return fallback || "未知时间";
  }
  return CHECKPOINT_TIME_FORMATTER.format(new Date(timestampMs));
}

function checkpointHashesMatch(a: string, b: string): boolean {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;
  const minLen = Math.min(left.length, right.length);
  return minLen >= 6 && (left.startsWith(right) || right.startsWith(left));
}

function summarizeTurnText(text: string | undefined): string {
  const compact = (text ?? "").replace(/\s+/g, " ").trim();
  if (!compact) return "（含附件提问）";
  return compact.length > 48 ? `${compact.slice(0, 48)}…` : compact;
}

/**
 * Normalize raw `rollback.list` checkpoints and associate any checkpoint whose hash
 * matches a user turn's P-190 `display_metadata.checkpoint.hash`.
 */
export function normalizeCheckpoints(
  checkpoints: readonly RollbackCheckpoint[],
  messages: readonly ChatMessage[] = [],
): NormalizedCheckpoint[] {
  // Build user-turn index with bound checkpoints (active turns numbered 1..N).
  const userTurns: Array<{
    ordinal: number;
    message: ChatMessage;
    checkpointHash?: string;
  }> = [];
  let ordinal = 0;
  for (const msg of messages) {
    if (msg.role !== "user") continue;
    ordinal += 1;
    userTurns.push({
      ordinal,
      message: msg,
      checkpointHash: msg.checkpoint?.hash,
    });
  }

  return checkpoints.map((cp, idx) => {
    const hash = (cp.hash || "").trim();
    const shortHash = (cp.short_hash || hash.slice(0, 7) || `#${idx + 1}`).trim();
    const rawTs = cp.timestamp || (cp.taken_at !== undefined ? String(cp.taken_at) : "");
    const timestampMs = parseCheckpointTimestampMs(cp.taken_at ?? cp.timestamp);
    const reason = (cp.message || cp.reason || "").trim();
    const matched = hash
      ? userTurns.find((turn) => turn.checkpointHash && checkpointHashesMatch(turn.checkpointHash, hash))
      : undefined;

    return {
      index: idx + 1,
      hash,
      shortHash,
      rawTimestamp: rawTs,
      timestampMs,
      reason,
      reasonLabel: localizeCheckpointReason(reason),
      ...(cp.cwd ? { cwd: cp.cwd } : {}),
      ...(matched
        ? {
            linkedTurn: {
              ordinal: matched.ordinal,
              messageId: matched.message.id,
              rowId: matched.message.rowId,
              preview: summarizeTurnText(matched.message.text),
            },
          }
        : {}),
    };
  });
}

/** Resolve a 1-based index or commit hash prefix to a checkpoint hash in the list. */
export function resolveCheckpointSelection(
  checkpoints: readonly NormalizedCheckpoint[],
  target: string | null | undefined,
): string | null {
  if (!checkpoints.length) return null;
  const clean = target?.trim();
  if (!clean) return checkpoints[0]!.hash;
  if (/^\d+$/.test(clean)) {
    const idx = Number(clean);
    const byIndex = checkpoints.find((cp) => cp.index === idx);
    if (byIndex) return byIndex.hash;
  }
  const byHash = checkpoints.find((cp) => checkpointHashesMatch(cp.hash, clean));
  return byHash?.hash ?? checkpoints[0]!.hash;
}

/** Parse git `--stat` lines (e.g. ` src/app.ts | 12 +++---`) to extract file paths. */
export function parseStatFilePaths(stat: string): string[] {
  if (!stat.trim()) return [];
  const files: string[] = [];
  for (const rawLine of stat.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || !trimmed.includes("|")) continue;
    // Skip summary line ("3 files changed, ...") which has no "|".
    const left = trimmed.split("|")[0]?.trim() ?? "";
    if (!left) continue;
    // Handle rename notation `a => b` or `dir/{old => new}`.
    const cleaned = left.replace(/^"|"$/g, "");
    if (cleaned && !files.includes(cleaned)) {
      files.push(cleaned);
    }
  }
  return files;
}

/**
 * Parse a multi-file unified diff from `rollback.diff` into per-file sections
 * with add/remove line counts, falling back to `stat` for truncated trailing files.
 */
export function parseRollbackDiff(result: RollbackDiffResult | null | undefined): ParsedDiffFileSection[] {
  if (!result) return [];
  const rawDiff = (result.diff || "").replace(/\r\n/g, "\n");
  const sections: ParsedDiffFileSection[] = [];

  if (rawDiff.trim()) {
    const rawLines = rawDiff.split("\n");
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
      rawLines.pop();
    }

    let current: ParsedDiffFileSection | null = null;
    const flush = () => {
      if (current) sections.push(current);
      current = null;
    };

    for (const line of rawLines) {
      const gitHeader = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      if (gitHeader) {
        flush();
        const oldPath = gitHeader[1]!;
        const newPath = gitHeader[2]!;
        current = {
          path: newPath,
          ...(oldPath !== newPath ? { oldPath } : {}),
          status: oldPath !== newPath ? "renamed" : "modified",
          added: 0,
          removed: 0,
          lines: [{ kind: "meta", text: line }],
        };
        continue;
      }

      if (!current) {
        current = {
          path: "工作区变更",
          status: "modified",
          added: 0,
          removed: 0,
          lines: [],
        };
      }

      if (line.startsWith("new file mode")) {
        current.status = "added";
      } else if (line.startsWith("deleted file mode")) {
        current.status = "deleted";
      } else if (line.startsWith("+++ b/")) {
        const nextPath = line.slice("+++ b/".length).trim();
        if (nextPath && current.path === "工作区变更") current.path = nextPath;
      } else if (line.startsWith("--- a/") && current.status === "deleted") {
        const oldPath = line.slice("--- a/".length).trim();
        if (oldPath) current.path = oldPath;
      }

      const kind = classifyDiffLine(line);
      if (kind === "add") current.added += 1;
      else if (kind === "remove") current.removed += 1;
      current.lines.push({ kind, text: line });
    }
    flush();
  }

  // Merge any files present in `stat` or `result.files` that were omitted due to the 4KB diff cap.
  const knownPaths = new Set(sections.map((section) => section.path));
  const extraPaths = [...parseStatFilePaths(result.stat || ""), ...(result.files ?? [])];
  for (const filePath of extraPaths) {
    if (!knownPaths.has(filePath)) {
      knownPaths.add(filePath);
      sections.push({
        path: filePath,
        status: "modified",
        added: 0,
        removed: 0,
        lines: [],
        truncatedOnly: true,
      });
    }
  }

  return sections;
}
