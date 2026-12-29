import {
  ExecutedRoute,
  FallbackFrom,
  PendingRouteView,
  RouteView,
  type SessionDetail,
  type SessionUsageResult,
} from "@hermes/protocol";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import { GatewayRpcError } from "@/lib/gateway-client";
import { RouteUnconfirmedError } from "@hermes/gateway-client";
import { BUILTIN_CN_PROVIDERS } from "@/lib/provider-catalog-parts/builtin-cn";
import { BUILTIN_GLOBAL_AND_PARTNER_PROVIDERS } from "@/lib/provider-catalog-parts/builtin-global";
import { normalizeCustomProviderId } from "@/lib/provider-catalog-parts/config-updates";
import { storedSessionModel } from "@/lib/session-model-override";

export { RouteUnconfirmedError };

export type AuthoritativeRouteOrigin =
  | "ws_event"
  | "rpc_mutate"
  | "rpc_resume"
  | "rpc_create"
  | "rpc_stats"
  | "route_mismatch"
  | "rest_detail"
  | "history_fallback";

export interface AuthoritativeRouteRecord {
  route: RouteView;
  /** True when `route` was emitted by Core (`route-guard-v1`), false when synthesized for legacy Core. */
  fromWireRouteView: boolean;
  origin: AuthoritativeRouteOrigin;
  observedAt: number;
  observedSeq: number;
  /** Monotonic route observation seq captured when an async REST/stats read started (P1-3 fence). */
  requestSeq?: number;
}

export interface RouteMismatchInfo {
  expectedToken?: string;
  actualRoute: RouteView;
  actualModel: string;
  actualProvider?: string;
  reason: "route_mismatch";
  submissionId?: string;
  admissionId?: string;
}

export class RouteMismatchError extends Error {
  readonly mismatch: RouteMismatchInfo;
  readonly expectedSelection?: ComposerModelSelection | null;

  constructor(
    mismatch: RouteMismatchInfo,
    expectedSelection?: ComposerModelSelection | null,
  ) {
    super(
      `当前会话实际模型已变更为 ${mismatch.actualModel}，消息未发送。`,
    );
    this.name = "RouteMismatchError";
    this.mismatch = mismatch;
    this.expectedSelection = expectedSelection;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function parseRouteView(raw: unknown): RouteView | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = RouteView.safeParse(raw);
  return parsed.success && parsed.data.model.trim() ? parsed.data : null;
}

export function parseExecutedRoute(raw: unknown): ExecutedRoute | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const parsed = ExecutedRoute.safeParse(raw);
  return parsed.success && parsed.data.model.trim() ? parsed.data : undefined;
}

export function parseFallbackFrom(raw: unknown): FallbackFrom | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const parsed = FallbackFrom.safeParse(raw);
  return parsed.success && parsed.data.model.trim() ? parsed.data : undefined;
}

export function synthesizeLegacyRouteView(params: {
  model?: string | null;
  provider?: string | null;
  providerLabel?: string | null;
  pending?: PendingRouteView | null;
  revision?: number;
}): RouteView | null {
  const model = nonEmpty(params.model);
  if (!model) return null;
  const provider = nonEmpty(params.provider) ?? "";
  return {
    model,
    provider,
    ...(nonEmpty(params.providerLabel) ? { provider_label: nonEmpty(params.providerLabel) } : {}),
    source: "session_pick",
    revision: typeof params.revision === "number" && Number.isFinite(params.revision) ? params.revision : 0,
    token: "",
    pending: params.pending ?? null,
    conflict: null,
  };
}

export function extractRouteFromSessionPayload(
  raw: unknown,
): { route: RouteView; fromWireRouteView: boolean } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const info = asRecord(rec.info);
  const direct = parseRouteView(rec.route) ?? parseRouteView(info?.route);
  if (direct) return { route: direct, fromWireRouteView: true };

  const model = nonEmpty(info?.model) ?? nonEmpty(rec.model);
  const provider = nonEmpty(info?.provider) ?? nonEmpty(rec.provider);
  const revision = typeof rec.revision === "number" ? rec.revision : 0;
  const synth = synthesizeLegacyRouteView({ model, provider, revision });
  return synth ? { route: synth, fromWireRouteView: false } : null;
}

