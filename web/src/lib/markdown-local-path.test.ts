import { describe, expect, it } from "vitest";
import {
  extractClickableLocalFilePath,
  findBareLocalPathsInText,
  isExecutableLocalPath,
  normalizeMarkdownLocalLinkDestinations,
} from "./markdown-local-path";

describe("markdown-local-path helpers (#602)", () => {
  it("recognizes macOS, Linux, and Windows local file paths and normalizes line suffixes", () => {
    expect(extractClickableLocalFilePath("/Users/enzo/Desktop/report.pdf")).toBe(
      "/Users/enzo/Desktop/report.pdf",
    );
    expect(extractClickableLocalFilePath("/Users/enzo/project/app.ts:42:10")).toBe(
      "/Users/enzo/project/app.ts",
    );
    expect(extractClickableLocalFilePath("/home/enzo/out/summary.csv#L12-L20")).toBe(
      "/home/enzo/out/summary.csv",
    );
    expect(extractClickableLocalFilePath("~/Downloads/notes.md")).toBe("~/Downloads/notes.md");
    expect(extractClickableLocalFilePath(String.raw`C:\Users\enzo\plan.docx`)).toBe(
      String.raw`C:\Users\enzo\plan.docx`,
    );
    expect(extractClickableLocalFilePath("/D:/output/chart.png")).toBe("D:/output/chart.png");
    expect(extractClickableLocalFilePath("file:///Users/enzo/My%20Report.pdf")).toBe(
      "/Users/enzo/My Report.pdf",
    );
  });

  it("rejects dangerous URI schemes, UNC paths, traversal, and shell snippets", () => {
    for (const unsafe of [
      "javascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "tauri://localhost/index.html",
      "https://example.com/Users/enzo/report.pdf",
      "http://localhost:9120/tmp/a.txt",
      "file://evil.example/share/a.pdf",
      "file:///Users/enzo/%2e%2e/etc/passwd",
      String.raw`\\evil-host\share\payload.exe`,
      "/Users/enzo/../etc/passwd",
      "C:\\Users\\enzo\\..\\Windows\\System32\\cmd.exe",
      "/tmp/a.txt && rm -rf /",
      "/Users/enzo/a.txt\n/tmp/b.txt",
      "/Users",
      "/tmp/",
      "~/",
      "C:\\",
      "/api/config",
      "src/app.tsx",
    ]) {
      expect(extractClickableLocalFilePath(unsafe), unsafe).toBeNull();
    }
  });

  it("classifies executable extensions safely", () => {
    expect(isExecutableLocalPath("/Users/enzo/Downloads/setup.exe")).toBe(true);
    expect(isExecutableLocalPath("C:\\temp\\run.bat")).toBe(true);
    expect(isExecutableLocalPath("/tmp/script.sh")).toBe(true);
    expect(isExecutableLocalPath("/Applications/Demo.app")).toBe(true);
    expect(isExecutableLocalPath("/Users/enzo/Desktop/report.pdf")).toBe(false);
    expect(isExecutableLocalPath("/Users/enzo/project/index.ts")).toBe(false);
  });

  it("finds standalone bare local paths in prose without corrupting web URLs", () => {
    const hits = findBareLocalPathsInText(
      "访问 https://example.com/Users/enzo/a.pdf 或打开 /Users/enzo/Desktop/report.pdf，以及 C:\\Users\\enzo\\out.xlsx。",
    );
    expect(hits.map((h) => h.path)).toEqual([
      "/Users/enzo/Desktop/report.pdf",
      "C:\\Users\\enzo\\out.xlsx",
    ]);
  });

  it("normalizes Windows drive markdown link destinations without touching images", () => {
    expect(normalizeMarkdownLocalLinkDestinations("[报告](<C:\\Users\\a b\\out.pdf>)")).toBe(
      "[报告](</C:/Users/a b/out.pdf>)",
    );
    expect(normalizeMarkdownLocalLinkDestinations("![图](C:/Users/a.png)")).toBe(
      "![图](C:/Users/a.png)",
    );
  });
});
