// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profile: "default",
  togglePending: false,
  toggleMutate: vi.fn(),
  toggleReset: vi.fn(),
  patchPending: false,
  patchMutateAsync: vi.fn(),
  patchReset: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => state.profile,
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
    reset: state.patchReset,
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
    reset: state.toggleReset,
  }),
}));

vi.mock("@/components/settings/auxiliary-slot-editor", () => ({
  AuxiliarySlotEditor: () => <div data-testid="aux-slot-editor" />,
}));

vi.mock("@/components/app-shell/config-hub-tabs", () => ({
  MediaHubTabs: () => <div data-testid="media-hub-tabs" />,
}));

import s from "@/components/settings/capability-hub.module.css";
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
  state.profile = "default";
  state.togglePending = false;
  state.toggleMutate.mockReset();
  state.toggleReset.mockReset();
  state.patchPending = false;
  state.patchMutateAsync.mockReset();
  state.patchReset.mockReset();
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

  it("resets mutation state and ignores late async results from the previous profile after profile switch", async () => {
    let rejectOldMode!: (err: Error) => void;
    state.patchMutateAsync.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOldMode = reject;
        }),
    );

    const { rerender } = renderVision();
    const select = screen.getByLabelText("图片输入模式") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "native" } });

    await waitFor(() => {
      expect(select.disabled).toBe(true);
    });

    // Switch profile from "default" -> "work" while default's save is still in flight
    state.profile = "work";
    rerender(
      <MemoryRouter>
        <VisionSettingsRoute />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(state.patchReset).toHaveBeenCalled();
      expect((screen.getByLabelText("图片输入模式") as HTMLSelectElement).disabled).toBe(false);
    });

    // Late rejection from "default" must NOT surface on "work"
    rejectOldMode(new Error("stale default save failed"));
    await new Promise((r) => window.setTimeout(r, 20));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/stale default save failed/)).toBeNull();
  });

  it("keeps image_input_mode Select compact inside .rowActions with width applied to the outer wrapper (H234)", () => {
    renderVision();
    const select = screen.getByRole("combobox", { name: "图片输入模式" }) as HTMLSelectElement;
    const wrap = select.parentElement as HTMLSpanElement;
    expect(wrap.style.width).toBe("320px");
    expect(wrap.getAttribute("data-full-width")).toBe("false");
    expect(select.style.width).toBe("");
    expect(select.getAttribute("data-full-width")).toBe("false");
    expect(wrap.parentElement?.classList.contains(s.rowActions)).toBe(true);
  });
});
