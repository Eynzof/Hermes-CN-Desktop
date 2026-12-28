import type { ReasoningEffort } from "@/lib/reasoning-effort";

export interface SessionCreateParams extends Record<string, unknown> {
  cwd?: string;
  reasoning_effort?: ReasoningEffort;
  model?: string;
  provider?: string;
}

export interface SessionCreateModelSelection {
  model?: string | null;
  provider?: string | null;
}

/**
 * Build the `session.create` RPC params for a fresh chat.
 *
 * The backend bakes the composer's model/provider/effort into the session as
 * per-session policy/overrides so the first turn's agent is built with the
 * exact route and thinking-effort shown in the Composer instead of falling back
 * to backend defaults.
 */
export function sessionCreateParams(
  cwd?: string,
  reasoningEffort?: ReasoningEffort | null,
  modelSelection?: SessionCreateModelSelection | null,
): SessionCreateParams {
  const cleanCwd = cwd?.trim();
  const cleanModel = modelSelection?.model?.trim();
  const cleanProvider = modelSelection?.provider?.trim();
  return {
    ...(cleanCwd ? { cwd: cleanCwd } : {}),
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    ...(cleanModel ? { model: cleanModel } : {}),
    ...(cleanModel && cleanProvider ? { provider: cleanProvider } : {}),
  };
}
