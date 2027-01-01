// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetCoreLanguageReconcileForTests } from "@/lib/core-language-reconcile";
import { ExternalCoreLanguageBanner } from "./core-language-reconciler";

const mockFetchJSON = vi.fn();
const mockPutJSON = vi.fn();

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => mockFetchJSON(...args),
  putJSON: (...args: unknown[]) => mockPutJSON(...args),
}));

describe("ExternalCoreLanguageBanner", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;

  beforeEach(() => {
    mockFetchJSON.mockReset();
    mockPutJSON.mockReset();
    __resetCoreLanguageReconcileForTests();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.localStorage.clear();
    __resetCoreLanguageReconcileForTests();
  });

  function renderBanner() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    return render(<ExternalCoreLanguageBanner />, { wrapper: Wrapper });
  }

  it("prompts once for attached external Core with unset language and switches to zh on click", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:8642",
      connectionMode: "local",
      nativeGateway: true,
      backendReady: true,
      currentProfile: "default",
    };
    mockFetchJSON.mockResolvedValueOnce({});
    mockPutJSON.mockResolvedValueOnce({ ok: true });

    renderBanner();
    expect(await screen.findByTestId("external-core-language-banner")).toBeTruthy();
    expect(mockPutJSON).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "切换为中文" }));
    await waitFor(() => {
      expect(mockPutJSON).toHaveBeenCalledWith(
        "/api/config?profile=default&preserve_language=true",
        { config: { display: { language: "zh" } } },
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId("external-core-language-banner")).toBeNull();
    });
  });

  it("dismisses permanently for that external Core when user keeps current language", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "https://remote.example.com",
      connectionMode: "remote",
      backendReady: true,
      currentProfile: "default",
    };
    mockFetchJSON.mockResolvedValueOnce({ display: { language: "en" } });

    const { unmount } = renderBanner();
    expect(await screen.findByTestId("external-core-language-banner")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保持当前语言" }));
    expect(screen.queryByTestId("external-core-language-banner")).toBeNull();
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Remounting on the same external Core never prompts again.
    unmount();
    renderBanner();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("external-core-language-banner")).toBeNull();
    expect(mockFetchJSON).toHaveBeenCalledTimes(1);
  });

  it("exposes a single non-nested role='alert' when switching language fails", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:8642",
      connectionMode: "local",
      nativeGateway: true,
      backendReady: true,
      currentProfile: "default",
    };
    mockFetchJSON.mockResolvedValueOnce({ display: { language: "en" } });
    mockPutJSON.mockRejectedValueOnce(new Error("permission denied"));

    renderBanner();
    const banner = await screen.findByTestId("external-core-language-banner");
    expect(banner.getAttribute("role")).toBe("status");

    fireEvent.click(screen.getByRole("button", { name: "切换为中文" }));
    await waitFor(() => {
      expect(banner.getAttribute("role")).toBe("alert");
    });
    expect(banner.querySelectorAll('[role="alert"]').length).toBe(0);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});
