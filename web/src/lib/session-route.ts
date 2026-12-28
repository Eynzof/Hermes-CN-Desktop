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
import { storedSessionModel } from "@/lib/session-model-override";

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
}

export interface RouteMismatchInfo {
  expectedToken?: string;
  actualRoute: RouteView;
  actualModel: string;
  actualProvider?: string;
  reason: "route_mismatch";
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

export class RouteUnconfirmedError extends Error {
  constructor(
    message = "无法确认当前对话的模型路由，已阻止发送。请重新读取对话模型或手动选择模型后重试。",
  ) {
    super(message);
    this.name = "RouteUnconfirmedError";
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
    const route = existing && existing.model === fallbackModel
      ? { ...existing, pending: null }
      : synthesizeLegacyRouteView({ model: fallbackModel, provider: fallbackProvider });
    return {
      route: route ?? undefined,
      fromWireRouteView: Boolean(existing?.token && route === existing),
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
    const route = existing && existing.model === committedModel
      ? { ...existing, pending }
      : synthesizeLegacyRouteView({ model: committedModel, provider: committedProvider, pending });
    return {
      route: route ?? undefined,
      fromWireRouteView: Boolean(existing?.token),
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
  if (errorOrPayload instanceof RouteMismatchError) {
    return errorOrPayload.mismatch;
  }

  let code: number | undefined;
  let message: string | undefined;
  let data: Record<string, unknown> | null = null;

  if (errorOrPayload instanceof GatewayRpcError) {
    code = errorOrPayload.code;
    message = errorOrPayload.message;
    data = asRecord(errorOrPayload.data);
  } else {
    const rec = asRecord(errorOrPayload);
    if (!rec) return null;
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
  const wireRoute = parseRouteView(data?.route);
  if (wireRoute) {
    return {
      expectedToken,
      actualRoute: wireRoute,
      actualModel: wireRoute.model,
      actualProvider: wireRoute.provider || undefined,
      reason: "route_mismatch",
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
  };
}

/**
 * The opaque `expected_route` token echoed to Core for next-turn sends.
 * When a deferred pick is queued in `route.pending`, echoes `pending.token`
 * per WIRE-CONTRACT.md §5; otherwise echoes `route.token`.
 */
export function expectedRouteTokenOf(route: RouteView | null | undefined): string | undefined {
  if (!route) return undefined;
  if (route.pending?.state === "queued" && route.pending.token.trim()) {
    return route.pending.token.trim();
  }
  const token = route.token.trim();
  return token || undefined;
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
    // Same revision (e.g. follow_profile_config drift, deferred pick added/refused):
    // newer observation wins; on tie prefer route_mismatch > live WS/RPC > REST.
    if (incoming.observedAt !== current.observedAt) {
      return incoming.observedAt > current.observedAt;
    }
    if (incoming.observedSeq !== current.observedSeq) {
      return incoming.observedSeq > current.observedSeq;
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
  if (incoming.observedAt !== current.observedAt) {
    return incoming.observedAt > current.observedAt;
  }
  if (incoming.observedSeq !== current.observedSeq) {
    return incoming.observedSeq > current.observedSeq;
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
