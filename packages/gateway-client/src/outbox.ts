import { ownerKey, type Authority, type SessionOwner } from "./session-bindings";
import type { Frame } from "./recovery";

export const OUTBOX_TTL = 7 * 86_400_000;
export interface Operation {
  owner: SessionOwner;
  op: "submit" | "edit" | "regenerate" | "branch" | "rewind";
  submission_id: string;
  expected_revision: number;
  expected_generation: number;
  target_message_id?: number;
  branch_request_id?: string;
  branch_payload?: Frame;
  rewind_request_id?: string;
  rewind_payload?: Frame;
  frozen_payload: Frame;
}
export interface Envelope extends Operation {
  owner_key: string;
  version: number;
  created_at: number;
  branch_confirmed?: boolean;
  branch_result?: Frame;
  rewind_confirmed?: boolean;
  rewind_result?: Frame;
  admission_id?: string;
  paused?: "unknown" | "route_mismatch" | "revision_conflict" | "refused";
}

// Only the identity and progress of a pause belong in UI notifications.
// A dismissal acknowledges this version, never a newer operation reusing an ID.
export type OutboxNotice = Pick<Envelope, "owner" | "submission_id" | "created_at" | "version" |
  "paused" | "branch_confirmed" | "rewind_confirmed">;
function committed(row: Envelope) {
  return !!(row.admission_id || row.branch_confirmed || row.rewind_confirmed);
}

export interface OutboxStore {
  list(): Promise<Envelope[]>;
  put(envelope: Envelope): Promise<void>;
  remove(envelope: Envelope): Promise<void>;
  lease<T>(owner: string, task: (check: () => Promise<void>) => Promise<T>): Promise<T>;
}
export type Dispatch = (method: string, params: Frame) => Promise<Frame>;

function sanitizeSubmitPayload(payload: Frame): Frame {
  const { attachments, ...rest } = payload;
  if (Array.isArray(attachments) && attachments.length > 0) {
    return { ...rest, attachments };
  }
  return rest;
}

export function freezeOperation(operation: Operation, now = Date.now()): Envelope {
  const { owner, frozen_payload } = operation;
  const copy: Envelope = {
    ...operation, version: 0, owner_key: ownerKey(owner), created_at: now,
    ...(operation.branch_request_id ? { branch_confirmed: false } : {}),
    ...(operation.rewind_request_id ? { rewind_confirmed: false } : {}),
    frozen_payload: sanitizeSubmitPayload({
      ...frozen_payload,
      session_id: owner.session_id, profile: owner.profile_id, submission_id: operation.submission_id,
    }),
  };
  // Strip undefined keys and detach every nested value before the first await.
  return JSON.parse(JSON.stringify(copy));
}

export class OutboxPaused extends Error {
  constructor(readonly envelope: Envelope, readonly cause?: unknown) {
    super(envelope.paused === "unknown" ? "本轮执行结果未知，后续消息已暂停。请先核对会话记录。" :
      "对话状态已变更，请核对历史和模型后重新确认。");
  }
}

export function outboxRefusal(error: unknown): Envelope["paused"] {
  const { code, data, message } = (error ?? {}) as { code?: number; data?: Frame; message?: string };
  const reason = data?.reason ?? message;
  if (code === 4009 || reason === "route_mismatch") return "route_mismatch";
  if (reason === "revision_conflict" || reason === "stale_generation") return "revision_conflict";
  if (reason === "unknown_execution") return "unknown";
  if (code && ((code >= 4000 && code < 5000) || code === -32602 || code === -32601)) return "refused";
}

export class DurableOutbox {
  private readonly sending = new Map<string, Promise<unknown>>();
  constructor(readonly store: OutboxStore, private readonly changed: (row: Envelope, result?: Frame) => void = () => {}) {}

  async pending(authority: Authority) {
    const rows = (await this.store.list()).filter(row => row.owner.backend_id === authority.backend_id &&
      row.owner.principal === authority.principal && row.owner_key === ownerKey(row.owner))
      .sort((a, b) => a.created_at - b.created_at);
    // Clean up definitive, pre-admission refusals saved by earlier clients.
    for (const row of rows) if (row.paused && !committed(row)) await this.store.remove(row);
    return rows.filter(row => !row.paused || committed(row));
  }

  clearPaused(notice: OutboxNotice) {
    const key = ownerKey(notice.owner);
    return this.serial(key, async check => {
      const row = (await this.store.list()).find(e => e.owner_key === key && e.submission_id === notice.submission_id);
      if (!row?.paused || row.created_at !== notice.created_at || row.version !== notice.version) return;
      await check();
      await this.store.remove(row);
      this.changed({ ...row, paused: undefined });
    });
  }

  enqueue(operation: Operation, dispatch: Dispatch, beforePersist?: () => void) {
    const row = freezeOperation(operation);
    return this.run(row, dispatch, true, beforePersist);
  }

  recover(row: Envelope, dispatch: Dispatch) {
    return this.run(row, dispatch, false);
  }

