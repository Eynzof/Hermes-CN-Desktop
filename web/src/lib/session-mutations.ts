import { deleteJSON, fetchJSON, patchJSON } from "@/lib/transport";
import { explicitProfile, sessionProfileOf, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { currentConnectionScope } from "@/lib/session-key";
import {
  assertConnectionFence,
  captureConnectionFence,
  isConnectionSwitchedError,
  type BackendConnectionFence,
  type ConnectionFenceCheckOptions,
} from "@/lib/connection-fence";

/**
 * 内核 v1.0 起，按会话修改的 HTTP 写接口（DELETE / PATCH /api/sessions/{id}、
 * POST /api/sessions/import）都要带"修改凭据"：先读
 * `GET /api/sessions/{id}/mutation-snapshot` 拿到 revision / generation，
 * 再把 `request_id`、`expected_revision`、`expected_generation` 一起发过去。
 * 什么都不带会被回 `409 client_upgrade_required`，只带一部分回
 * `409 mutation_identity_required`（Core `hermes_cli/web_server_sessions.py`
 * 的 `_mutate_session_request`）。
 *
 * 这里照着上游 `apps/shared/src/session-http-mutations.ts` 的约定实现：
 * - 同一个意图（同一个 key）结果不明（超时、断线、503）时保留凭据，重试沿用
 *   同一个 `request_id`，内核按回执去重，不会删两次。
 * - 内核明确拒绝（冲突、对话正忙等）时丢掉凭据，下次重新读快照。
 * - 写成功后，同一个会话的其它旧凭据一起作废（revision 已经变了）。
 */

export interface SessionMutationSnapshot {
  session_id: string;
  exists: boolean;
  runtime_revision: number;
  runtime_generation: number | null;
  project_id?: string | null;
}

export interface SessionMutationIdentity {
  request_id: string;
  expected_revision: number;
  expected_generation?: number;
}

export class SessionMutationSnapshotError extends Error {
  constructor() {
    super("session_mutation_snapshot_unavailable");
    this.name = "SessionMutationSnapshotError";
  }
}

const DEFINITIVE_REJECTION =
  /connection_switched|mutation_aborted|revision_conflict|stale_generation|permission_denied|profile_mismatch|invalid_params|invalid_project|admission_conflict|session_busy|session_pinned|retained_receipts|runtime_coordination_required|unknown_execution|not_found|mutation_identity_required|client_upgrade_required/;

/** 内核明确拒绝了这次修改（什么都没写）。其它失败（超时、断线）可能发生在写入之后。 */
export function isDefinitiveSessionMutationRejection(error: unknown): boolean {
  if (error instanceof SessionMutationSnapshotError || isConnectionSwitchedError(error)) return true;
  return DEFINITIVE_REJECTION.test(error instanceof Error ? error.message : String(error));
}

export function randomRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 快照说这个会话已经不在了（删除时按"已删除"处理）。 */
export const SESSION_ABSENT = Symbol("session-absent");

type Prepared = SessionMutationIdentity | typeof SESSION_ABSENT;

export interface SessionMutateOptions {
  /** 导入时锚点会话可以不存在，revision 为 0。 */
  importing?: boolean;
}

function identityFromSnapshot(snapshot: SessionMutationSnapshot, importing: boolean, newId: () => string): Prepared {
  if (
    typeof snapshot?.exists !== "boolean" ||
    !Number.isSafeInteger(snapshot.runtime_revision) ||
    snapshot.runtime_revision < 0
  ) {
    throw new SessionMutationSnapshotError();
  }
  if (!snapshot.exists && !importing) return SESSION_ABSENT;
  if (
    snapshot.exists &&
    (!Number.isSafeInteger(snapshot.runtime_generation) || (snapshot.runtime_generation as number) < 0)
  ) {
    throw new SessionMutationSnapshotError();
  }
  return {
    request_id: newId(),
    expected_revision: snapshot.runtime_revision,
    ...(snapshot.exists ? { expected_generation: snapshot.runtime_generation as number } : {}),
  };
}

function sessionOfKey(key: string): string | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (!Array.isArray(parsed) || parsed.length < 2) return null;
    // Scoped keys place connection scope in [0], session id in [1], verb in [2], and explicit profile in [3].
    // Legacy test keys place session id in [0].
    if (parsed.length >= 3 && (parsed[2] === "DELETE" || parsed[2] === "PATCH")) {
      const profile =
        typeof parsed[3] === "string" && parsed[3].trim()
          ? parsed[3].trim()
          : explicitProfile(undefined);
      return `${String(parsed[0])}\0${profile}\0${String(parsed[1])}`;
    }
    return String(parsed[0]);
  } catch {
    return null;
  }
}

