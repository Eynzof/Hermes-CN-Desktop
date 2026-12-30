// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactChatContext } from "@/components/artifacts/artifact-card";
import { createEmptyChatRuntime, reduceGatewayEvent } from "@/stores/chat";
import {
  hermesUIMessagesToChatMessages,
  storedMessagesToChatMessages,
} from "./message-adapter";
import type { ChatMessage, ChatToolItem } from "./chat-types";
import { MessageBubble } from "./timeline/message-bubble";
import {
  extractPublishedArtifacts,
  parsePublishArtifactOutput,
} from "./published-artifacts";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("parsePublishArtifactOutput", () => {
  it("parses JSON-stringified Core publish_artifact result (v1)", () => {
    const raw = JSON.stringify({
      success: true,
      created: true,
      slug: "q4-revenue-report",
      title: "Q4 营收分析报告",
      kind: "markdown",
      current_version: 1,
      entry_file: "report.md",
      file_count: 1,
      size_bytes: 12480,
      session_id: "sess-1",
      summary: "2026 年第四季度营收复盘",
    });

    expect(parsePublishArtifactOutput(raw)).toEqual({
      slug: "q4-revenue-report",
      title: "Q4 营收分析报告",
      kind: "markdown",
      version: 1,
      entryFile: "report.md",
      fileCount: 1,
      sizeBytes: 12480,
      summary: "2026 年第四季度营收复盘",
      created: true,
    });
  });

  it("parses decoded object output and v2 version fields", () => {
    const parsed = parsePublishArtifactOutput({
      success: true,
      created: false,
      slug: "sales-dashboard",
      title: "销售看板",
      kind: "page",
      current_version: 2,
      entry_file: "index.html",
      file_count: 3,
      size_bytes: 45000,
    });

    expect(parsed).toMatchObject({
      slug: "sales-dashboard",
      title: "销售看板",
      kind: "page",
      version: 2,
      entryFile: "index.html",
      fileCount: 3,
      created: false,
    });
  });

  it("falls back title to args.title or slug when omitted", () => {
    expect(
      parsePublishArtifactOutput(
        { success: true, slug: "weekly-notes", kind: "markdown", version: 1 },
        { title: "周报草稿" },
      )?.title,
    ).toBe("周报草稿");

    expect(
      parsePublishArtifactOutput({
        success: true,
        slug: "weekly-notes",
        kind: "markdown",
      })?.title,
    ).toBe("weekly-notes");
  });

  it("ignores failed payloads and malformed outputs", () => {
    expect(parsePublishArtifactOutput({ ok: false, slug: "bad-1" })).toBeNull();
    expect(parsePublishArtifactOutput({ success: false, error: "file not found", slug: "bad-2" })).toBeNull();
    expect(
      parsePublishArtifactOutput(JSON.stringify({ error: "version conflict", slug: "bad-3" })),
    ).toBeNull();
    expect(parsePublishArtifactOutput(JSON.stringify({ success: true }))).toBeNull();
    expect(parsePublishArtifactOutput("not json")).toBeNull();
    expect(parsePublishArtifactOutput(null)).toBeNull();
  });
});

