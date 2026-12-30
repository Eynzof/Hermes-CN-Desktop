import { describe, expect, it } from "vitest";
import {
  applyInlineEmphasis,
  buildSplitDiffRows,
  parseReviewUnifiedDiff,
} from "./review-diff";
import { buildSuggestedCommitMessage } from "./review-commit-message";

const SAMPLE_DIFF = [
  "diff --git a/web/src/timeout.ts b/web/src/timeout.ts",
  "index 1111111..2222222 100644",
  "--- a/web/src/timeout.ts",
  "+++ b/web/src/timeout.ts",
  "@@ -10,4 +10,5 @@ export function formatTimeout(ms: number) {",
  " const sec = Math.round(ms / 1000);",
  '-if (ms > 15000) return "请求失败";',
  '+if (ms >= TIMEOUT_MS) return "响应超时";',
  '+if (sec >= 8) return "响应较慢";',
  " return sec;",
].join("\n");

describe("review-diff", () => {
  it("parses unified diff line numbers and inline word-level emphasis", () => {
    const parsed = parseReviewUnifiedDiff(SAMPLE_DIFF);
    const delLine = parsed.find((l) => l.kind === "del");
    const addLines = parsed.filter((l) => l.kind === "add");
    expect(delLine?.oldLine).toBe(11);
    expect(delLine?.newLine).toBeNull();
    expect(addLines[0]?.newLine).toBe(11);
    expect(addLines[1]?.newLine).toBe(12);
    expect(delLine?.emphasis).toBeTruthy();
    expect(addLines[0]?.emphasis).toBeTruthy();
  });

  it("pairs deleted/added blocks into split diff rows with empty padding cells", () => {
    const parsed = parseReviewUnifiedDiff(SAMPLE_DIFF);
    const rows = buildSplitDiffRows(parsed);
    const pairRows = rows.filter((row) => row.type === "pair");
    // 1 ctx + 2 paired/padded change rows + 1 ctx = 4 pair rows
    expect(pairRows).toHaveLength(4);
    expect(pairRows[1]?.type === "pair" && pairRows[1].left.kind).toBe("del");
    expect(pairRows[1]?.type === "pair" && pairRows[1].right.kind).toBe("add");
    expect(pairRows[2]?.type === "pair" && pairRows[2].left.kind).toBe("empty");
    expect(pairRows[2]?.type === "pair" && pairRows[2].right.kind).toBe("add");
  });

  it("splits syntax highlight segments cleanly around inline emphasis boundaries", () => {
    const spans = applyInlineEmphasis(
      [
        { text: "if", role: "keyword" },
        { text: " (ms > ", role: null },
        { text: "15000", role: "number" },
        { text: ")", role: "operator" },
      ],
      { start: 5, end: 14 },
    );
    expect(spans.map((s) => s.text).join("")).toBe("if (ms > 15000)");
    expect(spans.some((s) => s.emphasized && s.role === "number" && s.text === "15000")).toBe(true);
  });
});

describe("buildSuggestedCommitMessage", () => {
  it("generates conventional commits when recent history follows conventional style and excludes sensitive files", () => {
    const msg = buildSuggestedCommitMessage(
      {
        diff: "diff --git a/web/src/timeout.ts b/web/src/timeout.ts\n+fix timeout retry",
        recent: "feat(web): add preview rail\nfix(git): guard sensitive files",
      },
      [
        { path: "web/src/timeout.ts", added: 10, removed: 2, status: "M", staged: false, sensitive: false },
        { path: ".env.local", added: 2, removed: 0, status: "?", staged: false, sensitive: true },
      ],
    );
    expect(msg).toMatch(/^fix: update timeout\.ts$/);
    expect(msg).not.toContain(".env.local");
  });

  it("generates concise Chinese commit messages when recent commits are non-conventional", () => {
    const msg = buildSuggestedCommitMessage(
      { diff: "diff --git a/docs/a.md b/docs/a.md", recent: "更新发布说明\n调整文档结构" },
      [
        { path: "docs/a.md", added: 5, removed: 0, status: "A", staged: false },
        { path: "docs/b.md", added: 3, removed: 0, status: "A", staged: false },
      ],
    );
    expect(msg).toBe("新增 a.md 和 b.md");
  });
});
