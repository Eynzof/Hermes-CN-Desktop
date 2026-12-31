import type { ConfigSetResult } from "@hermes/protocol";
import { formatModelConfirmDialog } from "./model-confirm-copy";
import type { ConfirmApi } from "./use-confirm";

export class ModelSelectionCancelled extends Error {
  constructor() {
    super("已取消切换模型，消息没有发送");
    this.name = "ModelSelectionCancelled";
  }
}

type SetModel = (sessionId: string, model: string, provider?: string, confirmed?: boolean) => Promise<ConfigSetResult>;

export interface ConfirmSessionModelOptions {
  /** Profile owner scope so equal session IDs across profiles never share acceptance cache (P0-6). */
  profile?: string | null;
  /** Invoked when the user declines confirmation so cached canonical challenge tokens are invalidated (P0-6). */
  onCancel?: () => void;
}

// Core re-asks for every unconfirmed config.set of a guarded model. Remember
// what the user accepted for this (profile, gatewaySession, model, provider)
// tuple so a later replay in the same profile does not reopen the dialog, while
// never leaking across profiles.
const accepted = new Set<string>();
const acceptedKey = (
  profile: string | null | undefined,
  sessionId: string,
  model: string,
  provider?: string,
) => JSON.stringify([profile?.trim() ?? "", sessionId, model, provider ?? ""]);

/**
 * Applies a model pick to a gateway session, asking the user first when Core
 * flags it as guarded (expensive / unsuitable). Mirrors the official desktop:
 * an unconfirmed pick leaves the session unchanged, an accepted one is re-sent
 * with confirm_expensive_model. Throws ModelSelectionCancelled on cancel.
 */
export async function confirmSessionModel(
  setModel: SetModel,
  confirm: ConfirmApi["confirm"],
  sessionId: string,
  model: string,
  provider?: string,
  options?: ConfirmSessionModelOptions,
): Promise<ConfigSetResult> {
  const key = acceptedKey(options?.profile, sessionId, model, provider);
  const first = accepted.has(key)
    ? await setModel(sessionId, model, provider, true)
    : await setModel(sessionId, model, provider);
  if (!first.confirm_required) return first;
  // A previously accepted model can ask for confirmation again when its
  // canonical confirm token expires or was consumed — never paint it unapplied.
  accepted.delete(key);
  const dialogCopy = formatModelConfirmDialog(first, model);
  const ok = await confirm({
    focusMessage: true,
    title: dialogCopy.title,
    body: dialogCopy.body,
    confirmLabel: "使用此模型",
    cancelLabel: "取消",
  });
  if (!ok) {
    accepted.delete(key);
    options?.onCancel?.();
    throw new ModelSelectionCancelled();
  }
  const result = await setModel(sessionId, model, provider, true);
  if (result.confirm_required) {
    const retryCopy = formatModelConfirmDialog(result, model);
    throw new Error(retryCopy.body || "内核尚未确认模型切换");
  }
  accepted.add(key);
  return result;
}

export function __resetAcceptedModelsForTests() {
  accepted.clear();
}
