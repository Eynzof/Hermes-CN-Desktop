// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ConnectionSection } from "./settings-connection-section";

vi.mock("@/lib/runtime", () => ({ runtime: { getConnectionMode: () => "local", isBackendReady: () => true } }));
vi.mock("./managed-runtime-panel", () => ({ ManagedRuntimePanel: () => null }));

const url = "http://127.0.0.1:9321";
const switchLabel = "改用远程服务器连接";

async function testLocal(gated: boolean) {
  const bridge = {
    getConnectionConfig: vi.fn().mockResolvedValue({ mode: "local", localUrl: url, remoteUrl: "" }),
    testConnectionConfig: vi.fn().mockResolvedValue({
      ok: !gated, httpOk: true, wsOk: !gated, baseUrl: url, authRequired: gated, needsOauthLogin: gated,
    }),
    probeConnectionConfig: vi.fn().mockResolvedValue({ reachable: true, authRequired: true, authProviders: [] }),
    saveConnectionConfig: vi.fn(),
    applyConnectionConfig: vi.fn(),
    connectionPasswordLogin: vi.fn(),
    connectionOauthLogin: vi.fn(),
  };
  vi.stubGlobal("hermesDesktop", bridge);
  render(<ConnectionSection />);
  await screen.findByDisplayValue(url);
  fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
  return bridge;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("brings the tested address into the remote form without saving or logging in", async () => {
  const bridge = await testLocal(true);
  fireEvent.click(await screen.findByRole("button", { name: switchLabel }));
  const remoteInput = screen.getByPlaceholderText("https://gateway.example.com/hermes") as HTMLInputElement;
  expect(remoteInput.value).toBe(url);
  expect(bridge.testConnectionConfig).toHaveBeenCalledTimes(1);
  expect(bridge.saveConnectionConfig).not.toHaveBeenCalled();
  expect(bridge.applyConnectionConfig).not.toHaveBeenCalled();
  expect(bridge.connectionPasswordLogin).not.toHaveBeenCalled();
  expect(bridge.connectionOauthLogin).not.toHaveBeenCalled();
});

it("hides a previous login result after the user edits the local address", async () => {
  await testLocal(true);
  await screen.findByRole("button", { name: switchLabel });
  fireEvent.change(screen.getByDisplayValue(url), { target: { value: "http://localhost:9500" } });
  expect(screen.queryByRole("button", { name: switchLabel })).toBeNull();
  expect(screen.queryByText(/这个本地内核需要登录/)).toBeNull();
});

it("keeps the ordinary success message for a local dashboard without login", async () => {
  await testLocal(false);
  await screen.findByText(/连接正常/);
  expect(screen.queryByRole("button", { name: switchLabel })).toBeNull();
});