  private run(initial: Envelope, dispatch: Dispatch, create: boolean, beforePersist?: () => void): Promise<Frame> {
    const key = initial.owner_key;
    return this.serial(key, async check => {
      const rows = (await this.pending(initial.owner)).filter(e => e.owner_key === key);
      const existing = rows.find(e => e.submission_id === initial.submission_id);
      // An explicit resolution on another client may have settled an
      // unknown admission. Recovery may only read its receipt, never resume
      // any of the mutations or issue a submission for that row.
      const checkUnknown = !create && existing?.paused === "unknown" && !!existing.admission_id;
      if (existing?.paused && !checkUnknown) throw new OutboxPaused(existing);
      const unknown = rows.find(e => e.paused === "unknown");
      if (unknown && !existing?.admission_id) throw new OutboxPaused(unknown);
      if (!existing && !create) return {};
      beforePersist?.();
      if (!existing) await this.store.put(initial);
      let row = existing ?? initial;
      const save = async (delta: Partial<Envelope>) => {
        const next = { ...row, ...delta, version: row.version + 1 };
        await check();
        await this.store.put(next);
        row = next;
      };
      const { session_id, profile_id: profile } = row.owner;
      const send = async (method: string, params: Frame) => {
        await check();
        return dispatch(method, params);
      };
      const mutate = async (operation: "branch" | "rewind", request_id: string, payload: Frame) => {
        const prior = operation === "rewind" ? row.branch_result : undefined;
        const result = await send("session.mutate", {
          session_id, profile, request_id, operation, payload,
          expected_revision: prior?.revision ?? row.expected_revision,
          expected_generation: prior?.execution_generation ?? row.expected_generation,
        });
        if (result?.status === "refused" || result?.status === "confirmation_required") {
          throw Object.assign(new Error("Mutation refused"), { code: 4001, data: result });
        }
        if (result?.session_id !== session_id || result.operation !== operation) throw new Error("Invalid mutation receipt");
        return result;
      };
      try {
        if (!checkUnknown && row.branch_request_id && !row.branch_confirmed) {
          const branch_result = await mutate("branch", row.branch_request_id, row.branch_payload ?? {});
          if (!branch_result.branched_session_id) throw new Error("Missing branch receipt");
          await save({ branch_confirmed: true, branch_result });
        }
        if (!checkUnknown && row.rewind_request_id && !row.rewind_confirmed) {
          const rewind_result = await mutate("rewind", row.rewind_request_id, row.rewind_payload ?? {
            target_message_id: row.target_message_id,
            ...(row.frozen_payload.expected_route ? { expected_route: row.frozen_payload.expected_route } : {}),
          });
          await save({ rewind_confirmed: true, rewind_result });
        }
        if (row.op === "branch" || row.op === "rewind") {
          await this.store.remove(row);
          return (row.rewind_result ?? row.branch_result)!;
        }
        // Once admitted the only permissible follow-up is a receipt read.
        const receipt = row.admission_id
          ? await send("prompt.receipt", { session_id, profile, admission_id: row.admission_id })
          : await send("prompt.submit", sanitizeSubmitPayload(row.frozen_payload));
        const ref = receipt.ref as Frame | undefined;
        // Core's ref.profile_id is a filesystem path. Validate the receipt
        // against the logical profile and session of the scoped RPC.
        if ((ref && ref.session_id !== session_id) || (receipt.profile && receipt.profile !== profile) ||
            (row.admission_id && receipt.admission_id !== row.admission_id) ||
            (receipt.voice_stopped !== true && (typeof receipt.admission_id !== "string" || !receipt.admission_id.trim()))) {
          throw new Error("Invalid admission receipt");
        }
        if (receipt.status === "terminal" || receipt.voice_stopped === true) {
          await this.store.remove(row);
          row = { ...row, paused: undefined };
        } else if (checkUnknown) {
          this.changed(row);
          throw new OutboxPaused(row);
        } else if (receipt.status === "unknown") {
          await save({ admission_id: String(receipt.admission_id ?? row.admission_id ?? ""), paused: "unknown" });
          this.changed(row);
          throw new OutboxPaused(row);
        } else if (typeof receipt.admission_id === "string" && !row.admission_id) {
          await save({ admission_id: receipt.admission_id });
        }
        this.changed(row, receipt);
        return { ...receipt, client_message_id: row.submission_id,
          ...(row.branch_result ? { original: { stored_session_id: row.branch_result.branched_session_id,
            title: row.branch_result.title ?? row.branch_payload?.title } } : {}),
          ...(row.rewind_result ? { removed: row.rewind_result.rewound_count ?? row.rewind_result.removed ?? 1 } : {}) };
      } catch (error) {
        // A local deadline may expire while the durable transaction is
        // committing. No submission was dispatched for a cancelled first send.
        if (!existing && row.op === "submit" && (error as { beforeDispatch?: boolean })?.beforeDispatch) {
          await this.store.remove(row);
          throw error;
        }
        const paused = !checkUnknown && outboxRefusal(error);
        if (paused) {
          if (committed(row)) {
            await save({ paused });
            this.changed(row);
          } else {
            await check();
            await this.store.remove(row);
          }
        }
        if (row.rewind_confirmed && row.op !== "rewind" && error instanceof Error) {
          Object.assign(error, { rewindConfirmed: true, originalBranch: row.branch_result });
        }
        throw error;
      }
    });
  }

  private serial<T>(key: string, task: (check: () => Promise<void>) => Promise<T>): Promise<T> {
    const previous = this.sending.get(key);
    const run = () => this.store.lease(key, task);
    const promise = (previous ? previous.then(run, run) : run()).finally(() => {
      if (this.sending.get(key) === promise) this.sending.delete(key);
    });
    this.sending.set(key, promise);
    return promise;
  }
}
