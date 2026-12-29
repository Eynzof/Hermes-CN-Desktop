import type { GatewayEvent } from "@hermes/protocol";
import { normalizeCliThinkingProgress } from "@/lib/reasoning-filter";

/**
 * Coalesce streaming text deltas (`message.delta`, `reasoning.delta`,
 * `thinking.delta`) into one apply per animation frame.
 *
 * Ordering & sequence integrity guarantees:
 *  - Only pure-text deltas (string `payload.text`, no image fields, and for
 *    reasoning/thinking deltas no CLI progress spinner text) are buffered.
 *  - Switching event type (e.g. reasoning -> message), switching `turn_id`,
 *    mixing numbered and unnumbered events, or encountering any non-contiguous
 *    `session_seq` (`seq !== prev.lastSeq + 1`) flushes the previous batch
 *    first so sequence gaps are never masked and interleaving order is exact.
 *  - Any non-buffered event (`message.complete`, `tool.start`, `error`, etc.)
 *    flushes buffered text before applying as-is.
 */
type ApplyFn = (event: GatewayEvent) => void;

interface CoalescerOptions {
  /** Frame scheduler; injectable for tests / non-browser environments. */
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (handle: number) => void;
}

export interface DeltaCoalescer {
  dispatch: (event: GatewayEvent) => void;
  /** Apply any buffered deltas immediately (call on disconnect / teardown). */
  flush: () => void;
}

type CoalescableDeltaType = "message.delta" | "reasoning.delta" | "thinking.delta";

function isCoalescablePureTextDelta(event: GatewayEvent): boolean {
  if (!event.session_id) return false;
  if (
    event.type !== "message.delta" &&
    event.type !== "reasoning.delta" &&
    event.type !== "thinking.delta"
  ) {
    return false;
  }
  const payload =
    event.payload && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : null;
  if (!payload || typeof payload.text !== "string") return false;
  if (event.type === "message.delta") {
    // A delta that also carries an image must keep its exact position relative to
    // surrounding text — never merge those.
    if ("images" in payload || "image" in payload || "image_url" in payload) {
      return false;
    }
    return true;
  }
  // CLI thinking progress strings map to a `progress` block in stores/chat.ts;
  // never concatenate them with ordinary reasoning text.
  if (normalizeCliThinkingProgress(payload.text)) return false;
  return true;
}

function numericSeq(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function createDeltaCoalescer(
  apply: ApplyFn,
  options: CoalescerOptions = {},
): DeltaCoalescer {
  const requestFrame =
    options.requestFrame ??
    (typeof requestAnimationFrame === "function"
      ? (cb: () => void) => requestAnimationFrame(cb)
      : null);
  const cancelFrame =
    options.cancelFrame ??
    (typeof cancelAnimationFrame === "function"
      ? (handle: number) => cancelAnimationFrame(handle)
      : undefined);

  // session_id -> running text concat + latest delta shape template.
  const pending = new Map<
    string,
    {
      type: CoalescableDeltaType;
      text: string;
      template: GatewayEvent;
      turnId: unknown;
      firstSeq: number | undefined;
      lastSeq: number | undefined;
      attempt: number | undefined;
      segment: number | undefined;
      firstOffset: number | undefined;
      expectedNextOffset: number | undefined;
    }
  >();
  let frameHandle: number | null = null;

  function flush(): void {
    if (frameHandle !== null) {
      cancelFrame?.(frameHandle);
      frameHandle = null;
    }
    if (pending.size === 0) return;
    const buffered = Array.from(pending.values());
    pending.clear();
    for (const { text, template, firstSeq, firstOffset } of buffered) {
      const basePayload =
        template.payload && typeof template.payload === "object"
          ? (template.payload as Record<string, unknown>)
          : {};
      apply({
        ...template,
        // 合成的一条代表一段严格连续的序号区间，接收方据此判断中间有没有漏事件。
        ...(firstSeq === undefined ? {} : { session_seq_from: firstSeq }),
        payload: {
          ...basePayload,
          ...(firstOffset === undefined ? {} : { offset: firstOffset }),
          text,
        },
      } as GatewayEvent);
    }
  }

  // Detail can switch between equal IDs before the scheduled frame fires.
  // The latest envelope must never inherit another subscription's text.
  function sameIdentity(a: GatewayEvent, b: GatewayEvent): boolean {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    return left.replay_epoch === right.replay_epoch && left.subscription_id === right.subscription_id &&
      left.profile === right.profile && left.admission_id === right.admission_id &&
      (a.payload as Record<string, unknown>).admission_id === (b.payload as Record<string, unknown>).admission_id;
  }

  function dispatch(event: GatewayEvent): void {
    // Without a frame scheduler (SSR / tests) never buffer — apply immediately.
    if (requestFrame && isCoalescablePureTextDelta(event)) {
      const sessionId = event.session_id as string;
      const type = event.type as CoalescableDeltaType;
      const payload = event.payload as Record<string, unknown>;
      const chunk = payload.text as string;
      const { turn_id: turnId, session_seq: rawSeq } = event as {
        turn_id?: unknown;
        session_seq?: unknown;
      };
      const seq = numericSeq(rawSeq);
      const attempt = numericSeq(payload.attempt);
      const segment = numericSeq(payload.segment);
      const offset = numericSeq(payload.offset);
      let prev = pending.get(sessionId);
      if (prev) {
        const typeChanged = prev.type !== type;
        const turnChanged = prev.turnId !== turnId;
        const numberingMixed = (prev.lastSeq === undefined) !== (seq === undefined);
        const seqNonContiguous =
          prev.lastSeq !== undefined && seq !== undefined && seq !== prev.lastSeq + 1;
        const attemptChanged = prev.attempt !== attempt;
        const segmentChanged = prev.segment !== segment;
        const offsetMixed = (prev.firstOffset === undefined) !== (offset === undefined);
        const offsetNonContiguous =
          offset !== undefined &&
          prev.expectedNextOffset !== undefined &&
          offset !== prev.expectedNextOffset;
        if (
          typeChanged ||
          turnChanged ||
          numberingMixed ||
          seqNonContiguous ||
          attemptChanged ||
          segmentChanged ||
          offsetMixed ||
          offsetNonContiguous ||
          !sameIdentity(prev.template, event)
        ) {
          // 跨类型、跨回合、跨 attempt/segment 或序号/偏移不连续绝不能合并，先完整落盘。
          flush();
          prev = undefined;
        }
      }
      pending.set(sessionId, {
        type,
        text: (prev?.text ?? "") + chunk,
        template: event,
        turnId,
        firstSeq: prev ? prev.firstSeq : seq,
        lastSeq: seq,
        attempt,
        segment,
        firstOffset: prev ? prev.firstOffset : offset,
        expectedNextOffset: offset === undefined ? undefined : offset + chunk.length,
      });
      if (frameHandle === null) {
        frameHandle = requestFrame(() => {
          frameHandle = null;
          flush();
        });
      }
      return;
    }
    // Any non-buffered event: preserve ordering by applying buffered text first.
    flush();
    apply(event);
  }

  return { dispatch, flush };
}