export function extractRouteFromUsage(
  usage: SessionUsageResult | null | undefined,
): { route: RouteView; fromWireRouteView: boolean } | null {
  if (!usage) return null;
  const wire = parseRouteView(usage.route);
  if (wire) return { route: wire, fromWireRouteView: true };
  if (usage.lazy || usage.hydrating) return null;
  const synth = synthesizeLegacyRouteView({ model: usage.model, provider: usage.provider });
  return synth ? { route: synth, fromWireRouteView: false } : null;
}

export function extractRouteFromSessionDetail(
  detail: SessionDetail | undefined,
): { route: RouteView; fromWireRouteView: boolean } | null {
  if (!detail) return null;
  const wire = parseRouteView(detail.route);
  if (wire) return { route: wire, fromWireRouteView: true };
  const stored = storedSessionModel(detail);
  if (!stored?.model) return null;
  const synth = synthesizeLegacyRouteView({
    model: stored.model,
    provider: stored.provider ?? detail.provider,
    providerLabel: stored.providerName,
  });
  return synth ? { route: synth, fromWireRouteView: false } : null;
}

export interface SessionUpdatedRouteOutcome {
  route?: RouteView;
  fromWireRouteView: boolean;
  deferredRefused?: { targetModel?: string; reason?: string };
  deferredAwaitingConfirm?: {
    targetModel?: string;
    targetProvider?: string;
    confirm?: string;
    confirmMessage?: string;
  };
}

export function extractRouteFromUpdatedEvent(
  payload: Record<string, unknown>,
  existing?: RouteView | null,
): SessionUpdatedRouteOutcome | null {
  const status = nonEmpty(payload.status);
  const operation = nonEmpty(payload.operation);
  const wire = parseRouteView(payload.route);
  const innerPayload = asRecord(payload.payload);

  const deferredRefused =
    status === "refused"
      ? {
          targetModel: nonEmpty(payload.target_model) ?? nonEmpty(innerPayload?.model),
          reason: nonEmpty(payload.reason),
        }
      : undefined;

  const deferredAwaitingConfirm =
    status === "confirmation_required"
      ? {
          targetModel: nonEmpty(innerPayload?.model) ?? nonEmpty(payload.model),
          targetProvider: nonEmpty(innerPayload?.provider) ?? nonEmpty(payload.provider),
          confirm: nonEmpty(payload.confirm),
          confirmMessage: nonEmpty(payload.confirm_message) ?? nonEmpty(payload.warning),
        }
      : undefined;

  if (wire) {
    return {
      route: wire,
      fromWireRouteView: true,
      deferredRefused,
      deferredAwaitingConfirm,
    };
  }

  if (status === "refused") {
    const fallbackModel = nonEmpty(payload.model) ?? existing?.model;
    const fallbackProvider = nonEmpty(payload.provider) ?? existing?.provider ?? "";
    const reusedExisting = existing != null && existing.model === fallbackModel;
    const route = reusedExisting
      ? { ...existing, pending: null }
      : synthesizeLegacyRouteView({ model: fallbackModel, provider: fallbackProvider });
    return {
      route: route ?? undefined,
      fromWireRouteView: reusedExisting && Boolean(existing.token),
      deferredRefused,
    };
  }

  if (status === "confirmation_required") {
    const committedModel = nonEmpty(payload.committed_model) ?? existing?.model;
    const committedProvider = nonEmpty(payload.committed_provider) ?? existing?.provider ?? "";
    const pendingModel = nonEmpty(innerPayload?.model) ?? nonEmpty(payload.model);
    const pendingProvider = nonEmpty(innerPayload?.provider) ?? nonEmpty(payload.provider) ?? "";
    const pending: PendingRouteView | null = pendingModel
      ? {
          model: pendingModel,
          provider: pendingProvider,
          token: existing?.pending?.token ?? "",
          state: "awaiting_confirm",
        }
      : existing?.pending ?? null;
    const reusedExisting = existing != null && existing.model === committedModel;
    const route = reusedExisting
      ? { ...existing, pending }
      : synthesizeLegacyRouteView({ model: committedModel, provider: committedProvider, pending });
    return {
      route: route ?? undefined,
      fromWireRouteView: reusedExisting && Boolean(existing.token),
      deferredAwaitingConfirm,
    };
  }

  if (status === "deferred") {
    const targetModel = nonEmpty(payload.model);
    const targetProvider = nonEmpty(payload.provider) ?? "";
    if (existing && targetModel) {
      return {
        route: {
          ...existing,
          pending: {
            model: targetModel,
            provider: targetProvider,
            token: existing.pending?.token ?? "",
            state: "queued",
          },
        },
        fromWireRouteView: Boolean(existing.token),
      };
    }
    return null;
  }

  if (operation === "model" || nonEmpty(payload.model)) {
    const model = nonEmpty(payload.model);
    const provider = nonEmpty(payload.provider);
    const revision = typeof payload.revision === "number" ? payload.revision : existing?.revision ?? 0;
    const synth = synthesizeLegacyRouteView({ model, provider, revision, pending: null });
    return synth ? { route: synth, fromWireRouteView: false } : null;
  }

  return null;
}

