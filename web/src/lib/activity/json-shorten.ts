// 「JSON 剪短后补全再显示」（规格 §2.3）：长字符串截断、长数组和大对象只留前面一截，
// 结构保持合法，再整理成缩进的 JSON 显示；复制按钮给完整原文。

export interface ShortenOptions {
  /** 字符串超过这么多字就截断。 */
  maxString?: number;
  /** 数组超过这么多项只留前面的。 */
  maxItems?: number;
  /** 对象超过这么多个字段只留前面的。 */
  maxKeys?: number;
  /** 超过这么深的层级折成 `{…}` / `[…]`。 */
  maxDepth?: number;
}

const DEFAULTS: Required<ShortenOptions> = { maxString: 200, maxItems: 20, maxKeys: 30, maxDepth: 6 };

function shorten(value: unknown, depth: number, o: Required<ShortenOptions>, hit: { cut: boolean }): unknown {
  if (typeof value === "string") {
    const chars = Array.from(value);
    if (chars.length <= o.maxString) return value;
    hit.cut = true;
    return `${chars.slice(0, o.maxString).join("")}…（共 ${chars.length} 字）`;
  }
  if (Array.isArray(value)) {
    if (depth >= o.maxDepth && value.length > 0) {
      hit.cut = true;
      return `[… ${value.length} 项]`;
    }
    const kept = value.slice(0, o.maxItems).map((item) => shorten(item, depth + 1, o, hit));
    if (value.length > o.maxItems) {
      hit.cut = true;
      kept.push(`… 还有 ${value.length - o.maxItems} 项`);
    }
    return kept;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (depth >= o.maxDepth && entries.length > 0) {
      hit.cut = true;
      return `{… ${entries.length} 个字段}`;
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of entries.slice(0, o.maxKeys)) out[key] = shorten(item, depth + 1, o, hit);
    if (entries.length > o.maxKeys) {
      hit.cut = true;
      out["…"] = `还有 ${entries.length - o.maxKeys} 个字段`;
    }
    return out;
  }
  return value;
}

/** 显示用的剪短版（text）和复制用的完整版（full）；没剪时 full 省略。 */
export function jsonPreview(value: unknown, options: ShortenOptions = {}): { text: string; full?: string } {
  const hit = { cut: false };
  const short = shorten(value, 0, { ...DEFAULTS, ...options }, hit);
  const text = JSON.stringify(short, null, 2) ?? String(value);
  if (!hit.cut) return { text };
  return { text, full: JSON.stringify(value, null, 2) };
}
