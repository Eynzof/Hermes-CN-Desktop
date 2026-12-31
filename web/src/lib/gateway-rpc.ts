import {
  ApprovalSaveRuleResult,
  CommandDispatchResult,
  CommandsCatalogResult,
  ConfigSetResult,
  FileAttachResult,
  ImageAttachResult,
  InputDetectDropResult,
  ModelOptionsResult,
  ProviderModelsListResult,
  ProviderProbeResult,
  SessionCompressResult,
  SessionRedirectResult,
  SessionRetryNowResult,
  type SessionSwarmMode,
  SessionSwarmModeConfigResult,
  SessionTitleResult,
  SessionUsageResult,
  SessionYoloConfigResult,
  SlashCompletionResult,
  SlashExecResult,
  SubagentInterruptAllResult,
  SubagentInterruptResult,
  SubagentSteerResult,
} from "@hermes/protocol";
import { MODEL_OPTIONS_SLUG_FILTER } from "@/lib/cn-provider-slugs";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { parseGatewayResult } from "@/lib/gateway-result";
import { ensureGatewayRuntime } from "@/lib/gateway-runtime";
import { getCachedModelOptions } from "@/lib/model-options-cache";
import { buildGatewayModelConfigValue } from "@/lib/provider-id";
import { sessionProfileOf, wireProfile } from "@/lib/session-profile";

/**
 * Stateless JSON-RPC helpers over the Gateway WebSocket.
 *
 * Unlike `useGateway()`, calling these functions does not subscribe any React
 * component to Jotai atoms or trigger hook re-renders. `useGateway()` delegates
 * its stateless RPC methods here so both React and non-React callers share one
 * typed, schema-validated protocol surface.
 */

export async function requestSessionUsage(
  sessionId: string,
  ownerProfile?: string | null,
): Promise<SessionUsageResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, ownerProfile ?? undefined);
  return parseGatewayResult(
    SessionUsageResult,
    await getGatewayClient().request("session.usage", {
      session_id: sessionId,
      ...(profile ? { profile } : {}),
    }),
    "session.usage",
  );
}

export async function requestSessionCompress(
  sessionId: string,
  focusTopic?: string,
  ownerProfile?: string | null,
): Promise<SessionCompressResult> {
  ensureGatewayRuntime();
  const focus = focusTopic?.trim();
  const profile = sessionWireProfile(sessionId, ownerProfile ?? undefined);
  return parseGatewayResult(
    SessionCompressResult,
    await getGatewayClient().request(
      "session.compress",
      {
        session_id: sessionId,
        ...(focus ? { focus_topic: focus } : {}),
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 180_000 },
    ),
    "session.compress",
  );
}

export async function requestModelOptions(
  sessionId?: string,
  profileName?: string | null,
): Promise<ModelOptionsResult> {
  ensureGatewayRuntime();
  const profile = sessionId
    ? sessionWireProfile(sessionId, profileName ?? undefined)
    : wireProfile(profileName);
  return getCachedModelOptions(
    sessionId ?? (profile ? `profile:${profile}` : undefined),
    async () =>
      parseGatewayResult(
        ModelOptionsResult,
        await getGatewayClient().request("model.options", {
          slug_filter: MODEL_OPTIONS_SLUG_FILTER,
          ...(sessionId ? { session_id: sessionId } : {}),
          ...(profile ? { profile } : {}),
        }),
        "model.options",
      ),
  );
}

export async function requestCompleteSlash(text: string): Promise<SlashCompletionResult> {
  ensureGatewayRuntime();
  return parseGatewayResult(
    SlashCompletionResult,
    await getGatewayClient().request("complete.slash", { text }),
    "complete.slash",
  );
}

