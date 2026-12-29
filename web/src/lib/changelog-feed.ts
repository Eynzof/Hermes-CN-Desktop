import { sanitizeHttpsUrl } from "./about-config";
import { fetchExternalJSON } from "./transport";

/**
 * Cloud-configurable release history for `/updates`.
 *
 * Served from `https://desktop.hermesagent.org.cn/config/changelog.json` with a
 * bundled Chinese release history snapshot for instant offline rendering.
 */
export const CHANGELOG_FEED_URL = __DESKTOP_IDENTITY__.changelogUrl;
export const CHANGELOG_FEED_CACHE_KEY = "hermes.changelog-feed.v2";

const MAX_RELEASES = 20;
const MAX_ITEMS_PER_RELEASE = 12;

export type ChangelogTrack = "desktop" | "core";

export const CHANGELOG_TRACK_LABELS: Record<ChangelogTrack, string> = {
  desktop: "桌面端",
  core: "内核",
};

export const CHANGELOG_RELEASES_URLS: Record<ChangelogTrack, string> = {
  desktop: "https://github.com/Eynzof/Hermes-CN-Desktop/releases",
  core: "https://github.com/Eynzof/Hermes-CN-Core/releases",
};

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
  /** Desktop shell & UI release history (`桌面端`). */
  releases: ChangelogRelease[];
  /** Community core runtime release history (`内核`). */
  coreReleases: ChangelogRelease[];
}

export const CHANGELOG_CATEGORY_LABELS: Record<ChangelogCategory, string> = {
  feature: "新功能",
  improvement: "改进",
  fix: "修复",
};

