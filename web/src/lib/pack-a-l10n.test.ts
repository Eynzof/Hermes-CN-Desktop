import { describe, expect, it } from "vitest";
import type { CommandsCatalogResult } from "@hermes/protocol";
import { buildSlashCatalog } from "./slash-catalog";
import { formatSlashCommandOutput } from "./slash-feedback";
import {
  isProviderWaitNotice,
  localizeProviderWaitNotice,
} from "./reasoning-filter";
import { formatCompressNotice } from "./compress-feedback";
import {
  localizeKnownCoreBoundaryText,
  localizeReplyInlineSuffix,
} from "@/components/chat/adapter/system-boundary";

describe("Pack A high-frequency localization guardrails", () => {
  it("localizes /btw and missing desktop slash commands while hiding /density and CLI-only entries", () => {
    const remote: CommandsCatalogResult = {
      pairs: [
        ["/btw", "Ask a side question without interrupting"],
        ["/density", "Toggle compact display mode"],
        ["/context", "Show context window breakdown"],
        ["/review", "Spawn an independent subagent to review"],
        ["/worktree", "Show or create git worktrees"],
      ],
      sub: {},
      canon: {},
      commands: {},
      categories: [
        {
          name: "Session",
          pairs: [
            ["/btw", "Ask a side question without interrupting"],
            ["/density", "Toggle compact display mode"],
            ["/context", "Show context window breakdown"],
            ["/review", "Spawn an independent subagent to review"],
            ["/worktree", "Show or create git worktrees"],
          ],
        },
      ],
      skills: {},
      skill_count: 0,
      warning: "",
      plugin_discovery_error: "",
      plugin_commands: {},
      plugin_busy_commands: [],
      retired: {},
    };

    const catalog = buildSlashCatalog(remote, { includeSessionCommands: true });
    const byToken = new Map(catalog.map((e) => [e.token, e]));

    expect(byToken.get("btw")?.displayName).toBe("侧边提问");
    expect(byToken.get("btw")?.description).toContain("侧边快问");
    expect(byToken.get("context")?.displayName).toBe("上下文详情");
    expect(byToken.get("review")?.displayName).toBe("独立审查");
    expect(byToken.has("density")).toBe(false);
    expect(byToken.has("worktree")).toBe(false);
  });

  it("localizes raw English slash feedback lines for older Core paths", () => {
    const formatted = formatSlashCommandOutput(
      [
        "(._.) No active agent -- send a message first.",
        "Prompt tokens: 1200",
        "Reasoning tokens: 300",
        "[You #1] hello",
      ].join("\n"),
    );
    expect(formatted).toContain("当前对话尚未启动，请先发送一条消息。");
    expect(formatted).toContain("输入 Token：1200");
    expect(formatted).toContain("推理 Token：300");
    expect(formatted).toContain("[你 #1] hello");
  });

  it("localizes new iteration-limit copy and inline stream warnings", () => {
    expect(
      localizeKnownCoreBoundaryText("I ran out of steps for this turn and couldn't generate a summary."),
    ).toEqual({
      text: "已达到单轮最大执行步数上限，未能生成总结。",
      error: false,
    });
    expect(
      localizeKnownCoreBoundaryText("I ran out of steps for this turn while searching files."),
    ).toEqual({
      text: "已达到单轮最大执行步数上限。",
      error: false,
    });
    expect(
      localizeReplyInlineSuffix("部分输出\n⚠ Connection dropped mid tool-call; reconnecting…"),
    ).toContain("工具调用期间连接中断，正在重连");
    expect(
      localizeReplyInlineSuffix("⚠ Stream stalled mid tool-call (30s)."),
    ).toContain("工具调用期间流式输出停滞，正在重试");
  });

  it("recognizes and localizes past-tense fallback switch and stream stall provider notices", () => {
    expect(isProviderWaitNotice("↻ Switched to fallback model: gpt-5")).toBe(true);
    expect(localizeProviderWaitNotice("↻ Switched to fallback model: gpt-5")).toBe(
      "已切换至备用模型 gpt-5",
    );
    expect(isProviderWaitNotice("⚠ Connection dropped mid tool-call; reconnecting…")).toBe(true);
    expect(localizeProviderWaitNotice("⚠ Connection dropped mid tool-call; reconnecting…")).toBe(
      "工具调用期间连接中断，正在自动重连…",
    );
  });

  it("localizes English /compress preview and summary lines", () => {
    const preview = formatCompressNotice({
      status: "preview",
      lines: [
        "Would compress 24 messages -> 8 messages",
        "Keeping the last 4 turns",
        "Estimated tokens: 12k -> 3.2k",
      ],
    } as never);
    expect(preview).toContain("预计压缩 24 → 8 条消息");
    expect(preview).toContain("保留最近 4 轮对话内容");
    expect(preview).toContain("预计 Token：12k → 3.2k");
  });
});
