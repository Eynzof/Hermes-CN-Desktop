// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUILTIN_PROVIDER_CATALOG,
  BUILTIN_PROVIDER_CATALOG_VERSION,
  fetchRemoteProviderCatalog,
} from "@/lib/provider-catalog";
import { useProviderCatalog } from "./use-provider-catalog";

vi.mock("@/lib/provider-catalog", async () => {
  const actual = await vi.importActual<typeof import("@/lib/provider-catalog")>("@/lib/provider-catalog");
  return {
    ...actual,
    fetchRemoteProviderCatalog: vi.fn(),
  };
});

const mockedFetchRemoteProviderCatalog = vi.mocked(fetchRemoteProviderCatalog);

afterEach(() => {
  cleanup();
  mockedFetchRemoteProviderCatalog.mockReset();
});

describe("useProviderCatalog", () => {
  it("keeps the newer built-in version and models in catalog and status message when remote is older", async () => {
    const anthropic = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "anthropic")!;
    mockedFetchRemoteProviderCatalog.mockResolvedValue({
      version: "2026.12.03.1",
      providers: [
        {
          ...anthropic,
          defaultModel: "claude-opus-4-8",
          models: [{ id: "claude-opus-4-8" }],
        },
      ],
    });

    const { result } = renderHook(() => useProviderCatalog());

    await waitFor(() => {
      expect(result.current.message).toBe(`服务商预设已更新到 ${BUILTIN_PROVIDER_CATALOG_VERSION}`);
    });
    expect(result.current.catalog.version).toBe(BUILTIN_PROVIDER_CATALOG_VERSION);
    const mergedAnthropic = result.current.catalog.providers.find((provider) => provider.id === "anthropic");
    expect(mergedAnthropic?.defaultModel).toBe("claude-opus-5-6");
    expect(mergedAnthropic?.models.some((model) => model.id === "claude-opus-5-6")).toBe(true);
  });

  it("reports the remote version when the remote catalog is newer than built-in", async () => {
    const deepseek = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "deepseek")!;
    mockedFetchRemoteProviderCatalog.mockResolvedValue({
      version: "2026.12.31.1",
      providers: [
        {
          ...deepseek,
          defaultModel: "deepseek-v5-flash",
          models: [{ id: "deepseek-v5-flash" }],
        },
      ],
    });

    const { result } = renderHook(() => useProviderCatalog());

    await waitFor(() => {
      expect(result.current.message).toBe("服务商预设已更新到 2026.12.31.1");
    });
    expect(result.current.catalog.version).toBe("2026.12.31.1");
    const mergedDeepseek = result.current.catalog.providers.find((provider) => provider.id === "deepseek");
    expect(mergedDeepseek?.defaultModel).toBe("deepseek-v5-flash");
  });

  it("falls back to built-in catalog when remote refresh fails", async () => {
    mockedFetchRemoteProviderCatalog.mockRejectedValue(new Error("network offline"));

    const { result } = renderHook(() => useProviderCatalog());

    await waitFor(() => {
      expect(result.current.message).toBe("network offline");
    });
    expect(result.current.catalog).toBe(BUILTIN_PROVIDER_CATALOG);
  });
});
