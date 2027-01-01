import { describe, expect, it } from "vitest";
import {
  composeEditedMessageWithMarkers,
  extractUserMessageAttachments,
  formatAttachmentFallbackSummary,
  resolveDisplayedUserAttachments,
  sanitizeAttachmentMarkersForPreview,
} from "./user-attachments";

describe("user-attachments parser & preview sanitizer (H367)", () => {
  it("extracts mixed [User attached file: ...], [User attached directory: ...], @file:, and @folder: markers cleanly", () => {
    const raw = [
      "[User attached file: /Users/enzo/docs/architecture.pdf]",
      "[User attached directory: /Users/enzo/work/logs[v2]]",
      "@file:.hermes/desktop-attachments/metrics.json",
      "@folder:/Users/enzo/work/snapshots",
      "",
      "请对比这份架构文档和最新日志里的超时指标",
      "",
      "--- Attached Context ---",
      "",
      "📎 @file:.hermes/desktop-attachments/metrics.json (application/json, 14.2 KB) — attached file.",
    ].join("\n");

    const parsed = extractUserMessageAttachments(raw);
    expect(parsed.text).toBe("请对比这份架构文档和最新日志里的超时指标");
    expect(parsed.attachments).toEqual([
      expect.objectContaining({
        kind: "file",
        name: "architecture.pdf",
        path: "/Users/enzo/docs/architecture.pdf",
      }),
      expect.objectContaining({
        kind: "directory",
        name: "logs[v2]",
        path: "/Users/enzo/work/logs[v2]",
      }),
      expect.objectContaining({
        kind: "file",
        name: "metrics.json",
        path: ".hermes/desktop-attachments/metrics.json",
        mimeType: "application/json",
        sizeText: "14.2 KB",
      }),
      expect.objectContaining({
        kind: "directory",
        name: "snapshots",
        path: "/Users/enzo/work/snapshots",
      }),
    ]);
    expect(parsed.preservedMarkers).toEqual([
      "[User attached file: /Users/enzo/docs/architecture.pdf]",
      "[User attached directory: /Users/enzo/work/logs[v2]]",
      "@file:.hermes/desktop-attachments/metrics.json",
      "@folder:/Users/enzo/work/snapshots",
    ]);
  });

  it("extracts attachment-only user prompts with empty prose text and zero marker leakage", () => {
    const parsed = extractUserMessageAttachments(
      "[User attached file: /Users/enzo/Downloads/invoice.pdf]\n\n[User attached directory: D:\\rdsh\\logs]",
    );
    expect(parsed.text).toBe("");
    expect(parsed.attachments).toHaveLength(2);
    expect(parsed.attachments[0]).toMatchObject({ kind: "file", name: "invoice.pdf" });
    expect(parsed.attachments[1]).toMatchObject({ kind: "directory", name: "logs" });
  });

  it("preserves inline prose mentioning [User attached ...] or @file: inside normal sentences", () => {
    const prose = "请不要在回复里输出 [User attached file: foo.txt] 或 @file:src/app.ts 这样的标记";
    const parsed = extractUserMessageAttachments(prose);
    expect(parsed.text).toBe(prose);
    expect(parsed.attachments).toEqual([]);
    expect(parsed.preservedMarkers).toEqual([]);
  });

  it("deduplicates image cards against already-rendered message.images via resolveDisplayedUserAttachments", () => {
    const parsed = extractUserMessageAttachments(
      [
        "[Hermes UI Image]",
        "name=shot.png",
        "description:",
        "[User attached image: upload.png]",
        "[/Hermes UI Image]",
        "[User attached file: /tmp/report.pdf]",
        "",
        "分析图和报告",
      ].join("\n"),
    );

    const displayed = resolveDisplayedUserAttachments({
      extracted: parsed.attachments,
      imageLabels: parsed.imageLabels,
      hasRenderedImages: true,
    });
    expect(displayed).toEqual([
      expect.objectContaining({ kind: "file", name: "report.pdf", path: "/tmp/report.pdf" }),
    ]);

    // When no renderable image thumbnail exists, keep the fallback image card so info is not lost.
    const displayedWithoutThumb = resolveDisplayedUserAttachments({
      extracted: parsed.attachments,
      imageLabels: parsed.imageLabels,
      hasRenderedImages: false,
    });
    expect(displayedWithoutThumb).toHaveLength(2);
    expect(displayedWithoutThumb.map((item) => item.name)).toEqual(["report.pdf", "shot.png"]);
  });

  it("re-prepends preserved attachment markers cleanly on inline edit-resend", () => {
    const markers = [
      "[User attached directory: /Users/enzo/work/logs]",
      "@file:.hermes/desktop-attachments/spec.pdf",
    ];
    expect(composeEditedMessageWithMarkers("只检查今天的报错", markers)).toBe(
      "[User attached directory: /Users/enzo/work/logs]\n\n@file:.hermes/desktop-attachments/spec.pdf\n\n只检查今天的报错",
    );
    // Avoid duplicating markers if user pasted them manually.
    expect(
      composeEditedMessageWithMarkers(
        "[User attached directory: /Users/enzo/work/logs]\n\n更新后的提问",
        markers,
      ),
    ).toBe("@file:.hermes/desktop-attachments/spec.pdf\n\n[User attached directory: /Users/enzo/work/logs]\n\n更新后的提问");
  });

  it("sanitizes SQLite-collapsed and truncated preview markers cleanly", () => {
    const collapsed = sanitizeAttachmentMarkersForPreview(
      "[User attached directory: /Users/enzo/work/logs] [User attached file: /Users/enzo/report.pdf] 帮我汇总异常",
    );
    expect(collapsed.text).toBe("帮我汇总异常");
    expect(collapsed.hasAttachments).toBe(true);
    expect(collapsed.attachments).toEqual([
      { kind: "directory", name: "logs" },
      { kind: "file", name: "report.pdf" },
    ]);

    const truncated = sanitizeAttachmentMarkersForPreview(
      "[User attached directory: /Users/enzo/Documents/very-long-folder...",
    );
    expect(truncated.text).toBe("");
    expect(truncated.hasAttachments).toBe(true);
    expect(formatAttachmentFallbackSummary(truncated.attachments)).toBe("文件夹对话");

    const fileOnly = sanitizeAttachmentMarkersForPreview("@file:.hermes/desktop-attachments/plan.md");
    expect(fileOnly.text).toBe("");
    expect(formatAttachmentFallbackSummary(fileOnly.attachments)).toBe("文件：plan.md");
  });

  it("P1-1: balances nested brackets without merging adjacent markers or swallowing trailing prose ending in ]", () => {
    const adjacent = extractUserMessageAttachments(
      "[User attached directory: /tmp/a] [User attached file: /tmp/b.pdf]",
    );
    expect(adjacent.text).toBe("");
    expect(adjacent.attachments).toEqual([
      expect.objectContaining({ kind: "directory", name: "a", path: "/tmp/a" }),
      expect.objectContaining({ kind: "file", name: "b.pdf", path: "/tmp/b.pdf" }),
    ]);

    const trailingBracketProse = sanitizeAttachmentMarkersForPreview(
      "[User attached file: /tmp/logs[v2]/a.txt] 请参考 [重点]",
    );
    expect(trailingBracketProse.text).toBe("请参考 [重点]");
    expect(trailingBracketProse.attachments).toEqual([{ kind: "file", name: "a.txt" }]);

    // Single-line marker + trailing prose with ] in extractUserMessageAttachments never swallows prose into path.
    const mixedLine = extractUserMessageAttachments(
      "[User attached file: /a.txt] 请参考 [重点]",
    );
    expect(mixedLine.text).toBe("[User attached file: /a.txt] 请参考 [重点]");
    expect(mixedLine.attachments).toEqual([]);
  });

  it("P1-2: ignores attachment markers inside Markdown code fences and mid-prose bare @file examples", () => {
    const quoted = [
      "请查看下面这段协议示例：",
      "```text",
      "[User attached file: /etc/passwd]",
      "[User attached directory: /tmp/secret]",
      "@file:/tmp/secret.txt",
      "```",
      "~~~md",
      "[User attached file: /Users/me/fake.pdf]",
      "~~~",
      "@file:example.ts",
    ].join("\n");

    const parsed = extractUserMessageAttachments(quoted);
    expect(parsed.attachments).toEqual([]);
    expect(parsed.text).toContain("[User attached file: /etc/passwd]");
    expect(parsed.text).toContain("[User attached directory: /tmp/secret]");
    expect(parsed.text).toContain("@file:/tmp/secret.txt");
    expect(parsed.text).toContain("[User attached file: /Users/me/fake.pdf]");
    expect(parsed.text).toContain("@file:example.ts");

    const preview = sanitizeAttachmentMarkersForPreview(quoted);
    expect(preview.hasAttachments).toBe(false);
    expect(preview.attachments).toEqual([]);
    expect(preview.text).toContain("[User attached file: /etc/passwd]");
    expect(preview.text).toContain("@file:example.ts");
  });

  it("P1-3: handles 20,000 repeated unclosed protocol headers in linear O(N) time (< 20ms)", () => {
    const adversarial = [
      "[Hermes UI Workspace]\nworkspace=/a\ninstruction=x".repeat(20_000),
      "[Hermes UI Image]\nname=a.png\ndescription:\n".repeat(20_000),
      "[The user attached an image ".repeat(20_000),
      `${"[Hermes UI Workspace]\nworkspace=/a\ninstruction=x\n".repeat(5_000)}[/Hermes UI Workspace]`,
    ];

    for (const input of adversarial) {
      const start = performance.now();
      extractUserMessageAttachments(input);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(20);
    }
  });

  it("sanitizes Windows @file:/@image: paths, quoted paths, and SQLite-truncated unclosed backticks linearly", () => {
    const winTruncatedFile = sanitizeAttachmentMarkersForPreview(
      "@file:`C:\\Users\\Administrator\\AppData\\Local\\Temp\\hermes-desktop\\...",
    );
    expect(winTruncatedFile.text).toBe("");
    expect(winTruncatedFile.hasAttachments).toBe(true);
    expect(formatAttachmentFallbackSummary(winTruncatedFile.attachments)).toBe("文件对话");

    const winQuotedWithProse = sanitizeAttachmentMarkersForPreview(
      "@file:`C:\\Users\\Administrator\\Documents\\my report.pdf` 请提取核心结论",
    );
    expect(winQuotedWithProse.text).toBe("请提取核心结论");
    expect(winQuotedWithProse.attachments).toEqual([{ kind: "file", name: "my report.pdf" }]);

    const macImageOnly = sanitizeAttachmentMarkersForPreview("@image:/private/tmp/photo.png");
    expect(macImageOnly.text).toBe("");
    expect(macImageOnly.hasAttachments).toBe(true);
    expect(formatAttachmentFallbackSummary(macImageOnly.attachments)).toBe("图片：photo.png");

    const macImageWithScreenshotAndProse = sanitizeAttachmentMarkersForPreview(
      "@image:/private/tmp/shot.png [screenshot] 检查顶部留白",
    );
    expect(macImageWithScreenshotAndProse.text).toBe("检查顶部留白");
    expect(macImageWithScreenshotAndProse.attachments).toEqual([{ kind: "image", name: "shot.png" }]);

    const winTruncatedImage = sanitizeAttachmentMarkersForPreview(
      "@image:`C:\\Users\\Administrator\\Pictures\\Screen Shot 2027...",
    );
    expect(winTruncatedImage.text).toBe("");
    expect(winTruncatedImage.hasAttachments).toBe(true);
    expect(formatAttachmentFallbackSummary(winTruncatedImage.attachments)).toBe("图片对话");

    const macTruncatedImage = sanitizeAttachmentMarkersForPreview(
      "@image:/private/tmp/very-long-screenshot-name...",
    );
    expect(macTruncatedImage.text).toBe("");
    expect(macTruncatedImage.hasAttachments).toBe(true);
    expect(formatAttachmentFallbackSummary(macTruncatedImage.attachments)).toBe("图片对话");

    // Fenced code blocks containing @image: or backtick-wrapped @file: remain untouched.
    const fenced = [
      "```text",
      "@image:/private/tmp/example.png",
      "@file:`C:\\Users\\Administrator\\AppData\\Local\\test.txt`",
      "```",
    ].join("\n");
    const fencedResult = sanitizeAttachmentMarkersForPreview(fenced);
    expect(fencedResult.hasAttachments).toBe(false);
    expect(fencedResult.text).toContain("@image:/private/tmp/example.png");
    expect(fencedResult.text).toContain("C:\\Users\\Administrator\\AppData\\Local\\test.txt");

    // Adversarial unclosed backticks remain strictly O(N).
    const adversarialPreview = `@file:\`C:\\Users\\Admin\\${"a".repeat(80_000)}`;
    const start = performance.now();
    const res = sanitizeAttachmentMarkersForPreview(adversarialPreview);
    expect(performance.now() - start).toBeLessThan(20);
    expect(res.text).toBe("");
    expect(res.hasAttachments).toBe(true);
  });
});
