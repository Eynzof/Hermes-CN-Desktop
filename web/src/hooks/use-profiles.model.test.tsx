// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  putJSON: vi.fn(),
  request: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  putJSON: mocks.putJSON,
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  patchJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({ request: mocks.request }),
  forceExistingGatewayReconnect: vi.fn(),
}));

import { useSetProfileModel } from "./use-profiles";

describe("useSetProfileModel followDefaultModel sync", () => {
  let qc: QueryClient;

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    mocks.putJSON.mockReset().mockResolvedValue({
      ok: true,
      provider: "deepseek",
      model: "deepseek-v4-pro",
    });
    mocks.request.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }

  it("flips ui_meta['hermes-bots'].followDefaultModel from true to false on manual model update", async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "profiles.list") {
        return {
          profiles: [
            {
              name: "archivist",
              is_default: false,
              ui_meta: {
                "hermes-bots": { title: "档案官", followDefaultModel: true },
              },
              ui_meta_revisions: { "hermes-bots": 3 },
            },
          ],
        };
      }
      if (method === "profiles.configure") {
        return { ok: true, applied: { ui_meta: true } };
      }
      return {};
    });

    const { result } = renderHook(() => useSetProfileModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        name: "archivist",
        provider: "deepseek",
        model: "deepseek-v4-pro",
      });
    });

    expect(mocks.putJSON).toHaveBeenCalledWith(
      "/api/profiles/archivist/model",
      { provider: "deepseek", model: "deepseek-v4-pro" },
      expect.anything(),
    );
    expect(mocks.request).toHaveBeenCalledWith("profiles.configure", {
      name: "archivist",
      ui_meta: {
        "hermes-bots": { title: "档案官", followDefaultModel: false },
      },
      ui_meta_expected_revisions: { "hermes-bots": 3 },
    });
  });

  it("does not write bot meta when followDefaultModel is false or absent", async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "profiles.list") {
        return {
          profiles: [
            {
              name: "archivist",
              is_default: false,
              ui_meta: {
                "hermes-bots": { title: "档案官", followDefaultModel: false },
              },
              ui_meta_revisions: { "hermes-bots": 2 },
            },
          ],
        };
      }
      return { ok: true, applied: { ui_meta: true } };
    });

    const { result } = renderHook(() => useSetProfileModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        name: "archivist",
        provider: "deepseek",
        model: "deepseek-v4-pro",
      });
    });

    expect(mocks.request).not.toHaveBeenCalledWith(
      "profiles.configure",
      expect.anything(),
    );
  });
});
