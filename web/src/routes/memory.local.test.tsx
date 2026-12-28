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
  patchConfigMutate: vi.fn(),
  patchConfigError: null as Error | null,
  patchConfigReset: vi.fn(),
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({
    data: { memory: { memory_enabled: true, user_profile_enabled: true } },
    isLoading: false,
  }),
  usePatchConfig: () => ({
    mutate: mocks.patchConfigMutate,
    error: mocks.patchConfigError,
    isPending: false,
    reset: mocks.patchConfigReset,
  }),
}));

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
});
