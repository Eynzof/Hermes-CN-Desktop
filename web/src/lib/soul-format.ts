const pad = (n: number) => String(n).padStart(2, "0");

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** 「刚刚 / 今天 14:03 / 昨天 09:12 / 12月2日 14:03 / 2025年12月2日」 */
export function formatSoulTime(ts: number, now = Date.now()): string {
  const date = new Date(ts);
  const current = new Date(now);
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (now - ts >= 0 && now - ts < 60_000) return "刚刚";
  if (sameDay(date, current)) return `今天 ${hm}`;
  const yesterday = new Date(current);
  yesterday.setDate(current.getDate() - 1);
  if (sameDay(date, yesterday)) return `昨天 ${hm}`;
  if (date.getFullYear() === current.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function formatChars(n: number): string {
  return `${n.toLocaleString("zh-CN")} 字`;
}

export function isMacLike(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
}
