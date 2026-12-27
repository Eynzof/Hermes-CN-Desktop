import type { HermesNoticeAction, RollbackRestoreResult } from "@hermes/protocol";
import {
  isContainerCheckpointError,
  isRollbackUnsupportedError,
  requestRollbackRestore,
} from "@/lib/rollback-rpc";

export type ParsedRollbackSlash =
  | { kind: "open" }
  | { kind: "diff"; target: string }
  | { kind: "restore"; target: string; filePath?: string; all: boolean };

function tokenizeRollbackArg(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

/**
 * Parse `/rollback` client-native arguments:
 * - `/rollback` or `/rollback list` → open Checkpoints Drawer
 * - `/rollback diff <N|hash>` → open Checkpoints Drawer directly at Diff for `<N|hash>`
 * - `/rollback <N|hash> [file] [--all]` → invoke `rollback.restore`
 */
export function parseRollbackSlashArg(rawArg: string): ParsedRollbackSlash {
  const tokens = tokenizeRollbackArg(rawArg.trim());
  if (tokens.length === 0) return { kind: "open" };

  const head = tokens[0]!.toLowerCase();
  if (head === "list" || head === "ls") {
    return { kind: "open" };
  }
  if (head === "diff") {
    const target = tokens[1]?.trim();
    return target ? { kind: "diff", target } : { kind: "open" };
  }

  let all = false;
  const positional: string[] = [];
  for (const token of tokens) {
    if (token === "--all" || token === "-a") {
      all = true;
    } else {
      positional.push(token);
    }
  }

  const target = positional[0]?.trim();
  if (!target) return { kind: "open" };
  const filePath = positional.slice(1).join(" ").trim() || undefined;
  return { kind: "restore", target, ...(filePath ? { filePath } : {}), all };
}

/** Format a concise list of changed files (naming concrete paths instead of a bare count). */
export function formatChangedFilesSummary(files: readonly string[], maxVisible = 3): string {
  const clean = files.map((file) => file.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  if (clean.length <= maxVisible) {
    return clean.join("、");
  }
  return `${clean.slice(0, maxVisible).join("、")} 等 ${clean.length} 个文件`;
}

/** Build a clear Chinese summary for a `rollback.restore` outcome. */
export function formatRollbackRestoreSummary(
  result: RollbackRestoreResult,
  opts?: { target?: string; filePath?: string; all?: boolean },
): string {
  if (!result.success) {
    return `检查点恢复失败：${result.error || "内核拒绝了此次恢复请求"}`;
  }

  const targetLabel = (result.restored_to || opts?.target || "").slice(0, 8);
  const parts: string[] = [];

  if (result.file || opts?.filePath) {
    const singleFile = result.file || opts?.filePath;
    parts.push(`已将文件 ${singleFile} 恢复至检查点 ${targetLabel || "目标快照"}。`);
  } else {
    const restoredCount = result.restored_files?.length ?? 0;
    const modeLabel = opts?.all ? "强制全量覆盖" : "安全恢复";
    if (restoredCount > 0) {
      parts.push(
        `已完成工作区${modeLabel}（快照 ${targetLabel || "目标"}）：恢复了 ${formatChangedFilesSummary(result.restored_files!)}。`,
      );
    } else {
      parts.push(`已完成工作区${modeLabel}（快照 ${targetLabel || "目标"}）。`);
    }
  }

  if (result.skipped_user_edits?.length) {
    parts.push(
      `已安全保留你手动修改的文件：${formatChangedFilesSummary(result.skipped_user_edits, 5)}。`,
    );
  }
  if (result.skipped_oversize?.length) {
    parts.push(`跳过超大文件：${formatChangedFilesSummary(result.skipped_oversize, 4)}。`);
  }
  if (result.failed_deletes?.length) {
    parts.push(`以下新增文件未能删除：${formatChangedFilesSummary(result.failed_deletes, 4)}。`);
  }
  if (typeof result.history_removed === "number" && result.history_removed > 0) {
    parts.push(`同时回溯移除了 ${result.history_removed} 条对话记录。`);
  }

  return parts.join("\n");
}

export interface ExecuteRollbackSlashOptions {
  arg: string;
  ownerProfile?: string | null;
  fallbackSessionId: string;
  ensureGatewaySession: () => Promise<string>;
  openDrawer: (opts?: { focusHash?: string; highlightFiles?: string[] }) => void;
  appendNotice: (params: {
    sessionId: string;
    text: string;
    level?: "info" | "warning" | "error" | "system";
    action?: HermesNoticeAction;
  }) => void;
  onHistoryRewound?: (sessionId: string) => Promise<void> | void;
  restoreFn?: typeof requestRollbackRestore;
}

export async function executeRollbackSlashCommand(
  opts: ExecuteRollbackSlashOptions,
): Promise<void> {
  const parsed = parseRollbackSlashArg(opts.arg);

  if (parsed.kind === "open") {
    opts.openDrawer();
    return;
  }

  if (parsed.kind === "diff") {
    opts.openDrawer({ focusHash: parsed.target });
    return;
  }

  let sessionId = opts.fallbackSessionId;
  try {
    sessionId = await opts.ensureGatewaySession();
    const restore = opts.restoreFn ?? requestRollbackRestore;
    const result = await restore(sessionId, {
      hash: parsed.target,
      filePath: parsed.filePath,
      all: parsed.all,
      profile: opts.ownerProfile,
    });
    if ((result.history_removed ?? 0) > 0) {
      await opts.onHistoryRewound?.(sessionId);
    }
    const text = formatRollbackRestoreSummary(result, {
      target: parsed.target,
      filePath: parsed.filePath,
      all: parsed.all,
    });
    opts.appendNotice({
      sessionId,
      text,
      level: result.success
        ? result.skipped_user_edits?.length || result.failed_deletes?.length
          ? "warning"
          : "system"
        : "error",
      action: {
        kind: "open_checkpoints",
        label: "查看文件检查点 →",
        focusHash: result.restored_to || parsed.target,
      },
    });
  } catch (error) {
    const text = isRollbackUnsupportedError(error)
      ? "当前连接的 Hermes 内核暂不支持文件检查点回滚（rollback.restore）。升级内核后即可使用。"
      : isContainerCheckpointError(error)
        ? "当前会话运行在容器或远程终端环境，不支持宿主机文件检查点回滚。"
        : `执行 /rollback 失败：${error instanceof Error ? error.message : String(error)}`;
    opts.appendNotice({
      sessionId,
      text,
      level: isRollbackUnsupportedError(error) || isContainerCheckpointError(error) ? "info" : "error",
    });
  }
}
