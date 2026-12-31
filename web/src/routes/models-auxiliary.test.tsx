// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as transport from "@/lib/transport";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { ModelsAuxiliaryRoute } from "./models-auxiliary";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  patchConfig: vi.fn(),
  refetchConfig: undefined as (() => Promise<{ data?: Record<string, unknown>; isError?: boolean; error?: unknown }>) | undefined,
}));

/** Exact replica of Core `hermes_cli/config.py:_deep_merge` (replace_keys={"providers"}). */
function coreDeepMerge(base: Record<string, any>, override: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const overDict = Boolean(result[key] && typeof result[key] === "object" && !Array.isArray(result[key]));
    const valIsDict = Boolean(value && typeof value === "object" && !Array.isArray(value));
    if (overDict && valIsDict) {
      result[key] = coreDeepMerge(result[key], value);
    } else if (!(overDict && value === null)) {
      result[key] = value;
    }
  }
  return result;
}

vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({
    data: mocks.config,
    isLoading: false,
    ...(mocks.refetchConfig ? { refetch: mocks.refetchConfig } : {}),
  }),
  usePatchConfig: () => ({ mutateAsync: mocks.patchConfig, isPending: false }),
}));
vi.mock("@/hooks/use-models-hub-meta", () => ({
  useModelsHubMeta: () => ({ sub: "模型设置", counts: {} }),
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
          id: "openai",
          name: "OpenAI",
          vendor: "OpenAI",
          region: "global",
          baseUrl: "https://api.openai.com/v1",
          apiMode: "codex_responses",
          transport: "openai_chat",
          apiKeyLabel: "OPENAI_API_KEY",
          defaultModel: "gpt-5.4",
          models: [{ id: "gpt-5.4" }],
        },
      ],
    },
  }),
}));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  mocks.config = {
    auxiliary: {
      title_generation: {
        provider: "deepseek",
        model: "deepseek-v4-flash",
        base_url: "https://custom.example/v1",
        api_key: "sk-inline-secret",
        extra_body: { provider: { sort: "price" }, temperature: 0.2 },
      },
    },
  };
  mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
  mocks.refetchConfig = undefined;
  vi.spyOn(transport, "fetchJSON").mockImplementation(async () => structuredClone(mocks.config));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("AuxiliarySlotEditor & ModelsAuxiliaryRoute (T1-9 / P1-7)", () => {
  it("wipes nested extra_body keys through Core _deep_merge on reset and auto-save, and preserves saved banner across refetch", async () => {
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      persisted = coreDeepMerge(persisted, patch);
      mocks.config = structuredClone(persisted);
      return { ok: true };
    });

    const view = render(<AuxiliarySlotEditor taskId="title_generation" />);

    // Reset button wipes nested extra_body.provider.sort via two-step merge-safe clear.
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation).toMatchObject({
      provider: "auto",
      model: "",
      base_url: "",
      api_key: "",
      extra_body: {},
    });
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
    expect(await screen.findByText(/✓ 已保存 标题生成 配置/)).toBeTruthy();

    // Simulate post-save config refetch arriving with fresh config object.
    mocks.config = structuredClone(persisted);
    view.rerender(<AuxiliarySlotEditor taskId="title_generation" />);
    // Saved confirmation must NOT vanish on refetch!
    expect(screen.getByText(/✓ 已保存 标题生成 配置/)).toBeTruthy();

    // Switching dropdown back to auto and clicking Save also wipes nested extra_body.provider.sort.
    cleanup();
    mocks.config = {
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          api_key: "sk-inline-secret",
          extra_body: { provider: { sort: "price" } },
        },
      },
    };
    persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockClear();

    render(<AuxiliarySlotEditor taskId="title_generation" />);
    fireEvent.change(screen.getByLabelText("标题生成服务商"), { target: { value: "auto" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation).toMatchObject({
      provider: "auto",
      model: "",
      base_url: "",
      api_key: "",
      extra_body: {},
    });
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
  });

  it("batch-resets owned slots wiping nested extra_body keys, hides deprecated slots, and shows reset errors with error alert styling", async () => {
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      persisted = coreDeepMerge(persisted, patch);
      mocks.config = structuredClone(persisted);
      return { ok: true };
    });

    render(
      <MemoryRouter>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    // Deprecated Core-ignored slots must not appear.
    expect(screen.queryByText(/auxiliary\.web_extract/)).toBeNull();
    expect(screen.queryByText("技能中心")).toBeNull();
    expect(screen.queryByText(/session_search/)).toBeNull();
    expect(screen.getByText(/后台辅助任务（15 项）/)).toBeTruthy();

    // Batch reset wipes nested extra_body.provider.sort through Core _deep_merge.
    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
    expect(persisted.auxiliary.title_generation.api_key).toBe("");

    // Reset failure must use role="alert" + feedbackErr styling (not green feedbackOk).
    mocks.patchConfig.mockRejectedValueOnce(new Error("写入配置失败"));
    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("写入配置失败");
    expect(alert.className).toContain("feedbackErr");
    expect(alert.className).not.toContain("feedbackOk");
  });

  it("refuses destructive two-step extra_body wipe when removing provider.sort while preserving top_p=0.7, and completes full reset even if sub-tab unmounts mid-flight (P1-5)", async () => {
    mocks.config = {
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          extra_body: { provider: { sort: "price" }, top_p: 0.7 },
        },
      },
    };
    render(<AuxiliarySlotEditor taskId="title_generation" />);

    // Delete provider.sort while keeping top_p=0.7.
    const extraBodyArea = screen.getByPlaceholderText(/temperature/) as HTMLTextAreaElement;
    fireEvent.change(extraBodyArea, { target: { value: '{"top_p": 0.7}' } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("原地删除 extra_body 中的部分字段");
    // Must NEVER issue a destructive PUT with extra_body: "" that could wipe top_p on abort/500.
    expect(mocks.patchConfig).not.toHaveBeenCalled();

    // Full reset within the same profile must finish Step 2 ({ extra_body: {} }) even if sub-tab unmounts during Step 1.
    cleanup();
    let resolveStep1!: (val: { ok: boolean }) => void;
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockReset();
    mocks.patchConfig
      .mockImplementationOnce((patch: Record<string, any>) => {
        persisted = coreDeepMerge(persisted, patch);
        return new Promise<{ ok: boolean }>((resolve) => { resolveStep1 = resolve; });
      })
      .mockImplementationOnce(async (patch: Record<string, any>) => {
        persisted = coreDeepMerge(persisted, patch);
        return { ok: true };
      });

    const view = render(<AuxiliarySlotEditor taskId="title_generation" />);
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));

    // Unmount editor (same-profile sub-tab switch) while Step 1 is pending.
    view.unmount();
    await act(async () => {
      resolveStep1({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Step 2 must still run within the same profile so disk does not stay at extra_body: "".
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
  });

  it("exposes all missing active Core slots grouped cleanly while preserving review.api_mode and background_review.enabled (T2-6)", async () => {
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://api.deepseek.com/v1",
          api_mode: "anthropic_messages",
        },
        background_review: {
          enabled: false,
          provider: "deepseek",
          model: "deepseek-v4-flash",
        },
      },
    };
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      persisted = coreDeepMerge(persisted, patch);
      mocks.config = structuredClone(persisted);
      return { ok: true };
    });

    render(
      <MemoryRouter>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    // Every active Core non-MoA owned slot must be selectable.
    for (const id of [
      "review",
      "voice_chat",
      "triage_specifier",
      "kanban_decomposer",
      "profile_describer",
      "goal_judge",
      "group_router",
      "curator",
      "monitor",
      "background_review",
      "memory_query_rewrite",
      "tts_audio_tags",
    ]) {
      expect(document.getElementById(`auxiliary-${id}`)).toBeTruthy();
    }
    // Deprecated and MoA slots remain excluded from this page.
    for (const hiddenId of ["web_extract", "session_search", "skills_hub", "moa_reference", "moa_aggregator"]) {
      expect(document.getElementById(`auxiliary-${hiddenId}`)).toBeNull();
    }

    // Batch reset must NOT wipe review.api_mode or background_review.enabled.
    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalled());
    expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages");
    expect(persisted.auxiliary.background_review.enabled).toBe(false);

    // Editing & saving review preserves api_mode (and lets user change it).
    cleanup();
    persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockClear();
    render(<AuxiliarySlotEditor taskId="review" />);
    const apiModeSelect = screen.getByLabelText("代码与会话审查接口协议") as HTMLSelectElement;
    expect(apiModeSelect.value).toBe("anthropic_messages");
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));
    expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages");

    // Editing & saving background_review preserves enabled=false, and toggle can enable it.
    cleanup();
    persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockClear();
    render(<AuxiliarySlotEditor taskId="background_review" />);
    const bgToggle = screen.getByRole("switch", { name: /自动后台复盘/ });
    expect(bgToggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));
    expect(persisted.auxiliary.background_review.enabled).toBe(false);

    fireEvent.click(bgToggle);
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.background_review.enabled).toBe(true);
  });

  it("protects dirty drafts across unrelated config refetches and does not yank user back to ?focus= on refetch (R3 P2)", async () => {
    mocks.config = {
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          timeout: 30,
        },
        curator: {
          provider: "auto",
          model: "",
        },
      },
    };

    // 1. Dirty draft in AuxiliarySlotEditor survives unrelated refetch.
    const editorView = render(<AuxiliarySlotEditor taskId="title_generation" />);
    const timeoutInput = screen.getByLabelText("标题生成超时") as HTMLInputElement;
    expect(timeoutInput.value).toBe("30");
    fireEvent.change(timeoutInput, { target: { value: "99" } });
    expect(timeoutInput.value).toBe("99");

    // Simulate unrelated refetch returning a fresh config object.
    mocks.config = {
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          timeout: 30,
        },
        curator: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
        },
      },
    };
    editorView.rerender(<AuxiliarySlotEditor taskId="title_generation" />);
    expect((screen.getByLabelText("标题生成超时") as HTMLInputElement).value).toBe("99");

    // 2. ?focus=approval applies on navigation, but after user selects curator, config refetch must NOT yank back.
    cleanup();
    const routeView = render(
      <MemoryRouter initialEntries={["/models/auxiliary?focus=approval"]}>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );
    expect(document.getElementById("auxiliary-approval")?.getAttribute("aria-selected")).toBe("true");

    fireEvent.click(document.getElementById("auxiliary-curator")!);
    expect(document.getElementById("auxiliary-curator")?.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("auxiliary-approval")?.getAttribute("aria-selected")).toBe("false");

    // Unrelated config refetch arrives.
    mocks.config = structuredClone(mocks.config);
    routeView.rerender(
      <MemoryRouter initialEntries={["/models/auxiliary?focus=approval"]}>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );
    expect(document.getElementById("auxiliary-curator")?.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("auxiliary-approval")?.getAttribute("aria-selected")).toBe("false");
  });

  it("preserves review.api_mode across Core drop_carried_route_state when resetting to auto or switching provider while still stripping stale credentials (P1-2)", async () => {
    /** Exact replica of Core `config_route_guard.py::drop_carried_route_state`. */
    const routeOf = (slot: Record<string, any>): [string, string] => {
      const p = String(slot?.provider ?? "").trim().toLowerCase();
      const u = String(slot?.base_url ?? "").trim().replace(/\/+$/, "").toLowerCase();
      return [p === "auto" ? "" : p, u];
    };
    const corePutWithRouteGuard = (existing: Record<string, any>, patch: Record<string, any>) => {
      const merged = coreDeepMerge(existing, patch);
      const oldAux = existing.auxiliary ?? {};
      const newAux = merged.auxiliary ?? {};
      for (const task of Object.keys(newAux)) {
        const oldSlot = oldAux[task];
        const newSlot = newAux[task];
        if (!oldSlot || !newSlot || typeof oldSlot !== "object" || typeof newSlot !== "object") continue;
        const oldRoute = routeOf(oldSlot);
        const newRoute = routeOf(newSlot);
        if (oldRoute[0] === newRoute[0] && oldRoute[1] === newRoute[1]) continue;
        const fields = oldRoute[0] === "" && oldRoute[1] === ""
          ? ["key_env", "api_key_env", "api_mode"]
          : ["api_key", "api", "key_env", "api_key_env", "api_mode"];
        for (const field of fields) {
          if (field in newSlot && newSlot[field] === oldSlot[field]) {
            delete newSlot[field];
          }
        }
      }
      return merged;
    };

    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://api.deepseek.com/v1",
          api_key: "sk-old-route-secret",
          key_env: "OLD_KEY_ENV",
          api_mode: "anthropic_messages",
        },
      },
    };
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      persisted = corePutWithRouteGuard(persisted, patch);
      mocks.config = structuredClone(persisted);
      return { ok: true };
    });

    // 1. Single-slot "改回自动" resets provider to auto, clears stale credentials, AND preserves review.api_mode!
    render(<AuxiliarySlotEditor taskId="review" />);
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));
    await waitFor(() => expect(persisted.auxiliary.review.provider).toBe("auto"));
    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    expect(persisted.auxiliary.review.key_env).toBeUndefined();
    expect(persisted.auxiliary.review.api_key).toBe("");

    // 2. Switching provider to auto via dropdown + Save also preserves review.api_mode while clearing key_env.
    cleanup();
    persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockClear();
    render(<AuxiliarySlotEditor taskId="review" />);
    fireEvent.change(screen.getByLabelText("代码与会话审查服务商"), { target: { value: "auto" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(persisted.auxiliary.review.provider).toBe("auto"));
    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    expect(persisted.auxiliary.review.key_env).toBeUndefined();

    // 3. Batch "全部改回自动" also preserves review.api_mode across Core route guard!
    cleanup();
    persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockClear();
    render(
      <MemoryRouter>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    await waitFor(() => expect(persisted.auxiliary.review.provider).toBe("auto"));
    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    expect(persisted.auxiliary.review.key_env).toBeUndefined();
  });

  it("treats URL path case change (/Api/V1 -> /api/v1) as route change matching Core route_identity.py and preserves review.api_mode (R3 P1-3)", async () => {
    /** Exact Core `route_identity.py::normalize_route_base_url` (scheme/host lowercased, path case-sensitive). */
    const coreNormalizeUrl = (raw: unknown): string => {
      const text = String(raw ?? "").trim();
      if (!text) return "";
      const u = new URL(text);
      const scheme = u.protocol.slice(0, -1).toLowerCase();
      const host = u.hostname.toLowerCase();
      const defaultPort = (scheme === "http" && u.port === "80") || (scheme === "https" && u.port === "443");
      const port = u.port && !defaultPort ? `:${u.port}` : "";
      const path = u.pathname.endsWith("/") && !u.search ? u.pathname.slice(0, -1) : u.pathname;
      return `${scheme}://${host}${port}${path}${u.search}`;
    };
    const coreRouteOf = (slot: Record<string, any>): [string, string] => {
      const p = String(slot?.provider ?? "").trim().toLowerCase();
      return [p === "auto" ? "" : p, coreNormalizeUrl(slot?.base_url)];
    };
    const corePutExact = (existing: Record<string, any>, patch: Record<string, any>) => {
      const merged = coreDeepMerge(existing, patch);
      const oldSlot = existing.auxiliary?.review;
      const newSlot = merged.auxiliary?.review;
      if (oldSlot && newSlot) {
        const oldR = coreRouteOf(oldSlot);
        const newR = coreRouteOf(newSlot);
        if (oldR[0] !== newR[0] || oldR[1] !== newR[1]) {
          for (const f of ["api_key", "api", "key_env", "api_key_env", "api_mode"]) {
            if (f in newSlot && newSlot[f] === oldSlot[f]) delete newSlot[f];
          }
        }
      }
      return merged;
    };

    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://api.deepseek.com/Api/V1",
          api_key: "sk-old",
          key_env: "OLD_KEY",
          api_mode: "anthropic_messages",
        },
      },
    };
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      persisted = corePutExact(persisted, patch);
      mocks.config = structuredClone(persisted);
      return { ok: true };
    });

    render(<AuxiliarySlotEditor taskId="review" />);
    const baseUrlInput = screen.getByPlaceholderText("可选，OpenAI 兼容地址") as HTMLInputElement;
    fireEvent.change(baseUrlInput, { target: { value: "https://api.deepseek.com/api/v1" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => expect(persisted.auxiliary.review.base_url).toBe("https://api.deepseek.com/api/v1"));
    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    expect(persisted.auxiliary.review.key_env).toBeUndefined();

    // Verify readback check catches silent api_mode drops and reports an error alert instead of success (R3 P1-3).
    cleanup();
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://api.deepseek.com/Api/V1",
          api_mode: "anthropic_messages",
        },
      },
    };
    mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
    vi.spyOn(transport, "fetchJSON")
      .mockResolvedValueOnce(structuredClone(mocks.config))
      .mockResolvedValue({
        auxiliary: {
          review: {
            provider: "deepseek",
            model: "deepseek-v4-flash",
            base_url: "https://api.deepseek.com/api/v1",
            api_mode: "",
          },
        },
      });
    render(<AuxiliarySlotEditor taskId="review" />);
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    const mismatchAlert = await screen.findByRole("alert");
    expect(mismatchAlert.textContent).toContain("api_mode");
  });

  it("completes alpha review.api_mode follow-up after profile switch and serializes batch reset vs editor save (R3 P1-2)", async () => {
    const { createStore, Provider } = await import("jotai");
    const { activeProfileAtom } = await import("@/stores/ui");
    const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");

    const routeOf = (slot: Record<string, any>): [string, string] => {
      const p = String(slot?.provider ?? "").trim().toLowerCase();
      return [p === "auto" ? "" : p, String(slot?.base_url ?? "").trim().replace(/\/+$/, "")];
    };
    const corePut = (existing: Record<string, any>, patch: Record<string, any>) => {
      const merged = coreDeepMerge(existing, patch);
      const oldSlot = existing.auxiliary?.review;
      const newSlot = merged.auxiliary?.review;
      if (oldSlot && newSlot) {
        const o = routeOf(oldSlot);
        const n = routeOf(newSlot);
        if (o[0] !== n[0] || o[1] !== n[1]) {
          for (const f of ["api_key", "api", "key_env", "api_key_env", "api_mode"]) {
            if (f in newSlot && newSlot[f] === oldSlot[f]) delete newSlot[f];
          }
        }
      }
      return merged;
    };

    // 1. Switch alpha -> beta while alpha's Step 1 reset response is held: alpha MUST still complete Step 2 on disk!
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://api.deepseek.com/v1",
          key_env: "OLD_KEY",
          api_mode: "anthropic_messages",
        },
      },
    };
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    let releaseStep1!: (v: { ok: boolean }) => void;
    mocks.patchConfig.mockReset()
      .mockImplementationOnce((patch: Record<string, any>) => {
        persisted = corePut(persisted, patch);
        mocks.config = structuredClone(persisted);
        return new Promise<{ ok: boolean }>((resolve) => { releaseStep1 = resolve; });
      })
      .mockImplementation(async (patch: Record<string, any>) => {
        persisted = corePut(persisted, patch);
        mocks.config = structuredClone(persisted);
        return { ok: true };
      });

    const store = createStore();
    store.set(activeProfileAtom, "alpha");
    const view = render(
      <Provider store={store}>
        <AuxiliarySlotEditor taskId="review" />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));

    // Switch active profile to beta and unmount alpha while Step 1 is still pending.
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "beta");
    });
    view.unmount();

    await act(async () => {
      releaseStep1({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    expect(persisted.auxiliary.review.provider).toBe("auto");
    expect(persisted.auxiliary.review.key_env).toBeUndefined();

    // 2. Batch reset held after Step 1 while user saves codex_responses: must serialize and NEVER revert to anthropic_messages!
    cleanup();
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://api.deepseek.com/v1",
          key_env: "OLD_KEY",
          api_mode: "anthropic_messages",
        },
      },
    };
    persisted = structuredClone(mocks.config) as Record<string, any>;
    let releaseBatchStep1!: (v: { ok: boolean }) => void;
    mocks.patchConfig.mockReset()
      .mockImplementationOnce((patch: Record<string, any>) => {
        persisted = corePut(persisted, patch);
        mocks.config = structuredClone(persisted);
        return new Promise<{ ok: boolean }>((resolve) => { releaseBatchStep1 = resolve; });
      })
      .mockImplementation(async (patch: Record<string, any>) => {
        persisted = corePut(persisted, patch);
        mocks.config = structuredClone(persisted);
        return { ok: true };
      });

    render(
      <MemoryRouter initialEntries={["/models/auxiliary?focus=review"]}>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));

    // Editor Save button must be disabled while batch reset holds the slot lock.
    const saveBtn = screen.getByRole("button", { name: /保存「代码与会话审查」/ }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    await act(async () => {
      releaseBatchStep1({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    await waitFor(() => expect(saveBtn.disabled).toBe(false));

    // 3. Direct programmatic serialization: even if a second mutation on alpha:review is queued
    // while batch reset is mid-flight, FIFO serialization guarantees Step 2 never overwrites the newer save.
    const { runSerializedAuxiliaryMutation, normalizeRouteBaseUrl } = await import("@/lib/auxiliary-config");
    expect(normalizeRouteBaseUrl("HTTPS://API.DeepSeek.COM:443/Api/V1/")).toBe("https://api.deepseek.com/Api/V1");
    expect(normalizeRouteBaseUrl("https://api.deepseek.com/api/v1")).toBe("https://api.deepseek.com/api/v1");
    expect(normalizeRouteBaseUrl("https://api.deepseek.com/Api/V1")).not.toBe(
      normalizeRouteBaseUrl("https://api.deepseek.com/api/v1"),
    );

    const events: string[] = [];
    let unblockFirst!: () => void;
    const first = runSerializedAuxiliaryMutation("alpha", ["review", "curator"], async () => {
      events.push("batch-step1");
      await new Promise<void>((resolve) => { unblockFirst = resolve; });
      events.push("batch-step2");
    });
    const second = runSerializedAuxiliaryMutation("alpha", ["review"], async () => {
      events.push("editor-save-codex");
    });
    await waitFor(() => expect(events).toEqual(["batch-step1"]));
    unblockFirst();
    await Promise.all([first, second]);
    expect(events).toEqual(["batch-step1", "batch-step2", "editor-save-codex"]);
  });

  it("matches Core route_identity.py raw host normalization without browser punycode/IPv4 mangling (R4 P2-2)", async () => {
    const { normalizeRouteBaseUrl, hasAuxiliaryRouteChanged } = await import("@/lib/auxiliary-config");
    const vectors: Array<[string, string]> = [
      ["https://api.EXAMPLE.invalid:443/Api/V1/", "https://api.example.invalid/Api/V1"],
      ["https://api.example.invalid/api/v1", "https://api.example.invalid/api/v1"],
      ["https://NAME:case@host/Api/?", "https://NAME:case@host/Api/?"],
      ["http://[::1]:80/Foo#x", "http://[::1]/Foo"],
      ["https://host/Test?x=A", "https://host/Test?x=A"],
      ["https://[fe80::1%25en0]:443/v1/", "https://[fe80::1%25en0]/v1"],
      ["https://bücher.example/v1", "https://bücher.example/v1"],
      ["https://127.1/", "https://127.1"],
    ];
    for (const [input, expected] of vectors) {
      expect(normalizeRouteBaseUrl(input)).toBe(expected);
    }
    expect(
      hasAuxiliaryRouteChanged(
        { provider: "deepseek", base_url: "https://bücher.example/Api/V1" },
        "deepseek",
        "https://xn--bcher-kva.example/Api/V1",
      ),
    ).toBe(true);
  });

  it("completes review.api_mode follow-up even when TanStack Query refetchConfig is aborted on profile switch (R4 P1-1)", async () => {
    const transport = await import("@/lib/transport");
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://example.invalid/Api/V1",
          key_env: "OLD_KEY",
          api_mode: "anthropic_messages",
        },
      },
    };
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockReset().mockImplementation(async (patch: Record<string, any>) => {
      const merged = coreDeepMerge(persisted, patch);
      if (persisted.auxiliary?.review?.provider !== merged.auxiliary?.review?.provider) {
        delete merged.auxiliary.review.api_mode;
        delete merged.auxiliary.review.key_env;
      }
      persisted = merged;
      return { ok: true };
    });
    // Simulate TanStack Query canceling refetchConfig() during profile switch!
    const abortErr = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    mocks.refetchConfig = vi.fn().mockRejectedValue(abortErr);
    // Independent direct GET succeeds against alpha!
    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockImplementation(async () => structuredClone(persisted));

    render(<AuxiliarySlotEditor taskId="review" />);
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));

    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("/api/config"),
      expect.any(Object),
      expect.anything(),
    );
    fetchSpy.mockRestore();
  });

  it("clears inherited custom base_url on provider change and preserves review.api_mode when Core strips unowned URL (R4 P1-2)", async () => {
    const transport = await import("@/lib/transport");
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://example.invalid/Api/V1",
          api_mode: "anthropic_messages",
        },
      },
    };
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockReset().mockImplementation(async (patch: Record<string, any>) => {
      const merged = coreDeepMerge(persisted, patch);
      if (persisted.auxiliary?.review?.provider !== merged.auxiliary?.review?.provider) {
        delete merged.auxiliary.review.base_url;
        delete merged.auxiliary.review.api_mode;
      }
      persisted = merged;
      return { ok: true };
    });
    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockImplementation(async () => structuredClone(persisted));

    render(<AuxiliarySlotEditor taskId="review" />);
    const baseUrlInput = screen.getByPlaceholderText("可选，OpenAI 兼容地址") as HTMLInputElement;
    expect(baseUrlInput.value).toBe("https://example.invalid/Api/V1");

    // Switching provider DeepSeek -> OpenAI must clear inherited custom base_url immediately.
    fireEvent.change(screen.getByLabelText("代码与会话审查服务商"), { target: { value: "openai" } });
    expect(baseUrlInput.value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(persisted.auxiliary.review.provider).toBe("openai"));
    await waitFor(() => expect(persisted.auxiliary.review.api_mode).toBe("anthropic_messages"));
    expect(screen.queryByRole("alert")).toBeNull();
    fetchSpy.mockRestore();
  });

  it("does not overwrite a newer concurrent same-route api_mode (codex_responses) written by another client while batch PUT 1 is held (R4 P1-3)", async () => {
    const transport = await import("@/lib/transport");
    mocks.config = {
      auxiliary: {
        review: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "https://example.invalid/Api/V1",
          api_mode: "anthropic_messages",
        },
      },
    };
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    let releaseBatchPut1!: (val: { ok: boolean }) => void;
    mocks.patchConfig.mockReset()
      .mockImplementationOnce((patch: Record<string, any>) => {
        const merged = coreDeepMerge(persisted, patch);
        delete merged.auxiliary.review.api_mode;
        persisted = merged;
        return new Promise<{ ok: boolean }>((resolve) => { releaseBatchPut1 = resolve; });
      })
      .mockImplementation(async (patch: Record<string, any>) => {
        persisted = coreDeepMerge(persisted, patch);
        return { ok: true };
      });
    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockImplementation(async () => structuredClone(persisted));

    render(
      <MemoryRouter initialEntries={["/models/auxiliary?focus=review"]}>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    await waitFor(() => expect(releaseBatchPut1).toBeTypeOf("function"));

    // While batch PUT 1 is held after committing auto route, a second client saves codex_responses on auto!
    persisted.auxiliary.review.api_mode = "codex_responses";

    await act(async () => {
      releaseBatchPut1({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Wait for batch reset to settle and assert codex_responses was NEVER overwritten back to anthropic_messages!
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("codex_responses"));
    expect(persisted.auxiliary.review.api_mode).toBe("codex_responses");
    fetchSpy.mockRestore();
  });

  it("enables fitViewport on SectionShell and wraps left/right auxiliary panes in aligned bordered containers", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/models/auxiliary"]}>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    const body = container.querySelector('[data-fit-viewport="true"]');
    expect(body).not.toBeNull();

    const listPane = screen.getByTestId("aux-list-pane");
    const detailPane = screen.getByTestId("aux-detail-pane");
    expect(listPane.parentElement).toBe(detailPane.parentElement);
    expect(listPane.getAttribute("role")).toBe("listbox");
    expect(listPane.getAttribute("aria-label")).toBe("后台辅助任务列表");
  });

  it("renders the connection probe button in ModelsAuxiliaryRoute detail pane and clears stale probe feedback on slot switch", () => {
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          base_url: "invalid-url-without-scheme",
        },
        approval: {
          provider: "auto",
        },
      },
    };

    render(
      <MemoryRouter initialEntries={["/models/auxiliary?focus=title_generation"]}>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    const probeBtn = screen.getByTestId("aux-probe-btn-title_generation");
    expect(probeBtn.textContent).toBe("测试连接");
    fireEvent.click(probeBtn);
    expect(screen.getByTestId("aux-probe-feedback-title_generation").textContent).toContain("http:// 或 https://");

    fireEvent.click(document.getElementById("auxiliary-approval")!);
    expect(screen.queryByTestId("aux-probe-feedback-title_generation")).toBeNull();
    expect(screen.getByTestId("aux-probe-btn-approval").textContent).toBe("测试当前主模型连接");
  });
});
