// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { invalidateModelOptionsCache } from "@/lib/model-options-cache";
import { GooseComposer } from "./goose-composer";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const providerA = { slug: "custom:a", name: "服务 A", authenticated: true, models: ["model-a"] };
const providerB = { slug: "custom:b", name: "服务 B", authenticated: true, models: ["model-b"] };
const original = { providers: [providerA] } as ModelOptionsResult;
const updated = { providers: [providerA, providerB] } as ModelOptionsResult;
const selected = { provider: "custom:session", model: "session-override" };

function mountPicker(
  initial: ModelOptionsResult | null,
  loadOptions: () => Promise<ModelOptionsResult> = async () => original,
  onSelect = vi.fn(),
) {
  const send = vi.fn();
  const client = new QueryClient();
  const composer = (options: ModelOptionsResult | null) => (
    <QueryClientProvider client={client}><MemoryRouter>
      <GooseComposer initial="保留草稿" submitShortcut="ctrl-enter" onSend={send}
        modelPicker={{ selected, initialOptions: options, loadOptions, onSelect }} />
    </MemoryRouter></QueryClientProvider>
  );
  const { rerender } = render(composer(initial));
  fireEvent.click(screen.getByRole("button", { name: /模型.*session-override/ }));
  return { update: (options: ModelOptionsResult) => rerender(composer(options)), send };
}

const newModel = { name: "切换到 服务 B 的 model-b" };

it("目录更新后显示新增服务商且保留会话覆盖", async () => {
  const view = mountPicker(original);
  expect(screen.queryByRole("option", newModel)).toBeNull();
  view.update(updated);
  await screen.findByRole("option", newModel);
  expect(screen.getByRole("option", { name: /session-override/ }).getAttribute("aria-selected")).toBe("true");
});

it("先发出的加载晚于新目录返回时保留新目录", async () => {
  let finish!: (options: ModelOptionsResult) => void;
  const pending = new Promise<ModelOptionsResult>(resolve => { finish = resolve; });
  const load = vi.fn(() => pending);
  const view = mountPicker(null, load);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  view.update(updated);
  await screen.findByRole("option", newModel);
  await act(async () => { finish(original); await pending; });
  expect(screen.queryByRole("option", newModel)).toBeTruthy();
});

it("更新目录时已开始的模型切换与后续发送保持同一路由", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const select = vi.fn(() => pending);
  const view = mountPicker(original, undefined, select);
  fireEvent.click(screen.getByRole("option", { name: "切换到 服务 A 的 model-a" }));
  view.update(updated);
  await screen.findByRole("option", newModel);
  fireEvent.keyDown(screen.getByRole("combobox", { name: /搜索模型/ }), { key: "Enter", ctrlKey: true });
  expect(view.send).not.toHaveBeenCalled();
  await act(async () => { finish(); await pending; });
  expect(view.send).toHaveBeenCalledTimes(1);
  expect(view.send.mock.calls[0][0]).toMatchObject({ text: "保留草稿", modelSelection: { provider: "custom:a", model: "model-a" } });
});

it("invalidateModelOptionsCache() 触发后 GooseComposer 自动丢弃旧快照并重新加载含 google-ai-ultra 的新列表", async () => {
  const withGoogleUltra: ModelOptionsResult = {
    providers: [
      providerA,
      {
        slug: "google-ai-ultra",
        name: "Google AI Ultra",
        authenticated: true,
        models: [
          "gemini-4-hydrogen",
          "gemini-4-neon",
          "gemini-4-carbon",
          "gemini-3.5-flash-lite",
          "gemini-flash-lite-latest",
        ],
      },
    ],
  };

  let catalog: ModelOptionsResult = original;
  const loadOptions = vi.fn(async () => catalog);
  const client = new QueryClient();

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GooseComposer
          onSend={vi.fn()}
          modelPicker={{
            selected,
            initialOptions: null,
            loadOptions,
            onSelect: vi.fn(),
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const trigger = screen.getByRole("button", { name: /模型.*session-override/ });
  fireEvent.click(trigger);
  await screen.findByRole("option", { name: "切换到 服务 A 的 model-a" });
  expect(screen.queryByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" })).toBeNull();
  const callsBeforeInvalidate = loadOptions.mock.calls.length;

  // Close picker, authorize OAuth (which invalidates model-options cache), then re-open picker.
  fireEvent.click(screen.getByRole("button", { name: "关闭模型选择" }));
  catalog = withGoogleUltra;
  act(() => {
    invalidateModelOptionsCache();
  });

  fireEvent.click(trigger);
  await screen.findByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" });
  expect(loadOptions.mock.calls.length).toBeGreaterThan(callsBeforeInvalidate);
  expect(screen.getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-hydrogen" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-carbon" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-3.5-flash-lite" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-flash-lite-latest" })).toBeTruthy();
});

const FALLBACK_WARNING = "Live model discovery is unavailable; showing bundled fallback models.";
const codexFallback: ModelOptionsResult = {
  provider: "openai-codex",
  model: "gpt-5.4",
  providers: [
    {
      slug: "openai-codex",
      name: "ChatGPT or Codex",
      authenticated: true,
      models: ["gpt-5.4"],
      warning: FALLBACK_WARNING,
    },
  ],
};
const codexLive: ModelOptionsResult = {
  provider: "openai-codex",
  model: "gpt-5.4",
  providers: [
    {
      slug: "openai-codex",
      name: "ChatGPT or Codex",
      authenticated: true,
      models: ["gpt-6.3-astra", "gpt-5.4"],
    },
  ],
};

it("中文化 fallback 提示并支持点击立即刷新拉取最新模型且不清空当前列表", async () => {
  let resolveRefresh!: (value: ModelOptionsResult) => void;
  const refreshPromise = new Promise<ModelOptionsResult>((resolve) => {
    resolveRefresh = resolve;
  });
  const loadOptions = vi.fn(() => refreshPromise);
  mountPicker(codexFallback, loadOptions);

  expect(screen.queryByText(FALLBACK_WARNING)).toBeNull();
  expect(
    screen.getByText("正在同步在线模型列表，当前暂展示内置列表（部分账号专属模型将在同步完成后显示）"),
  ).toBeTruthy();
  expect(screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-5.4" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "立即刷新" }));
  expect(loadOptions).toHaveBeenCalledTimes(1);
  // 刷新中不清空当前可见模型列表
  expect(screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-5.4" })).toBeTruthy();

  await act(async () => {
    resolveRefresh(codexLive);
    await refreshPromise;
  });

  await screen.findByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" });
  expect(
    screen.queryByText("正在同步在线模型列表，当前暂展示内置列表（部分账号专属模型将在同步完成后显示）"),
  ).toBeNull();
});

it("弹窗打开期间存在 fallback warning 时自动静默刷新并拉出 gpt-6.3-astra", async () => {
  vi.useFakeTimers();
  const loadOptions = vi.fn(async () => codexLive);
  mountPicker(codexFallback, loadOptions);

  expect(loadOptions).not.toHaveBeenCalled();
  expect(screen.queryByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeNull();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500);
  });

  expect(loadOptions).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "立即刷新" })).toBeNull();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(loadOptions).toHaveBeenCalledTimes(1);
});

