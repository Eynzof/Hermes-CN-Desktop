// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelsContextRoute } from "./models-context";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  patchConfig: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: mocks.config, isLoading: false }),
  useConfigSchema: () => ({ data: { fields: {}, category_order: [] } }),
  usePatchConfig: () => ({ mutateAsync: mocks.patchConfig, isPending: false }),
}));
vi.mock("@/hooks/use-models-hub-meta", () => ({
  useModelsHubMeta: () => ({ sub: "模型设置", counts: {} }),
}));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: { providers: [] } }),
}));

beforeEach(() => {
  mocks.config = {};
  mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ModelsContextRoute protect_last_n validation & default (T1-9)", () => {
  it("defaults protect_last_n to Core's 20 and rejects blank input instead of saving 0", async () => {
    render(
      <MemoryRouter>
        <ModelsContextRoute />
      </MemoryRouter>,
    );

    const protectInput = screen.getByLabelText("保护最近消息数") as HTMLInputElement;
    expect(protectInput.value).toBe("20");

    // Clearing the field must NOT coerce "" -> 0 and disable tail protection.
    fireEvent.change(protectInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存上下文策略" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("请填写保护最近消息数");
    expect(mocks.patchConfig).not.toHaveBeenCalled();

    // Explicit valid non-negative integer still saves cleanly.
    fireEvent.change(protectInput, { target: { value: "16" } });
    fireEvent.click(screen.getByRole("button", { name: "保存上下文策略" }));
    expect(mocks.patchConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        compression: expect.objectContaining({ protect_last_n: 16 }),
      }),
    );
  });
});
