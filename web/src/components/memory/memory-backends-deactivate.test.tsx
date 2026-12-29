// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryBackendsPanel } from "./memory-backends-panel";

const mocks = vi.hoisted(() => ({
  active: "openviking",
  supported: ["openviking", "hindsight"] as Array<"openviking" | "hindsight">,
  setProvider: vi.fn(),
  confirm: vi.fn(),
  providersRefetch: vi.fn(),
  statusRefetch: vi.fn(),
}));

vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: mocks.confirm, prompt: vi.fn() }),
}));

vi.mock("@/hooks/use-memory", () => ({
  VISIBLE_MEMORY_PROVIDERS: ["openviking", "hindsight"],
  useMemoryProviders: () => ({
    data: { active: mocks.active, options: [] },
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: mocks.providersRefetch,
  }),
  useMemoryProviderStatus: (provider: string) => ({
    data: {
      configured: true,
      reachable: true,
      healthy: true,
      active: mocks.active === provider,
      version: "1.2.0",
    },
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: mocks.statusRefetch,
  }),
  useMemoryProviderConfig: () => ({
    data: { name: "openviking", label: "OpenViking", fields: [], setup: { dependencies_installed: true } },
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn().mockResolvedValue({}),
  }),
  useSaveMemoryProviderConfig: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useSetupMemoryProvider: () => ({ data: undefined, isPending: false, mutateAsync: vi.fn() }),
  useSetMemoryProvider: () => ({ isPending: false, mutateAsync: mocks.setProvider }),
}));

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => mocks.supported,
}));

beforeEach(() => {
  mocks.active = "openviking";
  mocks.supported = ["openviking", "hindsight"];
  mocks.setProvider.mockReset().mockResolvedValue({ ok: true });
  mocks.confirm.mockReset().mockResolvedValue(true);
  mocks.providersRefetch.mockReset().mockResolvedValue({});
  mocks.statusRefetch.mockReset().mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MemoryBackendsPanel deactivate external memory (T2-1)", () => {
  it.each<"config" | "openviking">(["config", "openviking"])(
    "confirms via useConfirm before deactivating active external backend on view=%s",
    async (view) => {
      mocks.confirm.mockResolvedValueOnce(false);
      render(
        <MemoryRouter>
          <MemoryBackendsPanel view={view} />
        </MemoryRouter>,
      );

      const deactivateBtn = screen.getByRole("button", { name: "停用外置记忆" });
      fireEvent.click(deactivateBtn);
      await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
      // Canceling confirmation must NOT call PUT /api/memory/provider.
      expect(mocks.setProvider).not.toHaveBeenCalled();

      // Confirming calls setProvider with explicit captured target profile and refreshes provider/status queries.
      mocks.confirm.mockResolvedValueOnce(true);
      fireEvent.click(deactivateBtn);
      await waitFor(() => expect(mocks.setProvider).toHaveBeenCalledWith({ provider: "", profile: "default" }));
      expect(mocks.providersRefetch).toHaveBeenCalled();
      expect(mocks.statusRefetch).toHaveBeenCalled();
    },
  );

  it("prevents double-click duplicate deactivation and surfaces errors", async () => {
    let resolveDeactivate!: (val: { ok: boolean }) => void;
    mocks.setProvider.mockImplementationOnce(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveDeactivate = resolve; }),
    );
    render(
      <MemoryRouter>
        <MemoryBackendsPanel view="config" />
      </MemoryRouter>,
    );

    const deactivateBtn = screen.getByRole("button", { name: "停用外置记忆" }) as HTMLButtonElement;
    fireEvent.click(deactivateBtn);
    await waitFor(() => expect(mocks.setProvider).toHaveBeenCalledTimes(1));
    expect(deactivateBtn.disabled).toBe(true);
    fireEvent.click(deactivateBtn);
    expect(mocks.setProvider).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveDeactivate({ ok: true });
      await Promise.resolve();
    });

    // Error state is presented cleanly.
    mocks.setProvider.mockRejectedValueOnce(new Error("停用失败：配置被锁定"));
    fireEvent.click(deactivateBtn);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("停用失败：配置被锁定");
  });

  it("hides deactivate button when built-in memory only is active", () => {
    mocks.active = "";
    render(
      <MemoryRouter>
        <MemoryBackendsPanel view="config" />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "停用外置记忆" })).toBeNull();
  });

  it("aborts external memory deactivation if active profile changes while confirm dialog is open (P0-2)", async () => {
    const { createStore, Provider } = await import("jotai");
    const { activeProfileAtom } = await import("@/stores/ui");
    const { advanceProfileSwitchGeneration } = await import("@/lib/session-profile");

    let resolveConfirm!: (ok: boolean) => void;
    mocks.confirm.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { resolveConfirm = resolve; }),
    );

    const store = createStore();
    store.set(activeProfileAtom, "alpha");
    render(
      <Provider store={store}>
        <MemoryRouter>
          <MemoryBackendsPanel view="config" />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "停用外置记忆" }));
    await waitFor(() => expect(resolveConfirm).toBeTypeOf("function"));

    // User soft-switches from alpha to beta before clicking Confirm.
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "beta");
    });

    await act(async () => {
      resolveConfirm(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT deactivate beta's external memory!
    expect(mocks.setProvider).not.toHaveBeenCalled();
  });

  it("passes captured targetProfile explicitly to setProvider so PUT targets alpha even on confirm (P0-2)", async () => {
    const { createStore, Provider } = await import("jotai");
    const { activeProfileAtom } = await import("@/stores/ui");
    const store = createStore();
    store.set(activeProfileAtom, "alpha");
    render(
      <Provider store={store}>
        <MemoryRouter>
          <MemoryBackendsPanel view="config" />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "停用外置记忆" }));
    await waitFor(() =>
      expect(mocks.setProvider).toHaveBeenCalledWith({ provider: "", profile: "alpha" }),
    );
  });

  it("aborts deactivation and warns if the active provider on the same profile changes while confirm dialog is open (R3 P1-4)", async () => {
    const { createStore, Provider } = await import("jotai");
    const { activeProfileAtom } = await import("@/stores/ui");
    let resolveConfirm!: (ok: boolean) => void;
    mocks.confirm.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { resolveConfirm = resolve; }),
    );

    const store = createStore();
    store.set(activeProfileAtom, "alpha");
    const view = render(
      <Provider store={store}>
        <MemoryRouter>
          <MemoryBackendsPanel view="config" />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "停用外置记忆" }));
    await waitFor(() => expect(resolveConfirm).toBeTypeOf("function"));

    // While OpenViking's dialog is open on alpha, a refetch updates alpha's active backend to hindsight.
    mocks.active = "hindsight";
    mocks.providersRefetch.mockResolvedValueOnce({ data: { active: "hindsight", options: [] } });
    view.rerender(
      <Provider store={store}>
        <MemoryRouter>
          <MemoryBackendsPanel view="config" />
        </MemoryRouter>
      </Provider>,
    );

    await act(async () => {
      resolveConfirm(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT disconnect Hindsight!
    expect(mocks.setProvider).not.toHaveBeenCalled();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("已变更");
  });
});
