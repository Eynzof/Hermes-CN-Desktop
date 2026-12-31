// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoaConfigResponse, ModelOptionsResult } from "@hermes/protocol";
import { __resetAcceptedModelsForTests } from "@/lib/confirm-session-model";
import { __resetSessionProfilesForTests, rememberSessionProfile } from "@/lib/session-profile";
import { activeSessionIdAtom } from "@/stores/ui";
import { MoaPanel } from "./settings-moa-panel";

const navigateMock = vi.fn();
const mutateAsyncMock = vi.fn();
const rememberLastUsedModelMock = vi.fn();
const rememberSessionModelOverrideMock = vi.fn();
const setSessionModelMock = vi.fn();
const clearModelConfirmTokenMock = vi.fn();
const confirmMock = vi.fn();
const resolveGatewaySessionIdMock = vi.fn();
const isGatewaySessionAttachedMock = vi.fn();
let gatewayConnectionState: "idle" | "connecting" | "open" | "closed" | "error" = "open";

const BASE_MOA_CONFIG: MoaConfigResponse = {
  default_preset: "default",
  active_preset: "default",
  presets: {
    default: {
      enabled: true,
      reference_models: [
        {
          provider: "openai-codex",
          model: "gpt-6.3-astra",
          reasoning_effort: "high",
          enabled: true,
        },
      ],
      aggregator: {
        provider: "google-ai-ultra",
        model: "gemini-4-neon",
        reasoning_effort: "xhigh",
      },
      fanout: "user_turn",
      degraded_reference_policy: "loud",
      reference_timeout: null,
      reference_temperature: null,
      aggregator_temperature: null,
    },
    review: {
      enabled: true,
      reference_models: [
        { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh", enabled: true },
        { provider: "openai-codex", model: "gpt-6.3-astra", reasoning_effort: "xhigh", enabled: true },
      ],
      aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
      fanout: "user_turn",
      degraded_reference_policy: "loud",
      reference_timeout: null,
      reference_temperature: null,
      aggregator_temperature: null,
    },
  },
};

const MODEL_OPTIONS: ModelOptionsResult = {
  model: "gemini-4-neon",
  provider: "google-ai-ultra",
  providers: [
    {
      slug: "google-ai-ultra",
      name: "Google AI Ultra",
      authenticated: true,
      models: ["gemini-4-neon", "gemini-3-flash"],
    },
    {
      slug: "openai-codex",
      name: "Codex Subscription",
      authenticated: true,
      models: ["gpt-6.3-astra", "gpt-5.4"],
    },
  ],
};

let currentMoaData: MoaConfigResponse = structuredClone(BASE_MOA_CONFIG);

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connectionState: gatewayConnectionState,
    setSessionModel: (...args: unknown[]) => setSessionModelMock(...args),
    clearModelConfirmToken: (...args: unknown[]) => clearModelConfirmTokenMock(...args),
  }),
}));

vi.mock("@/lib/use-confirm", () => ({
  useOptionalConfirm: () => ({
    confirm: (...args: unknown[]) => confirmMock(...args),
  }),
}));

vi.mock("@/lib/session-model-override", () => ({
  rememberSessionModelOverride: (...args: unknown[]) => rememberSessionModelOverrideMock(...args),
}));

vi.mock("@/lib/session-map", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-map")>();
  return {
    ...actual,
    resolveGatewaySessionId: (...args: unknown[]) => resolveGatewaySessionIdMock(...args),
    isGatewaySessionAttached: (...args: unknown[]) => isGatewaySessionAttachedMock(...args),
  };
});

vi.mock("@/hooks/use-moa-config", () => ({
  useMoaConfig: () => ({
    data: currentMoaData,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useMoaSource: () => ({
    data: null,
    isLoading: false,
    isFetching: false,
    refetch: vi.fn().mockResolvedValue({ isError: false, data: null }),
  }),
  useSaveMoaConfig: () => ({
    isPending: false,
    mutateAsync: mutateAsyncMock,
  }),
}));

vi.mock("@/hooks/use-model-options", () => ({
  useModelOptions: () => ({
    data: MODEL_OPTIONS,
  }),
}));

vi.mock("@/lib/last-used-model", () => ({
  rememberLastUsedModel: (...args: unknown[]) => rememberLastUsedModelMock(...args),
}));

function renderPanel(initialEntry = "/models#moa") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <MoaPanel />
    </MemoryRouter>,
  );
}

