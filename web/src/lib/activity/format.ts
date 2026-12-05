// 时间线里的时长和时刻说法。

/** 计时：`21 秒`、`2 分 13 秒`、`5 分`、`1 小时 5 分`。 */
export function formatSpan(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (total < 60) return `${total} 秒`;
  if (total < 3600) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return s === 0 ? `${m} 分` : `${m} 分 ${s} 秒`;
  }
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

/** 一步的耗时：10 秒以内带一位小数（`0.4 秒`、`3.2 秒`），再长按 formatSpan。 */
export function formatStepDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 10_000) return `${(Math.max(ms, 100) / 1000).toFixed(1)} 秒`;
  return formatSpan(ms);
}

const pad2 = (n: number) => n.toString().padStart(2, "0");

/** 时间分隔：`12/4 13:37`（本地时间）。 */
export function formatClock(at: number): string {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function compact(n: number, unit: number, suffix: string): string {
  const v = n / unit;
  const text = v >= 100 ? Math.round(v).toString() : v.toFixed(1).replace(/\.0$/, "");
  return `${text}${suffix}`;
}

/** token 数：`512`、`48.2K`、`200K`、`1.2M`。 */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs < 1000) return Math.round(n).toString();
  if (abs < 1_000_000) return compact(n, 1000, "K");
  return compact(n, 1_000_000, "M");
}
