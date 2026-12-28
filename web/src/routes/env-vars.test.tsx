// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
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
  const { useAtomValue } = await import("jotai");
  const { activeProfileAtom: profileAtom } = await import("@/stores/ui");
  return {
    useEnvVars: () => {
      const profile = useAtomValue(profileAtom);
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

describe("EnvVarsSection profile switch isolation (T1-1)", () => {
  it("immediately clears revealed plaintext secret, edit draft, and delete confirmation on profile switch", async () => {
    mocks.revealEnv.mockResolvedValueOnce({ value: "sk-secret-from-profile-A" });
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

    // Profile A's plaintext secret and edit input must be gone immediately.
    await waitFor(() => {
      expect(screen.queryByText("sk-secret-from-profile-A")).toBeNull();
    });
    expect(screen.getByText("sk-***BBBB")).toBeTruthy();
    expect(screen.queryByLabelText("编辑 OPENAI_API_KEY")).toBeNull();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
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
