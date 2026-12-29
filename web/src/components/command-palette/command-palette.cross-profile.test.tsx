// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { activeSessionIdAtom, commandPaletteOpenAtom } from "@/stores/ui";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: { sessions: state.sessions, total: state.sessions.length, limit: 200, offset: 0 },
    isFetching: false,
    complete: true,
  }),
  useSessions: () => ({
    data: { sessions: [], total: 0, limit: 200, offset: 0 },
    isFetching: false,
  }),
  useSessionSearch: () => ({
    data: undefined,
    isFetching: false,
  }),
}));
vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({ data: [], isFetching: false }),
}));
vi.mock("@/hooks/use-artifacts", () => ({
  useArtifactCapabilities: () => ({ artifactsSupported: false }),
  useArtifactsList: () => ({ data: undefined }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));
vi.mock("@/hooks/use-profile-display", () => ({
  useProfileDisplayResolver: () => ({
    resolve: (slug: string) => ({
      slug,
      label: slug === "work" ? "工作档案" : slug,
      emoji: "",
    }),
  }),
}));

import { CommandPalette } from "./command-palette";

function LocationProbe() {
  const loc = useLocation();
  return <output data-testid="palette-location">{`${loc.pathname}${loc.search}`}</output>;
}

const store = getDefaultStore();

describe("CommandPalette cross-profile session search", () => {
  afterEach(() => {
    cleanup();
    state.sessions = [];
    store.set(commandPaletteOpenAtom, false);
    store.set(activeSessionIdAtom, null);
  });

  it("searches sessions across profiles with colliding IDs and jumps with exact ?profile= context", () => {
    state.sessions = [
      {
        id: "shared-1",
        title: "默认档案讨论",
        source: "web",
        model: "claude-opus-4-6",
        started_at: 100,
        ended_at: null,
        last_active: 200,
        message_count: 2,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
        profile: "default",
      },
      {
        id: "shared-1",
        title: "飞书应急排查",
        source: "feishu",
        model: "claude-opus-4-6",
        initiated_client_kind: "mobile",
        started_at: 100,
        ended_at: null,
        last_active: 300,
        message_count: 5,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
        profile: "work",
      },
    ];
    store.set(commandPaletteOpenAtom, true);

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/"]}>
          <LocationProbe />
          <CommandPalette />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const input = screen.getByPlaceholderText(/搜索命令/);
    fireEvent.change(input, { target: { value: "工作档案" } });

    const target = screen.getByText("飞书应急排查");
    expect(target).toBeTruthy();
    fireEvent.click(target);

    expect(screen.getByTestId("palette-location").textContent).toBe("/tasks/shared-1?profile=work");
    expect(store.get(activeSessionIdAtom)).toBe("shared-1");
  });
});
