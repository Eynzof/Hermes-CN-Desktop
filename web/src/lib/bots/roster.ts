import { getGatewayClient } from "@/lib/gateway-client";
import { wireProfile } from "@/lib/session-profile";
import { normalizeBlobId } from "./blob-avatars";

/**
 * 智能体名册（Bot 模式）。
 *
 * 一个智能体就是一个档案。档案的 `profile.yaml` 里 `ui_meta['hermes-bots']` 是一个对象，就算
 * 智能体；只要有一个，内核就给所有档案的常驻对话（标题正好是 `Bot Chat` 的会话）加上
 * `message_agent` 工具和互发消息的说明。这两个标识是内核认的，不能翻译、不能改。
 * 判断规则见内核 `bots/roster_probe.py`，常驻对话见 `tui_gateway/methods_profiles.py`。
 *
 * 名册走 `profiles.list`：每个档案一行，带常驻对话（`canonical_session`）的预览和最后活动时间，
 * 不用逐个档案去查会话。
 */

export const BOT_META_KEY = "hermes-bots";
export const BOT_CHAT_TITLE = "Bot Chat";

/**
 * 记住本机刚打开/新建的智能体常驻对话 id，在 15s 名册轮询返回 canonical_session 之前
 * 也能立即把实时运行态挂到对应智能体行上。
 */
const rememberedCanonicalByAgent = new Map<string, string>();

export function rememberAgentCanonicalSession(name: string, sessionId: string): void {
  const cleanName = name.trim();
  const cleanId = sessionId.trim();
  if (cleanName && cleanId) {
    rememberedCanonicalByAgent.set(cleanName, cleanId);
  }
}

export function rememberedAgentCanonicalSession(name: string): string | undefined {
  return rememberedCanonicalByAgent.get(name.trim());
}

/** `ui_meta['hermes-bots']` 里我们读写的字段。字段名和官方桌面端一致，两边可以混用。 */
export interface BotMeta {
  title?: string;
  description?: string;
  /** 挑的内置团子头像（`blob-07`）。 */
  blob?: string;
  /** 旧版、官方客户端写的颜色。社区版不再用（头像改成挑团子），留着不动。 */
  color?: string;
  hidden?: boolean;
  created?: number;
  /** 内置模板标识（例如 `"chief-of-staff"`），供专属空态卡片等能力识别。 */
  builtinTemplate?: string;
  /** 是否在 `default` 保存主模型/非 IM 服务商密钥时自动跟随同步；用户手动改该智能体模型后置为 `false`。 */
  followDefaultModel?: boolean;
  [key: string]: unknown;
}

export interface CanonicalChat {
  /** 名册登记的会话 id。 */
  id: string;
  /** 压缩后接续到的最新一段；没压缩过就等于 id。打开时用它。 */
  resolvedId: string;
  preview: string;
  lastActive: number;
}

export interface RosterProfile {
  name: string;
  isDefault: boolean;
  displayName: string;
  description: string;
  model: string;
  provider: string;
  hasAvatar: boolean;
  /** 内核没给 `ui_meta` 时是 null。 */
  uiMeta: Record<string, unknown> | null;
  /** 每个 `ui_meta` 键的写入次数，写的时候拿来做比较交换。 */
  revisions: Record<string, number>;
  canonical: CanonicalChat | null;
}

export interface Agent extends RosterProfile {
  meta: BotMeta;
  /** 在对话里 @ 它用的名字。 */
  handle: string;
  /** 界面上显示的名字。 */
  label: string;
  hidden: boolean;
  /** 自己挑的团子头像；没挑是 undefined，按档案名自动分一个。 */
  blob?: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parseCanonical(value: unknown): CanonicalChat | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (!id) return null;
  return {
    id,
    resolvedId: text(value.resolved_id) || id,
    preview: text(value.preview),
    lastActive: num(value.last_active) || num(value.started_at),
  };
}

/** 把 `profiles.list` 的结果整理成名册行；认不出的行跳过，不让整个名册出错。 */
export function parseRoster(result: unknown): RosterProfile[] {
  const rows = isRecord(result) && Array.isArray(result.profiles) ? result.profiles : [];
  const out: RosterProfile[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const name = text(row.name);
    if (!name) continue;
    const revisions: Record<string, number> = {};
    if (isRecord(row.ui_meta_revisions)) {
      for (const [key, value] of Object.entries(row.ui_meta_revisions)) revisions[key] = num(value);
    }
    out.push({
      name,
      isDefault: row.is_default === true || name === "default",
      displayName: text(row.display_name),
      description: text(row.description),
      model: text(row.model),
      provider: text(row.provider),
      hasAvatar: row.has_avatar === true,
      uiMeta: isRecord(row.ui_meta) ? row.ui_meta : null,
      revisions,
      canonical: parseCanonical(row.canonical_session),
    });
  }
  return out;
}

/** 档案是不是智能体：`ui_meta['hermes-bots']` 是对象（空对象也算）。 */
export function botMetaOf(profile: Pick<RosterProfile, "uiMeta">): BotMeta | null {
  const meta = profile.uiMeta?.[BOT_META_KEY];
  return isRecord(meta) ? (meta as BotMeta) : null;
}

