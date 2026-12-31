import { describe, expect, it } from "vitest";
import { SessionCompressResult } from "@hermes/protocol";
import { SessionBindings, normalizeCanonicalResult, translateCanonicalRequest } from "@hermes/gateway-client";
import { formatCompressNotice } from "./compress-feedback";

describe("formatCompressNotice", () => {
  it("summarises a real compaction with message and token deltas", () => {
    const text = formatCompressNotice({
      status: "compressed",
      removed: 12,
      before_messages: 40,
      after_messages: 8,
      before_tokens: 85_000,
      after_tokens: 12_000,
    });
    expect(text).toBe("已压缩上下文：40 → 8 条消息，约 85.0k → 12.0k Token。");
  });

  it("reports a no-op when nothing was removed", () => {
    const text = formatCompressNotice({
      status: "compressed",
      removed: 0,
      before_messages: 6,
      after_messages: 6,
      before_tokens: 9_000,
      after_tokens: 9_000,
    });
    expect(text).toBe("上下文无需压缩：当前6 条消息、约 9.0k Token。");
  });

  it("includes the focus topic when provided", () => {
    const text = formatCompressNotice(
      { removed: 3, before_messages: 20, after_messages: 10, before_tokens: 50_000, after_tokens: 30_000 },
      "保留鉴权相关讨论",
    );
    expect(text).toBe(
      "已压缩上下文（聚焦：保留鉴权相关讨论）：20 → 10 条消息，约 50.0k → 30.0k Token。",
    );
  });

  it("degrades gracefully when the backend omits counts", () => {
    expect(formatCompressNotice({ status: "compressed", removed: 5 })).toBe("已压缩上下文。");
  });
});

describe("Canonical manual compression", () => {
  const notice = (result: Record<string, unknown>, focus = "") => formatCompressNotice(
    SessionCompressResult.parse(normalizeCanonicalResult("session.compress", { operation: "compress", ...result }, {})),
    focus,
  );

  it("sends --preview as the raw argument and shows Core's read-only report", () => {
    expect(translateCanonicalRequest("session.compress", {
      session_id: "s", focus_topic: "--preview",
    }, new SessionBindings())).toMatchObject({ operation: "compress", payload: { focus: "--preview" } });
    const lines = ["Preview — no changes made.", "Would compress 5 of 8 message(s)."];
    const text = notice({ status: "preview", lines }, "--preview");
    expect(text).toContain("预览");
    expect(text).toContain("预览模式，未修改当前对话。");
    expect(text).toContain("预计将压缩 8 条消息中的 5 条。");
    expect(text).not.toMatch(/已压缩上下文|聚焦/);
    expect(notice({ status: "preview", lines: [null, {}] })).toBe("上下文压缩预览（未更改对话）");
  });

  it.each([
    [{ aborted: true }, "失败"],
    [{ aborted: true, blocked_by_data_policy: true }, "数据策略"],
    [{ refused_would_grow: true }, "更大"],
  ] as const)("explains a refused compression %j", (flags, reason) => {
    const summary = { ...flags, noop: true, headline: "Compression skipped", note: "No messages were removed." };
    const text = notice({ status: "noop", summary });
    expect(text).toContain(reason);
    expect(text).toContain("已跳过压缩。");
    expect(text).toContain("未移除任何消息。");
    expect(text).not.toMatch(/无需压缩|已压缩上下文/);
  });

  it("shows the committed message and token deltas from a structured summary", () => {
    const summary = { headline: "Compressed: 40 → 8 messages", token_line: "Approx request size: ~85,000 → ~12,000 tokens" };
    const text = notice({ revision: 4, message_count: 8, summary }, "auth");
    expect(text).toContain("已压缩上下文（聚焦：auth）");
    expect(text).toContain("已压缩 40 → 8 条消息。");
    expect(text).toContain("预计请求体积：约 85,000 → 12,000 Token");
  });

  it("recognizes noop with only a structured summary and a committed result without legacy counts", () => {
    expect(notice({ status: "noop", summary: { noop: true } })).toBe("上下文无需压缩。");
    expect(notice({ revision: 3, message_count: 2, summary: { noop: false } })).toBe("已压缩上下文。");
  });
});