describe("extractPublishedArtifacts (live + persisted pipelines)", () => {
  it("extracts multiple artifacts in chronological order, dedupes identical slug+version, and ignores errors", () => {
    const now = Date.now();
    const message: ChatMessage = {
      id: "m-multi",
      role: "assistant",
      createdAt: now,
      status: "complete",
      blocks: [
        {
          type: "tool",
          tool: {
            tool_id: "t1",
            name: "publish_artifact",
            status: "done",
            startedAt: now,
            summary: JSON.stringify({
              success: true,
              slug: "arch-doc",
              title: "系统架构文档",
              kind: "markdown",
              current_version: 1,
              entry_file: "arch.md",
              file_count: 1,
            }),
          },
        },
        {
          type: "tool",
          tool: {
            tool_id: "t1-dup",
            name: "publish_artifact",
            status: "done",
            startedAt: now + 1,
            summary: JSON.stringify({
              success: true,
              slug: "arch-doc",
              title: "系统架构文档",
              kind: "markdown",
              current_version: 1,
              entry_file: "arch.md",
              file_count: 1,
            }),
          },
        },
        {
          type: "tool",
          tool: {
            tool_id: "t-err",
            name: "publish_artifact",
            status: "error",
            startedAt: now + 2,
            error: "permission denied",
            summary: JSON.stringify({ success: false, error: "permission denied", slug: "nope" }),
          },
        },
        {
          type: "tool",
          tool: {
            tool_id: "t2",
            name: "publish_artifact",
            status: "done",
            startedAt: now + 3,
            summary: JSON.stringify({
              success: true,
              slug: "arch-doc",
              title: "系统架构文档（修订版）",
              kind: "markdown",
              current_version: 2,
              entry_file: "arch.md",
              file_count: 1,
            }),
          },
        },
        {
          type: "tool",
          tool: {
            tool_id: "t3",
            name: "publish_artifact",
            status: "done",
            startedAt: now + 4,
            summary: JSON.stringify({
              success: true,
              slug: "perf-slides",
              title: "性能压测演示",
              kind: "slides",
              current_version: 1,
              entry_file: "slides.md",
              file_count: 1,
            }),
          },
        },
      ],
    };

    const { published, pending } = extractPublishedArtifacts(message);
    expect(pending).toEqual([]);
    expect(published.map((item) => `${item.slug}@v${item.version}`)).toEqual([
      "arch-doc@v1",
      "arch-doc@v2",
      "perf-slides@v1",
    ]);
  });

  it("extracts published artifact from live gateway tool.start + tool.complete result object", () => {
    let runtime = createEmptyChatRuntime(1000);
    runtime = reduceGatewayEvent(
      runtime,
      {
        type: "tool.start",
        session_id: "sess-live",
        payload: {
          tool_id: "call-pub-1",
          name: "publish_artifact",
          args: { title: "实时发布报表", file_path: "report.html" },
        },
      },
      1010,
    );

    const runningChat = hermesUIMessagesToChatMessages(runtime.messages)[0]!;
    expect(extractPublishedArtifacts(runningChat)).toEqual({
      published: [],
      pending: [{ toolId: "call-pub-1", title: "实时发布报表", kind: null }],
    });

    runtime = reduceGatewayEvent(
      runtime,
      {
        type: "tool.complete",
        session_id: "sess-live",
        payload: {
          tool_id: "call-pub-1",
          name: "publish_artifact",
          args: { title: "实时发布报表", file_path: "report.html" },
          duration_s: 0.4,
          result: {
            success: true,
            created: true,
            slug: "live-report",
            title: "实时发布报表",
            kind: "page",
            current_version: 1,
            entry_file: "report.html",
            file_count: 1,
            size_bytes: 2048,
          },
        },
      },
      1410,
    );

    const completedChat = hermesUIMessagesToChatMessages(runtime.messages)[0]!;
    const { published, pending } = extractPublishedArtifacts(completedChat);
    expect(pending).toEqual([]);
    expect(published).toEqual([
      expect.objectContaining({
        toolId: "call-pub-1",
        slug: "live-report",
        title: "实时发布报表",
        kind: "page",
        version: 1,
        entryFile: "report.html",
        fileCount: 1,
      }),
    ]);
  });

  it("extracts published artifact from persisted SQLite session history messages", () => {
    const messages = storedMessagesToChatMessages([
      {
        id: 10,
        session_id: "sess-hist",
        role: "assistant",
        content: "已将分析文档发布到产物库。",
        timestamp: 1735340000,
        tool_calls: [
          {
            id: "hist-call-1",
            type: "function",
            function: {
              name: "publish_artifact",
              arguments: JSON.stringify({ title: "历史分析报告", entry_file: "analysis.md" }),
            },
          },
        ],
      },
      {
        id: 11,
        session_id: "sess-hist",
        role: "tool",
        tool_call_id: "hist-call-1",
        tool_name: "publish_artifact",
        content: JSON.stringify({
          success: true,
          created: true,
          slug: "history-analysis",
          title: "历史分析报告",
          kind: "markdown",
          current_version: 1,
          entry_file: "analysis.md",
          file_count: 1,
        }),
        timestamp: 1735340001,
      },
    ]);

    expect(messages).toHaveLength(1);
    const { published } = extractPublishedArtifacts(messages[0]!);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      slug: "history-analysis",
      title: "历史分析报告",
      kind: "markdown",
      version: 1,
      entryFile: "analysis.md",
    });
  });
});

