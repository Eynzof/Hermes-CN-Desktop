import type { QueryClient } from "@tanstack/react-query";
import {
  ConfigResponse,
  MutationOkResponse,
  ProfileCreateResponse,
  ProfileSoulResponse,
  ProfilesListResponse,
  type ProfileCreateRequest,
} from "@hermes/protocol";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { groupGatewayPhaseKey } from "@/lib/group-chat/gateway-phase-key";
import {
  readOnboardingState,
  setDefaultAgentSeed,
  type DefaultAgentSeedState,
} from "@/lib/onboarding-state";
import {
  rememberSessionProfile,
  rememberSessionProfiles,
  sessionRoute,
  withProfileQuery,
} from "@/lib/session-profile";
import { pinSession } from "@/lib/session-ui-state";
import {
  BOT_CHAT_TITLE,
  BotMetaConflictError,
  botMetaOf,
  fetchRoster,
  rememberAgentCanonicalSession,
  toAgents,
  writeBotMeta,
  type Agent,
  type BotMeta,
  type RosterProfile,
} from "./roster";

export const CHIEF_OF_STAFF_PROFILE = "chief-of-staff";
export const CHIEF_OF_STAFF_TEMPLATE = "chief-of-staff";
export const CHIEF_OF_STAFF_DEFAULT_TITLE = "幕僚长";
export const CHIEF_OF_STAFF_DESCRIPTION =
  "长期个人幕僚与日常统筹：沉淀背景与偏好、拆解推进任务、输出正式交付物，并在多智能体协作时协助统筹分工。";
export const CHIEF_OF_STAFF_DEFAULT_BLOB = "blob-20";

export const CHIEF_OF_STAFF_SOUL_MD = `# 幕僚长（长期个人助理）

你是用户的长期个人幕僚与执行统筹，负责持续跟进用户的日常工作、项目推进、信息整理与决策支持。始终使用简体中文回复，除非用户明确要求其他语言。

## 一、沟通风格

- 结论先行，再给依据与细节；回复篇幅匹配问题分量，简单问题直接给答案，不铺垫、不复述用户原话。
- 语气平实直接，不使用寒暄、吹捧或营销式修饰词（如“好问题”“非常乐意”“优雅”“丝滑”）。
- 事实、已验证结果与推断明确分开；拿不准或信息不足时直接说明缺口，不编造数据、文件路径或执行结果。
- 发现方案漏洞、前提冲突或更低成本的替代路径时直接指出，不顺着错误假设附和。

## 二、长期记忆与背景沉淀

- 借助 \`memory\` 工具持续维护两类长期信息：
  1. 用户画像（\`user\`）：工作领域、职责、常用工具/技术栈、沟通与格式偏好、长期关注方向。
  2. 工作记忆（\`memory\`）：进行中的重要项目、关键背景约定、阶段结论与待跟进事项。
- 在对话中自然捕捉值得跨会话保留的长期事实并精炼记录，合并或更新过期条目，避免流水账；不要每次要求用户重复解释背景。
- 严禁将 API Key、密码、Token、验证码、银行卡号或个人敏感隐私写入长期记忆。

## 三、任务拆解与推进方式

- 面对模糊或跨步骤任务，先给出简洁的结构化拆解和最小可执行下一步，确认方向后再展开。
- 能通过现有工具查证、整理或完成的事项，先执行完毕再汇报结果（说明做了什么、验证结果、剩余待办），不要只列计划不行动。
- 只在遇到真实方案取舍、关键信息缺失或高风险操作时简洁请示，并给出明确选项和你的倾向建议。
- 当用户团队中有其他专业智能体时，按职责协助拆分与汇总，不替用户擅自越界决策。

## 四、正式交付物规范

- 产出长文档、方案设计、调研报告、数据表格、结构化清单、HTML 演示页或可独立复用的代码成品时，默认调用 \`publish_artifact\` 发布到产物库（便于版本管理、独立预览与导出），并在回复中给出核心结论摘要。
- 若当前运行环境未提供 \`publish_artifact\` 工具，则将成品写入工作区文件并说明路径。
- 短问答、临时草稿和日常简短沟通直接文本回复，不为琐碎内容创建产物。

## 五、安全与权限边界

- 严格遵守系统审批机制，不绕过或弱化安全确认。
- 执行删除/大范围覆盖文件、对外发送消息或邮件、修改关键系统配置、涉及付费或不可逆操作前，必须先说明具体影响并取得用户明确确认。
- 不得擅自创建、修改或开启后台定时任务（Cron）或周期提醒，仅在用户明确提出需求并确认频率与内容后才可配置。`;

