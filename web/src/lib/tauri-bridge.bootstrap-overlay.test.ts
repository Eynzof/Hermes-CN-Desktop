// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onFirstScreen } from "./first-paint";
import {
  clearPeColdStartContext,
  FORCE_PE_SESSION_KEY,
  getPeColdStartContext,
} from "./pe-rescue-bridge";
import { stageProgress } from "./tauri-bridge-parts/startup-progress";
import { EXPECTED_BACKEND_VERSION } from "./build-info";
import {
  installTauriBridge,
  resolveBootstrapOverlayTone,
  showBootstrapOverlay,
} from "./tauri-bridge";

const invoke = vi.hoisted(() => vi.fn());
const tauriClipboardWriteText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
let runtimeStatusHandler: ((event: { payload: { phase: string; message: string } }) => void) | null = null;

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (text: string) => tauriClipboardWriteText(text),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (eventName: string, handler: typeof runtimeStatusHandler) => {
    if (eventName === "runtime-status") {
      runtimeStatusHandler = handler;
    }
    return () => {};
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  runtimeStatusHandler = null;
  invoke.mockReset();
  tauriClipboardWriteText.mockReset().mockResolvedValue(undefined);
  clearPeColdStartContext();
  window.sessionStorage.clear();
  delete window.__TAURI_INTERNALS__;
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-classic-no-motion");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("tauri-bridge bootstrap splash overlay", () => {
  it("renders a token-colored SVG pyramid without an opaque box or inline palette", () => {
    const overlay = showBootstrapOverlay("正在安装内置 hermes-agent-cn runtime...");
    try {
      const root = document.getElementById("hermes-bootstrap-overlay") as HTMLDivElement | null;
      expect(root).not.toBeNull();
      expect(root?.getAttribute("data-bootstrap-theme")).toBe("dark");
      expect(root?.style.background).toBe("");

      expect(root?.querySelector("img")).toBeNull();

      const svg = document.getElementById("hermes-bootstrap-logo") as SVGSVGElement | null;
      expect(svg).not.toBeNull();
      expect(svg?.tagName.toLowerCase()).toBe("svg");
      expect(svg?.getAttribute("viewBox")).toBe("0 0 600 600");
      expect(svg?.getAttribute("fill")).toBe("none");
      expect(svg?.getAttribute("role")).toBe("img");
      expect(svg?.getAttribute("aria-label")).toBe("Hermes Agent Logo");
      expect(svg?.style.background).toBe("");
      expect(svg?.style.border).toBe("");
      expect(svg?.style.color).toBe("");

      // Transparent background: no solid white rect anywhere inside the splash SVG.
      expect(svg?.querySelector("rect")).toBeNull();
      expect(svg?.querySelector("g[stroke='currentColor']")).not.toBeNull();
      expect(svg?.querySelectorAll("polyline")).toHaveLength(11);
      expect(svg?.querySelector("polygon")?.getAttribute("points")).toBe("24,408 300,24 576,408");
      expect(svg?.querySelector("line")?.getAttribute("x1")).toBe("300");

      const msg = document.getElementById("hermes-bootstrap-message");
      expect(msg?.textContent).toBe("正在安装内置 hermes-agent-cn runtime...");
    } finally {
      overlay.dismiss();
    }
    expect(document.getElementById("hermes-bootstrap-overlay")).toBeNull();
  });

  it("uses currentColor on the light splash", () => {
    document.documentElement.setAttribute("data-theme", "light-modern");
    expect(resolveBootstrapOverlayTone()).toBe("light");

    const overlay = showBootstrapOverlay("正在唤醒 Hermes…");
    try {
      const root = document.getElementById("hermes-bootstrap-overlay") as HTMLDivElement | null;
      expect(root?.getAttribute("data-bootstrap-theme")).toBe("light");
      expect(root?.style.background).toBe("");

      const svg = document.getElementById("hermes-bootstrap-logo") as SVGSVGElement | null;
      expect(svg).not.toBeNull();
      expect(svg?.querySelector("rect")).toBeNull();
      expect(svg?.style.background).toBe("");
      expect(svg?.style.color).toBe("");
      expect(svg?.querySelector("g[stroke='currentColor']")).not.toBeNull();
    } finally {
      overlay.dismiss();
    }
  });

  it("resolves dark tone for all dark themes and unset data-theme", () => {
    expect(resolveBootstrapOverlayTone()).toBe("dark");
    for (const theme of ["dark", "dark-modern", "dracula", "catppuccin-mocha"]) {
      document.documentElement.setAttribute("data-theme", theme);
      expect(resolveBootstrapOverlayTone()).toBe("dark");
    }
    document.documentElement.setAttribute("data-theme", "light");
    expect(resolveBootstrapOverlayTone()).toBe("light");
    expect(resolveBootstrapOverlayTone("dark")).toBe("dark");
    expect(resolveBootstrapOverlayTone("light")).toBe("light");
  });

  it("accepts legacy runtime events during a slow managed install", async () => {
    vi.useFakeTimers();
    let ready = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "get_runtime_config") {
        if (!ready) {
          return { apiBaseUrl: "", connectionMode: "managed", backendReady: false };
        }
        return {
          apiBaseUrl: "http://127.0.0.1:9120",
          gatewayUrl: "ws://127.0.0.1:9120/api/ws",
          sessionToken: "token",
          currentProfile: "default",
          connectionMode: "managed",
          backendReady: true,
        };
      }
      if (command === "runtime_info") {
        return {};
      }
      if (command === "api_request") {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" }),
        };
      }
      return {};
    });

    const pending = installTauriBridge();
    await vi.advanceTimersByTimeAsync(1250);

    runtimeStatusHandler?.({
      payload: {
        phase: "installing",
        message: "正在安装内置 hermes-agent-cn runtime...",
      },
    });

    const overlay = document.getElementById("hermes-bootstrap-overlay");
    const svg = document.getElementById("hermes-bootstrap-logo") as SVGSVGElement | null;
    expect(overlay).not.toBeNull();
    expect(overlay?.querySelector("img")).toBeNull();
    expect(svg?.querySelector("rect")).toBeNull();
    expect(svg?.style.color).toBe("");
    expect(svg?.style.background).toBe("");
    expect(document.getElementById("hermes-bootstrap-message")?.textContent).toBe(
      "正在安装内置 hermes-agent-cn runtime...",
    );

    ready = true;
    runtimeStatusHandler?.({ payload: { phase: "ready", message: "ready" } });
    await vi.advanceTimersByTimeAsync(100);
    await pending;

    expect(document.getElementById("hermes-bootstrap-overlay")).toBeNull();
  });
});