function parseRouteSource(value: unknown): RouteView["source"] {
  if (value === "session_pick" || value === "profile_default" || value === "frozen") {
    return value;
  }
  return "session_pick";
}

/**
 * Parse a `4009 route_mismatch` error (from either a JSON-RPC `GatewayRpcError`
 * or a `turn.failed` / `error` event payload). Prefers `data.route` and falls
 * back to flat `actual_*` keys per WIRE-CONTRACT.md §5.
 */
export function extractRouteMismatch(errorOrPayload: unknown): RouteMismatchInfo | null {
  if (!errorOrPayload) return null;
  if (errorOrPayload instanceof RouteMismatchError) {
    return errorOrPayload.mismatch;
  }
  if (
    typeof errorOrPayload === "object" &&
    "causeError" in errorOrPayload &&
    (errorOrPayload as { causeError?: unknown }).causeError
  ) {
    return extractRouteMismatch((errorOrPayload as { causeError: unknown }).causeError);
  }

  let code: number | undefined;
  let message: string | undefined;
  let data: Record<string, unknown> | null = null;
  let outerRec: Record<string, unknown> | null = null;

  if (errorOrPayload instanceof GatewayRpcError) {
    code = errorOrPayload.code;
    message = errorOrPayload.message;
    data = asRecord(errorOrPayload.data);
  } else {
    const rec = asRecord(errorOrPayload);
    if (!rec) return null;
    outerRec = rec;
    code = typeof rec.code === "number" ? rec.code : undefined;
    message = nonEmpty(rec.message);
    data = asRecord(rec.data) ?? rec;
  }

  const reason = nonEmpty(data?.reason);
  const isMismatch =
    reason === "route_mismatch" ||
    (code === 4009 && message?.toLowerCase() === "route_mismatch");
  if (!isMismatch) return null;

  const expectedToken = nonEmpty(data?.expected_route);
  const submissionId =
    nonEmpty(data?.submission_id) ??
    nonEmpty(outerRec?.submission_id) ??
    nonEmpty(data?.client_message_id) ??
    nonEmpty(outerRec?.client_message_id);
  const admissionId = nonEmpty(data?.admission_id) ?? nonEmpty(outerRec?.admission_id);
  const wireRoute = parseRouteView(data?.route);
  if (wireRoute) {
    return {
      expectedToken,
      actualRoute: wireRoute,
      actualModel: wireRoute.model,
      actualProvider: wireRoute.provider || undefined,
      reason: "route_mismatch",
      ...(submissionId ? { submissionId } : {}),
      ...(admissionId ? { admissionId } : {}),
    };
  }

  const actualModel = nonEmpty(data?.actual_model);
  if (!actualModel) return null;
  const actualProvider = nonEmpty(data?.actual_provider) ?? "";
  const actualToken = nonEmpty(data?.actual_token) ?? "";
  const actualRevision = typeof data?.actual_revision === "number" ? data.actual_revision : 0;
  const fallbackRoute: RouteView = {
    model: actualModel,
    provider: actualProvider,
    source: parseRouteSource(data?.actual_source),
    revision: actualRevision,
    token: actualToken,
    pending: null,
    conflict: null,
  };
  return {
    expectedToken,
    actualRoute: fallbackRoute,
    actualModel,
    actualProvider: actualProvider || undefined,
    reason: "route_mismatch",
    ...(submissionId ? { submissionId } : {}),
    ...(admissionId ? { admissionId } : {}),
  };
}

