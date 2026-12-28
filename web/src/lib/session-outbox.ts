import {
  DurableOutbox, IndexedOutbox, resolveGuardedExpectedRoute, RouteUnconfirmedError, ROUTE_GUARD_CAPABILITY, ownerKey, type Envelope, type Frame, type Operation,
  type OutboxStore, type SessionBindings, type SessionOwner,
} from "@hermes/gateway-client";
import { runtime } from "./runtime";
import { invokeCommand } from "./tauri-bridge-parts/ipc-helpers";

const command = (operation: Frame) => invokeCommand<Envelope[]>("desktop_outbox", { operation });
const desktop: OutboxStore = {
  list: () => command({ action: "list" }),
  put: async envelope => { await command({ action: "put", envelope }); },
  remove: async ({ owner_key, submission_id, version }) => {
    await command({ action: "remove", owner_key, submission_id, version });
  },
  // Local sends are serialized by DurableOutbox; SQLite also fences stale windows.
  lease: (_owner, task) => task(async () => {}),
};

export class SessionOutbox {
  private instance?: DurableOutbox;
  private readonly confirmed = new Set<string>();
  constructor(private readonly notify: (owner: SessionOwner, reason: string) => void) {}

  get outbox() {
    const native = runtime.platform === "tauri" && !runtime.isGatewayWebapp();
    return this.instance ??= new DurableOutbox(native ? desktop : new IndexedOutbox(), (row, receipt) => {
      if (row.paused) this.notify(row.owner, row.paused);
      if (receipt?.admission_id && receipt.status !== "unknown") {
        if (this.confirmed.size >= 2048) this.confirmed.delete(this.confirmed.values().next().value!);
        this.confirmed.add(JSON.stringify([row.owner_key, row.submission_id]));
      }
    });
  }

  verifyWrite(bindings: SessionBindings, operation: Operation) {
    const { owner, frozen_payload } = operation;
    if (ownerKey(owner) !== ownerKey(bindings.owner(owner.session_id, owner.profile_id))) {
      throw new Error("Stale session owner");
    }
    if (bindings.getSession(owner.session_id, owner.profile_id)?.unknownExecution) {
      throw new Error("本轮执行结果未知，后续消息已暂停。请先核对会话记录。");
    }
    if (operation.op !== "branch") {
      const token = resolveGuardedExpectedRoute(frozen_payload.expected_route, {
        describeState: bindings.describeState, hasRouteGuard: bindings.hasCapability(ROUTE_GUARD_CAPABILITY),
      });
      if (token !== frozen_payload.expected_route) throw new RouteUnconfirmedError();
    }
  }

  hasReceipt(owner: SessionOwner, submissionId: string) {
    return this.confirmed.has(JSON.stringify([ownerKey(owner), submissionId]));
  }

  async restore(bindings: SessionBindings, recover: (row: Envelope) => Promise<unknown>, receiptsOnly = false) {
    const rows = await this.outbox.pending(bindings.authority);
    const stalled = new Set<string>();
    for (const row of rows) {
      if (stalled.has(row.owner_key) || (receiptsOnly && !row.admission_id)) continue;
      if (row.paused && !(row.paused === "unknown" && row.admission_id)) {
        this.notify(row.owner, row.paused);
        if (row.paused === "unknown") stalled.add(row.owner_key);
        continue;
      }
      try {
        await recover(row);
      } catch {
        stalled.add(row.owner_key);
      }
    }
  }
}

export function operationForWrite(owner: SessionOwner, bindings: SessionBindings, method: string, params: Frame): Operation {
  const meta = bindings.getSession(owner.session_id, owner.profile_id);
  const submit = method === "prompt.submit";
  const payload = (params.payload ?? {}) as Frame;
  const op = submit ? "submit" : params.operation === "branch" ? "branch" : "rewind";
  const submission_id = submit ? params.submission_id : params.request_id;
  if (typeof submission_id !== "string" || !submission_id.trim()) throw new Error("缺少操作 ID");
  return {
    owner, op, submission_id,
    expected_revision: Number(params.expected_revision ?? meta?.revision ?? 0),
    expected_generation: Number(params.expected_generation ?? meta?.executionGeneration ?? 0),
    frozen_payload: submit ? params : { expected_route: payload.expected_route },
    ...(op === "branch" ? { branch_request_id: submission_id, branch_payload: payload } : {}),
    ...(op === "rewind" ? { rewind_request_id: submission_id, rewind_payload: payload,
      target_message_id: Number(payload.target_message_id) } : {}),
  };
}
