// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HashRouter, Route, Routes, useNavigate } from "react-router-dom";
import { ModelOnboardingDialog } from "@/components/app-shell/model-onboarding-dialog";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";

let config: Record<string, unknown> = {};
let catalog = BUILTIN_PROVIDER_CATALOG;
const save = vi.fn();
const modelInfo = { model: "", provider: "", effective_context_length: 0 };
const envVars = {};

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: config, isLoading: false }),
  useModelInfo: () => ({ data: modelInfo, isLoading: false, isError: false }),
  useSaveConfig: () => ({ mutate: save }),
}));
vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: envVars, isLoading: false }),
  useSetEnv: () => ({}),
  useDeleteEnv: () => ({}),
  useRevealEnv: () => ({}),
}));
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ setRuntimeModel: vi.fn() }) }));
vi.mock("@/hooks/use-provider-models", () => ({ useProviderModels: () => ({}) }));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog, message: "" }),
}));
vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [], isLoading: false }),
  useDisconnectOAuth: () => ({}),
}));
vi.mock("@/hooks/use-moa-config", () => ({ useMoaConfig: () => ({}) }));

function ProviderSettingsLink() {
  const navigate = useNavigate();
  return (
    <button onClick={() => navigate("/models#provider-kimi-for-coding")}>
      去设置 Kimi
    </button>
  );
}

function desktopRoutes() {
  return (
    <HashRouter>
      <ConfirmProvider>
        <ModelOnboardingDialog />
        <ProviderSettingsLink />
        <Routes>
          <Route path="/" element={<div>工作台</div>} />
          <Route path="/models" element={<ModelsSection />} />
        </Routes>
      </ConfirmProvider>
    </HashRouter>
  );
}

function renderDesktopRoutes() {
  const view = render(desktopRoutes());
  return () => view.rerender(desktopRoutes());
}

async function expectSelectedProvider(providerId: string) {
  const provider = BUILTIN_PROVIDER_CATALOG.providers.find((entry) => entry.id === providerId)!;
  await waitFor(() => {
    expect(document.getElementById(`provider-${providerId}`)?.getAttribute("data-active")).toBe("true");
    expect(screen.getByLabelText(provider.apiKeyLabel)).toBeTruthy();
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe(provider.baseUrl);
  });
}

beforeEach(() => {
  window.history.replaceState(null, "", "/index.html#/");
  window.sessionStorage.clear();
  config = {};
  catalog = BUILTIN_PROVIDER_CATALOG;
  save.mockImplementation((next, options) => {
    config = next;
    modelInfo.model = next.model.default;
    modelInfo.provider = next.model.provider;
    return options.onSuccess();
  });
  modelInfo.model = "";
  modelInfo.provider = "";
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("桌面模型页的 HashRouter 深链", () => {
  it("首次配置模型选中 DeepSeek，并显示其密钥字段和官方地址", async () => {
    renderDesktopRoutes();
    fireEvent.click(screen.getByRole("button", { name: "配置模型" }));
    await expectSelectedProvider("deepseek");
    expect(screen.queryByLabelText("COMPSHARE_API_KEY")).toBeNull();
  });

  it("读取直接深链，并在模型页未卸载时响应去设置的供应商变化", async () => {
    window.history.replaceState(null, "", "/index.html#/models#provider-deepseek");
    renderDesktopRoutes();
    await expectSelectedProvider("deepseek");
    fireEvent.click(screen.getByRole("button", { name: "去设置 Kimi" }));
    await expectSelectedProvider("kimi-for-coding");
    expect(document.getElementById("provider-deepseek")?.getAttribute("data-active")).toBe("false");
  });

  it("从引导添加服务商后保留最新编辑选择，重新打开相同深链仍可定位", async () => {
    const refresh = renderDesktopRoutes();
    fireEvent.click(screen.getByRole("button", { name: "配置模型" }));
    await expectSelectedProvider("deepseek");

    for (const name of ["alpha", "beta"]) {
      fireEvent.click(screen.getByTitle(/添加自定义服务商/));
      const dialog = within(screen.getByRole("dialog", { name: "添加自定义服务商" }));
      const url = `https://${name}.example/v1`;
      fireEvent.change(dialog.getByLabelText("名称", { exact: true }), { target: { value: name } });
      fireEvent.change(dialog.getByLabelText("Base URL"), { target: { value: url } });
      const model = dialog.getByRole("combobox");
      fireEvent.change(model, { target: { value: "new-model" } });
      fireEvent.keyDown(model, { key: "Enter" });
      fireEvent.click(dialog.getByRole("button", { name: "添加并选中" }));
      await waitFor(() => {
        expect(modelInfo.provider).toBe(`custom:${name}-example`);
        expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe(url);
        expect(document.getElementById(`provider-custom:${name}-example`)?.dataset.active).toBe("true");
      });
    }

    catalog = { ...catalog, providers: catalog.providers.filter((p) => p.id !== "cp.compshare.cn") };
    refresh();
    expect(document.getElementById("provider-cp.compshare.cn")).toBeNull();
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe("https://beta.example/v1");

    const kimi = screen.getByRole("button", { name: "去设置 Kimi" });
    fireEvent.click(kimi);
    await expectSelectedProvider("kimi-for-coding");
    fireEvent.click(document.getElementById("provider-deepseek")!);
    await expectSelectedProvider("deepseek");
    fireEvent.click(kimi);
    await expectSelectedProvider("kimi-for-coding");
  });

  it("等待深链目标出现，即使刷新前后的服务商数量相同", async () => {
    const providers = BUILTIN_PROVIDER_CATALOG.providers;
    catalog = { ...catalog, providers: providers.filter((p) => p.id !== "kimi-for-coding") };
    window.history.replaceState(null, "", "/index.html#/models#provider-kimi-for-coding");
    const refresh = renderDesktopRoutes();
    expect(document.getElementById("provider-kimi-for-coding")).toBeNull();
    catalog = { ...catalog, providers: providers.filter((p) => p.id !== "deepseek") };
    refresh();
    await expectSelectedProvider("kimi-for-coding");
  });

  it("没有深链时仍选中用户当前配置的供应商", async () => {
    modelInfo.provider = "cp.compshare.cn";
    modelInfo.model = "test-model";
    window.history.replaceState(null, "", "/index.html#/models");
    renderDesktopRoutes();
    await expectSelectedProvider("cp.compshare.cn");
  });
});
