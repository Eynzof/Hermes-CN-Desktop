import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchExternalJSON } from "./transport";
import {
  buildAnthropicMessagesUrl,
  buildChatCompletionsUrl,
  buildGeminiGenerateContentUrl,
  COMMANDCODE_SESSION_HEADER,
  isCommandCodeBaseUrl,
  probeAnthropicMessagesProvider,
  probeAuthHeaders,
  probeChatCompletionsProvider,
  probeGeminiProvider,
  probeResponsesProvider,
  probeErrorKind,
  resolveProviderProbeExtraHeaders,
  statusCodeFromErrorMessage,
} from "./provider-probe";

vi.mock("./transport", () => ({
  fetchExternalJSON: vi.fn(),
}));

const mockedFetch = vi.mocked(fetchExternalJSON);

beforeEach(() => {
  mockedFetch.mockReset();
});

describe("probe url builders", () => {
  it("builds chat/completions urls", () => {
    expect(buildChatCompletionsUrl("https://api.example.com/v1/")).toBe(
      "https://api.example.com/v1/chat/completions",
    );
  });

  it("builds anthropic /v1/messages urls without doubling /v1", () => {
    expect(buildAnthropicMessagesUrl("https://www.packyapi.com")).toBe(
      "https://www.packyapi.com/v1/messages",
    );
    expect(buildAnthropicMessagesUrl("https://relay.example/v1")).toBe(
      "https://relay.example/v1/messages",
    );
  });

  it("builds native Gemini generateContent urls", () => {
    expect(buildGeminiGenerateContentUrl(
      "https://generativelanguage.googleapis.com/v1beta/",
      "gemini-3.5-flash",
    )).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent",
    );
  });
});

describe("probe error classification", () => {
  it("extracts http status codes from error messages", () => {
    expect(statusCodeFromErrorMessage("Request failed: HTTP 401 Unauthorized")).toBe(401);
    expect(statusCodeFromErrorMessage("boom")).toBeNull();
  });

  it("classifies auth / timeout / http / network", () => {
    expect(probeErrorKind(401, "HTTP 401")).toBe("auth");
    expect(probeErrorKind(null, "request timed out")).toBe("timeout");
    expect(probeErrorKind(500, "HTTP 500")).toBe("http");
    expect(probeErrorKind(null, "Failed to fetch")).toBe("network");
    expect(probeErrorKind(null, "???")).toBe("unknown");
  });
});

it.each([
  probeChatCompletionsProvider, probeAnthropicMessagesProvider, probeResponsesProvider, probeGeminiProvider,
])("opts in to the model endpoint policy for direct probe %#", async probe => {
  mockedFetch.mockResolvedValueOnce({});
  const baseUrl = "http://192.168.1.10:11434/v1";
  await probe({ baseUrl, apiKey: "", model: "demo" });
  expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining(baseUrl),
    expect.objectContaining({ allowModelEndpoint: true }));
});

describe("probeChatCompletionsProvider", () => {
  it("POSTs a 1-token request with bearer auth", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeChatCompletionsProvider({
      apiKey: "sk-x",
      baseUrl: "https://api.example.com/v1",
      model: "gpt-5.5",
    });

    expect(result.ok).toBe(true);
    expect(result.sample_models).toEqual(["gpt-5.5"]);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer sk-x");
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: "gpt-5.5", max_tokens: 1 });
  });

  it("requires base_url and model without firing a request", async () => {
    const result = await probeChatCompletionsProvider({ apiKey: "k", baseUrl: "", model: "m" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("base_url");
    expect(mockedFetch).not.toHaveBeenCalled();
  });
});

describe("probeGeminiProvider", () => {
  it("POSTs native generateContent with x-goog-api-key", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeGeminiProvider({
      apiKey: "google-key",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-3.5-flash",
    });

    expect(result.ok).toBe(true);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent",
    );
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("google-key");
    expect(headers["Authorization"]).toBeUndefined();
    expect(init?.redactSecrets).toEqual(["google-key"]);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      contents: [{ role: "user", parts: [{ text: "ping" }] }],
      generationConfig: { maxOutputTokens: 1 },
    });
  });
});

describe("probeAnthropicMessagesProvider", () => {
  it("POSTs /v1/messages with x-api-key + anthropic-version, no bearer", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeAnthropicMessagesProvider({
      apiKey: "sk-relay",
      baseUrl: "https://www.packyapi.com",
      model: "claude-sonnet-5",
    });

    expect(result.ok).toBe(true);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe("https://www.packyapi.com/v1/messages");
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-relay");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["Authorization"]).toBeUndefined();
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "claude-sonnet-5",
      max_tokens: 1,
    });
  });

  it("maps a rejected key to an auth error", async () => {
    mockedFetch.mockRejectedValueOnce(new Error("HTTP 401 invalid x-api-key"));
    const result = await probeAnthropicMessagesProvider({
      apiKey: "bad",
      baseUrl: "https://www.packyapi.com",
      model: "claude-sonnet-5",
    });
    expect(result.ok).toBe(false);
    expect(result.status_code).toBe(401);
    expect(result.error_kind).toBe("auth");
  });
});