it("持续 fallback 时单次弹窗打开最多自动重试 2 次并切换为重试提示文案", async () => {
  vi.useFakeTimers();
  const loadOptions = vi.fn(async () => codexFallback);
  mountPicker(codexFallback, loadOptions);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500);
  });
  expect(loadOptions).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500);
  });
  expect(loadOptions).toHaveBeenCalledTimes(2);
  expect(screen.getByText("在线模型列表暂未同步，当前展示内置列表，可点击刷新重试")).toBeTruthy();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(loadOptions).toHaveBeenCalledTimes(2);
});

it("存在 2 个及以上已配置服务商时展示按厂商快捷筛选并支持切换与重置", async () => {
  const multiProvider: ModelOptionsResult = {
    provider: "google-ai-ultra",
    model: "gemini-4-neon",
    providers: [
      {
        slug: "google-ai-ultra",
        name: "Google AI Ultra",
        authenticated: true,
        models: ["gemini-4-neon", "gemini-4-hydrogen"],
      },
      {
        slug: "openai-codex",
        name: "ChatGPT or Codex",
        authenticated: true,
        models: ["gpt-6.3-astra", "gpt-5.4"],
      },
      {
        slug: "custom:strata",
        name: "Strata 本地",
        authenticated: true,
        models: ["qwen3-coder"],
      },
    ],
  };

  // 单服务商不展示厂商筛选条
  const singleClient = new QueryClient();
  render(
    <QueryClientProvider client={singleClient}>
      <MemoryRouter>
        <GooseComposer
          onSend={vi.fn()}
          modelPicker={{
            selected: { provider: "openai-codex", model: "gpt-5.4" },
            initialOptions: codexLive,
            loadOptions: async () => codexLive,
            onSelect: vi.fn(),
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-5.4/ }));
  expect(screen.queryByRole("group", { name: "按厂商筛选" })).toBeNull();
  expect(screen.queryByRole("button", { name: /全部厂商/ })).toBeNull();
  cleanup();

  // 多服务商展示「全部厂商」与各服务商 chip
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GooseComposer
          onSend={vi.fn()}
          modelPicker={{
            selected: { provider: "google-ai-ultra", model: "gemini-4-neon" },
            initialOptions: multiProvider,
            loadOptions: async () => multiProvider,
            onSelect: vi.fn(),
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /模型.*gemini-4-neon/ }));

  const providerFilterBar = screen.getByRole("group", { name: "按厂商筛选" });
  const allProvidersBtn = within(providerFilterBar).getByRole("button", { name: /全部厂商/ });
  const ultraChip = within(providerFilterBar).getByRole("button", { name: /Google AI Ultra/ });
  const codexChip = within(providerFilterBar).getByRole("button", { name: /ChatGPT or Codex/ });
  const strataChip = within(providerFilterBar).getByRole("button", { name: /Strata 本地/ });

  expect(allProvidersBtn.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "切换到 Strata 本地 的 qwen3-coder" })).toBeTruthy();

  // 点击 ChatGPT or Codex 仅保留 Codex 模型
  fireEvent.click(codexChip);
  expect(codexChip.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" })).toBeNull();
  expect(screen.queryByRole("option", { name: "切换到 Strata 本地 的 qwen3-coder" })).toBeNull();

  // 与搜索组合筛选生效
  fireEvent.change(screen.getByRole("combobox", { name: /搜索模型/ }), { target: { value: "astra" } });
  expect(screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-5.4" })).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: /搜索模型/ }), { target: { value: "" } });

  // 切换到 Google AI Ultra（单选互斥）
  fireEvent.click(ultraChip);
  expect(ultraChip.getAttribute("aria-pressed")).toBe("true");
  expect(codexChip.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeNull();

  // 再次点击当前已选厂商芯片恢复全部厂商
  fireEvent.click(ultraChip);
  expect(allProvidersBtn.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "切换到 Strata 本地 的 qwen3-coder" })).toBeTruthy();

  // 选 Strata 本地后关闭再打开弹窗自动重置回全部厂商
  fireEvent.click(strataChip);
  expect(screen.queryByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "关闭模型选择" }));
  fireEvent.click(screen.getByRole("button", { name: /模型.*gemini-4-neon/ }));
  expect(screen.getByRole("button", { name: /全部厂商/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" })).toBeTruthy();
});