describe("MoaPanel Master-Detail workbench", () => {
  beforeEach(() => {
    currentMoaData = structuredClone(BASE_MOA_CONFIG);
    mutateAsyncMock.mockReset();
    navigateMock.mockReset();
    rememberLastUsedModelMock.mockReset();
    rememberSessionModelOverrideMock.mockReset();
    setSessionModelMock.mockReset().mockResolvedValue({});
    clearModelConfirmTokenMock.mockReset();
    confirmMock.mockReset().mockResolvedValue(true);
    resolveGatewaySessionIdMock.mockReset().mockReturnValue(undefined);
    isGatewaySessionAttachedMock.mockReset().mockReturnValue(false);
    gatewayConnectionState = "open";
    __resetAcceptedModelsForTests();
    __resetSessionProfilesForTests();
    getDefaultStore().set(activeSessionIdAtom, null);
  });

  afterEach(() => {
    cleanup();
    getDefaultStore().set(activeSessionIdAtom, null);
  });

  it("renders Master-Detail preset list, starter templates, and per-slot reasoning controls", () => {
    renderPanel();
    expect(screen.getByTestId("moa-workbench")).toBeTruthy();
    expect(screen.getByTestId("moa-preset-item-default")).toBeTruthy();
    expect(screen.getByTestId("moa-preset-item-review")).toBeTruthy();
    expect(screen.getByTestId("moa-template-dual-review")).toBeTruthy();
    expect(screen.getByTestId("moa-template-advisor-executor")).toBeTruthy();

    const refEffort = screen.getByTestId("moa-ref-effort-0") as HTMLSelectElement;
    expect(refEffort.value).toBe("high");
    const aggEffort = screen.getByTestId("moa-aggregator-effort") as HTMLSelectElement;
    expect(aggEffort.value).toBe("xhigh");
  });

  it("creates a new preset via modal with real-time validation without mutating default", async () => {
    mutateAsyncMock.mockImplementation(async (next: MoaConfigResponse) => next);
    renderPanel();

    fireEvent.click(screen.getByTestId("moa-new-preset-btn"));
    const input = await screen.findByTestId("moa-new-preset-name-input");

    // Invalid reserved name -> confirm disabled & error shown
    fireEvent.change(input, { target: { value: "reset" } });
    expect(screen.getByRole("alert").textContent).toContain("reset");
    expect((screen.getByTestId("moa-new-preset-confirm-btn") as HTMLButtonElement).disabled).toBe(true);

    // Consecutive spaces -> invalid
    fireEvent.change(input, { target: { value: "Neon  Astra" } });
    expect(screen.getByRole("alert").textContent).toContain("连续空格");

    // Valid name -> creates preset cleanly
    fireEvent.change(input, { target: { value: "Neon × Astra 联合评审" } });
    fireEvent.click(screen.getByTestId("moa-new-preset-confirm-btn"));

    await waitFor(() => expect(mutateAsyncMock).toHaveBeenCalledTimes(1));
    const savedPayload = mutateAsyncMock.mock.calls[0]![0] as MoaConfigResponse;
    expect(savedPayload.presets["Neon × Astra 联合评审"]).toBeDefined();
    expect(savedPayload.presets["Neon × Astra 联合评审"]!.reference_models).toHaveLength(2);
    // Original default preset remains intact
    expect(savedPayload.presets.default).toEqual(BASE_MOA_CONFIG.presets.default);
  });

  it("saves per-slot reasoning_effort, enabled toggle, and advanced parameters", async () => {
    mutateAsyncMock.mockImplementation(async (next: MoaConfigResponse) => next);
    renderPanel();

    fireEvent.change(screen.getByTestId("moa-ref-effort-0"), { target: { value: "max" } });
    fireEvent.click(screen.getByTestId("moa-ref-enabled-0"));
    fireEvent.click(screen.getByTestId("moa-advanced-toggle"));

    fireEvent.change(screen.getByLabelText("触发频次"), { target: { value: "per_iteration" } });
    fireEvent.change(screen.getByLabelText("参考超时（秒）"), { target: { value: "240" } });
    fireEvent.change(screen.getByLabelText("失败降级策略"), {
      target: { value: "silent" },
    });
    fireEvent.change(screen.getByLabelText("参考模型温度"), { target: { value: "0.3" } });

    expect(screen.getByTestId("moa-dirty-indicator")).toBeTruthy();
    fireEvent.click(screen.getByTestId("moa-save-btn"));

    await waitFor(() => expect(mutateAsyncMock).toHaveBeenCalledTimes(1));
    const saved = mutateAsyncMock.mock.calls[0]![0] as MoaConfigResponse;
    expect(saved.presets.default!.reference_models[0]!.reasoning_effort).toBe("max");
    expect(saved.presets.default!.reference_models[0]!.enabled).toBe(false);
    expect(saved.presets.default!.fanout).toBe("per_iteration");
    expect(saved.presets.default!.reference_timeout).toBe(240);
    expect(saved.presets.default!.degraded_reference_policy).toBe("silent");
    expect(saved.presets.default!.reference_temperature).toBe(0.3);
  });

  it("guards dirty state when switching presets and rolls back completely on save failure", async () => {
    renderPanel();

    // Dirty the current preset
    fireEvent.change(screen.getByTestId("moa-ref-effort-0"), { target: { value: "max" } });
    // Attempt to switch to "review" -> dirty guard dialog opens
    fireEvent.click(screen.getByTestId("moa-preset-item-review"));
    expect(await screen.findByText("未保存的预设修改")).toBeTruthy();

    // Discard switches cleanly without calling save
    fireEvent.click(screen.getByTestId("moa-dirty-discard-btn"));
    expect(mutateAsyncMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("moa-preset-item-review").getAttribute("data-active")).toBe("true");

    // Now test save failure rollback on create
    mutateAsyncMock.mockRejectedValueOnce(new Error("422 Unprocessable Entity"));
    fireEvent.click(screen.getByTestId("moa-new-preset-btn"));
    const input = await screen.findByTestId("moa-new-preset-name-input");
    fireEvent.change(input, { target: { value: "Ghost Preset" } });
    fireEvent.click(screen.getByTestId("moa-new-preset-confirm-btn"));

    await waitFor(() => expect(screen.getByTestId("moa-error-banner")).toBeTruthy());
    expect(screen.getByTestId("moa-error-banner").textContent).toContain("保存 MoA 配置失败");
    expect(screen.getByTestId("moa-error-banner").textContent).not.toContain("422 Unprocessable Entity");
    // No ghost preset in the sidebar list; active selection rolled back to review
    expect(screen.queryByTestId("moa-preset-item-Ghost Preset")).toBeNull();
    expect(screen.getByTestId("moa-preset-item-review").getAttribute("data-active")).toBe("true");
  });

  it("sets MoA preset as active model and navigates to chat on try-in-chat click", async () => {
    mutateAsyncMock.mockImplementation(async (next: MoaConfigResponse) => next);
    renderPanel("/models?preset=review#moa");

    expect(screen.getByTestId("moa-preset-item-review").getAttribute("data-active")).toBe("true");
    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));

    await waitFor(() => expect(rememberLastUsedModelMock).toHaveBeenCalledWith({
      provider: "moa",
      model: "review",
      providerName: "Mixture of Agents",
    }));
    expect(navigateMock).toHaveBeenCalledWith("/");
  });

  it("refuses to write fake model override or navigate when active session has no live gateway mapping", async () => {
    getDefaultStore().set(activeSessionIdAtom, "sess-unmapped");
    resolveGatewaySessionIdMock.mockReturnValue(undefined);
    isGatewaySessionAttachedMock.mockReturnValue(false);
    renderPanel("/models?preset=review#moa");

    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));

    const banner = await screen.findByTestId("moa-error-banner");
    expect(banner.textContent).toContain("活跃网关会话映射");
    expect(setSessionModelMock).not.toHaveBeenCalled();
    expect(rememberSessionModelOverrideMock).not.toHaveBeenCalled();
    expect(rememberLastUsedModelMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("refuses to write fake model override or navigate when gateway is disconnected", async () => {
    getDefaultStore().set(activeSessionIdAtom, "sess-live");
    resolveGatewaySessionIdMock.mockReturnValue("gw-live");
    isGatewaySessionAttachedMock.mockReturnValue(true);
    gatewayConnectionState = "closed";
    renderPanel("/models?preset=review#moa");

    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));

    const banner = await screen.findByTestId("moa-error-banner");
    expect(banner.textContent).toContain("当前网关未连接");
    expect(setSessionModelMock).not.toHaveBeenCalled();
    expect(rememberSessionModelOverrideMock).not.toHaveBeenCalled();
    expect(rememberLastUsedModelMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("does not write override or navigate when setSessionModel RPC fails", async () => {
    getDefaultStore().set(activeSessionIdAtom, "sess-live");
    resolveGatewaySessionIdMock.mockReturnValue("gw-live");
    isGatewaySessionAttachedMock.mockReturnValue(true);
    setSessionModelMock.mockRejectedValueOnce(new Error("gateway unreachable"));
    renderPanel("/models?preset=review#moa");

    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));

    const banner = await screen.findByTestId("moa-error-banner");
    expect(banner.textContent).toContain("切换模型失败");
    expect(banner.textContent).not.toContain("gateway unreachable");
    expect(setSessionModelMock).toHaveBeenCalledWith("gw-live", "review", "moa", undefined, "default");
    expect(rememberSessionModelOverrideMock).not.toHaveBeenCalled();
    expect(rememberLastUsedModelMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("handles confirm_required: blocks on cancel and commits override + navigation only after backend confirmation", async () => {
    getDefaultStore().set(activeSessionIdAtom, "sess-guarded");
    resolveGatewaySessionIdMock.mockReturnValue("gw-guarded");
    isGatewaySessionAttachedMock.mockReturnValue(true);
    setSessionModelMock
      .mockResolvedValueOnce({ confirm_required: true, confirm_message: "确认切换到 MoA 昂贵模型组合？" })
      .mockResolvedValueOnce({ confirm_required: true, confirm_message: "确认切换到 MoA 昂贵模型组合？" })
      .mockResolvedValueOnce({ confirm_required: false });
    confirmMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    renderPanel("/models?preset=review#moa");

    // 1. User cancels confirmation -> no override, no navigation, clear notice.
    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));
    const cancelBanner = await screen.findByTestId("moa-error-banner");
    expect(cancelBanner.textContent).toContain("已取消切换模型");
    expect(rememberSessionModelOverrideMock).not.toHaveBeenCalled();
    expect(rememberLastUsedModelMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();

    // 2. User accepts confirmation -> re-sends confirmed=true -> writes override & navigates.
    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith("/tasks/sess-guarded"));
    expect(setSessionModelMock).toHaveBeenLastCalledWith("gw-guarded", "review", "moa", true, "default");
    expect(rememberSessionModelOverrideMock).toHaveBeenCalledWith("sess-guarded", {
      provider: "moa",
      model: "review",
      providerName: "Mixture of Agents",
    });
    expect(rememberLastUsedModelMock).toHaveBeenCalledWith({
      provider: "moa",
      model: "review",
      providerName: "Mixture of Agents",
    });
  });

  it("P0-B: aligns setSessionModel, confirmSessionModel, and onCancel clearModelConfirmToken to the session's true ownerProfile instead of activeProfile", async () => {
    // Active profile in UI hook is "default", while the attached conversation belongs to "chief"!
    getDefaultStore().set(activeSessionIdAtom, "sess-chief");
    resolveGatewaySessionIdMock.mockReturnValue("gw-chief");
    isGatewaySessionAttachedMock.mockReturnValue(true);
    rememberSessionProfile("gw-chief", "chief");
    rememberSessionProfile("sess-chief", "chief");

    setSessionModelMock
      .mockResolvedValueOnce({ confirm_required: true, confirm_message: "确认切换 chief 会话到 MoA？" })
      .mockResolvedValueOnce({ confirm_required: true, confirm_message: "确认切换 chief 会话到 MoA？" })
      .mockResolvedValueOnce({ confirm_required: false });
    confirmMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    renderPanel("/models?preset=review#moa");

    // 1. User cancels -> setSessionModel AND clearModelConfirmToken BOTH target "chief" (not "default")!
    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));
    await screen.findByTestId("moa-error-banner");
    expect(setSessionModelMock).toHaveBeenCalledWith("gw-chief", "review", "moa", undefined, "chief");
    expect(clearModelConfirmTokenMock).toHaveBeenCalledWith("gw-chief", "chief");

    // 2. User accepts -> confirmed=true also targets "chief".
    fireEvent.click(screen.getByTestId("moa-try-in-chat-btn"));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith("/tasks/sess-chief"));
    expect(setSessionModelMock).toHaveBeenLastCalledWith("gw-chief", "review", "moa", true, "chief");
  });
});
