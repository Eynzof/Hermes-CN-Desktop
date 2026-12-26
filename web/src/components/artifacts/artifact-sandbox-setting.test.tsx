// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactSandboxOfflineSetting } from "./artifact-sandbox-setting";

function renderSetting() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ArtifactSandboxOfflineSetting />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
  vi.clearAllMocks();
});

describe("ArtifactSandboxOfflineSetting", () => {
  it("loads sandbox info and toggles pure-offline mode live via Tauri bridge", async () => {
    const infoMock = vi.fn().mockResolvedValue({
      baseUrl: "http://127.0.0.1:45678",
      nonce: "0123456789abcdef0123456789abcdef",
      pureOffline: false,
    });
    const setOfflineMock = vi.fn().mockImplementation(async (offline: boolean) => ({
      baseUrl: "http://127.0.0.1:45678",
      nonce: "0123456789abcdef0123456789abcdef",
      pureOffline: offline,
    }));

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      artifactSandboxInfo: infoMock,
      setArtifactSandboxOffline: setOfflineMock,
    };

    renderSetting();

    await waitFor(() => {
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });

    const onRadio = screen.getByRole("radio", { name: "开启" });
    const offRadio = screen.getByRole("radio", { name: "关闭" });
    expect(offRadio.getAttribute("aria-checked")).toBe("true");
    expect(onRadio.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(onRadio);

    await waitFor(() => {
      expect(setOfflineMock).toHaveBeenCalledWith(true);
      expect(screen.getByText("已开启 · 零外链纯离线")).toBeTruthy();
      expect(onRadio.getAttribute("aria-checked")).toBe("true");
    });

    fireEvent.click(offRadio);
    await waitFor(() => {
      expect(setOfflineMock).toHaveBeenCalledWith(false);
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });
  });

  it("disables controls gracefully when running outside desktop shell", () => {
    renderSetting();
    expect(screen.getByText("仅桌面端可用")).toBeTruthy();
    expect((screen.getByRole("radio", { name: "开启" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "关闭" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
