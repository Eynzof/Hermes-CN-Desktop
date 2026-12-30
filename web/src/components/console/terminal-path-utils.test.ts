// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { formatShortKernelPath } from "@/stores/terminal";
import {
  escapeShellPath,
  formatDroppedPathsForTerminal,
  formatKernelBinDisplay,
} from "./terminal-path-utils";

describe("terminal-path-utils (V2.1)", () => {
  it("escapes POSIX and Windows paths with spaces, quotes, and CJK characters", () => {
    expect(escapeShellPath("/Users/enzo/demo.yaml", "macos")).toBe("/Users/enzo/demo.yaml");
    expect(escapeShellPath("/Users/enzo/My Docs/配置.yaml", "macos")).toBe(
      "'/Users/enzo/My Docs/配置.yaml'",
    );
    expect(escapeShellPath("/tmp/it's here.txt", "linux")).toBe("'/tmp/it'\\''s here.txt'");
    expect(escapeShellPath("C:\\Users\\enzo\\my config.yaml", "windows")).toBe(
      '"C:\\Users\\enzo\\my config.yaml"',
    );
    expect(formatDroppedPathsForTerminal(["/a/b.txt", "/a/my file.yaml"], "macos")).toBe(
      "/a/b.txt '/a/my file.yaml' ",
    );
  });

  it("formats compact kernel path labels and graceful hermesBin fallbacks", () => {
    expect(
      formatShortKernelPath(
        "/Users/enzo/Library/Application Support/cn.org.hermesagent.desktop/runtime/hermes-home",
      ),
    ).toBe("runtime/hermes-home");
    expect(formatShortKernelPath(null)).toBe("runtime/hermes-home");

    expect(formatKernelBinDisplay("/opt/runtime/venv/bin/hermes", "v1.1.0")).toBe(
      "/opt/runtime/venv/bin/hermes (v1.1.0)",
    );
    expect(formatKernelBinDisplay(null, "v1.1.0")).toBe("runtime/venv/bin/hermes (v1.1.0)");
    expect(formatKernelBinDisplay(null, null)).toBe("内置 hermes 已自动注入 PATH");
    expect(formatKernelBinDisplay(null, null, false)).toBe("未检测到内置 hermes 可执行文件");
    expect(formatKernelBinDisplay("/opt/runtime/venv/bin/hermes", "v1.1.0", false)).toBe(
      "未检测到内置 hermes 可执行文件",
    );
  });
});
