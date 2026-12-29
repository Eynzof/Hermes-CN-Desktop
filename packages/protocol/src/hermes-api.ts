import { z } from "zod";
import { MessageCheckpoint, MessageDisplayMetadata } from "./rollback";

const NullableStringAsEmpty = z.string().nullable().optional().transform((value) => value ?? "");

// Wire value may be null (SQL NULL) or absent; normalize both to `undefined` so
// consumers keep the simple `string | undefined` / `number | undefined` shape.
// Zod v3's bare `.optional()` rejects an explicit JSON `null`, which is exactly
// how routes serialize unset columns — hence these tolerant helpers.
const NullishString = z.string().nullish().transform((value) => value ?? undefined);
const NullishNumber = z.number().nullish().transform((value) => value ?? undefined);

function stringifyMessageContent(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value == null) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// ── Status (/api/status) ──────────────────────────────────────────────

export const PlatformStatus = z.object({
  state: z.string(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  updated_at: z.string().nullable(),
});
export type PlatformStatus = z.infer<typeof PlatformStatus>;

export const StatusResponse = z.object({
  version: z.string(),
  release_date: z.string(),
  hermes_home: z.string().optional(),
  config_path: z.string().optional(),
  env_path: z.string().optional(),
  config_version: z.number().optional(),
  latest_config_version: z.number().optional(),
  gateway_running: z.boolean(),
  // `/api/status` is in PUBLIC_API_PATHS and omits these on an auth-gated bind,
  // emitting them only on a loopback/insecure bind — so they're optional too,
  // not merely nullable, otherwise a gated dashboard's 200 fails to parse.
  gateway_pid: z.number().nullable().optional(),
  gateway_health_url: z.string().nullable().optional(),
  gateway_state: NullableStringAsEmpty,
  gateway_platforms: z.record(z.string(), PlatformStatus).optional(),
  gateway_exit_reason: z.string().nullable(),
  gateway_channel_notice: z.string().nullish(),
  gateway_updated_at: z.string().nullable(),
  active_sessions: z.number(),
  // v0.18.0 上游新增（scale-to-zero / drain 协调 / dashboard 鉴权）。
  can_update_hermes: z.boolean().optional(),
  active_agents: z.number().optional(),
  gateway_busy: z.boolean().optional(),
  gateway_drainable: z.boolean().optional(),
  restart_drain_timeout: z.number().nullable().optional(),
  auth_required: z.boolean().optional(),
  auth_providers: z.unknown().optional(),
  config_unset: z.array(z.string()).optional(),
  capabilities: z
    .object({
      artifacts: z.boolean().optional(),
      report_export: z.boolean().optional(),
    })
    .passthrough()
    .optional(),
});
export type StatusResponse = z.infer<typeof StatusResponse>;

// ── Audio (/api/audio/*) ──────────────────────────────────────────────

export const AudioTranscriptionResponse = z
  .object({
    ok: z.boolean(),
    transcript: z.string(),
    provider: z.string().nullable().optional(),
  })
  .passthrough();
export type AudioTranscriptionResponse = z.infer<typeof AudioTranscriptionResponse>;

export const AudioSpeakResponse = z
  .object({
    ok: z.boolean(),
    data_url: z.string(),
    mime_type: z.string(),
    provider: z.string().nullable().optional(),
  })
  .passthrough();
export type AudioSpeakResponse = z.infer<typeof AudioSpeakResponse>;

export const ElevenLabsVoice = z
  .object({
    voice_id: z.string(),
    name: z.string(),
    label: z.string(),
  })
  .passthrough();
export type ElevenLabsVoice = z.infer<typeof ElevenLabsVoice>;

export const ElevenLabsVoicesResponse = z
  .object({
    available: z.boolean(),
    voices: z.array(ElevenLabsVoice),
  })
  .passthrough();
export type ElevenLabsVoicesResponse = z.infer<typeof ElevenLabsVoicesResponse>;

// ── Messaging platforms (/api/messaging/platforms) ────────────────────

export const MessagingEnvVarInfo = z
  .object({
    key: z.string(),
    required: z.boolean().optional().default(false),
    is_set: z.boolean().optional().default(false),
    redacted_value: z.string().nullable().optional(),
    prompt: z.string().optional().default(""),
    description: z.string().optional().default(""),
    advanced: z.boolean().optional().default(false),
    is_password: z.boolean().optional().default(false),
    url: z.string().nullable().optional(),
  })
  .passthrough();
export type MessagingEnvVarInfo = z.infer<typeof MessagingEnvVarInfo>;

export const MessagingHomeChannel = z
  .object({
    chat_id: z.string(),
    name: z.string(),
    platform: z.string(),
    thread_id: z.string().optional(),
  })
  .passthrough();
export type MessagingHomeChannel = z.infer<typeof MessagingHomeChannel>;

export const MessagingPlatformInfo = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional().default(""),
    docs_url: z.string().optional().default(""),
    enabled: z.boolean().optional().default(false),
    configured: z.boolean().optional().default(false),
    gateway_running: z.boolean().optional().default(false),
    state: z.string().nullable().optional(),
    error_code: z.string().nullable().optional(),
    error_message: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
    home_channel: MessagingHomeChannel.nullable().optional(),
    env_vars: z.array(MessagingEnvVarInfo).optional().default([]),
  })
  .passthrough();
export type MessagingPlatformInfo = z.infer<typeof MessagingPlatformInfo>;

export const MessagingPlatformsResponse = z
  .object({
    platforms: z.array(MessagingPlatformInfo),
  })
  .passthrough();
export type MessagingPlatformsResponse = z.infer<typeof MessagingPlatformsResponse>;

export const MessagingPlatformTestResponse = z
  .object({
    ok: z.boolean(),
    message: z.string(),
    state: z.string().nullable().optional(),
  })
  .passthrough();
export type MessagingPlatformTestResponse = z.infer<typeof MessagingPlatformTestResponse>;

// ── Pairing (/api/pairing) ─────────────────────────────────────────────

const PairingUser = z
  .object({
    platform: z.string(),
    user_id: z.string(),
    user_name: z.string().nullable().optional(),
  })
  .passthrough();
export type PairingUser = z.infer<typeof PairingUser>;

export const PairingListResponse = z
  .object({
    pending: z.array(PairingUser.extend({ request_id: z.string(), age_minutes: z.number() })),
    approved: z.array(PairingUser),
  })
  .passthrough();
export type PairingListResponse = z.infer<typeof PairingListResponse>;

// ── Sessions (/api/sessions) ──────────────────────────────────────────

