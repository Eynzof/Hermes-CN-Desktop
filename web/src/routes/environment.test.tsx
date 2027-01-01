// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EnvironmentCheckResult } from "@hermes/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnvironmentSection } from "./environment";

const RUNTIME_ROOT = "/Users/enzo/Library/Application Support/cn.org.hermesagent.desktop/runtime";
const HERMES_HOME = "/Users/enzo/Library/Application Support/cn.org.hermesagent.desktop/profiles/default";
const KERNEL_EXEC_PATH = `${RUNTIME_ROOT}/versions/1.0.3-cn.28/darwin-arm64/bin/hermes-agent-core`;
const FFMPEG_PATH = "/opt/homebrew/Cellar/ffmpeg/7.1.1_2/bin/ffmpeg";
const CODEX_REC = "运行 npm install -g @openai/codex 后再试";

function makeResult(): EnvironmentCheckResult {
  return {
    generatedAtMs: new Date("2027-01-01T12:00:00Z").getTime(),
    platform: "macos",
    arch: "arm64",
    runtimeRoot: RUNTIME_ROOT,
    hermesHome: HERMES_HOME,
    currentProfile: "default",
    items: [
      {
        id: "runtime-executable",
        category: "runtime",
        label: "内核程序",
        status: "ok",
        required: true,
        summary: "已找到内核程序",
        version: "1.0.3-cn.28 / cn.28",
        path: KERNEL_EXEC_PATH,
        details: "sha256 verified",
      },
      {
        id: "ffmpeg",
        category: "tools",
        label: "ffmpeg",
        status: "ok",
        required: false,
        summary: "ffmpeg 可用，音视频处理能力可用",
        version: "7.1.1",
        path: FFMPEG_PATH,
      },
      {
        id: "codex",
        category: "tools",
        label: "Codex CLI",
        status: "warning",
        required: false,
        summary: "未检测到 Codex CLI",
        details: "PATH 中未找到 codex",
        recommendation: CODEX_REC,
      },
      {
        id: "dashboard-ws",
        category: "runtime",
        label: "实时连接",
        status: "error",
        required: true,
        summary: "实时连接失败",
        path: "ws://127.0.0.1:9120/api/ws",
        recommendation: "请确认内置内核已启动",
      },
      {
        id: "browser-check",
        category: "browser",
        label: "浏览器驱动",
        status: "unknown",
        required: false,
        summary: "尚未探测",
        path: "/Users/enzo/Library/Caches/ms-playwright/chromium-1259/chrome",
      },
    ],
  };
}

function renderSection() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <EnvironmentSection showHeading={false} />
    </QueryClientProvider>,
  );
}