export const BUNDLED_CHANGELOG_FEED: ChangelogFeed = {
  schemaVersion: 1,
  updatedAt: "2026-12-28",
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
          description: "支持多档案并行对话、自定义小团子头像、常驻后台网关与开机自启；「消息接入」新增钉钉扫码向导，完整覆盖飞书、微信与钉钉图形化配置。",
        },
        {
          category: "feature",
          title: "多 Agent 群聊协作与原生任务看板",
          description: "多角色智能体可在群聊中通过 `@` 自动接力讨论并收发文件附件；应用内原生看板支持自动认领推进任务，升级或重启前自动交回运行中任务。",
        },
        {
          category: "feature",
          title: "上下文占用分析器与内置技能一键开关",
          description: "在界面中按技能、工具集、MCP 与记忆拆解查看 Token 占用并与自动压缩阈值联动；支持按分类批量开关内置技能。",
        },
        {
          category: "improvement",
          title: "透视金字塔应用图标与数据分析统计",
          description: "应用图标更新为透视金字塔风格，完善 `/analytics` 页面的缓存命中与推理 Token 统计展示。",
        },
        {
          category: "fix",
          title: "聊天时间线回合对齐、OAuth 回环与网关关停",
          description: "修复长对话与首轮快发时的消息重复、乱序与拆条；修复 PKCE OAuth 浏览器授权自动回环轮询；Windows 与 macOS 退出、切档和升级前统一有序关停网关。",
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
          description: "修复新对话首轮刚答完即追问导致的重复展示；「停止全部讨论」后的重试严格绑定成员与执行代次；修复 `PATH` 含空字符及无 BOM UTF-16 `.env` 导致的启动失败。",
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
          description: "看板升级为应用内原生视图并支持指针拖拽流转；项目文件夹支持在线修改路径，并可将已有对话迁移至其它项目。",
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
  coreReleases: [
    {
      version: "1.0.3-cn.14",
      date: "2026-12-27",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Core/releases/tag/runtime-v1.0.3-cn.14",
      items: [
        {
          category: "feature",
          title: "产物库后端能力与报告导出",
          description: "新增产物库存储、管理接口与报告导出流程，支持自动提取产物摘要并解析已发布产物的本地文件路径。",
        },
        {
          category: "feature",
          title: "待审核记忆接口与回合检查点回退",
          description: "补齐 `/memory` 待审核条目确认与丢弃接口，完善高风险操作审批机制，并对齐会话回合检查点与撤销参数。",
        },
        {
          category: "improvement",
          title: "企微、QQBot 与钉钉插件配置加固",
          description: "补齐消息插件仪表盘元数据、环境变量校验、连接状态反馈与 Markdown 降级回退，支持读取内置插件清单。",
        },
        {
          category: "fix",
          title: "本机有序停机与网关唤醒防抖",
          description: "新增本机鉴权停机接口与防抖网关唤醒接口，减少切档、重启及系统休眠唤醒期间的进程冲突。",
        },
      ],
    },
    {
      version: "1.0.3-cn.13",
      date: "2026-12-26",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Core/releases/tag/runtime-v1.0.3-cn.13",
      items: [
        {
          category: "feature",
          title: "前缀缓存稳态与火山方舟原生提供方",
          description: "上下文压缩窗口内冻结工具面以稳住前缀缓存命中率，新增火山方舟原生提供方、上下文占用明细接口与内置技能一键关闭。",
        },
        {
          category: "feature",
          title: "工具输出 Token 预算与按次智能选 Shell",
          description: "按 Token 预算控制长工具输出与探索委派额度，支持单次终端调用自动识别 Shell、中文工具搜索以及连接管理按需加载。",
        },
        {
          category: "improvement",
          title: "用量统计接口对齐与浏览器交互压缩",
          description: "对齐 `/api/analytics/usage` 的缓存与推理 Token 统计口径；精简浏览器页面定位器输出并优化桌面操控批量操作。",
        },
        {
          category: "fix",
          title: "Windows 路径误判、终端卡死与长回合截断",
          description: "修复 Windows 盘符路径误切 PowerShell、管道缓冲区拥塞导致前台命令卡死、工具回合超长续写截断及历史回合编号错位问题。",
        },
      ],
    },
    {
      version: "1.0.3-cn.5",
      date: "2026-12-23",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Core/releases/tag/runtime-v1.0.3-cn.5",
      items: [
        {
          category: "feature",
          title: "钉钉富媒体收发与扫码免配对",
          description: "钉钉消息通道支持收发图片与文件，扫码授权用户免配对直连并上报真实连接状态，重连按连接时长退避并在凭证失效时停止空转。",
        },
        {
          category: "fix",
          title: "群聊托管切换容错与看板关停保护",
          description: "修复群聊切换托管方后旧话题失联与单条损坏讨论拖垮全群的问题；宿主关停打断的看板任务不再误计失败，并为插件目录下载增加总时限。",
        },
      ],
    },
    {
      version: "1.0.3-cn.4",
      date: "2026-12-19",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Core/releases/tag/runtime-v1.0.3-cn.4",
      items: [
        {
          category: "improvement",
          title: "智谱 GLM 模型清单合并与离线补全",
          description: "在线探测结果与预设模型清单自动取并集，网络受限或离线环境下仍保留完整的 GLM 可选模型列表。",
        },
        {
          category: "fix",
          title: "会话回合超时看门狗与消息网关稳定性",
          description: "补回桌面端会话回合超时看门狗与连接卡片即时拒答；修复网关停止时的取消异常、微信文件上传凭证缺失及浏览超时阻塞。",
        },
      ],
    },
    {
      version: "1.0.3-cn.3",
      date: "2026-12-19",
      releaseUrl: "https://github.com/Eynzof/Hermes-CN-Core/releases/tag/runtime-v1.0.3-cn.3",
      items: [
        {
          category: "feature",
          title: "1.0 社区内核与浏览器国内镜像加速",
          description: "升级至 `1.0.3` 社区内核，内置浏览器运行环境支持国内镜像加速下载与冻结包自动初始化。",
        },
        {
          category: "improvement",
          title: "Windows 终端提示优化与默认访客开关收敛",
          description: "对齐 Windows 下 Git Bash 与 PowerShell 的终端执行提示，收敛中文环境下默认访客接入行为与多档案隔离边界。",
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

export function normalizeChangelogVersion(raw: unknown): string | undefined {
  const value = readText(raw, 48);
  if (!value) return undefined;
  const stripped = value.replace(/^(?:runtime-)?[vV]/, "");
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

function parseReleaseList(rawEntries: unknown): ChangelogRelease[] {
  if (!Array.isArray(rawEntries)) return [];
  const seenVersions = new Set<string>();
  const releases: ChangelogRelease[] = [];

  for (const entry of rawEntries) {
    if (!isRecord(entry)) continue;
    const version = normalizeChangelogVersion(entry.version);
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

  return releases;
}

/**
 * Validates a remote `changelog.json` payload. Returns `null` when invalid or
 * empty so callers gracefully stay on the bundled/cached release history.
 *
 * Backward-compatible with schema v1 payloads that only carry `releases`
 * (desktop): `coreReleases` defaults to an empty array and UI callers fall back
 * to the bundled core release history via `getChangelogReleases`.
 */
export function parseChangelogFeed(raw: unknown): ChangelogFeed | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.releases)) return null;
  const releases = parseReleaseList(raw.releases);
  if (releases.length === 0) return null;
  const coreReleases = parseReleaseList(raw.coreReleases);

  return {
    schemaVersion: 1,
    updatedAt: readText(raw.updatedAt, 40),
    releases,
    coreReleases,
  };
}

/**
 * Returns release entries for the requested track, falling back to the bundled
 * snapshot when a remote v1 feed does not yet provide `coreReleases`.
 */
export function getChangelogReleases(
  feed: ChangelogFeed,
  track: ChangelogTrack,
): ChangelogRelease[] {
  if (track === "core") {
    return feed.coreReleases.length > 0 ? feed.coreReleases : BUNDLED_CHANGELOG_FEED.coreReleases;
  }
  return feed.releases.length > 0 ? feed.releases : BUNDLED_CHANGELOG_FEED.releases;
}

export async function fetchChangelogFeed(url = CHANGELOG_FEED_URL): Promise<ChangelogFeed> {
  if (!url) return BUNDLED_CHANGELOG_FEED;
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
