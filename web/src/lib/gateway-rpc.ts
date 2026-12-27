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
  SessionUsageResult,
  SlashCompletionResult,
  SlashExecResult,
  SubagentInterruptResult,
  SubagentSteerResult,
} from "@hermes/protocol";
import { MODEL_OPTIONS_SLUG_FILTER } from "@/lib/cn-provider-slugs";
import { getGatewayClient } from "@/lib/gateway-client";
import { parseGatewayResult } from "@/lib/gateway-result";
import { ensureGatewayRuntime } from "@/lib/gateway-runtime";
import { getCachedModelOptions } from "@/lib/model-options-cache";
import { sessionProfileOf, wireProfile } from "@/lib/session-profile";

/**
 * Stateless JSON-RPC helpers over the Gateway WebSocket.
 *
 * Unlike `useGateway()`, calling these functions does not subscribe any React
 * component to Jotai atoms or trigger hook re-renders. `useGateway()` delegates
 * its stateless RPC methods here so both React and non-React callers share one
 * typed, schema-validated protocol surface.
 */

export async function requestSessionUsage(sessionId: string): Promise<SessionUsageResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId);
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
): Promise<SessionCompressResult> {
  ensureGatewayRuntime();
  const focus = focusTopic?.trim();
  const profile = sessionWireProfile(sessionId);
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
  opts?: { sessionId?: string; cwd?: string },
): Promise<SlashCompletionResult> {
  ensureGatewayRuntime();
  const params: { word: string; session_id?: string; cwd?: string; profile?: string } = { word };
  if (opts?.sessionId) {
    params.session_id = opts.sessionId;
    const profile = sessionWireProfile(opts.sessionId);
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
  // Always prefer the session's registered owner profile over any ambient active
  // profile so cross-profile chats stage images/files on the owning subscription (#5).
  return wireProfile(sessionProfileOf(sessionId) ?? profile);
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
  value: string;
  confirm_expensive_model?: boolean;
}): Promise<ConfigSetResult> {
  ensureGatewayRuntime();
  return parseGatewayResult(
    ConfigSetResult,
    await getGatewayClient().request("config.set", params),
    "config.set",
  );
}

export async function requestSubagentSteer(
  sessionId: string,
  subagentId: string,
  text: string,
) {
  const profile = sessionWireProfile(sessionId);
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
) {
  const profile = sessionWireProfile(sessionId);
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

export async function requestClarifyRespond(params: {
  session_id: string;
  request_id: string;
  answer: string;
  question_id?: string;
}): Promise<{ remaining?: unknown } | null> {
  return getGatewayClient().request<{ remaining?: unknown } | null>("clarify.respond", params);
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