export interface EffectiveRouteTarget {
  model: string;
  provider?: string;
  token?: string;
  isPending: boolean;
  awaitingConfirm: boolean;
}

/**
 * Single source of truth for the next-turn target (display label & token) of a RouteView.
 * Ensures UI recovery buttons and wire `expected_route` always describe the exact same route (P1-6).
 */
export function effectiveRouteTargetOf(
  route: RouteView | null | undefined,
): EffectiveRouteTarget | null {
  if (!route?.model?.trim()) return null;
  if (route.pending?.model?.trim()) {
    const awaitingConfirm = route.pending.state === "awaiting_confirm";
    const pendingToken = route.pending.token.trim();
    return {
      model: route.pending.model.trim(),
      provider: route.pending.provider?.trim() || undefined,
      token: awaitingConfirm ? undefined : pendingToken || route.token.trim() || undefined,
      isPending: true,
      awaitingConfirm,
    };
  }
  return {
    model: route.model.trim(),
    provider: route.provider?.trim() || undefined,
    token: route.token.trim() || undefined,
    isPending: false,
    awaitingConfirm: false,
  };
}

// Built-in catalog ids, Core PROVIDER_REGISTRY/overlay/alias names, and reserved
// virtual/local ids must never be treated as equivalent to a custom:<id> proxy.
const CORE_AND_RESERVED_ROUTE_PROVIDER_IDS: readonly string[] = [
  "auto", "custom", "moa", "local",
  "ollama", "ollama-cloud", "ollama_cloud",
  "lmstudio", "lm-studio", "lm_studio",
  "vllm", "llamacpp", "llama.cpp", "llama-cpp",
  "openai", "openai-api", "openai-codex", "chatgpt", "chatgpt-codex", "copilot", "github-copilot",
  "nous", "anthropic", "claude", "claude-code",
  "gemini", "google", "google-gemini", "google-ai-studio", "google-ai-ultra", "vertex",
  "xai", "x-ai", "x.ai", "grok", "xai-oauth", "x-ai-oauth", "grok-oauth", "xai-grok-oauth",
  "openrouter", "ai-gateway", "aigateway", "vercel", "vercel-ai-gateway",
  "opencode", "opencode-zen", "zen", "opencode-go", "go", "opencode-go-sub",
  "kilo", "kilocode", "kilo-code", "kilo-gateway",
  "huggingface", "hf", "hugging-face", "huggingface-hub",
  "novita", "novita-ai", "novitaai",
  "deepseek", "deep-seek",
  "zai", "glm", "z-ai", "z.ai", "zhipu",
  "kimi", "kimi-coding", "kimi-coding-cn", "kimi-for-coding", "kimi-cn", "moonshot", "moonshot-cn",
  "stepfun", "step", "stepfun-coding-plan",
  "minimax", "minimax-cn", "minimax-china", "minimax_cn", "minimax-oauth", "minimax-portal", "minimax-global", "minimax_oauth",
  "alibaba", "alibaba-cloud", "alibaba-coding-plan", "alibaba_coding", "alibaba-coding", "alibaba_coding_plan",
  "dashscope", "aliyun", "qwen", "qwen-oauth", "qwen-portal", "qwen-cli",
  "xiaomi", "mimo", "xiaomi-mimo",
  "tencent", "tencent-tokenhub", "tokenhub", "tencent-cloud", "tencentmaas", "tencent-tokenplan", "tokenplan", "tencent-lkeap",
  "nvidia", "nim", "nvidia-nim", "build-nvidia", "nemotron",
  "bedrock", "aws", "aws-bedrock", "amazon-bedrock", "amazon",
  "azure", "azure-foundry",
  "arcee", "arcee-ai", "arceeai",
  "gmi", "gmi-cloud", "gmicloud",
  "actual", "actual-computer", "actualcomputer", "aci",
  "commandcode",
  "fireworks", "fireworks-ai", "fw",
  "deepinfra", "deep-infra", "deepinfra-ai",
  "upstage", "solar", "upstage-ai",
  "nebius", "nebius-token-factory", "nebius-tokenfactory", "nebius-tf", "token-factory", "tokenfactory",
  // Core plugins/model-providers/* ids and aliases
  "volcengine", "ark",
  "meta-ai", "meta", "muse", "muse-spark", "model-api", "msl",
  "router", "ramp-router", "ramp", "router.com",
  "open-router", "or",
  "alibaba-coding-plan-cn", "alibaba-cn", "dashscope-cn", "alibaba-cloud-cn",
  "dashscope-coding", "dashscope-coding-cn", "qwen-dashscope",
  "alibaba-token-plan", "dashscope-token-plan", "alibaba-token-plan-cn", "dashscope-token-plan-cn",
  "claude-oauth", "ai_gateway", "azure-ai-foundry", "azure-ai",
  "commandcode-chat", "commandcode-anthropic", "commandcode-claude",
  "deepseek-chat", "mini-max", "minimax-oauth-io",
  "nous-portal", "nousresearch",
  "codex", "openai_codex", "opencode_zen", "opencode_go",
  "google-vertex", "vertex-ai", "gcp-vertex", "vertexai",
];

