// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { MemoryInfo } from "@/lib/runtime";
import { activeProfileAtom } from "@/stores/ui";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  postJSON: transportMocks.postJSON,
  putJSON: transportMocks.putJSON,
  isHttpStatus: (err: unknown, status: number) =>
    typeof err === "object" && err !== null && (err as { status?: number }).status === status,
  raceAbort: <T,>(work: Promise<T>) => work,
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 }, refetch: vi.fn() }),
}));

vi.mock("./section-shell", () => ({
  SectionShell: ({ children, tabs }: { children: ReactNode; tabs?: ReactNode }) => (
    <main>
      {tabs}
      {children}
    </main>
  ),
}));

vi.mock("@/components/memory/memory-system-tabs", () => ({
  MemorySystemTabs: () => null,
}));

import { MemoryRoute } from "./memory";

function memoryFixture(label: string): MemoryInfo {
  return {
    memory: {
      content: `${label} entry 0`,
      exists: true,
      lastModified: 1700000000,
      entries: [{ index: 0, content: `${label} entry 0` }],
      charCount: 12,
      charLimit: 2200,
    },
    user: {
      content: `USER ${label}`,
      exists: true,
      lastModified: 1700000000,
      charCount: 8,
      charLimit: 1375,
    },
    stats: { totalSessions: 1, totalMessages: 2 },
  };
}

beforeEach(() => {
  transportMocks.fetchJSON.mockReset();
  transportMocks.postJSON.mockReset();
  transportMocks.putJSON.mockReset();
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "profile-a",
  };
  window.hermesDesktop = {
    readMemory: vi.fn(async () => memoryFixture("A")),
    removeMemoryEntry: vi.fn(async () => true),
    updateMemoryEntry: vi.fn(async () => ({ success: true })),
    addMemoryEntry: vi.fn(async () => ({ success: true })),
    writeUserProfile: vi.fn(async () => ({ success: true })),
  } as unknown as typeof window.hermesDesktop;
});

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
  delete window.__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("MemoryRoute fallback rollback warning persistence across real React Query config refetch (R3 P1-1)", () => {
  it("keeps the unpersisted opt-out warning mounted after /api/config refetch unmounts ExternalMemoryTakeoverBanner, isolates by profile, and dismisses cleanly", async () => {
    const serverConfigByProfile: Record<string, Record<string, unknown>> = {
      "profile-a": {
        memory: {
          provider: "wander_memory_core",
          memory_enabled: false,
          user_profile_enabled: false,
        },
      },
      "profile-b": {
        memory: {
          provider: "",
          memory_enabled: true,
          user_profile_enabled: true,
        },
      },
    };
    let configFetchCountForA = 0;

    transportMocks.fetchJSON.mockImplementation(async (url: string) => {
      const target = String(url).includes("profile=profile-b") ? "profile-b" : "profile-a";
      if (target === "profile-a" && String(url).startsWith("/api/config")) {
        configFetchCountForA += 1;
      }
      return serverConfigByProfile[target];
    });
    // /v1/rollback fails (500) -> fallback PUT /api/config clears provider and re-enables built-in memory.
    transportMocks.postJSON.mockRejectedValue(Object.assign(new Error("500"), { status: 500 }));
    transportMocks.putJSON.mockImplementation(async (url: string, body: { config?: { memory?: Record<string, unknown> } }) => {
      const target = String(url).includes("profile=profile-b") ? "profile-b" : "profile-a";
      if (body?.config?.memory) {
        serverConfigByProfile[target] = {
          ...serverConfigByProfile[target],
          memory: {
            ...(serverConfigByProfile[target].memory as Record<string, unknown>),
            ...body.config.memory,
          },
        };
      }
      return { ok: true };
    });

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // 1. Initial config shows ExternalMemoryTakeoverBanner.
    await waitFor(() => expect(screen.getByTestId("external-memory-takeover-banner")).toBeTruthy());
    expect(screen.queryByTestId("memory-rollback-warning-banner")).toBeNull();
    const initialFetches = configFetchCountForA;

    // 2. Click 1-click restore: /v1/rollback fails -> PUT /api/config succeeds -> React Query refetches /api/config.
    fireEvent.click(screen.getByTestId("takeover-banner-restore-btn"));

    // 3. After real React Query refetch, ExternalMemoryTakeoverBanner UNMOUNTS,
    //    while MemoryRollbackWarningBanner REMAINS mounted and visible!
    await waitFor(() => expect(configFetchCountForA).toBeGreaterThan(initialFetches));
    await waitFor(() => expect(screen.queryByTestId("external-memory-takeover-banner")).toBeNull());
    const warningBanner = screen.getByTestId("memory-rollback-warning-banner");
    expect(warningBanner.getAttribute("role")).toBe("alert");
    expect(warningBanner.textContent).toContain("未能持久化退出标记");

    // 4. Profile isolation: switching to profile-b hides profile-a's warning; returning restores it.
    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });
    expect(screen.queryByTestId("memory-rollback-warning-banner")).toBeNull();

    await act(async () => {
      store.set(activeProfileAtom, "profile-a");
    });
    expect(screen.getByTestId("memory-rollback-warning-banner").textContent).toContain("未能持久化退出标记");

    // 5. Explicit user dismiss clears the warning.
    fireEvent.click(screen.getByTestId("memory-rollback-warning-dismiss"));
    expect(screen.queryByTestId("memory-rollback-warning-banner")).toBeNull();
  });

  it("clears any existing rollback warning automatically when a durable /v1/rollback succeeds", async () => {
    const serverConfig: Record<string, unknown> = {
      memory: {
        provider: "wander_memory_core",
        memory_enabled: false,
        user_profile_enabled: false,
      },
    };
    transportMocks.fetchJSON.mockImplementation(async () => serverConfig);
    transportMocks.postJSON.mockImplementationOnce(async () => {
      throw Object.assign(new Error("404"), { status: 404 });
    });
    transportMocks.putJSON.mockResolvedValue({ ok: true });

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("external-memory-takeover-banner")).toBeTruthy());
    fireEvent.click(screen.getByTestId("takeover-banner-restore-btn"));
    await waitFor(() => expect(screen.getByTestId("memory-rollback-warning-banner")).toBeTruthy());

    // Now simulate durable rollback succeeding on retry.
    transportMocks.postJSON.mockResolvedValueOnce({ ok: true, provider: "" });
    fireEvent.click(screen.getByTestId("takeover-banner-restore-btn"));
    await waitFor(() => expect(screen.queryByTestId("memory-rollback-warning-banner")).toBeNull());
  });
});
