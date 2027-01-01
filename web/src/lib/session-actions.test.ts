import { describe, expect, it, vi } from "vitest";
import { AttachmentUploadResult } from "@hermes/protocol";
import {
  SessionBindings,
  normalizeCanonicalResult,
  parseProviderModelValue,
  ROUTE_GUARD_CAPABILITY,
  translateCanonicalRequest,
} from "@hermes/gateway-client";
import { buildGatewayModelConfigValue } from "./provider-id";
import { extractRouteMismatch } from "./session-route";
import { GatewayClient, GatewayRpcError } from "./gateway-client";
import { fetchCronJobsAcrossProfiles } from "@/hooks/use-cron";
import { __resetSessionProfilesForTests } from "./session-profile";

describe("session action adapter", () => {
  it("translates session.create, prompt.submit, interrupt, redirect, approval, clarify, close, usage, title, compress, and model/reasoning picks", () => {
    const tracker = new SessionBindings();
    tracker.noteDescribe({
      instance_id: "inst-1",
      profile_id: "/tmp/hermes",
      authority_epoch: 3,
      capabilities: ["durable-admission-v1", "event-replay-v1"],
    });
    expect(tracker.isCanonicalGateway).toBe(true);

    // session.create rewrites reasoning_effort -> reasoning and source desktop -> gui
    expect(
      translateCanonicalRequest(
        "session.create",
        { cwd: "/repo", reasoning_effort: "high", source: "desktop", cols: 96, profile: "work" },
        tracker,
      ),
    ).toEqual({
      kind: "send",
      method: "session.create",
      params: { cwd: "/repo", reasoning: "high", source: "gui", profile: "work" },
    });

    // Feed canonical session.resume snapshot into tracker
    tracker.noteSessionResult(
      "session.resume",
      "s1",
      {
        session_id: "s1",
        stored_session_id: "s1",
        revision: 4,
        execution_generation: 2,
        subscription_id: "sub-99",
        replay_epoch: "ep-1",
        last_sequence: 12,
        prompts: [
          { kind: "approval", prompt_id: "apr-1", execution_generation: 2, choices: ["once", "deny"] },
          { kind: "clarify", prompt_id: "clr-1", execution_generation: 2, question: "Pick?", choices: ["A"] },
        ],
        info: { desktop_protocol: "hermes-gateway-v1" },
      },
      "work",
    );

    // prompt.submit maps client_message_id -> submission_id, images -> attachments
    expect(
      translateCanonicalRequest(
        "prompt.submit",
        {
          session_id: "s1",
          text: "hello",
          client_message_id: "cm-1",
          queued: true,
          images: ["/tmp/a.png", "/tmp/b.webp"],
        },
        tracker,
      ),
    ).toEqual({
      kind: "send",
      method: "prompt.submit",
      params: {
        session_id: "s1",
        text: "hello",
        submission_id: "cm-1",
        queued: true,
        profile: "work",
        attachments: [
          { path: "/tmp/a.png", mime: "image/png" },
          { path: "/tmp/b.webp", mime: "image/webp" },
        ],
      },
    });

    // session.interrupt & session.redirect attach tracked execution_generation
    expect(translateCanonicalRequest("session.interrupt", { session_id: "s1" }, tracker)).toEqual({
      kind: "send",
      method: "session.interrupt",
      params: { session_id: "s1", execution_generation: 2, profile: "work" },
    });
    expect(translateCanonicalRequest("session.retry_now", { session_id: "s1" }, tracker)).toEqual({
      kind: "send",
      method: "session.retry_now",
      params: { session_id: "s1", profile: "work" },
    });
    expect(
      translateCanonicalRequest("session.redirect", { session_id: "s1", text: "pivot" }, tracker),
    ).toEqual({
      kind: "send",
      method: "session.redirect",
      params: { session_id: "s1", text: "pivot", execution_generation: 2, profile: "work" },
    });

    // approval.respond & clarify.respond map request_id -> prompt_id + execution_generation
    expect(
      translateCanonicalRequest(
        "approval.respond",
        { session_id: "s1", request_id: "apr-1", choice: "approve" },
        tracker,
      ),
    ).toEqual({
      kind: "send",
      method: "approval.respond",
      params: {
        session_id: "s1",
        execution_generation: 2,
        prompt_id: "apr-1",
        choice: "once",
        profile: "work",
      },
    });
    expect(
      translateCanonicalRequest(
        "clarify.respond",
        { session_id: "s1", request_id: "clr-1", answer: "A" },
        tracker,
      ),
    ).toEqual({
      kind: "send",
      method: "clarify.respond",
      params: {
        session_id: "s1",
        execution_generation: 2,
        prompt_id: "clr-1",
        answer: "A",
        profile: "work",
      },
    });

    // session.close -> session.detach; session.usage -> session.stats
    expect(translateCanonicalRequest("session.close", { session_id: "s1" }, tracker)).toEqual({
      kind: "send",
      method: "session.detach",
      params: {
        session_id: "s1",
        subscription_id: "sub-99",
        end_reason: "client_close",
        profile: "work",
      },
    });
    expect(translateCanonicalRequest("session.usage", { session_id: "s1" }, tracker)).toEqual({
      kind: "send",
      method: "session.stats",
      params: { session_id: "s1", profile: "work" },
    });

    // session.title read -> noop; write -> session.mutate(rename)
    expect(translateCanonicalRequest("session.title", { session_id: "s1" }, tracker)).toEqual({
      kind: "noop",
      result: { session_key: "s1" },
    });
    expect(
      translateCanonicalRequest("session.title", { session_id: "s1", title: "New Title" }, tracker),
    ).toEqual({
      kind: "mutate",
      sessionId: "s1",
      operation: "rename",
      payload: { title: "New Title" },
      profile: "work",
      needsGeneration: false,
    });

    // session.compress -> session.mutate(compress)
    expect(
      translateCanonicalRequest("session.compress", { session_id: "s1", focus_topic: "auth" }, tracker),
    ).toEqual({
      kind: "mutate",
      sessionId: "s1",
      operation: "compress",
      payload: { focus: "auth" },
      profile: "work",
      needsGeneration: true,
    });

    // config.set(model / reasoning) -> session.mutate; config.set(yolo) stays passthrough
    expect(
      translateCanonicalRequest(
        "config.set",
        { session_id: "s1", key: "model", value: "deepseek:deepseek-v4" },
        tracker,
      ),
    ).toEqual({
      kind: "mutate",
      sessionId: "s1",
      operation: "model",
      payload: { model: "deepseek-v4", provider: "deepseek" },
      profile: "work",
      needsGeneration: true,
    });
    expect(
      translateCanonicalRequest(
        "config.set",
        { session_id: "s1", key: "reasoning", value: "high" },
        tracker,
      ),
    ).toEqual({
      kind: "mutate",
      sessionId: "s1",
      operation: "reasoning",
      payload: { effort: "high" },
      profile: "work",
      needsGeneration: true,
    });
    expect(
      translateCanonicalRequest(
        "config.set",
        { session_id: "s1", key: "yolo", value: "1" },
        tracker,
      ),
    ).toEqual({ kind: "passthrough" });

    // Reconnect session.resume with since_seq -> resume-with-replay
    expect(
      translateCanonicalRequest(
        "session.resume",
        { session_id: "s1", since_seq: 12, since_session_id: "s1", epoch: "ep-1" },
        tracker,
      ),
    ).toEqual({
      kind: "resume-with-replay",
      sessionId: "s1",
      profile: "work",
      lastSequence: 12,
      replayEpoch: "ep-1",
    });
  });

  it.each([
    ["approve", "once"], ["allow", "once"], ["once", "once"],
    ["deny", "deny"], ["session", "session"], ["always", "always"],
  ])("maps %s to %s using the approval's own generation", (choice, expected) => {
    const tracker = new SessionBindings();
    tracker.noteEvent({
      type: "approval.request", session_id: "s",
      payload: { prompt_id: "a", execution_generation: 7, choices: ["once", "deny", "session", "always"] },
    });
    tracker.noteEvent({ type: "message.start", session_id: "s", execution_generation: 8 });
    expect(translateCanonicalRequest("approval.respond", {
      session_id: "s", request_id: "a", choice, all: true,
    }, tracker)).toEqual({
      kind: "send", method: "approval.respond",
      params: { session_id: "s", prompt_id: "a", execution_generation: 7, choice: expected },
    });
  });

  it("refuses unknown decisions and scopes the prompt did not offer", () => {
    const tracker = new SessionBindings();
    tracker.noteEvent({
      type: "approval.request", session_id: "s",
      payload: { prompt_id: "limited", execution_generation: 7, choices: ["once", "deny"] },
    });
    for (const choice of ["session", "always", "unexpected"]) {
      expect(() => translateCanonicalRequest("approval.respond", {
        session_id: "s", request_id: "limited", choice,
      }, tracker)).toThrow();
    }
  });

  it("drops settled prompt metadata by kind and generation and replaces it on resume", () => {
    const tracker = new SessionBindings();
    const approval = { kind: "approval", prompt_id: "a", execution_generation: 7, choices: ["once", "deny"] };
    const clarify = { kind: "clarify", prompt_id: "c", execution_generation: 7, question: "Q?", choices: [] };
    tracker.noteSessionResult("session.resume", "s", { execution_generation: 7, prompts: [approval, clarify] });
    const prompts = tracker.getSession("s")!.prompts;
    const settle = (type: string, prompt_id: string, execution_generation: number) =>
      tracker.noteEvent({ session_id: "s", type, payload: { prompt_id, execution_generation } });
    settle("approval.settled", "a", 6);
    settle("clarify.settled", "a", 7);
    expect(prompts.has("a")).toBe(true);
    expect(tracker.getSession("s")!.executionGeneration).toBe(7);
    settle("approval.settled", "a", 7);
    expect([...prompts.keys()]).toEqual(["c"]);
    expect(translateCanonicalRequest("clarify.respond", {
      session_id: "s", request_id: "c", answer: "", question_id: "ignore",
    }, tracker)).toEqual({
      kind: "send", method: "clarify.respond",
      params: { session_id: "s", prompt_id: "c", execution_generation: 7, answer: "" },
    });
    settle("clarify.settled", "c", 7);
    expect(prompts.size).toBe(0);
    tracker.noteEvent({ type: "approval.request", session_id: "s", payload: approval });
    tracker.noteSessionResult("session.resume", "s", { prompts: [] });
    expect(tracker.getSession("s")!.prompts.size).toBe(0);
  });

  it("normalizes canonical prompt.submit & session.resume receipts and AttachmentUploadResult without filename", () => {
    const submitNormalized = normalizeCanonicalResult(
      "prompt.submit",
      { admission_id: "adm-1", request_id: "cm-7", status: "started" },
      { session_id: "s1", client_message_id: "cm-7" },
    ) as Record<string, unknown>;
    expect(submitNormalized.client_message_id).toBe("cm-7");
    expect(submitNormalized.turn_id).toBeUndefined();
    expect(submitNormalized.admission_id).toBe("adm-1");

    const parsedUpload = AttachmentUploadResult.parse({
      ok: true,
      path: "/tmp/uploads/web-abc-report.pdf",
      size: 1024,
    });
    expect(parsedUpload.filename).toBe("web-abc-report.pdf");
  });

  it("executes canonical reconnect replay and halts on mutation conflict end-to-end over GatewayClient", async () => {
    __resetSessionProfilesForTests();
    (globalThis as { window?: unknown }).window = {
      location: { href: "http://127.0.0.1:9120/", protocol: "http:" },
      __HERMES_RUNTIME__: {
        platform: "web",
        connectionMode: "local",
        apiBaseUrl: "http://127.0.0.1:49152",
        gatewayUrl: "ws://127.0.0.1:49152/api/ws",
        nativeGateway: true,
      },
    };
    const sent: Array<{ id: string; method: string; params: Record<string, unknown> }> = [];
    let socket!: {
      readyState: number;
      onopen: (() => void) | null;
      onmessage: ((ev: { data: string }) => void) | null;
      onclose: (() => void) | null;
      onerror: (() => void) | null;
      send: (raw: string) => void;
      close: () => void;
    };
    let mutateCalls = 0;

    const client = new GatewayClient(() => {
      socket = {
        readyState: WebSocket.OPEN,
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send: (raw: string) => {
          const frame = JSON.parse(raw) as { id: string; method: string; params: Record<string, unknown> };
          sent.push(frame);
          const reply = (payload: Record<string, unknown>) =>
            queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...payload }) }));

          if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
          if (frame.method === "runtime.describe") {
            return reply({
              result: { instance_id: "inst-1", profile_id: "/tmp/h", authority_epoch: 1, capabilities: ["durable-admission-v1"] },
            });
          }
          if (frame.method === "session.events.since") {
            return reply({
              result: {
                events: [{ type: "message.delta", session_id: "s1", seq: 6, replay_epoch: "ep-1", payload: { text: "hi" } }],
                latest_seq: 6,
                last_sequence: 5,
                epoch: "ep-1",
                replay_epoch: "ep-1",
                truncated: false,
                snapshot_required: false,
                count: 1,
              },
            });
          }
          if (frame.method === "session.resume") {
            return reply({
              result: {
                session_id: "s1",
                stored_session_id: "s1",
                messages: [],
                message_count: 1,
                running: false,
                authority_epoch: 1,
                replay_epoch: "ep-1",
                last_sequence: 6,
                subscription_id: "sub-1",
                revision: 2,
                execution_generation: 3,
                pending: [],
                prompts: [],
                info: { desktop_protocol: "hermes-gateway-v1" },
              },
            });
          }
          if (frame.method === "session.mutate") {
            mutateCalls += 1;
            if (mutateCalls === 1) {
              return reply({
                error: {
                  code: 4001,
                  message: "revision_conflict",
                  data: { reason: "revision_conflict", revision: 5, execution_generation: 4 },
                },
              });
            }
            return reply({ result: { session_id: "s1", operation: "rename", title: "Renamed", revision: 6 } });
          }
        },
        close: () => {},
      };
      queueMicrotask(() => { socket.onopen?.(); socket.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }) }); });
      return socket as unknown as WebSocket;
    });

    await client.connect();
    await new Promise((r) => setTimeout(r, 10));
    expect(client.isCanonicalGateway).toBe(true);

    const resumed = await client.request<Record<string, unknown>>("session.resume", {
      session_id: "s1",
      since_seq: 5,
      since_session_id: "s1",
      epoch: "ep-1",
    });
    expect(sent.some((f) => f.method === "session.events.since")).toBe(true);
    const resumeCall = sent.find((f) => f.method === "session.resume");
    expect(resumeCall?.params).toEqual({ session_id: "s1", profile: "default", omit_messages: true });
    expect((resumed.replay as { events: unknown[] }).events).toHaveLength(1);

    await expect(client.request("session.title", { session_id: "s1", title: "Renamed" }))
      .rejects.toThrow("revision_conflict");
    expect(mutateCalls).toBe(1);

    // H353 A-2: tracker must have synced error.data.revision/execution_generation so the next mutation succeeds.
    const renamed = await client.request<Record<string, unknown>>("session.title", {
      session_id: "s1",
      title: "Renamed",
    });
    expect(mutateCalls).toBe(2);
    expect(renamed.title).toBe("Renamed");
    const mutateFrames = sent.filter((f) => f.method === "session.mutate");
    expect(mutateFrames[0]?.params.expected_revision).toBe(2);
    expect(mutateFrames[1]?.params.expected_revision).toBe(5);
    client.close();
    delete (globalThis as { window?: unknown }).window;
  });

  it("prefers per-session replayEpoch over process epoch and requests full snapshot on reset/truncated", async () => {
    const tracker = new SessionBindings();
    tracker.noteDescribe({
      instance_id: "inst-2",
      profile_id: "/tmp/hermes",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1", "event-replay-v1"],
    });
    tracker.noteSessionResult(
      "session.resume",
      "s-replay",
      {
        session_id: "s-replay",
        replay_epoch: "session-epoch-42",
        revision: 3,
        execution_generation: 1,
      },
      "work",
    );

    // Even if a caller passes the process-wide epoch, canonical translation must send the session epoch.
    const action = translateCanonicalRequest(
      "session.resume",
      { session_id: "s-replay", since_seq: 9, epoch: "process-epoch-999" },
      tracker,
    );
    expect(action).toEqual({
      kind: "resume-with-replay",
      sessionId: "s-replay",
      profile: "work",
      lastSequence: 9,
      replayEpoch: "session-epoch-42",
    });

    // A reset is followed by bounded pages under a fresh subscription fence.
    const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
    const { executeSessionAction } = await import("@hermes/gateway-client");
    const resumed = await executeSessionAction<Record<string, unknown>>(
      "session.resume",
      { session_id: "s-replay", since_seq: 9, epoch: "process-epoch-999" },
      tracker,
      {
        send: async <T,>(method: string, params: Record<string, unknown> = {}) => {
          sent.push({ method, params });
          if (method === "session.events.since") {
            return { session_id: "s-replay", events: [], reset: true, truncated: false } as T;
          }
          if (method === "session.transcript") return { session_id: "s-replay", rows: [], next_cursor: null } as T;
          return {
            last_sequence: 0,
            session_id: "s-replay",
            stored_session_id: "s-replay",
            messages: [{ role: "assistant", content: "recovered" }],
            replay_epoch: "session-epoch-43",
            revision: 4,
            execution_generation: 1,
          } as T;
        },
        replayOpenRequests: () => {},
        isRpcError: (err): err is never => err instanceof GatewayRpcError,
      },
    );
    expect(sent[0]).toEqual({
      method: "session.events.since",
      params: {
        session_id: "s-replay",
        last_sequence: 9,
        replay_epoch: "session-epoch-42",
        profile: "work",
      },
    });
    expect(sent[1]).toEqual({
      method: "session.resume",
      params: {
        session_id: "s-replay",
        omit_messages: true,
        profile: "work",
      },
    });
    expect((resumed.replay as { reset?: boolean }).reset).toBe(true);
  });

  it("produces explicit attachments from prepareComposerPrompt and forwards them through canonical prompt.submit", async () => {
    const { prepareComposerPrompt } = await import("./composer-prompt");
    const attachImageBytes = vi.fn(async () => ({
      attached: true,
      path: "/tmp/work/uploads/paste-1.png",
      name: "paste-1.png",
      text: "A screenshot of a dashboard",
    }));
    const prepared = await prepareComposerPrompt(
      "s-img",
      {
        text: "describe this image",
        attachments: [
          {
            id: "att-1",
            kind: "image",
            name: "paste-1.png",
            path: "/tmp/local/paste-1.png",
            mimeType: "image/png",
            source: "path",
            status: "ready",
          },
        ],
      },
      {
        attachImage: vi.fn(),
        attachImageBytes,
        remote: true,
        readImageBytes: vi.fn(async () => ({
          contentBase64: "iVBORw0KGgo=",
          filename: "paste-1.png",
        })),
        detectDroppedPath: vi.fn(),
      },
    );
    expect(prepared.attachments).toEqual([
      { path: "/tmp/work/uploads/paste-1.png", mime: "image/png" },
    ]);

    const tracker = new SessionBindings();
    tracker.noteDescribe({
      instance_id: "inst-3",
      profile_id: "/tmp/hermes",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1", "event-replay-v1"],
    });
    const action = translateCanonicalRequest(
      "prompt.submit",
      {
        session_id: "s-img",
        text: prepared.promptText,
        profile: "work",
        attachments: prepared.attachments,
        client_message_id: "sub-img-1",
      },
      tracker,
    );
    expect(action).toEqual({
      kind: "send",
      method: "prompt.submit",
      params: {
        session_id: "s-img",
        text: prepared.promptText,
        submission_id: "sub-img-1",
        profile: "work",
        attachments: [{ path: "/tmp/work/uploads/paste-1.png", mime: "image/png" }],
      },
    });
  });

  it("fans out /api/cron/jobs per profile cleanly without calling ?profile=all", async () => {
    const fetchJobs = vi.fn(async (profileName: string) => [
      { id: `j-${profileName}`, name: `Job ${profileName}`, prompt: "hi", schedule: "* * * * *", enabled: true },
    ]);
    const jobs = await fetchCronJobsAcrossProfiles({
      fetchProfiles: async () => ["default", "work"],
      fetchJobsForProfile: fetchJobs as never,
    });
    expect(fetchJobs).toHaveBeenCalledTimes(2);
    expect(jobs.map((j) => `${j.profile}:${j.id}`)).toEqual(["default:j-default", "work:j-work"]);
    expect(new GatewayRpcError(4001, "err", { revision: 2 }).data?.revision).toBe(2);
  });

  it("parses real buildGatewayModelConfigValue payloads and preserves colon model IDs (H192)", () => {
    expect(
      parseProviderModelValue(buildGatewayModelConfigValue("qwen3:32b", "custom:strata")),
    ).toEqual({ model: "qwen3:32b", provider: "custom:strata" });
    expect(
      parseProviderModelValue(buildGatewayModelConfigValue("vendor/model:free", "openrouter")),
    ).toEqual({ model: "vendor/model:free", provider: "openrouter" });
    expect(
      parseProviderModelValue(buildGatewayModelConfigValue("moa", "moa")),
    ).toEqual({ model: "moa", provider: "moa" });
    expect(parseProviderModelValue("qwen3:32b")).toEqual({ model: "qwen3:32b" });
    expect(parseProviderModelValue("vendor/model:free")).toEqual({ model: "vendor/model:free" });
    expect(parseProviderModelValue("mistral:latest")).toEqual({ model: "mistral:latest" });
    expect(parseProviderModelValue("deepseek:deepseek-v4")).toEqual({
      model: "deepseek-v4",
      provider: "deepseek",
    });

    // Structured { model, provider } takes direct precedence without string flag encoding.
    const tracker = new SessionBindings();
    tracker.noteDescribe({
      instance_id: "inst-h192",
      profile_id: "/tmp/h",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
    });
    expect(
      translateCanonicalRequest(
        "config.set",
        {
          session_id: "s-col",
          key: "model",
          model: "qwen3:32b",
          provider: "custom:strata",
          profile: "cfo",
          confirm: "tok-confirm-123",
        },
        tracker,
      ),
    ).toEqual({
      kind: "mutate",
      sessionId: "s-col",
      operation: "model",
      payload: { model: "qwen3:32b", provider: "custom:strata", confirm: "tok-confirm-123" },
      profile: "cfo",
      needsGeneration: true,
    });
  });

  it("normalizes canonical status:'deferred' to deferred:true while preserving authoritative route", () => {
    const deferredRoute = {
      model: "claude-sonnet-4-6",
      provider: "anthropic",
      source: "session_pick",
      revision: 3,
      token: "rt1:11111111111111111111111111111111",
      pending: {
        model: "qwen3:32b",
        provider: "custom:strata",
        token: "rt1:22222222222222222222222222222222",
        state: "queued",
      },
      conflict: null,
    };
    const normalized = normalizeCanonicalResult(
      "config.set",
      {
        session_id: "s1",
        operation: "model",
        status: "deferred",
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        route: deferredRoute,
      },
      { session_id: "s1", key: "model", model: "qwen3:32b", provider: "custom:strata" },
    ) as Record<string, unknown>;

    expect(normalized.deferred).toBe(true);
    expect(normalized.status).toBe("deferred");
    expect(normalized.route).toEqual(deferredRoute);
  });

  it("gates expected_route on route-guard-v1 capability across prompt.submit, prompt.replace_queued, and rewind", () => {
    const withGuard = new SessionBindings();
    withGuard.noteDescribe({
      instance_id: "inst-new",
      profile_id: "/tmp/h",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
    });
    expect(withGuard.hasCapability(ROUTE_GUARD_CAPABILITY)).toBe(true);

    const withoutGuard = new SessionBindings();
    withoutGuard.noteDescribe({
      instance_id: "inst-old",
      profile_id: "/tmp/h",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1"],
    });
    expect(withoutGuard.hasCapability(ROUTE_GUARD_CAPABILITY)).toBe(false);

    const token = "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    expect(
      translateCanonicalRequest(
        "prompt.submit",
        { session_id: "s1", text: "hi", client_message_id: "sub-1", expected_route: token, profile: "cfo" },
        withGuard,
      ),
    ).toEqual({
      kind: "send",
      method: "prompt.submit",
      params: { session_id: "s1", text: "hi", submission_id: "sub-1", expected_route: token, profile: "cfo" },
    });
    expect(
      translateCanonicalRequest(
        "prompt.submit",
        { session_id: "s1", text: "hi", client_message_id: "sub-2", expected_route: token, profile: "cfo" },
        withoutGuard,
      ),
    ).toEqual({
      kind: "send",
      method: "prompt.submit",
      params: { session_id: "s1", text: "hi", submission_id: "sub-2", profile: "cfo" },
    });

    expect(
      translateCanonicalRequest(
        "prompt.replace_queued",
        { session_id: "s1", text: "updated", expected_route: token, profile: "cfo" },
        withGuard,
      ),
    ).toEqual({
      kind: "send",
      method: "prompt.replace_queued",
      params: { session_id: "s1", text: "updated", expected_route: token, profile: "cfo" },
    });
    expect(
      translateCanonicalRequest(
        "prompt.replace_queued",
        { session_id: "s1", text: "updated", expected_route: token, profile: "cfo" },
        withoutGuard,
      ),
    ).toEqual({
      kind: "send",
      method: "prompt.replace_queued",
      params: { session_id: "s1", text: "updated", profile: "cfo" },
    });

    expect(
      translateCanonicalRequest(
        "session.mutate",
        {
          session_id: "s1",
          operation: "rewind",
          profile: "cfo",
          payload: { target_message_id: 42, expected_route: token },
        },
        withGuard,
      ),
    ).toEqual({
      kind: "send",
      method: "session.mutate",
      params: {
        session_id: "s1",
        operation: "rewind",
        profile: "cfo",
        payload: { target_message_id: 42, expected_route: token },
      },
    });

    expect(
      translateCanonicalRequest(
        "session.mutate",
        {
          session_id: "s1",
          operation: "rewind",
          profile: "cfo",
          payload: { target_message_id: 42, expected_route: token },
        },
        withoutGuard,
      ),
    ).toEqual({
      kind: "send",
      method: "session.mutate",
      params: {
        session_id: "s1",
        operation: "rewind",
        profile: "cfo",
        payload: { target_message_id: 42 },
      },
    });
  });

  it("preserves explicit profile across all RPCs after reconnect tracker.resetAll() and fails closed before describe renegotiation", () => {
    const tracker = new SessionBindings();
    tracker.noteDescribe({
      instance_id: "inst-1",
      profile_id: "/tmp/h",
      authority_epoch: 1,
      capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
    });
    tracker.noteSessionResult("session.resume", "s-work", { revision: 2, execution_generation: 1 }, "work");
    // Simulate WS reconnect clearing tracker session metadata & describe state.
    tracker.resetAll();
    expect(tracker.getSession("s-work", "work")).toBeUndefined();
    expect(tracker.describeState).toBe("pending");

    // Before runtime.describe resolves on the new socket, guarded writes MUST fail closed.
    expect(() =>
      translateCanonicalRequest(
        "prompt.submit",
        {
          session_id: "s-work",
          text: "before describe",
          expected_route: "rt1:11111111111111111111111111111111",
          profile: "work",
        },
        tracker,
      ),
    ).toThrow(/无法确认内核路由守卫能力/);

    // Re-negotiate runtime.describe on the reconnected socket.
    tracker.noteDescribe({
      instance_id: "inst-1",
      profile_id: "/tmp/h",
      authority_epoch: 2,
      capabilities: ["durable-admission-v1", ROUTE_GUARD_CAPABILITY],
    });

    expect(
      translateCanonicalRequest(
        "config.set",
        { session_id: "s-work", key: "model", model: "qwen3:32b", provider: "custom:strata", profile: "work" },
        tracker,
      ),
    ).toMatchObject({ kind: "mutate", profile: "work", operation: "model" });
    expect(
      translateCanonicalRequest(
        "prompt.submit",
        {
          session_id: "s-work",
          text: "after reconnect",
          expected_route: "rt1:11111111111111111111111111111111",
          profile: "work",
        },
        tracker,
      ),
    ).toMatchObject({
      kind: "send",
      method: "prompt.submit",
      params: { profile: "work", expected_route: "rt1:11111111111111111111111111111111" },
    });
    expect(
      translateCanonicalRequest(
        "session.usage",
        { session_id: "s-work", profile: "work" },
        tracker,
      ),
    ).toEqual({
      kind: "send",
      method: "session.stats",
      params: { session_id: "s-work", profile: "work" },
    });
  });

  it("parses 4009 route_mismatch (both nested route and flat actual_*) and ignores legacy 4009 session busy", () => {
    const withRoute = new GatewayRpcError(4009, "route_mismatch", {
      reason: "route_mismatch",
      admitted: false,
      expected_route: "rt1:11111111111111111111111111111111",
      actual_token: "rt1:22222222222222222222222222222222",
      actual_model: "gpt-5.4",
      actual_provider: "openai",
      actual_source: "profile_default",
      actual_revision: 7,
      route: {
        model: "gpt-5.4",
        provider: "openai",
        source: "profile_default",
        revision: 7,
        token: "rt1:22222222222222222222222222222222",
        pending: null,
        conflict: null,
      },
    });
    const parsedFull = extractRouteMismatch(withRoute);
    expect(parsedFull?.expectedToken).toBe("rt1:11111111111111111111111111111111");
    expect(parsedFull?.actualRoute.model).toBe("gpt-5.4");
    expect(parsedFull?.actualRoute.revision).toBe(7);

    const flatOnly = new GatewayRpcError(4009, "route_mismatch", {
      reason: "route_mismatch",
      expected_route: "rt1:11111111111111111111111111111111",
      actual_token: "rt1:33333333333333333333333333333333",
      actual_model: "qwen3:32b",
      actual_provider: "custom:strata",
      actual_source: "session_pick",
      actual_revision: 9,
    });
    const parsedFlat = extractRouteMismatch(flatOnly);
    expect(parsedFlat?.actualRoute).toMatchObject({
      model: "qwen3:32b",
      provider: "custom:strata",
      source: "session_pick",
      revision: 9,
      token: "rt1:33333333333333333333333333333333",
    });

    // Legacy 4009 session busy must NOT be misclassified as route_mismatch.
    const legacyBusy = new GatewayRpcError(4009, "session busy", { reason: "session_busy" });
    expect(extractRouteMismatch(legacyBusy)).toBeNull();
  });

  it("omits empty attachments on legacy -32601 fallback prompt.submit over GatewayClient (R2 P0-1)", async () => {
    __resetSessionProfilesForTests();
    (globalThis as { window?: unknown }).window = {
      location: { href: "http://127.0.0.1:9120/", protocol: "http:" },
      __HERMES_RUNTIME__: {
        platform: "web",
        connectionMode: "managed",
        apiBaseUrl: "http://127.0.0.1:49152",
        gatewayUrl: "ws://127.0.0.1:49152/api/ws",
        nativeGateway: true,
      },
    };
    const sent: Array<{ id: string; method: string; params: Record<string, unknown> }> = [];
    const client = new GatewayClient(() => {
      const socket = {
        readyState: WebSocket.OPEN,
        onopen: null as (() => void) | null,
        onmessage: null as ((ev: { data: string }) => void) | null,
        onclose: null as (() => void) | null,
        onerror: null as (() => void) | null,
        send: (raw: string) => {
          const frame = JSON.parse(raw) as { id: string; method: string; params: Record<string, unknown> };
          sent.push(frame);
          const reply = (payload: Record<string, unknown>) =>
            queueMicrotask(() =>
              socket.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...payload }) }),
            );
          if (frame.method === "client.capabilities") return reply({ result: { ok: true } });
          if (frame.method === "runtime.describe") {
            return reply({ error: { code: -32601, message: "method not found" } });
          }
          if (frame.method === "prompt.submit") {
            return reply({ result: { ok: true } });
          }
        },
        close: () => {},
      };
      queueMicrotask(() => {
        socket.onopen?.();
        socket.onmessage?.({
          data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }),
        });
      });
      return socket as unknown as WebSocket;
    });

    try {
      await client.connect();
      await new Promise((r) => setTimeout(r, 10));
      await client.request("prompt.submit", {
        session_id: "s-legacy",
        text: "demo",
        profile: "default",
        client_message_id: "c-1",
        attachments: [],
        expected_route: "rt1:11111111111111111111111111111111",
      });
      const frame = sent.find((item) => item.method === "prompt.submit");
      expect(frame?.params).toEqual({
        session_id: "s-legacy",
        text: "demo",
        profile: "default",
        client_message_id: "c-1",
      });
      expect(frame?.params).not.toHaveProperty("attachments");
    } finally {
      client.close();
      delete (globalThis as { window?: unknown }).window;
    }
  });
});
