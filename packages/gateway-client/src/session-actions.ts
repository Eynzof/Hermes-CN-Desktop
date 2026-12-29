/**
 * Canonical `hermes-gateway-v1` Session Authority protocol adapter.
 *
 * Legacy standalone `hermes dashboard` (`tui_gateway`) and canonical Gateway
 * (`gateway/session_controls.py::AuthorityConnection`) share the `/api/ws`
 * JSON-RPC transport, but canonical Session Authority enforces strict Pydantic
 * schemas (`extra="forbid"`) and blocks legacy `session.*`/`prompt.*` fallbacks:
 *
 * - `prompt.submit`: requires `submission_id` (forbids `client_message_id` and `images`,
 *   uses `attachments: [{ path, mime }]`).
 * - `session.create`: uses `reasoning` (not `reasoning_effort`) and `source: "gui"`
 *   (not `"desktop"`).
 * - `session.resume`: forbids `since_seq`/`since_session_id`/`epoch`; reconnect replay
 *   goes through `session.events.since` followed by `session.resume({ omit_messages: true })`.
 * - `session.interrupt`, `session.redirect`, `session.steer`: require `execution_generation`.
 * - `approval.respond`, `clarify.respond`: require exact `{ session_id, execution_generation, prompt_id, choice|answer }`.
 * - `session.close` -> `session.detach({ session_id, subscription_id, end_reason })`.
 * - `session.usage` -> `session.stats`.
 * - `session.cwd.set` / `session.workspace.move` -> `session.mutate(workspace)`.
 * - `session.title` (write), `session.compress`, `config.set(model|reasoning)` -> `session.mutate`.
 *
 * This module stays pure (no Jotai/React imports) so every translation rule is
 * unit-tested directly against Core's canonical wire contracts.
 */

import {
  SessionBindings,
  approvalChoices,
  normalizeApprovalChoice,
  normalizePromptPayload,
  pendingPrompts,
  promptRequestId,
  type CanonicalApprovalChoice,
  type CanonicalPromptMeta,
  type CanonicalSessionMeta,
} from "./session-bindings";
import {
  parseProviderModelValue,
  resolveGuardedExpectedRoute,
  ROUTE_GUARD_CAPABILITY,
  type CanonicalDescribeState,
} from "./route-guard";

export {
  SessionBindings,
  ROUTE_GUARD_CAPABILITY,
  approvalChoices,
  normalizePromptPayload,
  parseProviderModelValue,
  promptRequestId,
  type CanonicalApprovalChoice,
  type CanonicalDescribeState,
  type CanonicalPromptMeta,
  type CanonicalSessionMeta,
};

export type CanonicalAction =
  | { kind: "passthrough" }
  | { kind: "send"; method: string; params: Record<string, unknown> }
  | { kind: "noop"; result: Record<string, unknown> }
  | {
      kind: "resume-with-replay";
      sessionId: string;
      profile?: string;
      lastSequence: number;
      replayEpoch?: string;
    }
  | {
      kind: "mutate";
      sessionId: string;
      operation: "rename" | "model" | "reasoning" | "compress" | "workspace";
      payload: Record<string, unknown>;
      profile?: string;
      needsGeneration: boolean;
    };

function newSubmissionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function mimeFromAttachmentPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Translate a client RPC request into canonical `hermes-gateway-v1` wire format.
 * Only called when `tracker.isCanonicalGateway` is true.
 */
