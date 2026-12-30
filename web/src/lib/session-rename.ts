import {
  assertConnectionFence,
  captureConnectionFence,
  isConnectionFenceValid,
  isConnectionSwitchedError,
} from "@/lib/connection-fence";
import { rememberSessionTitleOverride } from "@/lib/session-ui-state";
import { resolveGatewaySessionId } from "@/lib/session-map";
import { sessionProfileOf } from "@/lib/session-profile";

import { JsonRpcGatewayError } from "@hermes/gateway-client";
import { GatewayRpcError } from "@/lib/gateway-client-types";

const SESSION_NOT_FOUND_ZH_RE = /找不到.{0,4}(?:会话|对话)|未找到.{0,4}(?:会话|对话)|(?:会话|对话)不存在/;

function isSessionNotFoundError(error: unknown): boolean {
  if (error instanceof GatewayRpcError || error instanceof JsonRpcGatewayError) {
    const data = error.data as { reason?: unknown } | undefined;
    if (data?.reason === "session_not_found") return true;
  }
  if (!(error instanceof Error)) return false;
  const msg = error.message;
  return msg.toLowerCase().includes("session not found") || SESSION_NOT_FOUND_ZH_RE.test(msg);
}

export interface RenameDeps {
  setSessionTitle: (
    gatewaySessionId: string,
    title: string,
    ownerProfile?: string | null,
  ) => Promise<string | undefined>;
  resumeSession: (persistentSessionId: string, ownerProfile?: string | null) => Promise<string>;
}

/**
 * Persist a new title for a session.
 *
 * Tries the live gateway first; if that session no longer exists, attempts to
 * resume it and retry. Always writes the title to the local override store
 * scoped by `(connection, profile, session_id)` — ONLY if the originating
 * connection fence is still valid (dropping late replies after a host switch).
 *
 * `profile` 是这个对话所属的档案（列表行上的）。同一个 id 可能在几个档案里（导入备份）：
 * 已经连着的网关会话属于别的档案时不用它，按这个档案重新恢复，且首调与重试都显式透传档案。
 */
export async function renameSession(
  persistentSessionId: string,
  newTitle: string,
  deps: RenameDeps,
  profile?: string | null,
): Promise<string> {
  const cleanTitle = newTitle.trim();
  if (!cleanTitle) throw new Error("请输入对话名称");

  const fence = captureConnectionFence();
  assertConnectionFence(fence, { checkAttachmentGen: true });

  const owner = profile?.trim() || undefined;
  const mapped = resolveGatewaySessionId(
    persistentSessionId,
    (id) => !owner || sessionProfileOf(id) === owner,
  );
  const initialSessionId = mapped ?? persistentSessionId;
  let savedTitle: string | undefined;

  const callSetTitle = (sid: string) => {
    assertConnectionFence(fence, { checkAttachmentGen: true });
    return owner !== undefined
      ? deps.setSessionTitle(sid, cleanTitle, owner)
      : deps.setSessionTitle(sid, cleanTitle);
  };

  try {
    savedTitle = await callSetTitle(initialSessionId);
  } catch (error) {
    if (isConnectionSwitchedError(error) || !isSessionNotFoundError(error)) throw error;
    assertConnectionFence(fence, { checkAttachmentGen: true });
    try {
      const resumedSessionId = await deps.resumeSession(persistentSessionId, owner);
      savedTitle = await callSetTitle(resumedSessionId);
      if (isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
        rememberSessionTitleOverride(resumedSessionId, savedTitle ?? cleanTitle, owner);
      }
    } catch (resumeError) {
      if (isConnectionSwitchedError(resumeError) || !isSessionNotFoundError(resumeError)) {
        throw resumeError;
      }
      savedTitle = cleanTitle;
    }
  }

  if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
    return savedTitle ?? cleanTitle;
  }

  rememberSessionTitleOverride(persistentSessionId, savedTitle ?? cleanTitle, owner);
  if (initialSessionId !== persistentSessionId) {
    rememberSessionTitleOverride(initialSessionId, savedTitle ?? cleanTitle, owner);
  }
  return savedTitle ?? cleanTitle;
}
