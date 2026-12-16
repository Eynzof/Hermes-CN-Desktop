import { rememberSessionTitleOverride } from "@/lib/session-ui-state";
import { resolveGatewaySessionId } from "@/lib/session-map";
import { sessionProfileOf } from "@/lib/session-profile";

function isSessionNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes("session not found");
}

export interface RenameDeps {
  setSessionTitle: (gatewaySessionId: string, title: string) => Promise<string | undefined>;
  resumeSession: (persistentSessionId: string, ownerProfile?: string | null) => Promise<string>;
}

/**
 * Persist a new title for a session.
 *
 * Tries the live gateway first; if that session no longer exists, attempts to
 * resume it and retry. Always writes the title to the local override store so
 * the UI reflects the change even if the gateway can't be reached.
 *
 * `profile` 是这个对话所属的档案（列表行上的）。同一个 id 可能在几个档案里（导入备份）：
 * 已经连着的网关会话属于别的档案时不用它，按这个档案重新恢复。
 */
export async function renameSession(
  persistentSessionId: string,
  newTitle: string,
  deps: RenameDeps,
  profile?: string | null,
): Promise<string> {
  const cleanTitle = newTitle.trim();
  if (!cleanTitle) throw new Error("请输入对话名称");

  const owner = profile?.trim() || undefined;
  const mapped = resolveGatewaySessionId(persistentSessionId);
  const initialSessionId = mapped && (!owner || sessionProfileOf(mapped) === owner) ? mapped : persistentSessionId;
  let savedTitle: string | undefined;

  try {
    savedTitle = await deps.setSessionTitle(initialSessionId, cleanTitle);
  } catch (error) {
    if (!isSessionNotFoundError(error)) throw error;
    try {
      const resumedSessionId = await deps.resumeSession(persistentSessionId, owner);
      savedTitle = await deps.setSessionTitle(resumedSessionId, cleanTitle);
      rememberSessionTitleOverride(resumedSessionId, savedTitle ?? cleanTitle);
    } catch (resumeError) {
      if (!isSessionNotFoundError(resumeError)) throw resumeError;
      savedTitle = cleanTitle;
    }
  }

  rememberSessionTitleOverride(persistentSessionId, savedTitle ?? cleanTitle);
  if (initialSessionId !== persistentSessionId) {
    rememberSessionTitleOverride(initialSessionId, savedTitle ?? cleanTitle);
  }
  return savedTitle ?? cleanTitle;
}
