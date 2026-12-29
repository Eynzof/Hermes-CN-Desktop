// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HermesUIMessage, MessagesResponse, SessionDetail } from "@hermes/protocol";
import { useSessionConversationExport } from "@/hooks/use-session-conversation-export";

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

    // 2) Browser Webapp mode -> falls back to Blob + anchor download (with deferred revokeObjectURL)
    vi.useFakeTimers();
    try {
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
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1_000);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
    } finally {
      vi.useRealTimers();
    }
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

  it("P1-2: redacts Cookie/Set-Cookie and Authorization Basic/Token without corrupting TypeScript code", () => {
    const raw = [
      "Cookie: sid=top_secret_cookie_1; csrf=xyz999",
      "Set-Cookie: session_id=secret_set_cookie_2; HttpOnly; Secure",
      "Authorization: Basic dXNlcjpzZWNyZXRwYXNz",
      "Authorization: Token tok_super_secret_token_42",
      "interface Auth { password: string; secret: boolean; api_key?: string; }",
      'const cfg = { password: "myRealPassword99", secret: "topSecretVal123" };',
    ].join("\n");

    const cleaned = redactExportText(raw);
    expect(cleaned).not.toContain("top_secret_cookie_1");
    expect(cleaned).not.toContain("secret_set_cookie_2");
    expect(cleaned).not.toContain("dXNlcjpzZWNyZXRwYXNz");
    expect(cleaned).not.toContain("tok_super_secret_token_42");
    expect(cleaned).not.toContain("myRealPassword99");
    expect(cleaned).not.toContain("topSecretVal123");
    // TypeScript interface declaration MUST remain intact!
    expect(cleaned).toContain("interface Auth { password: string; secret: boolean; api_key?: string; }");
  });

  it("P1-2: preserves Markdown structure for unclosed code fences, multiline tool errors/steers/title, and huge timestamps", () => {
    const messages: HermesUIMessage[] = [
      {
        id: "m1",
        sessionId: "s1",
        role: "user",
        createdAt: 1e20, // Out-of-range timestamp must NOT throw RangeError!
        status: "complete",
        parts: [{ type: "text", text: "请看代码：\n```ts\nconst x = 1;" }],
      },
      {
        id: "m2",
        sessionId: "s1",
        role: "assistant",
        createdAt: 1700000100,
        status: "complete",
        parts: [
          { type: "steer", text: "第一行补充\n# 伪造标题" },
          {
            type: "tool",
            toolCallId: "t1",
            name: "shell",
            state: "error",
            errorText: "Error line 1\n## Injected Heading",
          },
          { type: "text", text: "最终回复" },
        ],
      },
    ];

    const md = formatSessionMarkdown({
      sessionId: "s1",
      ownerProfile: "default",
      title: "第一行标题\n第二行注入",
      messages,
      exportedAt: new Date("2026-12-29T15:00:00.000Z"),
    });

    // H1 title stays on a single line
    expect(md.startsWith("# 第一行标题 第二行注入\n")).toBe(true);
    // Unclosed code fence in m1 MUST be closed before ### 助手 heading!
    const assistantHeadingIdx = md.indexOf("### 助手");
    const m1Section = md.slice(0, assistantHeadingIdx);
    const fenceMatches = m1Section.match(/^```/gm) ?? [];
    expect(fenceMatches.length % 2).toBe(0);
    // Multiline steer & tool error MUST stay quoted, never emitting raw top-level headings
    expect(md).not.toMatch(/^# 伪造标题$/m);
    expect(md).not.toMatch(/^## Injected Heading$/m);
    expect(md).toContain("> # 伪造标题");
    expect(md).toContain("> ## Injected Heading");
  });

  it("P1-2: encodes special sessionId on page 2+ pagination and defers browser revokeObjectURL", async () => {
    vi.useFakeTimers();
    try {
      const page2: MessagesResponse = {
        session_id: "sess/a b#1",
        messages: [{ id: 10, session_id: "sess/a b#1", role: "user", content: "p2", timestamp: 1700000200 }],
        pagination: { order: "latest", has_more: true, next_cursor: "c10", oldest_id: 10, returned: 1, total_count: 2 },
      };
      const page1: MessagesResponse = {
        session_id: "sess/a b#1",
        messages: [{ id: 1, session_id: "sess/a b#1", role: "user", content: "p1", timestamp: 1700000100 }],
        pagination: { order: "latest", has_more: false, next_cursor: null, oldest_id: 1, returned: 1, total_count: 2 },
      };
      transport.fetchJSON.mockResolvedValueOnce(page2).mockResolvedValueOnce(page1);

      const createObjectURL = vi.fn().mockReturnValue("blob:delayed-url");
      const revokeObjectURL = vi.fn();
      vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

      await exportSessionConversation({
        sessionId: "sess/a b#1",
        ownerProfile: "default",
        title: "编码测试",
        format: "markdown",
      });

      const secondUrl = String(transport.fetchJSON.mock.calls[1]?.[0]);
      expect(secondUrl).toContain(`/api/sessions/${encodeURIComponent("sess/a b#1")}/messages`);
      // Safari/WKWebView safety: URL.revokeObjectURL must NOT be called synchronously!
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1_500);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:delayed-url");
    } finally {
      vi.useRealTimers();
    }
  });

  it("P1-2: useSessionConversationExport does not let aborted Session A finally clear Session B busyFormat", async () => {
    let resolveA!: (v: unknown) => void;
    let resolveB!: (v: unknown) => void;
    transport.fetchJSON
      .mockImplementationOnce(() => new Promise((res) => { resolveA = res; }))
      .mockImplementationOnce(() => new Promise((res) => { resolveB = res; }));
    (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
      saveDownloadFile: vi.fn().mockResolvedValue({ ok: true, canceled: false, bytes: 10 }),
    };

    const { result, rerender } = renderHook(
      ({ sid }: { sid: string }) =>
        useSessionConversationExport({
          sessionId: sid,
          ownerProfile: "default",
          title: `会话 ${sid}`,
        }),
      { initialProps: { sid: "sess-A" } },
    );

    let exportAPromise!: Promise<void>;
    act(() => {
      exportAPromise = result.current.exportFormat("markdown");
    });
    expect(result.current.busyFormat).toBe("markdown");

    // Switch to Session B (aborts A) and immediately start exporting JSON on Session B
    rerender({ sid: "sess-B" });
    let exportBPromise!: Promise<void>;
    act(() => {
      exportBPromise = result.current.exportFormat("json");
    });
    expect(result.current.busyFormat).toBe("json");

    // Session A's aborted fetch now settles -> its finally MUST NOT clear Session B's busyFormat!
    resolveA({ session_id: "sess-A", messages: [] });
    await act(async () => {
      await exportAPromise;
    });
    expect(result.current.busyFormat).toBe("json");

    // Finish Session B cleanly
    resolveB({ session_id: "sess-B", messages: [] });
    await act(async () => {
      await exportBPromise;
    });
    expect(result.current.busyFormat).toBeNull();
  });
});