describe("PublishedArtifactCard in MessageBubble", () => {
  it("renders clickable card even when tool steps are collapsed and invokes ArtifactChatContext.openArtifact", () => {
    const openArtifact = vi.fn();
    const store = createStore();
    const now = Date.now();
    const message: ChatMessage = {
      id: "assistant-1",
      role: "assistant",
      createdAt: now,
      status: "complete",
      text: "已为你生成并发布了 Q4 营收分析报告。",
      blocks: [
        {
          type: "tool",
          tool: {
            tool_id: "tool-read",
            name: "read_file",
            status: "done",
            startedAt: now,
            completedAt: now + 100,
            context: "data/q4.csv",
          },
        },
        {
          type: "tool",
          tool: {
            tool_id: "tool-pub",
            name: "publish_artifact",
            status: "done",
            startedAt: now + 100,
            completedAt: now + 300,
            summary: JSON.stringify({
              success: true,
              created: false,
              slug: "q4-revenue-report",
              title: "Q4 营收分析报告",
              kind: "markdown",
              current_version: 2,
              entry_file: "report.md",
              file_count: 1,
              size_bytes: 9420,
            }),
          },
        },
        {
          type: "text",
          text: "已为你生成并发布了 Q4 营收分析报告。",
        },
      ],
    };

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ArtifactChatContext.Provider
            value={{ sessionId: "sess-1", sessionTitle: "季度复盘", openArtifact }}
          >
            <MessageBubble message={message} messageIndex={1} />
          </ArtifactChatContext.Provider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    // Tool activity summary stays collapsed by default.
    const summaryBtn = screen.getByRole("button", { name: /运行了 2 个工具/ });
    expect(summaryBtn.getAttribute("aria-expanded")).toBe("false");

    // PublishedArtifactCard is prominently visible outside the collapsed tool steps.
    const card = screen.getByTestId("published-artifact-card");
    expect(card.getAttribute("data-artifact-slug")).toBe("q4-revenue-report");
    expect(card.textContent).toContain("Q4 营收分析报告");
    expect(card.textContent).toContain("文档");
    expect(card.textContent).toContain("v2");
    expect(card.textContent).toContain("report.md");
    expect(card.textContent).toContain("q4-revenue-report");
    expect(card.textContent).toContain("查看产物");

    fireEvent.click(card);
    expect(openArtifact).toHaveBeenCalledTimes(1);
    expect(openArtifact).toHaveBeenCalledWith({
      slug: "q4-revenue-report",
      profile: "default",
      sessionId: "sess-1",
      version: 2,
      view: "preview",
      selectedFile: "report.md",
    });
  });

  it("attaches resolved cross-profile owner and sessionId when clicking PublishedArtifactCard", () => {
    const openArtifact = vi.fn();
    const store = createStore();
    const now = Date.now();
    const message: ChatMessage = {
      id: "assistant-work",
      role: "assistant",
      createdAt: now,
      status: "complete",
      text: "已发布工作档文档。",
      blocks: [
        {
          type: "tool",
          tool: {
            tool_id: "tool-pub-work",
            name: "publish_artifact",
            status: "done",
            startedAt: now,
            completedAt: now + 100,
            summary: JSON.stringify({
              success: true,
              created: true,
              slug: "work-brief",
              title: "工作简报",
              kind: "markdown",
              current_version: 2,
              entry_file: "brief.md",
              file_count: 1,
              size_bytes: 512,
            }),
          },
        },
      ],
    };

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/sess-work?profile=work"]}>
          <ArtifactChatContext.Provider
            value={{ sessionId: "sess-work", openArtifact }}
          >
            <MessageBubble message={message} messageIndex={0} />
          </ArtifactChatContext.Provider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByTestId("published-artifact-card"));
    expect(openArtifact).toHaveBeenCalledWith({
      slug: "work-brief",
      profile: "work",
      sessionId: "sess-work",
      version: 2,
      view: "preview",
      selectedFile: "brief.md",
    });
  });

  it("shows lightweight generating card while publish_artifact is still running", () => {
    const store = createStore();
    const now = Date.now();
    const runningTool: ChatToolItem = {
      tool_id: "tool-pub-run",
      name: "publish_artifact",
      status: "running",
      startedAt: now,
      arguments: { title: "年度产品路线图", kind: "slides" },
    };
    const message: ChatMessage = {
      id: "assistant-running",
      role: "assistant",
      createdAt: now,
      status: "streaming",
      blocks: [
        {
          type: "tool",
          tool: runningTool,
        },
      ],
    };

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ArtifactChatContext.Provider
            value={{ sessionId: "sess-1", openArtifact: vi.fn() }}
          >
            <MessageBubble message={message} messageIndex={0} />
          </ArtifactChatContext.Provider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const pending = screen.getByTestId("published-artifact-pending-card");
    expect(pending.textContent).toContain("年度产品路线图");
    expect(pending.textContent).toContain("幻灯片");
    expect(pending.textContent).toContain("正在生成产物…");
    expect(screen.queryByTestId("published-artifact-card")).toBeNull();
  });

  it("H269: groups kind badge, version badge, and 查看产物 affordance inside one unified right-side horizontal container", () => {
    const store = createStore();
    const now = Date.now();
    const message: ChatMessage = {
      id: "assistant-align",
      role: "assistant",
      createdAt: now,
      status: "complete",
      text: "已发布对齐校验文档。",
      blocks: [
        {
          type: "tool",
          tool: {
            tool_id: "tool-pub-align",
            name: "publish_artifact",
            status: "done",
            startedAt: now,
            completedAt: now + 100,
            summary: JSON.stringify({
              success: true,
              created: true,
              slug: "alignment-check",
              title: "这是一份非常长的产物标题用于验证右侧徽标与查看产物按钮严格水平居中对齐且不重叠",
              kind: "markdown",
              current_version: 1,
              entry_file: "alignment.md",
              file_count: 1,
            }),
          },
        },
      ],
    };

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ArtifactChatContext.Provider
            value={{ sessionId: "sess-align", openArtifact: vi.fn() }}
          >
            <MessageBubble message={message} messageIndex={0} />
          </ArtifactChatContext.Provider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const trailing = screen.getByTestId("published-artifact-trailing");
    const kindBadge = screen.getByTestId("published-artifact-kind-badge");
    const versionBadge = screen.getByTestId("published-artifact-version-badge");
    const affordance = screen.getByTestId("published-artifact-affordance");

    expect(trailing.contains(kindBadge)).toBe(true);
    expect(trailing.contains(versionBadge)).toBe(true);
    expect(trailing.contains(affordance)).toBe(true);

    // Badges must NOT sit inside the top titleRow (which sits higher than card center).
    const titleEl = screen.getByTitle(
      "这是一份非常长的产物标题用于验证右侧徽标与查看产物按钮严格水平居中对齐且不重叠",
    );
    expect(titleEl.parentElement?.contains(kindBadge)).toBe(false);
    expect(titleEl.parentElement?.contains(versionBadge)).toBe(false);
  });

  it("H269 P2: allows trailing badges and 查看产物 to wrap cleanly inside narrow <=360px container so 960x680 preview-rail never clips right edge", () => {
    const cssPath = path.resolve(
      process.cwd(),
      fs.existsSync(path.resolve(process.cwd(), "src/components/chat/published-artifact-card.module.css"))
        ? "src/components/chat/published-artifact-card.module.css"
        : "web/src/components/chat/published-artifact-card.module.css",
    );
    const css = fs.readFileSync(cssPath, "utf8");
    const containerIdx = css.indexOf("@container published-artifact-card (max-width: 360px)");
    expect(containerIdx).toBeGreaterThan(-1);
    const narrowBlock = css.slice(containerIdx);
    const trailingMatch = narrowBlock.match(/\.trailing\s*\{([^}]*)\}/);
    expect(trailingMatch).not.toBeNull();
    const trailingBody = trailingMatch![1] ?? "";
    expect(trailingBody).toMatch(/flex-wrap\s*:\s*wrap/);
    expect(trailingBody).toMatch(/gap\s*:\s*4px\s+8px/);
  });
});
