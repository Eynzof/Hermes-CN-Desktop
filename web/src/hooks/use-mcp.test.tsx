// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { deleteJSON, fetchJSON } = vi.hoisted(() => ({
  deleteJSON: vi.fn(async () => ({ ok: true })),
  fetchJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  deleteJSON,
  fetchJSON,
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "e2e-director",
}));

import { useMcpServersFull, useRemoveMcpServer } from "./use-mcp";

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe("useRemoveMcpServer", () => {
  beforeEach(() => {
    deleteJSON.mockClear();
    fetchJSON.mockReset();
  });

  it("refreshes the installed servers and never touches the removed catalog", async () => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useRemoveMcpServer(), {
      wrapper: wrapperFor(client),
    });

    await act(async () => {
      await result.current.mutateAsync("unreal-engine");
    });

    expect(deleteJSON).toHaveBeenCalledWith(
      "/api/mcp/servers/unreal-engine?profile=e2e-director",
      undefined,
      expect.anything(),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["mcp-servers-full"] });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ["mcp-catalog"] });
  });

  it("P2-03: parses Core dict tools ({ include }, { exclude }, {}) on the first fetch with zero retries", async () => {
    fetchJSON.mockImplementation(async (_path, _opts, schema) => {
      const payload = {
        servers: [
          {
            name: "github",
            transport: "http",
            url: "https://api.githubcopilot.com/mcp/",
            args: [],
            env: {},
            enabled: true,
            tools: { include: null, exclude: ["delete_file"] },
          },
          {
            name: "docs",
            transport: "http",
            url: "https://docs.example/mcp",
            args: [],
            env: {},
            enabled: true,
            tools: { include: ["search_docs"] },
          },
          {
            name: "empty-filter",
            transport: "stdio",
            command: "npx",
            args: [],
            env: {},
            enabled: true,
            tools: {},
          },
        ],
      };
      return schema ? schema.parse(payload) : payload;
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: 2, retryDelay: 10 } },
    });
    const { result } = renderHook(() => useMcpServersFull(), {
      wrapper: wrapperFor(client),
    });

    await vi.waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(fetchJSON).toHaveBeenCalledTimes(1);
    expect(result.current.data).toHaveLength(3);
    expect(result.current.data?.[0]?.tools).toEqual({ include: null, exclude: ["delete_file"] });
  });
});
