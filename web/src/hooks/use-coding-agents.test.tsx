// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEMO_CODING_AGENTS } from "@/demo/fixtures/coding-agents";

const demoFlag = vi.hoisted(() => ({ active: false }));
const runtimeMock = vi.hoisted(() => ({ platform: "web" as "web" | "tauri" | "electron" }));

vi.mock("@/demo/flag", () => ({
  isDemoMode: () => demoFlag.active,
}));
vi.mock("@/lib/runtime", () => ({
  runtime: {
    get platform() {
      return runtimeMock.platform;
    },
  },
}));

import { hasCodingAgentsBridge, useCodingAgentsCheck } from "./use-coding-agents";

function ProbeView() {
  const query = useCodingAgentsCheck();
  if (query.data) {
    return <div data-testid="agents-count">{query.data.agents.length}</div>;
  }
  return <div data-testid="agents-idle">{hasCodingAgentsBridge() ? "loading" : "disabled"}</div>;
}

function renderProbe() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProbeView />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  demoFlag.active = false;
  runtimeMock.platform = "web";
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
});

describe("hasCodingAgentsBridge & useCodingAgentsCheck", () => {
  it("stays disabled on web platform outside Demo Mode even if a bridge is attached", () => {
    const check = vi.fn().mockResolvedValue({
      generatedAtMs: Date.now(),
      platform: "macos",
      agents: [...DEMO_CODING_AGENTS],
    });
    (window as { hermesDesktop?: unknown }).hermesDesktop = { codingAgentsCheck: check };
    runtimeMock.platform = "web";
    demoFlag.active = false;

    expect(hasCodingAgentsBridge()).toBe(false);
    renderProbe();
    expect(screen.getByTestId("agents-idle").textContent).toBe("disabled");
    expect(check).not.toHaveBeenCalled();
  });

  it("enables codingAgentsCheck on web platform when Demo Mode is active", async () => {
    const check = vi.fn().mockResolvedValue({
      generatedAtMs: Date.now(),
      platform: "macos",
      agents: [...DEMO_CODING_AGENTS],
    });
    (window as { hermesDesktop?: unknown }).hermesDesktop = { codingAgentsCheck: check };
    runtimeMock.platform = "web";
    demoFlag.active = true;

    expect(hasCodingAgentsBridge()).toBe(true);
    renderProbe();
    expect((await screen.findByTestId("agents-count")).textContent).toBe("15");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("enables codingAgentsCheck on native tauri platform outside Demo Mode", async () => {
    const check = vi.fn().mockResolvedValue({
      generatedAtMs: Date.now(),
      platform: "macos",
      agents: [...DEMO_CODING_AGENTS],
    });
    (window as { hermesDesktop?: unknown }).hermesDesktop = { codingAgentsCheck: check };
    runtimeMock.platform = "tauri";
    demoFlag.active = false;

    expect(hasCodingAgentsBridge()).toBe(true);
    renderProbe();
    expect((await screen.findByTestId("agents-count")).textContent).toBe("15");
    expect(check).toHaveBeenCalledTimes(1);
  });
});
