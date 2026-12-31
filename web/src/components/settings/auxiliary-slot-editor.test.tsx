// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderProbeResult } from "@hermes/protocol";
import {
  isPrivateOrLocalBaseUrl,
  validateAuxiliaryBaseUrl,
} from "@/lib/auxiliary-config";
import { advanceProfileSwitchGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { AuxiliarySlotEditor } from "./auxiliary-slot-editor";

const mocks = vi.hoisted(() => ({
  profile: "default",
  config: {} as Record<string, unknown>,
  patchConfig: vi.fn(),
  probeProvider: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => mocks.profile,
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({
    data: mocks.config,
    isLoading: false,
    refetch: vi.fn().mockResolvedValue({ data: mocks.config }),
  }),
  usePatchConfig: () => ({
    mutateAsync: mocks.patchConfig,
    isPending: false,
  }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: mocks.probeProvider,
  }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({
    catalog: {
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          vendor: "DeepSeek",
          region: "cn",
          baseUrl: "https://api.deepseek.com/v1",
          apiMode: "chat_completions",
          transport: "openai_chat",
          apiKeyLabel: "DEEPSEEK_API_KEY",
          defaultModel: "deepseek-v4-flash",
          models: [{ id: "deepseek-v4-flash" }],
        },
        {
          id: "anthropic",
          name: "Anthropic",
          vendor: "Anthropic",
          region: "global",
          baseUrl: "https://api.anthropic.com",
          apiMode: "anthropic_messages",
          transport: "anthropic_messages",
          apiKeyLabel: "ANTHROPIC_API_KEY",
          defaultModel: "claude-sonnet-4-5",
          models: [{ id: "claude-sonnet-4-5" }],
        },
      ],
    },
  }),
}));

function renderWithProviders(ui: ReactNode, profile = mocks.profile) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  store.set(activeProfileAtom, profile);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <JotaiProvider store={store}>{ui}</JotaiProvider>
    </QueryClientProvider>,
  );
  return { ...view, store, queryClient };
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  mocks.profile = "work";
  mocks.config = {
    auxiliary: {
      vision: {
        provider: "deepseek",
        model: "deepseek-v4-flash",
      },
    },
  };
  mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
  mocks.probeProvider.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("auxiliary-config probe URL & private/Tailscale host helpers", () => {
  it("validates base_url syntax and rejects missing http/https schemes", () => {
    expect(validateAuxiliaryBaseUrl("")).toEqual({ ok: true, url: "" });
    expect(validateAuxiliaryBaseUrl("http://127.0.0.1:11434/v1")).toEqual({
      ok: true,
      url: "http://127.0.0.1:11434/v1",
    });
    expect(validateAuxiliaryBaseUrl("192.168.1.20:11434/v1").ok).toBe(false);
    expect(validateAuxiliaryBaseUrl("ftp://127.0.0.1:21").ok).toBe(false);
    expect(validateAuxiliaryBaseUrl("https://bad host/v1").ok).toBe(false);
  });

  it("matches loopback, RFC1918, Tailscale CGNAT, mDNS, and container hosts while rejecting public boundary IPs", () => {
    for (const url of [
      "http://localhost:11434/v1",
      "http://127.0.0.1:8000/v1",
      "http://127.3.2.1:8000/v1",
      "http://10.0.0.8:8000/v1",
      "http://172.16.0.1:8000/v1",
      "http://172.31.255.254:8000/v1",
      "http://192.168.1.50:11434/v1",
      "http://100.64.0.1:11434/v1",
      "http://100.127.255.254:11434/v1",
      "http://[::ffff:100.64.1.2]:11434/v1",
      "http://ollama.local:11434/v1",
      "http://host.docker.internal:11434/v1",
      "http://host.containers.internal:11434/v1",
      "http://host.lima.internal:11434/v1",
      "http://[::1]:11434/v1",
    ]) {
      expect(isPrivateOrLocalBaseUrl(url), url).toBe(true);
    }

    for (const url of [
      "https://api.deepseek.com/v1",
      "http://100.63.255.255:11434/v1",
      "http://100.128.0.1:11434/v1",
      "http://[::ffff:100.63.255.255]:11434/v1",
      "http://[::ffff:100.128.0.1]:11434/v1",
      "http://172.15.255.255:11434/v1",
      "http://172.32.0.1:11434/v1",
      "https://notdocker.internal/v1",
    ]) {
      expect(isPrivateOrLocalBaseUrl(url), url).toBe(false);
    }
  });
});

