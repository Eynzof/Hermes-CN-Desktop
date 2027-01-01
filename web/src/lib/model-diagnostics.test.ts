import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { debugBus } from "./debug-bus";
import { runModelDiagnostics, type ModelDiagnosticInput } from "./model-diagnostics";
import type { ElectronApiRequestInput, ElectronApiRequestResult } from "./runtime";

const external = vi.fn<(req: ElectronApiRequestInput) => Promise<ElectronApiRequestResult>>();
const input: ModelDiagnosticInput = {
  providerId: "custom:relay", apiMode: "chat_completions", baseUrl: "https://relay.test/v1/",
  model: "demo", apiKey: "sk-example-key-9384",
};
const list = { data: [{ id: "demo" }] };
const message = (value: unknown) => ({ choices: [{ message: value }] });
const chat = message({ content: "OK" });
const call = { type: "function", id: "tool_1", function: { name: "ping_echo", arguments: "{}" } };
const tools = message({ tool_calls: [call] });

function response(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return { ok: status >= 200 && status < 300, status, statusText: "", headers,
    body: typeof body === "string" ? body : JSON.stringify(body) };
}
function enqueue(...bodies: unknown[]) {
  for (const body of bodies) external.mockResolvedValueOnce(response(body));
}
function request(index: number) {
  const [{ body, ...rest }] = external.mock.calls[index];
  return { ...rest, body: body ? JSON.parse(body) : null };
}

