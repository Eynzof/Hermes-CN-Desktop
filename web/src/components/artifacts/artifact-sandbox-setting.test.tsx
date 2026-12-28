// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
} from "@/lib/session-profile";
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
  getDefaultStore().set(activeProfileAtom, "default");
  __resetSessionProfilesForTests();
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

  it("shows read-failure unknown state with retry action instead of silently displaying off", async () => {
    const infoMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("sandbox ipc timeout"))
      .mockResolvedValueOnce({
        baseUrl: "http://127.0.0.1:45678",
        nonce: "0123456789abcdef0123456789abcdef",
        pureOffline: true,
      });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      artifactSandboxInfo: infoMock,
      setArtifactSandboxOffline: vi.fn(),
    };

    renderSetting();

    await waitFor(() => {
      expect(screen.getByText("状态读取失败")).toBeTruthy();
    });
    expect(screen.queryByText(/已关闭/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("sandbox ipc timeout");
    const offRadio = screen.getByRole("radio", { name: "关闭" }) as HTMLButtonElement;
    const onRadio = screen.getByRole("radio", { name: "开启" }) as HTMLButtonElement;
    expect(offRadio.disabled).toBe(true);
    expect(onRadio.disabled).toBe(true);
    expect(offRadio.getAttribute("aria-checked")).toBe("false");
    expect(onRadio.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(infoMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("已开启 · 零外链纯离线")).toBeTruthy();
      expect(onRadio.getAttribute("aria-checked")).toBe("true");
    });
  });

  it("re-fetches sandbox offline state immediately on profile switch instead of serving stale 60s cache", async () => {
    const infoMock = vi
      .fn()
      .mockResolvedValueOnce({
        baseUrl: "http://127.0.0.1:45678",
        nonce: "0123456789abcdef0123456789abcdef",
        pureOffline: false,
      })
      .mockResolvedValueOnce({
        baseUrl: "http://127.0.0.1:45678",
        nonce: "0123456789abcdef0123456789abcdef",
        pureOffline: true,
      });

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      artifactSandboxInfo: infoMock,
      setArtifactSandboxOffline: vi.fn(),
    };

    renderSetting();

    await waitFor(() => {
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });
    expect(infoMock).toHaveBeenCalledTimes(1);

    getDefaultStore().set(activeProfileAtom, "work");
    advanceProfileSwitchGeneration();

    await waitFor(() => {
      expect(screen.getByText("已开启 · 零外链纯离线")).toBeTruthy();
    });
    expect(infoMock).toHaveBeenCalledTimes(2);
  });
});