const RESERVED_ROUTE_PROVIDER_IDS: ReadonlySet<string> = new Set([
  ...BUILTIN_CN_PROVIDERS.map((p) => p.id.toLowerCase()),
  ...BUILTIN_GLOBAL_AND_PARTNER_PROVIDERS.map((p) => p.id.toLowerCase()),
  ...CORE_AND_RESERVED_ROUTE_PROVIDER_IDS,
]);

/**
 * Compare route provider identifiers while equating a bare custom provider name
 * (e.g. `strata` from `/api/model/info`) with Core's canonical `custom:strata`.
 * Built-in and reserved provider ids are never equated with `custom:<id>`.
 */
export function sameRouteProvider(
  provA: string | null | undefined,
  provB: string | null | undefined,
): boolean {
  const a = provA?.trim() ?? "";
  const b = provB?.trim() ?? "";
  if (a === b) return true;
  if (!a || !b) return false;
  const aIsCustom = /^custom:/i.test(a);
  const bIsCustom = /^custom:/i.test(b);
  if (aIsCustom === bIsCustom) return false;
  const normA = normalizeCustomProviderId(a);
  const normB = normalizeCustomProviderId(b);
  if (!normA || normA !== normB) return false;
  const bare = normA.slice("custom:".length);
  return !RESERVED_ROUTE_PROVIDER_IDS.has(bare);
}

export function sameRouteTarget(
  a: { model?: string | null; provider?: string | null } | null | undefined,
  b: { model?: string | null; provider?: string | null } | null | undefined,
): boolean {
  const modelA = a?.model?.trim() ?? "";
  const modelB = b?.model?.trim() ?? "";
  if (!modelA || !modelB || modelA !== modelB) return false;
  return sameRouteProvider(a?.provider, b?.provider);
}

/**
 * The opaque `expected_route` token echoed to Core for next-turn sends.
 * - When `route.pending` is `awaiting_confirm`: returns `undefined` (fail-closed pause until confirmed).
 * - When `route.pending` is `queued`: echoes `pending.token` per WIRE-CONTRACT.md §5.
 * - Otherwise echoes `route.token`.
 */