export async function requestCommandsCatalog(opts?: {
  sessionId?: string;
  cwd?: string;
  profile?: string | null;
}): Promise<CommandsCatalogResult> {
  ensureGatewayRuntime();
  const profile = opts?.sessionId
    ? sessionWireProfile(opts.sessionId, opts.profile ?? undefined)
    : wireProfile(opts?.profile);
  // Core `CommandsCatalogParams` and canonical `discover_commands` allow only
  // `session_id` and `profile` (forbidding `cwd`; project skills resolve from
  // the session's workspace on Core).
  return parseGatewayResult(
    CommandsCatalogResult,
    await getGatewayClient().request("commands.catalog", {
      ...(opts?.sessionId ? { session_id: opts.sessionId } : {}),
      ...(profile ? { profile } : {}),
    }),
    "commands.catalog",
  );
}

export async function requestExecSlashCommand(
  sessionId: string,
  command: string,
  opts?: { profile?: string | null },
): Promise<SlashExecResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, opts?.profile ?? undefined);
  return parseGatewayResult(
    SlashExecResult,
    await getGatewayClient().request(
      "slash.exec",
      {
        session_id: sessionId,
        command,
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 120_000 },
    ),
    "slash.exec",
  );
}

export async function requestCompletePath(
  word: string,
  opts?: { sessionId?: string; cwd?: string; profile?: string | null },
): Promise<SlashCompletionResult> {
  ensureGatewayRuntime();
  const params: { word: string; session_id?: string; cwd?: string; profile?: string } = { word };
  if (opts?.sessionId) {
    params.session_id = opts.sessionId;
    const profile = sessionWireProfile(opts.sessionId, opts.profile ?? undefined);
    if (profile) params.profile = profile;
  } else {
    const profile = wireProfile(opts?.profile);
    if (profile) params.profile = profile;
  }
  if (opts?.cwd) params.cwd = opts.cwd;
  return parseGatewayResult(
    SlashCompletionResult,
    await getGatewayClient().request("complete.path", params),
    "complete.path",
  );
}

export async function requestDispatchCommand(
  sessionId: string,
  name: string,
  arg = "",
  profileName?: string | null,
): Promise<CommandDispatchResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, profileName ?? undefined);
  return parseGatewayResult(
    CommandDispatchResult,
    await getGatewayClient().request("command.dispatch", {
      session_id: sessionId,
      name,
      arg,
      ...(profile ? { profile } : {}),
    }),
    "command.dispatch",
  );
}

export async function requestProbeProvider(params: {
  provider: string;
  api_key?: string;
  base_url?: string;
  api_mode?: string;
  timeout_ms?: number;
}): Promise<ProviderProbeResult> {
  ensureGatewayRuntime();
  return parseGatewayResult(
    ProviderProbeResult,
    await getGatewayClient().request("provider.probe", params),
    "provider.probe",
  );
}

export async function requestListProviderModels(params: {
  provider: string;
  profile?: string;
  api_key?: string;
  base_url?: string;
  api_mode?: string;
  timeout_ms?: number;
}): Promise<ProviderModelsListResult> {
  ensureGatewayRuntime();
  return parseGatewayResult(
    ProviderModelsListResult,
    await getGatewayClient().request("provider.models", params),
    "provider.models",
  );
}

export async function requestSaveExpiredApprovalRule(
  sessionId: string,
  requestId: string,
  opts?: { profile?: string | null },
): Promise<ApprovalSaveRuleResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, opts?.profile ?? undefined);
  return parseGatewayResult(
    ApprovalSaveRuleResult,
    await getGatewayClient().request("approval.save_rule", {
      session_id: sessionId,
      request_id: requestId,
      ...(profile ? { profile } : {}),
    }),
    "approval.save_rule",
  );
}

function sessionWireProfile(sessionId: string, profile?: string): string | undefined {
  // Explicit caller-captured ownerProfile ALWAYS takes precedence over the global
  // sessionProfileOf registry (which can be overwritten when equal session IDs exist
  // in multiple profiles, H192 P0-5).
  const explicit = profile?.trim();
  return wireProfile(explicit || sessionProfileOf(sessionId));
}

