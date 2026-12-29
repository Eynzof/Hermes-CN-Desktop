// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";
import { ModelsContextRoute } from "./models-context";

const mocks = vi.hoisted(() => ({
  configByProfile: {} as Record<string, Record<string, unknown>>,
  patchConfig: vi.fn(),
}));

vi.mock("@/hooks/use-config", async () => {
  const { useAtomValue: readAtom } = await import("jotai");
  const { activeProfileAtom: profileAtom } = await import("@/stores/ui");
  return {
    useConfig: (_enabled?: boolean, profileOverride?: string | null) => {
      const active = readAtom(profileAtom);
      const profile = profileOverride?.trim() || active;
      return { data: mocks.configByProfile[profile] ?? {}, isLoading: false };
    },
    useConfigSchema: () => ({ data: { fields: {}, category_order: [] } }),
    usePatchConfig: () => ({ mutateAsync: mocks.patchConfig, isPending: false }),
  };
});
vi.mock("@/hooks/use-models-hub-meta", () => ({
  useModelsHubMeta: () => ({ sub: "模型设置", counts: {} }),
}));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: { providers: [] } }),
}));

beforeEach(() => {
  mocks.configByProfile = {
    default: {},
    "profile-a": { compression: { protect_last_n: 20, threshold: 0.8 } },
    "profile-b": { compression: { protect_last_n: 20, threshold: 0.8 } },
  };
  mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ModelsContextRoute protect_last_n validation, default & profile isolation (T1-9 / P2-10)", () => {
  it("defaults protect_last_n to Core's 20 and rejects blank input instead of saving 0", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ModelsContextRoute />
        </MemoryRouter>
      </JotaiProvider>,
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

  it("isolates unsaved protect_last_n=0 on first commit when switching between two profiles both configured to 20", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "profile-a");

    const layoutProtectValuesOnB: string[] = [];
    let rootEl!: HTMLElement;
    function LayoutCommitObserver() {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "profile-b") {
          const input = rootEl.querySelector('input[aria-label="保护最近消息数"]') as HTMLInputElement | null;
          layoutProtectValuesOnB.push(input?.value ?? "");
        }
      }, [active]);
      return null;
    }

    const { container } = render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ModelsContextRoute />
          <LayoutCommitObserver />
        </MemoryRouter>
      </JotaiProvider>,
    );
    rootEl = container;

    const inputA = screen.getByLabelText("保护最近消息数") as HTMLInputElement;
    expect(inputA.value).toBe("20");
    fireEvent.change(inputA, { target: { value: "0" } });
    expect(inputA.value).toBe("0");

    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });

    // First committed frame of Profile B must show 20, never Profile A's unsaved 0.
    expect(layoutProtectValuesOnB.length).toBeGreaterThan(0);
    expect(layoutProtectValuesOnB[0]).toBe("20");
  });
});
