// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import {
  readHideCommunityRecommendations,
  writeHideCommunityRecommendations,
} from "@/lib/recommendations";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
} from "@/lib/remote-config";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";
import { SecuritySection } from "./settings-sections/general-and-approval";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  envVars: {} as Record<string, any>,
  modelInfo: { model: "claude-opus-5-6", provider: "packycode", effective_context_length: 1_000_000 },
  openExternalUrl: vi.fn(),
  reportPromoClick: vi.fn(),
  refetch: vi.fn(),
  saveMutate: vi.fn(),
  saveMutateAsync: vi.fn().mockResolvedValue({ ok: true }),
  setEnvMutate: vi.fn(),
  setEnvMutateAsync: vi.fn().mockResolvedValue({ ok: true }),
  deleteEnvMutate: vi.fn(),
  deleteEnvMutateAsync: vi.fn().mockResolvedValue({ ok: true }),
  revealEnvMutateAsync: vi.fn(),
  probeProvider: vi.fn(),
  listProviderModels: vi.fn(),
  setRuntimeModel: vi.fn(),
  getModelOptions: vi.fn(),
  emptyOAuth: [] as any[],
  moaEmpty: {},
  schemaEmpty: { category_order: [], fields: {} },
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: mocks.config, isLoading: false, isError: false, refetch: mocks.refetch }),
  useConfigSchema: () => ({ data: mocks.schemaEmpty, isLoading: false }),
  useConfigDefaults: () => ({ data: undefined, isLoading: false }),
  useModelInfo: () => ({ data: mocks.modelInfo, isLoading: false, isError: false }),
  useSaveConfig: () => ({ mutate: mocks.saveMutate, mutateAsync: mocks.saveMutateAsync, isPending: false }),
}));

vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: mocks.envVars, isLoading: false, isError: false, refetch: mocks.refetch }),
  useSetEnv: () => ({ mutate: mocks.setEnvMutate, mutateAsync: mocks.setEnvMutateAsync }),
  useDeleteEnv: () => ({ mutate: mocks.deleteEnvMutate, mutateAsync: mocks.deleteEnvMutateAsync }),
  useRevealEnv: () => ({ mutateAsync: mocks.revealEnvMutateAsync }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: mocks.probeProvider,
    listProviderModels: mocks.listProviderModels,
    setRuntimeModel: mocks.setRuntimeModel,
    getModelOptions: mocks.getModelOptions,
  }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: mocks.emptyOAuth, isLoading: false }),
  useDisconnectOAuth: () => ({}),
}));

vi.mock("@/hooks/use-yolo-mode", () => ({
  isYoloModeSupported: () => false,
  useYoloMode: () => ({ data: { enabled: false, effective: false } }),
  useSetYoloMode: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-moa-config", () => ({ useMoaConfig: () => ({ data: mocks.moaEmpty }) }));
vi.mock("@/components/onboarding/local-discovery-card", () => ({ LocalDiscoveryCard: () => null }));
vi.mock("@/components/artifacts/artifact-sandbox-setting", () => ({ ArtifactSandboxOfflineSetting: () => null }));
vi.mock("./settings-oauth-section", () => ({ OAuthProvidersSection: () => null }));
vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mocks.openExternalUrl(...args),
}));
vi.mock("@/lib/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/telemetry")>();
  return {
    ...actual,
    reportPromoClick: (...args: unknown[]) => mocks.reportPromoClick(...args),
  };
});

function renderWithProviders(node: React.ReactNode, store = createStore()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/models"]}>
          <ConfirmProvider>{node}</ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  __resetUiStoreForTests({});
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  mocks.openExternalUrl.mockReset();
  mocks.reportPromoClick.mockReset();
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  localStorage.clear();
});

describe("ModelsSection & SecuritySection community promo toggle and brand isolation", () => {
  it("hides models.header_banner and partner promo badges when global switch is OFF and falls back to plain websiteUrl", () => {
    const packy = BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === "packycode")!;
    expect(packy.promotion?.url).toBeTruthy();
    expect(packy.websiteUrl).toBeTruthy();

    // Default ON: banner and partner badges visible, website button uses promotion.url
    const first = renderWithProviders(<ModelsSection />);
    expect(screen.getByTestId("placement-slot-models.header_banner")).toBeTruthy();
    expect(screen.getAllByText("合作").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTitle(`打开 ${packy.name} 官网`));
    expect(mocks.reportPromoClick).toHaveBeenCalledWith("packycode");
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(packy.promotion!.url);

    first.unmount();
    mocks.openExternalUrl.mockReset();
    mocks.reportPromoClick.mockReset();

    // Toggle global switch OFF: banner & all "合作" badges disappear, website button falls back to plain websiteUrl!
    writeHideCommunityRecommendations(true);
    renderWithProviders(<ModelsSection />);
    expect(screen.queryByTestId("placement-slot-models.header_banner")).toBeNull();
    expect(screen.queryAllByText("合作")).toHaveLength(0);

    fireEvent.click(screen.getByTitle(`打开 ${packy.name} 官网`));
    expect(mocks.reportPromoClick).not.toHaveBeenCalled();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(packy.websiteUrl);
  });

  it("hides models.header_banner, partner promo badges, and SecuritySection toggle on Enterprise / Pure builds", () => {
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });
    renderWithProviders(
      <>
        <ModelsSection />
        <SecuritySection showHeading={false} />
      </>,
    );
    expect(screen.queryByTestId("placement-slot-models.header_banner")).toBeNull();
    expect(screen.queryAllByText("合作")).toHaveLength(0);
    expect(screen.queryByText("显示社区服务商推荐")).toBeNull();
  });

  it("renders '显示社区服务商推荐' toggle in SecuritySection and persists OFF across storage layers", () => {
    renderWithProviders(<SecuritySection showHeading={false} />);
    const rowLabel = screen.getByText("显示社区服务商推荐");
    const rowEl = rowLabel.closest("[class]")?.parentElement?.parentElement;
    expect(rowEl).toBeTruthy();

    // Click the "关闭" button in the community recommendations row (2nd "关闭" button after telemetry)
    const offButtons = screen.getAllByRole("button", { name: "关闭" });
    fireEvent.click(offButtons[offButtons.length - 1]!);
    expect(readHideCommunityRecommendations()).toBe(true);
  });
});
