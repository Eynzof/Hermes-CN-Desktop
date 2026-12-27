const PROCESS_NOTIFICATION_RE = /^\[IMPORTANT: Background process\s+([\s\S]*?)\]$/;
const BATCH_PROCESS_NOTIFICATION_RE =
  /^\[IMPORTANT:\s+(\d+)\s+background processes completed\.[^\]]*\]\s*([\s\S]*)$/i;
const HEARTBEAT_PROCESS_NOTIFICATION_RE = /^\[Background process\s+([\s\S]*?)\]$/;
const ASYNC_DELEGATION_HEADER_RE =
  /^\[ASYNC DELEGATION\s+(BATCH\s+COMPLETE|COMPLETE|TASK\s+FAILED)\s*[—–-]\s*([^\]]+)\]\s*([\s\S]*)$/;
const ASYNC_DELEGATION_BOILERPLATE_RE =
  /^(?:A background (?:subagent|fan-out unit) you dispatched earlier|One subagent in a background fan-out you dispatched has failed)/;
const ANSI_RE = /\x1b\[[0-9;]*m/g;

function localizeProcessStatusText(raw: string): string {
  return raw
    .replace(/\bcompleted normally\s*\(exit\s*(-?\d+)\)/gi, "正常结束（退出码 $1）")
    .replace(/\bcompleted normally\b/gi, "正常结束")
    .replace(/\bfailed\s*\(exit\s*(-?\d+)\)/gi, "执行失败（退出码 $1）")
    .replace(/\bexited with (?:code|status)\s*(-?\d+)\b/gi, "已退出（退出码 $1）")
    .replace(/\btimed out\b/gi, "已超时")
    .replace(/\bwas killed\b/gi, "已被终止")
    .replace(/\bfailed\b/gi, "执行失败");
}

/**
 * Normalize Core-injected background process / async delegation completion notices
 * (stored as `role: "user"` messages) into concise Chinese-headed system notice text
 * for collapsible rendering, without misclassifying skill invocations or normal user text.
 */
export function normalizeProcessNotificationText(text: string): string | null {
  const clean = text.replace(ANSI_RE, "").trim();
  if (!clean) return null;

  const batchMatch = clean.match(BATCH_PROCESS_NOTIFICATION_RE);
  if (batchMatch) {
    const count = batchMatch[1];
    const body = localizeProcessStatusText(batchMatch[2]?.trim() ?? "");
    return body
      ? `后台进程通知：${count} 个后台进程已完成\n${body}`
      : `后台进程通知：${count} 个后台进程已完成`;
  }

  const singleMatch = clean.match(PROCESS_NOTIFICATION_RE);
  if (singleMatch) {
    return `后台进程通知：${localizeProcessStatusText(singleMatch[1])}`;
  }

  const heartbeatMatch = clean.match(HEARTBEAT_PROCESS_NOTIFICATION_RE);
  if (heartbeatMatch) {
    return `后台进程通知：${localizeProcessStatusText(heartbeatMatch[1])}`;
  }

  const delegMatch = clean.match(ASYNC_DELEGATION_HEADER_RE);
  if (delegMatch) {
    const body = delegMatch[3]?.trim() ?? "";
    // Require Core's generated boilerplate intro when display_kind is absent so a
    // human pasting a bare header line stays a normal user message.
    if (ASYNC_DELEGATION_BOILERPLATE_RE.test(body)) {
      const kind = delegMatch[1].replace(/\s+/g, " ");
      const summary =
        kind === "TASK FAILED"
          ? `异步委派通知：子任务执行失败（${delegMatch[2].trim()}）`
          : kind === "BATCH COMPLETE"
            ? `异步委派通知：批量子任务已完成（${delegMatch[2].trim()}）`
            : `异步委派通知：子任务已完成（${delegMatch[2].trim()}）`;
      return `${summary}\n${localizeProcessStatusText(clean)}`;
    }
  }

  return null;
}
