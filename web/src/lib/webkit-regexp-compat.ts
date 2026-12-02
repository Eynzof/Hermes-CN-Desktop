// 旧版 macOS WebKit（Safari < 16.4 / macOS < 13.3，常见于老款 Intel Mac）兼容性工具。
// JavaScriptCore 在 Safari 16.4 之前不支持 ES2018 正则后行断言（`(?<=...)` / `(?<!...)`），
// 遇到 `(?<=` 时会将其误判为非法的命名捕获组并直接抛出：
// `SyntaxError: Invalid regular expression: invalid group specifier name`，
// 若发生在顶层模块求值阶段会导致异步 chunk 加载 Promise 未捕获拒绝并引发整页白屏。

/**
 * 按空白字符切分文本并保留紧随在每个片段末尾的单个空白字符。
 * 等价于 `text.split(/(?<=\s)/)`，但不使用正则后行断言，兼容 Safari < 16.4。
 */
export function splitKeepTrailingWhitespace(text: string): string[] {
  if (!text) return [];
  return text.match(/\S*\s|\S+/g) ?? [text];
}

// mdast-util-gfm-autolink-literal@2.0.1 中的邮箱自动链接字面量正则（含后行断言）
const MDAST_AUTOLINK_EMAIL_LITERAL =
  "/(?<=^|\\s|\\p{P}|\\p{S})([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)/gu";

// 运行时优先使用原正则；在不支持后行断言的旧版 WebKit 上回退到无后行断言版本
// （库内 `findEmail` 本身已调用 `previous(match, true)` 校验前导边界字符）
const MDAST_AUTOLINK_EMAIL_COMPAT =
  '(() => { try { return new RegExp("(?<=^|\\\\s|\\\\p{P}|\\\\p{S})([-.\\\\w+]+)@([-\\\\w]+(?:\\\\.[-\\\\w]+)+)", "gu"); } catch { return /([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)/gu; } })()';

// remend@1.3.0 中顶层构造的单波浪线转义正则与替换函数模式
const REMEND_SINGLE_TILDE_PATTERN =
  /(\b[A-Za-z_$][\w$]*)\s*=\s*new RegExp\(\s*(["'])\(\?<=\[\\\\p\{L\}\\\\p\{N\}_\]\)~\(\?!~\)\(\?=\[\\\\p\{L\}\\\\p\{N\}_\]\)\2\s*,\s*(["'])gu\3\s*\)\s*,\s*([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*=>\s*!\5\|\|typeof \5!="string"\|\|!\5\.includes\("~"\)\?\5:\5\.replace\(\1,\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)=>([A-Za-z_$][\w$]*)\(\5,\7\)\?\6:"\\\\~"\)/g;

/**
 * 在构建转换阶段改写已知第三方依赖中未受保护的顶层正则后行断言。
 * 若未发生改写则返回 `null`，避免生成多余的 sourcemap 开销。
 */
export function rewriteLegacyWebkitLookbehind(code: string, id: string): string | null {
  if (!code.includes("(?<=")) return null;

  const normalizedId = id.replace(/\\/g, "/");
  let next = code;

  if (
    normalizedId.includes("mdast-util-gfm-autolink-literal") &&
    next.includes(MDAST_AUTOLINK_EMAIL_LITERAL)
  ) {
    next = next.replaceAll(MDAST_AUTOLINK_EMAIL_LITERAL, MDAST_AUTOLINK_EMAIL_COMPAT);
  }

  if (normalizedId.includes("remend")) {
    next = next.replace(
      REMEND_SINGLE_TILDE_PATTERN,
      (_whole, reVar: string, _q1: string, _q2: string, fnVar: string, strVar: string, matchVar: string, offsetVar: string, inCodeFn: string) =>
        `${reVar}=/([\\p{L}\\p{N}_])~(?!~)(?=[\\p{L}\\p{N}_])/gu,${fnVar}=${strVar}=>!${strVar}||typeof ${strVar}!="string"||!${strVar}.includes("~")?${strVar}:${strVar}.replace(${reVar},(${matchVar},_prev,${offsetVar})=>${inCodeFn}(${strVar},${offsetVar}+_prev.length)?${matchVar}:_prev+"\\\\~")`,
    );
  }

  return next === code ? null : next;
}

/**
 * 使用纯线性字符串查找检测代码片段中未包裹在 `try { ... }` 特性探测块内的后行断言。
 * 返回命中位置的上下文摘要数组；空数组表示安全。
 */
export function findUnprotectedLookbehind(code: string): string[] {
  const tokens = ["(?<=", "(?<!"];
  const findings: string[] = [];

  for (const token of tokens) {
    let fromIndex = 0;
    while (fromIndex < code.length) {
      const idx = code.indexOf(token, fromIndex);
      if (idx === -1) break;
      fromIndex = idx + token.length;

      // 检查是否在单行注释中（同一行前序出现 `//`）
      const lineStart = code.lastIndexOf("\n", idx) + 1;
      const linePrefix = code.slice(lineStart, idx);
      if (linePrefix.trimStart().startsWith("//")) continue;

      // 检查紧邻前文（160 字符窗口）是否处于 `try { ... new RegExp(...)` 特性探测包装中
      const windowStart = Math.max(0, idx - 160);
      const before = code.slice(windowStart, idx);
      if (/\btry\s*\{[^}]*new\s+RegExp\s*\(\s*["'`][^"'`]*$/.test(before)) {
        continue;
      }

      const snippetStart = Math.max(0, idx - 32);
      const snippetEnd = Math.min(code.length, idx + 48);
      findings.push(code.slice(snippetStart, snippetEnd).replace(/\r?\n/g, "\\n"));
    }
  }

  return findings;
}

/**
 * 解析 CSP 策略字符串为 `指令名 -> 源列表` 映射，用于配置契约校验。
 */
export function parseCspDirectives(csp: string): Record<string, string[]> {
  const directives: Record<string, string[]> = {};
  for (const rawSegment of csp.split(";")) {
    const trimmed = rawSegment.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const name = parts[0]?.toLowerCase();
    if (!name) continue;
    directives[name] = parts.slice(1);
  }
  return directives;
}
