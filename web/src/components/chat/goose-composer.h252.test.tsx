// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { GatewayRpcError } from "@/lib/gateway-client-types";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { classicModeAtom } from "@/stores/ui";
import type { ComposerDraftController } from "./composer-types";
import { GooseComposer } from "./goose-composer";

const options: ModelOptionsResult = {
  provider: "openai",
  model: "gpt-4o",
  providers: [
    {
      slug: "openai",
      name: "OpenAI",
      authenticated: true,
      models: ["gpt-4o", "gpt-5.4"],
    },
    {
      slug: "deepseek",
      name: "DeepSeek",
      authenticated: true,
      models: ["deepseek-chat"],
    },
  ],
};

beforeEach(() => {
  __resetUiStoreForTests({});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderComposer(
  props: Parameters<typeof GooseComposer>[0],
  store = createStore(),
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    store,
    ...render(
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <GooseComposer {...props} />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    ),
  };
}

describe("H252 Task 3 — sessionBusy pass-through & instantModelPicker async error visibility", () => {
  it("passes sessionBusy into ModelPickerModal so mid-turn hint renders during active turns", async () => {
    renderComposer({
      loading: true,
      busySubmitMode: "queue",
      modelPicker: {
        selected: { provider: "openai", model: "gpt-4o" },
        sessionBusy: true,
        initialOptions: options,
        loadOptions: async () => options,
        onSelect: vi.fn(),
      },
    });

    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");
    expect(screen.getByTestId("model-picker-midturn-hint").textContent).toContain(
      "当前回合继续运行，所选将于下一轮生效",
    );
  });

  it("closes picker immediately under instantModelPicker and surfaces async rejection visibly with retry & reopen", async () => {
    const store = createStore();
    store.set(classicModeAtom, { instantModelPicker: true });

    let rejectFirst!: (err: Error) => void;
    const onSelect = vi
      .fn()
      .mockImplementationOnce(
        () => new Promise<void>((_resolve, reject) => { rejectFirst = reject; }),
      )
      .mockResolvedValueOnce(undefined);
    const onConfigureProvider = vi.fn();

    renderComposer(
      {
        modelPicker: {
          selected: { provider: "openai", model: "gpt-4o" },
          initialOptions: options,
          loadOptions: async () => options,
          onSelect,
          onConfigureProvider,
        },
      },
      store,
    );

    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));
    // Modal closes immediately under instantModelPicker
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onSelect).toHaveBeenCalledTimes(1);

    // Backend asynchronously rejects -> MUST surface visible alert above composer!
    await act(async () => {
      rejectFirst(new Error("backend rejected deepseek-chat"));
    });

    const alert = await screen.findByTestId("composer-model-switch-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("deepseek-chat");
    expect(alert.textContent).toContain("操作失败，请稍后重试");
    expect(alert.textContent).not.toContain("backend rejected deepseek-chat");

    // Reopen picker keeps error visible inside modal
    fireEvent.click(screen.getByRole("button", { name: "重选模型" }));
    const reopened = await screen.findByRole("dialog");
    expect(reopened.textContent).toContain("操作失败，请稍后重试");

    // Close and trigger again with resolved error string to verify non-throw failure text path
    fireEvent.click(screen.getByRole("button", { name: "关闭模型选择" }));
    const onSelectReturnsErr = vi.fn().mockResolvedValueOnce("quota exceeded on model" as unknown as void);
    cleanup();
    renderComposer(
      {
        modelPicker: {
          selected: { provider: "openai", model: "gpt-4o" },
          initialOptions: options,
          loadOptions: async () => options,
          onSelect: onSelectReturnsErr,
        },
      },
      store,
    );
    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const stringErrAlert = await screen.findByTestId("composer-model-switch-error");
    expect(stringErrAlert.textContent).toContain("操作失败，请稍后重试");
    expect(stringErrAlert.textContent).not.toContain("quota exceeded on model");
  });

  it("retries failed instantModelPicker selection cleanly from the inline error banner", async () => {
    const store = createStore();
    store.set(classicModeAtom, { instantModelPicker: true });

    const onSelect = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary 503"))
      .mockResolvedValueOnce(undefined);

    renderComposer(
      {
        modelPicker: {
          selected: { provider: "openai", model: "gpt-4o" },
          initialOptions: options,
          loadOptions: async () => options,
          onSelect,
        },
      },
      store,
    );

    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));
    await screen.findByTestId("composer-model-switch-error");

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("composer-model-switch-error")).toBeNull());
  });

  it("P1-2: switching sessions during a slow model switch never locks Session B or leaks stale errors/finally", async () => {
    const store = createStore();
    let rejectA!: (err: Error) => void;
    let resolveB!: () => void;
    const onSelectA = vi.fn(() => new Promise<void>((_res, rej) => { rejectA = rej; }));
    const onSelectB = vi.fn(() => new Promise<void>((res) => { resolveB = res; }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <GooseComposer
              draftScopeKey="session-a"
              modelPicker={{
                selected: { provider: "openai", model: "gpt-4o" },
                initialOptions: options,
                loadOptions: async () => options,
                onSelect: onSelectA,
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    // Start slow model switch in Session A
    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));
    expect(onSelectA).toHaveBeenCalledTimes(1);

    // Switch to Session B while Session A's switch is still pending
    rerender(
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <GooseComposer
              draftScopeKey="session-b"
              modelPicker={{
                selected: { provider: "openai", model: "gpt-4o" },
                initialOptions: options,
                loadOptions: async () => options,
                onSelect: onSelectB,
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    // Session B MUST immediately allow switching models (not locked by Session A)
    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("option", { name: "切换到 OpenAI 的 gpt-5.4" }));
    expect(onSelectB).toHaveBeenCalledTimes(1);

    // Now Session A's stale RPC rejects -> MUST NOT leak error or clobber Session B's in-flight state!
    await act(async () => {
      rejectA(new Error("stale session A failure"));
      await Promise.resolve();
    });
    expect(screen.queryByTestId("composer-model-switch-error")).toBeNull();
    expect(screen.queryByText(/stale session A failure/)).toBeNull();

    // Session B finishes cleanly and closes its picker
    await act(async () => {
      resolveB();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByTestId("composer-model-switch-error")).toBeNull();
  });

  it("P2-3: slow instantModelPicker resolve does not close a picker the user reopened in the meantime", async () => {
    const store = createStore();
    store.set(classicModeAtom, { instantModelPicker: true });

    let resolveSlow!: () => void;
    const onSelect = vi.fn(() => new Promise<void>((res) => { resolveSlow = res; }));

    renderComposer(
      {
        modelPicker: {
          selected: { provider: "openai", model: "gpt-4o" },
          initialOptions: options,
          loadOptions: async () => options,
          onSelect,
        },
      },
      store,
    );

    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // User manually reopens picker while slow switch is still in flight
    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");

    // Slow switch resolves -> MUST NOT close the newly opened picker!
    await act(async () => {
      resolveSlow();
      await Promise.resolve();
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("H353 A-3: surfaces actionable Chinese guidance on model_resolution_failed without leaking raw English", async () => {
    const onSelect = vi
      .fn()
      .mockRejectedValueOnce(
        new GatewayRpcError(4001, "model_resolution_failed", {
          reason: "model_resolution_failed",
          detail: "DeepSeek is not connected: no API key or login was found for it.",
        }),
      )
      .mockRejectedValueOnce(
        new GatewayRpcError(4001, "model_resolution_failed", {
          reason: "model_resolution_failed",
        }),
      );

    renderComposer({
      modelPicker: {
        selected: { provider: "openai", model: "gpt-4o" },
        initialOptions: options,
        loadOptions: async () => options,
        onSelect,
      },
    });

    fireEvent.click(screen.getByRole("button", { name: /模型.*gpt-4o/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));

    const credsAlert = await screen.findByRole("alert");
    expect(credsAlert.textContent).toContain("无法切换到所选模型");
    expect(credsAlert.textContent).toContain("尚未配置 API 密钥");
    expect(credsAlert.textContent).not.toContain("DeepSeek is not connected");

    fireEvent.click(screen.getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("检查服务商配置与 API 密钥"),
    );
  });
});

describe("H252 Task 4 — classicMode remaining flags & H246 P2 paste clear", () => {
  it("escStopsGeneration stops active turn via lowest-priority Esc handler and blocks all misclick cases", () => {
    const store = createStore();
    const onStop = vi.fn();

    renderComposer(
      {
        loading: true,
        busySubmitMode: "queue",
        onStop,
        recallHistory: ["上一条问题"],
      },
      store,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;

    // 1. Flag OFF -> Escape does nothing
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).not.toHaveBeenCalled();

    // Turn escStopsGeneration ON
    act(() => {
      store.set(classicModeAtom, { escStopsGeneration: true });
    });

    // 2. IME composition (isComposing / keyCode 229) MUST NOT stop
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
    expect(onStop).not.toHaveBeenCalled();

    // 3. Blocking overlays ([aria-modal], [role="dialog"], [role="menu"], [role="listbox"], [role="search"]) MUST NOT stop
    for (const [attr, val] of [
      ["aria-modal", "true"],
      ["role", "dialog"],
      ["role", "menu"],
      ["role", "listbox"],
      ["role", "search"],
    ] as const) {
      const overlay = document.createElement("div");
      overlay.setAttribute(attr, val);
      document.body.appendChild(overlay);
      fireEvent.keyDown(window, { key: "Escape" });
      overlay.remove();
    }
    expect(onStop).not.toHaveBeenCalled();

    // 4. Non-empty textarea selection MUST NOT stop
    fireEvent.change(textarea, { target: { value: "选中一段文字" } });
    textarea.focus();
    textarea.setSelectionRange(0, 4);
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onStop).not.toHaveBeenCalled();
    textarea.setSelectionRange(0, 0);

    // 5. Non-empty window selection MUST NOT stop
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      toString: () => "selected prose",
    } as unknown as Selection);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).not.toHaveBeenCalled();
    vi.restoreAllMocks();

    // 6. Focus in another input (e.g. sidebar search) MUST NOT stop
    const otherInput = document.createElement("input");
    document.body.appendChild(otherInput);
    otherInput.focus();
    fireEvent.keyDown(otherInput, { key: "Escape" });
    otherInput.remove();
    expect(onStop).not.toHaveBeenCalled();

    // 7. Higher-priority Escape handler (e.g. preview rail / modal) consumes Escape before classic Esc stop
    const higher = vi.fn((e: KeyboardEvent) => {
      e.preventDefault();
      return true;
    });
    const unsubHigher = registerEscapeHandler({ id: "test.higher-esc", priority: 10, allowInEditable: true, handler: higher });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(higher).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
    unsubHigher();

    // 8. Active history recall consumes Escape to restore draft without stopping generation
    fireEvent.change(textarea, { target: { value: "" } });
    textarea.focus();
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("上一条问题");
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(textarea.value).toBe("");
    expect(onStop).not.toHaveBeenCalled();

    // 9. P1-4: Docked non-popup listboxes (TraceList / CheckpointDrawer) MUST NOT block Esc-to-stop!
    const tracePane = document.createElement("div");
    tracePane.setAttribute("data-testid", "trace-list-pane");
    tracePane.setAttribute("role", "listbox");
    document.body.appendChild(tracePane);

    const checkpointDrawer = document.createElement("aside");
    checkpointDrawer.setAttribute("data-testid", "checkpoint-drawer");
    const cpList = document.createElement("div");
    cpList.setAttribute("role", "listbox");
    checkpointDrawer.appendChild(cpList);
    document.body.appendChild(checkpointDrawer);

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);

    tracePane.remove();
    checkpointDrawer.remove();

    // 10. Clean Escape while busy & non-editable focus DOES stop!
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("alwaysShowStopButton renders a clearly labeled dedicated stop button alongside queued send while busy", () => {
    const store = createStore();
    store.set(classicModeAtom, { alwaysShowStopButton: true });
    const onStop = vi.fn();

    renderComposer(
      {
        loading: true,
        busySubmitMode: "queue",
        initial: "待排队消息",
        onStop,
        onSend: vi.fn(),
      },
      store,
    );

    const stopBtn = screen.getByRole("button", { name: "停止回复" });
    expect(stopBtn.getAttribute("data-classic-stop")).toBe("true");
    expect(stopBtn.textContent).toContain("停止");
    // Coexists with queue/steer button
    expect(screen.getByRole("button", { name: "立即发送" })).toBeTruthy();

    fireEvent.click(stopBtn);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("keepMultilineOnBlur retains expanded multiline height on clear + blur when enabled and collapses when disabled", () => {
    const store = createStore();
    const { rerender } = renderComposer({}, store);
    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;

    let simulatedHeight = 120;
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      get: () => simulatedHeight,
    });

    // Enable keepMultilineOnBlur and type multiline text
    act(() => {
      store.set(classicModeAtom, { keepMultilineOnBlur: true });
    });
    fireEvent.change(textarea, { target: { value: "line 1\nline 2\nline 3\nline 4" } });
    expect(textarea.style.height).toBe("120px");
    expect(textarea.getAttribute("data-keep-multiline-on-blur")).toBe("true");

    // Clear text & blur -> height MUST stay preserved at 120px
    simulatedHeight = 44;
    fireEvent.change(textarea, { target: { value: "" } });
    fireEvent.blur(textarea);
    expect(textarea.style.height).toBe("120px");

    // Disable keepMultilineOnBlur -> collapses cleanly on clear + blur
    act(() => {
      store.set(classicModeAtom, { keepMultilineOnBlur: false });
    });
    fireEvent.blur(textarea);
    expect(textarea.style.height).toBe("");
    expect(textarea.getAttribute("data-keep-multiline-on-blur")).toBeNull();

    // Suppress unused rerender warning
    expect(rerender).toBeDefined();
  });

  it("P1-1: resets keepMultilineOnBlur height across session switch and after sending or clearing accepted draft", async () => {
    const store = createStore();
    store.set(classicModeAtom, { keepMultilineOnBlur: true });
    const onSend = vi.fn().mockResolvedValue(undefined);
    const controllerRef: { current: ComposerDraftController | null } = { current: null };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <GooseComposer
              draftScopeKey="session-a"
              draftControllerRef={controllerRef}
              onSend={onSend}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    let simulatedHeight = 128;
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      get: () => simulatedHeight,
    });

    // 1. Expand multiline in Session A, manually clear -> height stays 128px
    fireEvent.change(textarea, { target: { value: "a\nb\nc\nd" } });
    expect(textarea.style.height).toBe("128px");
    simulatedHeight = 44;
    fireEvent.change(textarea, { target: { value: "" } });
    expect(textarea.style.height).toBe("128px");

    // 2. Switch to empty Session B -> height MUST reset to "" (no cross-session leak!)
    rerender(
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <GooseComposer
              draftScopeKey="session-b"
              draftControllerRef={controllerRef}
              onSend={onSend}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );
    expect(textarea.style.height).toBe("");

    // 3. Expand multiline in Session B and send -> height MUST reset to "" (not locked tall!)
    simulatedHeight = 136;
    fireEvent.change(textarea, { target: { value: "1\n2\n3\n4\n5" } });
    expect(textarea.style.height).toBe("136px");
    simulatedHeight = 44;
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(textarea.value).toBe(""));
    expect(textarea.style.height).toBe("");

    // 4. Expand multiline again and clear via draftControllerRef.clearDraftIfVersion -> height resets to ""
    simulatedHeight = 140;
    fireEvent.change(textarea, { target: { value: "x\ny\nz\nw" } });
    expect(textarea.style.height).toBe("140px");
    const snap = controllerRef.current!.readDraft();
    simulatedHeight = 44;
    act(() => {
      controllerRef.current!.clearDraftIfVersion(snap.version);
    });
    expect(textarea.value).toBe("");
    expect(textarea.style.height).toBe("");
  });

  it("H246 P2: clears folded paste cards on external initialNonce override while preserving fresh manual pastes", async () => {
    const onSend = vi.fn();
    const longPaste = Array.from({ length: 45 }, (_, i) => `log line ${i + 1}`).join("\n");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GooseComposer initial="" initialNonce={0} onSend={onSend} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? longPaste : ""),
      },
    });

    expect(screen.getByTestId("pasted-text-card")).toBeTruthy();

    // Ordinary rerender with same initialNonce must NOT wipe the user's manual paste card!
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GooseComposer initial="" initialNonce={0} onSend={onSend} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("pasted-text-card")).toBeTruthy();

    // External initialNonce bump (e.g. failed notice "编辑修改" merging draft + pasted text) clears the card!
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GooseComposer initial={`merged prompt\n\n${longPaste}`} initialNonce={1} onSend={onSend} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("pasted-text-card")).toBeNull());
    expect(textarea.value).toBe(`merged prompt\n\n${longPaste}`);
  });
});
