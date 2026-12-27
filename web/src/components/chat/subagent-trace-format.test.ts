import { describe, expect, it } from "vitest";
import type { SubagentStreamEntry } from "@/stores/subagents";
import {
  formatSubagentAge,
  formatSubagentDuration,
  formatSubagentModelName,
  isFillerThinkingText,
  isLongSubagentGoal,
  parseBatchTrace,
  parseToolTrace,
  prepareSubagentTrace,
  stripDecorativeNoise,
} from "./subagent-trace-format";

describe("stripDecorativeNoise & isFillerThinkingText", () => {
  it("strips kaomoji faces, hearts, stars, and decorative emojis", () => {
    expect(stripDecorativeNoise("ヽ(>∀<☆)☆ reasoning...")).toBe("reasoning...");
    expect(stripDecorativeNoise("(¬■_■) musing...")).toBe("musing...");
    expect(stripDecorativeNoise("( ˘͈ ᵕ ˘͈ )♡ mulling...")).toBe("mulling...");
    expect(stripDecorativeNoise("(⊙_⊙) reasoning...")).toBe("reasoning...");
    expect(stripDecorativeNoise("۹(⊙●ᴗ●⊙)۶ mulling...")).toBe("mulling...");
    expect(stripDecorativeNoise("(¬■_■) brainstorming...")).toBe("brainstorming...");
    expect(stripDecorativeNoise("🔀 [set 1 · 3/3] read_file, read_file, read_file")).toBe(
      "[set 1 · 3/3] read_file, read_file, read_file",
    );
  });

  it("preserves parenthesized real identifiers, numbers, and CJK text", () => {
    expect(stripDecorativeNoise("(auth) 检查路由权限")).toBe("(auth) 检查路由权限");
    expect(stripDecorativeNoise("(1/3) 初始化环境")).toBe("(1/3) 初始化环境");
    expect(stripDecorativeNoise("（配置层）读取默认选项")).toBe("（配置层）读取默认选项");
  });

  it("detects filler thinking chatter across English and Chinese variants", () => {
    const noisySamples = [
      "ヽ(>∀<☆)☆ reasoning...",
      "(¬■_■) musing...",
      "( ˘͈ ᵕ ˘͈ )♡ mulling...",
      "(¬■_■) brainstorming...",
      "۹(⊙●ᴗ●⊙)۶ mulling...",
      "(⊙_⊙) pondering…",
      "thinking...",
      "deliberating...",
      "正在思考下一步…",
      "思考中...",
      "   ",
    ];
    for (const sample of noisySamples) {
      expect(isFillerThinkingText(sample), sample).toBe(true);
    }

    expect(isFillerThinkingText("检查 auth 中间件的鉴权逻辑")).toBe(false);
    expect(isFillerThinkingText('Read File("actions.ts")')).toBe(false);
  });
});

describe("parseBatchTrace & parseToolTrace", () => {
  it("formats parallel batch lines cleanly without shuffle emoji", () => {
    expect(
      parseBatchTrace("🔀 [set 1 · 3/3] read_file, read_file, read_file"),
    ).toEqual({
      setNumber: 1,
      done: 3,
      total: 3,
      totalCalls: 3,
      verb: "并行调用 3 项",
      detail: "read_file ×3",
      batchKey: "set:1",
    });

    expect(
      parseBatchTrace("🔀 [set 2 · 2/3] read_file, read_file, search_files"),
    ).toEqual({
      setNumber: 2,
      done: 2,
      total: 3,
      totalCalls: 3,
      verb: "并行调用 3 项",
      detail: "read_file ×2 · search_files",
      batchKey: "set:2",
    });
  });

  it("parses formatted tool calls into semantic Chinese verbs + monospace detail", () => {
    expect(parseToolTrace('Read File("llm-settings-storage.ts")')).toEqual({
      category: "read",
      verb: "读取",
      liveVerb: "正在读取",
      detail: "llm-settings-storage.ts",
    });

    expect(parseToolTrace('Terminal("echo (ok)")')).toEqual({
      category: "terminal",
      verb: "执行",
      liveVerb: "正在执行",
      detail: "echo (ok)",
    });

    expect(parseToolTrace('Search Files("subagent")')).toEqual({
      category: "search",
      verb: "搜索",
      liveVerb: "正在搜索",
      detail: "subagent",
    });

    expect(parseToolTrace('Patch("web/src/components/chat/subagent-panel.tsx")')).toEqual({
      category: "edit",
      verb: "修改",
      liveVerb: "正在修改",
      detail: "web/src/components/chat/subagent-panel.tsx",
    });
  });
});