export async function requestAttachImage(
  sessionId: string,
  path: string,
  profile?: string,
): Promise<ImageAttachResult> {
  ensureGatewayRuntime();
  const wired = sessionWireProfile(sessionId, profile);
  return parseGatewayResult(
    ImageAttachResult,
    await getGatewayClient().request("image.attach", {
      session_id: sessionId,
      path,
      ...(wired ? { profile: wired } : {}),
    }),
    "image.attach",
  );
}

export async function requestAttachImageBytes(
  sessionId: string,
  contentBase64: string,
  filename?: string,
  profile?: string,
): Promise<ImageAttachResult> {
  ensureGatewayRuntime();
  const wired = sessionWireProfile(sessionId, profile);
  return parseGatewayResult(
    ImageAttachResult,
    await getGatewayClient().request("image.attach_bytes", {
      session_id: sessionId,
      content_base64: contentBase64,
      ...(filename ? { filename } : {}),
      ...(wired ? { profile: wired } : {}),
    }),
    "image.attach_bytes",
  );
}

export async function requestAttachFile(
  sessionId: string,
  path?: string,
  dataUrl?: string,
  name?: string,
  profile?: string,
): Promise<FileAttachResult> {
  ensureGatewayRuntime();
  const wired = sessionWireProfile(sessionId, profile);
  return parseGatewayResult(
    FileAttachResult,
    await getGatewayClient().request("file.attach", {
      session_id: sessionId,
      ...(path ? { path } : {}),
      ...(dataUrl ? { data_url: dataUrl } : {}),
      ...(name ? { name } : {}),
      ...(wired ? { profile: wired } : {}),
    }),
    "file.attach",
  );
}

export async function requestDetectDroppedPath(
  sessionId: string,
  path: string,
  profile?: string,
): Promise<InputDetectDropResult> {
  ensureGatewayRuntime();
  const wired = sessionWireProfile(sessionId, profile);
  return parseGatewayResult(
    InputDetectDropResult,
    await getGatewayClient().request("input.detect_drop", {
      session_id: sessionId,
      text: path,
      ...(wired ? { profile: wired } : {}),
    }),
    "input.detect_drop",
  );
}

/**
 * Makes sure a session's agent build has started, without waiting for it. Every supported Core starts
 * it on `image.detach`, and detaching a path that was never attached changes nothing else.
 */
export async function requestAgentBuildStart(sessionId: string, profile?: string): Promise<void> {
  ensureGatewayRuntime();
  if (getGatewayClient().isCanonicalGateway) return;
  const wired = sessionWireProfile(sessionId, profile);
  // Not this caller's failure to report: the `config.set` that follows says so if the session is gone.
  await getGatewayClient()
    .request("image.detach", {
      session_id: sessionId,
      path: "-",
      ...(wired ? { profile: wired } : {}),
    })
    .catch(() => undefined);
}

export async function requestConfigSet(params: {
  session_id?: string;
  key: string;
  value?: string;
  model?: string;
  provider?: string;
  profile?: string | null;
  confirm?: string;
  confirm_expensive_model?: boolean;
}): Promise<ConfigSetResult> {
  ensureGatewayRuntime();
  const wiredProfile = params.session_id
    ? sessionWireProfile(params.session_id, params.profile ?? undefined)
    : wireProfile(params.profile);
  const { profile: _rawProfile, ...rest } = params;
  return parseGatewayResult(
    ConfigSetResult,
    await getGatewayClient().request("config.set", {
      ...rest,
      ...(wiredProfile ? { profile: wiredProfile } : {}),
    }),
    "config.set",
  );
}

/**
 * Switch a session's model.
 * - Canonical `hermes-gateway-v1`: sends ONE structured `{ model, provider, profile, confirm }`
 *   mutation (no `"<model> --provider <p>"` string encoding, no double-fire).
 * - Legacy standalone `tui_gateway`: preserves the `image.detach` + repeat `config.set`
 *   guard against cold-agent build races (P-095).
 */
