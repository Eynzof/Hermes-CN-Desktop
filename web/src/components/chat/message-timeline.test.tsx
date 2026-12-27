import ReactDOMServer from "react-dom/server";
import { createStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { MarkdownText } from "./markdown-renderer";
import {
  chatMessageProjectionOptionsFromRuntime,
  hermesUIMessagesToChatMessages,
  mergeHermesUIMessages,
} from "./message-adapter";
import { MessageTimeline } from "./message-timeline";
import { modeAfterScroll } from "./use-timeline-scroll";
import type { ChatMessage } from "./chat-types";
import {
  chatRuntimeBySessionAtom,
  markSessionInterruptedAtom,
  reduceGatewayEvent,
  startPromptAtom,
  type ChatSessionRuntime,
} from "@/stores/chat";

// MessageTimeline 内部的资料卡用到 useNavigate，SSR 渲染需要 Router 上下文。
const renderTimeline = (node: ReactElement) =>
  ReactDOMServer.renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

const skillInvocationText = [
  '[IMPORTANT: The user has invoked the "codex" skill, indicating they want you to follow its instructions. The full skill content is loaded below.]',
  "",
  "# Codex",
  "",
  "Always use a PTY.",
].join("\n");

describe("MessageTimeline", () => {
  it("keeps following when content grows or a shrinking viewport clamps its position", () => {
    expect(modeAfterScroll("following", 260, 0)).toBe("following");
    expect(modeAfterScroll("following", 0, -30)).toBe("following");
  });

  it("keeps a reader detached through passive updates, including when close to the end", () => {
    expect(modeAfterScroll("following", 40, -40)).toBe("reading");
    expect(modeAfterScroll("reading", 40, 0)).toBe("reading");
    expect(modeAfterScroll("unread", 260, -10)).toBe("unread");
  });

  it("resumes on a downward scroll that approaches a growing end", () => {
    expect(modeAfterScroll("unread", 160, 60)).toBe("unread");
    expect(modeAfterScroll("unread", 75, 60)).toBe("following");
    expect(modeAfterScroll("reading", 8, 12)).toBe("following");
  });

  it("omits redundant model name from the streaming progress status row while keeping status and tokens", () => {
    const messages: ChatMessage[] = [
      {
        id: "assistant-1",
        role: "assistant",
        createdAt: 1,
        status: "streaming",
        blocks: [{ type: "progress", text: "正在唤醒Hermes..." }],
      },
    ];

    const html = renderTimeline(
      <MessageTimeline
        messages={messages}
        turnStartedAt={1}
        sessionUsage={{ model: "deepseek-v4-flash", context_used: 15_400 } as any}
        progressModel="qwen3.6-plus"
      />,
    );

    expect(html).toContain("正在唤醒Hermes...");
    expect(html).toContain("15.4k tokens");
    expect(html).not.toContain("qwen3.6-plus");
    expect(html).not.toContain("deepseek-v4-flash");
  });

  it("shows live context tokens instead of cumulative session totals", () => {
    const messages: ChatMessage[] = [
      {
        id: "assistant-1",
        role: "assistant",
        createdAt: 1,
        status: "streaming",
        blocks: [{ type: "progress", text: "正在分析项目..." }],
      },
    ];

    const html = renderTimeline(
      <MessageTimeline
        messages={messages}
        turnStartedAt={1}
        sessionUsage={{
          model: "deepseek-v4-flash",
          total: 1_033_698,
          input: 1_027_212,
          output: 6_486,
          context_used: 87_382,
        } as any}
      />,
    );

    expect(html).toContain("87.4k tokens");
    expect(html).not.toContain("1.0M tokens");
  });

  it("folds transient runtime statusMessage into streaming ProgressBlock without rendering a duplicate floating status line", () => {
    const messages: ChatMessage[] = [
      {
        id: "assistant-1",
        role: "assistant",
        createdAt: 1,
        status: "streaming",
        blocks: [{ type: "text", text: "现在按层派出 4 个并行评审子代理：" }],
      },
    ];

    const html = renderTimeline(
      <MessageTimeline
        messages={messages}
        turnStartedAt={1}
        statusMessage="正在准备调用 delegate_task..."
        sessionUsage={{ model: "huihui-qwen4-ud-q6", context_used: 32_900 } as any}
        progressModel="huihui-qwen4-ud-q6"
      />,
    );

    const statusPhrase = "正在准备调用 delegate_task...";
    expect(html.split(statusPhrase).length - 1).toBe(1);
    expect(html).toContain(`role="status"`);
    expect(html).toContain("32.9k tokens");
    expect(html).not.toContain("回复中");
    expect(html).not.toContain("huihui-qwen4");
  });

  it("folds transient statusMessage into non-block streaming assistant ProgressBlock without bottom duplication", () => {
    const messages: ChatMessage[] = [
      {
        id: "assistant-plain",
        role: "assistant",
        createdAt: 1,
        status: "streaming",
        text: "正在整理上下文",
      },
    ];

    const html = renderTimeline(
      <MessageTimeline
        messages={messages}
        turnStartedAt={1}
        statusMessage="正在准备调用 terminal..."
        sessionUsage={{ model: "claude-opus-5-6", context_used: 12_300 } as any}
      />,
    );

    const statusPhrase = "正在准备调用 terminal...";
    expect(html.split(statusPhrase).length - 1).toBe(1);
    expect(html).toContain("12.3k tokens");
    expect(html).not.toContain("回复中");
    expect(html).not.toContain("claude-opus-5-6");
  });

  it("still renders bottom fallback statusMessage when no streaming assistant message is present", () => {
    const emptyHtml = renderTimeline(
      <MessageTimeline
        messages={[]}
        statusMessage="历史消息加载失败。对话记录没有被删除，请稍后重新打开这个对话。"
      />,
    );
    expect(emptyHtml).toContain("历史消息加载失败");
    expect(emptyHtml).not.toContain("还没有消息");

    const completedHtml = renderTimeline(
      <MessageTimeline
        messages={[
          {
            id: "user-1",
            role: "user",
            createdAt: 1,
            status: "complete",
            text: "你好",
          },
        ]}
        statusMessage="正在连接服务…"
      />,
    );
    expect(completedHtml).toContain("正在连接服务…");
  });


  it("renders Obsidian deep links without the blocked indicator", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text="[Twitter 时间线](obsidian://open?vault=Hermes&file=Twitter%20%E6%97%B6%E9%97%B4%E7%BA%BF)" />,
    );

    expect(html).toContain("href=\"obsidian://open?vault=Hermes&amp;file=Twitter%20%E6%97%B6%E9%97%B4%E7%BA%BF\"");
    expect(html).toContain("Twitter 时间线");
    expect(html).not.toContain("[blocked]");
  });



  it("renders footnote anchors as in-page links", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={"正文引用[^1]\n\n[^1]: 这里是脚注内容"} />,
    );

    expect(html).toContain('href="#user-content-fn-1"');
    expect(html).toContain('href="#user-content-fnref-1"');
    expect(html).toContain("这里是脚注内容");
    expect(html).not.toContain('target="_blank"');
  });

  it("keeps safe relative Markdown links renderable", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text="[内部帮助](/about)" />,
    );

    expect(html).toContain("href=\"/about\"");
    expect(html).toContain("内部帮助");
  });

  it("renders controlled rich inline Markdown formatting", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={'<small style="font-size: 12px; color: #999">06 月 07 日 05:30</small> · <span data-tone="muted" data-size="small">浏览 152</span>'} />,
    );

    expect(html).toContain("06 月 07 日 05:30");
    expect(html).toContain("浏览 152");
    expect(html).toContain("font-size:12px");
    expect(html).toContain("color:#999");
  });

  it("drops unsafe inline styles from rich formatting tags", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={'<span style="background-image: url(javascript:alert(1)); font-size: 200px">日期</span>'} />,
    );

    expect(html).toContain("日期");
    expect(html).not.toContain("javascript");
    expect(html).not.toContain("background-image");
    expect(html).not.toContain("200px");
  });


  it("renders a copy button on fenced code blocks", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={"```ts\nconst value = 1;\n```"} />,
    );

    expect(html).toContain('data-streamdown="code-block-copy-button"');
    expect(html).toContain('title="复制代码"');
  });

  it("does not render code block controls for inline code", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={"行内 `code` 不需要复制按钮"} />,
    );

    expect(html).not.toContain('data-streamdown="code-block-copy-button"');
  });

  it("routes Mermaid fences away from the plain code block renderer", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={"```mermaid\ngraph TD\n  A[开始] --> B{条件判断}\n  B -->|是| C[处理]\n```"} />,
    );

    expect(html).not.toContain('data-language="mermaid"');
    expect(html).not.toContain('data-streamdown="code-block"');
  });

  it("renders Markdown image syntax as an image preview", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text="结果图：![趋势图](https://example.test/chart.png)" />,
    );

    expect(html).toContain("https://example.test/chart.png");
    expect(html).toContain("alt=\"趋势图\"");
  });

  it("routes a Windows local-path Markdown image to the local preview instead of blocking it", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText
        text={"模型生成图片：![生成图](D:\\Hermes-CN-Desktop\\e2e\\.runtime\\hermes-home\\images\\generated previews\\model output.png)"}
      />,
    );

    // rehype-harden must not swallow the drive-letter path as a blocked image.
    expect(html).not.toContain("[Image blocked");
    // It must reach MessageImage's local-path handling (async media fetch →
    // loading placeholder in SSR), with the POSIX-style drive path mapped back.
    expect(html).toContain("图片加载中");
    expect(html).toContain("generated%20previews");
    expect(html).toContain("/D:/Hermes-CN-Desktop/e2e/.runtime/hermes-home/images");
  });

  it("renders single-dollar inline LaTeX formulas", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={String.raw`设 $\boldsymbol{v}_i \in \mathbb{R}^n$ 且 $A\boldsymbol{v}_i = \boldsymbol{0}$。`} />,
    );

    expect(html).toContain("katex");
    expect(html).toContain('class="katex"');
    expect(html).toContain("style=\"height:");
    expect(html).not.toContain("_richInline");
    expect(html).not.toContain("$\\boldsymbol");
  });

  it("renders TeX parenthesis and bracket math delimiters", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText
        text={String.raw`两个球体 \(S_1(c_1,r_1)\) 和 \(S_2(c_2,r_2)\) 的条件：\[\|\mathbf{c}_1-\mathbf{c}_2\|\le r_1+r_2\]`}
      />,
    );

    expect(html).toContain("katex");
    expect(html).toContain("katex-display");
    expect(html).not.toContain("\\(");
    expect(html).not.toContain("\\[");
  });

  it("does not normalize TeX delimiters inside code", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MarkdownText text={"代码 `\\(x_1\\)` 保持字面量。"} />,
    );

    expect(html).toContain("\\(x_1\\)");
  });

  it("starts resolving local image URLs through the gateway media endpoint", () => {
    const messages: ChatMessage[] = [
      {
        id: "user-image",
        role: "user",
        createdAt: 1,
        images: [{ url: "/Users/enzo/Downloads/chart.png", alt: "chart.png", name: "chart.png" }],
      },
    ];

    const html = renderTimeline(
      <MessageTimeline messages={messages} />,
    );

    expect(html).toContain("图片加载中");
    expect(html).toContain("chart.png");
    expect(html).toContain("/Users/enzo/Downloads/chart.png");
  });

  it("shows turn navigation for multi-turn conversations", () => {
    const messages: ChatMessage[] = [
      { id: "user-1", role: "user", createdAt: 1, text: "第一轮问题" },
      { id: "assistant-1", role: "assistant", createdAt: 2, text: "第一轮回答" },
      { id: "skill-1", role: "user", createdAt: 2.5, text: skillInvocationText },
      { id: "user-2", role: "user", createdAt: 3, text: "第二轮追问" },
      { id: "assistant-2", role: "assistant", createdAt: 4, text: "第二轮回答" },
    ];

    const html = renderTimeline(
      <MessageTimeline messages={messages} />,
    );

    expect(html).toContain("aria-label=\"对话轮次定位\"");
    expect(html).toContain("aria-label=\"定位到第 1 轮对话\"");
    expect(html).toContain("aria-label=\"定位到第 2 轮对话\"");
    expect(html).not.toContain("aria-label=\"定位到第 3 轮对话\"");
    expect(html.match(/data-turn-anchor=\"true\"/g)).toHaveLength(2);
  });

  it("renders injected Skill content as a full-width system notice without user actions", () => {
    const html = renderTimeline(
      <MessageTimeline
        messages={[{
          id: "skill-1",
          role: "user",
          createdAt: 1,
          text: skillInvocationText,
        }]}
      />,
    );

    expect(html).toContain('data-role="system"');
    expect(html).toContain('data-system-kind="skill-invocation"');
    expect(html).toContain('data-kind="skill-invocation"');
    expect(html).toContain('role="status"');
    expect(html).toContain("已加载技能");
    expect(html).toContain('data-skill-invocation="true"');
    expect(html).not.toContain('data-role="user"');
    expect(html).not.toContain('data-turn-anchor="true"');
    expect(html).not.toContain("复制");
  });

  it("does not show turn navigation for a single user turn", () => {
    const messages: ChatMessage[] = [
      { id: "user-1", role: "user", createdAt: 1, text: "只有一轮" },
      { id: "assistant-1", role: "assistant", createdAt: 2, text: "回答" },
    ];

    const html = renderTimeline(
      <MessageTimeline messages={messages} />,
    );

    expect(html).not.toContain("对话轮次定位");
  });
  it("falls back to session usage stats for the latest completed assistant message", () => {
    const messages: ChatMessage[] = [
      { id: "user-1", role: "user", createdAt: 1, text: "问题" },
      { id: "assistant-1", role: "assistant", createdAt: 2, status: "complete", text: "回答" },
    ];

    const html = renderTimeline(
      <MessageTimeline
        messages={messages}
        sessionUsage={{
          model: "deepseek-v4-flash",
          input: 900,
          output: 300,
          total: 1200,
          cache_read: 100,
          calls: 1,
        } as any}
      />,
    );

    // P2-2：统计默认收进「详细统计」，不铺在回复下面。
    expect(html).not.toContain("1.2k");
    expect(html).toContain('title="详细统计"');
  });

  it("keeps TTFT and tok/s out of the reply footer unless the reply was cut off", () => {
    const stats = { ttftMs: 820, durationMs: 4_000, tokensTotal: 1_200, tokPerSec: 42 };
    const quiet = renderTimeline(
      <MessageTimeline messages={[{ id: "a1", role: "assistant", createdAt: 2, status: "complete", text: "回答", stats }]} />,
    );
    expect(quiet).not.toContain("TTFT");
    expect(quiet).not.toContain("tok/s");
    const truncated = renderTimeline(
      <MessageTimeline messages={[{ id: "a1", role: "assistant", createdAt: 2, status: "complete", text: "回答",
        stats: { ...stats, finishReason: "length" } }]} />,
    );
    expect(truncated).toContain("TTFT");
  });

  it("renders read-aloud controls only for completed assistant messages", () => {
    const messages: ChatMessage[] = [
      { id: "user-1", role: "user", createdAt: 1, text: "问题" },
      { id: "assistant-1", role: "assistant", createdAt: 2, status: "complete", text: "回答" },
    ];

    const html = renderTimeline(
      <MessageTimeline messages={messages} />,
    );

    expect(html).toContain('title="朗读回复"');
    expect(html).toContain("朗读");
  });

  it("does not render read-aloud controls for user or streaming assistant messages", () => {
    const messages: ChatMessage[] = [
      { id: "user-1", role: "user", createdAt: 1, text: "问题" },
      { id: "assistant-1", role: "assistant", createdAt: 2, status: "streaming", text: "回答中" },
    ];

    const html = renderTimeline(
      <MessageTimeline messages={messages} />,
    );

    expect(html).not.toContain('title="朗读回复"');
  });

  it("exposes additive data-part semantic DOM contracts alongside CSS module classes", () => {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", text: "你好 Hermes", createdAt: 1_700_000_000_000, status: "complete" },
      { id: "a1", role: "assistant", text: "你好，有什么我可以帮你？", createdAt: 1_700_000_001_000, status: "complete" },
    ];

    const html = renderTimeline(<MessageTimeline messages={messages} />);

    expect(html).toContain('data-part="timeline-frame"');
    expect(html).toContain('data-part="timeline-scroll"');
    expect(html.match(/data-part="message-row"/g)).toHaveLength(2);
    expect(html.match(/data-part="message-bubble"/g)).toHaveLength(2);
    expect(html.match(/messageRow/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("H164: SSR timeline keeps assistant row mounted 1→1→1 with stable data-message-id across provider wait silence and drops it cleanly on Stop", () => {
    const store = createStore();
    const sessionId = "s-ssr-h164";
    store.set(startPromptAtom, { sessionId, text: "测试重连保活", now: 1_000, historyBoundaryId: null });

    const countAssistantRows = (rt: ChatSessionRuntime) => {
      const projected = hermesUIMessagesToChatMessages(
        mergeHermesUIMessages([], rt.messages),
        chatMessageProjectionOptionsFromRuntime(rt),
      );
      const html = renderTimeline(
        <MessageTimeline messages={projected} turnStartedAt={rt.turnStartedAt} />,
      );
      const assistantMatches = html.match(/data-part="message-row" data-role="assistant" data-message-id="([^"]+)"/g) ?? [];
      return { html, count: assistantMatches.length, rows: assistantMatches };
    };

    let rt = store.get(chatRuntimeBySessionAtom)[sessionId]!;
    const expectedId = rt.activeAssistantId!;

    // Step 1: optimistic submit
    const s1 = countAssistantRows(rt);
    expect(s1.count).toBe(1);
    expect(s1.rows[0]).toContain(`data-message-id="${expectedId}"`);

    // Step 2: provider_wait
    rt = reduceGatewayEvent(
      rt,
      { type: "thinking.delta", session_id: sessionId, payload: { text: "⏳ waiting on model — 3s" } },
      2_000,
    );
    const s2 = countAssistantRows(rt);
    expect(s2.count).toBe(1);
    expect(s2.rows[0]).toContain(`data-message-id="${expectedId}"`);

    // Step 3: empty thinking.delta clears progress → 6s recovery silence
    rt = reduceGatewayEvent(
      rt,
      { type: "thinking.delta", session_id: sessionId, payload: { text: "" } },
      3_000,
    );
    const s3 = countAssistantRows(rt);
    expect(s3.count).toBe(1);
    expect(s3.rows[0]).toContain(`data-message-id="${expectedId}"`);
    expect(s3.html).toContain("思考中");

    // Step 4: next provider_wait → first real token → complete
    rt = reduceGatewayEvent(
      rt,
      { type: "status.update", session_id: sessionId, payload: { kind: "provider_wait", text: "仍在等待模型响应…" } },
      9_000,
    );
    expect(countAssistantRows(rt).count).toBe(1);

    rt = reduceGatewayEvent(
      rt,
      { type: "message.delta", session_id: sessionId, payload: { text: "恢复成功" } },
      12_000,
    );
    const s5 = countAssistantRows(rt);
    expect(s5.count).toBe(1);
    expect(s5.rows[0]).toContain(`data-message-id="${expectedId}"`);
    expect(s5.html).toContain("恢复成功");

    rt = reduceGatewayEvent(
      rt,
      { type: "message.complete", session_id: sessionId, payload: { text: "恢复成功", status: "complete" } },
      13_000,
    );
    const s6 = countAssistantRows(rt);
    expect(s6.count).toBe(1);
    expect(s6.rows[0]).toContain(`data-message-id="${expectedId}"`);
    expect(s6.html).not.toContain('role="status" aria-live="polite"');

    // Step 5: Verify Stop during silence produces 0 ghost assistant rows
    const stopStore = createStore();
    stopStore.set(startPromptAtom, { sessionId, text: "中途停止", now: 20_000 });
    let stopRt = stopStore.get(chatRuntimeBySessionAtom)[sessionId]!;
    stopRt = reduceGatewayEvent(
      stopRt,
      { type: "status.update", session_id: sessionId, payload: { kind: "provider_wait", text: "等待中" } },
      21_000,
    );
    stopRt = reduceGatewayEvent(
      stopRt,
      { type: "status.update", session_id: sessionId, payload: { kind: "ready", text: "ready" } },
      22_000,
    );
    expect(countAssistantRows(stopRt).count).toBe(1);
    stopStore.set(chatRuntimeBySessionAtom, { [sessionId]: stopRt });
    stopStore.set(markSessionInterruptedAtom, sessionId);
    expect(countAssistantRows(stopStore.get(chatRuntimeBySessionAtom)[sessionId]!).count).toBe(0);
  });

});
