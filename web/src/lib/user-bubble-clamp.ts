/**
 * 长用户气泡自动折叠判据：
 * 超过 16 行或 1,600 字符时默认折叠显示预览，防止粘贴长日志/报错/代码占满多屏。
 * 判据纯文本计算（不依赖布局测量），在虚拟化或历史恢复时保持完全稳定。
 */
export const USER_BUBBLE_CLAMP_LINES = 16;
export const USER_BUBBLE_CLAMP_CHARS = 1600;

export function countUserTextLines(text: string | null | undefined): number {
  const normalized = String(text ?? "").replace(/\r\n?/g, "\n");
  if (!normalized) return 0;
  return normalized.split("\n").length;
}

export function shouldClampUserText(text: string | null | undefined): boolean {
  const raw = String(text ?? "");
  if (!raw) return false;
  return countUserTextLines(raw) > USER_BUBBLE_CLAMP_LINES || raw.length > USER_BUBBLE_CLAMP_CHARS;
}

export function formatUserClampToggleLabel(text: string | null | undefined, expanded: boolean): string {
  if (expanded) return "收起";
  const raw = String(text ?? "");
  const lines = countUserTextLines(raw);
  if (lines > USER_BUBBLE_CLAMP_LINES) {
    return `展开全部（共 ${lines} 行）`;
  }
  return `展开全部（共 ${raw.length} 字）`;
}
