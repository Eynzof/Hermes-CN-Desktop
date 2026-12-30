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
    expect(screen.getByRole("alert").textContent).toContain("读取沙箱状态失败");
    expect(screen.getByRole("alert").textContent).not.toContain("sandbox ipc timeout");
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

  it("ignores delayed write from previous profile after switching profiles without polluting target profile cache", async () => {
    const baseInfo = {
      baseUrl: "http://127.0.0.1:45678",
      nonce: "0123456789abcdef0123456789abcdef",
    };
    const infoMock = vi.fn().mockResolvedValue({ ...baseInfo, pureOffline: false });
    let resolveDelayedWrite!: (value: { baseUrl: string; nonce: string; pureOffline: boolean }) => void;
    const setOfflineMock = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelayedWrite = resolve;
        }),
    );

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

    // Start toggling ON under profile "default"
    fireEvent.click(screen.getByRole("radio", { name: "开启" }));
    await waitFor(() => {
      expect(setOfflineMock).toHaveBeenCalledWith(true);
    });

    // Switch to profile "work" (pureOffline=false) BEFORE default's write resolves
    getDefaultStore().set(activeProfileAtom, "work");
    advanceProfileSwitchGeneration();
    await waitFor(() => {
      expect(infoMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });

    // Delayed write from "default" resolves with pureOffline=true -> must NOT pollute "work"
    resolveDelayedWrite({ ...baseInfo, pureOffline: true });

    await waitFor(() => {
      expect(infoMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    });
    expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "关闭" }).getAttribute("aria-checked")).toBe("true");
  });

  it("does not let a stale in-flight background read overwrite a completed toggle write", async () => {
    const baseInfo = {
      baseUrl: "http://127.0.0.1:45678",
      nonce: "0123456789abcdef0123456789abcdef",
    };
    let resolveStaleRead!: (value: { baseUrl: string; nonce: string; pureOffline: boolean }) => void;
    const infoMock = vi
      .fn()
      .mockResolvedValueOnce({ ...baseInfo, pureOffline: false })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStaleRead = resolve;
          }),
      );
    const setOfflineMock = vi.fn().mockImplementation(async (offline: boolean) => ({
      ...baseInfo,
      pureOffline: offline,
    }));

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      artifactSandboxInfo: infoMock,
      setArtifactSandboxOffline: setOfflineMock,
    };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ArtifactSandboxOfflineSetting />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });

    // Start a slow background read that will later return stale pureOffline=false
    void qc.refetchQueries({ queryKey: ["artifacts", "sandbox-info"] });
    await waitFor(() => {
      expect(infoMock).toHaveBeenCalledTimes(2);
    });

    // User toggles ON -> write completes with pureOffline=true
    fireEvent.click(screen.getByRole("radio", { name: "开启" }));
    await waitFor(() => {
      expect(screen.getByText("已开启 · 零外链纯离线")).toBeTruthy();
    });

    // Now the stale background read resolves with pureOffline=false -> must NOT overwrite true
    resolveStaleRead({ ...baseInfo, pureOffline: false });
    await new Promise((r) => window.setTimeout(r, 20));

    expect(screen.getByText("已开启 · 零外链纯离线")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "开启" }).getAttribute("aria-checked")).toBe("true");

    // Next click on "关闭" must work (not silently ignored)
    fireEvent.click(screen.getByRole("radio", { name: "关闭" }));
    await waitFor(() => {
      expect(setOfflineMock).toHaveBeenCalledWith(false);
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });
  });

  it("drops a concurrent read started DURING an in-flight write so it cannot overwrite the committed state", async () => {
    const baseInfo = {
      baseUrl: "http://127.0.0.1:45678",
      nonce: "0123456789abcdef0123456789abcdef",
    };
    let resolveMidWriteRead!: (value: { baseUrl: string; nonce: string; pureOffline: boolean }) => void;
    let resolveEnableWrite!: (value: { baseUrl: string; nonce: string; pureOffline: boolean }) => void;

    const infoMock = vi
      .fn()
      .mockResolvedValueOnce({ ...baseInfo, pureOffline: false })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveMidWriteRead = resolve;
          }),
      );
    const setOfflineMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveEnableWrite = resolve;
          }),
      )
      .mockImplementation(async (offline: boolean) => ({
        ...baseInfo,
        pureOffline: offline,
      }));

    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      artifactSandboxInfo: infoMock,
      setArtifactSandboxOffline: setOfflineMock,
    };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ArtifactSandboxOfflineSetting />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });

    // 1. Start toggling ON (write is in flight)
    fireEvent.click(screen.getByRole("radio", { name: "开启" }));
    await waitFor(() => {
      expect(setOfflineMock).toHaveBeenCalledWith(true);
    });

    // 2. While write is STILL in flight, a background read starts (capturing the pre-commit epoch)
    void qc.refetchQueries({ queryKey: ["artifacts", "sandbox-info"] });
    await waitFor(() => {
      expect(infoMock).toHaveBeenCalledTimes(2);
    });

    // 3. Write commits with pureOffline=true (bumps commit epoch & cancels mid-write read)
    resolveEnableWrite({ ...baseInfo, pureOffline: true });
    await waitFor(() => {
      expect(screen.getByText("已开启 · 零外链纯离线")).toBeTruthy();
    });

    // 4. Mid-write read finishes late with stale pureOffline=false -> MUST be discarded!
    resolveMidWriteRead({ ...baseInfo, pureOffline: false });
    await new Promise((r) => window.setTimeout(r, 20));

    expect(screen.getByText("已开启 · 零外链纯离线")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "开启" }).getAttribute("aria-checked")).toBe("true");

    // 5. Clicking "关闭" must immediately fire setOffline(false) (not ignored)
    fireEvent.click(screen.getByRole("radio", { name: "关闭" }));
    await waitFor(() => {
      expect(setOfflineMock).toHaveBeenCalledWith(false);
      expect(screen.getByText("已关闭 · 白名单静态 CDN")).toBeTruthy();
    });
  });
});
