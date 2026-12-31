// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  auxiliaryFormFromConfig,
  buildAuxiliarySlotPatch,
  mergePluginAuxiliaryTasks,
} from "./auxiliary-config";

const mocks = vi.hoisted(() => ({
  config: {
    auxiliary: {
      wander_wiki_maintain: {
        provider: "openai",
        model: "gpt-4.1-mini",
        allow_main_fallback: false,
      },
    },
  },
  auxRefetch: vi.fn(),
  auxResponse: {
    tasks: [
      {
        task: "wander_wiki_maintain",
        provider: "openai",
        model: "gpt-4.1-mini",
        base_url: "",
        allow_main_fallback: false,
        label: "记忆星图整理",
        hint: "用于个人 LLM Wiki 整理归纳、双语别名、双链与冲突识别",
        plugin: "wander_wiki",
        inherit_from: null,
      },
    ],
    main: { provider: "anthropic", model: "claude-opus" },
  },
  patchMutateAsync: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({
    data: mocks.config,
    isLoading: false,
    refetch: vi.fn().mockResolvedValue({ data: mocks.config }),
  }),
  usePatchConfig: () => ({
    isPending: false,
    mutateAsync: mocks.patchMutateAsync,
  }),
}));

vi.mock("@/hooks/use-auxiliary-models", () => ({
  useAuxiliaryModels: () => ({
    data: mocks.auxResponse,
    isLoading: false,
    isFetching: false,
    refetch: mocks.auxRefetch,
  }),
}));

vi.mock("@/hooks/use-models-hub-meta", () => ({
  useModelsHubMeta: () => ({ sub: "辅助模型", counts: {} }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({
    catalog: {
      providers: [
        { id: "openai", name: "OpenAI", defaultModel: "gpt-4.1-mini", models: [{ id: "gpt-4.1-mini" }] },
      ],
    },
  }),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn().mockResolvedValue(mocks.config),
  putJSON: vi.fn().mockResolvedValue({ ok: true }),
  postJSON: vi.fn(),
}));

import { ModelsAuxiliaryRoute } from "@/routes/models-auxiliary";

beforeEach(() => {
  mocks.patchMutateAsync.mockReset().mockResolvedValue({ ok: true });
  mocks.auxRefetch.mockReset().mockResolvedValue({ data: mocks.auxResponse });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Dynamic plugin auxiliary model slots & allow_main_fallback", () => {
  it("merges plugin-registered tasks and preserves allow_main_fallback in form/patch", () => {
    const merged = mergePluginAuxiliaryTasks(mocks.auxResponse.tasks);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "wander_wiki_maintain",
      name: "记忆星图整理",
      plugin: "wander_wiki",
      category: "plugin",
      supportsAllowMainFallback: true,
    });

    const form = auxiliaryFormFromConfig(mocks.config, "wander_wiki_maintain");
    expect(form.allowMainFallback).toBe(false);

    const built = buildAuxiliarySlotPatch(
      mocks.config,
      "wander_wiki_maintain",
      { ...form, allowMainFallback: false },
      merged[0],
    );
    expect(built.error).toBeUndefined();
    expect(built.patch?.auxiliary.wander_wiki_maintain.allow_main_fallback).toBe(false);
  });

  it("deep-links ?focus=wander_wiki_maintain, displays plugin badge, and toggles allow_main_fallback", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/models/auxiliary?focus=wander_wiki_maintain"]}>
          <ModelsAuxiliaryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("插件扩展任务")).toBeTruthy();
    expect(screen.getByTestId("aux-plugin-badge").textContent).toBe("插件：wander_wiki");
    const toggle = screen.getByTestId("aux-fallback-guard-wander_wiki_maintain");
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "保存「记忆星图整理」" }));
    await waitFor(() =>
      expect(mocks.patchMutateAsync).toHaveBeenCalledWith({
        auxiliary: {
          wander_wiki_maintain: expect.objectContaining({
            provider: "openai",
            model: "gpt-4.1-mini",
            allow_main_fallback: true,
          }),
        },
      }),
    );
  });

  it("P1-1: preserves server default allow_main_fallback=false when config.auxiliary has no key yet", async () => {
    const prevConfig = mocks.config;
    mocks.config = { auxiliary: {} } as typeof mocks.config;
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/models/auxiliary?focus=wander_wiki_maintain"]}>
            <ModelsAuxiliaryRoute />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const toggle = screen.getByTestId("aux-fallback-guard-wander_wiki_maintain");
      expect(toggle.getAttribute("aria-checked")).toBe("true");

      fireEvent.click(screen.getByRole("button", { name: "保存「记忆星图整理」" }));
      await waitFor(() =>
        expect(mocks.patchMutateAsync).toHaveBeenCalledWith({
          auxiliary: {
            wander_wiki_maintain: expect.objectContaining({
              allow_main_fallback: false,
            }),
          },
        }),
      );
      expect(screen.queryByText(/allow_main_fallback/)).toBeNull();
    } finally {
      mocks.config = prevConfig;
    }
  });

  it("BLK-05: warns when ?focus=wander_wiki_maintain is missing and clears warning once loaded", async () => {
    const prevAux = mocks.auxResponse;
    mocks.auxResponse = {
      tasks: [],
      main: { provider: "anthropic", model: "claude-opus" },
    };
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/models/auxiliary?focus=wander_wiki_maintain"]}>
            <ModelsAuxiliaryRoute />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const alert = screen.getByTestId("aux-missing-focus-alert");
      expect(alert.textContent).toContain("wander_wiki_maintain");
      expect(alert.textContent).toContain("请勿误改");

      // Select another task manually first, then click refresh — refresh must re-arm pendingFocusRef.
      const options = screen.getAllByRole("option");
      if (options.length > 1) fireEvent.click(options[1]);

      fireEvent.click(screen.getByTestId("aux-missing-focus-refresh-btn"));
      expect(mocks.auxRefetch).toHaveBeenCalledTimes(1);

      mocks.auxResponse = prevAux;
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/models/auxiliary?focus=wander_wiki_maintain"]}>
            <ModelsAuxiliaryRoute />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      await waitFor(() => expect(screen.queryByTestId("aux-missing-focus-alert")).toBeNull());
      expect(screen.getByTestId("aux-plugin-badge").textContent).toBe("插件：wander_wiki");
    } finally {
      mocks.auxResponse = prevAux;
    }
  });
});
