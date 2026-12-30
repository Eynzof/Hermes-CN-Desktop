import {
  SubagentContinueResult,
  SubagentListResult,
  SubagentRosterResult,
  SubagentTailResult,
  SubagentTranscriptResult,
} from "@hermes/protocol";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { parseGatewayResult } from "@/lib/gateway-result";
import { ensureGatewayRuntime } from "@/lib/gateway-runtime";
import { sessionProfileOf, wireProfile } from "@/lib/session-profile";

export const SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE =
  "当前内核版本暂不支持直接续聊已结束的子会话，请在主会话中继续追问。";

function sessionWireProfile(sessionId: string, profile?: string | null): string | undefined {
  const explicit = profile?.trim();
  return wireProfile(explicit || sessionProfileOf(sessionId));
}

function isUnsupportedRpcError(error: unknown): boolean {
  if (error instanceof GatewayRpcError && error.code === -32601) return true;
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /unknown method|method not found|-32601/i.test(raw);
}

export async function requestSubagentList(
  sessionId: string,
  ownerProfile?: string | null,
): Promise<SubagentListResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, ownerProfile);
  return parseGatewayResult(
    SubagentListResult,
    await getGatewayClient().request(
      "subagent.list",
      {
        session_id: sessionId,
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 10_000 },
    ),
    "subagent.list",
  );
}

export async function requestSubagentRoster(
  profileName?: string | null,
): Promise<SubagentRosterResult> {
  ensureGatewayRuntime();
  const profile = wireProfile(profileName);
  return parseGatewayResult(
    SubagentRosterResult,
    await getGatewayClient().request(
      "subagent.roster",
      profile ? { profile } : {},
      { timeoutMs: 10_000 },
    ),
    "subagent.roster",
  );
}

export async function requestSubagentTail(
  sessionId: string,
  subagentId: string,
  ownerProfile?: string | null,
): Promise<SubagentTailResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, ownerProfile);
  return parseGatewayResult(
    SubagentTailResult,
    await getGatewayClient().request(
      "subagent.tail",
      {
        session_id: sessionId,
        subagent_id: subagentId,
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 10_000 },
    ),
    "subagent.tail",
  );
}

export interface SubagentTranscriptRequestOptions {
  cursor?: string | null;
  limit?: number;
  order?: "oldest" | "latest";
  profile?: string | null;
}

export async function requestSubagentTranscript(
  sessionId: string,
  subagentId: string,
  options?: SubagentTranscriptRequestOptions,
): Promise<SubagentTranscriptResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, options?.profile);
  return parseGatewayResult(
    SubagentTranscriptResult,
    await getGatewayClient().request(
      "session.transcript",
      {
        session_id: sessionId,
        subagent_id: subagentId,
        ...(options?.cursor ? { cursor: options.cursor } : {}),
        ...(typeof options?.limit === "number" ? { limit: options.limit } : {}),
        ...(options?.order ? { order: options.order } : {}),
        ...(profile ? { profile } : {}),
      },
      { timeoutMs: 15_000 },
    ),
    "session.transcript",
  );
}

export async function requestSubagentContinue(
  sessionId: string,
  subagentId: string,
  text: string,
  ownerProfile?: string | null,
): Promise<SubagentContinueResult> {
  ensureGatewayRuntime();
  const profile = sessionWireProfile(sessionId, ownerProfile);
  try {
    return parseGatewayResult(
      SubagentContinueResult,
      await getGatewayClient().request(
        "subagent.continue",
        {
          session_id: sessionId,
          subagent_id: subagentId,
          text,
          ...(profile ? { profile } : {}),
        },
        { timeoutMs: 15_000 },
      ),
      "subagent.continue",
    );
  } catch (error) {
    if (isUnsupportedRpcError(error)) {
      return {
        status: "rejected",
        subagent_id: subagentId,
        error: SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE,
        unsupported: true,
      };
    }
    throw error;
  }
}
