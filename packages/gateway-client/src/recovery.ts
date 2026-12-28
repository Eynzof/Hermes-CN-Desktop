import type { ClientHelloParams, StoredTranscriptResult } from "./core/gateway-events";
import { eventReplayEpoch, type SessionOwner } from "./session-bindings";

export type Frame = Record<string, unknown>;
export type Send = <T = Frame>(method: string, params: Frame) => Promise<T>;
export interface Cursor {
  owner: SessionOwner;
  epoch?: string;
  applied: number;
}
export type ReadHistory = (owner: SessionOwner) => Promise<Frame[]>;
export const MAX_REPLAY_FRAMES = 2048;
export const MAX_PAGE_COUNT = 128;
export const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
const encoder = new TextEncoder();
export const byteLength = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

export function makeHello(cursors: Cursor[], budget = 128 * 1024): ClientHelloParams {
  const unique = new Map<string, Cursor | null>();
  for (const cursor of cursors) {
    const id = cursor.owner.session_id;
    unique.set(id, unique.has(id) ? null : cursor);
  }
  const watermarks: Record<string, number> = Object.create(null);
  const session_epochs: Record<string, string> = Object.create(null);
  const session_profiles: Record<string, string> = Object.create(null);
  const params = { capabilities: { server_requests: true }, watermarks, session_epochs, session_profiles };
  let count = 0;
  let remaining = budget - byteLength(params);
  for (const [id, cursor] of unique) {
    if (!cursor) continue;
    const { profile_id } = cursor.owner;
    // Budget the serialized JSON keys too, including escaped and multibyte characters.
    const cost = byteLength({ [id]: cursor.applied }) + byteLength({ [id]: profile_id }) +
      (cursor.epoch ? byteLength({ [id]: cursor.epoch }) : 0);
    if (cost > remaining) continue;
    remaining -= cost;
    watermarks[id] = cursor.applied;
    session_profiles[id] = profile_id;
    if (cursor.epoch) session_epochs[id] = cursor.epoch;
    if (++count === 256) break;
  }
  return params;
}

export function sequence(frame: Frame): number | undefined {
  const seq = frame.session_seq ?? frame.seq;
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
}

function fallbackError(error: unknown) {
  const { code, data } = (error ?? {}) as { code?: number; data?: Frame };
  return code === 5001 || code === 1009 || data?.reason === "storage_unavailable" ||
    data?.reason === "frame_too_large";
}

class FenceMoved extends Error {}