export function translateCanonicalRequest(
  method: string,
  params: Record<string, unknown>,
  tracker: SessionBindings,
  idGen: () => string = newSubmissionId,
): CanonicalAction {
  const sessionId = asNonEmptyString(method === "session.workspace.move" ? params.session_key : params.session_id);
  const profile = asNonEmptyString(params.profile);
  if (sessionId && !profile && tracker.hasAmbiguousProfile(sessionId)) {
    throw new Error("存在同名跨档案会话，缺少明确的 profile 参数，已拒绝请求。");
  }
  const meta = sessionId ? tracker.getSession(sessionId, profile) : undefined;
  const effectiveProfile = profile ?? meta?.profile;

  switch (method) {
    case "session.create": {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue;
        if (key === "reasoning_effort") {
          out.reasoning = value;
        } else if (key === "source") {
          out.source = value === "desktop" ? "gui" : value;
        } else if (key === "cols" || key === "parent_session_id" || key === "messages") {
          // Legacy-only keys rejected by CanonicalCreateParams (extra="forbid").
          continue;
        } else {
          out[key] = value;
        }
      }
      if (!out.source) out.source = "gui";
      return { kind: "send", method: "session.create", params: out };
    }

    case "session.resume": {
      const hasReplayCursor =
        typeof params.since_seq === "number" ||
        params.since_session_id !== undefined ||
        params.epoch !== undefined;
      if (hasReplayCursor && sessionId) {
        return {
          kind: "resume-with-replay",
          sessionId,
          profile: effectiveProfile,
          lastSequence: typeof params.since_seq === "number" ? Math.max(0, params.since_seq) : 0,
          // Always prefer the session-scoped replay_epoch from prior session.resume;
          // process-wide gateway.ready epochs differ and cause Core to reject replay.
          replayEpoch: meta?.replayEpoch ?? asNonEmptyString(params.epoch),
        };
      }
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(params)) {
        if (
          value === undefined ||
          key === "profile" ||
          key === "desktop_viewing" ||
          key === "since_seq" ||
          key === "since_session_id" ||
          key === "epoch"
        ) {
          continue;
        }
        out[key] = value;
      }
      if (effectiveProfile) out.profile = effectiveProfile;
      if (out.omit_messages === undefined) out.omit_messages = true;
      return { kind: "send", method: "session.resume", params: out };
    }

    case "sessions.watch": {
      const rawProfiles = params.profiles;
      const hasAllProfiles = rawProfiles === "all";
      if (rawProfiles !== undefined && rawProfiles !== null && !hasAllProfiles) {
        throw new Error("sessions.watch 的 profiles 仅支持 \"all\"。");
      }
      if (hasAllProfiles && profile) {
        throw new Error("sessions.watch 的 profile 与 profiles 不能同时指定。");
      }
      if (hasAllProfiles) {
        return { kind: "send", method: "sessions.watch", params: { profiles: "all" } };
      }
      return {
        kind: "send",
        method: "sessions.watch",
        params: profile ? { profile } : {},
      };
    }

    case "sessions.unwatch": {
      return { kind: "send", method: "sessions.unwatch", params: {} };
    }

    case "session.fork_local": {
      const requestId = typeof params.request_id === "string" ? params.request_id : "";
      if (!sessionId) throw new Error("创建桌面分支缺少 session_id。");
      if (requestId.length < 1 || requestId.length > 240) {
        throw new Error("创建桌面分支需要 1 至 240 字符的 request_id。");
      }
      return {
        kind: "send",
        method: "session.fork_local",
        params: {
          session_id: sessionId,
          request_id: requestId,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "prompt.submit": {
      const submissionId =
        asNonEmptyString(params.submission_id) ??
        asNonEmptyString(params.input_id) ??
        asNonEmptyString(params.client_message_id) ??
        idGen();
      const out: Record<string, unknown> = {
        session_id: params.session_id,
        text: params.text,
        submission_id: submissionId,
      };
      if (effectiveProfile) out.profile = effectiveProfile;
      if (params.queued === true) out.queued = true;
      const explicitAttachments = Array.isArray(params.attachments) ? params.attachments : [];
      if (explicitAttachments.length > 0) {
        out.attachments = explicitAttachments;
      } else if (Array.isArray(params.images) && params.images.length > 0) {
        const mapped = params.images
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((filePath) => ({ path: filePath, mime: mimeFromAttachmentPath(filePath) }));
        if (mapped.length > 0) {
          out.attachments = mapped;
        }
      }
      for (const passthroughKey of [
        "display_kind",
        "title_preview",
        "clarify_batch",
        "voice_turn",
        "voice_context",
        "voice_aside",
        "interrupted",
      ] as const) {
        if (params[passthroughKey] !== undefined) out[passthroughKey] = params[passthroughKey];
      }
      const guardedRoute = resolveGuardedExpectedRoute(params.expected_route, {
        describeState: tracker.describeState,
        hasRouteGuard: tracker.hasCapability(ROUTE_GUARD_CAPABILITY),
      });
      if (guardedRoute) out.expected_route = guardedRoute;
      return { kind: "send", method: "prompt.submit", params: out };
    }

    case "prompt.replace_queued": {
      const out: Record<string, unknown> = { ...params };
      if (effectiveProfile && !asNonEmptyString(out.profile)) {
        out.profile = effectiveProfile;
      }
      const guardedRoute = resolveGuardedExpectedRoute(out.expected_route, {
        describeState: tracker.describeState,
        hasRouteGuard: tracker.hasCapability(ROUTE_GUARD_CAPABILITY),
      });
      if (guardedRoute) out.expected_route = guardedRoute;
      else delete out.expected_route;
      return { kind: "send", method: "prompt.replace_queued", params: out };
    }

    case "session.mutate": {
      const out: Record<string, unknown> = { ...params };
      if (effectiveProfile && !asNonEmptyString(out.profile)) {
        out.profile = effectiveProfile;
      }
      if (out.operation === "rewind") {
        const payload = asRecord(out.payload) ?? {};
        const guardedRoute = resolveGuardedExpectedRoute(payload.expected_route, {
          describeState: tracker.describeState,
          hasRouteGuard: tracker.hasCapability(ROUTE_GUARD_CAPABILITY),
        });
        if (guardedRoute) {
          out.payload = { ...payload, expected_route: guardedRoute };
        } else if ("expected_route" in payload) {
          const { expected_route: _dropped, ...rest } = payload;
          out.payload = rest;
        }
      }
      return { kind: "send", method: "session.mutate", params: out };
    }

    case "session.interrupt": {
      const gen = asInt(params.execution_generation) ?? meta?.executionGeneration ?? 0;
      return {
        kind: "send",
        method: "session.interrupt",
        params: {
          session_id: params.session_id,
          execution_generation: gen,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
          ...(params.hold_queue === true ? { hold_queue: true } : {}),
        },
      };
    }

    case "session.retry_now": {
      return {
        kind: "send",
        method: "session.retry_now",
        params: {
          session_id: params.session_id,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "session.redirect":
    case "session.steer": {
      const gen = asInt(params.execution_generation) ?? meta?.executionGeneration ?? 0;
      return {
        kind: "send",
        method,
        params: {
          session_id: params.session_id,
          text: params.text,
          execution_generation: gen,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "approval.respond":
    case "clarify.respond": {
      const promptId = promptRequestId(params);
      if (!promptId) throw new Error("缺少待处理请求的编号");
      const promptMeta = meta?.prompts.get(promptId);
      // An answer belongs to this prompt, never to the session's latest turn.
      const gen = asInt(params.execution_generation) ?? promptMeta?.executionGeneration;
      if (gen === undefined || gen < 1 || (promptMeta &&
        (method !== `${promptMeta.kind}.respond` || gen !== promptMeta.executionGeneration))) {
        throw new Error("无法确认这张卡片所属的回合，请重新打开对话后再试。");
      }
      return {
        kind: "send",
        method,
        params: {
          session_id: params.session_id,
          execution_generation: gen,
          prompt_id: promptId,
          ...(method === "approval.respond"
            ? { choice: normalizeApprovalChoice(params.choice, promptMeta?.choices) }
            : { answer: typeof params.answer === "string" ? params.answer : "" }),
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "session.detach": {
      if (sessionId && meta?.subscriptionId) {
        return {
          kind: "send",
          method: "session.detach",
          params: {
            session_id: sessionId,
            subscription_id: meta.subscriptionId,
            ...(effectiveProfile ? { profile: effectiveProfile } : {}),
          },
        };
      }
      return { kind: "noop", result: { ok: true, detached: false } };
    }

    case "session.close": {
      if (sessionId && meta?.subscriptionId) {
        return {
          kind: "send",
          method: "session.detach",
          params: {
            session_id: sessionId,
            subscription_id: meta.subscriptionId,
            end_reason: "client_close",
            ...(effectiveProfile ? { profile: effectiveProfile } : {}),
          },
        };
      }
      return { kind: "noop", result: { ok: true, closed: true } };
    }

    case "session.stats":
    case "session.context_inventory":
    case "session.context_breakdown":
      return { kind: "send", method, params: effectiveProfile ? { ...params, profile: effectiveProfile } : params };

    case "session.usage": {
      return {
        kind: "send",
        method: "session.stats",
        params: {
          session_id: params.session_id,
          ...(effectiveProfile ? { profile: effectiveProfile } : {}),
        },
      };
    }

    case "session.title": {
      const title = asNonEmptyString(params.title);
      if (!title) {
        return { kind: "noop", result: { session_key: sessionId ?? "" } };
      }
      if (!sessionId) return { kind: "passthrough" };
      return {
        kind: "mutate",
        sessionId,
        operation: "rename",
        payload: { title },
        profile: effectiveProfile,
        needsGeneration: false,
      };
    }

    case "session.cwd.set":
    case "session.workspace.move": {
      const cwd = asNonEmptyString(params.cwd);
      if (!sessionId || !cwd) throw new Error("更改工作目录需要对话 ID 和文件夹路径。");
      return {
        kind: "mutate",
        sessionId,
        operation: "workspace",
        payload: { cwd },
        profile: effectiveProfile,
        needsGeneration: true,
      };
    }

    case "session.compress": {
      if (!sessionId) return { kind: "passthrough" };
      const focus = asNonEmptyString(params.focus_topic);
      return {
        kind: "mutate",
        sessionId,
        operation: "compress",
        payload: focus ? { focus } : {},
        profile: effectiveProfile,
        needsGeneration: true,
      };
    }

    case "config.set": {
      const key = asNonEmptyString(params.key);
      if (!sessionId || (key !== "model" && key !== "reasoning")) {
        return { kind: "passthrough" };
      }
      if (key === "reasoning") {
        const value = asNonEmptyString(params.value) ?? "";
        return {
          kind: "mutate",
          sessionId,
          operation: "reasoning",
          payload: { effort: value || null },
          profile: effectiveProfile,
          needsGeneration: true,
        };
      }
      // key === "model": prefer structured { model, provider } directly; fall back to
      // legacy string value parsing only when callers haven't passed structured fields.
      const structuredModel = asNonEmptyString(params.model);
      const structuredProvider = asNonEmptyString(params.provider);
      const parsed = structuredModel
        ? { model: structuredModel, provider: structuredProvider }
        : parseProviderModelValue(asNonEmptyString(params.value) ?? "");
      const effectiveProvider = structuredProvider ?? parsed.provider;
      const confirmToken =
        params.confirm_expensive_model === true
          ? asNonEmptyString(params.confirm) ?? meta?.confirmTokens.get("model")
          : asNonEmptyString(params.confirm);
      return {
        kind: "mutate",
        sessionId,
        operation: "model",
        payload: {
          model: parsed.model,
          ...(effectiveProvider ? { provider: effectiveProvider } : {}),
          ...(confirmToken ? { confirm: confirmToken } : {}),
        },
        profile: effectiveProfile,
        needsGeneration: true,
      };
    }

    default:
      return { kind: "passthrough" };
  }
}

/**
 * Normalize a canonical RPC result into the shape existing UI callers expect.
 */
export function normalizeCanonicalResult(
  originalMethod: string,
  rawResult: unknown,
  originalParams: Record<string, unknown>,
): unknown {
  const rec = asRecord(rawResult);
  if (!rec) return rawResult;

  if (originalMethod === "prompt.submit") {
    const clientMessageId =
      asNonEmptyString(rec.request_id) ??
      asNonEmptyString(originalParams.client_message_id) ??
      asNonEmptyString(originalParams.submission_id);
    return {
      ...rec,
      ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
    };
  }

  if (originalMethod === "session.resume") {
    const stored = asNonEmptyString(rec.stored_session_id) ?? asNonEmptyString(rec.session_id);
    const prompts = pendingPrompts(rec.prompts);
    const pendingClarify = rec.pending_clarify ?? prompts?.find((item) => item.kind === "clarify");
    return {
      ...rec,
      ...(stored && !rec.resumed ? { resumed: stored } : {}),
      ...(prompts && { pending_prompts: prompts }),
      ...(pendingClarify !== undefined ? { pending_clarify: pendingClarify } : {}),
    };
  }

  if (originalMethod === "session.usage" || originalMethod === "session.stats") {
    // session.stats is flat. Keep RouteView and counters intact, including
    // zero compressions, and omit a cold runtime's null context_length.
    return {
      ...rec,
      context_used: rec.context_used ?? asInt(rec.context_tokens),
      context_max: rec.context_max ?? asInt(rec.context_length),
      compressions: rec.compressions ?? asInt(rec.compression_count),
    };
  }

  if (originalMethod === "session.compress" && rec.operation === "compress") {
    // Read-only reports carry status and lines. A committed mutation carries
    // the new revision and summary, but may omit the status.
    return { ...rec, status: rec.status ?? (rec.revision !== undefined ? "compressed" : undefined) };
  }

  if (originalMethod === "session.title") {
    return {
      ...rec,
      title: asNonEmptyString(rec.title) ?? asNonEmptyString(originalParams.title),
      session_key: asNonEmptyString(rec.session_id) ?? asNonEmptyString(originalParams.session_id),
    };
  }

  if (originalMethod === "config.set" && originalParams.key === "model") {
    return {
      ...rec,
      key: "model",
      value:
        asNonEmptyString(rec.model) ??
        asNonEmptyString(originalParams.model) ??
        asNonEmptyString(originalParams.value),
      ...(rec.status === "confirmation_required" ? { confirm_required: true } : {}),
      ...(rec.status === "deferred" ? { deferred: true } : {}),
    };
  }

  if (originalMethod === "config.set" && originalParams.key === "reasoning") {
    return {
      ...rec,
      key: "reasoning",
      value: asNonEmptyString(originalParams.value),
    };
  }

  return rawResult;
}