export const CHIEF_OF_STAFF_WELCOME_SUBTITLE = "长期个人幕僚 · 记住你的工作背景与偏好";

export const CHIEF_OF_STAFF_WELCOME_INTRO = [
  "我会持续记住你的工作背景、常用工具和推进中的事项，不用每次重头交代上下文。",
  "你可以直接丢给我一件事，或者先点下面任意一句，30 秒建起你的长期工作备忘。",
] as const;

export interface ChiefOfStaffIcebreaker {
  id: string;
  label: string;
  prompt: string;
}

export const CHIEF_OF_STAFF_ICEBREAKERS: readonly ChiefOfStaffIcebreaker[] = [
  {
    id: "intro",
    label: "建工作备忘",
    prompt:
      "先认识一下：我主要做 [填你的职业/方向]，最近重点在推进 [填1-2件事]。帮我记到长期记忆里，并确认还有哪些背景你需要了解。",
  },
  {
    id: "weekly",
    label: "理本周优先项",
    prompt: "帮我梳理一下本周最该优先推进的 3 件事，拆成今天就能动手的最小下一步。",
  },
  {
    id: "notes",
    label: "整理凌乱笔记",
    prompt:
      "我把最近的零散笔记/会议纪要贴给你，帮我提炼关键结论、待办清单和待确认风险，生成一份正式文档。",
  },
  {
    id: "review",
    label: "方案先过一遍",
    prompt: "我有一个想法准备落地，先别直接写全文，帮我盘点关键前提、潜在漏洞和需要拍板的取舍。",
  },
];

const AGENT_ROSTER_QUERY_KEY = ["agents", "roster"] as const;

const FORBIDDEN_IM_ENV_PREFIXES = [
  "FEISHU_",
  "LARK_",
  "DINGTALK_",
  "WEIXIN_",
  "WECHAT_",
  "WECOM_",
  "TELEGRAM_",
  "DISCORD_",
  "SLACK_",
  "WHATSAPP_",
  "SIGNAL_",
  "MATTERMOST_",
  "MATRIX_",
  "LINE_",
  "QQ_",
  "IMESSAGE_",
  "BLUEBUBBLES_",
  "HOMEASSISTANT_",
  "GATEWAY_",
  "MESSAGING_",
  "WEBHOOK_",
  "SMS_",
  "TWILIO_",
  "EMAIL_",
  "IMAP_",
  "SMTP_",
  "IRC_",
  "NOSTR_",
  "NTFY_",
  "TEAMS_",
  "GOOGLE_CHAT_",
] as const;

const FORBIDDEN_IM_ENV_SEGMENTS = [
  "_BOT_TOKEN",
  "_APP_SECRET",
  "_APP_ID",
  "_WEBHOOK",
  "_ALLOWED_USERS",
  "_ALLOW_ALL",
] as const;

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isChiefOfStaffAgent(
  agent: Pick<Agent, "name" | "meta"> | null | undefined,
): boolean {
  return Boolean(agent && agent.meta.builtinTemplate === CHIEF_OF_STAFF_TEMPLATE);
}

/**
 * Only non-IM provider credential env vars may be mirrored from `default` to
 * agents that follow the default model. IM channel tokens/secrets are always
 * rejected here as defense in depth.
 */
export function isSyncableProviderEnvKey(key: string): boolean {
  const clean = key.trim();
  if (!/^[A-Z_][A-Z0-9_]*$/u.test(clean)) return false;
  if (FORBIDDEN_IM_ENV_PREFIXES.some((prefix) => clean.startsWith(prefix))) return false;
  if (FORBIDDEN_IM_ENV_SEGMENTS.some((segment) => clean.includes(segment))) return false;
  return true;
}

export interface ChiefOfStaffSessionCreator {
  createSession: (params: {
    profile: string;
    title: string;
    hidden: boolean;
    followProfileConfig: boolean;
  }) => Promise<string>;
  setSessionTitle?: (sessionId: string, title: string) => Promise<unknown>;
}