export const SessionSummary = z.object({
  id: z.string(),
  // Core uses this lineage link for official desktop session branching. Keep
  // it in the parsed summary so branch drafts and persisted children retain
  // their relationship to the source conversation.
  parent_session_id: z.string().nullable().optional(),
  source: z.string().optional(),
  user_id: z.string().nullable().optional(),
  model: NullableStringAsEmpty,
  title: z.string().nullable(),
  preview: z.string().optional(),
  // Backend-stored working directory for the session (sessions.cwd). Null when
  // the user never explicitly picked a workspace ("No workspace"). Used to
  // restore the per-session workspace when switching sessions (see #216).
  cwd: z.string().nullable().optional(),
  started_at: z.number(),
  ended_at: z.number().nullable(),
  last_activity_at: z.number().nullable().optional(),
  // Effective activity across compressed conversation segments, computed by Core.
  last_active: z.number().nullable().optional(),
  end_reason: z.string().nullable().optional(),
  message_count: z.number(),
  tool_call_count: z.number().optional(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_tokens: z.number().optional(),
  reasoning_tokens: z.number().optional(),
  estimated_cost_usd: z.number().nullable(),
  actual_cost_usd: z.number().nullable().optional(),
  is_active: z.boolean().optional(),
  api_call_count: z.number().optional(),
  // Desktop-only UI state injected by the Rust proxy when a request carries
  // ?include_archived=true. Absent on the default (active) list — the proxy
  // strips archived sessions there. See src/session_archive.rs.
  archived: z.union([z.boolean(), z.literal(0), z.literal(1)]).transform(Boolean).optional(),
  // 1.0 内核给 /api/sessions 的每一行标上它属于哪个档案（请求带 ?profile= 时就是那个档案）。
  // 桌面端据此在同一个内核里打开别的档案的对话，见 web/src/lib/session-profile.ts。
  profile: z.string().optional(),
  provider: z.string().nullable().optional(),
  model_config: z.unknown().optional(),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

export const HermesImageSource = z.union([
  z.string(),
  z
    .object({
      url: z.string().optional(),
      src: z.string().optional(),
      path: z.string().optional(),
      data: z.string().optional(),
      image_url: z.unknown().optional(),
      imageUrl: z.unknown().optional(),
      alt: z.string().optional(),
      title: z.string().optional(),
      name: z.string().optional(),
      filename: z.string().optional(),
      file_name: z.string().optional(),
      mimeType: z.string().optional(),
      mime_type: z.string().optional(),
      mediaType: z.string().optional(),
      contentType: z.string().optional(),
      content_type: z.string().optional(),
      is_image: z.boolean().optional(),
    })
    .passthrough(),
]);
export type HermesImageSource = z.infer<typeof HermesImageSource>;

const MessageContent = z.unknown().transform(stringifyMessageContent);

// ── Authoritative Session Route (H192 / route-guard-v1) ───────────────

export const PendingRouteView = z.object({
  model: z.string(),
  provider: z.string(),
  token: z.string(),
  state: z.enum(["queued", "awaiting_confirm"]),
}).passthrough();
export type PendingRouteView = z.infer<typeof PendingRouteView>;

export const RouteConflictView = z.object({
  dropped_model: z.string(),
  dropped_provider: NullishString,
  reason: z.string(),
}).passthrough();
export type RouteConflictView = z.infer<typeof RouteConflictView>;

export const RouteView = z.object({
  model: z.string(),
  provider: z.string(),
  provider_label: NullishString,
  base_url: NullishString,
  api_mode: NullishString,
  source: z.enum(["session_pick", "profile_default", "frozen"]),
  revision: z.number(),
  token: z.string(),
  pending: PendingRouteView.nullish(),
  conflict: RouteConflictView.nullish(),
}).passthrough();
export type RouteView = z.infer<typeof RouteView>;

export const ExecutedRoute = z.object({
  model: z.string(),
  provider: z.string(),
  base_url: NullishString,
  api_mode: NullishString,
}).passthrough();
export type ExecutedRoute = z.infer<typeof ExecutedRoute>;

export const FallbackFrom = z.object({
  model: z.string(),
  provider: z.string(),
}).passthrough();
export type FallbackFrom = z.infer<typeof FallbackFrom>;

export const SessionInfo = z.object({
  model: NullishString,
  provider: NullishString,
  yolo: z.boolean().optional(),
  route: RouteView.nullish().transform((value) => value ?? undefined),
}).passthrough();
export type SessionInfo = z.infer<typeof SessionInfo>;

export const SessionDetail = SessionSummary.extend({
  last_active: z.number().optional(),
  route: RouteView.nullish().transform((value) => value ?? undefined),
}).passthrough();
export type SessionDetail = z.infer<typeof SessionDetail>;

export const SessionsResponse = z.object({
  sessions: z.array(SessionSummary),
  // The desktop archive filter may hide rows from Core's paging window.
  raw_count: z.number().int().nonnegative().optional(),
  raw_total: z.number().int().nonnegative().optional(),
  next_offset: z.number().int().nonnegative().nullable().optional(),
  has_more: z.boolean().optional(),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
});
export type SessionsResponse = z.infer<typeof SessionsResponse>;

export const SessionMessage = z.object({
  id: z.number(),
  session_id: z.string(),
  // role was a strict enum, but Hermes-side integrations (e.g. the
  // Feishu bridge) write extra marker roles like "session_meta" into
  // the persisted session log. A strict enum rejected the whole
  // response on the first unknown row, so a 23-message Feishu session
  // showed "暂无对话记录" in our UI while hermes-desktop loaded it
  // fine. Keep this loose so any future role doesn't blank the
  // history; the renderer (legacySessionMessageToHermesUIMessage)
  // returns null for roles it doesn't know how to draw, which drops
  // those rows cleanly without crashing the parse.
  role: z.string(),
  content: MessageContent,
  images: z.array(HermesImageSource).optional(),
  // The nullable metadata columns below mirror the backend's `SELECT *` off
  // the messages table. They are also `.optional()` on purpose: upstream adds
  // and (rarely) drops columns across releases, and a "required but nullable"
  // field turns a dropped column into a parse failure on EVERY row — the
  // whole history blanks out. Missing → treated the same as null.
  tool_call_id: z.string().nullable().optional(),
  tool_calls: z.any().nullable().optional(),
  tool_name: z.string().nullable().optional(),
  timestamp: z.number(),
  token_count: z.number().nullable().optional(),
  finish_reason: z.string().nullable().optional(),
  reasoning: z.string().nullable().optional(),
  reasoning_details: z.any().nullable().optional(),
  codex_reasoning_items: z.any().nullable().optional(),
  reasoning_content: z.string().nullable().optional(),
  display_kind: z.string().nullable().optional(),
  display_metadata: MessageDisplayMetadata.nullable().optional(),
  checkpoint: MessageCheckpoint.nullable().optional(),
  active: z.union([z.boolean(), z.number()]).optional(),
  compacted: z.union([z.boolean(), z.number()]).optional(),
  _compressed_summary: z.boolean().optional(),
}).passthrough();
export type SessionMessage = z.infer<typeof SessionMessage>;

export const HermesMessageUsage = z
  .object({
    tokensInput: z.number().optional(),
    tokensOutput: z.number().optional(),
    tokensPrompt: z.number().optional(),
    tokensCompletion: z.number().optional(),
    tokensTotal: z.number().optional(),
    cacheRead: z.number().optional(),
    cacheWrite: z.number().optional(),
    reasoningTokens: z.number().optional(),
    apiCalls: z.number().optional(),
    contextUsed: z.number().optional(),
    contextMax: z.number().optional(),
    contextPercent: z.number().optional(),
  })
  .passthrough();
export type HermesMessageUsage = z.infer<typeof HermesMessageUsage>;

export const HermesMessageTiming = z
  .object({
    startedAt: z.number().optional(),
    firstTokenAt: z.number().optional(),
    completedAt: z.number().optional(),
    ttftMs: z.number().optional(),
    durationMs: z.number().optional(),
  })
  .passthrough();
export type HermesMessageTiming = z.infer<typeof HermesMessageTiming>;

export const MoaTurnSlotState = z
  .object({
    index: z.number(),
    label: z.string(),
    provider: z.string().optional(),
    model: z.string().optional(),
    reasoning_effort: z.string().nullable().optional(),
    status: z.enum(["pending", "running", "ok", "failed", "skipped"]).optional(),
    duration_ms: z.number().optional(),
    output_tokens: z.number().optional(),
    error: z.string().optional(),
  })
  .passthrough();
export type MoaTurnSlotState = z.infer<typeof MoaTurnSlotState>;

export const MoaTurnMetadata = z
  .object({
    preset: z.string().optional(),
    aggregator: z.string().optional(),
    aggregatorProvider: z.string().optional(),
    aggregatorModel: z.string().optional(),
    aggregatorReasoningEffort: z.string().nullable().optional(),
    fanout: z.string().optional(),
    phase: z.enum(["references", "aggregating", "done"]).optional(),
    refsDone: z.number().optional(),
    refsTotal: z.number().optional(),
    startedAt: z.number().optional(),
    completedAt: z.number().optional(),
    archived: z.boolean().optional(),
    slots: z.array(MoaTurnSlotState).optional(),
  })
  .passthrough();
export type MoaTurnMetadata = z.infer<typeof MoaTurnMetadata>;

export const HermesMessageMetadata = z
  .object({
    usage: HermesMessageUsage.optional(),
    timing: HermesMessageTiming.optional(),
    model: z.string().optional(),
    finishReason: z.string().optional(),
    costUsd: z.number().nullable().optional(),
    costStatus: z.string().optional(),
    persistedId: z.union([z.string(), z.number()]).optional(),
    /** Core 的稳定消息 id（P0-2 起事件与落库行都带）；有就按它对齐。 */
    messageId: z.string().optional(),
    /** Core 的回合 id（turn_id）。 */
    gatewayTurnId: z.string().optional(),
    /** 本机发送时生成的编号，Core 在事件和落库行上原样带回。 */
    clientMessageId: z.string().optional(),
    /** Core durable-admission 回执编号（可独立于后续流式 turn_id）。 */
    admissionId: z.string().optional(),
    /** 历史行：所属回合还在进行，这不是完整内容。 */
    turnOpen: z.boolean().optional(),
    /** 实时消息：没看到开头（刷新、重连后接上），或中间漏了事件。 */
    joinedMidway: z.boolean().optional(),
    /** 历史行的 display_kind（后台进程通知等）。 */
    displayKind: z.string().optional(),
    /** 历史行的 display_metadata（含 P-190 checkpoint 绑定）。 */
    displayMetadata: MessageDisplayMetadata.optional(),
    /** P-190 绑定到该轮用户消息的磁盘检查点。 */
    checkpoint: MessageCheckpoint.optional(),
    /** 已压缩归档行（active=0, compacted=1），不可跨边界回溯。 */
    compacted: z.boolean().optional(),
    /** 压缩摘要分界行。 */
    compressedSummary: z.boolean().optional(),
    /** H147/H167 MoA 回合元数据（实时流与未来 Core 历史快照渐进增强）。 */
    moa: MoaTurnMetadata.optional(),
    /** H192 本轮实际执行路由（message.start / message.complete 透出）。 */
    executedRoute: ExecutedRoute.optional(),
    /** H192 仅在用户配置的 fallback_model/fallback_providers 接管时非空。 */
    fallbackFrom: FallbackFrom.nullish(),
  })
  .passthrough();
export type HermesMessageMetadata = z.infer<typeof HermesMessageMetadata>;

const HermesTextMessagePart = z.object({
  type: z.literal("text"),
  text: z.string(),
});

const HermesReasoningMessagePart = z.object({
  type: z.literal("reasoning"),
  text: z.string(),
});

const HermesProgressMessagePart = z.object({
  type: z.literal("progress"),
  text: z.string(),
});

const HermesImageMessagePart = z
  .object({
    type: z.literal("image"),
    url: z.string().optional(),
    src: z.string().optional(),
    path: z.string().optional(),
    data: z.string().optional(),
    image_url: z.unknown().optional(),
    imageUrl: z.unknown().optional(),
    alt: z.string().optional(),
    title: z.string().optional(),
    name: z.string().optional(),
    filename: z.string().optional(),
    file_name: z.string().optional(),
    mimeType: z.string().optional(),
    mime_type: z.string().optional(),
    mediaType: z.string().optional(),
    contentType: z.string().optional(),
    content_type: z.string().optional(),
    is_image: z.boolean().optional(),
  })
  .passthrough();

const HermesToolMessagePart = z
  .object({
    type: z.literal("tool"),
    toolCallId: z.string(),
    name: z.string(),
    state: z.enum(["running", "done", "error"]),
    input: z.unknown().optional(),
    preview: z.string().optional(),
    output: z.unknown().optional(),
    errorText: z.string().optional(),
    startedAt: z.number().optional(),
    completedAt: z.number().optional(),
  })
  .passthrough();

export const HermesNoticeAction = z
  .object({
    kind: z.literal("open_checkpoints"),
    label: z.string(),
    files: z.array(z.string()).optional(),
    focusHash: z.string().optional(),
  })
  .passthrough();
export type HermesNoticeAction = z.infer<typeof HermesNoticeAction>;

const HermesNoticeMessagePart = z.object({
  type: z.literal("notice"),
  level: z.enum(["info", "warning", "error", "system"]),
  text: z.string(),
  action: HermesNoticeAction.optional(),
});

// MoA（Mixture of Agents）参考模型输出块：网关在聚合器回答之前，为每个
// reference 模型 relay 一个完整的带标签文本块（moa.reference 事件）。仅存在
// 于实时流；重载后的历史由后端持久化决定，不在此重建。
const HermesMoaReferenceMessagePart = z.object({
  type: z.literal("moa_reference"),
  label: z.string(),
  text: z.string(),
  index: z.number().optional(),
  count: z.number().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  reasoning_effort: z.string().nullable().optional(),
  duration_ms: z.number().optional(),
  output_tokens: z.number().optional(),
  status: z.string().optional(),
  error: z.string().optional(),
});

// 中途转向（steering）：回复进行中用户点「立即发送」送达 agent 的消息。
// 它属于当前这轮回复（不开新一轮），所以作为 assistant 消息里的一个 part，
// 落在发送那一刻已经输出的内容之后。仅客户端产生（session.redirect /
// session.steer 被接受时），以及从落库工具结果里的
// "User injection prompt:" 标记还原。
const HermesSteerMessagePart = z.object({
  type: z.literal("steer"),
  text: z.string(),
});

export const HermesMessagePart = z.discriminatedUnion("type", [
  HermesTextMessagePart,
  HermesReasoningMessagePart,
  HermesProgressMessagePart,
  HermesImageMessagePart,
  HermesToolMessagePart,
  HermesNoticeMessagePart,
  HermesMoaReferenceMessagePart,
  HermesSteerMessagePart,
]);
export type HermesMessagePart = z.infer<typeof HermesMessagePart>;

export const HermesUIMessage = z
  .object({
    id: z.string(),
    sessionId: z.string(),
    role: z.enum(["user", "assistant", "system"]),
    createdAt: z.number(),
    status: z.enum(["streaming", "complete", "error"]),
    parts: z.array(HermesMessagePart),
    metadata: HermesMessageMetadata.optional(),
  })
  .passthrough();
export type HermesUIMessage = z.infer<typeof HermesUIMessage>;

export const MessagesPagination = z
  .object({
    limit: z.number().optional(),
    offset: z.number().optional(),
    order: z.string().optional(),
    returned: z.number().optional(),
    has_more: z.boolean().optional(),
    next_cursor: z.string().nullable().optional(),
    oldest_id: z.number().nullable().optional(),
    total_count: z.number().optional(),
    revision: z.string().optional(),
    turn_aligned: z.boolean().optional(),
  })
  .passthrough();
export type MessagesPagination = z.infer<typeof MessagesPagination>;

export const MessagesResponse = z.object({
  session_id: z.string(),
  profile: z.string().optional(),
  messages: z.array(SessionMessage).default([]),
  ui_messages: z.array(HermesUIMessage).optional(),
  pagination: MessagesPagination.optional(),
});
export type MessagesResponse = z.infer<typeof MessagesResponse>;

export const SearchResult = z.object({
  session_id: z.string(),
  // The session-id-match branch hardcodes `role: null` and passes nullable
  // `model`/`source`/`started_at` straight from SQL — all must tolerate null.
  snippet: NullishString,
  role: NullishString,
  source: NullishString,
  model: NullishString,
  session_started: NullishNumber,
  // Desktop-only; see SessionSummary.archived.
  archived: z.boolean().optional(),
});
export type SearchResult = z.infer<typeof SearchResult>;

export const SearchResponse = z.object({
  results: z.array(SearchResult),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

// ── Config (/api/config, /api/config/schema) ──────────────────────────

export const ConfigResponse = z.record(z.unknown());
export type ConfigResponse = z.infer<typeof ConfigResponse>;

export const ConfigUpdateRequest = z.object({
  config: z.record(z.unknown()),
  unset: z.array(z.array(z.string())).optional(),
});
export type ConfigUpdateRequest = z.infer<typeof ConfigUpdateRequest>;

export const MutationOkResponse = z.object({
  ok: z.boolean().optional(),
}).passthrough();
export type MutationOkResponse = z.infer<typeof MutationOkResponse>;

// ── Memory providers (/api/memory/providers/*) ───────────────────────

export const MemoryProviderSetupInfo = z.object({
  pip_dependencies: z.array(z.string()).optional().default([]),
  external_dependencies: z.array(z.object({
    name: z.string().optional().default(""),
    install: z.string().optional().default(""),
    check: z.string().optional().default(""),
  }).passthrough()).optional().default([]),
  required_env: z.array(z.string()).optional().default([]),
  dependencies_installed: z.boolean().optional().default(true),
}).passthrough();
export type MemoryProviderSetupInfo = z.infer<typeof MemoryProviderSetupInfo>;

export const MemoryProviderListItem = z.object({
  name: z.string(),
  description: z.string().optional().default(""),
  available: z.boolean().optional().default(false),
  configured: z.boolean().optional().default(false),
  status: z.string().optional().default(""),
  missing: z.boolean().optional().default(false),
  setup: MemoryProviderSetupInfo.optional(),
}).passthrough();
export type MemoryProviderListItem = z.infer<typeof MemoryProviderListItem>;

export const MemoryProvidersResponse = z.object({
  active: z.string().optional().default(""),
  providers: z.array(MemoryProviderListItem).optional().default([]),
  builtin_files: z.record(z.number()).optional().default({}),
  // P0-4 (Core P-187): pending memory writes awaiting user review; absent on older kernels (cn.13).
  pending_count: z.number().int().nonnegative().optional(),
}).passthrough();
export type MemoryProvidersResponse = z.infer<typeof MemoryProvidersResponse>;

// ── Pending memory write approval (/api/memory/pending/*) ─────────────
// Core PR #304 (P-187): interactive diff review before writing MEMORY.md / USER.md.

export const MemoryPendingOperation = z.object({
  action: z.enum(["add", "patch", "replace", "remove"]),
  target: z.enum(["memory", "user"]),
  before: z.string().nullable().optional().transform((v) => v ?? null),
  after: z.string().nullable().optional().transform((v) => v ?? null),
  old_text: z.string().nullable().optional().transform((v) => v ?? null),
  new_text: z.string().nullable().optional().transform((v) => v ?? null),
  pinned: z.boolean().optional().default(true),
  stale: z.boolean().optional().default(false),
}).passthrough();
export type MemoryPendingOperation = z.infer<typeof MemoryPendingOperation>;

export const MemoryPendingItem = z.object({
  id: z.string(),
  origin: z.string().optional().default("foreground"),
  target: z.string().optional().default("memory"),
  action: z.string().optional().default(""),
  created_at: z.number().optional().default(0),
  summary: z.string().optional().default(""),
  stale: z.boolean().optional().default(false),
  unpinned: z.boolean().optional().default(false),
  operations: z.array(MemoryPendingOperation).optional().default([]),
}).passthrough();
export type MemoryPendingItem = z.infer<typeof MemoryPendingItem>;

export const MemoryPendingResponse = z.object({
  write_approval: z.boolean().optional().default(false),
  items: z.array(MemoryPendingItem).optional().default([]),
}).passthrough();
export type MemoryPendingResponse = z.infer<typeof MemoryPendingResponse>;

export const MemoryPendingFailedItem = z.object({
  id: z.string(),
  error: z.string(),
}).passthrough();
export type MemoryPendingFailedItem = z.infer<typeof MemoryPendingFailedItem>;

export const MemoryPendingActionResponse = z.object({
  ok: z.boolean(),
  applied: z.number().int().nonnegative().optional(),
  discarded: z.number().int().nonnegative().optional(),
  failed: z.array(MemoryPendingFailedItem).optional().default([]),
  warnings: z.array(z.string()).optional().default([]),
  remaining: z.number().int().nonnegative().optional().default(0),
}).passthrough();
export type MemoryPendingActionResponse = z.infer<typeof MemoryPendingActionResponse>;

export const MemoryProviderConfigOption = z.object({
  value: z.string(),
  label: z.string().optional().default(""),
  description: z.string().optional().default(""),
}).passthrough();

export const MemoryProviderConfigField = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(["text", "secret", "select", "boolean", "integer", "number"]),
  description: z.string().optional().default(""),
  placeholder: z.string().optional().default(""),
  required: z.boolean().optional().default(false),
  value: z.union([z.string(), z.number(), z.boolean()]),
  is_set: z.boolean().optional().default(false),
  options: z.array(MemoryProviderConfigOption).optional().default([]),
  url: z.string().optional().default(""),
  when: z.record(z.unknown()).nullable().optional(),
  minimum: NullishNumber,
  maximum: NullishNumber,
  step: NullishNumber,
}).passthrough();
export type MemoryProviderConfigField = z.infer<typeof MemoryProviderConfigField>;

export const MemoryProviderConfigResponse = z.object({
  name: z.string(),
  label: z.string(),
  fields: z.array(MemoryProviderConfigField).optional().default([]),
  setup: MemoryProviderSetupInfo.optional(),
}).passthrough();
export type MemoryProviderConfigResponse = z.infer<typeof MemoryProviderConfigResponse>;

const OpenVikingModelUsage = z.object({
  kind: z.string(),
  model: z.string(),
  provider: z.string(),
  calls: z.number(),
  prompt_tokens: z.number(),
  completion_tokens: z.number(),
  total_tokens: z.number(),
  last_updated: z.string(),
}).passthrough();

const OpenVikingQueueUsage = z.object({
  queue: z.string(),
  pending: z.number(),
  in_progress: z.number(),
  processed: z.number(),
  requeued: z.number(),
  errors: z.number(),
  total: z.number(),
}).passthrough();

export const OpenVikingRuntimeDetails = z.object({
  kind: z.literal("openviking"),
  auth_mode: z.string().optional().default(""),
  ready_checks: z.record(z.unknown()).optional().default({}),
  system: z.record(z.unknown()).optional().default({}),
  components: z.record(z.unknown()).optional().default({}),
  summary: z.record(z.unknown()).optional().default({}),
  memory_stats: z.record(z.unknown()).optional().default({}),
  model_usage: z.array(OpenVikingModelUsage).optional().default([]),
  queue_usage: z.array(OpenVikingQueueUsage).optional().default([]),
  tasks: z.array(z.record(z.unknown())).optional().default([]),
}).passthrough();
export type OpenVikingRuntimeDetails = z.infer<typeof OpenVikingRuntimeDetails>;

export const HindsightRuntimeDetails = z.object({
  kind: z.literal("hindsight"),
  mode: z.string().optional().default(""),
  health: z.record(z.unknown()).optional().default({}),
  bank_id: z.string().optional().default(""),
  bank: z.record(z.unknown()).nullable().optional(),
  banks_count: z.number().optional().default(0),
  stats: z.record(z.unknown()).optional().default({}),
  runtime_config: z.record(z.unknown()).nullable().optional(),
}).passthrough();
export type HindsightRuntimeDetails = z.infer<typeof HindsightRuntimeDetails>;

export const MemoryProviderRuntimeStatusResponse = z.object({
  provider: z.string(),
  active: z.boolean(),
  configured: z.boolean(),
  reachable: z.boolean(),
  healthy: z.boolean(),
  endpoint: z.string(),
  console_url: z.string(),
  version: z.string(),
  checked_at: z.string(),
  error: z.string(),
  details: z.discriminatedUnion("kind", [
    OpenVikingRuntimeDetails,
    HindsightRuntimeDetails,
  ]).nullable(),
}).passthrough();
export type MemoryProviderRuntimeStatusResponse = z.infer<typeof MemoryProviderRuntimeStatusResponse>;

export const MemoryProviderConfigMutationResponse = z.object({
  ok: z.boolean(),
  active: z.string().optional().default(""),
}).passthrough();
export type MemoryProviderConfigMutationResponse = z.infer<typeof MemoryProviderConfigMutationResponse>;

export const MemoryProviderSetupResponse = z.object({
  ok: z.boolean(),
  provider: z.string(),
  results: z.array(z.record(z.unknown())).optional().default([]),
}).passthrough();
export type MemoryProviderSetupResponse = z.infer<typeof MemoryProviderSetupResponse>;

export const ConfigSchemaField = z.object({
  type: z.string(),
  description: z.string(),
  category: z.string(),
  options: z.array(z.string()).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
});
export type ConfigSchemaField = z.infer<typeof ConfigSchemaField>;

export const ConfigSchemaResponse = z.object({
  fields: z.record(z.string(), ConfigSchemaField),
  category_order: z.array(z.string()),
});
export type ConfigSchemaResponse = z.infer<typeof ConfigSchemaResponse>;

export const ModelInfo = z.object({
  model: z.string(),
  provider: z.string(),
  auto_context_length: z.number().optional(),
  config_context_length: z.number().optional(),
  effective_context_length: z.number(),
  capabilities: z.any().optional(),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

// ── MoA / Mixture of Agents (/api/model/moa) ──────────────────────────
// 后端事实来源：Core `hermes_cli/moa_config.py`（normalize_moa_config）与
// `hermes_cli/web_server.py`（GET/PUT /api/model/moa，MoaConfigPayload）。

export const MoaModelSlot = z.object({
  provider: z.string(),
  model: z.string(),
  reasoning_effort: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
}).passthrough();
export type MoaModelSlot = z.infer<typeof MoaModelSlot>;

// passthrough 保留后端归一化返回里 UI 不编辑的字段（reference_max_tokens、
// fanout 等），避免读到什么丢什么。
export const MoaPresetConfig = z
  .object({
    enabled: z.boolean(),
    reference_models: z.array(MoaModelSlot),
    aggregator: MoaModelSlot,
    reference_temperature: z.number().nullable().optional(),
    aggregator_temperature: z.number().nullable().optional(),
    max_tokens: z.number().nullable().optional(),
    reference_timeout: z.number().nullable().optional(),
    degraded_reference_policy: z.string().optional(),
    fanout: z.string().optional(),
  })
  .passthrough();
export type MoaPresetConfig = z.infer<typeof MoaPresetConfig>;

// GET/PUT 共用的归一化配置形状。顶层的 flattened 字段（default preset 的
// 兼容视图）由 passthrough 透传，UI 只读写 presets 命名视图。
export const MoaConfigResponse = z
  .object({
    default_preset: z.string(),
    active_preset: z.string().optional().default(""),
    presets: z.record(z.string(), MoaPresetConfig),
  })
  .passthrough();
export type MoaConfigResponse = z.infer<typeof MoaConfigResponse>;

// ── Environment Variables (/api/env) ──────────────────────────────────

export const EnvVarInfo = z.object({
  is_set: z.boolean(),
  redacted_value: z.string().nullable(),
  description: z.string(),
  url: z.string().nullable(),
  category: z.string(),
  is_password: z.boolean(),
  tools: z.array(z.string()),
  advanced: z.boolean(),
  // v0.18.0 上游新增：provider 归属（Keys 页按服务商分组）、渠道托管标记
  // （channel-managed 的密钥不应在 UI 里直接编辑）、用户自定义 .env 键标记。
  provider: z.string().nullable().optional(),
  provider_label: z.string().nullable().optional(),
  channel_managed: z.boolean().optional(),
  custom: z.boolean().optional(),
});
export type EnvVarInfo = z.infer<typeof EnvVarInfo>;

export const EnvVarsResponse = z.record(EnvVarInfo);
export type EnvVarsResponse = z.infer<typeof EnvVarsResponse>;

export const RevealEnvResponse = z.object({
  value: z.string(),
});
export type RevealEnvResponse = z.infer<typeof RevealEnvResponse>;

// ── Skills (/api/skills) ──────────────────────────────────────────────

export const SkillInfo = z.object({
  name: z.string(),
  description: z.string(),
  category: z.string().nullable(),
  enabled: z.boolean(),
  required: z.boolean().optional(),
  provenance: z.enum(["bundled", "hub", "agent"]).optional(),
  usage: z.number().int().nonnegative().optional(),
  // Legacy CN Desktop fields. Current Core reports provenance and exposes
  // the authenticated /api/skills/content endpoint for source + markdown.
  origin: z.enum(["builtin", "user", "external"]).optional(),
  source_path: z.string().optional(),
  skill_file: z.string().optional(),
});
export type SkillInfo = z.infer<typeof SkillInfo>;

/** GET/PUT /api/skills/bundled（Core P-150）：内置技能的总开关。旧内核没有这个接口（404）。 */
export const BundledSkillsStatus = z.object({
  /** 处于「全部关闭」：以后同步进来的新内置技能也保持关闭。 */
  off: z.boolean(),
  total: z.number().int().nonnegative(),
  enabled: z.number().int().nonnegative(),
  /** 关闭之前用户自己关掉的，恢复后仍然是关的。 */
  restore_disabled: z.array(z.string()),
  /** 内核必需、不能关闭的。 */
  essential: z.array(z.string()),
});
export type BundledSkillsStatus = z.infer<typeof BundledSkillsStatus>;

export type BundledSkillsAction = "off" | "restore" | "on" | "enable" | "disable";

export const SkillsResponse = z.array(SkillInfo);
export type SkillsResponse = z.infer<typeof SkillsResponse>;

export const SkillContentResponse = z.object({
  name: z.string(),
  content: z.string(),
  path: z.string(),
});
export type SkillContentResponse = z.infer<typeof SkillContentResponse>;

export const SkillWriteResponse = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  path: z.string().optional(),
  skill_md: z.string().optional(),
  category: z.string().optional(),
}).passthrough();
export type SkillWriteResponse = z.infer<typeof SkillWriteResponse>;

// 技能 hub 搜索（GET /api/skills/hub/search?q=&source=&limit=&profile=）。
// profile builder 的「从 hub 添加」用它；identifier 是安装时的唯一键。
export const SkillHubResult = z.object({
  name: z.string(),
  description: z.string().optional().default(""),
  source: z.string(),
  identifier: z.string(),
  trust_level: z.string().optional().default(""),
  repo: z.string().nullable().optional().default(null),
  tags: z.array(z.string()).optional().default([]),
});
export type SkillHubResult = z.infer<typeof SkillHubResult>;

export const SkillsHubSearchResponse = z.object({
  results: z.array(SkillHubResult).optional().default([]),
  source_counts: z.record(z.number()).optional().default({}),
  timed_out: z.array(z.string()).optional().default([]),
  installed: z.record(z.unknown()).optional().default({}),
});
export type SkillsHubSearchResponse = z.infer<typeof SkillsHubSearchResponse>;

// ── Toolsets (/api/tools/toolsets) ────────────────────────────────────

export const ToolsetInfo = z.object({
  name: z.string(),
  label: z.string().optional(),
  description: z.string().optional(),
  enabled: z.boolean().default(false),
  /** false：还缺密钥或服务商设置，开了也用不了。 */
  configured: z.boolean().optional(),
  tools: z.array(z.string()).default([]),
});
export type ToolsetInfo = z.infer<typeof ToolsetInfo>;
export const ToolsetsResponse = z.array(ToolsetInfo);

export const ToolsetProviderEnvVar = z.object({
  key: z.string(),
  prompt: z.string().optional(),
  url: z.string().nullish(),
  default: z.string().nullish(),
  is_set: z.boolean().default(false),
});
export type ToolsetProviderEnvVar = z.infer<typeof ToolsetProviderEnvVar>;

export const ToolsetProviderRow = z.object({
  name: z.string(),
  badge: z.string().optional().default(""),
  tag: z.string().optional().default(""),
  env_vars: z.array(ToolsetProviderEnvVar).optional().default([]),
  post_setup: z.string().nullish(),
  requires_nous_auth: z.boolean().optional().default(false),
  managed_nous_feature: z.string().nullish(),
  is_active: z.boolean().default(false),
  status: z.string().default("unknown"),
  web_backend: z.string().optional(),
  capabilities: z.array(z.string()).optional(),
  tts_provider: z.string().optional(),
});
export type ToolsetProviderRow = z.infer<typeof ToolsetProviderRow>;

export const ToolsetConfig = z.object({
  name: z.string().optional(),
  has_category: z.boolean().optional(),
  active_provider: z.string().nullish(),
  active_search_backend: z.string().nullish(),
  active_extract_backend: z.string().nullish(),
  search_via_nous: z.boolean().optional(),
  extract_via_nous: z.boolean().optional(),
  providers: z.array(ToolsetProviderRow).default([]),
});
export type ToolsetConfig = z.infer<typeof ToolsetConfig>;

export const ToolsetModelItem = z.object({
  id: z.string(),
  display: z.string(),
  speed: z.string().optional().default(""),
  strengths: z.string().optional().default(""),
  price: z.string().optional().default(""),
});
export type ToolsetModelItem = z.infer<typeof ToolsetModelItem>;

export const ToolsetModelsResponse = z.object({
  name: z.string(),
  has_models: z.boolean().default(false),
  provider: z.string().nullish(),
  plugin: z.string().nullish(),
  models: z.array(ToolsetModelItem).default([]),
  current: z.string().nullish(),
  default: z.string().nullish(),
});
export type ToolsetModelsResponse = z.infer<typeof ToolsetModelsResponse>;

export const ToolsetProviderSelectResponse = z.object({
  ok: z.boolean().default(true),
  name: z.string().optional(),
  provider: z.string().optional(),
  capability: z.string().optional(),
  needs_nous_auth: z.boolean().optional(),
  feature: z.string().optional(),
});
export type ToolsetProviderSelectResponse = z.infer<typeof ToolsetProviderSelectResponse>;

export const ToolsetEnvUpdateResponse = z.object({
  ok: z.boolean().default(true),
  name: z.string().optional(),
  saved: z.array(z.string()).optional().default([]),
  skipped: z.array(z.string()).optional().default([]),
  is_set: z.record(z.boolean()).optional().default({}),
});
export type ToolsetEnvUpdateResponse = z.infer<typeof ToolsetEnvUpdateResponse>;

export const ToolsetPostSetupResponse = z.object({
  ok: z.boolean().optional(),
  status: z.string().optional(),
  key: z.string().optional(),
  action: z.string().optional(),
  message: z.string().optional(),
  error: z.string().optional(),
});
export type ToolsetPostSetupResponse = z.infer<typeof ToolsetPostSetupResponse>;

export const ToolsPostSetupActionStatus = z.object({
  status: z.string().optional(),
  running: z.boolean().optional(),
  exit_code: z.number().nullish(),
  lines: z.array(z.string()).optional(),
  output: z.string().optional(),
  error: z.string().nullish(),
});
export type ToolsPostSetupActionStatus = z.infer<typeof ToolsPostSetupActionStatus>;

// ── MCP Servers (/api/mcp-servers) ────────────────────────────────────

export const McpServerInfo = z.object({
  name: z.string(),
  enabled: z.boolean(),
});
export type McpServerInfo = z.infer<typeof McpServerInfo>;

export const McpServersResponse = z.object({
  summary: z.object({
    total: z.number(),
    enabled: z.number(),
  }),
  servers: z.array(McpServerInfo),
});
export type McpServersResponse = z.infer<typeof McpServersResponse>;

// ── MCP 服务管理（/api/mcp/* — 官方上游接口）──────────────────────────
// 官方 Dashboard 自带的完整管理面（增删改 / 启停 / 测试连接 / 目录浏览 /
// 一键安装），桌面版直接复用，不再走只读的 fork 端点 /api/mcp-servers。
// 这些 schema 对齐 hermes_cli/web_server.py 里的响应形状。

// GET /api/mcp/servers 的单条。transport: "http" | "stdio" | "unknown"。
// env 的值已被后端脱敏（仅用于展示键名/计数，不含真实密钥）。
export const McpServer = z.object({
  name: z.string(),
  transport: z.string(),
  url: z.string().nullable().optional(),
  command: z.string().nullable().optional(),
  args: z.array(z.string()).optional().default([]),
  env: z.record(z.string()).optional().default({}),
  auth: z.string().nullable().optional(),
  enabled: z.boolean(),
  // 启用的工具名列表；null = 全部启用。
  tools: z.array(z.string()).nullable().optional(),
  // 来源标记："plugin" | "config"（Core web_server_mcp._mcp_server_summary）。
  source: z.string().nullable().optional(),
  plugin: z.string().nullable().optional(),
});
export type McpServer = z.infer<typeof McpServer>;

export const McpServersFullResponse = z.object({
  servers: z.array(McpServer),
});
export type McpServersFullResponse = z.infer<typeof McpServersFullResponse>;

// POST /api/mcp/servers/{name}/test — 连接→列工具→断开。
export const McpToolInfo = z.object({
  name: z.string(),
  description: z.string().nullable().optional().transform((v) => v ?? ""),
});
export type McpToolInfo = z.infer<typeof McpToolInfo>;

export const McpTestResult = z.object({
  ok: z.boolean(),
  error: z.string().nullable().optional(),
  tools: z.array(McpToolInfo).optional().default([]),
});
export type McpTestResult = z.infer<typeof McpTestResult>;

// PUT /api/mcp/servers/{name}/enabled
export const McpEnabledResponse = z.object({
  ok: z.boolean(),
  name: z.string().optional(),
  enabled: z.boolean().optional(),
});
export type McpEnabledResponse = z.infer<typeof McpEnabledResponse>;

// ── Analytics (/api/analytics/usage) ──────────────────────────────────

const analyticsNumber = (fallback = 0) =>
  z.number().nullable().optional().transform((value) => (
    typeof value === "number" && Number.isFinite(value) ? value : fallback
  ));

const AnalyticsTotalsRaw = z.object({
  total_input: analyticsNumber(0),
  total_output: analyticsNumber(0),
  total_tokens: z.number().nullable().optional(),
  total_cache_read: analyticsNumber(0),
  total_cache_write: analyticsNumber(0),
  total_reasoning: analyticsNumber(0),
  total_sessions: analyticsNumber(0),
  total_api_calls: analyticsNumber(0),
  avg_tokens_per_session: z.number().nullable().optional(),
}).passthrough();

export const AnalyticsTotals = AnalyticsTotalsRaw.transform((raw) => {
  const total_tokens =
    typeof raw.total_tokens === "number" && Number.isFinite(raw.total_tokens)
      ? raw.total_tokens
      : raw.total_input + raw.total_output;
  const avg_tokens_per_session =
    typeof raw.avg_tokens_per_session === "number" && Number.isFinite(raw.avg_tokens_per_session)
      ? raw.avg_tokens_per_session
      : raw.total_sessions > 0
        ? total_tokens / raw.total_sessions
        : 0;
  return {
    ...raw,
    total_tokens,
    avg_tokens_per_session,
  };
});
export type AnalyticsTotals = z.infer<typeof AnalyticsTotals>;

const ZERO_ANALYTICS_TOTALS: AnalyticsTotals = {
  total_input: 0,
  total_output: 0,
  total_tokens: 0,
  total_cache_read: 0,
  total_cache_write: 0,
  total_reasoning: 0,
  total_sessions: 0,
  total_api_calls: 0,
  avg_tokens_per_session: 0,
};

export const AnalyticsDay = z.object({
  day: z.string(),
  input_tokens: analyticsNumber(0),
  output_tokens: analyticsNumber(0),
  cache_read_tokens: analyticsNumber(0),
  cache_write_tokens: analyticsNumber(0),
  reasoning_tokens: analyticsNumber(0),
  sessions: analyticsNumber(0),
  api_calls: analyticsNumber(0),
}).passthrough();
export type AnalyticsDay = z.infer<typeof AnalyticsDay>;

export const AnalyticsModelBreakdown = z.object({
  model: z.string(),
  provider: z.string().nullable().optional(),
  billing_provider: z.string().nullable().optional(),
  input_tokens: analyticsNumber(0),
  output_tokens: analyticsNumber(0),
  cache_read_tokens: analyticsNumber(0),
  cache_write_tokens: analyticsNumber(0),
  reasoning_tokens: analyticsNumber(0),
  sessions: analyticsNumber(0),
  api_calls: analyticsNumber(0),
}).passthrough().transform(({ billing_provider, provider, ...rest }) => ({
  ...rest,
  provider: provider ?? billing_provider ?? "",
}));
export type AnalyticsModelBreakdown = z.infer<typeof AnalyticsModelBreakdown>;

export const AnalyticsTopSession = z.object({
  session_id: z.string(),
  title: z.string().nullable().optional().transform((value) => value ?? null),
  model: z.string().nullable().optional().transform((value) => value ?? null),
  provider: z.string().nullable().optional(),
  billing_provider: z.string().nullable().optional(),
  started_at: z.number(),
  ended_at: z.number().nullable().optional().transform((value) => value ?? null),
  input_tokens: analyticsNumber(0),
  output_tokens: analyticsNumber(0),
  cache_read_tokens: analyticsNumber(0),
  cache_write_tokens: analyticsNumber(0),
  reasoning_tokens: analyticsNumber(0),
  api_calls: analyticsNumber(0),
}).passthrough().transform(({ billing_provider, provider, ...rest }) => ({
  ...rest,
  provider: provider ?? billing_provider ?? "",
}));
export type AnalyticsTopSession = z.infer<typeof AnalyticsTopSession>;

const AnalyticsSkills = z.object({
  summary: z.object({
    total_skill_loads: analyticsNumber(0),
    total_skill_edits: analyticsNumber(0),
    total_skill_actions: analyticsNumber(0),
    distinct_skills_used: analyticsNumber(0),
  }).passthrough(),
  top_skills: z.array(z.object({
    skill: z.string(),
    view_count: analyticsNumber(0),
    manage_count: analyticsNumber(0),
    total_count: analyticsNumber(0),
    percentage: analyticsNumber(0),
    last_used_at: z.number().nullable().optional().transform((value) => value ?? null),
  }).passthrough()),
}).passthrough();

const EMPTY_ANALYTICS_SKILLS: z.infer<typeof AnalyticsSkills> = {
  summary: {
    total_skill_loads: 0,
    total_skill_edits: 0,
    total_skill_actions: 0,
    distinct_skills_used: 0,
  },
  top_skills: [],
};

export const AnalyticsResponse = z.object({
  daily: z.array(AnalyticsDay),
  by_model: z.array(AnalyticsModelBreakdown),
  top_sessions: z.array(AnalyticsTopSession).optional().default([]),
  totals: AnalyticsTotals,
  comparison: z.object({
    previous_totals: AnalyticsTotals.optional().default(ZERO_ANALYTICS_TOTALS),
  }).passthrough().optional().default({ previous_totals: ZERO_ANALYTICS_TOTALS }),
  period_days: z.number(),
  skills: AnalyticsSkills.optional().default(EMPTY_ANALYTICS_SKILLS),
}).passthrough();
export type AnalyticsResponse = z.infer<typeof AnalyticsResponse>;

// ── Cron (/api/cron/jobs) ─────────────────────────────────────────────

export const CronSchedule = z.union([
  z.string(),
  z.object({
    kind: z.string().optional(),
    expr: z.string().optional(),
    display: z.string().optional(),
    value: z.string().optional(),
  }).passthrough(),
]).nullable().optional();
export type CronSchedule = z.infer<typeof CronSchedule>;

const CronJobExecution = z.object({
  id: z.string(),
  status: z.string(),
  error: z.string().nullish(),
  delivery_outcome: z.string().nullish(),
}).passthrough();

export const CronJob = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  schedule: CronSchedule,
  schedule_display: z.string().nullable().optional(),
  prompt: z.string().nullable().optional(),
  script: z.string().nullable().optional(),
  deliver: z.string().nullable().optional(),
  context_from: z.array(z.string()).nullable().optional(),
  monitor_url: z.string().nullable().optional(),
  monitor_script: z.string().nullable().optional(),
  no_agent: z.boolean().optional(),
  enabled: z.boolean().default(true),
  state: z.string().nullable().optional(),
  last_run: z.number().nullable().optional(),
  next_run: z.number().nullable().optional(),
  last_run_at: z.string().nullable().optional(),
  next_run_at: z.string().nullable().optional(),
  last_status: z.string().nullable().optional(),
  last_error: z.string().nullable().optional(),
  paused_at: z.string().nullable().optional(),
  paused_reason: z.string().nullable().optional(),
  latest_execution: CronJobExecution.nullish(),
  live_execution: CronJobExecution.nullish(),
  created_at: z.string().nullable().optional(),
  profile: z.string().nullable().optional(),
  profile_name: z.string().nullable().optional(),
  hermes_home: z.string().nullable().optional(),
  is_default_profile: z.boolean().optional(),
}).passthrough();
export type CronJob = z.infer<typeof CronJob>;

export const CronJobsResponse = z.array(CronJob);
export type CronJobsResponse = z.infer<typeof CronJobsResponse>;

// POST /api/cron/jobs/{job_id}/cancel acknowledges a request, not a new job state.
export const CronCancelResponse = z.object({
  job_id: z.string(),
  cancelled: z.boolean(),
  success: z.boolean().optional(),
  execution_id: z.string().nullish(),
  status: z.string().nullish(),
  pid: z.number().int().nullish(),
  detail: z.string().optional(),
}).passthrough();
export type CronCancelResponse = z.infer<typeof CronCancelResponse>;

export const CronDeliveryTargetsResponse = z.object({
  targets: z.array(z.object({
    id: z.string().min(1),
    name: z.string(),
    home_target_set: z.boolean(),
    home_env_var: z.string().nullish(),
  }).passthrough()),
});
export type CronDeliveryTargetsResponse = z.infer<typeof CronDeliveryTargetsResponse>;

// Core merges sessions, output previews and ledger-only rows. Output rows have
// neither a session to open nor a filename, and their preview can be null.
export const CronCoreRun = SessionSummary.pick({
  id: true, started_at: true, end_reason: true, last_active: true, is_active: true, profile: true,
}).extend({
  source: z.enum(["cron", "cron_output"]),
  model: z.string().nullish(),
  title: z.string().nullish(),
  preview: z.string().nullish(),
  ended_at: z.number().nullish(),
  scheduler_owned: z.boolean().optional(),
  cron_job_id: z.string().nullish(),
  cron_execution_id: z.string().nullish(),
  execution_outcome: z.object({
    status: z.string(),
    delivery_outcome: z.string().nullish(),
  }).nullish(),
}).transform(run => ({ ...run, summary: run.preview?.trim() || run.title?.trim() || "" }));
export type CronCoreRun = z.infer<typeof CronCoreRun>;

export const CronCoreRunsResponse = z.object({
  runs: z.array(CronCoreRun),
  limit: z.number().int().positive(),
});
export type CronCoreRunsResponse = z.infer<typeof CronCoreRunsResponse>;

// Legacy desktop disk reader. Keep its wire format and status set strict.
export const CronRunStatus = z.enum(["success", "error", "blocked", "silent", "unknown"]);
export type CronRunStatus = z.infer<typeof CronRunStatus>;

const CronDiskRun = z.object({
  job_id: z.string(),
  profile: z.string(),
  filename: z.string(),
  started_at: z.string(),
  status: CronRunStatus,
  summary: z.string(),
  size_bytes: z.number(),
}).passthrough();
export const CronRun = z.union([CronDiskRun, CronCoreRun]);
export type CronRun = z.infer<typeof CronRun>;

export const CronRunsResponse = z.object({
  job_id: z.string(),
  profile: z.string(),
  runs: z.array(CronDiskRun),
}).passthrough();
export type CronRunsResponse = z.infer<typeof CronRunsResponse>;

export const CronRunDetail = CronDiskRun.extend({
  content: z.string(),
  truncated: z.boolean(),
}).passthrough();
export type CronRunDetail = z.infer<typeof CronRunDetail>;

// ── Logs (/api/logs) ──────────────────────────────────────────────────

export const LogsResponse = z.object({
  file: z.string(),
  lines: z.array(z.string()),
});
export type LogsResponse = z.infer<typeof LogsResponse>;

// ── OAuth Providers (/api/providers/oauth) ────────────────────────────

export const OAuthProviderStatus = z.object({
  logged_in: z.boolean(),
  source: z.string().nullable().optional(),
  source_label: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  account_email: z.string().nullable().optional(),
  token_preview: z.string().nullable().optional(),
  expires_at: z.union([z.string(), z.number()]).nullable().optional(),
  refresh_token_expires_at: z.union([z.string(), z.number()]).nullable().optional(),
  expired: z.boolean().optional(),
  has_refresh_token: z.boolean().optional(),
  last_refresh: z.string().nullable().optional(),
  error: z.string().optional(),
  inherited: z.boolean().optional(),
  inherited_from_default: z.boolean().optional(),
  free_tier: z.boolean().optional(),
  account_tier: z.string().nullable().optional(),
  accounts: z.array(z.record(z.string(), z.unknown())).optional(),
}).passthrough();
export type OAuthProviderStatus = z.infer<typeof OAuthProviderStatus>;

export const OAuthProviderLink = z.object({
  label: z.string(),
  url: z.string(),
}).passthrough();
export type OAuthProviderLink = z.infer<typeof OAuthProviderLink>;

export const OAuthProvider = z.object({
  id: z.string(),
  name: z.string(),
  flow: z.union([z.enum(["pkce", "device_code", "external", "loopback"]), z.string()]).optional(),
  cli_command: z.string().optional(),
  docs_url: z.string().optional(),
  subtitle: z.string().nullable().optional(),
  plan_notice: z.string().nullable().optional(),
  links: z.array(OAuthProviderLink).optional(),
  disconnectable: z.boolean().optional(),
  disconnect_hint: z.string().nullable().optional(),
  disconnect_command: z.string().nullable().optional(),
  split_sign_out: z.boolean().optional(),
  connections_url: z.string().nullable().optional(),
  connections_label: z.string().nullable().optional(),
  sign_out_label: z.string().nullable().optional(),
  sign_out_confirm: z.string().nullable().optional(),
  disconnect_label: z.string().nullable().optional(),
  disconnect_confirm: z.string().nullable().optional(),
  completion: z.string().nullable().optional(),
  route_slugs: z.array(z.string()).optional(),
  status: OAuthProviderStatus,
}).passthrough();
export const OAuthProviderInfoSchema = OAuthProvider;
export type OAuthProvider = z.infer<typeof OAuthProvider>;

export const OAuthProvidersResponse = z.object({
  providers: z.array(OAuthProvider),
});
export type OAuthProvidersResponse = z.infer<typeof OAuthProvidersResponse>;

const OAuthStartResponsePkce = z.object({
  session_id: z.string(),
  flow: z.literal("pkce"),
  auth_url: z.string(),
  expires_in: z.number(),
  poll_interval: z.number().optional(),
});

const OAuthStartResponseDeviceCode = z.object({
  session_id: z.string(),
  flow: z.literal("device_code"),
  user_code: z.string(),
  verification_url: z.string(),
  expires_in: z.number(),
  poll_interval: z.number(),
});

const OAuthStartResponseLoopback = z.object({
  session_id: z.string(),
  flow: z.literal("loopback"),
  auth_url: z.string(),
  expires_in: z.number(),
  poll_interval: z.number().optional(),
});

export const OAuthStartResponse = z.discriminatedUnion("flow", [
  OAuthStartResponsePkce,
  OAuthStartResponseDeviceCode,
  OAuthStartResponseLoopback,
]);
export type OAuthStartResponse = z.infer<typeof OAuthStartResponse>;

export const OAuthSubmitResponse = z.object({
  ok: z.boolean(),
  status: z.enum(["approved", "error", "denied", "expired", "cancelled", "pending"]),
  message: z.string().nullable().optional(),
  account_email: z.string().nullable().optional(),
});
export type OAuthSubmitResponse = z.infer<typeof OAuthSubmitResponse>;

export const OAuthPollResponse = z.object({
  session_id: z.string(),
  status: z.enum(["pending", "approved", "denied", "expired", "error", "cancelled"]),
  error_message: z.string().nullable().optional(),
  expires_at: z.number().nullable().optional(),
  account_email: z.string().nullable().optional(),
});
export type OAuthPollResponse = z.infer<typeof OAuthPollResponse>;

export const OAuthDisconnectResponse = z.object({
  ok: z.boolean(),
  provider: z.string(),
  mode: z.string().nullable().optional(),
  revoked: z.boolean().optional(),
  revoke_error: z.string().nullable().optional(),
  connections_url: z.string().nullable().optional(),
  removed_subs: z.array(z.string()).optional(),
  message: z.string().nullable().optional(),
}).passthrough();
export type OAuthDisconnectResponse = z.infer<typeof OAuthDisconnectResponse>;

// ── Dashboard (/api/dashboard/themes) ─────────────────────────────────

export const DashboardTheme = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string().optional(),
});
export type DashboardTheme = z.infer<typeof DashboardTheme>;

