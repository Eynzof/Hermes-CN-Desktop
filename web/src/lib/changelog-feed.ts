import { sanitizeHttpsUrl } from "./about-config";
import { fetchExternalJSON } from "./transport";

/**
 * Cloud-configurable release history for `/updates`.
 *
 * Served from `https://desktop.hermesagent.org.cn/config/changelog.json` with a
 * bundled Chinese release history snapshot for instant offline rendering.
 */
export const CHANGELOG_FEED_URL = "https://desktop.hermesagent.org.cn/config/changelog.json";
export const CHANGELOG_FEED_CACHE_KEY = "hermes.changelog-feed.v1";

const MAX_RELEASES = 20;
const MAX_ITEMS_PER_RELEASE = 12;

export type ChangelogCategory = "feature" | "improvement" | "fix";

export interface ChangelogItem {
  category: ChangelogCategory;
  title: string;
  description: string;
}

export interface ChangelogRelease {
  version: string;
  date: string;
  summary?: string;
  kernelVersion?: string;
  releaseUrl?: string;
  items: ChangelogItem[];
}

export interface ChangelogFeed {
  schemaVersion: 1;
  updatedAt?: string;
  releases: ChangelogRelease[];
}

export const CHANGELOG_CATEGORY_LABELS: Record<ChangelogCategory, string> = {
  feature: "新功能",
  improvement: "改进",
  fix: "修复",
};

export const BUNDLED_CHANGELOG_FEED: ChangelogFeed = {
  schemaVersion: 1,
  updatedAt: "2026-12-27",
  releases: [
    {
      version: "1.0.6",
      date: "2026-12-26",
      kernelVersion: "1.0.3-cn.13",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Desktop/releases/tag/v1.0.6",
      items: [
        {
          category: "feature",
          title: "Bot 模式、多智能体名册与钉钉扫码接入",
          description: "支持多档案并行对话、自定义小团子头像、常驻后台网关与开机自启；「消息接入」新增钉钉扫码向导，现完整覆盖飞书、微信与钉钉图形化配置。",
        },
        {
          category: "feature",
          title: "多 Agent 群聊协作与原生任务看板",
          description: "多角色智能体可在群聊中通过 `@` 自动接力讨论并收发文件附件；应用内原生看板支持自动认领推进任务，升级或重启前自动优雅交回运行中任务。",
        },
        {
          category: "feature",
          title: "上下文占用分析器与内置技能一键开关",
          description: "按技能、工具集、MCP 与记忆拆解估算 Token 占用并与自动压缩阈值联动；支持按分类批量开关内置技能，进一步降低输入成本。",
        },
        {
          category: "improvement",
          title: "内置内核跃升至 `1.0.3-cn.13` 与品牌视觉焕新",
          description: "压缩窗口内冻结工具面以稳住前缀缓存命中率，新增火山方舟原生提供方；应用图标焕新为透视金字塔并完善 `/analytics` 缓存与推理 Token 统计。",
        },
        {
          category: "fix",
          title: "聊天时间线回合对齐、OAuth 回环与网关优雅关停",
          description: "修复长对话与首轮快发时的消息重复、乱序与拆条；修复 PKCE OAuth 浏览器授权自动回环轮询；Windows 与 macOS 退出、切档和升级前统一优雅关停网关。",
        },
      ],
    },
    {
      version: "1.0.5",
      date: "2026-12-23",
      kernelVersion: "1.0.3-cn.5",
      items: [
        {
          category: "improvement",
          title: "高频聊天交互与多会话性能加固",
          description: "重构批量澄清提问、续发回复、剪贴板粘贴图片、小米 MiMo 型号适配与输入法回车体验；同一窗口开启大量对话时不再越用越慢。",
        },
        {
          category: "fix",
          title: "首轮重复回复、群聊重试代次与异常环境启动",
          description: "修复新对话首轮刚答完即追问导致的重复展示；「停止全部讨论」后的重试严格绑定成员与执行代次；修复 `PATH` 含空字符及无 BOM UTF-16 `.env` 导致的内核启动失败。",
        },
      ],
    },
    {
      version: "1.0.4",
      date: "2026-12-21",
      kernelVersion: "1.0.3-cn.4",
      items: [
        {
          category: "feature",
          title: "原生应用内看板与项目工作目录在线迁移",
          description: "看板升级为应用内原生视图并支持指针拖拽流转；项目文件夹支持在线修改路径，并可将已有对话平滑迁移至其它项目。",
        },
        {
          category: "feature",
          title: "群聊附件排队发送与成员资料卡",
          description: "群聊输入框支持直接发送图片与文件，回答进行中发出的消息自动排队；支持选中复制消息、点击成员头像查看资料卡及话题延续。",
        },
        {
          category: "improvement",
          title: "默认小团子头像与统一选择器控件",
          description: "智能体与档案默认头像统一升级为内置彩色小团子；下拉框与表单控件统一为共享样式并对齐 4px 视觉栅格。",
        },
      ],
    },
    {
      version: "1.0.3",
      date: "2026-12-16",
      kernelVersion: "1.0.3-cn.3",
      items: [
        {
          category: "feature",
          title: "桌面端 1.0 架构对齐与智能体传话协作",
          description: "桌面端版本与 `1.0.3` 社区内核正式对齐，推出智能体名册、常驻对话与跨智能体传话，并新增自定义模型上下文窗口配置。",
        },
        {
          category: "improvement",
          title: "审批默认策略与网关看门狗稳定性",
          description: "优化高风险命令默认审批模式；手动启动网关时自动清零看门狗重试额度，升级后自动停止旧版残留网关并切换至内置内核。",
        },
        {
          category: "fix",
          title: "接管内核自愈与 Windows 子进程清理",
          description: "修复接管内核异常退出后的自动拉起流程，确保启动未完成即退出时同步回收子进程与控制台窗口。",
        },
      ],
    },
    {
      version: "0.9.7",
      date: "2026-12-05",
      kernelVersion: "0.21.0-cn.27",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Desktop/releases/tag/v0.9.7",
      items: [
        {
          category: "improvement",
          title: "晚到流式事件归并与高频输出渲染优化",
          description: "优化流式事件乱序到达时的时间线归并策略，降低连续工具调用期间的界面重绘频率与内存波动。",
        },
        {
          category: "fix",
          title: "社区入口离线缓存与休眠唤醒重连",
          description: "改进离线与代理环境下的社区二维码回退体验，修复系统休眠唤醒后的网关重连与状态栏同步。",
        },
      ],
    },
    {
      version: "0.9.5",
      date: "2026-12-02",
      kernelVersion: "0.21.0-cn.25",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Desktop/releases/tag/v0.9.5",
      items: [
        {
          category: "improvement",
          title: "档案 ZIP 备份兼容性与内置资源完整替换",
          description: "强化全量档案备份导出的版本校验，覆盖升级时完整替换内置插件与运行时目录，避免跨版本残留文件引发冲突。",
        },
        {
          category: "fix",
          title: "备份序列号匹配与远程服务版本识别",
          description: "修复备份恢复时的版本序列误判，提升连接远程 Hermes CLI 实例时的版本探测与诊断提示准确度。",
        },
      ],
    },
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown, max = 360): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function normalizeVersion(raw: unknown): string | undefined {
  const value = readText(raw, 40);
  if (!value) return undefined;
  const stripped = value.replace(/^[vV]/, "");
  return /^[0-9A-Za-z._-]+$/.test(stripped) ? stripped : undefined;
}

function normalizeCategory(raw: unknown): ChangelogCategory | null {
  if (raw === "feature" || raw === "improvement" || raw === "fix") return raw;
  return null;
}

function normalizeDate(raw: unknown): string | undefined {
  const value = readText(raw, 32);
  if (!value) return undefined;
  // Accept YYYY-MM-DD or full ISO timestamps and normalize to YYYY-MM-DD.
  const isoPrefix = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefix) return isoPrefix[1];
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return undefined;
  return new Date(parsed).toISOString().slice(0, 10);
}

