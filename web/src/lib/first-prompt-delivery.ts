import type { MessagesResponse } from "@hermes/protocol";
import { GatewayRpcError, type GatewayDispatchObserver } from "./gateway-client";

export interface FirstPromptNotice {
  status: "unsent" | "uncertain" | "checking" | "retrying";
  reason: string;
  check(): void;
  resend(): void;
}

interface FirstPromptActions {
  send(dispatch: GatewayDispatchObserver, retry: boolean): Promise<void>;
  wasDelivered(): Promise<boolean>;
  show(notice: FirstPromptNotice | null): void;
  failed(error: Error): void;
  recovered(): void;
}

const PREPARE_TIMEOUT_MS = 60_000;

function rejectedBeforeAdmission(error: unknown): boolean {
  return error instanceof GatewayRpcError && [-32602, -32601, 4001, 4009].includes(error.code);
}

type DeliveryRow = Pick<MessagesResponse["messages"][number], "role" | "content" | "session_id"> & { display_kind?: unknown };

export function hasFirstPromptReceipt(
  rows: readonly DeliveryRow[],
  sessionId: string,
  localPromptCount: number | undefined,
  sentPrompts: ReadonlySet<string>,
): boolean {
  if (localPromptCount !== 1) return false;
  // Even when the composer adopted a prewarmed draft, the first real user row is the boundary.
  const first = rows.find((row) => row.role === "user" && row.display_kind !== "model_switch" && row.display_kind !== "hidden");
  return first?.session_id === sessionId && first.content != null && sentPrompts.has(first.content);
}

export function submitFirstPrompt(actions: FirstPromptActions): () => void {
  const receipts = new AbortController();
  let generation = 0;
  let notice: FirstPromptNotice["status"] | null = null;
  let reason = "";
  let uncertainAttempt = false;

  function show(status: FirstPromptNotice["status"] | null) {
    notice = status;
    actions.show(status && { status, reason, check, resend });
  }

  // A matching history update can arrive while a manual check or a retry is preparing.
  function confirmDelivery() {
    if (!uncertainAttempt) return;
    ++generation;
    receipts.abort();
    uncertainAttempt = false;
    actions.recovered();
    show(null);
  }

  async function reconcile(): Promise<boolean> {
    try {
      return await actions.wasDelivered();
    } catch {
      // A failed history read gives no evidence about delivery.
      return false;
    }
  }

  async function check() {
    if (notice !== "uncertain") return;
    show("checking");
    const current = generation;
    const delivered = await reconcile();
    if (generation !== current) return;
    if (delivered) confirmDelivery();
    else show("uncertain");
  }

  async function resend() {
    if (notice !== "unsent" && notice !== "uncertain") return;
    const uncertain = notice === "uncertain";
    show("retrying");
    const current = generation;
    const delivered = uncertain && await reconcile();
    if (generation !== current) return;
    if (delivered) {
      confirmDelivery();
      return;
    }
    await run(true);
  }

  async function run(retry: boolean) {
    const current = ++generation;
    let dispatched = false;
    const deadline = Date.now() + PREPARE_TIMEOUT_MS;
    const expired = new Error("发送准备超时");
    function expire() {
      if (generation !== current || dispatched) return;
      ++generation;
      reason = expired.message;
      actions.failed(expired);
      show(uncertainAttempt ? "uncertain" : "unsent");
    }
    const timer = setTimeout(expire, PREPARE_TIMEOUT_MS);
    const dispatch = {
      lateReceipt: { signal: receipts.signal, acknowledge: confirmDelivery },
      beforeSend() {
        if (generation !== current || Date.now() >= deadline) throw expired;
      },
      onDispatched() {
        dispatched = true;
        clearTimeout(timer);
      },
    };
    try {
      await actions.send(dispatch, retry);
      if (generation === current) {
        receipts.abort();
        uncertainAttempt = false;
        show(null);
      }
    } catch (error) {
      if (generation !== current) return;
      const failure = error instanceof Error ? error : new Error(String(error));
      reason = failure.message;
      uncertainAttempt ||= dispatched && !rejectedBeforeAdmission(error);
      if (uncertainAttempt) {
        const delivered = await reconcile();
        if (generation !== current) return;
        if (delivered) {
          confirmDelivery();
        } else {
          actions.failed(failure);
          show("uncertain");
        }
      } else {
        actions.failed(failure);
        show("unsent");
      }
    } finally {
      clearTimeout(timer);
    }
  }

  void run(false);
  return confirmDelivery;
}
