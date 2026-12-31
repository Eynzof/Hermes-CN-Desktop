// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profile: "default",
  configModel: { supports_vision: false } as Record<string, unknown> | string | null | undefined,
  modelInfo: {
    model: "test-model",
    capabilities: { supports_vision: false },
  } as { model?: string; capabilities?: { supports_vision?: boolean } } | undefined,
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
      model: state.configModel,
      agent: { image_input_mode: "auto" },
      auxiliary: {},
    },
  }),
  useModelInfo: () => ({
    data: state.modelInfo,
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

const auxSlotEditorMock = vi.hoisted(() => ({
  lastProps: null as Record<string, unknown> | null,
}));

vi.mock("@/components/settings/auxiliary-slot-editor", () => ({
  AuxiliarySlotEditor: (props: Record<string, unknown>) => {
    auxSlotEditorMock.lastProps = props;
    return <div data-testid="aux-slot-editor" />;
  },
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
  state.configModel = { supports_vision: false };
  state.modelInfo = { model: "test-model", capabilities: { supports_vision: false } };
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
    expect(alert.textContent).toContain("保存图片输入模式失败：服务暂时不可用，请稍后重试");
    expect(alert.textContent).not.toContain("HTTP 500");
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
    expect(alert.textContent).toContain("切换图片理解工具集失败：当前没有执行该操作的权限");
    expect(alert.textContent).not.toContain("HTTP 403");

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

describe("VisionSettingsRoute primary model vision capability tri-state alert (H314)", () => {
  it("renders success alert when capabilities.supports_vision is true", () => {
    state.configModel = {};
    state.modelInfo = { model: "gemini-4-hydrogen", capabilities: { supports_vision: true } };

    renderVision();

    const alert = screen.getByRole("status");
    expect(alert.getAttribute("data-tone")).toBe("success");
    expect(alert.textContent).toContain("当前主模型 gemini-4-hydrogen 原生支持看图");
    expect(alert.textContent).not.toContain("不支持原图输入");
    expect(screen.getByRole("button", { name: "切换主模型" })).toBeTruthy();
  });

  it("renders warning alert when capabilities.supports_vision is false", () => {
    state.configModel = {};
    state.modelInfo = { model: "deepseek-chat", capabilities: { supports_vision: false } };

    renderVision();

    const alert = screen.getByRole("status");
    expect(alert.getAttribute("data-tone")).toBe("warning");
    expect(alert.textContent).toContain("当前主模型 deepseek-chat 不支持原图输入");
    expect(alert.textContent).not.toContain("可能不支持原图输入");
    expect(screen.getByRole("button", { name: "切换主模型" })).toBeTruthy();
  });

  it("renders neutral alert when capabilities omits supports_vision and model.supports_vision is unset", () => {
    state.configModel = {};
    state.modelInfo = { model: "gemini-4-hydrogen", capabilities: {} };

    renderVision();

    const alert = screen.getByRole("status");
    expect(alert.getAttribute("data-tone")).toBe("neutral");
    expect(alert.getAttribute("data-tone")).not.toBe("warning");
    expect(alert.textContent).toContain("暂未读取到主模型 gemini-4-hydrogen 的看图能力声明");
    expect(alert.textContent).toContain("「自动」模式下内核会按模型目录自动判定");
    expect(alert.textContent).not.toContain("不支持原图输入");
    expect(screen.getByRole("button", { name: "切换主模型" })).toBeTruthy();
  });

  it.each([
    {
      name: "model.supports_vision=true overrides empty capabilities",
      configModel: { supports_vision: true },
      capabilities: {},
      expectedTone: "success",
      expectedText: "原生支持看图",
    },
    {
      name: "model.supports_vision=true overrides capabilities.supports_vision=false",
      configModel: { supports_vision: true },
      capabilities: { supports_vision: false },
      expectedTone: "success",
      expectedText: "原生支持看图",
    },
    {
      name: "model.supports_vision=false overrides empty capabilities",
      configModel: { supports_vision: false },
      capabilities: {},
      expectedTone: "warning",
      expectedText: "不支持原图输入",
    },
    {
      name: "model.supports_vision=false overrides capabilities.supports_vision=true",
      configModel: { supports_vision: false },
      capabilities: { supports_vision: true },
      expectedTone: "warning",
      expectedText: "不支持原图输入",
    },
  ])("prioritizes explicit config.model.supports_vision: $name", ({
    configModel,
    capabilities,
    expectedTone,
    expectedText,
  }) => {
    state.configModel = configModel;
    state.modelInfo = { model: "custom-relay-model", capabilities };

    renderVision();

    const alert = screen.getByRole("status");
    expect(alert.getAttribute("data-tone")).toBe(expectedTone);
    expect(alert.textContent).toContain(expectedText);
  });

  it("handles string config.model safely with empty capabilities", () => {
    state.configModel = "gemini-4-hydrogen";
    state.modelInfo = { model: "", capabilities: {} };

    renderVision();

    const alert = screen.getByRole("status");
    expect(alert.getAttribute("data-tone")).toBe("neutral");
    expect(alert.textContent).toContain("暂未读取到主模型 当前模型 的看图能力声明");
  });

  it("passes main model fallback into AuxiliarySlotEditor for auto-mode connection probe", () => {
    state.modelInfo = {
      model: "deepseek-v4-flash",
      provider: "deepseek",
      capabilities: { supports_vision: false },
    } as typeof state.modelInfo & { provider?: string };

    renderVision();

    expect(auxSlotEditorMock.lastProps).toMatchObject({
      taskId: "vision",
      saveLabel: "保存图片理解设置",
      mainModelFallback: { provider: "deepseek", model: "deepseek-v4-flash" },
    });
  });
});
