// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderPreset } from "@/lib/provider-catalog";
import { ImageGenPanel } from "./settings-image-gen-panel";

const mutateAsync = vi.fn();
const revealEnv = vi.fn();
const listProviderModels = vi.fn();

vi.mock("@/hooks/use-config", () => ({
  useSaveConfig: () => ({ mutateAsync, isPending: false }),
}));
vi.mock("@/hooks/use-env", () => ({
  useRevealEnv: () => ({ mutateAsync: revealEnv }),
}));
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ listProviderModels }) }));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: ResizeObserverStub });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: () => undefined });
});

beforeEach(() => {
  mutateAsync.mockReset().mockResolvedValue({ ok: true });
  revealEnv.mockReset();
  listProviderModels.mockReset();
});
afterEach(cleanup);

const relay: ProviderPreset = {
  id: "custom:my-relay",
  name: "My Relay",
  vendor: "自定义",
  region: "cn",
  baseUrl: "https://relay.example/v1",
  apiMode: "codex_responses",
  transport: "codex_responses",
  apiKeyLabel: "API Key",
  defaultModel: "gpt-5.6-sol",
  models: [{ id: "gpt-5.6-sol" }],
  isCustom: true,
};

const config = {
  model: { provider: "custom:my-relay", default: "gpt-5.6-sol" },
  providers: { "my-relay": { name: "My Relay", base_url: "https://relay.example/v1", key_env: "RELAY_KEY" } },
};

describe("ImageGenPanel", () => {
  it("saves a relay as the image backend with the model the user typed", async () => {
    render(<ImageGenPanel config={config} customProviders={[relay]} envVars={{}} />);
    fireEvent.change(screen.getByLabelText("生图服务"), { target: { value: "custom:my-relay" } });
    const modelInput = screen.getByRole("combobox", { name: "生图模型" });
    fireEvent.change(modelInput, { target: { value: "gpt-image-2.5-flare" } });
    fireEvent.keyDown(modelInput, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "保存生图服务" }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0].image_gen).toEqual({
      provider: "openai",
      openai: { provider: "custom:my-relay", base_url: "", key_env: "", model: "gpt-image-2.5-flare" },
    });
    expect(await screen.findByText("✓ 已保存，新对话中生效")).toBeTruthy();
  });

  it("discovers image models through the relay's saved key_env without exposing it", async () => {
    revealEnv.mockResolvedValue({ value: "secret" });
    listProviderModels.mockResolvedValue({ ok: true, models: ["gpt-5.6-sol", "gpt-image-2", "gpt-image-2.6-flare"] });
    render(
      <ImageGenPanel
        config={{ ...config, image_gen: { provider: "openai", openai: { provider: "custom:my-relay" } } }}
        customProviders={[relay]}
        envVars={{}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    expect(await screen.findByText("找到 2 个生图模型")).toBeTruthy();
    expect(revealEnv).toHaveBeenCalledWith("RELAY_KEY");
    expect(listProviderModels).toHaveBeenCalledWith({
      provider: "custom:my-relay",
      base_url: "https://relay.example/v1",
      api_key: "secret",
    });
  });

  it("leaves a backend managed in config.yaml untouched", () => {
    render(<ImageGenPanel config={{ image_gen: { provider: "fal" } }} customProviders={[relay]} envVars={{}} />);
    expect((screen.getByLabelText("生图服务") as HTMLSelectElement).value).toBe("other:fal");
    expect((screen.getByRole("button", { name: "保存生图服务" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("warns when the official API is chosen without OPENAI_API_KEY and points to /env-vars", () => {
    render(<ImageGenPanel config={{}} customProviders={[]} envVars={{}} />);
    fireEvent.change(screen.getByLabelText("生图服务"), { target: { value: "openai" } });
    expect(screen.getByText(/还没有设置 OPENAI_API_KEY/)).toBeTruthy();
    expect(screen.getByText(/\/env-vars/)).toBeTruthy();
    expect(screen.queryByText(/主模型 → 高级环境变量/)).toBeNull();
  });
});