export type SessionMutate = <T>(
  key: string,
  read: () => Promise<SessionMutationSnapshot>,
  send: (identity: SessionMutationIdentity) => Promise<T>,
  options?: SessionMutateOptions,
) => Promise<T | typeof SESSION_ABSENT>;

/**
 * key 是 JSON 数组，第一个元素是会话 id（用来在写成功后作废同一会话的其它旧凭据）。
 */
export function createSessionMutationClient(newId: () => string = randomRequestId): SessionMutate {
  const pending = new Map<string, Promise<Prepared>>();

  return async function mutate<T>(
    key: string,
    read: () => Promise<SessionMutationSnapshot>,
    send: (identity: SessionMutationIdentity) => Promise<T>,
    options: SessionMutateOptions = {},
  ): Promise<T | typeof SESSION_ABSENT> {
    let prepared = pending.get(key);
    if (!prepared) {
      prepared = read().then((snapshot) => identityFromSnapshot(snapshot, options.importing === true, newId));
      pending.set(key, prepared);
    }
    let identity: Prepared;
    try {
      identity = await prepared;
    } catch (error) {
      pending.delete(key);
      throw error;
    }
    if (identity === SESSION_ABSENT) {
      pending.delete(key);
      return SESSION_ABSENT;
    }
    try {
      const result = await send(identity);
      const owner = sessionOfKey(key);
      for (const other of [...pending.keys()]) {
        if (other === key || (owner !== null && sessionOfKey(other) === owner)) pending.delete(other);
      }
      return result;
    } catch (error) {
      if (isDefinitiveSessionMutationRejection(error)) pending.delete(key);
      throw error;
    }
  };
}

const sharedMutate = createSessionMutationClient();

export interface SessionMutationTransport {
  fetchJSON: <T>(path: string) => Promise<T>;
  deleteJSON: <T>(path: string) => Promise<T>;
  patchJSON?: <T>(path: string, body: unknown) => Promise<T>;
}

const defaultTransport: SessionMutationTransport = {
  fetchJSON: (path) => fetchJSON(path),
  deleteJSON: (path) => deleteJSON(path),
  patchJSON: (path, body) => patchJSON(path, body),
};

export interface DeleteSessionResult {
  ok: boolean;
  already_absent?: boolean;
  deleted_ids?: string[];
}

function sessionPath(id: string): string {
  return `/api/sessions/${encodeURIComponent(id)}`;
}

/** 一个对话和它所属的档案。同一个 id 可能出现在几个档案里（导入备份），列表行上的档案为准。 */
export interface SessionRef {
  id: string;
  profile?: string | null;
}

function refOf(target: string | SessionRef): { id: string; profile: string | undefined } {
  const id = typeof target === "string" ? target : target.id;
  const given = typeof target === "string" ? "" : target.profile?.trim() ?? "";
  return { id, profile: given || sessionProfileOf(id) };
}

/** 别的档案的对话要带上 `profile`，否则内核在当前档案里找不到它。不传档案时按记录找。 */
export function fetchSessionMutationSnapshot(
  id: string,
  transport: SessionMutationTransport = defaultTransport,
  profile: string | null | undefined = sessionProfileOf(id),
): Promise<SessionMutationSnapshot> {
  return transport.fetchJSON<SessionMutationSnapshot>(
    withProfileQuery(`${sessionPath(id)}/mutation-snapshot`, profile),
  );
}

