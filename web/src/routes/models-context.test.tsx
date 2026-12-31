// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";
import s from "@/components/settings/capability-hub.module.css";
import { ModelsContextRoute } from "./models-context";

const mocks = vi.hoisted(() => ({
  configByProfile: {} as Record<string, Record<string, unknown>>,
  modelInfoByProfile: {} as Record<string, Record<string, unknown>>,
  patchConfig: vi.fn(),
  refetchConfig: vi.fn(),
}));

vi.mock("@/hooks/use-config", async () => {
  const { useAtomValue: readAtom } = await import("jotai");
  const { activeProfileAtom: profileAtom } = await import("@/stores/ui");
  return {
    useConfig: (_enabled?: boolean, profileOverride?: string | null) => {
      const active = readAtom(profileAtom);
      const profile = profileOverride?.trim() || active;
      return {
        data: mocks.configByProfile[profile] ?? {},
        isLoading: false,
        refetch: () => mocks.refetchConfig(profile),
      };
    },
    useModelInfo: (profileOverride?: string | null) => {
      const active = readAtom(profileAtom);
      const profile = profileOverride?.trim() || active;
      return {
        data: mocks.modelInfoByProfile[profile] ?? {},
        isLoading: false,
        refetch: vi.fn().mockResolvedValue({ data: mocks.modelInfoByProfile[profile] ?? {} }),
      };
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
    "profile-a": { compression: { protect_last_n: 20, threshold: 0.8 }, model_context_length: 65536 },
    "profile-b": { compression: { protect_last_n: 20, threshold: 0.8 }, model_context_length: 0 },
  };
  mocks.modelInfoByProfile = {
    default: {
      model: "deepseek-chat",
      provider: "deepseek",
      auto_context_length: 128000,
      config_context_length: 0,
      effective_context_length: 128000,
    },
    "profile-a": {
      model: "local-qwen",
      provider: "custom:local",
      auto_context_length: 32768,
      config_context_length: 65536,
      effective_context_length: 65536,
    },
    "profile-b": {
      model: "deepseek-chat",
      provider: "deepseek",
      auto_context_length: 128000,
      config_context_length: 0,
      effective_context_length: 128000,
    },
  };
  mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
  mocks.refetchConfig.mockReset().mockImplementation(async (profile: string) => ({
    data: mocks.configByProfile[profile] ?? {},
    isError: false,
    error: null,
  }));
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

  it("integrates model.context_length with Core defaults (compressor, 50%), validates inputs, and clears to 0 on empty input (T2-6)", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ModelsContextRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );

    // Core defaults: context.engine = compressor, compression.threshold = 50%.
    expect((screen.getByLabelText("上下文压缩引擎") as HTMLSelectElement).value).toBe("compressor");
    expect((screen.getByLabelText("自动压缩阈值") as HTMLInputElement).value).toBe("50");

    // Three-value readout from /api/model/info is visible.
    expect(screen.getByText(/128,000/)).toBeTruthy();

    // Model context window input starts empty (= auto).
    const ctxInput = screen.getByLabelText("模型上下文窗口") as HTMLInputElement;
    expect(ctxInput.value).toBe("");

    // Invalid context window value is rejected without calling patchConfig.
    fireEvent.change(ctxInput, { target: { value: "-500" } });
    fireEvent.click(screen.getByRole("button", { name: "保存上下文策略" }));
    const errAlert = await screen.findByRole("alert");
    expect(errAlert.textContent).toContain("上下文窗口");
    expect(mocks.patchConfig).not.toHaveBeenCalled();

    // Valid integer saves nested model.context_length along with compression policy.
    mocks.patchConfig.mockImplementationOnce(async (patch: Record<string, any>) => {
      mocks.configByProfile.default = {
        ...mocks.configByProfile.default,
        model_context_length: patch.model?.context_length ?? 0,
      };
      return { ok: true };
    });
    fireEvent.change(ctxInput, { target: { value: "131072" } });
    fireEvent.click(screen.getByRole("button", { name: "保存上下文策略" }));
    await screen.findByText(/已保存/);
    expect(mocks.patchConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { context_length: 131072 },
        context: { engine: "compressor" },
        compression: expect.objectContaining({ threshold: 0.5, protect_last_n: 20 }),
      }),
    );

    // Clearing back to empty string sends nested model: { context_length: 0 } (auto-detect).
    mocks.patchConfig.mockClear();
    mocks.patchConfig.mockImplementationOnce(async (patch: Record<string, any>) => {
      mocks.configByProfile.default = {
        ...mocks.configByProfile.default,
        model_context_length: patch.model?.context_length ?? 0,
      };
      return { ok: true };
    });
    fireEvent.change(ctxInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存上下文策略" }));
    await screen.findByText(/已保存/);
    expect(mocks.patchConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { context_length: 0 },
      }),
    );
  });

  it("resets model.context_length to 0 via nested model dict (matching real Core _denormalize_config_from_web + _deep_merge) and errors on readback mismatch (P1-1)", async () => {
    // Simulate real Core PUT /api/config pipeline: _denormalize_config_from_web + _deep_merge.
    let disk: Record<string, any> = {
      model: { default: "local-qwen", provider: "custom:local", base_url: "http://127.0.0.1:8000/v1", context_length: 32768 },
      compression: { enabled: true, threshold: 0.5, protect_last_n: 20 },
    };
    const corePutConfig = (incomingRaw: Record<string, any>) => {
      const incoming: Record<string, any> = structuredClone(incomingRaw);
      const ctxSent = "model_context_length" in incoming;
      const ctxOverride = Number(incoming.model_context_length ?? 0);
      delete incoming.model_context_length;
      if (incoming.model && typeof incoming.model === "object") {
        if (ctxSent) {
          if (ctxOverride > 0) incoming.model.context_length = ctxOverride;
          else delete incoming.model.context_length;
        }
      } else if (ctxSent) {
        const diskModel = structuredClone(disk.model);
        if (ctxOverride > 0) diskModel.context_length = ctxOverride;
        else delete diskModel.context_length;
        incoming.model = diskModel;
      }
      // Core _deep_merge(existing, incoming): missing key in incoming leaves existing[key] untouched!
      const deepMerge = (base: Record<string, any>, over: Record<string, any>): Record<string, any> => {
        const out = { ...base };
        for (const [k, v] of Object.entries(over)) {
          if (out[k] && typeof out[k] === "object" && !Array.isArray(out[k]) && v && typeof v === "object" && !Array.isArray(v)) {
            out[k] = deepMerge(out[k], v);
          } else {
            out[k] = v;
          }
        }
        return out;
      };
      disk = deepMerge(disk, incoming);
      mocks.configByProfile["profile-a"] = {
        ...disk,
        model: disk.model.default,
        model_context_length: disk.model.context_length ?? 0,
      };
    };

    mocks.configByProfile["profile-a"] = {
      model: "local-qwen",
      model_context_length: 32768,
      compression: { enabled: true, threshold: 0.5, protect_last_n: 20 },
    };
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      corePutConfig(patch);
      return { ok: true };
    });

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ModelsContextRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const ctxInput = screen.getByLabelText("模型上下文窗口") as HTMLInputElement;
    expect(ctxInput.value).toBe("32768");

    fireEvent.click(screen.getByRole("button", { name: "恢复自动" }));
    fireEvent.click(screen.getByRole("button", { name: "保存上下文策略" }));

    await screen.findByText(/已保存/);
    // On real Core, top-level model_context_length: 0 leaves disk.model.context_length === 32768!
    // Nested model: { context_length: 0 } persists 0 while preserving provider/default/base_url.
    expect(disk.model.context_length).toBe(0);
    expect(disk.model.provider).toBe("custom:local");
    expect(disk.model.default).toBe("local-qwen");
    expect(disk.model.base_url).toBe("http://127.0.0.1:8000/v1");
    expect(mocks.patchConfig).toHaveBeenCalledWith(
      expect.objectContaining({ model: { context_length: 0 } }),
    );
    expect(mocks.patchConfig.mock.calls[0]?.[0]).not.toHaveProperty("model_context_length");

    // If Core readback still reports a stale value (e.g. silent persistence failure), must surface error alert instead of success!
    cleanup();
    mocks.configByProfile["profile-a"] = {
      model: "local-qwen",
      model_context_length: 32768,
      compression: { enabled: true, threshold: 0.5, protect_last_n: 20 },
    };
    mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
    // Readback still returns stale 32768.
    mocks.refetchConfig.mockResolvedValueOnce({
      data: { model: "local-qwen", model_context_length: 32768 },
      isError: false,
      error: null,
    });
    const store2 = createStore();
    store2.set(activeProfileAtom, "profile-a");
    render(
      <JotaiProvider store={store2}>
        <MemoryRouter>
          <ModelsContextRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "恢复自动" }));
    fireEvent.click(screen.getByRole("button", { name: "保存上下文策略" }));
    const mismatchAlert = await screen.findByRole("alert");
    expect(mismatchAlert.textContent).toContain("未生效");
    expect(screen.queryByText("上下文窗口与压缩策略已保存。")).toBeNull();
  });

  it("wraps context.engine Select and protect_last_n Input in .rowActions with controlled wrapper width (H234)", () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ModelsContextRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const engineSelect = screen.getByRole("combobox", { name: "上下文压缩引擎" }) as HTMLSelectElement;
    const engineWrap = engineSelect.parentElement as HTMLSpanElement;
    expect(engineWrap.style.width).toBe("240px");
    expect(engineWrap.getAttribute("data-full-width")).toBe("false");
    expect(engineSelect.style.width).toBe("");
    expect(engineWrap.parentElement?.classList.contains(s.rowActions)).toBe(true);
    expect(engineWrap.parentElement?.parentElement?.classList.contains(s.row)).toBe(true);

    const protectInput = screen.getByLabelText("保护最近消息数") as HTMLInputElement;
    expect(protectInput.parentElement?.classList.contains(s.rowActions)).toBe(true);
  });

  it("wires mainModelFallback from modelInfo into compression AuxiliarySlotEditor for auto-mode probe (H325 P1-3)", () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ModelsContextRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const probeBtn = screen.getByTestId("aux-probe-btn-compression") as HTMLButtonElement;
    expect(probeBtn.disabled).toBe(false);
    expect(probeBtn.textContent).toBe("测试当前主模型连接");
  });
});