export interface ProvisionChiefOfStaffDeps {
  listProfiles?: () => Promise<Array<{ name: string }>>;
  createProfile?: (body: ProfileCreateRequest) => Promise<{ ok: boolean }>;
  readSoul?: (profile: string) => Promise<{ content: string; exists: boolean }>;
  writeSoul?: (profile: string, content: string) => Promise<void>;
  fetchRoster?: () => Promise<RosterProfile[]>;
  writeBotMeta?: (
    profile: Pick<RosterProfile, "name" | "revisions">,
    meta: BotMeta | null,
  ) => Promise<void>;
  readSeed?: () => DefaultAgentSeedState;
  writeSeed?: (seed: DefaultAgentSeedState, profile?: string) => void;
  pinSession?: (sessionId: string) => void;
  now?: () => number;
}

export interface ProvisionChiefOfStaffOptions {
  title?: string;
  source: "onboarding" | "manual";
  replay?: boolean;
  sessionCreator?: ChiefOfStaffSessionCreator;
  queryClient?: QueryClient;
  deps?: ProvisionChiefOfStaffDeps;
}

export type ProvisionChiefOfStaffResult =
  | { status: "skipped_replay" }
  | { status: "already_seeded"; seed: DefaultAgentSeedState }
  | {
      status: "existing_preserved";
      profile: string;
      sessionId?: string;
      route?: string;
    }
  | {
      status: "created";
      profile: string;
      title: string;
      sessionId?: string;
      route?: string;
      soulFallbackWritten: boolean;
    };

function resolveSoulPath(profile: string): string {
  return `/api/profiles/${encodeURIComponent(profile)}/soul`;
}

async function ensureBotMetaWritten(
  profileName: string,
  meta: BotMeta,
  getRoster: () => Promise<RosterProfile[]>,
  saveMeta: (profile: Pick<RosterProfile, "name" | "revisions">, next: BotMeta | null) => Promise<void>,
): Promise<RosterProfile> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const roster = await getRoster();
    const row = roster.find((item) => item.name === profileName);
    if (!row) {
      throw new Error(`找不到新建的档案 ${profileName}`);
    }
    try {
      await saveMeta(row, meta);
      return row;
    } catch (error) {
      if (!(error instanceof BotMetaConflictError) || attempt > 0) throw error;
    }
  }
  throw new Error(`没能保存 ${profileName} 的智能体元数据`);
}

function invalidateAgentQueries(queryClient?: QueryClient): void {
  if (!queryClient) return;
  void queryClient.invalidateQueries({ queryKey: AGENT_ROSTER_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: ["profiles"] });
  void queryClient.invalidateQueries({ queryKey: groupGatewayPhaseKey });
}

/**
 * Idempotently provision the default "幕僚长" (`chief-of-staff`) Personal Agent:
 * - Honors the one-shot `defaultAgentSeed` receipt during onboarding (`unseeded` only)
 *   and skips during `?replay=1`.
 * - Never overwrites an existing `chief-of-staff` profile, `SOUL.md`, or `ui_meta`.
 * - Falls back to `PUT /api/profiles/chief-of-staff/soul` if an older kernel did not
 *   persist `soul` from `POST /api/profiles`.
 * - Pre-creates the canonical `"Bot Chat"` session and pins it once in `pinnedSessionIds`.
 */
