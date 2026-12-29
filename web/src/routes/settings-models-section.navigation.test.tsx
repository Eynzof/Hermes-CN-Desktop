// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OAuthProvider } from "@hermes/protocol";
import { HashRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsAuxiliaryRoute } from "./models-auxiliary";
import { ModelsSection } from "./settings-models-section";

const oauthProviders: OAuthProvider[] = [];
const getModelOptions = vi.fn();
let config: Record<string, unknown> = {};
let catalog = BUILTIN_PROVIDER_CATALOG;
const saveConfig = vi.fn();
const modelInfo = { model: "", provider: "", effective_context_length: 0 };
const envVars = {};

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: config, isLoading: false }),
  useModelInfo: () => ({ data: modelInfo, isLoading: false, isError: false }),
  useSaveConfig: () => ({ mutate: saveConfig }),
  usePatchConfig: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue({ ok: true }), isPending: false }),
}));
vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: envVars, isLoading: false }),
  useSetEnv: () => ({ mutateAsync: vi.fn().mockResolvedValue({ ok: true }) }),
  useDeleteEnv: () => ({}),
  useRevealEnv: () => ({}),
}));
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ getModelOptions, setRuntimeModel: vi.fn() }) }));
vi.mock("@/hooks/use-provider-models", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-provider-models")>(),
  useProviderModels: () => ({}),
}));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog, message: "" }),
}));
vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: oauthProviders, isLoading: false }),
  useDisconnectOAuth: () => ({}),
}));
vi.mock("@/hooks/use-moa-config", () => ({ useMoaConfig: () => ({}) }));

function ProviderSettingsLink() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate("/models#provider-deepseek")}>
        去设置 DeepSeek
      </button>
      <button onClick={() => navigate("/models#provider-kimi-for-coding")}>
        去设置 Kimi
      </button>
    </>
  );
}

function desktopRoutes(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <HashRouter>
        <ConfirmProvider>
          <ProviderSettingsLink />
          <Routes>
            <Route path="/" element={<div>工作台</div>} />
            <Route path="/models" element={<ModelsSection />} />
            <Route path="/models/auxiliary" element={<ModelsAuxiliaryRoute />} />
            <Route path="/subscriptions" element={<div data-testid="subscriptions-redirect-target">订阅页</div>} />
          </Routes>
        </ConfirmProvider>
      </HashRouter>
    </QueryClientProvider>
  );
}

function renderDesktopRoutes() {
  const client = new QueryClient();
  const view = render(desktopRoutes(client));
  return () => view.rerender(desktopRoutes(client));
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
  oauthProviders.length = 0;
  getModelOptions.mockReset();
  window.history.replaceState(null, "", "/index.html#/");
  window.sessionStorage.clear();
  saveConfig.mockClear();
  config = {};
  catalog = BUILTIN_PROVIDER_CATALOG;
  saveConfig.mockImplementation((next, options) => {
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
    fireEvent.click(screen.getByRole("button", { name: "去设置 DeepSeek" }));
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
    fireEvent.click(screen.getByRole("button", { name: "去设置 DeepSeek" }));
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
      fireEvent.click(dialog.getByRole("button", { name: "添加并使用" }));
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

describe("订阅深链与模型页解耦", () => {
  it("访问 /models#provider-nous 自动重定向到 /subscriptions#provider-nous，且模型页不渲染 OAuth 登录块", async () => {
    oauthProviders.push({ id: "nous", name: "Nous Portal", flow: "device_code", status: { logged_in: false } });
    window.history.replaceState(null, "", "/index.html#/models#provider-nous");
    renderDesktopRoutes();
    expect(await screen.findByTestId("subscriptions-redirect-target")).toBeTruthy();
    expect(window.location.hash).toContain("/subscriptions#provider-nous");
  });

  it("模型页仅展示 API Key / 本地部署管理，不渲染 OAuth 区块，且保留前往订阅的入口", async () => {
    oauthProviders.push({ id: "google-ai-ultra", name: "Google AI Ultra", flow: "pkce", status: { logged_in: true } });
    window.history.replaceState(null, "", "/index.html#/models");
    renderDesktopRoutes();
    expect(await screen.findByText(/前往「账号订阅」/)).toBeTruthy();
    expect(screen.queryByText("OAuth 登录")).toBeNull();
    expect(document.getElementById("provider-nous")).toBeNull();
    expect(screen.getByText("按月套餐（API Key）")).toBeTruthy();
  });
});

it("创建自定义服务商时可选 Responses，默认仍是 OpenAI 兼容", async () => {
  window.history.replaceState(null, "", "/index.html#/models");
  renderDesktopRoutes();
  fireEvent.click(await screen.findByRole("button", { name: /自定义/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "添加自定义服务商" }));
  expect(dialog.getAllByRole("radio")).toHaveLength(3);
  expect(dialog.getByRole("radio", { name: "OpenAI 兼容" }).getAttribute("aria-checked")).toBe("true");
  expect(dialog.getByRole("radio", { name: "Anthropic (Claude Code)" })).toBeTruthy();
  fireEvent.click(dialog.getByRole("radio", { name: "OpenAI Responses" }));

  fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "Responses Test" } });
  fireEvent.change(dialog.getByLabelText("Base URL"), { target: { value: "https://relay.test/v1" } });
  fireEvent.change(dialog.getByLabelText("API Key"), { target: { value: "test" } });
  const model = dialog.getByRole("combobox");
  fireEvent.change(model, { target: { value: "responses-model" } });
  fireEvent.keyDown(model, { key: "Enter" });
  fireEvent.click(dialog.getByRole("button", { name: "添加并使用" }));

  await waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1));
  expect(saveConfig.mock.calls[0][0].providers["custom:relay-test"]).toMatchObject({
    api_mode: "codex_responses",
    transport: "codex_responses",
    model: "responses-model",
  });
});

describe("HashRouter 下智能审批辅助模型深链（P1-8）", () => {
  it("访问 /models/auxiliary?focus=approval 自动选中智能审批任务并滚动定位", async () => {
    window.history.replaceState(null, "", "/index.html#/models/auxiliary?focus=approval");
    renderDesktopRoutes();
    const approvalOption = await screen.findByRole("option", { name: /智能审批/ });
    await waitFor(() => {
      expect(approvalOption.getAttribute("aria-selected")).toBe("true");
    });
  });

  it("访问 /models?section=auxiliary-approval 与兼容旧链接 /models#auxiliary-approval 都能跳转并选中智能审批", async () => {
    window.history.replaceState(null, "", "/index.html#/models?section=auxiliary-approval");
    renderDesktopRoutes();
    await waitFor(() => {
      expect(window.location.hash).toBe("#/models/auxiliary?focus=approval");
    });
    const optionFromQuery = await screen.findByRole("option", { name: /智能审批/ });
    await waitFor(() => {
      expect(optionFromQuery.getAttribute("aria-selected")).toBe("true");
    });
    cleanup();

    window.history.replaceState(null, "", "/index.html#/models#auxiliary-approval");
    renderDesktopRoutes();
    await waitFor(() => {
      expect(window.location.hash).toBe("#/models/auxiliary?focus=approval");
    });
    const optionFromHash = await screen.findByRole("option", { name: /智能审批/ });
    await waitFor(() => {
      expect(optionFromHash.getAttribute("aria-selected")).toBe("true");
    });
  });
});
