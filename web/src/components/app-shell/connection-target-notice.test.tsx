// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetCoreLanguageReconcileForTests } from "@/lib/core-language-reconcile";
import { ConnectionTargetNotice } from "./connection-target-notice";

const mockFetchJSON = vi.fn();
const mockPutJSON = vi.fn();
const mockNavigate = vi.fn();

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => mockFetchJSON(...args),
  putJSON: (...args: unknown[]) => mockPutJSON(...args),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

describe("ConnectionTargetNotice + ExternalCoreLanguageBanner (H366)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;
  const originalDesktop = window.hermesDesktop;

  beforeEach(() => {
    mockFetchJSON.mockReset();
    mockPutJSON.mockReset();
    mockNavigate.mockReset();
    __resetCoreLanguageReconcileForTests();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    window.localStorage.clear();
    __resetCoreLanguageReconcileForTests();
  });

  function renderNotice() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConnectionTargetNotice />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("renders unified neutral top strip with stacked ExternalCoreLanguageBanner using shared-ui primary/outline buttons (zero danger tone)", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:29633",
      dashboardApiBaseUrl: "http://127.0.0.1:29633",
      connectionMode: "local",
      nativeGateway: true,
      backendReady: true,
      currentProfile: "default",
    };
    window.hermesDesktop = undefined;
    mockFetchJSON.mockResolvedValueOnce({ display: { language: "en" } });

    renderNotice();

    const connNotice = screen.getByTestId("connection-target-notice");
    expect(connNotice.getAttribute("data-tone")).toBe("normal");
    expect(connNotice.textContent).toContain("本机其他 Hermes");
    expect(connNotice.textContent).toContain("http://127.0.0.1:29633");

    const langBanner = await screen.findByTestId("external-core-language-banner");
    expect(langBanner.getAttribute("data-tone")).toBe("normal");

    const switchBtn = screen.getByRole("button", { name: "切换为中文" });
    expect(switchBtn.getAttribute("data-variant")).toBe("solid");
    expect(switchBtn.getAttribute("data-tone")).toBe("accent");
    expect(switchBtn.getAttribute("data-size")).toBe("sm");

    const keepBtn = screen.getByRole("button", { name: "保持当前语言" });
    expect(keepBtn.getAttribute("data-variant")).toBe("outline");
    expect(keepBtn.getAttribute("data-tone")).toBe("neutral");
    expect(keepBtn.getAttribute("data-size")).toBe("sm");
  });

  it("uses danger tone ONLY when the external connection health probe fails", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:29633",
      dashboardApiBaseUrl: "http://127.0.0.1:29633",
      connectionMode: "local",
      nativeGateway: true,
      backendReady: false,
      currentProfile: "default",
    };
    window.hermesDesktop = {
      getConnectionConfig: vi.fn().mockResolvedValue({ mode: "local", localUrl: "http://127.0.0.1:29633" }),
      testConnectionConfig: vi.fn().mockResolvedValue({
        ok: false,
        stage: "dashboard",
        message: "无法连接到 http://127.0.0.1:29633",
      }),
    } as unknown as typeof window.hermesDesktop;

    renderNotice();

    const checkBtn = await screen.findByRole("button", { name: "检查连接设置" });
    expect(screen.getByTestId("connection-target-notice").getAttribute("data-tone")).toBe("error");
    expect(checkBtn.getAttribute("data-variant")).toBe("outline");
    expect(checkBtn.getAttribute("data-tone")).toBe("danger");
    expect(checkBtn.getAttribute("data-size")).toBe("sm");

    fireEvent.click(checkBtn);
    expect(mockNavigate).toHaveBeenCalledWith("/connection");
  });

  it("enforces crisp 12px UI typography, mono URL pill isolation, and zero hardcoded danger button styles in CSS", () => {
    const css = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "connection-target-notice.module.css"),
      "utf8",
    );
    expect(css).not.toMatch(/font-size:\s*(9|10)px/);
    expect(css).not.toMatch(/\.actions\s+button/);
    expect(css).not.toContain("--h-danger");
    expect(css).not.toMatch(/\.heading\s+span\s*\{[^}]*--h-font-mono/s);
    expect(css).toContain("min-height: 40px;");
    expect(css).toContain("var(--h-line-soft)");
    const codePillTextRule = css.match(/\.codePillText\s*\{[^}]*\}/)?.[0] ?? "";
    // Preserve descenders (g/p/q/y/j) and CJK glyphs inside overflow: hidden URL pill
    expect(codePillTextRule).toContain("line-height: 16px");
    expect(codePillTextRule).not.toMatch(/line-height:\s*(?:1(?:\.0+)?|100%)\s*(?:;|$)/);
  });
});
