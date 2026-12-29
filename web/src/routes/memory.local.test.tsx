// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { MemoryInfo } from "@/lib/runtime";
import { activeProfileAtom } from "@/stores/ui";
import { MemoryRoute } from "./memory";

const mocks = vi.hoisted(() => ({
  configByProfile: {} as Record<string, Record<string, any> | undefined>,
  configLoading: false,
  patchConfigMutate: vi.fn(),
  patchConfigError: null as Error | null,
  patchConfigReset: vi.fn(),
}));

vi.mock("@/hooks/use-config", async () => {
  const { useAtomValue: readAtom } = await import("jotai");
  const { activeProfileAtom: profileAtom } = await import("@/stores/ui");
  return {
    useConfig: (_enabled?: boolean, profileOverride?: string | null) => {
      const active = readAtom(profileAtom);
      const profile = profileOverride?.trim() || active;
      if (mocks.configLoading) {
        return { data: undefined, isLoading: true };
      }
      return {
        data: mocks.configByProfile[profile] ?? {
          memory: { memory_enabled: true, user_profile_enabled: true, write_approval: false },
        },
        isLoading: false,
      };
    },
    usePatchConfig: () => ({
      mutate: mocks.patchConfigMutate,
      error: mocks.patchConfigError,
      isPending: false,
      reset: mocks.patchConfigReset,
    }),
  };
});

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 }, refetch: vi.fn() }),
}));

vi.mock("./section-shell", () => ({
  SectionShell: ({ children, tabs }: { children: ReactNode; tabs?: ReactNode }) => <main>{tabs}{children}</main>,
}));

vi.mock("@/components/memory/memory-system-tabs", () => ({
  MemorySystemTabs: () => null,
}));

function memoryFixture(label: string): MemoryInfo {
  return {
    memory: {
      content: `${label} entry 0\n§\n${label} entry 1`,
      exists: true,
      lastModified: 1700000000,
      entries: [
        { index: 0, content: `${label} entry 0` },
        { index: 1, content: `${label} entry 1` },
      ],
      charCount: 30,
      charLimit: 2200,
    },
    user: {
      content: `USER PROFILE OF ${label}`,
      exists: true,
      lastModified: 1700000000,
      charCount: 20,
      charLimit: 2200,
    },
    stats: { totalSessions: 1, totalMessages: 2 },
  };
}

