import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

vi.mock("@/hooks/use-sessions", () => ({
  prefetchSessionMessages: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/hooks/use-config", () => ({
  configQueryOptions: (profile: string) => ({ queryKey: ["config", profile], queryFn: vi.fn(async () => ({})) }),
}));
vi.mock("@/hooks/use-env", () => ({
  envQueryOptions: (profile: string) => ({ queryKey: ["env", profile], queryFn: vi.fn(async () => ({})) }),
}));
vi.mock("@/hooks/use-skills", () => ({
  skillsQueryOptions: (profile: string) => ({ queryKey: ["skills", profile], queryFn: vi.fn(async () => []) }),
}));

import { prefetchSessionMessages } from "@/hooks/use-sessions";
import { installRoutePrefetchers, prefetchSessionIfNeeded } from "./route-prefetchers";
import { prefetchRoute } from "./route-hold";

const sessionsPage = (ids: string[]) => ({ sessions: ids.map((id) => ({ id })), total: ids.length, limit: 50, offset: 0 });

describe("prefetchSessionIfNeeded", () => {
  it("skips cached and unknown sessions, prefetches known uncached ones", () => {
    const qc = new QueryClient();
    qc.setQueryData(["sessions", "default", 50, 0, "active"], sessionsPage(["a", "b"]));
    qc.setQueryData(["session-messages", "default", "a"], { messages: [] });
    expect(prefetchSessionIfNeeded(qc, "default", "a")).toBeNull();
    expect(prefetchSessionIfNeeded(qc, "default", "live-gateway-id")).toBeNull();
    expect(prefetchSessionIfNeeded(qc, "default", "b")).toBeInstanceOf(Promise);
    expect(prefetchSessionMessages).toHaveBeenCalledWith(qc, "default", "b");
  });
});

describe("installRoutePrefetchers", () => {
  let dispose: (() => void) | undefined;
  afterEach(() => dispose?.());

  it("loads a route chunk once, then stops holding for it", async () => {
    const qc = new QueryClient();
    const load = vi.fn(() => Promise.resolve({}));
    dispose = installRoutePrefetchers({ queryClient: qc, activeProfile: () => "default", routeChunk: (p) => (p === "/kanban" ? load : null) });
    const first = prefetchRoute("/kanban");
    expect(first).toHaveLength(1);
    await Promise.all(first);
    expect(prefetchRoute("/kanban")).toHaveLength(0);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not hold a session the active-session atom already shows", () => {
    const qc = new QueryClient();
    qc.setQueryData(["sessions", "default", 50, 0, "active"], sessionsPage(["a", "b"]));
    let active: string | null = "a";
    dispose = installRoutePrefetchers({ queryClient: qc, activeProfile: () => "default", routeChunk: () => null, activeSessionId: () => active });
    expect(prefetchRoute("/tasks/a")).toHaveLength(0);
    active = null;
    expect(prefetchRoute("/tasks/a")).toHaveLength(1);
  });

  it("prefetches settings data only when it is not cached", async () => {
    const qc = new QueryClient();
    dispose = installRoutePrefetchers({ queryClient: qc, activeProfile: () => "default", routeChunk: () => null });
    expect(prefetchRoute("/skills")).toHaveLength(1);
    qc.setQueryData(["skills", "default"], []);
    expect(prefetchRoute("/skills")).toHaveLength(0);
    qc.setQueryData(["config", "default"], {});
    expect(prefetchRoute("/common")).toHaveLength(0);
    expect(prefetchRoute("/models")).toHaveLength(1); // env still missing
    expect(prefetchRoute("/kanban")).toHaveLength(0);
  });
});

