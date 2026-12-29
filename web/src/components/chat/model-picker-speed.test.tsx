// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult, PendingRouteView } from "@hermes/protocol";
import { __resetUiStoreForTests, type UiTurnStats } from "@/lib/ui-store";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime, gwSessionIdAtom } from "@/stores/chat";
import { classicModeAtom } from "@/stores/ui";
import { ModelPickerPanel } from "./goose-composer-model-picker";

const mockTurnStats: UiTurnStats[] = [];

vi.mock("@/lib/ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ui-store")>();
  return {
    ...actual,
    getUiTurnStatsWindow: vi.fn(async () => mockTurnStats),
  };
});

const options: ModelOptionsResult = {
  provider: "openai-codex",
  model: "gpt-6.3-astra",
  providers: [
    {
      slug: "openai-codex",
      name: "ChatGPT or Codex",
      authenticated: true,
      models: ["gpt-6.3-astra"],
    },
    {
      slug: "deepseek",
      name: "DeepSeek",
      authenticated: true,
      models: ["deepseek-chat", "deepseek-reasoner"],
    },
  ],
};

beforeEach(() => {
  mockTurnStats.length = 0;
  __resetUiStoreForTests({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPicker(extra?: {
  pendingRoute?: PendingRouteView | null;
  sessionBusy?: boolean;
  store?: ReturnType<typeof createStore>;
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = extra?.store ?? createStore();
  const onSelectModel = vi.fn();
  const onClose = vi.fn();
  return {
    store,
    onSelectModel,
    onClose,
    ...render(
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <ModelPickerPanel
              modelSearch=""
              onSearchChange={vi.fn()}
              loading={false}
              error=""
              modelOptions={options}
              selected={{ provider: "openai-codex", model: "gpt-6.3-astra" }}
              pendingRoute={extra?.pendingRoute}
              sessionBusy={extra?.sessionBusy}
              switchingModel={false}
              onSelectModel={onSelectModel}
              onClose={onClose}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    ),
  };
}

describe("ModelPickerPanel — measured tok/s badge & mid-turn hint (H247 0.4)", () => {
  it("displays compact tok/s only when sample count >= 2 within 7 days (integer >=10, 1 decimal <10)", async () => {
    const now = Date.now();
    mockTurnStats.push(
      // openai-codex:gpt-6.3-astra -> 2 samples of 58 tok/s (integer)
      { id: "1", sessionId: "s1", provider: "openai-codex", model: "gpt-6.3-astra", tokensOutput: 116, durationMs: 2_000, ttftMs: 420, completedAt: now - 60_000 },
      { id: "2", sessionId: "s1", provider: "openai-codex", model: "gpt-6.3-astra", tokensOutput: 116, durationMs: 2_000, ttftMs: 480, completedAt: now - 120_000 },
      // deepseek:deepseek-chat -> 2 samples of 6.4 tok/s (1 decimal)
      { id: "3", sessionId: "s1", provider: "deepseek", model: "deepseek-chat", tokensOutput: 64, durationMs: 10_000, ttftMs: 900, completedAt: now - 60_000 },
      { id: "4", sessionId: "s1", provider: "deepseek", model: "deepseek-chat", tokensOutput: 64, durationMs: 10_000, ttftMs: 1_000, completedAt: now - 180_000 },
      // deepseek:deepseek-reasoner -> only 1 sample -> MUST be hidden
      { id: "5", sessionId: "s1", provider: "deepseek", model: "deepseek-reasoner", tokensOutput: 200, durationMs: 2_000, completedAt: now - 60_000 },
    );

    renderPicker();

    const astraRow = screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" });
    await waitFor(() => {
      expect(within(astraRow).getByTestId("model-picker-speed").textContent).toBe("58 tok/s");
    });

    const deepseekChatRow = screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" });
    expect(within(deepseekChatRow).getByTestId("model-picker-speed").textContent).toBe("6.4 tok/s");

    const reasonerRow = screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-reasoner" });
    expect(within(reasonerRow).queryByTestId("model-picker-speed")).toBeNull();
  });

  it("shows calm mid-turn hint banner when pendingRoute or sessionBusy is active, and hides when idle", () => {
    const first = renderPicker({ sessionBusy: false, pendingRoute: null });
    expect(screen.queryByTestId("model-picker-midturn-hint")).toBeNull();
    first.unmount();

    const second = renderPicker({ sessionBusy: true });
    expect(screen.getByTestId("model-picker-midturn-hint").textContent).toContain(
      "当前回合继续运行，所选将于下一轮生效",
    );
    second.unmount();

    renderPicker({
      sessionBusy: false,
      pendingRoute: { provider: "deepseek", model: "deepseek-chat", token: "tok-1", state: "queued" },
    });
    expect(screen.getByTestId("model-picker-midturn-hint").textContent).toContain(
      "当前回合继续运行，所选将于下一轮生效",
    );
  });

  it("does not misreport mid-turn hint from global background streaming when sessionBusy is unset (P1-4)", () => {
    const store = createStore();
    store.set(gwSessionIdAtom, "bg-other-session");
    store.set(chatRuntimeBySessionAtom, {
      "bg-other-session": {
        ...createEmptyChatRuntime(1_000),
        streamStatus: "streaming",
      },
    });

    renderPicker({ store, pendingRoute: null });
    expect(screen.queryByTestId("model-picker-midturn-hint")).toBeNull();
  });

  it("immediately applies and closes picker on model click when classicMode.instantModelPicker is enabled (P0-3)", () => {
    const store = createStore();
    store.set(classicModeAtom, { instantModelPicker: true });
    const { onSelectModel, onClose } = renderPicker({ store });

    expect(screen.getByText(/点选即生效并关闭/)).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));
    expect(onSelectModel).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "deepseek", model: "deepseek-chat" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
