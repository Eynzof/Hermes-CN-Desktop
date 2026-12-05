// 错误条目的中文说法（规格 §2.4：❗ 红色条目，中文原因加「重试」，原文折叠起来）。
// Core 报上来的错误多是 provider 的英文原文（`Error code: 429 - {...}`），这里认出常见的几类。

export interface ErrorExplanation {
  /** 一句中文原因：「模型服务限流（429）」。 */
  reason: string;
  /** HTTP 状态码（认得出来时）。 */
  code?: number;
  /** 原文：和 reason 不同时才有，界面里折叠显示。 */
  raw?: string;
}

/** reason：一句原因；hint：可以怎么办，接在状态码后面。 */
const RULES: { test: RegExp; reason: string; hint?: string }[] = [
  { test: /\b429\b|rate[\s_-]?limit|too many requests|限流/i, reason: "模型服务限流" },
  { test: /\b402\b|insufficient[\s_-]?(balance|quota|credit)|quota[\s_-]?exceeded|billing|余额不足|欠费/i, reason: "余额或额度不足" },
  { test: /\b401\b|unauthori[sz]ed|authentication|(invalid|incorrect)[\s_-]?(api[\s_-]?key|token)|api[\s_-]?key.{0,20}(invalid|incorrect|missing)/i, reason: "鉴权失败", hint: "检查 API Key" },
  { test: /\b403\b|forbidden|permission[\s_-]?denied|access[\s_-]?denied/i, reason: "没有权限访问这个模型" },
  { test: /\b404\b|model.{0,40}(not[\s_-]?found|does not exist)|no such model/i, reason: "找不到这个模型", hint: "检查模型名" },
  {
    test: /context[\s_-]?(length|window)|maximum context|too many tokens|prompt is too long|input is too long|上下文.{0,6}(超|过长)/i,
    reason: "上下文超出模型上限",
  },
  { test: /content[\s_-]?(filter|policy)|safety|moderation|审核/i, reason: "被内容审核拦截" },
  { test: /timed?[\s_-]?out|timeout|deadline exceeded|超时/i, reason: "请求超时" },
  {
    test: /\b5\d\d\b|bad gateway|service unavailable|overloaded|internal server error|server error/i,
    reason: "模型服务暂时不可用",
  },
  {
    test: /ECONNREFUSED|ECONNRESET|ENOTFOUND|getaddrinfo|fetch failed|network|connection (error|reset|refused|closed|aborted)|网络/i,
    reason: "网络连接失败",
  },
];

const CJK = /[㐀-鿿]/;

function statusCode(text: string): number | undefined {
  const match = /(?:error code|status(?: code)?|http)[:\s]*([45]\d\d)\b/i.exec(text) ?? /\b([45]\d\d)\b/.exec(text);
  return match ? Number(match[1]) : undefined;
}

/** 认出常见错误，给一句中文原因；认不出时，短的中文原文直接当原因，其余显示「出错了」加原文。 */
export function explainError(detail: string | undefined): ErrorExplanation {
  const text = (detail ?? "").trim();
  if (text === "") return { reason: "出错了" };
  const rule = RULES.find((r) => r.test.test(text));
  if (rule) {
    const code = statusCode(text);
    const head = code !== undefined ? `${rule.reason}（${code}）` : rule.reason;
    const reason = rule.hint ? `${head}，${rule.hint}` : head;
    return { reason, ...(code !== undefined ? { code } : {}), ...(text !== reason ? { raw: text } : {}) };
  }
  if (CJK.test(text) && !text.includes("\n") && Array.from(text).length <= 60) return { reason: text };
  return { reason: "出错了", raw: text };
}
