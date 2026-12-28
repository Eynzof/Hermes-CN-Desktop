// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { McpRoute } from "./mcp";

vi.mock("@/hooks/use-mcp", async () => {
  const { useAtomValue: readAtom } = await import("jotai");
  const { activeProfileAtom: profileAtom } = await import("@/stores/ui");
  return {
    reloadMcp: vi.fn().mockResolvedValue({ status: "reloaded" }),
    useMcpServersFull: () => {
      const profile = readAtom(profileAtom);
      return {
        data: [
          {
            name: profile === "profile-a" ? "srv-a" : "srv-b",
            transport: "http",
            url: `https://${profile}.example/mcp`,
            args: [],
            env: {},
            enabled: true,
          },
        ],
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      };
    },
    useAddMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
    useDeleteMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
    useSetMcpEnabled: () => ({ mutate: vi.fn(), isPending: false }),
    useTestMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
  };
});

vi.mock("@/hooks/use-mcp-oauth", () => ({
  useMcpOAuth: () => ({
    busy: false,
    authorizing: false,
    message: "",
    authorize: vi.fn().mockResolvedValue(false),
    cancel: vi.fn(),
    logout: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("McpRoute first-commit profile isolation (P0-2)", () => {
  it("unmounts open add-server dialog and draft inputs on first commit (before passive useEffect) when activeProfile switches", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const layoutSnapshotsOnB: string[] = [];
    let rootEl!: HTMLElement;
    function LayoutCommitObserver() {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "profile-b") {
          const dialogText = document.body.textContent ?? "";
          const inputValues = Array.from(document.body.querySelectorAll("input"))
            .map((el) => (el as HTMLInputElement).value)
            .join("|");
          layoutSnapshotsOnB.push(`${dialogText}::${inputValues}`);
        }
      }, [active]);
      return null;
    }

    const { container } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <McpRoute />
              <LayoutCommitObserver />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    rootEl = container;
    void rootEl;

    // Open Add Server modal on Profile A and type draft values.
    fireEvent.click(screen.getByRole("button", { name: "添加服务" }));
    const nameInput = screen.getByPlaceholderText("例如 filesystem") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "profile-a-secret-mcp" } });
    expect(nameInput.value).toBe("profile-a-secret-mcp");

    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });

    // First committed frame of Profile B must contain ZERO Profile A dialog or draft.
    expect(layoutSnapshotsOnB.length).toBeGreaterThan(0);
    expect(layoutSnapshotsOnB[0]).not.toContain("profile-a-secret-mcp");
    expect(layoutSnapshotsOnB[0]).toContain("srv-b");
    expect(screen.queryByPlaceholderText("例如 filesystem")).toBeNull();
  });
});