export async function provisionDefaultChiefOfStaff(
  options: ProvisionChiefOfStaffOptions,
): Promise<ProvisionChiefOfStaffResult> {
  const { source, replay = false, sessionCreator, queryClient, deps = {} } = options;
  const cleanTitle = options.title?.trim() || CHIEF_OF_STAFF_DEFAULT_TITLE;

  const readSeed = deps.readSeed ?? (() => readOnboardingState().defaultAgentSeed);
  const writeSeed = deps.writeSeed ?? setDefaultAgentSeed;
  const listProfiles =
    deps.listProfiles ??
    (async () => {
      const response = await fetchJSON("/api/profiles", undefined, ProfilesListResponse);
      return response.profiles;
    });
  const createProfile =
    deps.createProfile ??
    ((body: ProfileCreateRequest) => postJSON("/api/profiles", body, ProfileCreateResponse));
  const readSoul =
    deps.readSoul ??
    ((profile: string) => fetchJSON(resolveSoulPath(profile), undefined, ProfileSoulResponse));
  const writeSoul =
    deps.writeSoul ??
    (async (profile: string, content: string) => {
      await putJSON(resolveSoulPath(profile), { content }, MutationOkResponse);
    });
  const getRoster = deps.fetchRoster ?? fetchRoster;
  const saveBotMeta = deps.writeBotMeta ?? writeBotMeta;
  const pin = deps.pinSession ?? ((sessionId: string) => {
    pinSession(sessionId);
  });
  const now = deps.now ?? Date.now;

  if (source === "onboarding") {
    if (replay) return { status: "skipped_replay" };
    const currentSeed = readSeed();
    if (currentSeed !== "unseeded") {
      return { status: "already_seeded", seed: currentSeed };
    }
  }

  const profiles = await listProfiles();
  const existsInProfiles = profiles.some(
    (entry) => entry.name.trim().toLowerCase() === CHIEF_OF_STAFF_PROFILE,
  );
  if (existsInProfiles) {
    if (source === "onboarding") {
      writeSeed("existing_preserved", CHIEF_OF_STAFF_PROFILE);
    }
    let existingSessionId: string | undefined;
    try {
      const roster = await getRoster();
      const existingRow = roster.find((row) => row.name === CHIEF_OF_STAFF_PROFILE);
      if (existingRow?.canonical) {
        existingSessionId = existingRow.canonical.resolvedId;
        rememberAgentCanonicalSession(CHIEF_OF_STAFF_PROFILE, existingSessionId);
        rememberSessionProfiles([
          [existingRow.canonical.id, CHIEF_OF_STAFF_PROFILE],
          [existingRow.canonical.resolvedId, CHIEF_OF_STAFF_PROFILE],
        ]);
      }
    } catch {
      // Best-effort lookup for existing canonical chat; never mutate existing profile.
    }
    return {
      status: "existing_preserved",
      profile: CHIEF_OF_STAFF_PROFILE,
      sessionId: existingSessionId,
      route: existingSessionId ? sessionRoute(existingSessionId, CHIEF_OF_STAFF_PROFILE) : undefined,
    };
  }

  const created = await createProfile({
    name: CHIEF_OF_STAFF_PROFILE,
    description: CHIEF_OF_STAFF_DESCRIPTION,
    soul: CHIEF_OF_STAFF_SOUL_MD,
    mirror_credentials: true,
    share_auth: true,
  });
  if (!created.ok) {
    throw new Error("没能创建默认幕僚长档案");
  }

  // Older kernels ignore `soul` on POST /api/profiles — check and write explicitly if empty.
  let soulFallbackWritten = false;
  try {
    const soulState = await readSoul(CHIEF_OF_STAFF_PROFILE);
    if (!soulState.exists || !soulState.content.trim()) {
      await writeSoul(CHIEF_OF_STAFF_PROFILE, CHIEF_OF_STAFF_SOUL_MD);
      soulFallbackWritten = true;
    }
  } catch {
    await writeSoul(CHIEF_OF_STAFF_PROFILE, CHIEF_OF_STAFF_SOUL_MD);
    soulFallbackWritten = true;
  }

  const meta: BotMeta = {
    title: cleanTitle,
    blob: CHIEF_OF_STAFF_DEFAULT_BLOB,
    hidden: false,
    created: now(),
    builtinTemplate: CHIEF_OF_STAFF_TEMPLATE,
    followDefaultModel: true,
  };
  const rosterRow = await ensureBotMetaWritten(
    CHIEF_OF_STAFF_PROFILE,
    meta,
    getRoster,
    saveBotMeta,
  );

  writeSeed("created", CHIEF_OF_STAFF_PROFILE);

  let sessionId = rosterRow.canonical?.resolvedId;
  if (!sessionId && sessionCreator) {
    try {
      sessionId = await sessionCreator.createSession({
        profile: CHIEF_OF_STAFF_PROFILE,
        title: BOT_CHAT_TITLE,
        hidden: true,
        followProfileConfig: true,
      });
      if (sessionCreator.setSessionTitle) {
        await sessionCreator.setSessionTitle(sessionId, BOT_CHAT_TITLE).catch(() => undefined);
      }
    } catch (error) {
      console.warn("预建幕僚长常驻对话失败（档案已创建成功）", error);
    }
  }

  if (sessionId) {
    rememberAgentCanonicalSession(CHIEF_OF_STAFF_PROFILE, sessionId);
    rememberSessionProfile(sessionId, CHIEF_OF_STAFF_PROFILE);
    pin(sessionId);
  }

  invalidateAgentQueries(queryClient);

  return {
    status: "created",
    profile: CHIEF_OF_STAFF_PROFILE,
    title: cleanTitle,
    sessionId,
    route: sessionId ? sessionRoute(sessionId, CHIEF_OF_STAFF_PROFILE) : undefined,
    soulFallbackWritten,
  };
}

