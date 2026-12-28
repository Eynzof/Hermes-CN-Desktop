import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";
import { SessionBindings, ROUTE_GUARD_CAPABILITY, translateCanonicalRequest } from "@hermes/gateway-client";
import { RouteUnconfirmedError } from "@hermes/gateway-client";
import {
  __resetSessionProfilesForTests,
  rememberSessionProfile,
  setExplicitProfileRouting,
} from "./session-profile";

const mockGatewayClient = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => mockGatewayClient.current ?? actual.getGatewayClient(),
  };
});

function setFakeWindow(nativeGateway: boolean) {
  vi.stubGlobal('indexedDB', new IDBFactory());
  (globalThis as { window?: unknown }).window = {
    location: { href: "http://127.0.0.1:18799/", protocol: "http:" },
    __HERMES_RUNTIME__: {
      gatewayUrl: "ws://127.0.0.1:18799/api/ws",
      nativeGateway,
      connectionMode: "managed",
    },
  };
}

interface WireFrame {
  id?: string;
  method?: string;
  params?: Record<string, unknown>;
}

function createFakeWsFactory(
  handler: (frame: WireFrame, reply: (payload: Record<string, unknown>) => void) => void,
) {
  const sent: WireFrame[] = [];
  const factory = () => {
    const socket = {
      readyState: 1,
      onopen: null as null | (() => void),
      onmessage: null as null | ((ev: { data: string }) => void),
      onerror: null as null | (() => void),
      onclose: null as null | ((ev: { code: number; reason: string }) => void),
      send: (raw: string) => {
        const frame = JSON.parse(raw) as WireFrame;
        sent.push(frame);
        const reply = (payload: Record<string, unknown>) =>
          queueMicrotask(() =>
            socket.onmessage?.({
              data: JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...payload }),
            }),
          );
        handler(frame, reply);
      },
      close: () => {
        socket.readyState = 3;
      },
    };
    queueMicrotask(() => { socket.onopen?.(); socket.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }) }); });
    return socket as unknown as WebSocket;
  };
  return { sent, factory };
}

afterEach(() => {
  vi.unstubAllGlobals();
  mockGatewayClient.current = null;
  __resetSessionProfilesForTests();
  delete (globalThis as { window?: unknown }).window;
  vi.restoreAllMocks();
});

