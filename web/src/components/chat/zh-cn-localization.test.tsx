// @vitest-environment jsdom
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { HermesUIMessage, SessionMessage } from "@hermes/protocol";
import {
  hermesUIMessageToChatMessage,
  legacySessionMessageToHermesUIMessage,
  storedMessagesToChatMessages,
} from "./message-adapter";
import { MessageBubble } from "./timeline/message-bubble";
import {
  categoryTranslations,
  skillTranslations,
  translateCategory,
  translateSkill,
} from "@/lib/skill-translations";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { formatSlashCommandOutput } from "@/lib/slash-feedback";
import { localizeProviderWaitNotice } from "@/lib/reasoning-filter";
import { localizeStatusUpdate } from "@/stores/chat-runtime/parts";
import { toolSemanticMeta, localizeToolProgressSummary } from "./tool-catalog";

function row(overrides: Partial<SessionMessage>): SessionMessage {
  return {
    id: 1,
    session_id: "s1",
    role: "assistant",
    content: "",
    timestamp: 1_700_000_000,
    ...overrides,
  } as SessionMessage;
}

describe("H174 P0/P1 zh-CN localization coverage", () => {
  it("maps failed_turn and the 3 Core boundary sentences into restrained Chinese system notices (history + live)", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      [
        "Your request was not processed. Send it again if you still want me to carry it out.",
        "请求未处理，如需继续请重新发送。",
      ],
      [
        "This turn did not complete. Some actions may already have run; verify their effects before resending.",
        "本轮回复未完成，部分操作可能已执行，请确认后再重新发送。",
      ],
      [
        "An automated delivery was interrupted and was not run again. Some actions may already have run; verify their effects.",
        "自动投递已中断且未重试，部分操作可能已执行，请确认当前状态。",
      ],
    ];

    for (const [english, expectedZh] of cases) {
      // History replay (with and without display_kind)
      const [fromTagged] = storedMessagesToChatMessages([
        row({ id: 10, role: "assistant", content: english, display_kind: "failed_turn" }),
      ]);
      expect(fromTagged?.role).toBe("system");
      expect(fromTagged?.error).toBe(false);
      expect(fromTagged?.text).toBe(expectedZh);

      const [fromLegacyUntyped] = storedMessagesToChatMessages([
        row({ id: 11, role: "assistant", content: english }),
      ]);
      expect(fromLegacyUntyped?.role).toBe("system");
      expect(fromLegacyUntyped?.text).toBe(expectedZh);

      // Live / ui_messages HermesUIMessage path
      const liveUi: HermesUIMessage = {
        id: "live-1",
        sessionId: "s1",
        role: "assistant",
        createdAt: 1_700_000_000_000,
        status: "complete",
        parts: [{ type: "text", text: english }],
        metadata: { displayKind: "failed_turn" },
      };
      const projected = hermesUIMessageToChatMessage(liveUi);
      expect(projected?.role).toBe("system");
      expect(projected?.error).toBe(false);
      expect(projected?.text).toBe(expectedZh);
    }

    // Rendered MessageBubble must have no assistant name, no copy/speak buttons
    const [notice] = storedMessagesToChatMessages([
      row({
        id: 12,
        role: "assistant",
        content: "Your request was not processed. Send it again if you still want me to carry it out.",
        display_kind: "failed_turn",
      }),
    ]);
    const { container } = render(<MessageBubble message={notice!} messageIndex={0} />);
    expect(container.querySelector('[data-role="system"]')).not.toBeNull();
    expect(screen.getByText("请求未处理，如需继续请重新发送。")).toBeTruthy();
    expect(screen.queryByText("复制")).toBeNull();
    expect(screen.queryByText("朗读")).toBeNull();
  });

  it("filters hidden display_kind and interrupt wire placeholders completely", () => {
    expect(
      legacySessionMessageToHermesUIMessage(
        row({ id: 20, role: "assistant", content: "internal note", display_kind: "hidden" }),
      ),
    ).toBeNull();
    expect(
      storedMessagesToChatMessages([
        row({ id: 21, role: "assistant", content: "[interrupt: no assistant output for this turn]" }),
        row({ id: 22, role: "assistant", content: "[response interrupted]" }),
      ]),
    ).toEqual([]);
    expect(
      hermesUIMessageToChatMessage({
        id: "hidden-1",
        sessionId: "s1",
        role: "assistant",
        createdAt: 1_000,
        status: "complete",
        parts: [{ type: "text", text: "should hide" }],
        metadata: { displayKind: "hidden" },
      }),
    ).toBeNull();
  });

  it("localizes content_refused and Core system terminal sentences into Chinese system notices", () => {
    const rows = storedMessagesToChatMessages([
      row({
        id: 30,
        role: "assistant",
        content: "This message was refused by the model's safety filter — try a different query.",
        display_kind: "content_refused",
      }),
      row({
        id: 31,
        role: "assistant",
        content: "Operation interrupted: waiting for model response (14s elapsed).",
      }),
      row({
        id: 32,
        role: "assistant",
        content: "I reached the iteration limit and couldn't generate a summary.",
      }),
      row({
        id: 33,
        role: "assistant",
        content: "I stopped retrying because I kept running read_file 5 times without making progress.",
      }),
      row({
        id: 34,
        role: "assistant",
        content: "Ollama loaded qwen3 with only 4096 tokens of runtime context.",
      }),
      row({
        id: 35,
        role: "assistant",
        content: "Stopped waiting for another Hermes process on this session. Your message was not processed.",
      }),
    ]);

    expect(rows.map((item) => [item.role, item.text])).toEqual([
      ["system", "该消息触发了模型安全过滤，未予处理，请调整表述后重试。"],
      ["system", "操作已中断：等待模型响应（已等待 14 秒）。"],
      ["system", "已达到单轮最大执行步数上限，未能生成总结。"],
      ["system", "已停止重试：连续执行「读取文件」5 次但未取得进展。"],
      ["system", "Ollama 加载该模型时的运行时上下文仅 4096 Token，不足以完成当前对话，请调大 Ollama 上下文窗口后重试。"],
      ["system", "已停止等待该会话上的另一个 Hermes 进程，你的消息未被处理，请稍后重试。"],
    ]);
  });

  it("renders compressedSummary rows with a collapsible Chinese header", () => {
    const [summaryMsg] = storedMessagesToChatMessages([
      row({
        id: 40,
        role: "user",
        content: "前面 20 轮讨论了鉴权方案和迁移路径。",
        display_kind: "compression_summary",
      }),
    ]);
    expect(summaryMsg?.role).toBe("system");
    expect(summaryMsg?.compressedSummary).toBe(true);

    render(<MessageBubble message={summaryMsg!} messageIndex={0} />);
    expect(screen.getByText("历史上下文已压缩摘要")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: "查看压缩摘要" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("localizes wait notices, status updates, gateway errors, tool catalog, and slash output", () => {
    expect(
      localizeProviderWaitNotice("⏳ Provider temporarily unavailable — retrying automatically in 15s"),
    ).toBe("模型服务繁忙，将在 15 秒后自动重试…");
    expect(localizeProviderWaitNotice("🗜️ Compacting context...")).toBe("正在压缩上下文…");
    expect(localizeStatusUpdate("provider_stalled", "Still waiting on openai — 65s")).toBe(
      "仍在等待模型响应中（已 65 秒）…",
    );
    expect(localizeStatusUpdate("fallback", "switching to fallback model gpt-5")).toContain("备用模型");

    expect(humanizeGatewayError(new Error("WebSocket not connected"))).toContain("尚未连接到内核");
    expect(humanizeGatewayError(new Error("session busy"))).toContain("正在处理");
    expect(humanizeGatewayError(new Error("Turn timed out after 180s of inactivity"))).toContain("180 秒");

    expect(toolSemanticMeta("cronjob").label).toBe("定时任务");
    expect(toolSemanticMeta("vision_analyze").label).toBe("图片分析");
    expect(toolSemanticMeta("image_generate").label).toBe("生成图片");
    expect(toolSemanticMeta("text_to_speech").label).toBe("语音合成");
    expect(toolSemanticMeta("clarify").label).toBe("发起确认");
    expect(toolSemanticMeta("publish_artifact").label).toBe("发布产物");
    expect(toolSemanticMeta("kanban_list").label).toBe("看板操作");
    expect(toolSemanticMeta("mcp_github_issue").label).toBe("MCP · github issue");
    expect(toolSemanticMeta("delete_file").label).toBe("删除文件");
    expect(toolSemanticMeta("computer_use").label).toBe("桌面操控");
    expect(localizeToolProgressSummary("Did 3 searches in 1.2s")).toBe("完成 3 次搜索（1.2 秒）");
    expect(localizeToolProgressSummary("Extracted 2 pages in 2.4s")).toBe("抓取 2 个网页（2.4 秒）");

    const slash = formatSlashCommandOutput(
      "Session Token Usage\nInput tokens: 1200\nOutput tokens: 340\nSteer queued — arrives after the next tool call",
    );
    expect(slash).toContain("当前会话 Token 用量");
    expect(slash).toContain("输入 Token：1200");
    expect(slash).toContain("输出 Token：340");
    expect(slash).toContain("补充指令已入队");
  });

  it("provides Chinese displayName and description for all 15 newly added default skills and 9 categories", () => {
    const requiredSkills = [
      "blocked-page-recovery",
      "competitor-news-monitor",
      "computer-use",
      "document-to-action-items",
      "email-inbox-triage",
      "github",
      "grounded-citations",
      "meeting-action-items",
      "microsoft-office",
      "pdf",
      "product-price-monitor",
      "sdlc-review",
      "simplify-code",
      "teams-meeting-pipeline",
      "weekly-review-planning",
    ] as const;

    for (const skillName of requiredSkills) {
      expect(skillTranslations[skillName], `missing skill translation: ${skillName}`).toBeDefined();
      const translated = translateSkill(skillName, "fallback");
      expect(translated.displayName).not.toBe(skillName);
      expect(/[\u4e00-\u9fff]/.test(translated.displayName)).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(translated.description)).toBe(true);
    }

    const requiredCategories = [
      "blockchain",
      "communication",
      "dogfood",
      "finance",
      "health",
      "payments",
      "security",
      "web",
      "web-development",
    ] as const;

    for (const cat of requiredCategories) {
      expect(categoryTranslations[cat], `missing category translation: ${cat}`).toBeDefined();
      expect(/[\u4e00-\u9fff]/.test(translateCategory(cat))).toBe(true);
    }
  });
});
