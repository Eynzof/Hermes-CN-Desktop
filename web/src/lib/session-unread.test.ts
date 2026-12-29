// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary, SessionsResponse } from "@hermes/protocol";
import { isSessionUnread, markSessionRead } from "./session-unread";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  patchJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => transport);

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "im-sess-1",
    source: "feishu",
    model: "gemini-4-neon",
    title: "飞书消息",
    started_at: 1700000000,
    ended_at: null,
    last_active: 1700000500,
    message_count: 3,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile: "work",
    ...overrides,
  };
}

describe("session-unread detection & clearing", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("detects unread via explicit unread flag or last_read_at watermark, and degrades safely on old Core", () => {
    expect(isSessionUnread(makeSession({ unread: true }))).toBe(true);
    expect(isSessionUnread(makeSession({ unread: false, last_read_at: 0 }))).toBe(false);
    expect(isSessionUnread(makeSession({ last_read_at: 0 }))).toBe(true);
    expect(isSessionUnread(makeSession({ last_read_at: 1700000400, last_active: 1700000500 }))).toBe(true);
    expect(isSessionUnread(makeSession({ last_read_at: 1700000600, last_active: 1700000500 }))).toBe(false);
    // Old Core omits both unread & last_read_at
    expect(isSessionUnread(makeSession())).toBe(false);
  });

  it("optimistically clears unread in cache and calls fenced PATCH /api/sessions/{id}?profile= { unread: false }", async () => {
    const qc = new QueryClient();
    const row = makeSession({ unread: true, last_read_at: 0 });
    const queryKey = ["sessions", "work", 50, 0, "active"];
    qc.setQueryData<SessionsResponse>(queryKey, {
      sessions: [row],
      total: 1,
      limit: 50,
      offset: 0,
    });

    transport.fetchJSON.mockResolvedValueOnce({
      session_id: "im-sess-1",
      exists: true,
      runtime_revision: 4,
      runtime_generation: 1,
    });
    transport.patchJSON.mockResolvedValueOnce({ ok: true });

    await markSessionRead(qc, { id: "im-sess-1", profile: "work" });

    // Cache updated optimistically
    const updated = qc.getQueryData<SessionsResponse>(queryKey);
    expect(updated?.sessions[0]?.unread).toBe(false);

    // Fenced PATCH issued with profile query & body
    expect(transport.fetchJSON).toHaveBeenCalledWith(
      "/api/sessions/im-sess-1/mutation-snapshot?profile=work",
    );
    expect(transport.patchJSON).toHaveBeenCalledTimes(1);
    const [path, body] = transport.patchJSON.mock.calls[0]!;
    expect(path).toBe("/api/sessions/im-sess-1?profile=work");
    expect(body).toMatchObject({
      unread: false,
      profile: "work",
      expected_revision: 4,
      expected_generation: 1,
    });
    expect(typeof (body as { request_id?: unknown }).request_id).toBe("string");
  });

  it("degrades silently without throwing when connected to an old Core that returns 404/405", async () => {
    const qc = new QueryClient();
    transport.fetchJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));
    transport.patchJSON.mockRejectedValueOnce(new Error("HTTP 405: Method Not Allowed"));

    await expect(markSessionRead(qc, { id: "legacy-1", profile: "default" })).resolves.toBeUndefined();
  });
});
