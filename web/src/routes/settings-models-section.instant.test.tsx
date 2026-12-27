// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { EnvVarInfo } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";

let configState: { data?: Record<string, unknown>; isLoading: boolean; isError?: boolean; error?: unknown } = {
  data: {},
  isLoading: false,
};
let envState: { data?: Record<string, EnvVarInfo>; isLoading: boolean; isError?: boolean; error?: unknown } = {
  data: undefined,
  isLoading: true,
};
let modelInfoState: { data?: { model: string; provider: string; effective_context_length: number }; isLoading: boolean } = {
  data: { model: "deepseek-chat", provider: "deepseek", effective_context_length: 64000 },
  isLoading: false,
};

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ ...configState, refetch: vi.fn() }),
  useModelInfo: () => ({ ...modelInfoState, isError: false }),
  useSaveConfig: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ ...envState, refetch: vi.fn() }),
  useSetEnv: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteEnv: () => ({ mutate: vi.fn() }),
  useRevealEnv: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: vi.fn(),
    listProviderModels: vi.fn(),
    setRuntimeModel: vi.fn(),
    getModelOptions: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-provider-models", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-provider-models")>(),
  useProviderModels: () => ({}),
}));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: BUILTIN_PROVIDER_CATALOG, message: "", refresh: vi.fn() }),
}));
vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [], isLoading: false }),
  useDisconnectOAuth: () => ({}),
}));
vi.mock("@/hooks/use-moa-config", () => ({ useMoaConfig: () => ({}) }));
vi.mock("@/components/onboarding/local-discovery-card", () => ({
  LocalDiscoveryCard: () => null,
}));
vi.mock("./settings-oauth-section", () => ({
  OAuthProvidersSection: () => null,
}));

function renderModels(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/models"]}>
        <ConfirmProvider>
          <ModelsSection />
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  configState = {
    data: { model: { provider: "deepseek", default: "deepseek-chat" } },
    isLoading: false,
  };
  envState = {
    data: undefined,
    isLoading: true,
  };
  modelInfoState = {
    data: { model: "deepseek-chat", provider: "deepseek", effective_context_length: 64000 },
    isLoading: false,
  };
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ModelsSection instant render & provider switching", () => {
  it("renders immediately once config is available while env is still pending without false empty notices or draft clobber", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(renderModels(client));

    // Never blocks behind the full-page spinner when config is already present.
    expect(screen.queryByText("正在加载模型配置…")).toBeNull();
    // Must not show a false first-run setup notice while env vars are still loading.
    expect(screen.queryByText("还没有可用的模型")).toBeNull();
    // Non-blocking inline env loading indicators render in place.
    expect(screen.getByText(/正在读取密钥状态…/)).toBeTruthy();
    expect(screen.getByText("读取密钥中…")).toBeTruthy();

    // User starts typing an API key before envVars resolves.
    const apiKeyInput = screen.getByLabelText("DEEPSEEK_API_KEY") as HTMLInputElement;
    fireEvent.change(apiKeyInput, { target: { value: "sk-user-draft-123" } });
    expect(apiKeyInput.value).toBe("sk-user-draft-123");

    // Env resolves in the background; badges update without clobbering the draft.
    envState = {
      isLoading: false,
      data: {
        DEEPSEEK_API_KEY: {
          is_set: true,
          redacted_value: "sk-***",
          description: "",
          url: null,
          category: "provider",
          is_password: true,
          tools: [],
          advanced: false,
        },
      },
    };
    view.rerender(renderModels(client));

    expect(screen.getByText("已保存密钥")).toBeTruthy();
    expect((screen.getByLabelText("DEEPSEEK_API_KEY") as HTMLInputElement).value).toBe("sk-user-draft-123");
  });

  it("switches provider cards instantaneously with zero 280ms fake spinner delay", () => {
    vi.useFakeTimers();
    try {
      envState = { isLoading: false, data: {} };
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(renderModels(client));

      expect(screen.getByLabelText("DEEPSEEK_API_KEY")).toBeTruthy();

      const kimiCard = document.getElementById("provider-kimi-for-coding");
      expect(kimiCard).toBeTruthy();
      fireEvent.click(kimiCard!);

      // Synchronous 0 ms switch: no fake loading spinner, new provider form renders immediately.
      expect(screen.queryByText(/正在加载 .*…/)).toBeNull();
      expect(screen.getByLabelText("KIMI_API_KEY")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
