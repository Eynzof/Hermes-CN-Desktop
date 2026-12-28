// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  togglePending: false,
  toggleMutate: vi.fn(),
  patchPending: false,
  patchMutateAsync: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({
    isLoading: false,
    data: {
      model: { supports_vision: false },
      agent: { image_input_mode: "auto" },
      auxiliary: {},
    },
  }),
  useModelInfo: () => ({
    data: { model: "test-model", capabilities: { supports_vision: false } },
  }),
  usePatchConfig: () => ({
    isPending: state.patchPending,
    isError: false,
    error: null,
    mutateAsync: state.patchMutateAsync,
  }),
}));

vi.mock("@/hooks/use-context-inventory", () => ({
  useToolsets: () => ({
    data: [{ name: "vision", enabled: true }],
  }),
  useToggleToolset: () => ({
    isPending: state.togglePending,
    isError: false,
    error: null,
    mutate: state.toggleMutate,
  }),
}));

vi.mock("@/components/settings/auxiliary-slot-editor", () => ({
  AuxiliarySlotEditor: () => <div data-testid="aux-slot-editor" />,
}));

vi.mock("@/components/app-shell/config-hub-tabs", () => ({
  MediaHubTabs: () => <div data-testid="media-hub-tabs" />,
}));

import { VisionSettingsRoute } from "./vision-settings";

function renderVision() {
  return render(
    <MemoryRouter>
      <VisionSettingsRoute />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  state.togglePending = false;
  state.toggleMutate.mockReset();
  state.patchPending = false;
  state.patchMutateAsync.mockReset();
});

describe("VisionSettingsRoute mutation error surfacing and pending guards", () => {
  it("catches handleModeChange rejections and renders an error alert without unhandled rejection", async () => {
    state.patchMutateAsync.mockRejectedValueOnce(new Error("HTTP 500: config write failed"));

    renderVision();

    const select = screen.getByLabelText("图片输入模式") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "text" } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("保存图片输入模式失败：HTTP 500: config write failed");
    expect(screen.queryByText(/图片输入模式已保存/)).toBeNull();
  });

  it("renders toolset toggle errors and disables toggle button while pending", async () => {
    state.toggleMutate.mockImplementation((_vars, opts) => {
      opts?.onError?.(new Error("HTTP 403: forbidden"));
    });

    const { rerender } = renderVision();
    const toggleBtn = screen.getByRole("button", { name: "启用图片理解工具集" });
    fireEvent.click(toggleBtn);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("切换图片理解工具集失败：HTTP 403: forbidden");

    state.togglePending = true;
    state.toggleMutate.mockClear();
    rerender(
      <MemoryRouter>
        <VisionSettingsRoute />
      </MemoryRouter>,
    );

    const disabledToggle = screen.getByRole("button", { name: "启用图片理解工具集" }) as HTMLButtonElement;
    expect(disabledToggle.disabled).toBe(true);
    fireEvent.click(disabledToggle);
    expect(state.toggleMutate).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(disabledToggle.getAttribute("aria-busy")).toBe("true");
    });
  });
});