/**
 * Validates a remote `changelog.json` payload. Returns `null` when invalid or
 * empty so callers gracefully stay on the bundled/cached release history.
 */
export function parseChangelogFeed(raw: unknown): ChangelogFeed | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.releases)) return null;
  const seenVersions = new Set<string>();
  const releases: ChangelogRelease[] = [];

  for (const entry of raw.releases) {
    if (!isRecord(entry)) continue;
    const version = normalizeVersion(entry.version);
    const date = normalizeDate(entry.date);
    if (!version || !date || seenVersions.has(version) || !Array.isArray(entry.items)) continue;

    const items: ChangelogItem[] = [];
    for (const rawItem of entry.items) {
      if (!isRecord(rawItem)) continue;
      const category = normalizeCategory(rawItem.category);
      const title = readText(rawItem.title, 120);
      const description = readText(rawItem.description, 420);
      if (!category || !title || !description) continue;
      items.push({ category, title, description });
      if (items.length >= MAX_ITEMS_PER_RELEASE) break;
    }

    if (items.length === 0) continue;
    seenVersions.add(version);

    const summary = readText(entry.summary, 200);
    const kernelVersion = readText(entry.kernelVersion, 48);
    const releaseUrl = sanitizeHttpsUrl(entry.releaseUrl);
    releases.push({
      version,
      date,
      ...(summary ? { summary } : {}),
      ...(kernelVersion ? { kernelVersion } : {}),
      ...(releaseUrl ? { releaseUrl } : {}),
      items,
    });
    if (releases.length >= MAX_RELEASES) break;
  }

  if (releases.length === 0) return null;
  return {
    schemaVersion: 1,
    updatedAt: readText(raw.updatedAt, 40),
    releases,
  };
}

export async function fetchChangelogFeed(url = CHANGELOG_FEED_URL): Promise<ChangelogFeed> {
  const raw = await fetchExternalJSON<unknown>(url, { headers: { Accept: "application/json" } });
  const parsed = parseChangelogFeed(raw);
  if (!parsed) throw new Error("更新日志数据格式无效");
  return parsed;
}

export function readCachedChangelogFeed(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): ChangelogFeed | null {
  try {
    const raw = storage?.getItem(CHANGELOG_FEED_CACHE_KEY);
    if (!raw) return null;
    return parseChangelogFeed(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeCachedChangelogFeed(
  feed: ChangelogFeed,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(CHANGELOG_FEED_CACHE_KEY, JSON.stringify(feed));
  } catch {
    // Storage unavailable or quota exceeded; next session fetches cleanly.
  }
}

export function formatReleaseDateLabel(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return `${year} 年 ${month} 月 ${day} 日`;
}

export interface InlineCodeSegment {
  text: string;
  code: boolean;
}

/**
 * Splits a plain-text changelog line into text and inline-code segments using
 * single-backtick spans. Never emits HTML; rendered strictly via React nodes.
 */
export function splitInlineCodeSegments(input: string): InlineCodeSegment[] {
  const segments: InlineCodeSegment[] = [];
  const regex = /`([^`\n]+)`/g;
  let lastIndex = 0;
  for (const match of input.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      segments.push({ text: input.slice(lastIndex, start), code: false });
    }
    segments.push({ text: match[1], code: true });
    lastIndex = start + match[0].length;
  }
  if (lastIndex < input.length) {
    segments.push({ text: input.slice(lastIndex), code: false });
  }
  return segments.length > 0 ? segments : [{ text: input, code: false }];
}