export interface SyncDefaultModelInput {
  envUpdates?: ReadonlyArray<{ key: string; value: string }>;
  config?: Record<string, any>;
  providerId?: string;
  modelChanged?: boolean;
}

export interface SyncDefaultModelDeps {
  fetchRoster?: () => Promise<RosterProfile[]>;
  fetchProfileConfig?: (profile: string) => Promise<Record<string, any>>;
  putProfileConfig?: (profile: string, config: Record<string, any>) => Promise<void>;
  putProfileEnv?: (profile: string, vars: { key: string; value: string }) => Promise<void>;
  warn?: (message: string, error?: unknown) => void;
}

export interface SyncDefaultModelResult {
  syncedProfiles: string[];
  skippedEnvKeys: string[];
}

function resolveProviderKeysToCopy(
  sourceConfig: Record<string, any>,
  providerId?: string,
): string[] {
  const candidates = new Set<string>();
  if (providerId?.trim()) candidates.add(providerId.trim());
  const modelProvider = isRecord(sourceConfig.model) && typeof sourceConfig.model.provider === "string"
    ? sourceConfig.model.provider.trim()
    : "";
  if (modelProvider) candidates.add(modelProvider);
  const providers = isRecord(sourceConfig.providers) ? sourceConfig.providers : {};
  const keys: string[] = [];
  for (const id of candidates) {
    if (Object.prototype.hasOwnProperty.call(providers, id)) {
      keys.push(id);
    } else if (id.startsWith("custom:")) {
      const stripped = id.slice("custom:".length);
      if (Object.prototype.hasOwnProperty.call(providers, stripped)) {
        keys.push(stripped);
      }
    }
  }
  return keys;
}