describe("EnvironmentSection compact collapsible rows", () => {
  beforeEach(() => {
    const openWorkspacePath = vi.fn().mockResolvedValue({ ok: true });
    (window as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__ = {
      platform: "tauri",
      backendReady: true,
    };
    (window as { hermesDesktop?: unknown }).hermesDesktop = {
      environmentCheck: vi.fn().mockResolvedValue(makeResult()),
      openWorkspacePath,
    };
  });

  afterEach(() => {
    cleanup();
    delete (window as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    delete (window as { hermesDesktop?: unknown }).hermesDesktop;
    vi.clearAllMocks();
  });

  it("collapses ok/unknown rows and overview paths by default while auto-expanding error/warning rows", async () => {
    const { container } = renderSection();
    await waitFor(() => expect(screen.getByText("环境概览")).toBeTruthy());

    // Zero nested buttons inside buttons.
    expect(container.querySelectorAll("button button").length).toBe(0);

    // Overview long paths start collapsed.
    expect(screen.queryByText(RUNTIME_ROOT)).toBeNull();
    expect(screen.queryByText(HERMES_HOME)).toBeNull();

    // ok and unknown long paths start collapsed.
    expect(screen.queryByText(KERNEL_EXEC_PATH)).toBeNull();
    expect(screen.queryByText(FFMPEG_PATH)).toBeNull();
    expect(screen.queryByText("/Users/enzo/Library/Caches/ms-playwright/chromium-1259/chrome")).toBeNull();

    // warning and error details are auto-expanded.
    expect(screen.getByText(CODEX_REC)).toBeTruthy();
    expect(screen.getByText("ws://127.0.0.1:9120/api/ws")).toBeTruthy();
    expect(screen.getByText("请确认内置内核已启动")).toBeTruthy();
  });

  it("toggles an ok row open and closed on click without nesting buttons", async () => {
    renderSection();
    await waitFor(() => expect(screen.getByText("内核程序")).toBeTruthy());

    const rowToggle = screen.getByRole("button", { name: /^内核程序/ });
    expect(rowToggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(rowToggle);
    expect(rowToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(KERNEL_EXEC_PATH)).toBeTruthy();
    expect(screen.getByText("sha256 verified")).toBeTruthy();

    fireEvent.click(rowToggle);
    expect(rowToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(KERNEL_EXEC_PATH)).toBeNull();
  });

  it("calls openWorkspacePath from quick inline button without toggling row collapse", async () => {
    renderSection();
    await waitFor(() => expect(screen.getByText("ffmpeg")).toBeTruthy());

    const ffmpegToggle = screen.getByRole("button", { name: /^ffmpeg/ });
    const openBtn = screen.getByRole("button", { name: "打开ffmpeg路径" });
    expect(ffmpegToggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(openBtn);
    await waitFor(() => {
      expect(window.hermesDesktop!.openWorkspacePath).toHaveBeenCalledWith({ path: FFMPEG_PATH });
    });
    expect(ffmpegToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(FFMPEG_PATH)).toBeNull();
  });

  it("collapses and expands overview directory paths and supports expand-all / collapse-all", async () => {
    renderSection();
    await waitFor(() => expect(screen.getByText("环境概览")).toBeTruthy());

    const pathsToggle = screen.getByRole("button", { name: /目录路径 · 点击展开/ });
    expect(pathsToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(pathsToggle);
    expect(pathsToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(RUNTIME_ROOT)).toBeTruthy();
    expect(screen.getByText(HERMES_HOME)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "打开内核安装目录" }));
    await waitFor(() => {
      expect(window.hermesDesktop!.openWorkspacePath).toHaveBeenCalledWith({ path: RUNTIME_ROOT });
    });

    // Expand all -> every expandable row & overview paths expanded.
    const toggleAllBtn = screen.getByRole("button", { name: "展开全部详情" });
    fireEvent.click(toggleAllBtn);
    expect(screen.getByRole("button", { name: "收起全部详情" })).toBeTruthy();
    expect(screen.getByText(KERNEL_EXEC_PATH)).toBeTruthy();
    expect(screen.getByText(FFMPEG_PATH)).toBeTruthy();
    expect(screen.getByText(RUNTIME_ROOT)).toBeTruthy();

    // Collapse all -> everything including warning/error & overview paths collapses.
    fireEvent.click(screen.getByRole("button", { name: "收起全部详情" }));
    expect(screen.getByRole("button", { name: "展开全部详情" })).toBeTruthy();
    expect(screen.queryByText(KERNEL_EXEC_PATH)).toBeNull();
    expect(screen.queryByText(CODEX_REC)).toBeNull();
    expect(screen.queryByText(RUNTIME_ROOT)).toBeNull();
  });

  it("keeps desktop-only fallback message when bridge is missing", () => {
    delete (window as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    delete (window as { hermesDesktop?: unknown }).hermesDesktop;
    renderSection();
    expect(screen.getByText("环境检查只能在桌面端使用。")).toBeTruthy();
    expect((screen.getByRole("button", { name: "重新检查" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "展开全部详情" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("avoids duplicating short version already present in summary", async () => {
    renderSection();
    await waitFor(() => expect(screen.getByText("内核程序")).toBeTruthy());
    // "1.0.3-cn.28 / cn.28" is NOT in "已找到内核程序", so it appears inline.
    expect(screen.getByText("1.0.3-cn.28 / cn.28")).toBeTruthy();
    // "7.1.1" is NOT in "ffmpeg 可用，音视频处理能力可用", so it appears inline.
    expect(screen.getByText("7.1.1")).toBeTruthy();
  });
});