describe("CommandCode hostname validation and auth headers", () => {
  it.each([
    "https://commandcode.ai/provider/v1",
    "https://api.commandcode.ai/provider/v1",
    "https://API.COMMANDCODE.AI/provider/v1",
    "https://sub.api.commandcode.ai:8443/provider/v1",
    "https://api.commandcode.ai./provider/v1",
    "  https://api.commandcode.ai/provider/v1  ",
  ])("matches valid CommandCode base URL %s", (baseUrl) => {
    expect(isCommandCodeBaseUrl(baseUrl)).toBe(true);
  });

  it.each([
    "",
    "   ",
    "not-a-url",
    "https://evilcommandcode.ai/provider/v1",
    "https://api.commandcode.ai.evil.com/provider/v1",
    "https://evil.com/api.commandcode.ai/provider/v1",
    "https://api.commandcode.ai@evil.com/provider/v1",
    "https://evil.com?target=api.commandcode.ai",
    "https://.commandcode.ai/provider/v1",
    "ftp://api.commandcode.ai/provider/v1",
  ])("rejects spoofed or invalid URL %s", (baseUrl) => {
    expect(isCommandCodeBaseUrl(baseUrl)).toBe(false);
  });

  it("uses Authorization Bearer for CommandCode Anthropic endpoints and keeps x-api-key elsewhere", () => {
    expect(
      probeAuthHeaders("anthropic_messages", "cc-key", "https://api.commandcode.ai/provider/v1"),
    ).toEqual({
      "anthropic-version": "2023-06-01",
      Authorization: "Bearer cc-key",
    });
    expect(
      probeAuthHeaders("anthropic_messages", "cc-key", "https://www.packyapi.com"),
    ).toEqual({
      "anthropic-version": "2023-06-01",
      "x-api-key": "cc-key",
    });
    expect(
      probeAuthHeaders("anthropic_messages", "cc-key", "https://evilcommandcode.ai/provider/v1"),
    ).toEqual({
      "anthropic-version": "2023-06-01",
      "x-api-key": "cc-key",
    });
    expect(probeAuthHeaders("anthropic_messages", "cc-key")).toEqual({
      "anthropic-version": "2023-06-01",
      "x-api-key": "cc-key",
    });
  });
});

