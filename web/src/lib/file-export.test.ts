// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileExportToast } from "@/components/app-shell/file-export-toast";
import {
  dismissFileExportNotice,
  emitFileExportError,
  emitFileExportSaved,
} from "./file-export";
import { downloadTraceJson } from "./trace-export";
import type { TraceSessionView } from "./trace-model";
import { exportSessionJson } from "./session-export";
import { saveGroupAttachment } from "./group-chat/attachments";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
  };
});

import { fetchJSON } from "@/lib/transport";

function makeMinimalTraceView(): TraceSessionView {
  return {
    sessionId: "sess/h307",
    systemSpan: null,
    turns: [],
    spans: [],
    spanById: {},
    roleCounts: { all: 0, context: 0, model: 0, tool: 0, subagent: 0 },
    hasSubagents: false,
    contextInventoryAvailable: false,
    kpi: {
      turnCount: 0,
      stepCount: 0,
      substepCount: 0,
      totalDurationMs: 0,
      timingEstimated: false,
    },
  };
}

describe("H307-6 desktop native file export via saveArtifactExport with browser fallback & toast", () => {
  beforeEach(() => {
    dismissFileExportNotice();
    vi.mocked(fetchJSON).mockReset();
  });

  afterEach(() => {
    cleanup();
    dismissFileExportNotice();
    delete window.hermesDesktop;
    delete window.__HERMES_RUNTIME__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("routes downloadTraceJson to window.hermesDesktop.saveArtifactExport and shows saved-path toast with reveal button", async () => {
    const saveArtifactExport = vi
      .fn()
      .mockResolvedValue("/Users/enzo/Downloads/hermes-trace-sess_h307.json");
    const revealInFileManager = vi.fn().mockResolvedValue(undefined);
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      hostPlatform: "macos",
    };
    window.hermesDesktop = {
      saveArtifactExport,
      revealInFileManager,
    } as unknown as Window["hermesDesktop"];
    const createObjectURL = vi.spyOn(URL, "createObjectURL");

    render(createElement(FileExportToast));

    const saved = await downloadTraceJson(makeMinimalTraceView());
    expect(saved).toBe("/Users/enzo/Downloads/hermes-trace-sess_h307.json");
    expect(saveArtifactExport).toHaveBeenCalledTimes(1);
    const [filename, base64] = saveArtifactExport.mock.calls[0] as [string, string];
    expect(filename).toBe("hermes-trace-sess_h307.json");
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    expect(JSON.parse(decoded)).toMatchObject({
      schema: "hermes.trace.v1",
      session: { id: "sess/h307" },
    });
    expect(createObjectURL).not.toHaveBeenCalled();

    const toast = await screen.findByTestId("file-export-toast");
    expect(toast.textContent).toContain("已保存至 /Users/enzo/Downloads/hermes-trace-sess_h307.json");
    const revealBtn = screen.getByTestId("file-export-reveal-btn");
    expect(revealBtn.textContent).toBe("在访达中显示");
    fireEvent.click(revealBtn);
    await waitFor(() => {
      expect(revealInFileManager).toHaveBeenCalledWith(
        "/Users/enzo/Downloads/hermes-trace-sess_h307.json",
      );
    });
  });

  it("stays silent on user cancel (null) and shows error toast when emitFileExportError is called", async () => {
    const saveArtifactExport = vi.fn().mockResolvedValue(null);
    window.hermesDesktop = { saveArtifactExport } as unknown as Window["hermesDesktop"];

    render(createElement(FileExportToast));
    const saved = await downloadTraceJson(makeMinimalTraceView());
    expect(saved).toBeNull();
    expect(screen.queryByTestId("file-export-toast")).toBeNull();

    emitFileExportError("写入失败：无目录权限");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("写入失败：无目录权限");
  });

  it("falls back to Blob object URL download in browser mode and displays browser download hint without reveal button", async () => {
    vi.useFakeTimers();
    try {
      delete window.hermesDesktop;
      const createObjectURL = vi.fn().mockReturnValue("blob:trace-fallback");
      const revokeObjectURL = vi.fn();
      vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

      render(createElement(FileExportToast));

      let saved: string | null = null;
      await act(async () => {
        saved = await downloadTraceJson(makeMinimalTraceView());
      });
      expect(saved).toBe("hermes-trace-sess_h307.json");
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      const toast = screen.getByTestId("file-export-toast");
      expect(toast.textContent).toContain(
        "已开始下载 hermes-trace-sess_h307.json（请到浏览器默认下载目录查看）",
      );
      expect(screen.queryByTestId("file-export-reveal-btn")).toBeNull();

      vi.advanceTimersByTime(1_000);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:trace-fallback");
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to saveArtifactExport in exportSessionJson when exportSessionJson bridge is unavailable", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({ id: "abc", messages: [] });
    const saveArtifactExport = vi.fn().mockResolvedValue("/tmp/session-abc.json");
    window.hermesDesktop = { saveArtifactExport } as unknown as Window["hermesDesktop"];

    const result = await exportSessionJson("abc");
    expect(result).toMatchObject({
      ok: true,
      canceled: false,
      path: "/tmp/session-abc.json",
      fileName: "session-abc.json",
    });
    expect(saveArtifactExport).toHaveBeenCalledTimes(1);

    saveArtifactExport.mockResolvedValueOnce(null);
    const canceled = await exportSessionJson("abc");
    expect(canceled).toMatchObject({ ok: false, canceled: true, fileName: "session-abc.json" });
  });

  it("falls back to saveArtifactExport in saveGroupAttachment when saveDownloadFile bridge is unavailable", async () => {
    const saveArtifactExport = vi.fn().mockResolvedValue("/tmp/demo.txt");
    window.hermesDesktop = { saveArtifactExport } as unknown as Window["hermesDesktop"];

    await expect(saveGroupAttachment("demo.txt", "YWJj")).resolves.toBe(true);
    expect(saveArtifactExport).toHaveBeenCalledWith("demo.txt", "YWJj");

    saveArtifactExport.mockResolvedValueOnce(null);
    await expect(saveGroupAttachment("demo.txt", "YWJj")).resolves.toBe(false);
  });

  it("H307-R2 P2-1: resets hovered state when dismissing while hovered so subsequent export toasts still auto-dismiss", () => {
    vi.useFakeTimers();
    try {
      render(createElement(FileExportToast));

      act(() => {
        emitFileExportSaved({
          mode: "desktop",
          fileName: "first.json",
          savedPath: "/tmp/first.json",
        });
      });
      const firstToast = screen.getByTestId("file-export-toast");
      fireEvent.mouseEnter(firstToast);
      fireEvent.click(screen.getByRole("button", { name: "关闭导出提示" }));
      expect(screen.queryByTestId("file-export-toast")).toBeNull();

      // Emit a second export toast (without firing mouseLeave on the unmounted first toast).
      act(() => {
        emitFileExportSaved({
          mode: "desktop",
          fileName: "second.json",
          savedPath: "/tmp/second.json",
        });
      });
      expect(screen.getByTestId("file-export-toast").textContent).toContain("/tmp/second.json");

      act(() => {
        vi.advanceTimersByTime(8_000);
      });
      expect(screen.queryByTestId("file-export-toast")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
