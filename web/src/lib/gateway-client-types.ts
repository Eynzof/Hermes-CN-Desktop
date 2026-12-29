import { parseGatewayEvent, type GatewayEvent } from "@hermes/protocol";
import { normalizePromptPayload } from "@hermes/gateway-client";
import type { CanonicalDescribeState, OutboxNotice, SessionOwner } from "@hermes/gateway-client";

export type ConnectionState = "idle" | "connecting" | "open" | "closed" | "error";

export interface GatewayDispatchObserver {
  /** Checked at the socket write, including after a reconnect finishes. */
  beforeSend(): void;
  onDispatched(): void;
  /** Invoked synchronously in handleFrame when the JSON-RPC result arrives (before subsequent batched frames). */
  onReply?: (result: unknown) => void;
  lateReceipt?: { signal: AbortSignal; acknowledge(): void };
}

export class GatewayRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface GatewayRequestOptions {
  dispatch?: GatewayDispatchObserver;
  timeoutMs?: number;
  connectTimeoutMs?: number;
}

export interface GatewayConnectOptions {
  timeoutMs?: number;
}

export type GatewaySocket = WebSocket | import("./tauri-link-socket").TauriLinkSocket;
export type GatewaySocketFactory = (url: string, protocols?: string | string[]) => GatewaySocket;

export interface GatewayClientLike {
  state: ConnectionState;
  readonly socketOpen?: boolean;
  readonly isAuthSuspended?: boolean;
  /** 事件序号属于哪个内核进程。 */
  replayEpoch?: string;
  /** 当前连接是否为规范 `hermes-gateway-v1` Session Authority。 */
  readonly isCanonicalGateway?: boolean;
  /** 查询 `runtime.describe` 广告的能力项（如 `"route-guard-v1"`）。 */
  hasCapability?(name: string): boolean;
  /** 当前连接是否支持 `route-guard-v1`（服务端权威 `RouteView` + `expected_route`）。 */
  readonly supportsRouteGuard?: boolean;
  /** `runtime.describe` 能力协商状态。 */
  readonly describeState?: CanonicalDescribeState;
  /** 已明确确认内核不广告 `route-guard-v1`（仅此时允许向后兼容剥离 `expected_route`）。 */
  readonly confirmedWithoutRouteGuard?: boolean;
  /** 根据 Core 事件帧的 `(session_id, replay_epoch, subscription_id)` 映射唯一可信 `ownerProfile`（P1-2）。 */
  resolveEventProfile?(sessionId: string, replayEpoch?: string, subscriptionId?: string): string | undefined;
  readonly pausedDeliveries?: OutboxNotice[];
  clearPaused?(notice: OutboxNotice): Promise<void>;
  hasSubmissionReceipt?(id: string, profile: string, submission: string): boolean;
  submitOperation?(operation: import("@hermes/gateway-client").Operation): Promise<Record<string, unknown>>;
  hasWantedSession?(id: string, profile: string): boolean;
  setActiveSessionResolver?(resolve?: (owner: SessionOwner) => boolean): void;
  hasAmbiguousProfile?(sessionId: string): boolean;
  invalidateSessionReplay?(sessionId: string, profile: string): void;
  /** 判断事件帧的 replay_epoch/subscription_id 是否与当前挂载档案订阅冲突（P0-A）。 */
  isForeignEventForProfile?(sessionId: string, mountedProfile: string | undefined, replayEpoch?: string, subscriptionId?: string): boolean;
  /** 取消受保护模型确认时清除该档案/会话缓存的 canonical challenge token（P0-6）。 */
  clearModelConfirmToken?(sessionId: string, profile?: string): void;
  connect(options?: GatewayConnectOptions | number): Promise<void>;
  request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: GatewayRequestOptions | number,
  ): Promise<T>;
  on(type: string, cb: (ev: GatewayEvent) => void): () => void;
  onAny(cb: (ev: GatewayEvent) => void): () => void;
  onState(cb: (s: ConnectionState) => void): () => void;
  enableAutoReconnect(): void;
  disableAutoReconnect(): void;
  forceReconnect(reason?: string): void;
  close(): void;
}

const EVENT_IDENTITY_KEYS = [
  "turn_id",
  "message_id",
  "client_message_id",
  "submission_id",
  "admission_id",
  "execution_generation",
  "authority_epoch",
  "replay_epoch",
  "subscription_id",
  "profile",
  "session_seq",
  "seq",
] as const;

/**
 * 事件外层除了内容，还带着它属于哪个回合、哪条消息和序号。这些必须一起交给界面：
 * 丢了它们，界面就只能靠文字和时间去猜一条回复是不是已经显示过。
 */
export function parseGatewayFrameParams(params: Record<string, unknown>): GatewayEvent {
  const event = parseGatewayEvent({
    type: params.type,
    session_id: params.session_id,
    payload: normalizePromptPayload(params.type, params.payload, params.execution_generation),
  });
  const identity = Object.fromEntries(
    EVENT_IDENTITY_KEYS.flatMap((key) => (params[key] == null ? [] : [[key, params[key]]])),
  );
  return { ...event, ...identity } as GatewayEvent;
}
