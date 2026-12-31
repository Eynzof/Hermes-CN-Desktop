// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AboutSection, KernelSection } from "./kernel-and-about";

vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({ state: { currentVersion: "1.0.8", status: "idle" } }),
}));
vi.mock("../managed-runtime-panel", () => ({ ManagedRuntimePanel: () => null }));
vi.mock("@/hooks/use-gateway-restart", () => ({ useGatewayRestartAction: () => ({ phase: "idle" }) }));
vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: { gateway_health_url: "https://host/health?api_key=privateHealth" } }),
}));
const runtime = vi.hoisted(() => ({ gatewayUrl: undefined as string | undefined }));
vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({
    data: { process: { ...runtime, sessionTokenPresent: false, commandLine: "gateway --token=privateCommand" } },
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("KernelSection diagnostics", () => {
  it.each(["process", "renderer"])("sanitizes %s URLs on screen and in clipboard JSON", async (source) => {
    runtime.gatewayUrl = source === "process" ? "ws://local/api/ws?token=privateLocal" : undefined;
    const renderer = {
      connectionMode: "remote",
      dashboardApiBaseUrl: "https://privateUser:privatePass@host/api",
      sessionToken: "privateSession",
      gatewayUrl: "wss://remote/api/ws?token=privateRemote",
      wsUrl: "wss://remote/ws?ticket=privateWs",
      nested: [{ webappBasicAuthPasswordHash: "privateHash", gatewayTicket: "privateTicket" }],
    };
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal("__HERMES_RUNTIME__", renderer);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { container } = render(<KernelSection />);
    expect.soft(container.innerHTML.includes("private")).toBe(false);
    expect(container.textContent).toContain(source === "process" ? "ws://local/api/ws" : "wss://remote/api/ws");
    expect(container.textContent).toContain("未注入（开发代理）");

    fireEvent.click(screen.getByRole("button", { name: "复制诊断信息" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const text = writeText.mock.calls[0]![0];
    expect(text).not.toContain("private");
    expect(JSON.parse(text).rendererRuntime.sessionToken).toBe("***");
    expect(renderer.sessionToken).toBe("privateSession");
  });
});

it.each([["MacIntel", "F12 / ⌘⌥I"], ["Win32", "F12 / Ctrl+Shift+I"]])(
  "renders only the host DevTools binding on %s", (platform, hint) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    render(<MemoryRouter><AboutSection /></MemoryRouter>);
    expect(screen.getByText(hint)).toBeTruthy();
    if (platform === "Win32") expect(document.body.textContent).not.toMatch(/[⌘⌥⌃⇧]/);
  },
);