it("skips the live feedback bridge on cold demo startup", async () => {
  window.history.replaceState(null, "", "/?demo=1");
  const overlay = showBootstrapOverlay("starting");
  try {
    overlay.update("error", "startup failed");
    await vi.dynamicImportSettled();
    expect(invoke).not.toHaveBeenCalledWith("feedback_get_config");
  } finally {
    overlay.dismiss();
    window.history.replaceState(null, "", "/");
  }
});

it("submits only reviewed data before React mounts and retains the anonymous receipt", async () => {
  const { screen, fireEvent } = await import("@testing-library/dom");
  const { receipts } = await import("./feedback");
  const baseUrl = "https://example.org/api/feedback";
  invoke.mockImplementation(async (command: string) => {
    if (command === "feedback_get_config") return { enabled: true, baseUrl };
    if (command === "prepare_feedback_preview") return {
      previewId: "review", summaryJson: '{"state":"redacted"}',
      files: [{ id: "panic", name: "desktop-panic.log", sizeBytes: 123, defaultSelected: true }],
    };
    if (command === "submit_feedback") return {
      ok: true, ticketId: "FB-20261230-2ABC", ticketToken: "fbt_" + "a".repeat(64), bundleUploaded: false,
    };
    throw new Error(command);
  });
  const overlay = showBootstrapOverlay("starting");
  overlay.update("error", "raw private failure");
  (await screen.findByText("在线上报启动问题")).click();
  await screen.findByText('{"state":"redacted"}');
  expect(invoke).not.toHaveBeenCalledWith("submit_feedback", expect.anything());
  fireEvent.input(screen.getByLabelText("启动问题描述"), { target: { value: "应用一直无法启动，请帮忙检查。" } });
  screen.getByLabelText("附加脱敏诊断包").click();
  screen.getByText("提交启动反馈").click();
  await screen.findByText(/反馈已收到 FB-/);
  const sent = invoke.mock.calls.find(([name]) => name === "submit_feedback")?.[1].input;
  expect(sent).toMatchObject({ previewId: "review", category: "startup_failure", includeBundle: false, selectedFiles: [] });
  expect(JSON.stringify(sent)).not.toContain("private");
  expect(receipts(baseUrl)[0].ticketId).toBe("FB-20261230-2ABC");
  overlay.dismiss();
  localStorage.clear();
});

