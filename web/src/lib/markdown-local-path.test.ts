import { describe, expect, it } from "vitest";
import {
  extractClickableLocalFilePath,
  findBareLocalPathsInText,
  isExecutableLocalPath,
  isHomeRelativePath,
  isSafeLocalOpenDefaultPath,
  isSafeLocalRevealPath,
} from "./markdown-local-path";

describe("markdown-local-path helpers (#602)", () => {
  it("recognizes macOS, Linux, and Windows local file paths and decodes spaces/Chinese once", () => {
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
    expect(isHomeRelativePath("~/Downloads/notes.md")).toBe(true);
    expect(isHomeRelativePath("/Users/enzo/Downloads/notes.md")).toBe(false);
    expect(extractClickableLocalFilePath(String.raw`C:\Users\enzo\plan.docx`)).toBe(
      String.raw`C:\Users\enzo\plan.docx`,
    );
    expect(extractClickableLocalFilePath("/D:/output/chart.png")).toBe("D:/output/chart.png");
    expect(extractClickableLocalFilePath("file:///Users/enzo/My%20Report.pdf")).toBe(
      "/Users/enzo/My Report.pdf",
    );
    expect(extractClickableLocalFilePath("/tmp/a%20b.pdf")).toBe("/tmp/a b.pdf");
    expect(extractClickableLocalFilePath("/tmp/%E6%8A%A5%E5%91%8A.pdf")).toBe("/tmp/报告.pdf");
  });

  it("rejects control chars before trimming, dangerous schemes, UNC, traversal, and encoded attacks", () => {
    for (const unsafe of [
      "/tmp/report.pdf\n",
      "/tmp/report.pdf\r",
      "\t/tmp/report.pdf",
      "/tmp/report.pdf ",
      " /tmp/report.pdf",
      "/tmp/a\u0000b.pdf",
      "/tmp/a%20%0Ab.pdf",
      "/tmp/a%00b.pdf",
      "/tmp/a.pdf%20",
      "//server/tmp/test.txt",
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
      "/tmp/a/%2e%2e/b.pdf",
      "/tmp/a/%2f/b.pdf",
      "/tmp/a/%5c/b.pdf",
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

  it("classifies executable files and OS bundle extensions safely (case-insensitive)", () => {
    for (const dangerous of [
      "/Users/enzo/Downloads/setup.exe",
      "C:\\temp\\run.BAT",
      "/tmp/script.sh",
      "/Applications/Demo.app",
      "/Applications/Demo.APP/",
      "/Library/PreferencePanes/Tool.prefPane",
      "/Library/Bundles/Plugin.bundle",
      "/tmp/run.workflow",
      "/tmp/run.action",
      "/tmp/install.pkg",
      "/tmp/image.dmg",
      "/tmp/run.command",
      "/tmp/app.jar",
      "/tmp/app.hta",
      "/tmp/app.msc",
      "/tmp/app.cpl",
      "/tmp/app.AppImage",
      "/tmp/installer.run",
      "C:\\Users\\enzo\\shortcut.lnk",
      "C:\\Users\\enzo\\script.ps1",
      "C:\\Users\\enzo\\script.vbs",
      "C:\\Users\\enzo\\setup.msi",
      "C:\\Users\\enzo\\save.scr",
      "C:\\Users\\enzo\\old.pif",
      "C:\\Users\\enzo\\keys.reg",
      "C:\\Users\\enzo\\job.wsf",
      "C:\\Users\\enzo\\job.wsh",
      "C:\\Users\\enzo\\run.com",
    ]) {
      expect(isExecutableLocalPath(dangerous), dangerous).toBe(true);
    }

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

  it("P1-5: fails closed on URI schemes in isSafeLocalRevealPath and isSafeLocalOpenDefaultPath", () => {
    for (const scheme of [
      "javascript:alert(1)",
      "  javascript:alert(1)",
      "file:///etc/passwd",
      "https://evil.example/file.pdf",
      "http://127.0.0.1/a.txt",
      "data:text/html,<script>alert(1)</script>",
      "   ",
    ]) {
      expect(isSafeLocalRevealPath(scheme), scheme).toBe(false);
      expect(isSafeLocalOpenDefaultPath(scheme), scheme).toBe(false);
    }
    expect(isSafeLocalRevealPath("/Users/enzo/work/logs")).toBe(true);
    expect(isSafeLocalRevealPath("/ws/space.txt ")).toBe(true);
    expect(isSafeLocalOpenDefaultPath("/ws/space.txt ")).toBe(false);
    expect(isSafeLocalRevealPath("C:\\Users\\enzo\\logs")).toBe(true);
    expect(isSafeLocalOpenDefaultPath("/Users/enzo/docs/report.pdf")).toBe(true);
  });
});