export async function requestSetSessionModel(
  sessionId: string,
  model: string,
  provider?: string,
  confirmed = false,
  ownerProfile?: string | null,
): Promise<ConfigSetResult> {
  ensureGatewayRuntime();
  if (getGatewayClient().isCanonicalGateway) {
    return await requestConfigSet({
      session_id: sessionId,
      key: "model",
      model,
      ...(provider ? { provider } : {}),
      ...(ownerProfile ? { profile: ownerProfile } : {}),
      ...(confirmed ? { confirm_expensive_model: true } : {}),
    });
  }
  const value = buildGatewayModelConfigValue(model, provider);
  const pick = {
    session_id: sessionId,
    key: "model",
    value,
    ...(ownerProfile ? { profile: ownerProfile } : {}),
    ...(confirmed ? { confirm_expensive_model: true } : {}),
  };
  const first = await requestConfigSet(pick);
  let result = first;
  if (!first.confirm_required && !first.deferred) {
    await requestAgentBuildStart(sessionId, ownerProfile ?? undefined);
    result = await requestConfigSet(pick);
    if (result.deferred === false) {
      const queued = result;
      result = await requestConfigSet(pick).catch((error: { code?: unknown } | undefined) => {
        if (error?.code !== 5032) throw error;
        return queued;
      });
    }
    result = { ...result, warning: result.warning || first.warning };
  }
  return result;
}

export async function requestSessionTitle(
  sessionId: string,
  title?: string,
  ownerProfile?: string | null,
): Promise<SessionTitleResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, ownerProfile ?? undefined);
  return parseGatewayResult(
    SessionTitleResult,
    await getGatewayClient().request("session.title", {
      session_id: sessionId,
      ...(title ? { title } : {}),
      ...(profile ? { profile } : {}),
    }),
    "session.title",
  );
}

export async function requestGetSessionYolo(
  sessionId: string,
  profile?: string | null,
): Promise<SessionYoloConfigResult> {
  ensureGatewayRuntime();
  const wired = sessionWireProfile(sessionId, profile ?? undefined);
  return parseGatewayResult(
    SessionYoloConfigResult,
    await getGatewayClient().request("config.get", {
      session_id: sessionId,
      key: "yolo",
      ...(wired ? { profile: wired } : {}),
    }),
    "config.get",
  );
}

export async function requestSetSessionYolo(
  sessionId: string,
  enabled?: boolean,
  profile?: string | null,
): Promise<SessionYoloConfigResult> {
  ensureGatewayRuntime();
  const wired = sessionWireProfile(sessionId, profile ?? undefined);
  return parseGatewayResult(
    SessionYoloConfigResult,
    await getGatewayClient().request("config.set", {
      session_id: sessionId,
      key: "yolo",
      ...(enabled !== undefined ? { value: enabled ? "1" : "0" } : {}),
      ...(wired ? { profile: wired } : {}),
    }),
    "config.set",
  );
}

export async function requestSetSessionSwarmMode(
  sessionId: string,
  mode: SessionSwarmMode,
  scope = "session",
  profile?: string | null,
): Promise<SessionSwarmModeConfigResult> {
  ensureGatewayRuntime();
  const wired = sessionWireProfile(sessionId, profile ?? undefined);
  return parseGatewayResult(
    SessionSwarmModeConfigResult,
    await getGatewayClient().request("config.set", {
      session_id: sessionId,
      key: "swarm_mode",
      value: mode,
      scope,
      ...(wired ? { profile: wired } : {}),
    }),
    "config.set",
  );
}

