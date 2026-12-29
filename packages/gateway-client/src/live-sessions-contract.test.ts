import { describe, expect, it, vi } from "vitest";
import {
  CanonicalSessionEngine,
  SessionBindings,
  activeAdmissions,
  translateCanonicalRequest,
} from "./index";

describe("H200 Batch 4 canonical wire contract (null omission & fork_local)", () => {
  it("omits null/undefined keys on sessions.watch and enforces mutually exclusive selectors", () => {
    const bindings = new SessionBindings();

    const defaultWatch = translateCanonicalRequest("sessions.watch", {}, bindings);
    expect(defaultWatch).toEqual({ kind: "send", method: "sessions.watch", params: {} });

    const nullKeys = translateCanonicalRequest(
      "sessions.watch",
      { profile: null, profiles: null } as unknown as Record<string, unknown>,
      bindings,
    );
    expect(nullKeys).toEqual({ kind: "send", method: "sessions.watch", params: {} });
    expect("profile" in (nullKeys as { params: Record<string, unknown> }).params).toBe(false);
    expect("profiles" in (nullKeys as { params: Record<string, unknown> }).params).toBe(false);

    const singleProfile = translateCanonicalRequest(
      "sessions.watch",
      { profile: "research", profiles: null } as unknown as Record<string, unknown>,
      bindings,
    );
    expect(singleProfile).toEqual({
      kind: "send",
      method: "sessions.watch",
      params: { profile: "research" },
    });
    expect("profiles" in (singleProfile as { params: Record<string, unknown> }).params).toBe(false);

    const allProfiles = translateCanonicalRequest(
      "sessions.watch",
      { profiles: "all", profile: null } as unknown as Record<string, unknown>,
      bindings,
    );
    expect(allProfiles).toEqual({
      kind: "send",
      method: "sessions.watch",
      params: { profiles: "all" },
    });
    expect("profile" in (allProfiles as { params: Record<string, unknown> }).params).toBe(false);

    expect(() =>
      translateCanonicalRequest(
        "sessions.watch",
        { profile: "research", profiles: "all" },
        bindings,
      ),
    ).toThrow();
  });

  it("sends strictly empty params on sessions.unwatch", () => {
    const bindings = new SessionBindings();
    const unwatch = translateCanonicalRequest(
      "sessions.unwatch",
      { profile: null, extra: "bad" } as unknown as Record<string, unknown>,
      bindings,
    );
    expect(unwatch).toEqual({ kind: "send", method: "sessions.unwatch", params: {} });
  });

  it("translates session.fork_local strictly without null profile keys", () => {
    const bindings = new SessionBindings();

    const omittedProfile = translateCanonicalRequest(
      "session.fork_local",
      { session_id: "im-1", request_id: "fork-1", profile: null } as unknown as Record<string, unknown>,
      bindings,
    );
    expect(omittedProfile).toEqual({
      kind: "send",
      method: "session.fork_local",
      params: { session_id: "im-1", request_id: "fork-1" },
    });
    expect("profile" in (omittedProfile as { params: Record<string, unknown> }).params).toBe(false);

    const explicitProfile = translateCanonicalRequest(
      "session.fork_local",
      { session_id: "im-1", request_id: "fork-2", profile: "research" },
      bindings,
    );
    expect(explicitProfile).toEqual({
      kind: "send",
      method: "session.fork_local",
      params: { session_id: "im-1", request_id: "fork-2", profile: "research" },
    });

    expect(() =>
      translateCanonicalRequest("session.fork_local", { session_id: "im-1", request_id: "" }, bindings),
    ).toThrow();
    expect(() =>
      translateCanonicalRequest(
        "session.fork_local",
        { session_id: "im-1", request_id: "x".repeat(241) },
        bindings,
      ),
    ).toThrow();
  });

  it("translates session.detach as a plain viewer leave without end_reason or null profile", () => {
    const bindings = new SessionBindings();
    bindings.noteSessionResult("session.resume", "im-1", { subscription_id: "sub-42", session_id: "im-1" });
    const detach = translateCanonicalRequest(
      "session.detach",
      { session_id: "im-1", profile: null } as unknown as Record<string, unknown>,
      bindings,
    );
    expect(detach).toEqual({
      kind: "send",
      method: "session.detach",
      params: { session_id: "im-1", subscription_id: "sub-42" },
    });
    expect("end_reason" in (detach as { params: Record<string, unknown> }).params).toBe(false);
    expect("profile" in (detach as { params: Record<string, unknown> }).params).toBe(false);
  });

  it("never passes null profile or unknown desktop_viewing key on session.resume", () => {
    const bindings = new SessionBindings();
    const resume = translateCanonicalRequest(
      "session.resume",
      { session_id: "im-1", profile: null, desktop_viewing: true } as unknown as Record<string, unknown>,
      bindings,
    );
    expect(resume.kind).toBe("send");
    const params = (resume as { params: Record<string, unknown> }).params;
    expect("profile" in params).toBe(false);
    expect("desktop_viewing" in params).toBe(false);
  });

  it("activeAdmissions prefers IM display_text and preserves displayTruncated", () => {
    const rows = activeAdmissions({
      session_id: "im-1",
      pending: [
        {
          admission_id: "adm-1",
          input_id: "in-1",
          status: "started",
          text: "raw fallback",
          display_text: "clean IM prompt",
          display_truncated: true,
          display_kind: null,
          automation: false,
        },
        {
          admission_id: "adm-2",
          input_id: "in-2",
          status: "queued",
          text: "hidden",
          display_text: "hidden",
          display_kind: "hidden",
        },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      admissionId: "adm-1",
      inputId: "in-1",
      text: "clean IM prompt",
      displayTruncated: true,
    });
    expect(rows[1]?.text).toBeUndefined();
  });

  it("announces clientIdentity via client.capabilities without clobbering serverRequestsSupported on older Core", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const bindings = new SessionBindings();
    const engine = new CanonicalSessionEngine(bindings, new Map(), {
      send: (text) => {
        sent.push(JSON.parse(text));
      },
      event: vi.fn(),
      ready: vi.fn(),
      restored: vi.fn(),
      failed: vi.fn(),
      request: () => false,
      redial: vi.fn(),
      clientIdentity: () => ({ name: "desktop", kind: "desktop" }),
    });

    engine.handleFrame(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "gateway.ready", payload: {} },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    const serverReqCap = sent.find(
      (f) =>
        f.method === "client.capabilities" &&
        (f.params as Record<string, unknown>)?.server_requests === true,
    );
    const clientCap = sent.find(
      (f) =>
        f.method === "client.capabilities" &&
        Boolean((f.params as Record<string, unknown>)?.client),
    );
    expect(serverReqCap).toBeDefined();
    expect(clientCap?.params).toEqual({ client: { name: "desktop", kind: "desktop" } });

    engine.handleFrame(
      JSON.stringify({ jsonrpc: "2.0", id: serverReqCap!.id, result: { server_requests: ["clarify"] } }),
    );
    expect(engine.serverRequestsSupported).toBe(true);

    // Older Core rejects unknown `client` field — must NOT flip serverRequestsSupported to false.
    engine.handleFrame(
      JSON.stringify({ jsonrpc: "2.0", id: clientCap!.id, error: { code: 4000, message: "unknown key" } }),
    );
    expect(engine.serverRequestsSupported).toBe(true);
    engine.detach(new Error("done"));
  });

  it("P0-2: CanonicalSessionEngine invokes observer.onReply synchronously between batched frames (TauriLinkSocket poll)", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const order: string[] = [];
    const bindings = new SessionBindings();
    const engine = new CanonicalSessionEngine(bindings, new Map(), {
      send: (text) => {
        sent.push(JSON.parse(text));
      },
      event: (frame) => {
        order.push(`event:${frame.type}:seq=${(frame.payload as { seq?: number })?.seq}`);
      },
      ready: vi.fn(),
      restored: vi.fn(),
      failed: vi.fn(),
      request: () => false,
      redial: vi.fn(),
    });

    const pending = engine.request(
      "sessions.watch",
      { profiles: "all" },
      10_000,
      {
        beforeSend: () => {},
        onDispatched: () => {},
        onReply: (result: unknown) => {
          order.push(`reply:seq=${(result as { seq?: number })?.seq}`);
        },
      } as unknown as Parameters<CanonicalSessionEngine["request"]>[3],
    );
    const watchReq = sent.find((f) => f.method === "sessions.watch");
    expect(watchReq).toBeDefined();

    // Simulate a single TauriLinkSocket poll batch delivering [old seq=51, watch reply, new seq=1] synchronously!
    engine.handleFrame(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "sessions.activity", payload: { profile: "default", seq: 51, items: [] } },
      }),
    );
    engine.handleFrame(
      JSON.stringify({
        jsonrpc: "2.0",
        id: watchReq!.id,
        result: { watching: true, seq: 0 },
      }),
    );
    engine.handleFrame(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "event",
        params: { type: "sessions.activity", payload: { profile: "default", seq: 1, items: [] } },
      }),
    );

    await pending;
    expect(order).toEqual([
      "event:sessions.activity:seq=51",
      "reply:seq=0",
      "event:sessions.activity:seq=1",
    ]);
    engine.detach(new Error("done"));
  });
});
