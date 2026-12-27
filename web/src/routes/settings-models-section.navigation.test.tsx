// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OAuthProvider } from "@hermes/protocol";
import { HashRouter, Route, Routes, useNavigate } from "react-router-dom";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { ConfirmProvider } from "@/lib/use-confirm";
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
}));
vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: envVars, isLoading: false }),
  useSetEnv: () => ({}),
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
  it("从能力总览直达辅助模型的视觉分析", async () => {
    window.history.replaceState(null, "", "/index.html#/models#auxiliary-vision");
    renderDesktopRoutes();
    expect(await screen.findByText("图片输入模式")).toBeTruthy();
    expect(screen.getByRole("button", { name: /视觉分析/ }).getAttribute("data-active")).toBe("true");
  });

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

describe("Nous Portal 账号设置", () => {
  function openPortal(loggedIn: boolean) {
    oauthProviders.push({ id: "nous", name: "Nous Portal", flow: "device_code", status: { logged_in: loggedIn } });
    window.history.replaceState(null, "", "/index.html#/models#provider-nous");
    renderDesktopRoutes();
  }

  it("未登录时主列表提供登录入口", async () => {
    openPortal(false);
    expect(await screen.findByRole("button", { name: "登录" })).toBeTruthy();
    await waitFor(() => expect(document.getElementById("provider-nous")?.getAttribute("data-active")).toBe("true"));
    expect(screen.queryByLabelText("Base URL")).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(getModelOptions).not.toHaveBeenCalled();
  });

  it("账号目录为空时显示空状态", async () => {
    getModelOptions.mockResolvedValue({ providers: [{ slug: "nous", models: [], catalog_state: "empty" }] });
    openPortal(true);
    expect(await screen.findByText("这个账号暂无可用模型")).toBeTruthy();
    expect(screen.queryByLabelText("Nous Portal 账号模型")).toBeNull();
  });

  it("认证失效时提供重新登录入口", async () => {
    getModelOptions.mockResolvedValue({ providers: [{ slug: "nous", models: [], catalog_state: "reauth" }] });
    openPortal(true);
    expect(await screen.findByRole("button", { name: "重新登录" })).toBeTruthy();
    expect(screen.queryByText("这个账号暂无可用模型")).toBeNull();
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

  expect(saveConfig).toHaveBeenCalledTimes(1);
  expect(saveConfig.mock.calls[0][0].providers["custom:relay-test"]).toMatchObject({
    api_mode: "codex_responses",
    transport: "codex_responses",
    model: "responses-model",
  });
});
