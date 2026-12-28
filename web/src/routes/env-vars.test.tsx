// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvVarInfo } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";
import { EnvVarsSection } from "./env-vars";

const mocks = vi.hoisted(() => ({
  envByProfile: {} as Record<string, Record<string, EnvVarInfo>>,
  revealEnv: vi.fn(),
  setEnv: vi.fn(),
  deleteEnv: vi.fn(),
}));

vi.mock("@/hooks/use-env", async () => {
  const { useAtomValue: readAtom } = await import("jotai");
  const { activeProfileAtom: profileAtom } = await import("@/stores/ui");
  return {
    useEnvVars: (profileOverride?: string | null) => {
      const active = readAtom(profileAtom);
      const profile = profileOverride?.trim() || active;
      return {
        data: mocks.envByProfile[profile] ?? {},
        isLoading: false,
        isError: false,
        error: null,
        refetch: vi.fn(),
      };
    },
    useSetEnv: () => ({ mutateAsync: mocks.setEnv, isPending: false }),
    useDeleteEnv: () => ({ mutateAsync: mocks.deleteEnv, isPending: false }),
    useRevealEnv: () => ({ mutateAsync: mocks.revealEnv, isPending: false }),
  };
});

beforeEach(() => {
  mocks.envByProfile = {
    "profile-a": {
      OPENAI_API_KEY: {
        is_set: true,
        redacted_value: "sk-***AAAA",
        description: "OpenAI API Key",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    },
    "profile-b": {
      OPENAI_API_KEY: {
        is_set: true,
        redacted_value: "sk-***BBBB",
        description: "OpenAI API Key",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    },
  };
  mocks.revealEnv.mockReset();
  mocks.setEnv.mockReset().mockResolvedValue({ ok: true });
  mocks.deleteEnv.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("EnvVarsSection profile switch isolation (T1-1 / P0-2)", () => {
  it("clears revealed plaintext secret, edit draft, and Copy button on first commit (inside useLayoutEffect before passive useEffect)", async () => {
    mocks.revealEnv.mockResolvedValueOnce({ value: "sk-secret-from-profile-A" });
    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const firstCommitSnapshotsOnB: Array<{ text: string; inputs: string[]; hasCopyBtn: boolean }> = [];
    let rootEl!: HTMLElement;
    function LayoutCommitObserver() {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "profile-b") {
          const inputs = Array.from(rootEl.querySelectorAll("input")).map(
            (el) => (el as HTMLInputElement).value,
          );
          const hasCopyBtn = Array.from(rootEl.querySelectorAll("button")).some(
            (btn) => btn.textContent?.trim() === "复制",
          );
          firstCommitSnapshotsOnB.push({
            text: rootEl.textContent ?? "",
            inputs,
            hasCopyBtn,
          });
        }
      }, [active]);
      return null;
    }

    const { container } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <EnvVarsSection />
          <LayoutCommitObserver />
        </QueryClientProvider>
      </JotaiProvider>,
    );
    rootEl = container;

    // Reveal plaintext secret on profile A.
    fireEvent.click(screen.getByRole("button", { name: "查看" }));
    expect(await screen.findByText("sk-secret-from-profile-A")).toBeTruthy();

    // Also open inline edit and enter a draft value.
    fireEvent.click(screen.getByRole("button", { name: "修改" }));
    const editInput = screen.getByLabelText("编辑 OPENAI_API_KEY") as HTMLInputElement;
    fireEvent.change(editInput, { target: { value: "draft-secret-a" } });
    expect(editInput.value).toBe("draft-secret-a");

    // Soft-switch to profile B.
    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });

    // First committed frame of Profile B (captured inside useLayoutEffect before passive useEffect)
    // must contain ZERO Profile A plaintext secret, ZERO edit draft, and ZERO Copy button.
    expect(firstCommitSnapshotsOnB.length).toBeGreaterThan(0);
    expect(firstCommitSnapshotsOnB[0]!.text).not.toContain("sk-secret-from-profile-A");
    expect(firstCommitSnapshotsOnB[0]!.text).toContain("sk-***BBBB");
    expect(firstCommitSnapshotsOnB[0]!.inputs.join("|")).not.toContain("draft-secret-a");
    expect(firstCommitSnapshotsOnB[0]!.hasCopyBtn).toBe(false);
    expect(screen.queryByLabelText("编辑 OPENAI_API_KEY")).toBeNull();
  });

  it("drops in-flight reveal response from profile A after switching to profile B", async () => {
    let resolveReveal!: (res: { value: string }) => void;
    mocks.revealEnv.mockReturnValueOnce(
      new Promise<{ value: string }>((resolve) => {
        resolveReveal = resolve;
      }),
    );

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <EnvVarsSection />
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "查看" }));
    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });
    await act(async () => {
      resolveReveal({ value: "sk-late-profile-A-secret" });
      await Promise.resolve();
    });

    expect(screen.queryByText("sk-late-profile-A-secret")).toBeNull();
    expect(screen.getByText("sk-***BBBB")).toBeTruthy();
  });
});
