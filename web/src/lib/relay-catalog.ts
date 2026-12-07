// 中转站测评白名单：把服务地址（base_url）在**本机**归到一个固定 id。
//
// 收录规则（改这里前先读）：
//   1. 只收公开对外售卖、有独立域名的主流服务：中转站（relay）、聚合平台
//      （aggregator），以及作为对照组的官方直连（official）。
//   2. 每条写明 id、显示名、类型和注册域名；按「域名本身或其子域名」匹配，
//      同一家的多个域名、线路归到同一个 id。
//   3. 收录 / 删除由维护者人工审核后改这里（随桌面版发布）。不用客户端上报的
//      未知域名做自动发现——那等于收集私有端点。
//   4. 不在白名单里的公网地址一律记 `custom`；本机、局域网、内网、Tailscale、
//      IP 字面量记 `private`。原始域名、域名哈希、端口和路径都不上报。
//   5. 是否和桌面版有推广或返佣合作，不影响收录，也不在数据里标注。
//
// 初稿来自桌面版内置服务商目录（provider-catalog.ts）里的地址。

export type RelayKind = "relay" | "aggregator" | "official";

export interface RelayCatalogEntry {
  id: string;
  name: string;
  kind: RelayKind;
  /** 注册域名（eTLD+1）或具体主机名；匹配自身和所有子域名。 */
  domains: string[];
}

export const RELAY_CATALOG_VERSION = "2026.12.06.1";

export const RELAY_CATALOG: readonly RelayCatalogEntry[] = [
  // ── 中转站 ──
  { id: "packycode", name: "PackyCode", kind: "relay", domains: ["packyapi.com", "packycode.com"] },
  { id: "ccsub", name: "CCSub", kind: "relay", domains: ["ccsub.net"] },
  { id: "apikeyfun", name: "APIKEY.FUN", kind: "relay", domains: ["apikey.fun"] },
  { id: "aigocode", name: "AIGoCode", kind: "relay", domains: ["aigocode.com"] },
  { id: "rightcode", name: "RightCode", kind: "relay", domains: ["right.codes"] },
  { id: "aicodemirror", name: "AICodeMirror", kind: "relay", domains: ["aicodemirror.com"] },
  { id: "sssaicode", name: "SSSAiCode", kind: "relay", domains: ["sssaicodeapi.com", "sssaicode.com"] },
  { id: "micu", name: "Micu", kind: "relay", domains: ["micuapi.ai"] },
  { id: "nekocode", name: "NekoCode", kind: "relay", domains: ["nekocode.ai"] },
  { id: "cubence", name: "Cubence", kind: "relay", domains: ["cubence.com"] },
  // ── 聚合平台 ──
  { id: "openrouter", name: "OpenRouter", kind: "aggregator", domains: ["openrouter.ai"] },
  { id: "siliconflow", name: "SiliconFlow", kind: "aggregator", domains: ["siliconflow.cn", "siliconflow.com"] },
  { id: "modelscope", name: "ModelScope", kind: "aggregator", domains: ["modelscope.cn"] },
  { id: "compshare", name: "优云智算", kind: "aggregator", domains: ["compshare.cn", "modelverse.cn"] },
  { id: "opencode", name: "OpenCode Zen", kind: "aggregator", domains: ["opencode.ai"] },
  { id: "nvidia", name: "NVIDIA NIM", kind: "aggregator", domains: ["integrate.api.nvidia.com"] },
  // ── 官方直连（对照组）──
  { id: "openai", name: "OpenAI", kind: "official", domains: ["api.openai.com"] },
  { id: "anthropic", name: "Anthropic", kind: "official", domains: ["api.anthropic.com"] },
  { id: "google", name: "Google Gemini", kind: "official", domains: ["generativelanguage.googleapis.com"] },
  { id: "xai", name: "xAI", kind: "official", domains: ["api.x.ai"] },
  { id: "deepseek", name: "DeepSeek", kind: "official", domains: ["api.deepseek.com"] },
  { id: "zhipu", name: "智谱", kind: "official", domains: ["bigmodel.cn", "z.ai"] },
  { id: "moonshot", name: "Moonshot", kind: "official", domains: ["moonshot.cn", "moonshot.ai"] },
  { id: "alibaba", name: "阿里云百炼", kind: "official", domains: ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"] },
  { id: "volcengine", name: "火山方舟", kind: "official", domains: ["volces.com"] },
  { id: "minimax", name: "MiniMax", kind: "official", domains: ["minimaxi.com", "minimax.io"] },
  { id: "baidu", name: "百度千帆", kind: "official", domains: ["qianfan.baidubce.com"] },
  { id: "tencent", name: "腾讯混元", kind: "official", domains: ["hunyuan.cloud.tencent.com"] },
  { id: "xiaomi", name: "小米 MiMo", kind: "official", domains: ["xiaomimimo.com"] },
  { id: "stepfun", name: "阶跃星辰", kind: "official", domains: ["stepfun.com", "stepfun.ai"] },
  { id: "sensenova", name: "商汤", kind: "official", domains: ["sensenova.cn"] },
  { id: "longcat", name: "美团 LongCat", kind: "official", domains: ["longcat.chat"] },
  { id: "agnes", name: "Agnes AI", kind: "official", domains: ["agnes-ai.com"] },
];

function parseHost(baseUrl: string): string | null {
  const raw = baseUrl.trim();
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "") || null;
  } catch {
    return null;
  }
}

function ipv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

/** 本机、局域网、内网、Tailscale、IP 字面量：不暴露任何私有部署。 */
export function isPrivateHost(host: string): boolean {
  if (!host.includes(".") && !host.includes(":")) return true; // 单标签主机名、localhost
  if (host.includes(":")) return true; // IPv6 字面量
  if (ipv4(host)) return true; // IPv4 字面量（含 RFC1918、回环、100.64/10）
  return /\.(local|lan|internal|intranet|corp|home|home\.arpa|localhost|ts\.net|test|invalid|example)$/.test(host);
}

/** 本地把 base_url 归到白名单 id；不认识的记 custom，私有地址记 private。 */
export function matchRelay(baseUrl: string | undefined | null): string {
  const host = parseHost(baseUrl ?? "");
  if (!host) return "unknown";
  if (isPrivateHost(host)) return "private";
  for (const entry of RELAY_CATALOG) {
    if (entry.domains.some((domain) => host === domain || host.endsWith(`.${domain}`))) return entry.id;
  }
  return "custom";
}
