// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvVarInfo } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { HERMES_CONTEXT_REQUIREMENTS_URL } from "@/lib/local-provider-context";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  envVars: {} as Record<string, EnvVarInfo>,
  modelInfo: { model: "deepseek-v4-flash", provider: "deepseek", effective_context_length: 128_000 },
  openExternalUrl: vi.fn(),
  listModels: vi.fn(),
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: mocks.config, isLoading: false, isError: false, refetch: vi.fn() }),
  useModelInfo: () => ({ data: mocks.modelInfo, isLoading: false, isError: false }),
  useSaveConfig: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue({ ok: true }), isPending: false }),
}));

vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: mocks.envVars, isLoading: false, isError: false, refetch: vi.fn() }),
  useSetEnv: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue({ ok: true }) }),
  useDeleteEnv: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue({ ok: true }) }),
  useRevealEnv: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: vi.fn(),
    listProviderModels: mocks.listModels,
    setRuntimeModel: vi.fn(),
    getModelOptions: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: BUILTIN_PROVIDER_CATALOG, message: "", refresh: vi.fn() }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [], isLoading: false }),
  useDisconnectOAuth: () => ({}),
}));

vi.mock("@/hooks/use-moa-config", () => ({ useMoaConfig: () => ({}) }));
vi.mock("@/components/onboarding/local-discovery-card", () => ({ LocalDiscoveryCard: () => null }));
vi.mock("./settings-oauth-section", () => ({ OAuthProvidersSection: () => null }));
vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mocks.openExternalUrl(...args),
}));

function renderModels() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider store={createStore()}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/models"]}>
          <ConfirmProvider>
            <ModelsSection />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

beforeEach(() => {
  mocks.config = {
    providers: {
      "custom:ollama-local": {
        name: "本机 Ollama",
        base_url: "http://127.0.0.1:11434/v1",
        model: "qwen2.5-coder:7b",
      },
    },
  };
  mocks.envVars = {};
  mocks.openExternalUrl.mockReset();
  mocks.listModels.mockReset().mockResolvedValue({ ok: true, models: ["qwen2.5-coder:7b"] });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("H261 Item 5: /models prominent Local Deployment entry & wide 2-column Modal", () => {
  it("5a: exposes a prominent toolbar 本地部署 shortcut and dedicated 本地部署 filter pill with guide banner", () => {
    renderModels();

    // Prominent toolbar shortcut button next to search/refresh opens local modal directly
    const toolbarLocalBtn = screen.getByTestId("models-toolbar-local-btn");
    expect(toolbarLocalBtn.textContent).toContain("本地部署");

    // Dedicated filter pill in 按服务商分组筛选 counts configured local providers
    const filterGroup = screen.getByRole("group", { name: "按服务商分组筛选" });
    const localPill = within(filterGroup).getByRole("button", { name: /本地部署/ });
    expect(localPill.textContent).toContain("1");

    // Switching to 本地部署 filter shows guide banner, CTA button, and existing local provider
    fireEvent.click(localPill);
    expect(localPill.getAttribute("data-active")).toBe("true");
    const banner = screen.getByTestId("models-local-guide-banner");
    expect(banner.textContent).toContain("64K");
    expect(screen.getByText("本机 Ollama")).toBeTruthy();

    // Clicking banner primary CTA opens local modal
    fireEvent.click(within(banner).getByRole("button", { name: "添加本地部署服务商" }));
    expect(screen.getByRole("dialog", { name: "添加本地部署服务商" })).toBeTruthy();
  });

  it("5b: renders wide 2-column Local Deployment Modal without nousresearch.com or wrapped raw URLs, highlights selected preset, and keeps custom modal compact", () => {
    renderModels();

    // Open Local Deployment Modal via toolbar quick button
    fireEvent.click(screen.getByTestId("models-toolbar-local-btn"));
    const localDialog = screen.getByRole("dialog", { name: "添加本地部署服务商" });
    expect(localDialog.getAttribute("data-layout")).toBe("local-two-column");

    const localWithin = within(localDialog);
    // Clean Chinese doc buttons without raw wrapped URL text or upstream nousresearch.com link
    expect(localDialog.textContent).not.toContain("nousresearch.com");
    expect(localDialog.textContent).not.toContain(HERMES_CONTEXT_REQUIREMENTS_URL);

    const openDocLink = localWithin.getByRole("link", { name: /打开快速上手文档/ });
    expect(openDocLink.getAttribute("href")).toBe(HERMES_CONTEXT_REQUIREMENTS_URL);
    fireEvent.click(openDocLink);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(HERMES_CONTEXT_REQUIREMENTS_URL);
    expect(localWithin.getByRole("button", { name: /复制文档链接/ })).toBeTruthy();

    // 2x2 engine preset cards prefill form and highlight active selection
    const presetGroup = localWithin.getByLabelText("常用本地部署端点");
    const ollamaCard = within(presetGroup).getByRole("button", { name: /Ollama/ });
    const lmStudioCard = within(presetGroup).getByRole("button", { name: /LM Studio/ });
    expect(ollamaCard.getAttribute("data-selected")).toBeNull();

    fireEvent.click(ollamaCard);
    expect(ollamaCard.getAttribute("data-selected")).toBe("true");
    expect(ollamaCard.getAttribute("aria-pressed")).toBe("true");
    expect(lmStudioCard.getAttribute("data-selected")).toBeNull();
    expect((localWithin.getByLabelText("名称") as HTMLInputElement).value).toBe("Ollama");
    expect((localWithin.getByLabelText("Base URL") as HTMLInputElement).value).toBe("http://127.0.0.1:11434/v1");
    expect((localWithin.getByLabelText("上下文窗口") as HTMLInputElement).value).toBe("65536");

    // Switching preset moves highlight cleanly
    fireEvent.click(lmStudioCard);
    expect(lmStudioCard.getAttribute("data-selected")).toBe("true");
    expect(ollamaCard.getAttribute("data-selected")).toBeNull();

    // Close local modal, verify plain custom provider modal stays compact single-column
    fireEvent.click(localWithin.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByTitle(/添加自定义服务商/));
    const customDialog = screen.getByRole("dialog", { name: "添加自定义服务商" });
    expect(customDialog.getAttribute("data-layout")).toBe("custom-single-column");
  });
});
