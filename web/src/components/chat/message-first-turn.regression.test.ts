import { describe, expect, it } from "vitest";
import type { HermesUIMessage } from "@hermes/protocol";
import { mergeHermesUIMessages } from "./message-adapter";

// 真机 CHAT-03（1.0.4-qa.1、qa.2）：新对话第 1 轮刚答完就发第 2 句，第 1 轮在页面上显示两遍。
// 第 1 句发出时还没有历史缓存（没有边界）；随后拉到的历史还没有第 1 句，第 2 句记下的边界
// 因此早于第 1 句。历史更新后，第 1 句不能因为“必须在第 2 句的边界之前”而对不上。
function ui(id: string, role: "user" | "assistant", text: string, createdAt: number, historyBoundaryId?: string | null): HermesUIMessage {
  return {
    id, sessionId: "s1", role, createdAt, status: "complete", parts: [{ type: "text", text }],
    ...(historyBoundaryId !== undefined ? { metadata: { historyBoundaryId } } : {}),
  };
}
const texts = (messages: HermesUIMessage[]) =>
  messages.map((message) => message.parts.map((part) => (part.type === "text" ? part.text : "")).join(""));

describe("第 2 句记下的历史边界早于第 1 句", () => {
  it("新对话：边界是空历史，第 1 轮只显示一遍", () => {
    const live = [
      ui("live-u1", "user", "第 1 轮", 1_000), ui("live-a1", "assistant", "R01", 1_900),
      ui("live-u2", "user", "第 2 轮", 2_000, null), ui("live-a2", "assistant", "R02", 2_900),
    ];
    const first = [ui("stored-1", "user", "第 1 轮", 1_100), ui("stored-2", "assistant", "R01", 1_950)];
    const both = [...first, ui("stored-3", "user", "第 2 轮", 2_100), ui("stored-4", "assistant", "R02", 2_950)];
    expect(texts(mergeHermesUIMessages(first, live))).toEqual(["第 1 轮", "R01", "第 2 轮", "R02"]);
    expect(texts(mergeHermesUIMessages(both, live))).toEqual(["第 1 轮", "R01", "第 2 轮", "R02"]);
  });

  it("打开旧对话马上发两句：边界停在旧历史末尾，也只显示一遍", () => {
    const old = [ui("stored-1", "user", "旧问题", 100), ui("stored-2", "assistant", "旧回答", 200)];
    const live = [
      ui("live-u1", "user", "第 1 轮", 1_000), ui("live-a1", "assistant", "R01", 1_900),
      ui("live-u2", "user", "第 2 轮", 2_000, "stored-2"), ui("live-a2", "assistant", "R02", 2_900),
    ];
    const stored = [
      ...old, ui("stored-3", "user", "第 1 轮", 1_100), ui("stored-4", "assistant", "R01", 1_950),
      ui("stored-5", "user", "第 2 轮", 2_100), ui("stored-6", "assistant", "R02", 2_950),
    ];
    expect(texts(mergeHermesUIMessages(stored, live))).toEqual(["旧问题", "旧回答", "第 1 轮", "R01", "第 2 轮", "R02"]);
  });

  it("两句文字相同：各对各的，不会合成一轮", () => {
    const live = [
      ui("live-u1", "user", "继续", 1_000), ui("live-a1", "assistant", "A", 1_900),
      ui("live-u2", "user", "继续", 2_000, null), ui("live-a2", "assistant", "B", 2_900),
    ];
    const first = [ui("stored-1", "user", "继续", 1_100), ui("stored-2", "assistant", "A", 1_950)];
    const both = [...first, ui("stored-3", "user", "继续", 2_100), ui("stored-4", "assistant", "B", 2_950)];
    expect(texts(mergeHermesUIMessages(first, live))).toEqual(["继续", "A", "继续", "B"]);
    expect(texts(mergeHermesUIMessages(both, live))).toEqual(["继续", "A", "继续", "B"]);
  });

  it("第 1 句没落库：不拿后面那句的记录顶替它", () => {
    const live = [
      ui("live-u1", "user", "没送到", 1_000),
      ui("live-u2", "user", "第 2 轮", 2_000, null), ui("live-a2", "assistant", "R02", 2_900),
    ];
    const stored = [ui("stored-1", "user", "第 2 轮", 2_100), ui("stored-2", "assistant", "R02", 2_950)];
    expect(texts(mergeHermesUIMessages(stored, live))).toEqual(["没送到", "第 2 轮", "R02"]);
  });
});
