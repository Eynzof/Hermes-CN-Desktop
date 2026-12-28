import type { MessagesResponse } from "@hermes/protocol";
import { GatewayRpcError, type GatewayDispatchObserver } from "./gateway-client";
import { humanizeGatewayError } from "./gateway-result";
import { RouteMismatchError, RouteUnconfirmedError } from "./session-route";

export interface PromptNotice {
  status: "unsent" | "uncertain" | "checking" | "retrying";
  reason: string;
  check(): void;
  resend(): void;
  /** Invalidate this notice and abort any late receipt / resend action (H192 P1-6). */
  dismiss?(): void;
}

interface PromptDeliveryActions {
  send(dispatch: GatewayDispatchObserver, retry: boolean): Promise<void>;
  wasDelivered(): Promise<boolean>;
  show(notice: PromptNotice | null): void;
  failed(error: Error): void;
  recovered(): void;
  /** Optional hook notified once the initial non-retry attempt settles (resolves or fails). */
  onInitialSettled?: (error?: unknown) => void;
}

const PREPARE_TIMEOUT_MS = 60_000;

function rejectedBeforeAdmission(error: unknown): boolean {
  if (error instanceof RouteMismatchError || error instanceof RouteUnconfirmedError) return true;
  return error instanceof GatewayRpcError && [-32602, -32601, 4001, 4009].includes(error.code);
}

type DeliveryRow = Pick<MessagesResponse["messages"][number], "id" | "role" | "content" | "session_id"> & { display_kind?: unknown };

export function hasPromptReceipt(
  rows: readonly DeliveryRow[],
  sessionId: string,
  boundary: number | null | undefined,
  sentPrompts: ReadonlySet<string>,
): boolean {
  // null is the known start of a newly created session; undefined means no trustworthy boundary.
  if (boundary === undefined) return false;
  const index = boundary === null ? -1 : rows.findIndex((row) => row.session_id === sessionId && row.id === boundary);
  if (boundary !== null && index < 0) return false;
  const first = rows.slice(index + 1).find((row) => row.session_id === sessionId && row.role === "user" &&
    row.display_kind !== "model_switch" && row.display_kind !== "hidden");
  return first?.content != null && sentPrompts.has(first.content);
}

export function submitRecoverablePrompt(actions: PromptDeliveryActions): () => void {
  const receipts = new AbortController();
  let generation = 0;
  let notice: PromptNotice["status"] | null = null;
  let reason = "";
  let uncertainAttempt = false;

  function show(status: PromptNotice["status"] | null) {
    notice = status;
    actions.show(status && { status, reason, check, resend, dismiss });
  }

  function dismiss() {
    ++generation;
    receipts.abort();
    uncertainAttempt = false;
    show(null);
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
      if (!retry) actions.onInitialSettled?.();
    } catch (error) {
      if (generation !== current) {
        if (!retry) actions.onInitialSettled?.(error);
        return;
      }
      if (error instanceof RouteMismatchError) {
        // Inline 2-button RouteMismatchBanner owns recovery; do not emit a
        // generic failed/unsent notice or trigger any automatic resend.
        show(null);
        if (!retry) actions.onInitialSettled?.(error);
        return;
      }
      const failure = error instanceof Error ? error : new Error(String(error));
      reason = humanizeGatewayError(failure);
      uncertainAttempt ||= dispatched && !rejectedBeforeAdmission(error);
      if (uncertainAttempt) {
        const delivered = await reconcile();
        if (generation !== current) {
          if (!retry) actions.onInitialSettled?.();
          return;
        }
        if (delivered) {
          confirmDelivery();
          if (!retry) actions.onInitialSettled?.();
        } else {
          actions.failed(failure);
          show("uncertain");
          if (!retry) actions.onInitialSettled?.(failure);
        }
      } else {
        actions.failed(failure);
        show("unsent");
        if (!retry) actions.onInitialSettled?.(failure);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  void run(false);
  return confirmDelivery;
}