async function readTranscript(send: Send, owner: SessionOwner, rest?: ReadHistory) {
  const rows: Frame[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  for (let page = 0; page < MAX_PAGE_COUNT; page++) {
    let result: StoredTranscriptResult;
    try {
      result = await send<StoredTranscriptResult>("session.transcript", {
        session_id: owner.session_id, profile: owner.profile_id, order: "oldest", limit: 128,
        ...(cursor ? { cursor } : {}),
      });
    } catch (error) {
      if (rest && (fallbackError(error) || (error as { code?: number })?.code === -32601)) return rest(owner);
      throw error;
    }
    if (result.session_id !== owner.session_id || !Array.isArray(result.rows)) throw new Error("Invalid transcript page");
    if (cursor && result.reset) throw new FenceMoved();
    if (rest && (result.rows.some(row => row.truncated || (row.row_id == null && row.id == null)) || ("truncated" in result && result.truncated))) {
      return rest(owner);
    }
    if ((bytes += byteLength(result.rows)) > MAX_HISTORY_BYTES) throw new Error("Transcript byte limit exceeded");
    rows.push(...result.rows);
    // Core's forward cursor persists at EOF. Only an empty page ends polling.
    if (!result.rows.length || result.next_cursor == null) return rows;
    if (!result.next_cursor || seen.has(result.next_cursor)) throw new FenceMoved();
    cursor = result.next_cursor;
    seen.add(cursor);
  }
  throw new Error("Transcript page limit exceeded");
}

function validate(snapshot: Frame, profile: string) {
  if (!snapshot?.session_id || typeof snapshot.session_id !== "string" ||
      (snapshot.profile && snapshot.profile !== profile) || snapshot.error ||
      snapshot.status === "refused") throw new Error("Session resume refused");
}

function cover(cursor: Cursor, events: Frame[], snapshot: Frame, held: Frame[], priorSubscription?: unknown) {
  const epoch = eventReplayEpoch(snapshot);
  if (!epoch || (cursor.epoch && epoch !== cursor.epoch) ||
      cursor.owner.session_id !== snapshot.session_id) return;
  const contiguous: Frame[] = [];
  let applied = cursor.applied;
  for (const frame of [...events, ...held]) {
    if (frame.session_id !== snapshot.session_id || (frame.profile && frame.profile !== cursor.owner.profile_id) ||
        eventReplayEpoch(frame) !== epoch || frame.type === "session.replay_gap") return;
    const seq = sequence(frame);
    if (seq == null) return;
    if (seq <= applied) continue;
    if (seq !== applied + 1) return;
    // Revalidation renews the subscription even when the epoch is unchanged.
    // Only the proven, contiguous tail may move to the new subscription.
    if (frame.subscription_id && snapshot.subscription_id && frame.subscription_id !== snapshot.subscription_id) {
      if (frame.subscription_id !== priorSubscription && !events.includes(frame)) return;
      contiguous.push({ ...frame, subscription_id: snapshot.subscription_id });
    } else {
      contiguous.push(frame);
    }
    applied = seq;
  }
  const last = snapshot.last_sequence;
  if (typeof last !== "number" || !Number.isSafeInteger(last) || applied < last || last < cursor.applied) return;
  return { applied, contiguous };
}

export interface Recovery {
  cursor: Cursor;
  send: Send;
  held: Frame[];
  overflowed: () => boolean;
  resetOverflow?: () => void;
  replay?: Frame;
  forceSnapshot?: boolean;
  rest?: ReadHistory;
  firstAttach?: boolean;
  params?: Frame;
}

export async function recoverSession(input: Recovery) {
  const { cursor, send, held, rest } = input;
  const { session_id, profile_id: profile } = cursor.owner;
  const resume = async (id = session_id) => {
    const answer = await send<Frame>("session.resume", {
      ...input.params, session_id: id, profile, omit_messages: true,
    });
    validate(answer, profile);
    return answer;
  };
  let window = input.replay;
  let force = input.forceSnapshot;
  if (!window && !force && !input.firstAttach) {
    try {
      window = await send<Frame>("session.events.since", {
        session_id, profile, last_sequence: cursor.applied, ...(cursor.epoch ? { replay_epoch: cursor.epoch } : {}),
      });
    } catch (error) {
      // An absent physical ID may still resolve to its logical owner on resume.
      const code = (error as { code?: number })?.code;
      if (!fallbackError(error) && code !== -32601 && code !== 4004 && code !== 4001) throw error;
      force = true;
    }
  }
  const refused = Boolean(window?.error || window?.refused || window?.accepted === false || window?.status === "refused");
  force ||= refused || Boolean(window && (window.truncated || window.snapshot_required || window.reset ||
    !Array.isArray(window.events) || (window.session_id && window.session_id !== session_id) ||
    (cursor.epoch && (window.replay_epoch ?? window.epoch) !== cursor.epoch)));
  let snapshot: Frame | undefined;
  try {
    snapshot = await resume();
  } catch (error) {
    if (!fallbackError(error)) throw error;
    force = true;
  }
  if (snapshot && !force && !input.overflowed() && !snapshot.snapshot_required && !snapshot.truncated) {
    // With no local stream there is no missed prefix to replay. Let the
    // normal history query retain its full metadata and inline images.
    const baseline = snapshot.last_sequence;
    const epoch = eventReplayEpoch(snapshot);
    if (input.firstAttach && !window && typeof baseline === "number" &&
        Number.isSafeInteger(baseline) && baseline >= 0 && epoch) {
      const owner = { ...cursor.owner, session_id: String(snapshot.session_id) };
      const tail = cover({ owner, applied: baseline, epoch }, [], snapshot,
        held.filter(frame => eventReplayEpoch(frame) === epoch &&
          (!frame.profile || frame.profile === profile)));
      if (tail) return {
        snapshot, applied: tail.applied, replayAccepted: false, events: tail.contiguous, rows: undefined,
        covered: held.length, baseline, cold: true,
      };
    }
    // Older external runtimes can have neither a session epoch nor sequence numbers.
    const legacy = !cursor.epoch && snapshot.last_sequence == null && !snapshot.replay_epoch;
    const coverage = cover(cursor, (window?.events ?? []) as Frame[], snapshot, held);
    if (legacy || coverage) {
      return {
        snapshot, applied: coverage?.applied ?? 0, replayAccepted: true,
        events: coverage?.contiguous ?? held.slice(),
        rows: undefined, covered: held.length,
      };
    }
  }
  // A refused replay always leaves the replay barrier false. Only a separately
  // validated snapshot may establish the next baseline.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Only a new, authoritative baseline can supersede a dropped frame.
      if (input.overflowed()) {
        snapshot = undefined;
        input.resetOverflow?.();
      }
      const before: Frame = snapshot ?? await resume();
      const id = String(before.session_id);
      const owner = { ...cursor.owner, session_id: id };
      // Frames sent before the receipt can already be above its watermark.
      const start = held.length;
      const rows = await readTranscript(send, owner, rest);
      const after = await resume(id);
      if (["session_id", "authority_epoch", "execution_generation", "revision", "replay_epoch"]
        .some(key => before[key] !== after[key]) || !after.replay_epoch ||
        !Number.isSafeInteger(before.last_sequence) || Number(before.last_sequence) < 0) throw new FenceMoved();
      // A streaming session may advance while paging. Accept that fence only
      // with the complete same-epoch tail since the pre-page watermark.
      const tail = cover({ owner, applied: Number(before.last_sequence), epoch: String(before.replay_epoch) },
        [], after, held.filter((frame, index) => eventReplayEpoch(frame) === before.replay_epoch &&
          (!frame.profile || frame.profile === owner.profile_id) &&
          (index >= start || Number(sequence(frame)) > Number(before.last_sequence))),
        before.subscription_id);

      if (!tail || input.overflowed()) throw new FenceMoved();
      return {
        snapshot: after, applied: tail.applied, events: tail.contiguous, rows, replayAccepted: false,
        covered: held.length, baseline: Number(before.last_sequence),
      };
    } catch (error) {
      if (!(error instanceof FenceMoved) && !fallbackError(error)) throw error;
      snapshot = undefined;
    }
  }
  throw new Error("Could not validate paged session snapshot");
}

export type Recovered = Awaited<ReturnType<typeof recoverSession>>;

export function resumeResult(recovery: Recovered) {
  const { snapshot, rows, events, replayAccepted } = recovery;
  return {
    ...snapshot,
    ...(rows ? { messages: rows, messages_omitted: false, partial: snapshot.running === true } : {}),
    replay: { session_id: snapshot.session_id, events, reset: Boolean(rows || recovery.cold),
      ...(recovery.cold ? { cold: true } : {}), accepted: replayAccepted,
      last_sequence: recovery.baseline ?? snapshot.last_sequence },
  };
}
