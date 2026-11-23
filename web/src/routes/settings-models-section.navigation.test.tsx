// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OAuthProvider } from "@hermes/protocol";
import { HashRouter, Route, Routes, useNavigate } from "react-router-dom";
import { ModelOnboardingDialog } from "@/components/app-shell/model-onboarding-dialog";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";

const oauthProviders: OAuthProvider[] = [];
const getModelOptions = vi.fn();
const config = {};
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
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ getModelOptions }) }));
vi.mock("@/hooks/use-provider-models", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-provider-models")>(),
  useProviderModels: () => ({}),
}));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: BUILTIN_PROVIDER_CATALOG, message: "" }),
}));
vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: oauthProviders, isLoading: false }),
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

function renderDesktopRoutes() {
  render(
    <QueryClientProvider client={new QueryClient()}>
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
    </QueryClientProvider>,
  );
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
    expect(document.getElementById("provider-nous")?.getAttribute("data-active")).toBe("true");
    expect(screen.queryByLabelText("Base URL")).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(getModelOptions).not.toHaveBeenCalled();
  });

  it("账号目录为空时显示空状态", async () => {
    getModelOptions.mockResolvedValue({ providers: [{ slug: "nous", models: [], catalog_state: "empty" }] });
    openPortal(true);
    expect(await screen.findByText("账号没有可用模型")).toBeTruthy();
    expect(screen.queryByLabelText("Nous Portal 账号模型")).toBeNull();
  });

  it("认证失效时提供重新登录入口", async () => {
    getModelOptions.mockResolvedValue({ providers: [{ slug: "nous", models: [], catalog_state: "reauth" }] });
    openPortal(true);
    expect(await screen.findByRole("button", { name: "重新登录" })).toBeTruthy();
    expect(screen.queryByText("账号没有可用模型")).toBeNull();
  });
});

it("创建自定义服务商时可选 Responses，默认仍是 OpenAI 兼容", async () => {
  window.history.replaceState(null, "", "/index.html#/models");
  renderDesktopRoutes();
  fireEvent.click(await screen.findByRole("button", { name: /自定义配置/ }));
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
  fireEvent.click(dialog.getByRole("button", { name: "添加并选中" }));

  expect(saveConfig).toHaveBeenCalledTimes(1);
  expect(saveConfig.mock.calls[0][0].providers["custom:relay-test"]).toMatchObject({
    api_mode: "codex_responses",
    transport: "codex_responses",
    model: "responses-model",
  });
});