/**
 * 按内核协议删除一个会话：读快照 → 带凭据的 DELETE。
 * 快照显示会话已经不在时不再发 DELETE，按"已删除"返回（与内核对已不存在会话
 * 返回 `already_absent` 的语义一致）。
 */
/** 内核的独占维护锁被别的操作占着（什么都没写），稍等可以重试。 */
export function isMaintenanceLockBusy(error: unknown): boolean {
  return /Exclusive maintenance refused/.test(error instanceof Error ? error.message : String(error));
}

const LOCK_RETRY_DELAYS_MS = [300, 800];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FencedMutationGuardOptions extends ConnectionFenceCheckOptions {
  fence?: BackendConnectionFence;
  beforeSend?: () => void;
}

export async function deleteSessionFenced(
  target: string | SessionRef,
  transport: SessionMutationTransport = defaultTransport,
  mutate: SessionMutate = sharedMutate,
  wait: (ms: number) => Promise<void> = sleep,
  guard: FencedMutationGuardOptions = {},
): Promise<DeleteSessionResult> {
  const { id, profile } = refOf(target);
  const fence = guard.fence ?? captureConnectionFence();
  for (let attempt = 0; ; attempt += 1) {
    assertConnectionFence(fence, guard);
    guard.beforeSend?.();
    try {
      return await deleteSessionOnce(id, profile, transport, mutate, fence, guard);
    } catch (error) {
      // 撞上内核的维护锁时凭据还留着（不是明确拒绝），重试沿用同一个 request_id。
      const delay = LOCK_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isMaintenanceLockBusy(error)) throw error;
      await wait(delay);
    }
  }
}

async function deleteSessionOnce(
  id: string,
  owner: string | undefined,
  transport: SessionMutationTransport,
  mutate: SessionMutate,
  fence: BackendConnectionFence,
  guard: FencedMutationGuardOptions,
): Promise<DeleteSessionResult> {
  const path = sessionPath(id);
  const profile = wireProfile(owner);
  const receiptProfile = explicitProfile(owner ?? sessionProfileOf(id));
  const scope = fence.connectionScope || currentConnectionScope();
  const result = await mutate(
    JSON.stringify([scope, id, "DELETE", receiptProfile]),
    () => {
      assertConnectionFence(fence, guard);
      guard.beforeSend?.();
      return fetchSessionMutationSnapshot(id, transport, owner);
    },
    (identity) => {
      assertConnectionFence(fence, guard);
      guard.beforeSend?.();
      const params = new URLSearchParams();
      for (const [name, value] of Object.entries(identity)) params.set(name, String(value));
      if (profile) params.set("profile", profile);
      return transport.deleteJSON<DeleteSessionResult>(`${path}?${params}`);
    },
  );
  if (result === SESSION_ABSENT) return { ok: true, already_absent: true };
  if (!result || result.ok !== true) throw new Error("delete_not_acknowledged");
  return result;
}

export interface PatchSessionFields {
  title?: string;
  archived?: boolean;
  hidden?: boolean;
  pinned?: boolean;
  unread?: boolean;
}

/**
 * Fenced `PATCH /api/sessions/{id}` (used for unread watermark clear, remote archive, etc.):
 * reads mutation-snapshot first, then sends `{ ...identity, ...fields, profile }`
 * with `?profile=` query aligned for proxy/auth routing. Re-checks backend fence
 * before snapshot AND immediately before sending PATCH.
 */
export async function patchSessionFenced(
  target: string | SessionRef,
  fields: PatchSessionFields,
  transport: SessionMutationTransport = defaultTransport,
  mutate: SessionMutate = sharedMutate,
  guard: FencedMutationGuardOptions = {},
): Promise<{ ok?: boolean; already_absent?: boolean }> {
  const { id, profile: owner } = refOf(target);
  const fence = guard.fence ?? captureConnectionFence();
  assertConnectionFence(fence, guard);
  guard.beforeSend?.();
  const path = withProfileQuery(sessionPath(id), owner);
  const wired = wireProfile(owner);
  const receiptProfile = explicitProfile(owner ?? sessionProfileOf(id));
  const scope = fence.connectionScope || currentConnectionScope();
  const sendPatch = transport.patchJSON ?? patchJSON;
  const result = await mutate(
    JSON.stringify([scope, id, "PATCH", receiptProfile, fields]),
    () => {
      assertConnectionFence(fence, guard);
      guard.beforeSend?.();
      return fetchSessionMutationSnapshot(id, transport, owner);
    },
    (identity) => {
      assertConnectionFence(fence, guard);
      guard.beforeSend?.();
      return sendPatch<{ ok?: boolean }>(path, {
        ...identity,
        ...fields,
        ...(wired ? { profile: wired } : {}),
      });
    },
  );
  if (result === SESSION_ABSENT) return { ok: true, already_absent: true };
  return result ?? { ok: true };
}