describe("cold-start progress", () => {
  const barValue = () => Number(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"));

  it("never reaches the following milestone on a timer, even across suspension", () => {
    const sequence = ["checking-env", "preparing-runtime", "installing", "starting-dashboard", "waiting-gateway", "ready", "workspace", "complete"] as const;
    for (const [index, stage] of sequence.slice(0, -1).entries()) {
      const values = [0, 250, 8000, 600000, Number.MAX_SAFE_INTEGER].map((ms) => stageProgress(stage, ms));
      expect(values).toEqual([...values].sort((a, b) => a - b));
      expect(values.at(-1)).toBeLessThan(stageProgress(sequence[index + 1], 0));
    }
    expect(stageProgress("complete", 0)).toBe(100);
  });

  it("catches up from a late snapshot and ignores stale events without requesting diagnostics", async () => {
    vi.useFakeTimers();
    const startup = { phase: "waiting-gateway", message: "等待本地服务", elapsedMs: 9200, stageElapsedMs: 4000 };
    invoke.mockResolvedValue({ apiBaseUrl: "", backendReady: false, startup });
    const overlay = showBootstrapOverlay();
    const pending = installTauriBridge(overlay);
    await vi.advanceTimersByTimeAsync(30);
    const initial = barValue();
    expect(initial).toBe(stageProgress("waiting-gateway", 4000));
    expect(document.body.textContent).toContain("已用 9 秒");
    runtimeStatusHandler?.({ payload: { phase: "installing", message: "stale" } });
    await vi.advanceTimersByTimeAsync(2100);
    expect(barValue()).toBeGreaterThanOrEqual(initial);
    expect(document.body.textContent).not.toContain("stale");
    expect(invoke.mock.calls.every(([command]) => command !== "runtime_info")).toBe(true);

    invoke.mockResolvedValue({ apiBaseUrl: "", backendReady: false, managedRuntimeDesiredState: "stopped" });
    runtimeStatusHandler?.({ payload: { phase: "ready-offline", message: "内核已停止" } });
    await pending;
    expect(window.__HERMES_RUNTIME__?.backendRecoveryReason).toBe("managed-runtime-offline");
    expect(barValue()).toBeLessThan(100);
    overlay.dismiss();
  });

  it("only shows the elapsed hint during a slow start and freezes failures until reload", async () => {
    vi.useFakeTimers();
    const overlay = showBootstrapOverlay();
    overlay.update("installing");
    await vi.advanceTimersByTimeAsync(7999);
    expect(document.body.textContent).not.toContain("已用");
    await vi.advanceTimersByTimeAsync(1);
    expect(document.body.textContent).toContain("已用 8 秒 · 首次安装");
    overlay.update("error", "内核安装失败");
    overlay.update("ready", "late");
    overlay.complete();
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("界面暂时没能加载出来");
    expect(alert.textContent).toContain("你的聊天记录、记忆和设置都没有丢失");
    expect(alert.textContent).not.toContain("late");
    expect(alert.querySelector("[role=progressbar]")?.hasAttribute("hidden")).toBe(true);
    // Technical stack stays collapsed by default until the user expands it.
    const foldBody = document.getElementById("hermes-bootstrap-error-fold-body");
    expect(foldBody?.hidden).toBe(true);
    expect(document.getElementById("hermes-bootstrap-error-text")?.textContent).toBe("内核安装失败");
    for (const action of ["进入修复工具", "复制排查说明给 AI", "重新打开", "导出诊断文件", "查看错误详情"]) {
      expect(alert.textContent).toContain(action);
    }
    overlay.dismiss();
    const retry = showBootstrapOverlay();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(barValue()).toBe(stageProgress("checking-env", 0));
    retry.dismiss();
  });

  it("hands off a cold-start failure straight to PE mode without setting frontendError or trapping the overlay", async () => {
    const overlay = showBootstrapOverlay();
    invoke.mockResolvedValue({
      apiBaseUrl: "",
      currentProfile: "default",
      connectionMode: "managed",
      backendReady: false,
      guideState: "pending",
      startup: { phase: "error", message: "数据目录不可写" },
    });
    await expect(installTauriBridge(overlay)).resolves.toBeUndefined();
    expect(window.__HERMES_RUNTIME__).toMatchObject({
      backendReady: false,
      backendRecoveryReason: "managed-backend-unreachable",
      backendRecoveryDetail: "数据目录不可写",
      guideState: "deferred",
    });
    expect(getPeColdStartContext()).toMatchObject({
      summary: "数据目录不可写",
    });
    expect(getPeColdStartContext()?.frontendError).toBeUndefined();
    // Overlay stays ready for React first-screen dismissal, not locked in error alert.
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(runtimeStatusHandler).toBeNull();
    overlay.dismiss();
  });

  it("enters PE mode directly when hermes-force-pe flag is set in sessionStorage even if guideState is pending", async () => {
    window.sessionStorage.setItem(FORCE_PE_SESSION_KEY, "1");
    invoke.mockResolvedValueOnce({
      apiBaseUrl: "",
      currentProfile: "default",
      connectionMode: "managed",
      backendReady: false,
      guideState: "pending",
    });
    const overlay = showBootstrapOverlay();
    await expect(installTauriBridge(overlay)).resolves.toBeUndefined();
    expect(window.__HERMES_RUNTIME__).toMatchObject({
      backendReady: false,
      backendRecoveryReason: "managed-backend-unreachable",
      guideState: "deferred",
    });
    expect(getPeColdStartContext()?.forced).toBe(true);
    expect(getPeColdStartContext()?.frontendError).toBeUndefined();
    expect(window.sessionStorage.getItem(FORCE_PE_SESSION_KEY)).toBeNull();
    overlay.dismiss();
  });

  it("allows copying redacted_share AI rescue prompt directly from the bare-DOM fallback overlay", async () => {
    const { screen, fireEvent } = await import("@testing-library/dom");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    invoke.mockImplementation(async (command: string) => {
      if (command === "build_external_ai_rescue_prompt") {
        return {
          mode: "redacted_share",
          prompt: "# 兜底全脱敏排查说明",
          charCount: 11,
          pathsPreserved: false,
          logLinesIncluded: 3,
          configHasError: false,
        };
      }
      if (command === "feedback_get_config") return { enabled: false, baseUrl: "" };
      throw new Error(command);
    });

    const overlay = showBootstrapOverlay("starting");
    overlay.update("error", "ChunkLoadError: main bundle missing");
    fireEvent.click(screen.getByRole("button", { name: "复制排查说明给 AI" }));
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("build_external_ai_rescue_prompt", {
        input: { mode: "redacted_share", frontendError: "ChunkLoadError: main bundle missing" },
      });
    });
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("# 兜底全脱敏排查说明"));
    overlay.dismiss();
  });

  it("never copies unredacted raw error text to clipboard when build_external_ai_rescue_prompt fails (P0-1)", async () => {
    const { screen, fireEvent } = await import("@testing-library/dom");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });
    invoke.mockImplementation(async (command: string) => {
      if (command === "build_external_ai_rescue_prompt") {
        throw new Error("ipc unavailable");
      }
      if (command === "feedback_get_config") return { enabled: false, baseUrl: "" };
      throw new Error(command);
    });

    const overlay = showBootstrapOverlay("starting");
    overlay.update("error", "Error at /Users/secret-owner/token=sk-123456");
    fireEvent.click(screen.getByRole("button", { name: "复制排查说明给 AI" }));

    await screen.findByText(/未能生成排查说明，请导出脱敏诊断文件或展开下方技术详情查看/);
    expect(writeText).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
    overlay.dismiss();
  });

  it("falls back to hidden textarea execCommand copy when navigator.clipboard is unavailable (P2-4)", async () => {
    const { screen, fireEvent } = await import("@testing-library/dom");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error("NotAllowedError"); }) },
    });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });
    invoke.mockImplementation(async (command: string) => {
      if (command === "build_external_ai_rescue_prompt") {
        return {
          mode: "redacted_share",
          prompt: "# 兜底降级复制成功",
          charCount: 10,
          pathsPreserved: false,
          logLinesIncluded: 1,
          configHasError: false,
        };
      }
      if (command === "feedback_get_config") return { enabled: false, baseUrl: "" };
      throw new Error(command);
    });

    const overlay = showBootstrapOverlay("starting");
    overlay.update("error", "ChunkLoadError");
    fireEvent.click(screen.getByRole("button", { name: "复制排查说明给 AI" }));

    await screen.findByText(/已复制排查说明/);
    expect(execCommand).toHaveBeenCalledWith("copy");
    overlay.dismiss();
  });

  it.each(["classic", "system"])("honors %s reduced motion and hands off only after Suspense resolves", async (mode) => {
    vi.useFakeTimers();
    if (mode === "classic") document.documentElement.dataset.classicNoMotion = "true";
    else vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const overlay = showBootstrapOverlay();
    overlay.update("ready");
    await vi.advanceTimersByTimeAsync(12000);
    expect(barValue()).toBe(stageProgress("ready", 0));
    overlay.update("workspace");
    const root = document.createElement("div");
    root.innerHTML = '<div data-hermes-platform="tauri"><div data-route-loading="true"></div></div>';
    document.body.append(root);
    onFirstScreen(root, overlay.complete);
    expect(barValue()).toBeLessThan(100);
    root.firstElementChild!.replaceChildren(document.createElement("main"));
    await Promise.resolve();
    expect(document.getElementById("hermes-bootstrap-overlay")).toBeNull();
  });

  it("P1-01: hides error detail area during normal cold start and declares explicit [hidden] { display: none } in CSS", () => {
    const cssPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "./tauri-bridge-parts/bootstrap-overlay.module.css",
    );
    const css = fs.readFileSync(cssPath, "utf8");
    for (const selector of [
      ".detail[hidden]",
      ".foldBody[hidden]",
      ".exportStatus[hidden]",
      ".step[hidden]",
      ".track[hidden]",
      ".percentage[hidden]",
      ".hint[hidden]",
    ]) {
      expect(css).toContain(selector);
    }
    expect(css).toMatch(/\.detail\[hidden\][\s\S]*?display:\s*none;/);

    const overlay = showBootstrapOverlay("正在检查环境…");
    try {
      const detail = document.getElementById("hermes-bootstrap-error-detail") as HTMLElement | null;
      const foldBody = document.getElementById("hermes-bootstrap-error-fold-body") as HTMLElement | null;
      const exportStatus = detail?.querySelector('[role="status"]') as HTMLElement | null;
      expect(detail?.hidden).toBe(true);
      expect(foldBody?.hidden).toBe(true);
      expect(exportStatus?.hidden).toBe(true);

      overlay.update("error", "模拟启动失败");
      expect(detail?.hidden).toBe(false);
      expect(foldBody?.hidden).toBe(true);
    } finally {
      overlay.dismiss();
    }
  });

  it("P2-02: prefers @tauri-apps/plugin-clipboard-manager in Tauri runtime without touching navigator.clipboard.writeText", async () => {
    const { screen, fireEvent } = await import("@testing-library/dom");
    window.__TAURI_INTERNALS__ = {};
    const webWriteText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webWriteText },
    });
    invoke.mockImplementation(async (command: string) => {
      if (command === "build_external_ai_rescue_prompt") {
        return {
          mode: "redacted_share",
          prompt: "# Tauri 原生剪贴板排查说明",
          charCount: 15,
          pathsPreserved: false,
          logLinesIncluded: 2,
          configHasError: false,
        };
      }
      if (command === "feedback_get_config") return { enabled: false, baseUrl: "" };
      throw new Error(command);
    });

    const overlay = showBootstrapOverlay("starting");
    try {
      overlay.update("error", "ChunkLoadError");
      fireEvent.click(screen.getByRole("button", { name: "复制排查说明给 AI" }));
      await vi.waitFor(() => {
        expect(tauriClipboardWriteText).toHaveBeenCalledWith("# Tauri 原生剪贴板排查说明");
      });
      expect(webWriteText).not.toHaveBeenCalled();
    } finally {
      overlay.dismiss();
    }
  });
});
