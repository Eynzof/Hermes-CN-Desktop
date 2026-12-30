// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime", () => ({
  runtime: {
    platform: "tauri",
    getConnectionMode: () => "remote",
    isBackendReady: () => true,
    isNativeGateway: () => false,
    isGatewayWebapp: () => false,
  },
}));

vi.mock("./managed-runtime-panel", () => ({ ManagedRuntimePanel: () => null }));

import { ConnectionSection } from "./settings-connection-section";

const REMOTE_URL = "https://remote.example.com/hermes";

async function renderAuthenticatedRemote(logoutImpl: () => Promise<void>) {
  const bridge = {
    getConnectionConfig: vi.fn().mockResolvedValue({
      mode: "remote",
      effectiveMode: "remote",
      localUrl: "http://127.0.0.1:9119",
      remoteUrl: REMOTE_URL,
      remoteTokenSet: false,
      envOverride: false,
    }),
    probeConnectionConfig: vi.fn().mockResolvedValue({
      reachable: true,
      authRequired: true,
      authProviders: [{ name: "oidc", displayName: "SSO", supportsPassword: false }],
    }),
    connectionAuthMe: vi.fn().mockResolvedValue({
      ok: true,
      identity: { userId: "u1", displayName: "Alice", email: "alice@example.com" },
    }),
    connectionOauthLogout: vi.fn().mockImplementation(logoutImpl),
    testConnectionConfig: vi.fn(),
    saveConnectionConfig: vi.fn(),
    applyConnectionConfig: vi.fn(),
  };

  vi.stubGlobal("hermesDesktop", bridge);
  render(<ConnectionSection showHeading={false} />);

  await waitFor(
    () => {
      expect(screen.getByText("已登录：Alice")).toBeTruthy();
    },
    { timeout: 3000 },
  );
  return bridge;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ConnectionSection remote OAuth logout", () => {
  it("preserves login state and shows error alert instead of fake success when logout fails", async () => {
    const bridge = await renderAuthenticatedRemote(() =>
      Promise.reject(new Error("remote session store locked")),
    );

    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("退出登录失败");
    expect(alert.textContent).not.toContain("remote session store locked");
    expect(screen.queryByText("已退出登录")).toBeNull();
    expect(screen.getByText("已登录：Alice")).toBeTruthy();
    expect(screen.getByRole("button", { name: "退出登录" })).toBeTruthy();
    expect(bridge.connectionOauthLogout).toHaveBeenCalledWith(REMOTE_URL);
  });

  it("disables logout button while request is pending and clears identity on success", async () => {
    let resolveLogout!: () => void;
    const bridge = await renderAuthenticatedRemote(
      () =>
        new Promise<void>((resolve) => {
          resolveLogout = resolve;
        }),
    );

    const logoutBtn = screen.getByRole("button", { name: "退出登录" }) as HTMLButtonElement;
    fireEvent.click(logoutBtn);

    await waitFor(() => {
      expect(logoutBtn.disabled).toBe(true);
    });
    fireEvent.click(logoutBtn);
    expect(bridge.connectionOauthLogout).toHaveBeenCalledTimes(1);

    resolveLogout();

    await waitFor(() => {
      expect(screen.getByText("已退出登录")).toBeTruthy();
      expect(screen.queryByText("已登录：Alice")).toBeNull();
    });
  });

  it("ignores stale logout errors after switching remoteUrl so old gateway responses never pollute the new target", async () => {
    let rejectLogout!: (err: Error) => void;
    await renderAuthenticatedRemote(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectLogout = reject;
        }),
    );

    const logoutBtn = screen.getByRole("button", { name: "退出登录" });
    fireEvent.click(logoutBtn);

    // Change remote URL while old logout is still in flight
    const urlInput = screen.getByPlaceholderText("https://gateway.example.com/hermes");
    fireEvent.change(urlInput, { target: { value: "https://other.example.com/hermes" } });

    // Now the old gateway's logout fails late -> must be ignored
    rejectLogout(new Error("old gateway timeout"));
    await new Promise((r) => window.setTimeout(r, 20));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/old gateway timeout/)).toBeNull();
  });
});