describe("prepareSubagentTrace", () => {
  it("drops repeated thinking noise, collapses duplicate consecutive tool calls, and exposes 1 live line", () => {
    const stream: SubagentStreamEntry[] = [
      { at: 1, kind: "thinking", text: "ヽ(>∀<☆)☆ reasoning..." },
      { at: 2, kind: "tool", text: 'Read File("llm-settings-storage.ts")' },
      { at: 3, kind: "progress", text: "(¬■_■) musing..." },
      { at: 4, kind: "progress", text: "🔀 [set 1 · 2/3] read_file, read_file, read_file" },
      { at: 5, kind: "progress", text: "🔀 [set 1 · 3/3] read_file, read_file, read_file" },
      { at: 6, kind: "thinking", text: "( ˘͈ ᵕ ˘͈ )♡ mulling..." },
      { at: 7, kind: "tool", text: 'Read File("actions.ts")' },
      { at: 8, kind: "thinking", text: "(¬■_■) brainstorming..." },
      { at: 9, kind: "tool", text: 'Read File("actions.ts")' },
      { at: 10, kind: "thinking", text: "۹(⊙●ᴗ●⊙)۶ mulling..." },
    ];

    const prepared = prepareSubagentTrace(stream, "running");

    expect(prepared.items).toHaveLength(3);
    expect(prepared.items[0]).toMatchObject({
      category: "read",
      verb: "读取",
      detail: "llm-settings-storage.ts",
      repeatCount: 1,
    });
    expect(prepared.items[1]).toMatchObject({
      category: "batch",
      verb: "并行调用 3 项",
      detail: "read_file ×3",
      repeatCount: 1,
    });
    expect(prepared.items[2]).toMatchObject({
      category: "read",
      verb: "读取",
      detail: "actions.ts",
      repeatCount: 2,
    });
    expect(prepared.live).toEqual({
      kind: "thinking",
      text: "正在思考下一步…",
    });
  });

  it("shows live tool progress when the latest entry is a tool call and omits live row on completion", () => {
    const stream: SubagentStreamEntry[] = [
      { at: 1, kind: "tool", text: 'Read File("actions.ts")' },
    ];

    expect(prepareSubagentTrace(stream, "running").live).toEqual({
      kind: "tool",
      text: "正在读取 actions.ts…",
    });

    expect(prepareSubagentTrace(stream, "completed").live).toBeNull();
  });

  it("separates terminal summary entries from trace rows", () => {
    const stream: SubagentStreamEntry[] = [
      { at: 1, kind: "tool", text: 'Terminal("pnpm test:unit")' },
      { at: 2, kind: "summary", text: "✅ 全部 12 项单元测试通过" },
    ];

    const prepared = prepareSubagentTrace(stream, "completed");
    expect(prepared.items).toHaveLength(1);
    expect(prepared.summaries).toHaveLength(1);
    expect(prepared.summaries[0]?.text).toBe("全部 12 项单元测试通过");
  });
});

describe("formatSubagentModelName, isLongSubagentGoal, duration & age", () => {
  it("compacts noisy quantized local model ids while keeping short canonical ids intact", () => {
    expect(formatSubagentModelName("huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl")).toBe("Qwen4-35B");
    expect(formatSubagentModelName("mlx-community/Qwen3-32B-Instruct-4bit")).toBe("Qwen3-32B");
    expect(formatSubagentModelName("deepseek-v4-flash")).toBe("deepseek-v4-flash");
    expect(formatSubagentModelName("anthropic/claude-sonnet-4-5-20250929")).toBe("claude-sonnet-4-5");
    expect(formatSubagentModelName("")).toBe("");
  });

  it("identifies long multi-line or overflowing goals accurately", () => {
    expect(isLongSubagentGoal("检查设置页存储键迁移逻辑")).toBe(false);
    expect(
      isLongSubagentGoal(
        "审查应用层路由与中间件：核对鉴权守卫、输入校验、错误边界处理、配置读写和日志脱敏规则，最后输出结构化排查报告。",
      ),
    ).toBe(true);
    expect(isLongSubagentGoal("第一行\n第二行\n第三行")).toBe(true);
  });

  it("formats compact duration and relative age cleanly", () => {
    expect(formatSubagentDuration(0)).toBe("");
    expect(formatSubagentDuration(18)).toBe("18s");
    expect(formatSubagentDuration(72)).toBe("1分12秒");
    expect(formatSubagentDuration(3660)).toBe("1时01分");

    const now = 1_000_000;
    expect(formatSubagentAge(now - 2_000, now)).toBe("刚刚");
    expect(formatSubagentAge(now - 25_000, now)).toBe("25 秒前");
    expect(formatSubagentAge(now - 180_000, now)).toBe("3 分钟前");
  });
});
