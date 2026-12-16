/**
 * 智能体的颜色：没传头像时首字头像用它。存进 `ui_meta['hermes-bots'].color` 的是色值，
 * 选了颜色就照这个色值画，在哪个主题下都一样（有的主题里几个色调是同一个颜色，跟着主题走
 * 就分不出来了）。没选颜色时按名字配一个色调，跟着主题走，和群聊头像一致（`cssVar`）。
 * 读到色板外的色值（别的客户端写的）照样画；读到不是色值的写法当没设，也不去改它。
 */
export const AGENT_COLORS = [
  { hex: "#ff7a3d", cssVar: "--persimmon", name: "橙" },
  { hex: "#10b981", cssVar: "--moss", name: "绿" },
  { hex: "#6e9bd1", cssVar: "--sky", name: "蓝" },
  { hex: "#b58dc4", cssVar: "--plum", name: "紫" },
  { hex: "#f59e0b", cssVar: "--amber", name: "黄" },
  { hex: "#ef4444", cssVar: "--rust", name: "红" },
] as const;

const HEX_RE = /^#[0-9a-f]{6}$/i;

/** 认得的色值（统一成小写），认不得是 undefined。 */
export function normalizeAgentColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return HEX_RE.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

/**
 * 色调 `tone`（0～5，没选颜色时按名字定的那个）在当前主题里的实际色值，画进图片里用
 * （图片里用不了 CSS 变量），和侧栏的首字头像一致。取不到（比如测试环境）就用色板的色值。
 */
export function agentToneColor(tone: number): string {
  const item = AGENT_COLORS[tone] ?? AGENT_COLORS[0];
  if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const value = getComputedStyle(document.documentElement).getPropertyValue(item.cssVar).trim();
    if (value) return value;
  }
  return item.hex;
}
