// 读工具参数和文本的小工具。模型给的参数常是 JSON 字符串，流式中途或落库
// 截断时还可能是半截 JSON；这里尽量读出已经有的字段，读不出就返回 null。

export type Args = Record<string, unknown>;

export function isRecord(value: unknown): value is Args {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function num(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())) return Number(value);
  return undefined;
}

/** 补全被截断的 JSON：未闭合的字符串补省略号和引号，未闭合的括号按序补上。 */
export function closeTruncatedJson(json: string): string {
  const closers: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (escaped) {
      escaped = false;
    } else if (inString) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      closers.push("}");
    } else if (ch === "[") {
      closers.push("]");
    } else if (ch === "}" || ch === "]") {
      closers.pop();
    }
  }
  let out = json;
  if (inString) out = `${escaped ? out.slice(0, -1) : out}…"`;
  out = out.replace(/\s+$/, "");
  if (out.endsWith(":")) out += "null";
  else if (out.endsWith(",")) out = out.slice(0, -1);
  return out + closers.reverse().join("");
}

function parseRecord(text: string): Args | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** 截断在键名中间（`{"a":"x","pa`）时退回到上一个完整字段。 */
function parseCutShort(json: string): Args | null {
  const closed = parseRecord(closeTruncatedJson(json));
  if (closed) return closed;
  let inString = false;
  let escaped = false;
  let lastComma = -1;
  for (let i = 0; i < json.length; i += 1) {
    const ch = json[i];
    if (escaped) escaped = false;
    else if (inString) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === ",") lastComma = i;
  }
  return lastComma < 0 ? null : parseRecord(closeTruncatedJson(json.slice(0, lastComma)));
}

/** 工具参数读成对象；不是对象（或读不出）时返回 null。 */
export function parseArgs(args: unknown): Args | null {
  if (isRecord(args)) return args;
  if (typeof args !== "string") return null;
  const text = args.trim();
  if (!text.startsWith("{")) return null;
  return parseRecord(text) ?? parseCutShort(text);
}

/** JSON 文本读成任意值；不是 JSON 时返回 undefined。 */
export function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

export function firstLine(text: string): string {
  return (text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "").trim();
}

/** 按字符（不是 UTF-16 码元）截到 max，超出补「…」。 */
export function clip(text: string, max = 80): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** 路径的最后一段；兼容 Windows 反斜杠和结尾斜杠。 */
export function basename(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** URL 的主机名；不是 URL 时原样返回。 */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** 一条命令里「说明它在做什么」的那一行：跳过注释、set -e、cd 之类的铺垫。 */
export function commandLine(command: string): string {
  const lines = command
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const meaningful = lines.find(
    (line) => !/^(?:#|set\s+-|exec\s+\d*[<>]|export\s+\w+=|source\s|\.\s)/.test(line),
  );
  const line = meaningful ?? lines[0] ?? "";
  // `cd dir && pnpm check` → `pnpm check`：目录切换不是这条命令要做的事。
  return line.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, "");
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** 去掉 Core 给网页类结果包的 `<untrusted_tool_output …>` 外壳。 */
export function unwrapUntrusted(text: string): string {
  const match = /^\s*<untrusted_tool_output\b[^>]*>\n?([\s\S]*?)\n?(?:<\/untrusted_tool_output>\s*)?$/.exec(text);
  return match ? (match[1] ?? "") : text;
}