describe("GatewayClient route-guard-v1 wire negotiation & dispatch guards (P0-1, P0-2, P0-5)", () => {
  it("P0-1: waits for delayed runtime.describe on native gateway and never strips expected_route early", async () => {
    setFakeWindow(true);

    let releaseDescribe!: () => void;
    const describeDeferred = new Promise<void>((resolve) => {
      releaseDescribe = resolve;
    });

    const { sent, factory } = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        void describeDeferred.then(() =>
          reply({
            result: {
              instance_id: "inst-delayed",
              profile_id: "/tmp/h",
              authority_epoch: 1,
              capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
            },
          }),
        );
        return;
      }
      if (frame.method === "prompt.submit") {
        return reply({ result: { admission_id: "adm-1", status: "started" } });
      }
    });

    const client = new GatewayClient(factory);
    await client.connect();

    // Immediately before runtime.describe returns, supportsRouteGuard is false,
    // yet caller passes expected_route directly (as useGateway.sendPrompt now does).
    expect(client.supportsRouteGuard).toBe(false);
    expect(client.describeState).toBe("pending");

    const token = "rt1:11111111111111111111111111111111";
    const submitPromise = client.request("prompt.submit", {
      session_id: "s1",
      text: "delayed describe prompt",
      client_message_id: "sub-delayed-1",
      expected_route: token,
      profile: "chief",
    });

    // Yield microtasks: prompt.submit MUST NOT have been sent while runtime.describe is still pending.
    await new Promise((r) => setTimeout(r, 15));
    expect(sent.some((f) => f.method === "prompt.submit")).toBe(false);

    releaseDescribe();
    await submitPromise;

    const submitFrame = sent.find((f) => f.method === "prompt.submit");
    expect(submitFrame?.params).toMatchObject({
      session_id: "s1",
      text: "delayed describe prompt",
      submission_id: "sub-delayed-1",
      expected_route: token,
      profile: "chief",
    });
    expect(client.supportsRouteGuard).toBe(true);
    client.close();
  });

  it("P0-1: non-native connection identifying canonical via session.resume automatically probes runtime.describe and guards writes", async () => {
    setFakeWindow(false);
    const { sent, factory } = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "session.resume") {
        return reply({
          result: {
            session_id: "s1",
            stored_session_id: "s1",
            messages: [],
            info: { desktop_protocol: "hermes-gateway-v1" },
          },
        });
      }
      if (frame.method === "runtime.describe") {
        return reply({
          result: {
            instance_id: "inst-non-native",
            profile_id: "/tmp/h",
            authority_epoch: 1,
            capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
          },
        });
      }
      if (frame.method === "prompt.submit") {
        return reply({ result: { admission_id: "adm-2", status: "started" } });
      }
    });

    const client = new GatewayClient(factory);
    await client.connect();
    await client.request("session.resume", { session_id: "s1" });

    expect(client.isCanonicalGateway).toBe(true);

    const token = "rt1:22222222222222222222222222222222";
    await client.request("prompt.submit", {
      session_id: "s1",
      text: "non-native canonical write",
      client_message_id: "sub-nn-1",
      expected_route: token,
    });

    expect(sent.some((f) => f.method === "runtime.describe")).toBe(true);
    const submitFrame = sent.find((f) => f.method === "prompt.submit");
    expect(submitFrame?.params?.expected_route).toBe(token);
    client.close();
  });

  it("P0-1: fails closed when runtime.describe fails (non -32601) and strips expected_route only when confirmed without route-guard-v1", async () => {
    setFakeWindow(true);

    // Case A: runtime.describe returns 500 error -> MUST fail closed with RouteUnconfirmedError.
    const failWs = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({ error: { code: 500, message: "temporary overload" } });
      }
    });
    const failClient = new GatewayClient(failWs.factory);
    await failClient.connect();
    await new Promise((r) => setTimeout(r, 10));
    expect(failClient.describeState).toBe("failed");
    await expect(
      failClient.request("prompt.submit", {
        session_id: "s1",
        text: "must fail closed",
        expected_route: "rt1:33333333333333333333333333333333",
      }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    expect(failWs.sent.some((f) => f.method === "prompt.submit")).toBe(false);
    failClient.close();

    // Case B: runtime.describe succeeds WITHOUT route-guard-v1 -> confirmed legacy canonical, strips expected_route cleanly.
    const legacyWs = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({
          result: {
            instance_id: "inst-old",
            profile_id: "/tmp/h",
            authority_epoch: 1,
            capabilities: ["durable-admission-v1"],
          },
        });
      }
      if (frame.method === "prompt.submit") {
        return reply({ result: { admission_id: "adm-old", status: "started" } });
      }
    });
    const legacyClient = new GatewayClient(legacyWs.factory);
    await legacyClient.connect();
    await new Promise((r) => setTimeout(r, 10));
    expect(legacyClient.confirmedWithoutRouteGuard).toBe(true);
    await legacyClient.request("prompt.submit", {
      session_id: "s1",
      text: "legacy canonical ok",
      client_message_id: "sub-old",
      expected_route: "rt1:33333333333333333333333333333333",
    });
    const legacySubmit = legacyWs.sent.find((f) => f.method === "prompt.submit");
    expect(legacySubmit?.params).not.toHaveProperty("expected_route");
    legacyClient.close();
  });

  it("P0-2: dispatch layer refuses prompt.submit, prompt.replace_queued, and rewind without expected_route when route-guard-v1 is negotiated", async () => {
    setFakeWindow(true);

    const { sent, factory } = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({
          result: {
            instance_id: "inst-guard",
            profile_id: "/tmp/h",
            authority_epoch: 1,
            capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
          },
        });
      }
    });

    const client = new GatewayClient(factory);
    await client.connect();
    await new Promise((r) => setTimeout(r, 10));
    expect(client.supportsRouteGuard).toBe(true);

    await expect(
      client.request("prompt.submit", { session_id: "s1", text: "no token" }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    await expect(
      client.request("prompt.replace_queued", { session_id: "s1", text: "no token" }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    await expect(
      client.request("session.mutate", {
        session_id: "s1",
        operation: "rewind",
        payload: { target_message_id: 12 },
      }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);

    // Zero unprotected write frames reached the socket.
    expect(
      sent.filter((f) =>
        ["prompt.submit", "prompt.replace_queued", "session.mutate"].includes(f.method ?? ""),
      ),
    ).toEqual([]);
    client.close();
  });

  it("P0-5: isolates same sessionId across profiles in SessionBindings and prefers explicit ownerProfile over global registry", async () => {
    setExplicitProfileRouting(true);
    rememberSessionProfile("dup-1", "chief");
    // Registering same ID under cfo makes global registry point to cfo.
    rememberSessionProfile("dup-1", "cfo");

    const tracker = new SessionBindings();
    tracker.noteDescribe({
      instance_id: "inst-iso",
      profile_id: "/tmp/h",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
    });
    tracker.noteSessionResult(
      "session.resume",
      "dup-1",
      { revision: 11, execution_generation: 2, subscription_id: "sub-chief" },
      "chief",
    );
    tracker.noteSessionResult(
      "session.resume",
      "dup-1",
      { revision: 44, execution_generation: 9, subscription_id: "sub-cfo" },
      "cfo",
    );

    // Composite keys keep metadata isolated.
    expect(tracker.getSession("dup-1", "chief")).toMatchObject({
      revision: 11,
      executionGeneration: 2,
      subscriptionId: "sub-chief",
    });
    expect(tracker.getSession("dup-1", "cfo")).toMatchObject({
      revision: 44,
      executionGeneration: 9,
      subscriptionId: "sub-cfo",
    });

    // Omitting profile when duplicate IDs exist in multiple profiles MUST fail closed instead of guessing.
    expect(tracker.hasAmbiguousProfile("dup-1")).toBe(true);
    expect(() =>
      translateCanonicalRequest(
        "prompt.submit",
        {
          session_id: "dup-1",
          text: "ambiguous",
          expected_route: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
        tracker,
      ),
    ).toThrow(/存在同名跨档案会话/);

    // Explicit profile resolves cleanly to chief's exact metadata.
    expect(
      translateCanonicalRequest(
        "session.close",
        { session_id: "dup-1", profile: "chief" },
        tracker,
      ),
    ).toEqual({
      kind: "send",
      method: "session.detach",
      params: {
        session_id: "dup-1",
        subscription_id: "sub-chief",
        end_reason: "client_close",
        profile: "chief",
      },
    });

    // Wire-level check on gateway-rpc helpers: explicit ownerProfile="chief" beats global registry ("cfo").
    const { requestSessionUsage, requestSetSessionModel, requestAttachFile } = await import("./gateway-rpc");
    const wireCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    mockGatewayClient.current = {
      state: "open",
      isCanonicalGateway: true,
      supportsRouteGuard: true,
      confirmedWithoutRouteGuard: false,
      describeState: "resolved",
      hasCapability: (c: string) => c === ROUTE_GUARD_CAPABILITY,
      connect: vi.fn(async () => {}),
      close: vi.fn(),
      enableAutoReconnect: vi.fn(),
      disableAutoReconnect: vi.fn(),
      on: vi.fn(() => () => {}),
      onAny: vi.fn(() => () => {}),
      onState: vi.fn(() => () => {}),
      request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        wireCalls.push({ method, params: params ?? {} });
        if (method === "file.attach") return { attached: true, path: "/tmp/a.txt", name: "a.txt" };
        if (method === "config.set") return { key: "model", value: "qwen3:32b" };
        return { model: "qwen3:32b" };
      }),
    };

    try {
      await requestSessionUsage("dup-1", "chief");
      await requestSetSessionModel("dup-1", "qwen3:32b", "custom:strata", undefined, "chief");
      await requestAttachFile("dup-1", "/tmp/a.txt", undefined, undefined, "chief");
    } finally {
      vi.unstubAllGlobals();
  mockGatewayClient.current = null;
    }

    expect(wireCalls).toEqual([
      { method: "session.usage", params: expect.objectContaining({ session_id: "dup-1", profile: "chief" }) },
      { method: "config.set", params: expect.objectContaining({ session_id: "dup-1", profile: "chief" }) },
      { method: "file.attach", params: expect.objectContaining({ session_id: "dup-1", profile: "chief" }) },
    ]);
  });

  it("P1-1 & P1-2: refuses downgrade on capabilities:null or HTTP/RPC 500 with 'unknown method', enforces strict getSession(id, profile), and maps events via replay_epoch", async () => {
    setFakeWindow(true);

    // Case A: capabilities: null MUST fail closed (NOT downgrade to legacy strip).
    const nullCapsWs = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({
          result: {
            instance_id: "inst-null-caps",
            profile_id: "/tmp/h",
            authority_epoch: 1,
            capabilities: null,
          },
        });
      }
    });
    const nullCapsClient = new GatewayClient(nullCapsWs.factory);
    await nullCapsClient.connect();
    await new Promise((r) => setTimeout(r, 10));
    expect(nullCapsClient.describeState).toBe("failed");
    await expect(
      nullCapsClient.request("prompt.submit", {
        session_id: "s1",
        text: "null caps must fail closed",
        expected_route: "rt1:11111111111111111111111111111111",
      }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    expect(nullCapsWs.sent.some((f) => f.method === "prompt.submit")).toBe(false);
    nullCapsClient.close();

    // Case B: RPC 500 containing "unknown method" text MUST fail closed (ONLY -32601 marks legacy).
    const rpc500Ws = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({ error: { code: 500, message: "proxy error: unknown method while restarting" } });
      }
    });
    const rpc500Client = new GatewayClient(rpc500Ws.factory);
    await rpc500Client.connect();
    await new Promise((r) => setTimeout(r, 10));
    expect(rpc500Client.describeState).toBe("failed");
    await expect(
      rpc500Client.request("prompt.submit", {
        session_id: "s1",
        text: "500 unknown method must fail closed",
        expected_route: "rt1:11111111111111111111111111111111",
      }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    rpc500Client.close();

    // Case C (P1-1): Non-native socket with pending describe MUST probe runtime.describe before stripping expected_route.
    setFakeWindow(false);
    const nonNativeWs = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({
          result: {
            instance_id: "inst-nn-guard",
            profile_id: "/tmp/h",
            authority_epoch: 1,
            capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
          },
        });
      }
      if (frame.method === "prompt.submit") {
        return reply({ result: { admission_id: "adm-nn", status: "started" } });
      }
    });
    const nnClient = new GatewayClient(nonNativeWs.factory);
    await nnClient.connect();
    await nnClient.request("prompt.submit", {
      session_id: "s1",
      text: "non-native pending probe",
      client_message_id: "sub-nn-pending",
      expected_route: "rt1:55555555555555555555555555555555",
    });
    expect(nonNativeWs.sent.some((f) => f.method === "runtime.describe")).toBe(true);
    expect(nonNativeWs.sent.find((f) => f.method === "prompt.submit")?.params?.expected_route).toBe(
      "rt1:55555555555555555555555555555555",
    );
    nnClient.close();

    // Case D (P1-2): Explicit profile getSession NEVER falls back to unscoped session, and resolveProfileForEvent uses replay_epoch.
    const tracker = new SessionBindings();
    tracker.noteSessionResult("session.resume", "s-same", { subscription_id: "sub-unscoped", replay_epoch: "ep-unscoped" });
    expect(tracker.getSession("s-same", "chief")).toBeUndefined();
    tracker.noteSessionResult("session.resume", "s-same", { subscription_id: "sub-chief", replay_epoch: "ep-chief" }, "chief");
    tracker.noteSessionResult("session.resume", "s-same", { subscription_id: "sub-cfo", replay_epoch: "ep-cfo" }, "cfo");
    expect(tracker.resolveProfileForEvent("s-same", "ep-chief")).toBe("chief");
    expect(tracker.resolveProfileForEvent("s-same", "ep-cfo")).toBe("cfo");
    expect(tracker.resolveProfileForEvent("s-same", undefined, "sub-cfo")).toBe("cfo");
    expect(tracker.resolveProfileForEvent("s-same", undefined, undefined)).toBeUndefined();
  });

  it("P0-A & P1-8: noteEvent refuses to overwrite sole binding replayEpoch with foreign epoch, malformed non-string capabilities fail closed, and unrecognized non-native pending describe blocks first tokenless guarded write", async () => {
    // 1. P0-A: Sole binding ("chief", "dup-1", replayEpoch="ep-chief") MUST NOT be overwritten by early foreign frame ("ep-cfo").
    const tracker = new SessionBindings();
    tracker.noteSessionResult(
      "session.resume",
      "dup-1",
      { replay_epoch: "ep-chief", subscription_id: "sub-chief", execution_generation: 2 },
      "chief",
    );
    tracker.noteEvent({
      type: "message.start",
      session_id: "dup-1",
      replay_epoch: "ep-cfo",
      execution_generation: 99,
      payload: {},
    });
    expect(tracker.getSession("dup-1", "chief")?.replayEpoch).toBe("ep-chief");
    expect(tracker.getSession("dup-1", "chief")?.executionGeneration).toBe(2);
    expect(tracker.isForeignEventForProfile("dup-1", "chief", "ep-cfo")).toBe(true);
    expect(tracker.isForeignEventForProfile("dup-1", "chief", "ep-chief")).toBe(false);

    // 2. P1-8a: capabilities array containing non-string elements MUST fail closed (NOT downgrade or resolve).
    setFakeWindow(true);
    const badCapsWs = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({
          result: {
            instance_id: "inst-bad-caps",
            profile_id: "/tmp/h",
            authority_epoch: 1,
            capabilities: [ROUTE_GUARD_CAPABILITY, 123, null],
          },
        });
      }
    });
    const badCapsClient = new GatewayClient(badCapsWs.factory);
    await badCapsClient.connect();
    await new Promise((r) => setTimeout(r, 10));
    expect(badCapsClient.describeState).toBe("failed");
    await expect(
      badCapsClient.request("prompt.submit", {
        session_id: "s1",
        text: "bad caps must fail closed",
        expected_route: "rt1:11111111111111111111111111111111",
      }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    expect(badCapsWs.sent.some((f) => f.method === "prompt.submit")).toBe(false);
    badCapsClient.close();

    // 3. P1-8b: Unrecognized non-native socket (describeState="pending") receiving a tokenless prompt.submit
    // (NO expected_route) MUST still negotiate runtime.describe first and block tokenless writes!
    setFakeWindow(false);
    const nonNativeTokenlessWs = createFakeWsFactory((frame, reply) => {
      if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
      if (frame.method === "runtime.describe") {
        return reply({
          result: {
            instance_id: "inst-nn-tokenless",
            profile_id: "/tmp/h",
            authority_epoch: 1,
            capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
          },
        });
      }
      if (frame.method === "prompt.submit") {
        return reply({ result: { admission_id: "adm-should-not-happen", status: "started" } });
      }
    });
    const nnTokenlessClient = new GatewayClient(nonNativeTokenlessWs.factory);
    await nnTokenlessClient.connect();
    expect(nnTokenlessClient.isCanonicalGateway).toBe(false);
    expect(nnTokenlessClient.describeState).toBe("pending");
    await expect(
      nnTokenlessClient.request("prompt.submit", {
        session_id: "s1",
        text: "first write without expected_route on non-native socket",
      }),
    ).rejects.toBeInstanceOf(RouteUnconfirmedError);
    expect(nonNativeTokenlessWs.sent.some((f) => f.method === "runtime.describe")).toBe(true);
    expect(nonNativeTokenlessWs.sent.some((f) => f.method === "prompt.submit")).toBe(false);
    nnTokenlessClient.close();
  });

  it.each(["prompt.submit", "prompt.replace_queued", "session.mutate"])(
    "renegotiates %s on the socket opened by the write after a legacy -32601",
    async (method) => {
      setFakeWindow(false);
      const old = createFakeWsFactory((frame, reply) => {
        if (frame.method === "runtime.describe") return reply({ error: { code: -32601 } });
        reply({ result: {} });
      });
      let describe!: () => void;
      const fresh = createFakeWsFactory((frame, reply) => {
        if (frame.method === "runtime.describe") {
          describe = () => reply({ result: {
            instance_id: "new", authority_epoch: 2, capabilities: [ROUTE_GUARD_CAPABILITY],
          } });
        } else if (frame.method === "session.mutate") {
          reply({ result: { session_id: "sid", operation: "rewind", revision: 2 } });
        } else if (frame.method === "prompt.submit") {
          reply({ result: { admission_id: "a", ref: { profile_id: "/abs/path/hermes-home", session_id: "sid" }, status: "started" } });
        } else reply({ result: {} });
      });
      let first: WebSocket | undefined;
      const client = new GatewayClient(() => first ? fresh.factory() : (first = old.factory()));
      const token = "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      await client.request("prompt.submit", { session_id: "sid", text: "old", expected_route: token });
      expect(client.describeState).toBe("not_canonical");
      expect(old.sent.at(-1)?.params).not.toHaveProperty("expected_route");
      first!.close();
      first!.onclose?.({ code: 1006 } as CloseEvent);
      const rewind = method === "session.mutate";
      const unguarded = client.request(method, {
        session_id: "sid", ...(rewind ? { operation: "rewind", payload: {} } : { text: "unprotected" }),
      });
      const write = client.request(method, {
        session_id: "sid",
        ...(rewind ? { operation: "rewind", request_id: "rw", expected_revision: 1, expected_generation: 0, payload: { target_message_id: 1, expected_route: token } }
          : { text: "new", expected_route: token }),
      });
      await vi.waitFor(() => expect(fresh.sent.map((f) => f.method)).toContain("runtime.describe"));
      expect(fresh.sent.some((f) => f.method === method)).toBe(false);
      describe();
      await expect(unguarded).rejects.toBeInstanceOf(RouteUnconfirmedError);
      await write;
      expect(fresh.sent.filter((f) => f.method === method)).toHaveLength(1);
      expect(fresh.sent.filter((f) => f.method === "runtime.describe")).toHaveLength(1);
      const sent = fresh.sent.find((f) => f.method === method)?.params;
      expect(rewind ? sent?.payload : sent).toMatchObject({ expected_route: token });
      client.close();
    },
  );
});
