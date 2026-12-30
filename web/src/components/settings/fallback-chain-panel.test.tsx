// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { FallbackChainPanel } from "./fallback-chain-panel";

afterEach(cleanup);

function renderPanel(rawConfig: Record<string, unknown>, onSave = vi.fn().mockResolvedValue({})) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    onSave,
    ...render(
      <QueryClientProvider client={client}>
        <FallbackChainPanel
          profile="default"
          config={rawConfig}
          rawConfig={rawConfig}
          providers={BUILTIN_PROVIDER_CATALOG.providers}
          envVars={{}}
          currentProviderId="openai"
          onSave={onSave}
        />
      </QueryClientProvider>,
    ),
  };
}

describe("FallbackChainPanel — Prompt-Cache wait threshold (H247 0.5) & StableActionButton (1.11)", () => {
  it("简要说明自动切换、短时限流重试和关闭等待的效果", () => {
    const { container } = renderPanel({ fallback_providers: [] });
    expect(screen.getByText("主模型限流、超时或服务异常时，按下方顺序自动切换备用服务商与模型。")).toBeTruthy();
    expect(screen.getByText(/预计.*恢复.*重试.*「关闭」.*立即切换/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/Prompt Cache|重建上下文|回退项只引用|不会把明文 API Key/);
  });

  it("reads fallback.min_switch_reset_seconds, lets user pick 关闭/30 秒/60 秒/120 秒, and preserves sibling fallback keys on save", async () => {
    const { onSave } = renderPanel({
      fallback_providers: [],
      fallback: {
        min_switch_reset_seconds: 30,
        custom_flag: true,
      },
    });

    expect(screen.getByRole("radio", { name: "30 秒" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "关闭" }).getAttribute("aria-checked")).toBe("false");

    const saveBtn = screen.getByRole("button", { name: "保存回退链" });
    expect(saveBtn.hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "60 秒" }));
    expect(screen.getByRole("radio", { name: "60 秒" }).getAttribute("aria-checked")).toBe("true");
    expect(saveBtn.hasAttribute("disabled")).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() => {
      // Decoupled save (P1-6): changing only wait threshold sends ONLY `fallback` without touching `fallback_providers`.
      expect(onSave).toHaveBeenCalledWith({
        fallback: {
          custom_flag: true,
          min_switch_reset_seconds: 60,
        },
      });
    });
  });

  it("allows saving min_switch_reset_seconds alone even when an untouched legacy row has unsafeMigration (P1-6)", async () => {
    const { onSave } = renderPanel({
      fallback_model: {
        provider: "custom:relay",
        model: "gpt-6.3-astra",
        api_key: "sk-inline-legacy-secret",
        extra_body: { temperature: 0.2 },
      },
      fallback: {
        min_switch_reset_seconds: 0,
      },
    });

    const saveBtn = screen.getByRole("button", { name: "保存回退链" });
    // Initially disabled because unsafe legacy row cannot be auto-migrated
    expect(saveBtn.hasAttribute("disabled")).toBe(true);

    // Changing only wait threshold unlocks saving ONLY `fallback.min_switch_reset_seconds`
    fireEvent.click(screen.getByRole("radio", { name: "120 秒" }));
    expect(saveBtn.hasAttribute("disabled")).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        fallback: {
          min_switch_reset_seconds: 120,
        },
      });
    });
    expect(JSON.stringify(onSave.mock.calls[0])).not.toContain("fallback_providers");
    expect(JSON.stringify(onSave.mock.calls[0])).not.toContain("sk-inline-legacy-secret");
  });

  it("shows custom badge when config has a non-preset positive threshold and uses StableActionButton width locking", () => {
    renderPanel({
      fallback_providers: [],
      fallback: { min_switch_reset_seconds: 45 },
    });

    expect(screen.getByTestId("fallback-cache-wait-custom").textContent).toContain("45 秒");
    const saveBtn = screen.getByRole("button", { name: "保存回退链" });
    expect(saveBtn.getAttribute("data-stable-action-button")).toBe("true");
  });
});