export async function requestRetryNowSession(
  gatewaySessionId: string,
  ownerProfile?: string | null,
): Promise<{ ok: boolean; woke: boolean; unsupported?: boolean }> {
  ensureGatewayRuntime();
  try {
    const profile = sessionWireProfile(gatewaySessionId, ownerProfile ?? undefined);
    const raw = await getGatewayClient().request(
      "session.retry_now",
      { session_id: gatewaySessionId, ...(profile ? { profile } : {}) },
      { timeoutMs: 10_000 },
    );
    const parsed = parseGatewayResult(SessionRetryNowResult, raw, "session.retry_now");
    return { ok: parsed.ok, woke: parsed.woke };
  } catch (error) {
    const isUnsupported =
      (error instanceof GatewayRpcError && error.code === -32601) ||
      /unknown method|method not found|-32601/i.test(
        error instanceof Error ? error.message : String(error),
      );
    if (isUnsupported) return { ok: false, woke: false, unsupported: true };
    console.warn("session.retry_now failed:", error);
    return { ok: false, woke: false };
  }
}

export async function requestRedirectSession(
  gatewaySessionId: string,
  text: string,
  ownerProfile?: string | null,
): Promise<"redirected" | "queued" | "rejected"> {
  ensureGatewayRuntime();
  try {
    const profile = sessionWireProfile(gatewaySessionId, ownerProfile ?? undefined);
    return parseGatewayResult(
      SessionRedirectResult,
      await getGatewayClient().request(
        "session.redirect",
        { session_id: gatewaySessionId, text, ...(profile ? { profile } : {}) },
        { timeoutMs: 10_000 },
      ),
      "session.redirect",
    ).status;
  } catch (error) {
    console.warn("session.redirect failed; keeping the prompt queued:", error);
    return "rejected";
  }
}

export async function requestSubagentSteer(
  sessionId: string,
  subagentId: string,
  text: string,
  ownerProfile?: string | null,
) {
  const profile = sessionWireProfile(sessionId, ownerProfile ?? undefined);
  return parseGatewayResult(
    SubagentSteerResult,
    await getGatewayClient().request("subagent.steer", {
      session_id: sessionId,
      subagent_id: subagentId,
      text,
      ...(profile ? { profile } : {}),
    }),
    "subagent.steer",
  );
}

export async function requestSubagentInterrupt(
  sessionId: string,
  subagentId: string,
  ownerProfile?: string | null,
) {
  const profile = sessionWireProfile(sessionId, ownerProfile ?? undefined);
  return parseGatewayResult(
    SubagentInterruptResult,
    await getGatewayClient().request("subagent.interrupt", {
      session_id: sessionId,
      subagent_id: subagentId,
      ...(profile ? { profile } : {}),
    }),
    "subagent.interrupt",
  );
}

export async function requestSubagentInterruptAll(
  sessionId: string,
  ownerProfile?: string | null,
): Promise<SubagentInterruptAllResult> {
  const profile = sessionWireProfile(sessionId, ownerProfile ?? undefined);
  return parseGatewayResult(
    SubagentInterruptAllResult,
    await getGatewayClient().request("subagent.interrupt_all", {
      session_id: sessionId,
      ...(profile ? { profile } : {}),
    }),
    "subagent.interrupt_all",
  );
}

export {
  SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE,
  requestSubagentContinue,
  requestSubagentList,
  requestSubagentRoster,
  requestSubagentTail,
  requestSubagentTranscript,
  type SubagentTranscriptRequestOptions,
} from "@/lib/subagent-rpc";

export async function requestClarifyRespond(
  card: { sessionId: string; requestId: string; executionGeneration?: number },
  profile: string,
  answer: string,
  questionId?: string,
): Promise<{ remaining?: unknown } | null> {
  const client = getGatewayClient();
  return client.request("clarify.respond", {
    session_id: card.sessionId,
    request_id: card.requestId,
    answer,
    ...(questionId !== undefined ? { question_id: questionId } : {}),
    ...(client.isCanonicalGateway ? { profile, execution_generation: card.executionGeneration } : {}),
  });
}

export async function requestSecretRespond(
  kind: "sudo" | "secret",
  requestId: string,
  answer: string,
): Promise<unknown> {
  const isSudo = kind === "sudo";
  return getGatewayClient().request(isSudo ? "sudo.respond" : "secret.respond", {
    request_id: requestId,
    ...(isSudo ? { password: answer } : { value: answer }),
  });
}
