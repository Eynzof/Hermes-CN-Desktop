// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { ModelPickerPanel } from "./goose-composer-model-picker";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([["Win32", "Ctrl"], ["MacIntel", "⌘"]])("在 %s 显示对应的默认模型快捷键", (platform, key) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  const modelOptions = { providers: [{ slug: "trial", name: "Trial", authenticated: true, models: ["example"] }] } as ModelOptionsResult;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ModelPickerPanel modelSearch="example" onSearchChange={vi.fn()} loading={false} error=""
          modelOptions={modelOptions} switchingModel={false} onSelectModel={vi.fn()} onClose={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText(`单击切换当前对话的模型 · ${key} 单击同时设为默认模型`)).toBeTruthy();
  const rows = screen.getAllByLabelText(/^切换到 Trial 的 example$/);
  for (const row of rows) {
    expect(row.title).toBe(`单击切换当前对话的模型 · 按住 ${key} 单击同时设为默认模型`);
  }
});