/**
 * @ 名字。默认档案叫 @hermes；如果已经有一个叫 hermes 的档案，默认档案就叫 @default。
 * 和内核 `roster_probe._handle` 一致，否则 agent 按名册发消息会找不到人。
 */
export function agentHandle(name: string, names: readonly string[]): string {
  return name === "default" && !names.includes("hermes") ? "hermes" : name;
}

/** 显示名：头衔 → 档案显示名 → 默认档案叫 Hermes → 档案名。 */
export function agentLabel(profile: Pick<RosterProfile, "name" | "isDefault" | "displayName">, meta: BotMeta | null): string {
  return text(meta?.title) || profile.displayName || (profile.isDefault ? "Hermes" : profile.name);
}

/** 名册里的智能体，按最近有动静的排前面；没聊过的按建立时间。 */
export function toAgents(profiles: readonly RosterProfile[]): Agent[] {
  const names = profiles.map((p) => p.name);
  const agents: Agent[] = [];
  for (const profile of profiles) {
    const meta = botMetaOf(profile);
    if (!meta) continue;
    agents.push({
      ...profile,
      meta,
      handle: agentHandle(profile.name, names),
      label: agentLabel(profile, meta),
      hidden: meta.hidden === true,
      blob: normalizeBlobId(meta.blob),
    });
  }
  return agents.sort((a, b) =>
    (b.canonical?.lastActive ?? 0) - (a.canonical?.lastActive ?? 0)
    || num(b.meta.created) - num(a.meta.created)
    || a.name.localeCompare(b.name));
}

/** 这个会话是不是某个智能体的常驻对话；是就返回那个智能体。 */
export function agentOfChat(
  agents: readonly Agent[],
  sessionId: string | null | undefined,
  profile: string | null | undefined,
): Agent | undefined {
  if (!sessionId) return undefined;
  return agents.find((agent) =>
    (!profile || agent.name === profile)
    && !!agent.canonical
    && (agent.canonical.id === sessionId || agent.canonical.resolvedId === sessionId));
}

async function request(method: string, params: Record<string, unknown>): Promise<unknown> {
  return getGatewayClient().request(method, params);
}

export async function fetchRoster(): Promise<RosterProfile[]> {
  return parseRoster(await request("profiles.list", { include_sessions: true }));
}

/** 写入时内核说「别人刚改过」。 */
export class BotMetaConflictError extends Error {
  constructor() {
    super("这个智能体的设置刚被别处改过，请再试一次");
    this.name = "BotMetaConflictError";
  }
}

/**
 * 写 `ui_meta['hermes-bots']`。内核按顶层键整体替换，所以要传完整的对象；传 null 是删掉标记
 * （档案从名册里移出，档案本身不动）。带上读到时的写入次数，期间被别处改过就不写。
 */
export async function writeBotMeta(
  profile: Pick<RosterProfile, "name" | "revisions">,
  meta: BotMeta | null,
): Promise<void> {
  const result = await request("profiles.configure", {
    name: profile.name,
    ui_meta: { [BOT_META_KEY]: meta },
    ui_meta_expected_revisions: { [BOT_META_KEY]: profile.revisions[BOT_META_KEY] ?? 0 },
  });
  const applied = isRecord(result) && isRecord(result.applied) ? result.applied : {};
  if (applied.ui_meta_conflicts) throw new BotMetaConflictError();
  if (applied.ui_meta !== true) throw new Error("没能保存智能体设置");
}

/** 新建常驻对话时传给 `session.create` 的参数。 */
export function botChatCreateParams(profile: string): Record<string, unknown> {
  const wire = wireProfile(profile);
  return {
    ...(wire ? { profile: wire } : {}),
    title: BOT_CHAT_TITLE,
    // 不出现在普通对话列表里，从名册进。
    hidden: true,
    // 常驻对话一直跟着档案当前的模型走，不钉死在建立时的模型上。
    follow_profile_config: true,
  };
}

/**
 * 改简介：写在 `profile.yaml` 顶层的 `description`，和档案页的「描述」是同一个。
 * 内核把「头衔 — 简介」告诉别的智能体，让它们决定找谁。
 */
export async function writeAgentDescription(name: string, description: string): Promise<void> {
  const result = await request("profiles.configure", { name, description: description.trim() });
  const applied = isRecord(result) && isRecord(result.applied) ? result.applied : {};
  if (applied.description !== true) throw new Error("没能保存简介");
}

/** 换头像（data URL，PNG / JPEG / WebP，不超过 2 MB）；传 null 是去掉头像。 */
export async function writeAgentAvatar(name: string, dataUrl: string | null): Promise<void> {
  const result = await request(
    "profiles.set_asset",
    dataUrl === null ? { name, asset: "avatar", clear: true } : { name, asset: "avatar", data: dataUrl },
  );
  if (!isRecord(result) || result.ok !== true) throw new Error(dataUrl === null ? "没能去掉头像" : "没能保存头像");
}

/** 头像图片（用户上传的）。没有就返回 null，界面用首字头像。 */
export async function fetchAgentAvatar(name: string): Promise<string | null> {
  const result = await request("profiles.get_asset", { name, asset: "avatar" });
  return isRecord(result) && result.found === true && typeof result.data === "string" ? result.data : null;
}