beforeEach(() => {
  external.mockReset();
  vi.stubGlobal("window", { hermesDesktop: { externalRequest: external }, __HERMES_SESSION_TOKEN__: "owner-7381" });
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("model diagnostics · protocols", () => {
  it.each([
    "http://public.test/v1", "http://127.example.test/v1", "http://192.168.1.10:11434/v1",
    "http://[fd00::1]:8000/v1", "https://10.0.0.1/v1",
  ])("opts in for all three desktop diagnostics at %s", async baseUrl => {
    enqueue(list, chat, tools);
    const rows = await runModelDiagnostics({ ...input, baseUrl });
    expect(rows.map(row => row.kind)).toEqual(["ok", "ok", "ok"]);
    expect(request(0).path).toBe(baseUrl + "/models");
    for (const [req] of external.mock.calls) expect(req).toHaveProperty("allowModelEndpoint", true);
  });

  it("issues one list request then two bounded non-streaming requests without executing tools", async () => {
    enqueue(list, chat, tools);
    const onResult = vi.fn();
    const results = await runModelDiagnostics(input, { onResult });
    expect(results).toEqual([
      { stage: "models", kind: "ok", status: 200 },
      { stage: "chat", kind: "ok", status: 200 },
      { stage: "tools", kind: "ok", status: 200 },
    ]);
    expect(onResult.mock.calls.map(([row]) => row)).toEqual(results);
    expect(external).toHaveBeenCalledTimes(3);
    expect(request(0)).toMatchObject({ path: "https://relay.test/v1/models", method: "GET",
      headers: { Authorization: "Bearer " + input.apiKey }, body: null });
    expect(request(1)).toMatchObject({ path: "https://relay.test/v1/chat/completions", method: "POST",
      body: { model: "demo", stream: false, messages: [{ role: "user", content: expect.any(String) }] } });
    expect(request(1).body.tools).toBeUndefined();
    expect(request(1).body.max_tokens).toBeLessThanOrEqual(64);
    expect(request(2).body.tools).toEqual([{ type: "function", function: expect.objectContaining({ name: "ping_echo" }) }]);
    expect(JSON.stringify(request(2).body)).not.toContain(input.apiKey);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(["https://relay.test", "https://relay.test/v1/"])("uses Anthropic Messages auth and tool_use for %s", async baseUrl => {
    enqueue(list, { content: [{ type: "text", text: "OK" }] },
      { content: [{ type: "tool_use", name: "ping_echo", id: "use_1", input: {} }] });
    const rows = await runModelDiagnostics({ ...input, apiMode: "anthropic_messages", baseUrl });
    expect(rows.map(row => row.kind)).toEqual(["ok", "ok", "ok"]);
    expect(request(0).path).toBe("https://relay.test/v1/models");
    expect(request(1).path).toBe("https://relay.test/v1/messages");
    for (let i = 0; i < 3; i++) {
      expect(request(i).headers).toMatchObject({ "x-api-key": input.apiKey, "anthropic-version": "2023-06-01" });
      expect(request(i).headers).not.toHaveProperty("Authorization");
    }
    expect(request(2).body.tools).toMatchObject([{ name: "ping_echo", input_schema: { type: "object" } }]);
  });

  it.each([
    ["gemini", "https://relay.test/v1beta"],
    ["custom:google", "https://generativelanguage.googleapis.com/v1beta"],
  ])("uses native Gemini lists and functionCall for %s", async (providerId, baseUrl) => {
    enqueue({ models: [{ name: "models/demo" }] }, { candidates: [{ content: { parts: [{ text: "OK" }] } }] },
      { candidates: [{ content: { parts: [{ functionCall: { name: "ping_echo" } }] } }] });
    const rows = await runModelDiagnostics({ ...input, providerId, baseUrl, model: "models/demo" });
    expect(rows.map(row => row.kind)).toEqual(["ok", "ok", "ok"]);
    expect(request(0).path).toBe(baseUrl + "/models");
    expect(request(1).path).toBe(baseUrl + "/models/demo:generateContent");
    expect(request(1).headers).toMatchObject({ "x-goog-api-key": input.apiKey });
    expect(request(1).headers).not.toHaveProperty("Authorization");
    expect(request(2).body.tools).toMatchObject([{ functionDeclarations: [{ name: "ping_echo" }] }]);
    expect(request(2).body.tools[0].functionDeclarations[0]).not.toHaveProperty("parameters");
  });

  it("keeps Google's OpenAI-compatible endpoint on Chat Completions", async () => {
    enqueue(list, chat, tools);
    await runModelDiagnostics({ ...input, baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" });
    expect(request(1).path).toContain("/openai/chat/completions");
  });

  it("tests the Responses option without silently falling back to Chat Completions", async () => {
    enqueue(list, { output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] },
      { output: [{ type: "function_call", call_id: "c1", name: "ping_echo", arguments: "{}" }] });
    const rows = await runModelDiagnostics({ ...input, apiMode: "codex_responses" });
    expect(rows.map(row => row.kind)).toEqual(["ok", "ok", "ok"]);
    expect(request(1)).toMatchObject({ path: "https://relay.test/v1/responses", body: { store: false, stream: false } });
    expect(request(2).body.tools).toMatchObject([{ type: "function", name: "ping_echo" }]);
  });

  it("skips a known unsupported list and never invents credentials for local models", async () => {
    enqueue(chat, tools);
    const rows = await runModelDiagnostics({ ...input, baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", supportsModelListing: false });
    expect(rows.map(row => row.kind)).toEqual(["listUnavailable", "ok", "ok"]);
    expect(request(0).headers).not.toHaveProperty("Authorization");
    expect(external).toHaveBeenCalledTimes(2);
  });

  it.each([404, 405])("continues when a relay does not implement /models (%i)", async status => {
    external.mockResolvedValueOnce(response("not found", status));
    enqueue(chat, tools);
    const rows = await runModelDiagnostics(input);
    expect(rows.map(row => row.kind)).toEqual(["listUnavailable", "ok", "ok"]);
    expect(rows[0].status).toBe(status);
  });
});

describe("model diagnostics · failures", () => {
  it.each([
    ["opaque-98765", "prefix-%6Fpaque-98%3765-suffix"],
    ["a+b/c.1234", "prefix-a%2bb%2fc%2E1234"],
    ["A123", "%41123"],
    ["a/b", "a%2fb"],
    ["random", "%E0%A4%A"],
  ])("blocks URL-encoded keys and malformed paths before I/O (%#)", async (apiKey, path) => {
    const rows = await runModelDiagnostics({ ...input, apiKey, baseUrl: input.baseUrl + path });
    expect(rows).toEqual([{ stage: "models", kind: "invalidUrl" }]);
    expect(external).not.toHaveBeenCalled();
  });

  it.each([
    "https://alice:password@relay.test/v1", "https://alice@relay.test",
    "https://relay.test/v1?key=secret", "https://relay.test/v1?", "https://relay.test/#token",
    "file:///bad", "malformed", "ftp://public.test/v1", "https://relay.test/v1/" + input.apiKey,
    "http://relay.test/v1?key=secret", "https://relay.test/v1/sk-example-private-key-7654321",
  ])("rejects unsafe addresses before I/O (%#)", async baseUrl => {
    expect(await runModelDiagnostics({ ...input, baseUrl })).toEqual([{ stage: "models", kind: "invalidUrl" }]);
    expect(external).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [" <!DOCTYPE html><html>login</html>", "html"], ["<form>Sign in</form>", "html"],
    ["not JSON", "nonJson"], ["", "empty"], [{}, "notList"], [{ data: [{}] }, "notList"],
    [{ data: "not an array" }, "notList"], [{ models: [{ name: "models/demo" }] }, "notList"],
    [{ object: "list", data: [{ object: "user", id: "123" }] }, "notList"],
    [{ data: [] }, "empty"], ["<!-- login -->\n<html>redirect</html>", "html"],
    ['<META http-equiv="refresh" content="0; url=/login">', "html"],
    ["<noscript>Enable JS</noscript>", "html"], ["<iframe src='/auth'></iframe>", "html"],
    [{ error: { code: "invalid_api_key" } }, "auth"],
  ])("rejects a false 200 before any paid test (%#)", async (body, kind) => {
    enqueue(body);
    expect(await runModelDiagnostics(input)).toEqual([{ stage: "models", kind, status: 200 }]);
    expect(external).toHaveBeenCalledOnce();
  });

  it.each([
    ["Content-Type", "TEXT/HTML; charset=utf-8"],
    ["CoNtEnT-TyPe", "application/xhtml+xml"],
  ])("treats %s %s as an interstitial even when the body looks valid", async (header, value) => {
    external.mockResolvedValueOnce(response(list, 200, { [header]: value, "X-Request-Id": "req_5630" }));
    expect(await runModelDiagnostics(input)).toEqual([
      { stage: "models", kind: "html", status: 200, requestId: "req_5630" },
    ]);
    expect(external).toHaveBeenCalledOnce();
  });

  it.each([
    [{ success: false, msg: "invalid_api_key" }, "auth"],
    [{ ok: false, error_msg: "insufficient_quota" }, "quota"],
    [{ status: "error", detail: "content policy" }, "policy"],
    [{ status: "failed" }, "http"],
    [{ error_code: "rate_limit_exceeded" }, "rateLimit"],
    [{ error_code: 401 }, "auth"],
  ])("stops on a 200 failure envelope despite a valid model list (%#)", async (error, kind) => {
    enqueue({ ...list, ...error, message: "request failed", request_id: "req_1478" });
    expect(await runModelDiagnostics(input)).toEqual([
      { stage: "models", kind, status: 200, requestId: "req_1478" },
    ]);
    expect(external).toHaveBeenCalledOnce();
  });

  it("rejects failed 200 chat replies before billing a tool request", async () => {
    enqueue(list, { ...chat, success: false, msg: "insufficient_quota" });
    expect((await runModelDiagnostics(input)).at(-1)).toEqual({ stage: "chat", kind: "quota", status: 200 });
    expect(external).toHaveBeenCalledTimes(2);
  });

  it("detects Responses policy filtering in incomplete_details", async () => {
    enqueue(list, { status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [] });
    expect((await runModelDiagnostics({ ...input, apiMode: "codex_responses" })).at(-1))
      .toEqual({ stage: "chat", kind: "policy", status: 200 });
    expect(external).toHaveBeenCalledTimes(2);
  });

  it("recognizes a WebKit DOMException that does not inherit from Error", async () => {
    class WebKitException { name = "TimeoutError"; }
    vi.stubGlobal("DOMException", WebKitException);
    external.mockRejectedValueOnce(new WebKitException());
    expect(await runModelDiagnostics(input)).toEqual([{ stage: "models", kind: "timeout" }]);
  });

  it.each([
    [0, "connection reset", "network"], [407, "proxy", "network"], [408, "", "timeout"],
    [401, "invalid key", "auth"], [403, "Forbidden", "auth"], [402, "", "quota"],
    [429, { error: { code: "insufficient_quota" } }, "quota"], [429, "too many requests", "rateLimit"],
    [429, { error: { message: "You exceeded your current quota" } }, "quota"],
    [403, { error: { code: "policy_violation" } }, "policy"],
    [403, { error: { message: "Blocked by content policy" } }, "policy"],
    [400, { error: { message: "风控拦截" } }, "policy"], [503, "", "http"],
  ])("classifies failures by status and structured details (%#)", async (status, body, kind) => {
    external.mockResolvedValueOnce(response(body, Number(status)));
    expect(await runModelDiagnostics(input)).toEqual([{ stage: "models", kind, status }]);
    expect(external).toHaveBeenCalledOnce();
  });

  it("stops on network exceptions without returning the thrown text", async () => {
    external.mockRejectedValueOnce(new Error("DNS " + input.apiKey));
    expect(await runModelDiagnostics(input)).toEqual([{ stage: "models", kind: "network" }]);
  });

  it.each([
    ["", "empty"], [null, "empty"], [{ choices: [] }, "empty"], [message({ content: " " }), "empty"],
    [message({ content: null, reasoning_content: "thinking" }), "reasoningOnly"],
    [message({ reasoning_details: [{ text: "hidden" }] }), "reasoningOnly"],
    [{ error: { message: "Use Anthropic /v1/messages instead" } }, "protocol"],
    [message({ content: "<think>hidden</think>" }), "reasoningOnly"],
    [{ choices: [{ finish_reason: "content_filter", message: {} }] }, "policy"],
    [{ type: "message", content: [{ type: "text", text: "OK" }] }, "protocol"],
    [{ candidates: [{ content: { parts: [{ text: "OK" }] } }] }, "protocol"],
    ["<html>login</html>", "html"],
  ])("validates the actual chat body (%#)", async (body, kind) => {
    enqueue(list, body);
    const rows = await runModelDiagnostics(input);
    expect(rows.at(-1)).toEqual({ stage: "chat", kind, status: 200 });
    expect(external).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["anthropic_messages", list, { content: [{ type: "thinking", thinking: "hidden" }] }, "reasoningOnly"],
    ["anthropic_messages", list, chat, "protocol"],
    ["chat_completions", { models: [{ name: "models/demo" }] },
      { candidates: [{ content: { parts: [{ text: "hidden", thought: true }] } }] }, "reasoningOnly"],
    ["chat_completions", { models: [{ name: "models/demo" }] }, { promptFeedback: { blockReason: "SAFETY" } }, "policy"],
  ] as const)("distinguishes non-OpenAI reasoning, policy and wrong formats (%#)", async (apiMode, models, body, kind) => {
    enqueue(models, body);
    const providerId = apiMode === "chat_completions" ? "gemini" : input.providerId;
    const rows = await runModelDiagnostics({ ...input, apiMode, providerId });
    expect(rows.at(-1)?.kind).toBe(kind);
    expect(external).toHaveBeenCalledTimes(2);
  });

  it.each([
    [chat, 200, "toolsIgnored"],
    [message({ content: '{"name":"ping_echo","arguments":{}}' }), 200, "toolText"],
    [message({ tool_calls: [{ ...call, function: { name: "wrong", arguments: "{}" } }] }), 200, "toolInvalid"],
    [message({ tool_calls: [{ ...call, function: { name: "ping_echo", arguments: "{" } }] }), 200, "toolInvalid"],
    [message({ tool_calls: [{ ...call, id: "" }] }), 200, "toolInvalid"],
    [{ error: { message: "unsupported tools schema" } }, 400, "toolsUnsupported"],
    [{ error: { message: "tools not implemented" } }, 501, "toolsUnsupported"],
    [{ ...tools, ok: false, error_msg: "unsupported tools schema" }, 200, "toolsUnsupported"],
    [{ error: { message: "tool_choice is unsupported" } }, 400, "toolChoice"],
    [{ error: { message: "unsupported function_call" } }, 400, "toolsUnsupported"],
    [{ error: { message: "bad model" } }, 400, "http"],
    [{ error: { code: "rate_limit_exceeded" } }, 429, "rateLimit"],
    ["", 200, "empty"],
  ])("only accepts a usable structured tool call (%#)", async (body, status, kind) => {
    enqueue(list, chat);
    external.mockResolvedValueOnce(response(body, Number(status)));
    expect((await runModelDiagnostics(input)).at(-1)).toEqual({ stage: "tools", kind, status });
  });
});

describe("model diagnostics · request IDs and cancellation", () => {
  it.each([
    [input.apiKey, "req_example-key-9384"],
    [input.apiKey, "example-key-9384-1"],
    [input.apiKey, "req_SKEXAMPLEKEY938"],
    [input.apiKey, "K-EY9_38"],
    ["a1b2c3d4.e5f6g7h8", "req_a1b2c3d4"],
    ["a1b2c3d4.e5f6g7h8", "e5_f6_g7_h8_1"],
    ["a1b2c3d4.e5f6g7h8", "req_c3d4-e5f6"],
  ])("rejects partial keys in headers and JSON after normalization (%#)", async (apiKey, value) => {
    external.mockResolvedValueOnce(response({ error: { request_id: value } }, 403, { "x-request-id": value }));
    expect(await runModelDiagnostics({ ...input, apiKey })).toEqual([{ stage: "models", kind: "auth", status: 403 }]);
  });

  it("can still use a safe body ID after discarding a credential fragment in a header", async () => {
    external.mockResolvedValueOnce(response({ request_id: "req_2498ef" }, 401, { "Request-ID": "req_examplekey938" }));
    expect((await runModelDiagnostics(input))[0].requestId).toBe("req_2498ef");
  });

  it.each(["X-Request-ID", "Request-Id", "anthropic-request-id", "x-amzn-requestid", "CF-Ray", "x-goog-request-id"])(
    "preserves only the validated %s", async header => {
      external.mockResolvedValueOnce(response("opaque secret", 403, { [header]: "982e7521be37a900-SJC" }));
      expect(await runModelDiagnostics(input)).toEqual([
        { stage: "models", kind: "auth", status: 403, requestId: "982e7521be37a900-SJC" },
      ]);
    });

  it.each([
    input.apiKey, "req-" + input.apiKey.toUpperCase(), "owner-7381", "sk-other-1234567890",
    "Bearer abc", "req-12345\nforged", "eyJfake.body.signature", "https://leak.test/",
    "api_key=raw", "token-1234567", "a".repeat(200), "请原样复制错误", "private-message",
    "req_owner7381", "req_SkExampleKey9384", "req_session-9831",
  ])("discards unsafe request IDs on both channels (%#)", async value => {
    external.mockResolvedValueOnce(response({ error: { request_id: value, message: value } }, 401, { "x-request-id": value }));
    expect(await runModelDiagnostics(input)).toEqual([{ stage: "models", kind: "auth", status: 401 }]);
  });

  it("falls back from a reflected key to structured JSON only, and never forwards errors to debugBus", async () => {
    const spy = vi.spyOn(debugBus, "push");
    external.mockResolvedValueOnce(response({ error: { requestId: "req_123abc", message: "raw " + input.apiKey } },
      401, { "x-request-id": input.apiKey, "set-cookie": "session" }));
    expect(await runModelDiagnostics(input)).toEqual([{ stage: "models", kind: "auth", status: 401, requestId: "req_123abc" }]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not copy arbitrary IDs from message text or generic response IDs", async () => {
    enqueue({ error: { id: "req_123abc", message: "request-id: req_123abc" } });
    expect((await runModelDiagnostics(input))[0].requestId).toBeUndefined();
  });

  it("drops reflected credentials even when the provider echoes only the token part", async () => {
    const apiKey = "Bearer example-key-8831";
    external.mockResolvedValueOnce(response({
      requestId: "req_example-key-8831", error: { token: "opaque93812", request_id: "opaque93812" },
    }, 403));
    expect((await runModelDiagnostics({ ...input, apiKey }))[0].requestId).toBeUndefined();
  });

  it("checks the caller's profile generation after an in-flight stage", async () => {
    let active = true;
    external.mockImplementationOnce(async () => {
      active = false;
      return response(list);
    });
    expect(await runModelDiagnostics(input, { isCurrent: () => active })).toEqual([]);
    expect(external).toHaveBeenCalledOnce();
  });

  it("retains the non-local HTTP restriction without the desktop bridge", async () => {
    vi.stubGlobal("window", {});
    const rows = await runModelDiagnostics({ ...input, baseUrl: "http://public.test/v1" });
    expect(rows).toEqual([{ stage: "models", kind: "invalidUrl" }]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("uses browser response headers on HTTP errors and excludes cookies, redirects and session auth", async () => {
    vi.stubGlobal("window", { __HERMES_SESSION_TOKEN__: "owner-7381" });
    const spy = vi.spyOn(debugBus, "push");
    const browser = vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response("raw body", {
      status: 429, headers: { "request-id": "req_f784fb1" },
    }));
    expect(await runModelDiagnostics(input)).toEqual([
      { stage: "models", kind: "rateLimit", status: 429, requestId: "req_f784fb1" },
    ]);
    expect(browser).toHaveBeenCalledWith("https://relay.test/v1/models", expect.objectContaining({
      credentials: "omit", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal),
    }));
    expect(JSON.stringify(browser.mock.calls)).not.toContain("owner-7381");
    expect(spy).not.toHaveBeenCalled();
  });

  it("invalidates a native request even if the proxy never replies", async () => {
    external.mockReturnValueOnce(new Promise(() => {}));
    const controller = new AbortController();
    const result = runModelDiagnostics(input, { signal: controller.signal });
    controller.abort();
    expect(await result).toEqual([]);
    expect(external).toHaveBeenCalledOnce();
  });

  it("does not start another stage if cancelled on progress", async () => {
    enqueue(list);
    const controller = new AbortController();
    const rows = await runModelDiagnostics(input, {
      signal: controller.signal, onResult: () => controller.abort(),
    });
    expect(rows).toEqual([{ stage: "models", kind: "ok", status: 200 }]);
    expect(external).toHaveBeenCalledOnce();
  });
});