export const DashboardThemesResponse = z.object({
  themes: z.array(DashboardTheme),
  active: z.string(),
});
export type DashboardThemesResponse = z.infer<typeof DashboardThemesResponse>;

// ── Profile management (/api/profiles, /api/profiles/active) ──────────
// Mix of upstream main endpoints (list/create/delete/rename/SOUL) and
// our [CN-fork] P-008 (active getter/setter). Note: switching active
// profile only writes the sticky default file — the running dashboard
// process stays bound to the profile it started with. Clients must
// prompt the user to restart hermes for the switch to take effect.

// 新增字段（gateway_running / description / distribution_* / has_alias）对齐
// 上游 `_profile_to_dict`。全部 .optional().default(...)：旧 runtime（只发
// 老字段）不会因缺字段被 Zod 拒掉，新字段自动取兜底值。
export const ProfileSummary = z.object({
  name: z.string(),
  path: z.string(),
  is_default: z.boolean(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  has_env: z.boolean(),
  skill_count: z.number(),
  gateway_running: z.boolean().optional().default(false),
  description: z.string().optional().default(""),
  description_auto: z.boolean().optional().default(false),
  distribution_name: z.string().nullable().optional().default(null),
  distribution_version: z.string().nullable().optional().default(null),
  distribution_source: z.string().nullable().optional().default(null),
  has_alias: z.boolean().optional().default(false),
});
export type ProfileSummary = z.infer<typeof ProfileSummary>;

export const ProfilesListResponse = z.object({
  profiles: z.array(ProfileSummary),
});
export type ProfilesListResponse = z.infer<typeof ProfilesListResponse>;

// 当前上游 GET /api/profiles/active 返回 {active, current}（active=sticky 默认，
// current=运行中 dashboard 实际绑定的档案）；更早的 CN-fork P-008 只返回 {name}。
// 这里做容错归一化，对两种 runtime 都不炸：active := active ?? name ?? "default"，
// current := current ?? active。桌面端切换会自动重启 dashboard，故 active==current；
// web/attached 模式下二者可能不同（sticky 已改但进程还绑旧档案）。
export const ActiveProfileResponse = z
  .object({
    active: z.string().optional(),
    current: z.string().optional(),
    name: z.string().optional(),
  })
  .transform((r) => {
    const active = r.active ?? r.name ?? "default";
    const current = r.current ?? active;
    return { active, current };
  });
export type ActiveProfileResponse = z.infer<typeof ActiveProfileResponse>;

// SOUL.md（按档案存储的首要身份）— GET /api/profiles/{name}/soul
// content 为档案下 SOUL.md 的原文；exists=false 表示尚未创建（content 为空）。
export const ProfileSoulResponse = z.object({
  content: z.string(),
  exists: z.boolean(),
});
export type ProfileSoulResponse = z.infer<typeof ProfileSoulResponse>;

// 创建 MCP server 的请求体（POST /api/mcp/servers，也复用于 profile builder 的
// ProfileCreateRequest.mcp_servers）。url（HTTP/SSE）或 command+args（stdio）二选一。
// env（stdio 的 KEY=VALUE，含 API key 等）、auth（"oauth" 等）由 MCP 管理页填写；
// 早期 profile 向导不发这两个字段，故均为 optional、向后兼容。
export const McpServerCreate = z.object({
  name: z.string(),
  url: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  auth: z.string().optional(),
});
export type McpServerCreate = z.infer<typeof McpServerCreate>;

// POST /api/profiles（ProfileCreate）。clone_from_default 是更早 fork 的布尔；
// 新增 clone_from（按名指定克隆源）、clone_all（连 memories/sessions 一并复制）、
// no_skills（不预置 bundled 技能）、description/provider/model（创建即设）。
// profile builder 追加：mcp_servers（写入 config）、keep_skills（REPLACE 语义——
// 列出要*保留*的技能，其余禁用）、hub_skills（后台 install 的 hub 技能 identifier）。
export const ProfileCreateRequest = z.object({
  name: z.string(),
  clone_from_default: z.boolean().optional(),
  clone_from: z.string().optional(),
  clone_all: z.boolean().optional(),
  no_skills: z.boolean().optional(),
  description: z.string().optional(),
  soul: z.string().optional(),
  mirror_credentials: z.boolean().optional(),
  share_auth: z.boolean().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  mcp_servers: z.array(McpServerCreate).optional(),
  keep_skills: z.array(z.string()).optional(),
  hub_skills: z.array(z.string()).optional(),
});
export type ProfileCreateRequest = z.infer<typeof ProfileCreateRequest>;

// POST /api/profiles 的响应。hub_skills 会在后台 spawn `hermes skills install`，
// pid=null 表示 spawn 失败。其余 *_set/*_written/*_disabled 是 best-effort 计数。
export const ProfileHubInstall = z.object({
  identifier: z.string(),
  pid: z.number().nullable(),
});
export type ProfileHubInstall = z.infer<typeof ProfileHubInstall>;

export const ProfileCreateResponse = z.object({
  ok: z.boolean(),
  name: z.string().optional(),
  path: z.string().optional(),
  model_set: z.boolean().optional(),
  mcp_written: z.number().optional(),
  skills_disabled: z.number().optional(),
  hub_installs: z.array(ProfileHubInstall).optional().default([]),
});
export type ProfileCreateResponse = z.infer<typeof ProfileCreateResponse>;

export const ProfileRenameRequest = z.object({
  new_name: z.string(),
});
export type ProfileRenameRequest = z.infer<typeof ProfileRenameRequest>;

export const ActiveProfileSetRequest = z.object({
  name: z.string(),
});
export type ActiveProfileSetRequest = z.infer<typeof ActiveProfileSetRequest>;

// PUT /api/profiles/{name}/model — 设档案主模型（model.default + model.provider）。
// 名字在 path 里，对任意档案生效，无需切换 dashboard。
export const ProfileModelUpdateRequest = z.object({
  provider: z.string(),
  model: z.string(),
});
export type ProfileModelUpdateRequest = z.infer<typeof ProfileModelUpdateRequest>;

export const ProfileModelUpdateResponse = z.object({
  ok: z.boolean(),
  provider: z.string(),
  model: z.string(),
});
export type ProfileModelUpdateResponse = z.infer<typeof ProfileModelUpdateResponse>;

// PUT /api/profiles/{name}/description — 用户手写描述（写非空即标记 description_auto:false，
// 自动扫描不会再覆盖）。空串清空。
export const ProfileDescriptionUpdateRequest = z.object({
  description: z.string(),
});
export type ProfileDescriptionUpdateRequest = z.infer<
  typeof ProfileDescriptionUpdateRequest
>;

export const ProfileDescriptionUpdateResponse = z.object({
  ok: z.boolean(),
  description: z.string(),
  description_auto: z.boolean(),
});
export type ProfileDescriptionUpdateResponse = z.infer<
  typeof ProfileDescriptionUpdateResponse
>;

// POST /api/profiles/{name}/describe-auto — 用辅助 LLM 自动生成描述。生成失败
// 不抛 HTTP 错误，而是 ok:false + reason，让 UI 内联提示后让用户改配置重试。
export const ProfileDescribeAutoRequest = z.object({
  overwrite: z.boolean(),
});
export type ProfileDescribeAutoRequest = z.infer<typeof ProfileDescribeAutoRequest>;

export const ProfileDescribeAutoResponse = z.object({
  ok: z.boolean(),
  reason: z.string().optional().default(""),
  description: z.string().nullable(),
  description_auto: z.boolean(),
});
export type ProfileDescribeAutoResponse = z.infer<typeof ProfileDescribeAutoResponse>;

// GET /api/profiles/{name}/setup-command — 拿到「在终端配置此档案」的 shell 命令。
export const ProfileSetupCommandResponse = z.object({
  command: z.string(),
});
export type ProfileSetupCommandResponse = z.infer<typeof ProfileSetupCommandResponse>;

// ── TUI Gateway JSON-RPC (/api/ws) ────────────────────────────────────

export const SessionCreateResult = z.object({
  session_id: z.string(),
  stored_session_id: z.string().nullable().optional(),
  message_count: z.number().optional(),
  route: RouteView.nullish().transform((value) => value ?? undefined),
  info: SessionInfo.optional(),
}).passthrough();
export type SessionCreateResult = z.infer<typeof SessionCreateResult>;

export const SessionResumeResult = z.object({
  session_id: z.string(),
  resumed: z.string().optional(),
  message_count: z.number().optional(),
  last_sequence: z.number().optional(),
  yolo: z.boolean().optional(),
  route: RouteView.nullish().transform((value) => value ?? undefined),
  info: SessionInfo.optional(),
}).passthrough();
export type SessionResumeResult = z.infer<typeof SessionResumeResult>;

export const SessionTitleResult = z.object({
  title: z.string().optional(),
  session_key: z.string().optional(),
}).passthrough();
export type SessionTitleResult = z.infer<typeof SessionTitleResult>;

export const CanonicalPromptAttachment = z.object({
  path: z.string(),
  mime: z.string(),
});
export type CanonicalPromptAttachment = z.infer<typeof CanonicalPromptAttachment>;

export const PromptSubmitParams = z.object({
  queued: z.boolean().optional(),
  client_message_id: z.string().optional(),
  submission_id: z.string().optional(),
  input_id: z.string().optional(),
  session_id: z.string(),
  text: z.string(),
  images: z.array(z.string()).optional(),
  attachments: z.array(CanonicalPromptAttachment).optional(),
  profile: z.string().optional(),
  expected_route: z.string().optional(),
});
export type PromptSubmitParams = z.infer<typeof PromptSubmitParams>;

export const SlashCompletionItem = z.object({
  text: z.string(),
  display: z.string().optional(),
  meta: z.string().optional(),
}).passthrough();
export type SlashCompletionItem = z.infer<typeof SlashCompletionItem>;

export const SlashCompletionResult = z.object({
  items: z.array(SlashCompletionItem).default([]),
  replace_from: z.number().optional(),
}).passthrough();
export type SlashCompletionResult = z.infer<typeof SlashCompletionResult>;

export const CommandDispatchResult = z.object({
  type: z.string().optional(),
  message: z.string().optional(),
  name: z.string().optional(),
  output: z.string().optional(),
  target: z.string().optional(),
}).passthrough();
export type CommandDispatchResult = z.infer<typeof CommandDispatchResult>;

export const SessionUsageResult = z.object({
  model: z.string().optional(),
  provider: NullishString,
  route: RouteView.nullish().transform((value) => value ?? undefined),
  input: z.number().optional(),
  output: z.number().optional(),
  cache_read: z.number().optional(),
  cache_write: z.number().optional(),
  reasoning: z.number().optional(),
  prompt: z.number().optional(),
  completion: z.number().optional(),
  total: z.number().optional(),
  calls: z.number().optional(),
  context_used: z.number().optional(),
  context_max: z.number().optional(),
  context_percent: z.number().optional(),
  compressions: z.number().optional(),
  cost_usd: z.number().optional(),
  cost_status: z.string().optional(),
  avg_tps: NullishNumber,
  avg_latency_s: NullishNumber,
  cache_hit_pct: NullishNumber,
}).passthrough();
export type SessionUsageResult = z.infer<typeof SessionUsageResult>;

// Manual context compaction — mirrors the backend `session.compress` RPC
// (tui_gateway/server.py). `focus_topic` lets the user steer which thread to
// keep; the backend refuses (error 4009) while a turn is running.
export const SessionCompressParams = z.object({
  session_id: z.string(),
  focus_topic: z.string().optional(),
});
export type SessionCompressParams = z.infer<typeof SessionCompressParams>;

export const SessionCompressResult = z.object({
  status: z.string().optional(),
  removed: z.number().optional(),
  before_messages: z.number().optional(),
  after_messages: z.number().optional(),
  before_tokens: z.number().optional(),
  after_tokens: z.number().optional(),
  // Core currently returns a structured manual-compression summary object
  // ({ noop, headline, token_line, note }); older runtimes returned a string.
  // The desktop UI derives its Chinese notice from the numeric before/after
  // fields, so accept either shape instead of rejecting otherwise-successful
  // /compress RPC results as "unrecognized".
  summary: z.unknown().optional(),
  usage: SessionUsageResult.optional(),
}).passthrough();
export type SessionCompressResult = z.infer<typeof SessionCompressResult>;

export const GatewayModelCapabilities = z.object({
  fast: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  supports_tools: z.boolean().optional(),
  supports_vision: z.boolean().optional(),
  supports_pdf: z.boolean().optional(),
  supports_audio: z.boolean().optional(),
  supports_video: z.boolean().optional(),
  supports_reasoning: z.boolean().optional(),
  supports_reasoning_control: z.boolean().optional(),
  open_weights: z.boolean().optional(),
  context_window: z.number().int().nonnegative().optional(),
  max_output_tokens: z.number().int().nonnegative().optional(),
  model_family: z.string().optional(),
}).passthrough();
export type GatewayModelCapabilities = z.infer<typeof GatewayModelCapabilities>;

export const GatewayModelProvider = z.object({
  slug: z.string(),
  name: z.string().optional(),
  models: z.array(z.string()).optional(),
  total_models: z.number().optional(),
  is_current: z.boolean().optional(),
  is_user_defined: z.boolean().optional(),
  source: z.string().optional(),
  auth_type: z.string().nullable().optional(),
  auth_kind: z.string().nullable().optional(),
  catalog_freshness: z.string().nullable().optional(),
  catalog_state: z.string().nullable().optional(),
  free_tier: z.boolean().optional(),
  free_tier_pending: z.boolean().optional(),
  pricing_pending: z.boolean().optional(),
  unavailable_models: z.array(z.string()).optional(),
  limit: z.record(z.string(), z.unknown()).nullable().optional(),
  usage: z.record(z.string(), z.unknown()).nullable().optional(),
  plan_usage: z.record(z.string(), z.unknown()).nullable().optional(),
  warning: z.string().optional(),
  route_conflict: z.boolean().optional(),
  capabilities: z.record(z.string(), GatewayModelCapabilities).optional(),
}).passthrough();
export type GatewayModelProvider = z.infer<typeof GatewayModelProvider>;

export const ModelOptionsResult = z.object({
  providers: z.array(GatewayModelProvider),
  model: z.string().optional(),
  provider: z.string().optional(),
}).passthrough();
export type ModelOptionsResult = z.infer<typeof ModelOptionsResult>;

export const ProviderProbeResult = z.object({
  ok: z.boolean(),
  latency_ms: z.number(),
  model_count: z.number(),
  sample_models: z.array(z.string()),
  status_code: z.number().nullable(),
  error: z.string().nullable(),
  error_kind: z.enum(["auth", "timeout", "http", "network", "unknown"]).nullable(),
}).passthrough();
export type ProviderProbeResult = z.infer<typeof ProviderProbeResult>;

// Result of the `provider.models` gateway RPC: the full model-id list for a
// provider, fetched on the backend (no external-request SSRF guard there), so a
// self-hosted provider on a LAN IP is reachable. Sibling to ProviderProbeResult
// — that samples 5 for a connectivity check, this returns the complete list.
export const ProviderModelsListResult = z.object({
  ok: z.boolean(),
  models: z.array(z.string()).default([]),
  model_count: z.number().default(0),
  status_code: z.number().nullable().default(null),
  error: z.string().nullable().default(null),
  error_kind: z.enum(["auth", "timeout", "http", "network", "protocol", "unknown"]).nullable().default(null),
}).passthrough();
export type ProviderModelsListResult = z.infer<typeof ProviderModelsListResult>;

export const ConfigSetResult = z.object({
  key: z.string().optional(),
  value: z.string().optional(),
  status: z.string().optional(),
  model: NullishString,
  provider: NullishString,
  route: RouteView.nullish().transform((value) => value ?? undefined),
  revision: NullishNumber,
  execution_generation: NullishNumber,
  warning: z.string().optional(),
  confirm_required: z.boolean().optional(),
  confirm_message: z.string().optional(),
  confirm: z.string().optional(),
  /** Session was busy: Core stashed the pick and applies it at the next turn start. */
  deferred: z.boolean().optional(),
  scope: z.string().optional(),
}).passthrough();
export type ConfigSetResult = z.infer<typeof ConfigSetResult>;

export const ImageAttachResult = z.object({
  attached: z.boolean().optional(),
  path: z.string().optional(),
  count: z.number().optional(),
  text: z.string().optional(),
  remainder: z.string().optional(),
  name: z.string().optional(),
  mime: z.string().optional(),
  mime_type: z.string().optional(),
}).passthrough();
export type ImageAttachResult = z.infer<typeof ImageAttachResult>;

export const AttachmentUploadResult = z.object({
  ok: z.boolean().optional(),
  filename: z.string().optional(),
  path: z.string(),
  size: z.number(),
  mime_type: z.string().optional(),
  staged_upload: z.record(z.string(), z.unknown()).optional(),
}).passthrough().transform((entry) => ({
  ...entry,
  filename:
    entry.filename?.trim() ||
    entry.path.split(/[\\/]/).filter(Boolean).at(-1) ||
    "attachment",
}));
export type AttachmentUploadResult = z.infer<typeof AttachmentUploadResult>;

export const FileAttachResult = z.object({
  attached: z.boolean().optional(),
  name: z.string().optional(),
  path: z.string().optional(),
  ref_path: z.string().optional(),
  ref_text: z.string().optional(),
  uploaded: z.boolean().optional(),
}).passthrough();
export type FileAttachResult = z.infer<typeof FileAttachResult>;

// `/api/fs/list` entry. Upstream's handler returns `isDirectory`; the fork's
// original P-004 handler returned `is_dir`. Accept either off the wire and
// normalize to a single canonical `is_dir` so every consumer (and the inferred
// type) stays stable regardless of which Core shape answers.
export const FsEntry = z.object({
  name: z.string(),
  path: z.string(),
  is_dir: z.boolean().optional(),
  isDirectory: z.boolean().optional(),
}).transform((e) => ({
  name: e.name,
  path: e.path,
  is_dir: e.is_dir ?? e.isDirectory ?? false,
}));
export type FsEntry = z.infer<typeof FsEntry>;

// `path` / `parent` / `home` are fork-only extras (gone after an upstream sync),
// so they're optional; `error` is upstream's HTTP-200 soft error (EACCES/ENOENT/…).
export const FsListResponse = z.object({
  path: z.string().optional(),
  parent: z.string().nullable().optional(),
  home: z.string().optional(),
  error: z.string().optional(),
  entries: z.array(FsEntry).default([]),
}).passthrough();
export type FsListResponse = z.infer<typeof FsListResponse>;

export const InputDetectDropResult = z.object({
  matched: z.boolean(),
  is_image: z.boolean().optional(),
  path: z.string().optional(),
  name: z.string().optional(),
  count: z.number().optional(),
  text: z.string().optional(),
}).passthrough();
export type InputDetectDropResult = z.infer<typeof InputDetectDropResult>;

export const ApprovalRespondParams = z.object({
  session_id: z.string(),
  request_id: z.string(),
  choice: z.enum(["once", "deny", "approve"]).transform(choice => choice === "approve" ? "once" : choice),
});
export type ApprovalRespondParams = z.input<typeof ApprovalRespondParams>;

// ── Security approval enhancements & per-session YOLO (Core PR #304 / P-187) ──

export const ApprovalFileDiff = z.object({
  path: z.string(),
  diff: z.string(),
  partial: z.boolean().optional().default(false),
}).passthrough();
export type ApprovalFileDiff = z.infer<typeof ApprovalFileDiff>;

export const ApprovalBoundaryMounts = z.object({
  scope: z.enum(["host", "device", "listed", "unknown"]),
  source: z.enum(["verified", "configured", "unknown"]),
  paths: z.array(z.string()).nullable().optional().transform((v) => v ?? []),
  host_access: z.boolean().nullable().optional().transform((v) => v ?? false),
  more_count: z.number().int().nonnegative().nullable().optional(),
}).passthrough();
export type ApprovalBoundaryMounts = z.infer<typeof ApprovalBoundaryMounts>;

export const ApprovalBoundaryNetwork = z.object({
  policy: z.enum(["unrestricted", "on", "off", "unknown"]),
  source: z.enum(["verified", "configured", "unknown"]),
}).passthrough();
export type ApprovalBoundaryNetwork = z.infer<typeof ApprovalBoundaryNetwork>;

export const ApprovalBoundary = z.object({
  host: z.enum(["tool_host", "device"]),
  availability: z.enum(["verified", "configured", "unavailable", "unknown"]),
  mounts: ApprovalBoundaryMounts,
  network: ApprovalBoundaryNetwork,
}).passthrough();
export type ApprovalBoundary = z.infer<typeof ApprovalBoundary>;

export const ApprovalRuleProposal = z.object({
  kind: z.literal("command_patterns"),
  scope: z.literal("profile"),
  pattern_keys: z.array(z.string()),
}).passthrough();
export type ApprovalRuleProposal = z.infer<typeof ApprovalRuleProposal>;

export const ApprovalSaveRuleStatus = z.enum([
  "saved",
  "already_covered",
  "already_saved",
  "pending",
  "unknown",
  "not_allowed",
  "profile_gone",
  "not_saved",
]);
export type ApprovalSaveRuleStatus = z.infer<typeof ApprovalSaveRuleStatus>;

export const ApprovalSaveRuleResult = z.object({
  status: ApprovalSaveRuleStatus,
  pattern_keys: z.array(z.string()).nullable().optional(),
}).passthrough();
export type ApprovalSaveRuleResult = z.infer<typeof ApprovalSaveRuleResult>;

export const SessionYoloConfigResult = z.object({
  key: z.literal("yolo"),
  value: z.enum(["1", "0"]),
  scope: z.string().optional().default("session"),
}).passthrough();
export type SessionYoloConfigResult = z.infer<typeof SessionYoloConfigResult>;

export const SessionRetryNowResult = z.object({
  ok: z.boolean(),
  woke: z.boolean(),
}).passthrough();
export type SessionRetryNowResult = z.infer<typeof SessionRetryNowResult>;

export const GatewayMessageUsage = z
  .object({
    model: z.string().optional(),
    input: z.number().optional(),
    output: z.number().optional(),
    prompt: z.number().optional(),
    completion: z.number().optional(),
    total: z.number().optional(),
    cache_read: z.number().optional(),
    cache_write: z.number().optional(),
    reasoning: z.number().optional(),
    calls: z.number().optional(),
    context_used: z.number().optional(),
    context_max: z.number().optional(),
    context_percent: z.number().optional(),
    // Backend `_get_usage` reports this on every usage payload; declaring it
    // lets the live message-stream count match the polled session.usage one.
    compressions: z.number().optional(),
    cost_usd: z.number().nullable().optional(),
    cost_status: z.string().optional(),
    finish_reason: z.string().optional(),
    avg_tps: NullishNumber,
    avg_latency_s: NullishNumber,
    cache_hit_pct: NullishNumber,
  })
  .passthrough();

export type GatewayMessageUsageT = z.infer<typeof GatewayMessageUsage>;

const GatewayTextPayload = z.object({
  text: z.string().optional(),
  rendered: z.string().optional(),
}).passthrough();

export const GatewayKnownEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("gateway.ready"),
    session_id: z.string().optional(),
    payload: z.object({ skin: z.unknown().optional() }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("session.info"),
    session_id: z.string(),
    payload: z.object({
      model: NullishString,
      provider: NullishString,
      route: RouteView.nullish(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("session.updated"),
    session_id: z.string(),
    payload: z.object({
      operation: z.string().optional(),
      status: z.string().optional(),
      reason: z.string().optional(),
      model: NullishString,
      provider: NullishString,
      target_model: NullishString,
      committed_model: NullishString,
      committed_provider: NullishString,
      route: RouteView.nullish(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("message.start"),
    session_id: z.string(),
    payload: z.unknown().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("message.delta"),
    session_id: z.string(),
    payload: GatewayTextPayload.optional(),
  }).passthrough(),
  z.object({
    type: z.literal("message.complete"),
    session_id: z.string(),
    payload: z.object({
      text: z.string().optional(),
      rendered: z.string().optional(),
      reasoning: z.string().optional(),
      usage: GatewayMessageUsage.optional(),
      executed_route: ExecutedRoute.nullish(),
      fallback_from: FallbackFrom.nullish(),
      status: z.string().optional(),
      warning: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("thinking.delta"),
    session_id: z.string(),
    payload: GatewayTextPayload.optional(),
  }).passthrough(),
  z.object({
    type: z.literal("reasoning.delta"),
    session_id: z.string(),
    payload: GatewayTextPayload.optional(),
  }).passthrough(),
  z.object({
    type: z.literal("reasoning.available"),
    session_id: z.string(),
    payload: GatewayTextPayload.optional(),
  }).passthrough(),
  z.object({
    type: z.literal("status.update"),
    session_id: z.string().optional(),
    payload: z.object({
      kind: z.string().optional(),
      text: z.string().optional(),
      attempt: z.number().optional(),
      max_attempts: z.number().optional(),
      retry_in_s: z.number().optional(),
      delay_seconds: z.number().optional(),
      retry_after: z.number().optional(),
      retry_at_ms: z.number().optional(),
      can_retry_now: z.boolean().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("turn.phase"),
    session_id: z.string().optional(),
    payload: z.object({
      phase: z.string(),
      text: z.string().optional(),
      at: z.number().optional(),
      attempt: z.number().optional(),
      max_attempts: z.number().optional(),
      retry_in_s: z.number().optional(),
      delay_seconds: z.number().optional(),
      retry_after: z.number().optional(),
      retry_at_ms: z.number().optional(),
      can_retry_now: z.boolean().optional(),
      reason: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("tool.start"),
    session_id: z.string(),
    payload: z.object({
      tool_id: z.string().optional(),
      name: z.string(),
      context: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // Core 从不发 "tool.progress"（新旧 runtime 均如此）；真实事件是
  // "tool.generating"——模型正在流式生成工具调用参数（先于 tool.start），
  // payload 仅带 {name}。
  z.object({
    type: z.literal("tool.generating"),
    session_id: z.string(),
    payload: z.object({
      name: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("tool.complete"),
    session_id: z.string(),
    payload: z.object({
      tool_id: z.string().optional(),
      name: z.string().optional(),
      summary: z.string().optional(),
      error: z.union([z.string(), z.boolean()]).optional(),
      is_error: z.boolean().optional(),
      result: z.unknown().optional(),
      duration_s: z.number().nullish(),
      inline_diff: z.string().nullish(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("approval.request"),
    session_id: z.string(),
    payload: z.object({
      request_id: z.string().optional(),
      command: z.string().optional(),
      description: z.string().optional(),
      reason: z.string().optional(),
      file_diff: ApprovalFileDiff.nullish(),
      runs_on: z.string().nullish(),
      boundary: ApprovalBoundary.nullish(),
      why: z.string().nullish(),
      rule_proposal: ApprovalRuleProposal.nullish(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("error"),
    session_id: z.string().optional(),
    payload: z.object({
      code: z.number().optional(),
      reason: z.string().optional(),
      message: z.string().optional(),
      expected_route: z.string().optional(),
      actual_token: z.string().optional(),
      actual_model: z.string().optional(),
      actual_provider: z.string().optional(),
      actual_source: z.string().optional(),
      actual_revision: z.number().optional(),
      route: RouteView.nullish(),
    }).passthrough().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("turn.failed"),
    session_id: z.string().optional(),
    payload: z.object({
      code: z.number().optional(),
      reason: z.string().optional(),
      message: z.string().optional(),
      expected_route: z.string().optional(),
      actual_token: z.string().optional(),
      actual_model: z.string().optional(),
      actual_provider: z.string().optional(),
      actual_source: z.string().optional(),
      actual_revision: z.number().optional(),
      route: RouteView.nullish(),
    }).passthrough().optional(),
  }).passthrough(),
  // MoA：扇出开始（PR 3+ 渐进增强：宣布本轮预设名、全部参考席与汇总席）。
  z.object({
    type: z.literal("moa.started"),
    session_id: z.string(),
    payload: z.object({
      preset: z.string().optional(),
      aggregator: z.union([
        z.string(),
        z.object({
          provider: z.string().optional(),
          model: z.string().optional(),
          reasoning_effort: z.string().nullable().optional(),
        }).passthrough(),
      ]).optional(),
      aggregator_provider: z.string().optional(),
      aggregator_model: z.string().optional(),
      fanout: z.string().optional(),
      references: z.array(
        z.object({
          index: z.number().optional(),
          label: z.string().optional(),
          provider: z.string().optional(),
          model: z.string().optional(),
          reasoning_effort: z.string().nullable().optional(),
        }).passthrough(),
      ).optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // MoA：并行参考阶段进度（refs_done / refs_total + 最近完成的参考席 label）。
  z.object({
    type: z.literal("moa.progress"),
    session_id: z.string(),
    payload: z.object({
      label: z.string().optional(),
      refs_done: z.number().optional(),
      refs_total: z.number().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // MoA：阶段切换（如 fan-out 完成切入 aggregator 汇总阶段）。
  z.object({
    type: z.literal("moa.phase"),
    session_id: z.string(),
    payload: z.object({
      phase: z.string().optional(),
      aggregator: z.string().optional(),
      refs_done: z.number().optional(),
      refs_total: z.number().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // MoA：每个 reference 模型的完整输出（label=槽位/模型名，text=全文，
  // index/count=1-based 第几个/共几个；PR 3+ 渐进增强附带 provider/model/
  // reasoning_effort/duration_ms/output_tokens/status/error）。
  z.object({
    type: z.literal("moa.reference"),
    session_id: z.string(),
    payload: z.object({
      label: z.string().optional(),
      text: z.string().optional(),
      index: z.number().optional(),
      count: z.number().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      reasoning_effort: z.string().nullable().optional(),
      duration_ms: z.number().optional(),
      output_tokens: z.number().optional(),
      status: z.string().optional(),
      error: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // MoA：references 齐了、聚合器开始综合（其回答走普通 message.delta 流）。
  z.object({
    type: z.literal("moa.aggregating"),
    session_id: z.string(),
    payload: z.object({
      aggregator: z.string().optional(),
      ref_count: z.number().optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // P-047：CLI 委派（Claude Code / Codex）。后端识别出 terminal 命令是一次
  // 外部编码代理委派时发出；delegation_id == tool.start 的 tool_id，前端据此
  // 把同一张工具卡升级为品牌化委派卡（stores/cli-delegations.ts）。旧内核不发
  // 这些事件，前端回退为命令模式识别。
  z.object({
    type: z.literal("delegation.cli.started"),
    session_id: z.string(),
    payload: z.object({
      delegation_id: z.string().optional(),
      tool_id: z.string().optional(),
      agent: z.string().optional(),
      mode: z.string().optional(),
      execution: z.string().optional(),
      command_redacted: z.string().optional(),
      prompt_excerpt: z.string().optional(),
      workdir: z.string().nullable().optional(),
      flags: z.record(z.unknown()).optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // 前后台委派：≤2Hz 合并的实时输出（chunk 已脱敏/去 ANSI），events 是后端
  // 归一化出的子事件（init/text/tool_use/result，snake_case 字段）。
  z.object({
    type: z.literal("delegation.cli.output"),
    session_id: z.string(),
    payload: z.object({
      delegation_id: z.string().optional(),
      process_session_id: z.string().nullable().optional(),
      chunk: z.string().optional(),
      truncated: z.boolean().optional(),
      events: z.array(z.record(z.unknown())).optional(),
    }).passthrough().optional(),
  }).passthrough(),
  // 终态一次成型（不设单独 failed 事件）：status ∈ completed|failed|killed|lost。
  z.object({
    type: z.literal("delegation.cli.completed"),
    session_id: z.string(),
    payload: z.object({
      delegation_id: z.string().optional(),
      agent: z.string().optional(),
      execution: z.string().optional(),
      status: z.string().optional(),
      exit_code: z.number().nullable().optional(),
      duration_s: z.number().optional(),
      output_tail: z.string().optional(),
      error: z.string().optional(),
      result: z.record(z.unknown()).nullable().optional(),
    }).passthrough().optional(),
  }).passthrough(),
]);
export type GatewayKnownEvent = z.infer<typeof GatewayKnownEvent>;

export const RawGatewayEvent = z.object({
  type: z.string(),
  session_id: z.string().optional(),
  payload: z.unknown().optional(),
}).passthrough();
export type RawGatewayEvent = z.infer<typeof RawGatewayEvent>;

export type GatewayEvent = GatewayKnownEvent | RawGatewayEvent;

export function parseGatewayEvent(value: unknown): GatewayEvent {
  const known = GatewayKnownEvent.safeParse(value);
  if (known.success) return known.data;
  return RawGatewayEvent.parse(value);
}

// session.redirect：回复进行中把一条消息即时送达 agent（Desktop「立即发送」）。
// redirected = 正在等模型时取消本次请求、带上这条消息重试（已完成的工具结果
// 保留）；工具执行中 Core 自动降级为 steer，在这批工具结束后注入，同样回
// redirected。queued = 回合刚启动、agent 还没建好，Core 把它排成下一轮。
// rejected = 回合已经结束或运行时不支持，客户端回落到自己的排队。
export const SessionRedirectResult = z.object({
  status: z.enum(["redirected", "queued", "rejected"]),
  text: z.string().optional(),
});

export const SubagentSteerResult = z.object({
  status: z.enum(["queued", "rejected"]),
  subagent_id: z.string(),
});
export const SubagentInterruptResult = z.object({
  found: z.boolean(),
  subagent_id: z.string(),
});

// ── Slash command catalog & execution (Core tui_gateway/methods_tools.py) ──

export const CommandsCatalogMeta = z.object({
  argument_mode: z.string().nullable().optional(),
  desktop: z.string().nullable().optional(),
  slash_exec: z.boolean().optional(),
  subcommands: z.array(z.string()).optional(),
}).passthrough();
export type CommandsCatalogMeta = z.infer<typeof CommandsCatalogMeta>;

export const CommandsCatalogCategory = z.object({
  name: z.string(),
  commands: z.array(z.array(z.string())).default([]),
}).passthrough();
export type CommandsCatalogCategory = z.infer<typeof CommandsCatalogCategory>;

export const CommandsCatalogSkillEntry = z.object({
  usage: z.number().optional(),
  origin: z.string().optional(),
}).passthrough();
export type CommandsCatalogSkillEntry = z.infer<typeof CommandsCatalogSkillEntry>;

export const CommandsCatalogResult = z.object({
  pairs: z.array(z.array(z.string())).default([]),
  sub: z.record(z.array(z.string())).default({}),
  canon: z.record(z.string()).default({}),
  commands: z.record(CommandsCatalogMeta).default({}),
  categories: z.array(CommandsCatalogCategory).default([]),
  skills: z.record(CommandsCatalogSkillEntry).default({}),
  skill_count: z.number().default(0),
  warning: z.string().default(""),
  plugin_discovery_error: z.string().default(""),
  plugin_commands: z.record(z.string()).default({}),
  plugin_busy_commands: z.array(z.string()).default([]),
  retired: z.record(z.string()).default({}),
}).passthrough();
export type CommandsCatalogResult = z.infer<typeof CommandsCatalogResult>;

export const SlashExecResult = z.object({
  output: z.string().nullable().optional(),
  warning: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
  target: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
  notice: z.string().nullable().optional(),
  display: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
}).passthrough();
export type SlashExecResult = z.infer<typeof SlashExecResult>;

// ── Per-message session mutations (Core P-097: branch / edit / regenerate / undo) ──

export const SessionBranchResult = z.object({
  session_id: z.string(),
  stored_session_id: z.string(),
  title: z.string().optional(),
  parent: z.string().nullable().optional(),
  message_count: z.number().optional(),
  messages: z.array(z.unknown()).optional(),
  messages_omitted: z.boolean().optional(),
}).passthrough();
export type SessionBranchResult = z.infer<typeof SessionBranchResult>;

export const SessionEditOriginal = z.object({
  stored_session_id: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  message_count: z.number().nullable().optional(),
}).passthrough();
export type SessionEditOriginal = z.infer<typeof SessionEditOriginal>;

export const SessionEditResult = z.object({
  edited: z.boolean(),
  original: SessionEditOriginal.nullable().optional(),
  status: z.string().optional(),
  turn_id: z.string().optional(),
  message_id: z.string().optional(),
  client_message_id: z.string().optional(),
}).passthrough();
export type SessionEditResult = z.infer<typeof SessionEditResult>;

export const SessionRegenerateResult = z.object({
  regenerated: z.boolean(),
  removed: z.number(),
  text: z.string(),
  status: z.string().optional(),
  turn_id: z.string().optional(),
  message_id: z.string().optional(),
}).passthrough();
export type SessionRegenerateResult = z.infer<typeof SessionRegenerateResult>;

export const SessionUndoHint = z.object({
  files: z.array(z.string()).optional(),
  text: z.string().optional(),
  checkpoint_count: z.number().optional(),
}).passthrough();
export type SessionUndoHint = z.infer<typeof SessionUndoHint>;

export const SessionUndoResult = z.object({
  removed: z.number(),
  turns: z.number().nullable().optional(),
  text: z.string().nullable().optional(),
  undo_hint: SessionUndoHint.nullable().optional(),
}).passthrough();
export type SessionUndoResult = z.infer<typeof SessionUndoResult>;