beforeEach(() => {
  mocks.configByProfile = {
    "profile-a": {
      memory: {
        memory_enabled: true,
        user_profile_enabled: true,
        write_approval: false,
        memory_char_limit: 2200,
        user_char_limit: 1375,
      },
    },
    "profile-b": {
      memory: {
        memory_enabled: true,
        user_profile_enabled: true,
        write_approval: true,
        memory_char_limit: 3200,
        user_char_limit: 1800,
      },
    },
  };
  mocks.configLoading = false;
  mocks.patchConfigMutate.mockReset();
  mocks.patchConfigError = null;
  mocks.patchConfigReset.mockReset();
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "profile-a",
  };
});

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
  delete window.__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("LocalMemoryRoute profile isolation & delete/edit guards (T1-1 / T1-8)", () => {
  it("disables delete confirmation button while pending to prevent double-click index shift deletion", async () => {
    let resolveRemove!: (ok: boolean) => void;
    const removeMemoryEntry = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveRemove = resolve; }),
    );
    window.hermesDesktop = {
      readMemory: vi.fn(async () => memoryFixture("A")),
      removeMemoryEntry,
      updateMemoryEntry: vi.fn(async () => ({ success: true })),
      addMemoryEntry: vi.fn(async () => ({ success: true })),
      writeUserProfile: vi.fn(async () => ({ success: true })),
    } as unknown as typeof window.hermesDesktop;

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    expect(await screen.findByText("A entry 0")).toBeTruthy();
    const deleteButtons = screen.getAllByRole("button", { name: "删除记忆" });
    fireEvent.click(deleteButtons[0]!);

    const confirmYes = screen.getByRole("button", { name: "是" }) as HTMLButtonElement;
    fireEvent.click(confirmYes);
    await waitFor(() => expect(confirmYes.disabled).toBe(true));
    // Rapid second click must NOT fire another delete for the next entry at index 0.
    fireEvent.click(confirmYes);
    expect(removeMemoryEntry).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRemove(true);
      await Promise.resolve();
    });
  });

  it("disables edit save button when content is emptied and surfaces removeEntry / patchConfig errors", async () => {
    const removeMemoryEntry = vi.fn(async () => false);
    const updateMemoryEntry = vi.fn(async () => ({ success: true }));
    mocks.patchConfigError = new Error("保存记忆开关失败");
    window.hermesDesktop = {
      readMemory: vi.fn(async () => memoryFixture("A")),
      removeMemoryEntry,
      updateMemoryEntry,
      addMemoryEntry: vi.fn(async () => ({ success: true })),
      writeUserProfile: vi.fn(async () => ({ success: true })),
    } as unknown as typeof window.hermesDesktop;

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    expect(await screen.findByText("A entry 0")).toBeTruthy();
    // patchConfig.error renders in the error alert bar.
    expect(screen.getByRole("alert").textContent).toContain("保存记忆开关失败");

    // Empty edit content must disable Save so Rust never silently deletes the entry.
    fireEvent.click(screen.getAllByRole("button", { name: "编辑" })[0]!);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "   " } });
    const saveBtn = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(updateMemoryEntry).not.toHaveBeenCalled();

    // Cancel edit, then trigger a delete that returns false (not found) -> error surfaces!
    mocks.patchConfigError = null;
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getAllByRole("button", { name: "删除记忆" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "是" }));
    expect(await screen.findByText(/没有找到这条记忆/)).toBeTruthy();
  });

  it("resets userDirty, editing, and confirmDelete on first commit (before passive useEffect) when activeProfile switches under warm cache", async () => {
    window.hermesDesktop = {
      readMemory: vi.fn(async () => memoryFixture("B")),
      removeMemoryEntry: vi.fn(async () => true),
      updateMemoryEntry: vi.fn(async () => ({ success: true })),
      addMemoryEntry: vi.fn(async () => ({ success: true })),
      writeUserProfile: vi.fn(async () => ({ success: true })),
    } as unknown as typeof window.hermesDesktop;

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    // Pre-warm both profiles in cache so Profile B renders synchronously on first commit.
    qc.setQueryData(["memory", "profile-a"], memoryFixture("A"));
    qc.setQueryData(["memory", "profile-b"], memoryFixture("B"));

    const layoutValuesOnProfileB: string[] = [];
    function LayoutCommitObserver({ getRoot }: { getRoot: () => HTMLElement }) {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "profile-b") {
          const area = getRoot().querySelector("textarea") as HTMLTextAreaElement | null;
          layoutValuesOnProfileB.push(area?.value ?? "");
        }
      }, [active, getRoot]);
      return null;
    }

    let rootEl!: HTMLElement;
    const { container } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/memory?tab=profile"]}>
            <MemoryRoute />
            <LayoutCommitObserver getRoot={() => rootEl} />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    rootEl = container;

    const profileArea = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    expect(profileArea.value).toBe("USER PROFILE OF A");
    fireEvent.change(profileArea, { target: { value: "DIRTY DRAFT FROM PROFILE A" } });
    expect(profileArea.value).toBe("DIRTY DRAFT FROM PROFILE A");

    // Soft-switch to profile B.
    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });

    // First committed frame (observed inside useLayoutEffect before passive useEffect) must ALREADY show Profile B!
    expect(layoutValuesOnProfileB.length).toBeGreaterThan(0);
    expect(layoutValuesOnProfileB[0]).toBe("USER PROFILE OF B");
    expect(layoutValuesOnProfileB[0]).not.toContain("DIRTY DRAFT FROM PROFILE A");
  });

  it("exposes write_approval toggle and memory/user char limits with validation, defaults 2200/1375, and profile-switch reset (T2-6)", async () => {
    window.hermesDesktop = {
      readMemory: vi.fn(async () => memoryFixture("A")),
      removeMemoryEntry: vi.fn(async () => true),
      updateMemoryEntry: vi.fn(async () => ({ success: true })),
      addMemoryEntry: vi.fn(async () => ({ success: true })),
      writeUserProfile: vi.fn(async () => ({ success: true })),
    } as unknown as typeof window.hermesDesktop;

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["memory", "profile-a"], memoryFixture("A"));
    qc.setQueryData(["memory", "profile-b"], memoryFixture("B"));

    const layoutLimitsOnB: Array<{ mem: string; user: string }> = [];
    let rootEl!: HTMLElement;
    function LayoutLimitObserver() {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "profile-b") {
          const memInput = rootEl.querySelector('input[aria-label="长期记忆字符上限"]') as HTMLInputElement | null;
          const userInput = rootEl.querySelector('input[aria-label="用户画像字符上限"]') as HTMLInputElement | null;
          layoutLimitsOnB.push({ mem: memInput?.value ?? "", user: userInput?.value ?? "" });
        }
      }, [active]);
      return null;
    }

    const { container } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
            <LayoutLimitObserver />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    rootEl = container;

    // 1. write_approval toggle sends memory.write_approval: true.
    const approvalToggle = screen.getByRole("button", { name: "写入前需审批" });
    fireEvent.click(approvalToggle);
    expect(mocks.patchConfigMutate).toHaveBeenCalledWith({
      memory: { write_approval: true },
    });

    // 2. Both char limit inputs initialize with Core defaults (2200 / 1375) and validate bounds.
    const memLimitInput = screen.getByLabelText("长期记忆字符上限") as HTMLInputElement;
    const userLimitInput = screen.getByLabelText("用户画像字符上限") as HTMLInputElement;
    expect(memLimitInput.value).toBe("2200");
    expect(userLimitInput.value).toBe("1375");

    fireEvent.change(userLimitInput, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "保存容量上限" }));
    expect(await screen.findByRole("alert")).toBeTruthy();

    // 3. Unsaved dirty drafts on profile-a MUST reset on first commit when switching to profile-b.
    fireEvent.change(memLimitInput, { target: { value: "9999" } });
    fireEvent.change(userLimitInput, { target: { value: "8888" } });
    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });

    expect(layoutLimitsOnB.length).toBeGreaterThan(0);
    expect(layoutLimitsOnB[0]).toEqual({ mem: "3200", user: "1800" });
  });

  it("enforces Core 8000 cap on memory_char_limit and patches dirty fields only so drawer MEMORY=4444 is never clobbered back to 2200 (P1-3)", async () => {
    const transport = await import("@/lib/transport");
    const putSpy = vi.spyOn(transport, "putJSON").mockResolvedValue({ ok: true });
    window.hermesDesktop = {
      readMemory: vi.fn(async () => memoryFixture("A")),
      removeMemoryEntry: vi.fn(async () => true),
      updateMemoryEntry: vi.fn(async () => ({ success: true })),
      addMemoryEntry: vi.fn(async () => ({ success: true })),
      writeUserProfile: vi.fn(async () => ({ success: true })),
    } as unknown as typeof window.hermesDesktop;

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["memory", "profile-a"], memoryFixture("A"));

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const memLimitInput = screen.getByLabelText("长期记忆字符上限") as HTMLInputElement;
    const userLimitInput = screen.getByLabelText("用户画像字符上限") as HTMLInputElement;

    // 1. 8001 for memory_char_limit must be rejected client-side (Core HTTP 400 cap is 8000).
    fireEvent.change(memLimitInput, { target: { value: "8001" } });
    fireEvent.click(screen.getByRole("button", { name: "保存容量上限" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(putSpy).not.toHaveBeenCalled();

    // Reset draft back to 2200 so only USER is modified next.
    fireEvent.change(memLimitInput, { target: { value: "2200" } });

    // 2. Edit ONLY USER limit (1375 -> 2000), then open drawer and set MEMORY.md to 4444.
    fireEvent.change(userLimitInput, { target: { value: "2000" } });
    fireEvent.click(screen.getByRole("button", { name: "上限" }));
    const drawerInput = screen.getByLabelText("MEMORY.md 容量上限") as HTMLInputElement;
    fireEvent.change(drawerInput, { target: { value: "4444" } });
    fireEvent.click(screen.getByRole("button", { name: "保存上限" }));
    await waitFor(() =>
      expect(putSpy).toHaveBeenCalledWith(
        "/api/config?profile=profile-a",
        { config: { memory: { memory_char_limit: 4444 } } },
        expect.anything(),
      ),
    );

    // 3. Now save the card (where only USER was changed): must ONLY send user_char_limit, NEVER overwrite memory_char_limit back to 2200!
    putSpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "保存容量上限" }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy).toHaveBeenCalledWith(
      "/api/config?profile=profile-a",
      { config: { memory: { user_char_limit: 2000 } } },
      expect.anything(),
    );
  });

  it("disables char limit editing and submission until config finishes loading (P1-3)", () => {
    mocks.configLoading = true;
    window.hermesDesktop = {
      readMemory: vi.fn(async () => memoryFixture("A")),
      removeMemoryEntry: vi.fn(async () => true),
      updateMemoryEntry: vi.fn(async () => ({ success: true })),
      addMemoryEntry: vi.fn(async () => ({ success: true })),
      writeUserProfile: vi.fn(async () => ({ success: true })),
    } as unknown as typeof window.hermesDesktop;

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    expect((screen.getByLabelText("长期记忆字符上限") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("用户画像字符上限") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "保存容量上限" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("locks write_approval and char limit mutations when ui_store profile authority is unresolved and unlocks after clean hydration (R6 P1)", async () => {
    const uiStore = await import("@/lib/ui-store");
    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["memory", "profile-a"], memoryFixture("A"));

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const approvalBtn = screen.getByRole("button", { name: "写入前需审批" }) as HTMLButtonElement;
    expect(approvalBtn.disabled).toBe(false);

    // Lock profile authority (e.g. persistent fetchRuntimeConfig failure after committed restore).
    await act(async () => {
      uiStore.invalidateUiStoreForReconciliation();
    });
    expect(approvalBtn.disabled).toBe(true);
    expect(screen.getByRole("alert")).toBeTruthy();

    // Clean recovery hydration re-enables controls.
    await act(async () => {
      uiStore.__resetUiStoreForTests({ "hermes.active-profile": "profile-a" }, { initialized: true, readable: true });
    });
    expect(approvalBtn.disabled).toBe(false);
  });

  it("blocks entry deletion, stale delete confirmation, add/edit/user writes, and MemoryLimitControl drawer save while authority locked (R7 P0-1)", async () => {
    const uiStore = await import("@/lib/ui-store");
    const transport = await import("@/lib/transport");
    const putSpy = vi.spyOn(transport, "putJSON").mockResolvedValue({ ok: true });
    const removeMemoryEntry = vi.fn(async () => true);
    const addMemoryEntry = vi.fn(async () => ({ success: true }));
    window.hermesDesktop = {
      readMemory: vi.fn(async () => memoryFixture("A")),
      removeMemoryEntry,
      updateMemoryEntry: vi.fn(async () => ({ success: true })),
      addMemoryEntry,
      writeUserProfile: vi.fn(async () => ({ success: true })),
    } as unknown as typeof window.hermesDesktop;

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    qc.setQueryData(["memory", "profile-a"], memoryFixture("A"));

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <MemoryRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Open limit drawer AND inline delete confirmation before lock engages.
    fireEvent.click(screen.getByRole("button", { name: "上限" }));
    fireEvent.click(screen.getAllByRole("button", { name: "删除记忆" })[0]);
    expect(screen.getByRole("button", { name: "是" })).toBeTruthy();
    const drawerInput = screen.getByLabelText("MEMORY.md 容量上限") as HTMLInputElement;
    fireEvent.change(drawerInput, { target: { value: "4444" } });

    // Engage reconciliation lock (e.g. failed post-restore authority read).
    await act(async () => {
      uiStore.invalidateUiStoreForReconciliation();
    });

    // Stale inline delete confirmation must be closed and delete/add buttons disabled.
    expect(screen.queryByRole("button", { name: "是" })).toBeNull();
    expect((screen.getAllByRole("button", { name: "删除记忆" })[0] as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /添加记忆/ }) as HTMLButtonElement).disabled).toBe(true);

    // Drawer input & submit button must be disabled and submitting form must NOT call PUT /api/config.
    const drawerSaveBtn = screen.getByRole("button", { name: "保存上限" }) as HTMLButtonElement;
    expect(drawerInput.disabled).toBe(true);
    expect(drawerSaveBtn.disabled).toBe(true);
    fireEvent.submit(drawerSaveBtn.closest("form")!);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(putSpy).not.toHaveBeenCalled();
    expect(removeMemoryEntry).not.toHaveBeenCalled();
    expect(addMemoryEntry).not.toHaveBeenCalled();
  });
});