describe("AuxiliarySlotEditor one-click connection probe", () => {
  it("probes explicit provider with profile, resolved base_url, optional inline key, and reports model hit vs miss", async () => {
    mocks.probeProvider.mockResolvedValueOnce({
      ok: true,
      latency_ms: 142,
      model_count: 3,
      sample_models: ["deepseek-v4-flash", "deepseek-v4-pro"],
      status_code: 200,
      error: null,
      error_kind: null,
    } satisfies ProviderProbeResult);

    renderWithProviders(<AuxiliarySlotEditor taskId="vision" />);

    const probeBtn = screen.getByTestId("aux-probe-btn-vision");
    expect(probeBtn.textContent).toBe("测试连接");
    fireEvent.click(probeBtn);

    await waitFor(() => expect(mocks.probeProvider).toHaveBeenCalledTimes(1));
    expect(mocks.probeProvider).toHaveBeenCalledWith({
      provider: "deepseek",
      base_url: "https://api.deepseek.com/v1",
      api_mode: "chat_completions",
      profile: "work",
      timeout_ms: 8000,
    });

    const card = await screen.findByTestId("aux-probe-feedback-vision");
    expect(card.getAttribute("data-tone")).toBe("ok");
    expect(card.textContent).toContain("142 ms");
    expect(card.textContent).toContain("可用模型 3 个");
    expect(card.textContent).toContain("模型可用");

    // Edit model to one not returned in list -> clears stale result, next probe shows gentle mismatch warning
    const modelInput = screen.getByRole("combobox", { name: "视觉分析模型" });
    fireEvent.change(modelInput, { target: { value: "qwen-vl-custom" } });
    fireEvent.keyDown(modelInput, { key: "Enter" });
    expect(screen.queryByTestId("aux-probe-feedback-vision")).toBeNull();

    // Type inline API Key and custom relay URL -> passed explicitly to probeProvider
    fireEvent.change(screen.getByPlaceholderText("可选，OpenAI 兼容地址"), {
      target: { value: "https://relay.example.com/v1" },
    });
    fireEvent.change(screen.getByPlaceholderText("可选，留空沿用服务商密钥"), {
      target: { value: "sk-inline-draft-key" },
    });

    mocks.probeProvider.mockResolvedValueOnce({
      ok: true,
      latency_ms: 88,
      model_count: 2,
      sample_models: ["deepseek-v4-flash", "deepseek-v4-pro"],
      status_code: 200,
      error: null,
      error_kind: null,
    } satisfies ProviderProbeResult);

    fireEvent.click(probeBtn);
    await waitFor(() => expect(mocks.probeProvider).toHaveBeenCalledTimes(2));
    expect(mocks.probeProvider).toHaveBeenLastCalledWith({
      provider: "deepseek",
      base_url: "https://relay.example.com/v1",
      api_key: "sk-inline-draft-key",
      api_mode: "chat_completions",
      profile: "work",
      timeout_ms: 8000,
    });

    const warnCard = await screen.findByTestId("aux-probe-feedback-vision");
    expect(warnCard.getAttribute("data-tone")).toBe("warn");
    expect(warnCard.textContent).toContain(
      "接口可连通，但返回列表中未找到 qwen-vl-custom，请核对模型 ID（部分中转站不列出全部模型）",
    );
  });

  it("rejects invalid draft base_url locally without calling probeProvider", async () => {
    renderWithProviders(<AuxiliarySlotEditor taskId="vision" />);

    fireEvent.change(screen.getByPlaceholderText("可选，OpenAI 兼容地址"), {
      target: { value: "192.168.1.50:11434/v1" },
    });
    fireEvent.click(screen.getByTestId("aux-probe-btn-vision"));

    const card = await screen.findByTestId("aux-probe-feedback-vision");
    expect(card.getAttribute("data-tone")).toBe("err");
    expect(card.textContent).toContain("http:// 或 https://");
    expect(mocks.probeProvider).not.toHaveBeenCalled();
  });

  it("shows explicit LAN/local unreachable guidance for Tailscale & private endpoints and classifies auth/protocol errors", async () => {
    mocks.config = {
      auxiliary: {
        vision: {
          provider: "deepseek",
          model: "qwen2.5-vl",
          base_url: "http://100.64.12.8:11434/v1",
        },
      },
    };
    mocks.probeProvider.mockResolvedValueOnce({
      ok: false,
      latency_ms: 5000,
      model_count: 0,
      sample_models: [],
      status_code: null,
      error: "Connection refused",
      error_kind: "network",
    } satisfies ProviderProbeResult);

    renderWithProviders(<AuxiliarySlotEditor taskId="vision" />);
    fireEvent.click(screen.getByTestId("aux-probe-btn-vision"));

    const lanCard = await screen.findByTestId("aux-probe-feedback-vision");
    expect(lanCard.getAttribute("data-tone")).toBe("err");
    expect(lanCard.textContent).toContain(
      "无法连上局域网/本机服务，请确认目标设备已开机、监听地址与端口正确（已自动绕过代理直连）",
    );
    expect(lanCard.textContent).toContain("http://100.64.12.8:11434/v1");

    // Auth failure
    fireEvent.change(screen.getByPlaceholderText("可选，OpenAI 兼容地址"), {
      target: { value: "https://api.deepseek.com/v1" },
    });
    mocks.probeProvider.mockResolvedValueOnce({
      ok: false,
      latency_ms: 120,
      model_count: 0,
      sample_models: [],
      status_code: 401,
      error: "API key rejected (HTTP 401)",
      error_kind: "auth",
    } satisfies ProviderProbeResult);
    fireEvent.click(screen.getByTestId("aux-probe-btn-vision"));
    const authCard = await screen.findByTestId("aux-probe-feedback-vision");
    expect(authCard.textContent).toContain("鉴权失败");
    expect(authCard.textContent).toContain("401");

    // Protocol mismatch (404)
    mocks.probeProvider.mockResolvedValueOnce({
      ok: false,
      latency_ms: 95,
      model_count: 0,
      sample_models: [],
      status_code: 404,
      error: "HTTP 404",
      error_kind: "http",
    } satisfies ProviderProbeResult);
    fireEvent.click(screen.getByTestId("aux-probe-btn-vision"));
    const protoCard = await screen.findByTestId("aux-probe-feedback-vision");
    expect(protoCard.textContent).toContain("接口地址或协议不匹配");
  });

  it("prevents re-entry while probing and isolates late probe results across profile switches", async () => {
    let resolveProbe!: (res: ProviderProbeResult) => void;
    mocks.probeProvider.mockImplementationOnce(
      () =>
        new Promise<ProviderProbeResult>((resolve) => {
          resolveProbe = resolve;
        }),
    );

    const { store } = renderWithProviders(<AuxiliarySlotEditor taskId="vision" />, "work");
    const probeBtn = screen.getByTestId("aux-probe-btn-vision") as HTMLButtonElement;

    fireEvent.click(probeBtn);
    await waitFor(() => expect(probeBtn.disabled).toBe(true));

    // Clicking again while in-flight must not trigger a second call
    fireEvent.click(probeBtn);
    expect(mocks.probeProvider).toHaveBeenCalledTimes(1);

    // Switch profile while probe is still pending -> late response must be dropped by isScopeActive
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "personal");
    });

    await act(async () => {
      resolveProbe({
        ok: true,
        latency_ms: 55,
        model_count: 1,
        sample_models: ["deepseek-v4-flash"],
        status_code: 200,
        error: null,
        error_kind: null,
      });
      await Promise.resolve();
    });

    expect(screen.queryByTestId("aux-probe-feedback-vision")).toBeNull();
  });

  it("handles auto mode cleanly: tests main model when resolved, or disables with clear guidance when unresolved", async () => {
    // 1. Unresolved main model -> disabled with clear guidance, zero empty probe calls
    mocks.config = { auxiliary: { title_generation: { provider: "auto" } } };
    renderWithProviders(<AuxiliarySlotEditor taskId="title_generation" />);

    const disabledBtn = screen.getByTestId("aux-probe-btn-title_generation") as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);
    expect(screen.getByTestId("aux-probe-auto-hint-title_generation").textContent).toContain(
      "当前自动跟随主模型，切到指定服务商后可单独测连通",
    );
    fireEvent.click(disabledBtn);
    expect(mocks.probeProvider).not.toHaveBeenCalled();

    // 2. Main model configured -> offers "测试当前主模型连接" and probes primary provider
    cleanup();
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      auxiliary: { title_generation: { provider: "auto" } },
    };
    mocks.probeProvider.mockResolvedValueOnce({
      ok: true,
      latency_ms: 118,
      model_count: 4,
      sample_models: ["deepseek-v4-flash"],
      status_code: 200,
      error: null,
      error_kind: null,
    } satisfies ProviderProbeResult);

    renderWithProviders(<AuxiliarySlotEditor taskId="title_generation" />);
    const mainProbeBtn = screen.getByTestId("aux-probe-btn-title_generation") as HTMLButtonElement;
    expect(mainProbeBtn.disabled).toBe(false);
    expect(mainProbeBtn.textContent).toBe("测试当前主模型连接");

    fireEvent.click(mainProbeBtn);
    await waitFor(() => expect(mocks.probeProvider).toHaveBeenCalledTimes(1));
    expect(mocks.probeProvider).toHaveBeenCalledWith({
      provider: "deepseek",
      base_url: "https://api.deepseek.com/v1",
      api_mode: "chat_completions",
      profile: "work",
      timeout_ms: 8000,
    });

    const okCard = await screen.findByTestId("aux-probe-feedback-title_generation");
    expect(okCard.getAttribute("data-tone")).toBe("ok");
    expect(okCard.textContent).toContain("主模型连接成功");
    expect(okCard.textContent).toContain("118 ms");
  });

  it("propagates slot api_mode for review slot and redacts inline api_key if RPC rejects with secret", async () => {
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          api_mode: "anthropic_messages",
        },
      },
    };
    mocks.probeProvider.mockRejectedValueOnce(new Error("失败：sk-super-secret-999 无效"));

    renderWithProviders(<AuxiliarySlotEditor taskId="review" />);
    fireEvent.change(screen.getByPlaceholderText("可选，留空沿用服务商密钥"), {
      target: { value: "sk-super-secret-999" },
    });
    fireEvent.click(screen.getByTestId("aux-probe-btn-review"));

    await waitFor(() => expect(mocks.probeProvider).toHaveBeenCalledTimes(1));
    expect(mocks.probeProvider).toHaveBeenCalledWith({
      provider: "deepseek",
      base_url: "https://api.deepseek.com/v1",
      api_key: "sk-super-secret-999",
      api_mode: "anthropic_messages",
      profile: "work",
      timeout_ms: 8000,
    });

    const errCard = await screen.findByTestId("aux-probe-feedback-review");
    expect(errCard.getAttribute("data-tone")).toBe("err");
    expect(errCard.textContent).not.toContain("sk-super-secret-999");
  });
});
