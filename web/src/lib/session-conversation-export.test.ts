// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessagesResponse, SessionDetail } from "@hermes/protocol";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { invalidateAttachedSessions } from "@/lib/session-map";
import {
  buildConversationExportFileName,
  exportSessionConversation,
  fetchAllSessionMessagesForExport,
  formatSessionExportJson,
  formatSessionMarkdown,
  redactExportText,
} from "./session-conversation-export";

function makeSessionDetail(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: "sess-475",
    profile: "research",
    source: "feishu",
    model: "claude-opus-5-5",
    provider: "anthropic",
    title: "架构评审：第 1 轮 / API 设计",
    started_at: 1700000000,
    ended_at: 1700000600,
    message_count: 60,
    input_tokens: 1000,
    output_tokens: 2000,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("GitHub #475 single-session Markdown / JSON export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
    delete (window as unknown as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    invalidateAttachedSessions();
  });

  it("sanitizes filenames by stripping path separators, control chars, and reserved device names", () => {
    expect(buildConversationExportFileName("../evil/path:name*?\u0000\u001f.txt", "sess-1", "markdown")).toBe(
      "evil_path_name_txt.md",
    );
    expect(buildConversationExportFileName("CON", "sess-1", "json")).toBe("hermes-session-sess-1.json");
    expect(buildConversationExportFileName("   ...   ", "a/b:c", "markdown")).toBe("hermes-session-a_b_c.md");
    expect(buildConversationExportFileName("研发周报 2026", "sess-1", "markdown")).toBe("研发周报_2026.md");
  });

  it("fetches ALL paginated pages (beyond first-screen 40 messages) scoped by (profile, session_id) and aborts on switch", async () => {
    const page2Latest: MessagesResponse = {
      session_id: "sess-475",
      messages: [
        { id: 41, session_id: "sess-475", role: "user", content: "第 2 页提问", timestamp: 1700000300 },
        { id: 42, session_id: "sess-475", role: "assistant", content: "第 2 页回答", timestamp: 1700000310 },
      ],
      pagination: {
        order: "latest",
        has_more: true,
        next_cursor: "cur-41",
        oldest_id: 41,
        returned: 2,
        total_count: 4,
      },
    };
    const page1Older: MessagesResponse = {
      session_id: "sess-475",
      messages: [
        { id: 1, session_id: "sess-475", role: "user", content: "第 1 页提问", timestamp: 1700000100 },
        {
          id: 2,
          session_id: "sess-475",
          role: "assistant",
          content: "第 1 页回答",
          timestamp: 1700000110,
          tool_calls: [
            {
              id: "tc-1",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "README.md", api_key: "sk-secret-value-12345678901234567890" }),
              },
            },
          ],
        },
        {
          id: 3,
          session_id: "sess-475",
          role: "tool",
          tool_call_id: "tc-1",
          tool_name: "read_file",
          content: "Authorization: Bearer super_secret_token_abc1234567890",
          timestamp: 1700000115,
        },
      ],
      pagination: {
        order: "latest",
        has_more: false,
        next_cursor: null,
        oldest_id: 1,
        returned: 3,
        total_count: 4,
      },
    };

    transport.fetchJSON
      .mockResolvedValueOnce(page2Latest)
      .mockResolvedValueOnce(page1Older);

    const fetched = await fetchAllSessionMessagesForExport("sess-475", "research");
    expect(transport.fetchJSON).toHaveBeenCalledTimes(2);
    const firstUrl = String(transport.fetchJSON.mock.calls[0]?.[0]);
    expect(firstUrl).toContain("profile=research");
    expect(firstUrl).not.toContain("min_turns=0");
    expect(String(transport.fetchJSON.mock.calls[1]?.[0])).toContain("before_cursor=cur-41");
    expect(fetched.truncated).toBe(false);
    expect(fetched.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);

    // Verify Markdown formatting + zero credential leakage
    const md = formatSessionMarkdown({
      sessionId: "sess-475",
      ownerProfile: "research",
      title: "架构评审",
      session: makeSessionDetail(),
      messages: fetched.messages,
      exportedAt: new Date("2026-12-29T15:00:00.000Z"),
      truncated: false,
    });
    expect(md).toContain("# 架构评审");
    expect(md).toContain("research");
    expect(md).toContain("claude-opus-5-5");
    expect(md).toContain("第 1 页提问");
    expect(md).toContain("第 2 页回答");
    expect(md).toContain("read_file");
    expect(md).not.toContain("sk-secret-value-12345678901234567890");
    expect(md).not.toContain("super_secret_token_abc1234567890");

    // Verify JSON formatting + zero credential leakage
    const jsonRaw = formatSessionExportJson({
      sessionId: "sess-475",
      ownerProfile: "research",
      title: "架构评审",
      session: makeSessionDetail({ model_config: { api_key: "sk-live-secret-999999999999999999999" } }),
      messages: fetched.messages,
      exportedAt: new Date("2026-12-29T15:00:00.000Z"),
      truncated: false,
    });
    const parsed = JSON.parse(jsonRaw);
    expect(parsed.schema).toBe("hermes.session-export.v1");
    expect(parsed.session.profile).toBe("research");
    expect(parsed.session.model).toBe("claude-opus-5-5");
    expect(parsed.messages).toHaveLength(4);
    expect(jsonRaw).not.toContain("sk-live-secret-999999999999999999999");
    expect(jsonRaw).not.toContain("super_secret_token_abc1234567890");
  });

  it("redacts Bearer tokens, gateway tickets, and sk- keys", () => {
    const cleaned = redactExportText(
      "X-Hermes-Gateway-Ticket: ticket-abc-123\nX-Hermes-Session-Token: tok-999\nBearer eyJhbGciOiJIUzI1NiJ9.payload.sig\nsk-proj-1234567890abcdefghijklmnop",
    );
    expect(cleaned).not.toContain("ticket-abc-123");
    expect(cleaned).not.toContain("tok-999");
    expect(cleaned).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(cleaned).not.toContain("sk-proj-1234567890");
  });

  it("saves Markdown via Tauri saveDownloadFile in desktop mode and Blob anchor in browser mode without new Rust commands", async () => {
    const singlePage: MessagesResponse = {
      session_id: "sess-475",
      messages: [
        { id: 1, session_id: "sess-475", role: "user", content: "你好", timestamp: 1700000100 },
        { id: 2, session_id: "sess-475", role: "assistant", content: "你好！", timestamp: 1700000105 },
      ],
    };

    // 1) Tauri desktop mode -> uses saveDownloadFile for Markdown
    transport.fetchJSON.mockResolvedValueOnce(singlePage);
    const saveDownloadFile = vi.fn().mockResolvedValue({ ok: true, canceled: false, bytes: 128, path: "/tmp/out.md" });
    (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = { saveDownloadFile };

    const desktopResult = await exportSessionConversation({
      sessionId: "sess-475",
      ownerProfile: "research",
      title: "测试导出",
      session: makeSessionDetail(),
      format: "markdown",
    });
    expect(desktopResult.ok).toBe(true);
    expect(saveDownloadFile).toHaveBeenCalledTimes(1);
    expect(saveDownloadFile.mock.calls[0]?.[0]?.fileName).toBe("测试导出.md");
    expect(typeof saveDownloadFile.mock.calls[0]?.[0]?.contentBase64).toBe("string");

    // 2) Browser Webapp mode -> falls back to Blob + anchor download
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
    transport.fetchJSON.mockResolvedValueOnce(singlePage);
    const createObjectURL = vi.fn().mockReturnValue("blob:mock-url");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const webResult = await exportSessionConversation({
      sessionId: "sess-475",
      ownerProfile: "research",
      title: "测试导出",
      session: makeSessionDetail(),
      format: "json",
    });
    expect(webResult.ok).toBe(true);
    expect(webResult.fileName).toBe("测试导出.json");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
  });

  it("aborts cleanly when connection fence invalidates mid-pagination and never saves", async () => {
    let resolvePage1!: (v: unknown) => void;
    transport.fetchJSON.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolvePage1 = res;
        }),
    );
    const saveDownloadFile = vi.fn();
    (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = { saveDownloadFile };

    const pending = exportSessionConversation({
      sessionId: "sess-475",
      ownerProfile: "research",
      title: "切端取消",
      session: makeSessionDetail(),
      format: "markdown",
    });
    invalidateAttachedSessions();
    resolvePage1({ session_id: "sess-475", messages: [] });

    const res = await pending;
    expect(res.canceled).toBe(true);
    expect(saveDownloadFile).not.toHaveBeenCalled();
  });
});