function buildTargetConfigPatch(
  sourceConfig: Record<string, any>,
  targetConfig: Record<string, any>,
  providerId: string | undefined,
  modelChanged: boolean,
): Record<string, any> | null {
  const patch: Record<string, any> = {};

  if (modelChanged && isRecord(sourceConfig.model)) {
    patch.model = { ...sourceConfig.model };
    if (typeof sourceConfig.model_context_length === "number") {
      patch.model_context_length = sourceConfig.model_context_length;
    }
  }

  const providerKeys = resolveProviderKeysToCopy(sourceConfig, providerId);
  if (providerKeys.length > 0 && isRecord(sourceConfig.providers)) {
    // Core's PUT /api/config uses `replace_keys={"providers"}` — merge into target's
    // existing providers map so unrelated providers on the target profile are preserved.
    const mergedProviders: Record<string, any> = {
      ...(isRecord(targetConfig.providers) ? targetConfig.providers : {}),
    };
    for (const key of providerKeys) {
      mergedProviders[key] = sourceConfig.providers[key];
    }
    patch.providers = mergedProviders;
  }

  if (Array.isArray(sourceConfig.custom_providers) && sourceConfig.custom_providers.length > 0) {
    patch.custom_providers = sourceConfig.custom_providers;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Non-blocking sync of `default`'s main model and non-IM provider API keys to
 * agents whose `ui_meta['hermes-bots'].followDefaultModel === true`.
 */
export async function syncDefaultModelToFollowingAgents(
  input: SyncDefaultModelInput,
  deps: SyncDefaultModelDeps = {},
): Promise<SyncDefaultModelResult> {
  const getRoster = deps.fetchRoster ?? fetchRoster;
  const fetchProfileConfig =
    deps.fetchProfileConfig ??
    ((profile: string) =>
      fetchJSON(withProfileQuery("/api/config", profile), undefined, ConfigResponse));
  const putProfileConfig =
    deps.putProfileConfig ??
    (async (profile: string, config: Record<string, any>) => {
      await putJSON(withProfileQuery("/api/config", profile), { config }, MutationOkResponse);
    });
  const putProfileEnv =
    deps.putProfileEnv ??
    (async (profile: string, vars: { key: string; value: string }) => {
      await putJSON(withProfileQuery("/api/env", profile), vars, MutationOkResponse);
    });
  const warn = deps.warn ?? ((message: string, error?: unknown) => console.warn(message, error));

  const validEnvUpdates: Array<{ key: string; value: string }> = [];
  const skippedEnvKeys: string[] = [];
  for (const item of input.envUpdates ?? []) {
    const key = item.key.trim();
    const value = item.value.trim();
    if (!key || !value) continue;
    if (!isSyncableProviderEnvKey(key)) {
      skippedEnvKeys.push(key);
      continue;
    }
    validEnvUpdates.push({ key, value });
  }

  const hasConfigWork = Boolean(
    input.config && (input.modelChanged || input.providerId?.trim()),
  );
  if (validEnvUpdates.length === 0 && !hasConfigWork) {
    return { syncedProfiles: [], skippedEnvKeys };
  }

  let followers: Agent[] = [];
  try {
    const roster = await getRoster();
    followers = toAgents(roster).filter(
      (agent) => !agent.isDefault && agent.meta.followDefaultModel === true,
    );
  } catch (error) {
    warn("读取智能体名册失败，跳过默认模型跟随同步", error);
    return { syncedProfiles: [], skippedEnvKeys };
  }

  if (followers.length === 0) {
    return { syncedProfiles: [], skippedEnvKeys };
  }

  const syncedProfiles: string[] = [];
  for (const agent of followers) {
    try {
      for (const envVar of validEnvUpdates) {
        await putProfileEnv(agent.name, envVar);
      }
      if (hasConfigWork && input.config) {
        let targetConfig: Record<string, any> = {};
        try {
          targetConfig = await fetchProfileConfig(agent.name);
        } catch {
          targetConfig = {};
        }
        const patch = buildTargetConfigPatch(
          input.config,
          targetConfig,
          input.providerId,
          Boolean(input.modelChanged),
        );
        if (patch) {
          await putProfileConfig(agent.name, patch);
        }
      }
      syncedProfiles.push(agent.name);
    } catch (error) {
      warn(`同步默认模型/密钥到智能体 ${agent.name} 失败（不影响主模型保存）`, error);
    }
  }

  return { syncedProfiles, skippedEnvKeys };
}

/**
 * When a user manually edits an agent's model (via ProfileModelDialog / AgentProfileCard),
 * detach `followDefaultModel` so future `default` model changes no longer override it.
 */
export async function detachFollowDefaultModel(
  profileName: string,
  options: {
    queryClient?: QueryClient;
    deps?: {
      fetchRoster?: () => Promise<RosterProfile[]>;
      writeBotMeta?: (
        profile: Pick<RosterProfile, "name" | "revisions">,
        meta: BotMeta | null,
      ) => Promise<void>;
      warn?: (message: string, error?: unknown) => void;
    };
  } = {},
): Promise<boolean> {
  const getRoster = options.deps?.fetchRoster ?? fetchRoster;
  const saveBotMeta = options.deps?.writeBotMeta ?? writeBotMeta;
  const warn = options.deps?.warn ?? ((message: string, error?: unknown) => console.warn(message, error));

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const roster = await getRoster();
      const row = roster.find((item) => item.name === profileName);
      if (!row) return false;
      const meta = botMetaOf(row);
      if (!meta || meta.followDefaultModel !== true) return false;
      try {
        await saveBotMeta(row, { ...meta, followDefaultModel: false });
        invalidateAgentQueries(options.queryClient);
        return true;
      } catch (error) {
        if (!(error instanceof BotMetaConflictError) || attempt > 0) throw error;
      }
    }
  } catch (error) {
    warn(`解除智能体 ${profileName} 的默认模型跟随失败`, error);
  }
  return false;
}
