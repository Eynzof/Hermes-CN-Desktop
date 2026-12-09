import { describe, expect, it } from "vitest";
import { historyLoadFailureStatus } from "./detail";

describe("historyLoadFailureStatus (#739)", () => {
  it("explains a failed history load instead of showing the empty state", () => {
    const status = historyLoadFailureStatus(true, new Error("500 Internal Server Error"), 0);
    expect(status).toContain("历史消息加载失败");
    expect(status).toContain("500 Internal Server Error");
    expect(status).toContain("没有被删除");
  });

  it("stays quiet when the load succeeded or messages are already shown", () => {
    expect(historyLoadFailureStatus(false, null, 0)).toBeUndefined();
    expect(historyLoadFailureStatus(true, new Error("boom"), 3)).toBeUndefined();
  });
});
