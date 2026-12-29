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
  it("reads fallback.min_switch_reset_seconds, lets user pick 关闭/30 秒/60 秒/120 秒, and preserves sibling fallback keys on save", async () => {
    const { onSave } = renderPanel({
      fallback_providers: [],
      fallback: {
        min_switch_reset_seconds: 30,
        custom_flag: true,
      },
    });

    expect(screen.getByText(/Prompt Cache/)).toBeTruthy();
    expect(screen.getByRole("radio", { name: "30 秒" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "关闭" }).getAttribute("aria-checked")).toBe("false");

    const saveBtn = screen.getByRole("button", { name: "保存回退链" });
    expect(saveBtn.hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "60 秒" }));
    expect(screen.getByRole("radio", { name: "60 秒" }).getAttribute("aria-checked")).toBe("true");
    expect(saveBtn.hasAttribute("disabled")).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        fallback_providers: [],
        fallback: {
          custom_flag: true,
          min_switch_reset_seconds: 60,
        },
      });
    });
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
