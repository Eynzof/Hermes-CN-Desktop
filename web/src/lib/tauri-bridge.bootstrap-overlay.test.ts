// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXPECTED_BACKEND_VERSION } from "./build-info";
import {
  installTauriBridge,
  resolveBootstrapOverlayTone,
  showBootstrapOverlay,
} from "./tauri-bridge";

const invoke = vi.hoisted(() => vi.fn());
let runtimeStatusHandler: ((event: { payload: { phase: string; message: string } }) => void) | null = null;

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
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
  document.documentElement.removeAttribute("data-theme");
  document.body.innerHTML = "";
});

describe("tauri-bridge bootstrap splash overlay", () => {
  it("renders a transparent white-line SVG pyramid with no white box or border on the default dark splash", () => {
    const overlay = showBootstrapOverlay("正在安装内置 hermes-agent-cn runtime...");
    try {
      const root = document.getElementById("hermes-bootstrap-overlay") as HTMLDivElement | null;
      expect(root).not.toBeNull();
      expect(root?.getAttribute("data-bootstrap-theme")).toBe("dark");
      expect(root?.style.background).toBe("rgb(17, 17, 17)");

      expect(root?.querySelector("img")).toBeNull();

      const svg = document.getElementById("hermes-bootstrap-logo") as SVGSVGElement | null;
      expect(svg).not.toBeNull();
      expect(svg?.tagName.toLowerCase()).toBe("svg");
      expect(svg?.getAttribute("viewBox")).toBe("0 0 600 600");
      expect(svg?.getAttribute("fill")).toBe("none");
      expect(svg?.getAttribute("role")).toBe("img");
      expect(svg?.getAttribute("aria-label")).toBe("Hermes Agent Logo");
      expect(svg?.style.background).toBe("transparent");
      expect(svg?.style.border).toBe("");
      expect(svg?.style.color).toBe("rgb(255, 255, 255)");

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

  it("adapts to light splash background with transparent black-line SVG pyramid when light theme is active", () => {
    document.documentElement.setAttribute("data-theme", "light-modern");
    expect(resolveBootstrapOverlayTone()).toBe("light");

    const overlay = showBootstrapOverlay("正在唤醒 Hermes…");
    try {
      const root = document.getElementById("hermes-bootstrap-overlay") as HTMLDivElement | null;
      expect(root?.getAttribute("data-bootstrap-theme")).toBe("light");
      expect(root?.style.background).toBe("rgb(251, 250, 247)");

      const svg = document.getElementById("hermes-bootstrap-logo") as SVGSVGElement | null;
      expect(svg).not.toBeNull();
      expect(svg?.querySelector("rect")).toBeNull();
      expect(svg?.style.background).toBe("transparent");
      expect(svg?.style.color).toBe("rgb(17, 17, 17)");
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

  it("shows the transparent white-stroke pyramid during slow managed runtime installation in installTauriBridge", async () => {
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
    expect(svg?.style.color).toBe("rgb(255, 255, 255)");
    expect(svg?.style.background).toBe("transparent");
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