describe("CommandCode probe session header & custom extraHeaders", () => {
  it("injects CommandCode-Session-Id for chat_completions on api.commandcode.ai", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeChatCompletionsProvider({
      apiKey: "cc-chat-key",
      baseUrl: "https://api.commandcode.ai/provider/v1",
      model: "gpt-5.5",
    });

    expect(result.ok).toBe(true);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/provider/v1/chat/completions");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer cc-chat-key");
    expect(headers[COMMANDCODE_SESSION_HEADER]).toMatch(/^hermes-probe-[a-z0-9-]+$/i);
    expect(headers[COMMANDCODE_SESSION_HEADER].length).toBeGreaterThanOrEqual(16);
    expect(headers[COMMANDCODE_SESSION_HEADER].length).toBeLessThanOrEqual(256);
  });

  it("injects CommandCode-Session-Id for codex_responses on api.commandcode.ai", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeResponsesProvider({
      apiKey: "cc-resp-key",
      baseUrl: "https://api.commandcode.ai/provider/v1",
      model: "gpt-6.3-astra",
    });

    expect(result.ok).toBe(true);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/provider/v1/responses");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer cc-resp-key");
    expect(headers[COMMANDCODE_SESSION_HEADER]).toMatch(/^hermes-probe-[a-z0-9-]+$/i);
  });

  it("uses Bearer auth and injects CommandCode-Session-Id for anthropic_messages on api.commandcode.ai", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeAnthropicMessagesProvider({
      apiKey: "cc-claude-key",
      baseUrl: "https://api.commandcode.ai/provider/v1",
      model: "claude-opus-5-6",
    });

    expect(result.ok).toBe(true);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/provider/v1/messages");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer cc-claude-key");
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers[COMMANDCODE_SESSION_HEADER]).toMatch(/^hermes-probe-[a-z0-9-]+$/i);
  });

  it("keeps explicit user CommandCode-Session-Id (case-insensitive) without overwriting or duplicating", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeChatCompletionsProvider({
      apiKey: "cc-key",
      baseUrl: "https://api.commandcode.ai/provider/v1",
      model: "gpt-5.5",
      extraHeaders: {
        "commandcode-session-id": "user-pinned-session-42",
        "X-Custom-Tenant": "team-a",
      },
    });

    expect(result.ok).toBe(true);
    const [, init] = mockedFetch.mock.calls[0];
    const headers = init?.headers as Record<string, string>;
    expect(headers["commandcode-session-id"]).toBe("user-pinned-session-42");
    expect(headers[COMMANDCODE_SESSION_HEADER]).toBeUndefined();
    expect(headers["X-Custom-Tenant"]).toBe("team-a");
  });

  it("filters invalid extraHeaders keys/values and never overrides protected base or auth headers", async () => {
    mockedFetch.mockResolvedValueOnce({});
    const result = await probeAnthropicMessagesProvider({
      apiKey: "sk-real-key",
      baseUrl: "https://relay.example.com",
      model: "claude-sonnet-5",
      extraHeaders: {
        "": "empty-key",
        "Bad Header": "space-in-key",
        "X-Inject": "bad\r\nvalue",
        "content-type": "text/plain",
        "ACCEPT": "text/html",
        "Host": "evil.example.com",
        "X-API-KEY": "sk-spoofed",
        "Anthropic-Version": "1999-01-01",
        "X-Relay-Header": "allowed-value",
      },
    });

    expect(result.ok).toBe(true);
    const [, init] = mockedFetch.mock.calls[0];
    const headers = init?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Accept"]).toBe("application/json");
    expect(headers["x-api-key"]).toBe("sk-real-key");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["X-Relay-Header"]).toBe("allowed-value");
    expect(headers["content-type"]).toBeUndefined();
    expect(headers["ACCEPT"]).toBeUndefined();
    expect(headers["Host"]).toBeUndefined();
    expect(headers["X-API-KEY"]).toBeUndefined();
    expect(headers["Bad Header"]).toBeUndefined();
    expect(headers["X-Inject"]).toBeUndefined();
  });

  it("redacts sensitive extraHeaders values in transport options and error responses without corrupting HTTP status codes", async () => {
    mockedFetch.mockRejectedValueOnce(
      new Error("HTTP 401 rejected CF token cf-secret-token-999 and proxy-tok-888 and custom-opaque-777"),
    );
    const result = await probeChatCompletionsProvider({
      apiKey: "sk-primary-111",
      baseUrl: "https://relay.example.com/v1",
      model: "gpt-5.5",
      extraHeaders: {
        "CF-Access-Client-Secret": "cf-secret-token-999",
        "Proxy-Authorization": "Bearer proxy-tok-888",
        "X-Vendor-Gate": "custom-opaque-777",
        "X-Flag": "1",
      },
    });

    expect(result.ok).toBe(false);
    expect(result.status_code).toBe(401);
    expect(result.error_kind).toBe("auth");
    expect(result.error).not.toContain("cf-secret-token-999");
    expect(result.error).not.toContain("proxy-tok-888");
    expect(result.error).not.toContain("custom-opaque-777");
    expect(result.error).toContain("HTTP 401");

    const [, init] = mockedFetch.mock.calls[0];
    expect(init?.redactSecrets).toEqual(
      expect.arrayContaining([
        "sk-primary-111",
        "cf-secret-token-999",
        "Bearer proxy-tok-888",
        "proxy-tok-888",
        "custom-opaque-777",
      ]),
    );
    expect(init?.redactSecrets).not.toContain("1");
  });

  it("extracts extra_headers and fills ephemeral session_affinity_header only when static value is absent", () => {
    expect(
      resolveProviderProbeExtraHeaders(
        {
          base_url: "https://relay.example.com/v1",
          extra_headers: { "X-Team": "alpha" },
          session_affinity_header: "CommandCode-Session-Id",
        },
        { expectedBaseUrl: "https://relay.example.com/v1/", createSessionId: () => "hermes-probe-fixed123" },
      ),
    ).toEqual({
      "X-Team": "alpha",
      "CommandCode-Session-Id": "hermes-probe-fixed123",
    });

    expect(
      resolveProviderProbeExtraHeaders(
        {
          base_url: "https://relay.example.com/v1",
          extra_headers: { "commandcode-session-id": "static-session" },
          session_affinity_header: "CommandCode-Session-Id",
        },
        { expectedBaseUrl: "https://relay.example.com/v1", createSessionId: () => "hermes-probe-unused" },
      ),
    ).toEqual({
      "commandcode-session-id": "static-session",
    });

    expect(
      resolveProviderProbeExtraHeaders(
        {
          base_url: "https://relay-a.example.com/v1",
          extra_headers: { "CF-Access-Client-Secret": "origin-bound-secret" },
        },
        { expectedBaseUrl: "https://relay-b.example.com/v1" },
      ),
    ).toBeUndefined();

    expect(
      resolveProviderProbeExtraHeaders({
        base_url: "https://relay.example.com/v1",
        session_affinity_header: "Authorization",
      }),
    ).toBeUndefined();
  });

  it("allows custom Authorization via extraHeaders when apiKey is empty and redacts its bearer token", async () => {
    mockedFetch.mockRejectedValueOnce(new Error("HTTP 401 bad token header-only-tok-555"));
    const result = await probeChatCompletionsProvider({
      apiKey: "",
      baseUrl: "https://gateway.example.com/v1",
      model: "gpt-5.5",
      extraHeaders: { Authorization: "Bearer header-only-tok-555" },
    });

    expect(result.ok).toBe(false);
    expect(result.status_code).toBe(401);
    expect(result.error).not.toContain("header-only-tok-555");
    const [, init] = mockedFetch.mock.calls[0];
    expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer header-only-tok-555");
    expect(init?.redactSecrets).toEqual(
      expect.arrayContaining(["Bearer header-only-tok-555", "header-only-tok-555"]),
    );
  });
});