const ERROR_TEXT: Array<[RegExp, string]> = [
  [/connection_switched/, "连接环境已切换，已中止剩余操作"],
  [/session_busy/, "这个对话正在运行或还有排队的消息，等它结束后再删除"],
  [/unknown_execution/, "这个对话上一轮在内核重启时中断了，暂时不能删除"],
  [/session_pinned/, "这个对话已置顶，先取消置顶再删除"],
  [/revision_conflict|stale_generation|retained_receipts|admission_conflict/, "对话刚被其它操作改动过，请再试一次"],
  [/permission_denied|profile_mismatch/, "这个对话不属于当前智能体，无权删除"],
  [/not_found/, "内核里找不到这个对话，刷新列表后再试"],
  [/client_upgrade_required|mutation_identity_required/, "App 与内核的对话修改协议不一致，请更新 App 后重试"],
  [/session_mutation_snapshot_unavailable/, "读取对话状态失败，刷新列表后再试"],
  [/owner_unavailable|owner_unreachable|runtime_draining|session_authority_unavailable/, "内核正在启动或重启，稍后再试"],
  [/Exclusive maintenance refused/, "内核正在处理另一项对话维护，稍后再试"],
  [/storage_unavailable/, "内核的对话数据库暂时不可用，稍后再试"],
  [/delete_not_acknowledged/, "内核没有确认删除，刷新列表后再试"],
  [/error sending request|Failed to fetch|NetworkError|Load failed|ECONNREFUSED|connection refused|timed out/i, "连不上内核（可能正在重启），稍后再试"],
  // 兜底：认不出的 5xx（比如内核重启时代理回的空 500）
  [/^HTTP 5\d\d/, "内核暂时出错了，稍后再试"],
];

function reasonCode(raw: string): string | null {
  const match = raw.match(/^HTTP (\d{3}): ([\s\S]*)$/);
  if (!match) return null;
  try {
    const body: unknown = JSON.parse(match[2]);
    if (body && typeof body === "object" && "detail" in body) {
      const detail = (body as { detail: unknown }).detail;
      if (typeof detail === "string") {
        const code = detail.split(":")[0]?.trim();
        return code ? `HTTP ${match[1]} ${code}` : `HTTP ${match[1]}`;
      }
    }
  } catch {
    // 不是 JSON，按原文处理
  }
  return `HTTP ${match[1]}`;
}

/** 把删除失败的原因翻成用户看得懂的话；认不出的保留原文。 */
export function describeSessionMutationError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  for (const [pattern, text] of ERROR_TEXT) {
    if (pattern.test(raw)) {
      const code = reasonCode(raw);
      return code ? `${text}（${code}）` : text;
    }
  }
  return raw;
}

export interface DeleteOutcome {
  succeededIds: string[];
  succeededTargets?: Array<{ id: string; profile?: string; key?: string }>;
  failed?: Array<{ id: string; profile?: string; key?: string; error: string }>;
}

/** 删除有失败时给用户看的一句话，例如“已删除 0 个对话，1 个删除失败：…”；全部成功返回 null。 */
export function describeDeleteFailure(result: DeleteOutcome): string | null {
  const failed = result.failed ?? [];
  if (failed.length === 0) return null;
  const sample = failed[0]?.error ? `：${failed[0].error}` : "";
  return `已删除 ${result.succeededIds.length} 个对话，${failed.length} 个删除失败${sample}`;
}