export function expectedRouteTokenOf(route: RouteView | null | undefined): string | undefined {
  return effectiveRouteTargetOf(route)?.token;
}

export function routeViewToSelection(
  route: RouteView | null | undefined,
): ComposerModelSelection | null {
  if (!route?.model?.trim()) return null;
  return {
    model: route.model.trim(),
    ...(route.provider?.trim() ? { provider: route.provider.trim() } : {}),
    ...(route.provider_label?.trim() ? { providerName: route.provider_label.trim() } : {}),
  };
}

function originPriority(origin: AuthoritativeRouteOrigin): number {
  if (origin === "route_mismatch") return 3;
  if (origin === "rest_detail") return 1;
  if (origin === "history_fallback") return 0;
  return 2;
}

export function shouldSupersedeRoute(
  current: AuthoritativeRouteRecord | undefined,
  incoming: AuthoritativeRouteRecord,
): boolean {
  if (!current) return true;
  if (incoming.fromWireRouteView && !current.fromWireRouteView) return true;
  if (!incoming.fromWireRouteView && current.fromWireRouteView) return false;

  if (incoming.fromWireRouteView && current.fromWireRouteView) {
    if (incoming.route.revision !== current.route.revision) {
      return incoming.route.revision > current.route.revision;
    }
    // P1-3 in-flight request fence: an async REST/stats read initiated before
    // `current` was already observed MUST NOT overwrite `current` at the same revision.
    if (incoming.requestSeq !== undefined && incoming.requestSeq < current.observedSeq) {
      return false;
    }
    if (
      current.requestSeq !== undefined &&
      current.requestSeq < incoming.observedSeq &&
      incoming.requestSeq === undefined
    ) {
      return true;
    }
    // Same revision without a newer request fence: REST detail never clobbers live WS/RPC/mismatch.
    if (
      incoming.origin === "rest_detail" &&
      originPriority(current.origin) > originPriority("rest_detail") &&
      incoming.requestSeq === undefined
    ) {
      return false;
    }
    if (incoming.observedSeq !== current.observedSeq) {
      return incoming.observedSeq > current.observedSeq;
    }
    if (incoming.observedAt !== current.observedAt) {
      return incoming.observedAt > current.observedAt;
    }
    return originPriority(incoming.origin) >= originPriority(current.origin);
  }

  // Legacy pre-P-209 compat: history list row never overrides detail/usage/live switch.
  if (incoming.origin === "history_fallback" && current.origin !== "history_fallback") {
    return false;
  }
  if (current.origin === "history_fallback" && incoming.origin !== "history_fallback") {
    return true;
  }
  // Persisted REST detail reflects completed DB turns only and must not clobber a live
  // gateway WS/RPC model switch (e.g. mid-turn deferred switch applied in memory).
  if (
    incoming.origin === "rest_detail" &&
    originPriority(current.origin) > originPriority("rest_detail")
  ) {
    return false;
  }
  if (
    current.origin === "rest_detail" &&
    originPriority(incoming.origin) > originPriority("rest_detail")
  ) {
    return true;
  }
  if (incoming.requestSeq !== undefined && incoming.requestSeq < current.observedSeq) {
    return false;
  }
  if (incoming.observedSeq !== current.observedSeq) {
    return incoming.observedSeq > current.observedSeq;
  }
  if (incoming.observedAt !== current.observedAt) {
    return incoming.observedAt > current.observedAt;
  }
  return originPriority(incoming.origin) >= originPriority(current.origin);
}

export function pickAuthoritativeRoute(
  candidates: ReadonlyArray<AuthoritativeRouteRecord | null | undefined>,
): AuthoritativeRouteRecord | null {
  let winner: AuthoritativeRouteRecord | undefined;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (shouldSupersedeRoute(winner, candidate)) {
      winner = candidate;
    }
  }
  return winner ?? null;
}
