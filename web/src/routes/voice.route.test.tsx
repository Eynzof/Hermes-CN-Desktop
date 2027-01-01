// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider as JotaiProvider, createStore, getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigSchemaResponse } from "@hermes/protocol";
import { deleteJSON, fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { advanceProfileSwitchGeneration, __resetSessionProfilesForTests } from "@/lib/session-profile";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { VoiceRoute } from "./voice";

const micMocks = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  raceAbort: vi.fn(),
}));

// Return a fresh handle object on every render (matching real useMicRecorder)
// so rerender-cleanup regressions are always caught!
vi.mock("@/hooks/use-mic-recorder", () => ({
  useMicRecorder: () => ({
    handle: {
      start: (...args: unknown[]) => micMocks.start(...args),
      stop: (...args: unknown[]) => micMocks.stop(...args),
      cancel: (...args: unknown[]) => micMocks.cancel(...args),
    },
    level: 0,
    recording: false,
  }),
}));

vi.mock("@/components/microphone-permission-recovery", () => ({
  MicrophonePermissionRecovery: () => null,
}));

const mockFetchJSON = vi.mocked(fetchJSON);
const mockPutJSON = vi.mocked(putJSON);
const mockPostJSON = vi.mocked(postJSON);
const mockDeleteJSON = vi.mocked(deleteJSON);

const SCHEMA: ConfigSchemaResponse = {
  category_order: ["stt", "tts", "voice"],
  fields: {
    "stt.provider": {
      type: "select",
      description: "Speech-to-text provider",
      category: "stt",
      options: ["local", "openai"],
    },
    "tts.provider": {
      type: "select",
      description: "Text-to-speech provider",
      category: "tts",
      options: ["edge", "openai"],
    },
  },
};

beforeEach(() => {
  window.localStorage.clear();
  mockFetchJSON.mockReset();
  mockPutJSON.mockReset().mockResolvedValue({ ok: true });
  mockPostJSON.mockReset();
  mockDeleteJSON.mockReset().mockResolvedValue({ ok: true });
  micMocks.start.mockReset().mockResolvedValue(undefined);
  micMocks.stop.mockReset().mockResolvedValue(null);
  micMocks.cancel.mockReset();
  __resetSessionProfilesForTests();
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "default",
  };
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  delete window.__HERMES_RUNTIME__;
});

describe("VoiceRoute warm revisit & draft preservation", () => {
  it("renders synchronously with zero loading frames on warm revisit and preserves dirty drafts across background config refetches", async () => {
    const store = createStore();
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    const initialConfig = {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    };
    qc.setQueryData(["config", "default"], initialConfig);
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], {});

    let sawLoadingFrame = false;
    function RenderObserver() {
      return <VoiceRoute />;
    }

    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes("正在加载语音配置…")) {
        sawLoadingFrame = true;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    try {
      render(
        <JotaiProvider store={store}>
          <QueryClientProvider client={qc}>
            <ConfirmProvider>
              <RenderObserver />
            </ConfirmProvider>
          </QueryClientProvider>
        </JotaiProvider>,
      );

      // Frame 0 already renders the full voice settings form with zero spinner flash.
      expect(sawLoadingFrame).toBe(false);
      expect(screen.queryByText("正在加载语音配置…")).toBeNull();
      expect(screen.getByText("语音设置")).toBeTruthy();

      // User edits max recording seconds (dirty draft).
      const maxRecInput = screen.getByLabelText("最长录音时长") as HTMLInputElement;
      fireEvent.change(maxRecInput, { target: { value: "240" } });
      expect(maxRecInput.value).toBe("240");

      // Background config refetch lands with a different server value.
      await act(async () => {
        qc.setQueryData(["config", "default"], {
          ...initialConfig,
          voice: { auto_tts: false, max_recording_seconds: 90 },
        });
      });

      // Dirty draft must NOT be clobbered by background config updates.
      expect((screen.getByLabelText("最长录音时长") as HTMLInputElement).value).toBe("240");
    } finally {
      observer.disconnect();
    }
  });

  it("renders a terminal error alert with retry instead of spinning indefinitely when config fails", async () => {
    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockFetchJSON.mockRejectedValue(new Error("HTTP 500: config read failed"));

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    expect(await screen.findByText("语音配置加载失败")).toBeTruthy();
    expect(screen.queryByText("正在加载语音配置…")).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("auto-saves dirty draft before TTS test and pauses audio on unmount", async () => {
    const pauseSpy = vi.fn();
    const playSpy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "Audio",
      class MockAudio {
        src = "";
        play = playSpy;
        pause = pauseSpy;
      },
    );
    mockPostJSON.mockResolvedValueOnce({ data_url: "data:audio/mp3;base64,AAA" });

    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "default"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], {});

    const { unmount } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Dirty the draft by changing TTS provider before clicking "试听".
    const ttsGrid = screen.getByTestId("voice-provider-grid-tts");
    fireEvent.click(within(ttsGrid).getByRole("button", { name: /OpenAI/ }));

    fireEvent.click(screen.getByRole("button", { name: "试听" }));
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(1));
    // Auto-save must have persisted config before speaking.
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config",
      expect.objectContaining({ config: expect.objectContaining({ tts: expect.objectContaining({ provider: "openai" }) }) }),
      expect.anything(),
    );

    unmount();
    expect(pauseSpy).toHaveBeenCalled();
  });

  it("shows 5-second test recording copy aligned with actual timeout and cancels recorder on unmount", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "default"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], {});

    const { unmount } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "测试识别" }));
    expect(await screen.findByText(/试录将在 5 秒后自动停止/)).toBeTruthy();
    expect(screen.queryByText(/120 秒/)).toBeNull();
    await waitFor(() => expect(micMocks.start).toHaveBeenCalledTimes(1));

    unmount();
    expect(micMocks.cancel).toHaveBeenCalledTimes(1);
  });

  it("never leaks Profile A env key into Profile B when soft-switching while the first PUT /api/config is still pending (P0-1)", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      nativeGateway: true,
      currentProfile: "profile-a",
    };

    let resolveFirstPut!: (val: { ok: boolean }) => void;
    mockPutJSON.mockImplementationOnce(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveFirstPut = resolve; }),
    );
    mockPostJSON.mockResolvedValue({ data_url: "data:audio/mp3;base64,AAA" });

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "profile-a"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config", "profile-b"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 60 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "profile-a"], {});
    qc.setQueryData(["env", "profile-b"], {});

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Dirty TTS provider + OPENAI_API_KEY on Profile A and click "试听" (triggers env PUT then config PUT).
    const ttsGrid = screen.getByTestId("voice-provider-grid-tts");
    fireEvent.click(within(ttsGrid).getByRole("button", { name: /OpenAI/ }));
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-profile-a-voice-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "试听" }));

    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(1));
    expect(mockPutJSON.mock.calls[0]![0]).toBe("/api/env?profile=profile-a");

    // Soft-switch from Profile A to Profile B while Profile A's env PUT is still in flight.
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "profile-b");
    });

    // Now resolve Profile A's env PUT — Profile A's config PUT MUST NOT be written to Profile B!
    await act(async () => {
      resolveFirstPut({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    const putUrls = mockPutJSON.mock.calls.map((call) => String(call[0]));
    expect(putUrls).toEqual(["/api/env?profile=profile-a"]);
    expect(putUrls.some((url) => url.includes("/api/config"))).toBe(false);
    expect(putUrls.some((url) => url.includes("profile-b"))).toBe(false);
    expect(mockPostJSON).not.toHaveBeenCalled();
  });

  it("does not cancel delayed STT recording or pause TTS playback on unrelated rerenders (P1-3)", async () => {
    vi.useFakeTimers();
    const pauseSpy = vi.fn();
    const playSpy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "Audio",
      class MockAudio {
        src = "";
        play = playSpy;
        pause = pauseSpy;
      },
    );
    micMocks.start.mockImplementation(
      () => new Promise<void>((resolve) => { window.setTimeout(resolve, 180); }),
    );
    micMocks.stop.mockResolvedValue({
      audio: new Blob(["wav"], { type: "audio/webm" }),
      durationMs: 5000,
      heardSpeech: true,
    });
    mockPostJSON
      .mockResolvedValueOnce({ ok: true, transcript: "测试识别通过" })
      .mockResolvedValueOnce({ ok: true, data_url: "data:audio/mp3;base64,AAA", mime_type: "audio/mp3" });

    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "default"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], {});

    const view = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Start STT recording with 180ms start delay and trigger unrelated rerenders mid-recording.
    fireEvent.click(screen.getByRole("button", { name: "测试识别" }));
    fireEvent.change(screen.getByLabelText("试听文本"), { target: { value: "触发重渲染 1" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    fireEvent.change(screen.getByLabelText("试听文本"), { target: { value: "触发重渲染 2" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5200);
    });

    expect(micMocks.cancel).not.toHaveBeenCalled();
    expect(micMocks.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/识别成功：测试识别通过/)).toBeTruthy();

    // Start TTS playback and trigger rerenders — audio must NOT be paused until unmount.
    fireEvent.click(screen.getByRole("button", { name: "试听" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(playSpy).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("试听文本"), { target: { value: "播放期间重渲染" } });
    expect(pauseSpy).not.toHaveBeenCalled();

    view.unmount();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
  });

  it("cancels delayed mic start cleanly when unmounting before start() resolves (P1-3)", async () => {
    let resolveStart!: () => void;
    micMocks.start.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveStart = resolve; }),
    );

    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "default"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], {});

    const { unmount } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "测试识别" }));
    await waitFor(() => expect(micMocks.start).toHaveBeenCalledTimes(1));

    unmount();
    // Unmount cleanup fired before getUserMedia resolved; clear that earlier no-op count
    // and assert cancel() is invoked unconditionally AFTER delayed start() resolves!
    micMocks.cancel.mockClear();
    await act(async () => {
      resolveStart();
      await Promise.resolve();
    });
    expect(micMocks.cancel).toHaveBeenCalledTimes(1);
    expect(micMocks.stop).not.toHaveBeenCalled();
  });

  it("unconditionally cancels delayed getUserMedia recorder when soft-switching A->B before start() resolves (R4 P1)", async () => {
    let resolveStart!: () => void;
    micMocks.start.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveStart = resolve; }),
    );

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "profile-a"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config", "profile-b"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "profile-a"], {});
    qc.setQueryData(["env", "profile-b"], {});

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "测试识别" }));
    await waitFor(() => expect(micMocks.start).toHaveBeenCalledTimes(1));

    // Switch A -> B while getUserMedia is pending (cleanup runs and resets sttRecordingRef=false).
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "profile-b");
    });
    micMocks.cancel.mockClear();

    // Delayed getUserMedia resolves after switch — must STILL invoke recorder.cancel() to stop live tracks!
    await act(async () => {
      resolveStart();
      await Promise.resolve();
    });
    expect(micMocks.cancel).toHaveBeenCalledTimes(1);
    expect(micMocks.stop).not.toHaveBeenCalled();
  });

  it("cancels active STT recording immediately when soft-switch generation advances before key={profile} unmounts (P1-1)", async () => {
    vi.useFakeTimers();
    const defaultStore = getDefaultStore();
    defaultStore.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "default"], {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], {});

    render(
      <JotaiProvider store={defaultStore}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "测试识别" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(micMocks.start).toHaveBeenCalledTimes(1);

    // Simulate soft-switch starting (advanceProfileSwitchGeneration) while uiStoreSnapshot is still pending
    // and activeProfileAtom has NOT yet updated / unmounted VoiceRouteInner.
    await act(async () => {
      advanceProfileSwitchGeneration();
      await Promise.resolve();
    });

    // Recording must be cancelled IMMEDIATELY when soft-switch begins (before 5s and before unmount).
    expect(micMocks.cancel).toHaveBeenCalledTimes(1);

    // Even after advancing past 5s (to 6.2s), stop() must never be called and no second cancel fires.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6200);
    });
    expect(micMocks.cancel).toHaveBeenCalledTimes(1);
    expect(micMocks.stop).not.toHaveBeenCalled();
  });

  it("clears saved STT/TTS API key inline via useConfirm scoped to activeProfile, clears local draft, and handles cancel/errors", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      nativeGateway: true,
      currentProfile: "work",
    };

    const store = createStore();
    store.set(activeProfileAtom, "work");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "work"], {
      stt: { enabled: true, provider: "openai" },
      tts: { provider: "openai" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], SCHEMA);
    const makeEnv = (isSet: boolean) => ({
      VOICE_TOOLS_OPENAI_KEY: {
        is_set: isSet,
        redacted_value: isSet ? "sk-***" : "",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    });
    qc.setQueryData(["env", "work"], makeEnv(true));
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/env")) return makeEnv(false);
      return {};
    });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const sttClearBtn = screen.getByTestId("voice-clear-stt-key");
    expect(sttClearBtn).toBeTruthy();

    // Type unsaved draft into both STT and TTS key inputs (they share VOICE_TOOLS_OPENAI_KEY).
    const keyInputs = screen.getAllByLabelText("API Key") as HTMLInputElement[];
    fireEvent.change(keyInputs[0]!, { target: { value: "sk-draft-stt" } });
    fireEvent.change(keyInputs[1]!, { target: { value: "sk-draft-tts" } });

    // 1. Click clear -> confirm dialog appears -> cancel does NOT send DELETE and keeps drafts.
    fireEvent.click(sttClearBtn);
    const dialog1 = await screen.findByRole("dialog");
    expect(dialog1.textContent).toContain("语音识别 (STT)、回复朗读 (TTS)");
    expect(dialog1.textContent).toContain("work");
    expect(dialog1.textContent).not.toContain("VOICE_TOOLS_OPENAI_KEY");
    fireEvent.click(within(dialog1).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockDeleteJSON).not.toHaveBeenCalled();
    expect(keyInputs[0]!.value).toBe("sk-draft-stt");

    // 2. Click clear -> confirm -> DELETE error surfaces feedback and keeps configured state.
    mockDeleteJSON.mockRejectedValueOnce(new Error("HTTP 500: env write failed"));
    fireEvent.click(sttClearBtn);
    const dialog2 = await screen.findByRole("dialog");
    fireEvent.click(within(dialog2).getByRole("button", { name: /确认清除|清除密钥/ }));
    expect(await screen.findByText(/env write failed|清除密钥失败/)).toBeTruthy();
    expect(screen.getByTestId("voice-clear-stt-key")).toBeTruthy();

    // 3. Click clear -> confirm -> DELETE succeeds scoped to ?profile=work, clears drafts & updates state immediately.
    mockDeleteJSON.mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByTestId("voice-clear-stt-key"));
    const dialog3 = await screen.findByRole("dialog");
    fireEvent.click(within(dialog3).getByRole("button", { name: /确认清除|清除密钥/ }));

    await waitFor(() => {
      expect(mockDeleteJSON).toHaveBeenLastCalledWith(
        "/api/env?profile=work",
        { key: "VOICE_TOOLS_OPENAI_KEY" },
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId("voice-clear-stt-key")).toBeNull();
      expect(screen.queryByTestId("voice-clear-tts-key")).toBeNull();
    });
    expect((screen.getAllByLabelText("API Key")[0] as HTMLInputElement).value).toBe("");
    expect((screen.getAllByLabelText("API Key")[1] as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/已清除当前档案的语音 API Key/)).toBeTruthy();
  });

  it("never deletes Profile B's env key or leaks feedback when soft-switching A->B while clear-key confirm dialog is open", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      nativeGateway: true,
      currentProfile: "profile-a",
    };

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const envWithKey = {
      VOICE_TOOLS_OPENAI_KEY: {
        is_set: true,
        redacted_value: "sk-***",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    };
    for (const prof of ["profile-a", "profile-b"]) {
      qc.setQueryData(["config", prof], {
        stt: { enabled: true, provider: "openai" },
        tts: { provider: "edge" },
        voice: { auto_tts: false, max_recording_seconds: 120 },
      });
      qc.setQueryData(["env", prof], envWithKey);
    }
    qc.setQueryData(["config-schema"], SCHEMA);

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByTestId("voice-clear-stt-key"));
    const dialog = await screen.findByRole("dialog");

    // Soft-switch to profile-b while profile-a's confirmation dialog is open.
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "profile-b");
    });

    fireEvent.click(within(dialog).getByRole("button", { name: /确认清除|清除密钥/ }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockDeleteJSON).not.toHaveBeenCalled();
    expect(screen.getByTestId("voice-clear-stt-key")).toBeTruthy();
  });

  it("isolates in-flight DELETE /api/env to Profile A without touching Profile B state when soft-switching mid-request", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      nativeGateway: true,
      currentProfile: "profile-a",
    };

    let resolveDelete!: (val: { ok: boolean }) => void;
    mockDeleteJSON.mockImplementationOnce(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveDelete = resolve; }),
    );
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/env")) {
        return path.includes("profile=profile-b")
          ? {
              VOICE_TOOLS_OPENAI_KEY: {
                is_set: true,
                redacted_value: "sk-b***",
                description: "",
                url: null,
                category: "provider",
                is_password: true,
                tools: [],
                advanced: false,
              },
            }
          : {};
      }
      return {};
    });

    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const makeEnv = (redacted: string) => ({
      VOICE_TOOLS_OPENAI_KEY: {
        is_set: true,
        redacted_value: redacted,
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    });
    for (const prof of ["profile-a", "profile-b"]) {
      qc.setQueryData(["config", prof], {
        stt: { enabled: true, provider: "local" },
        tts: { provider: "openai" },
        voice: { auto_tts: false, max_recording_seconds: 120 },
      });
    }
    qc.setQueryData(["env", "profile-a"], makeEnv("sk-a***"));
    qc.setQueryData(["env", "profile-b"], makeEnv("sk-b***"));
    qc.setQueryData(["config-schema"], SCHEMA);

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByTestId("voice-clear-tts-key"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /确认清除/ }));

    await waitFor(() => expect(mockDeleteJSON).toHaveBeenCalledTimes(1));
    expect(mockDeleteJSON.mock.calls[0]?.[0]).toBe("/api/env?profile=profile-a");

    // Soft-switch to profile-b while profile-a's DELETE is still in flight.
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "profile-b");
    });

    await act(async () => {
      resolveDelete({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Profile B must still show its configured key and MUST NOT receive Profile A's feedback banner!
    expect(screen.getByTestId("voice-clear-tts-key")).toBeTruthy();
    expect(screen.queryByText(/已清除当前档案（profile-a）/)).toBeNull();
  });

  it("P1-1/P2-6: blocks test/save/provider switches while clearing key, clears stale draft on provider switch, and mentions fallback key in confirm copy", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      nativeGateway: true,
      currentProfile: "work",
    };

    const extendedSchema: ConfigSchemaResponse = {
      category_order: ["stt", "tts", "voice"],
      fields: {
        "stt.provider": {
          type: "select",
          description: "Speech-to-text provider",
          category: "stt",
          options: ["local", "openai", "xai"],
        },
        "tts.provider": {
          type: "select",
          description: "Text-to-speech provider",
          category: "tts",
          options: ["edge", "openai"],
        },
      },
    };

    let resolveDelete!: (val: { ok: boolean }) => void;
    mockDeleteJSON.mockImplementationOnce(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveDelete = resolve; }),
    );
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/env")) {
        return {
          VOICE_TOOLS_OPENAI_KEY: {
            is_set: false,
            redacted_value: "",
            description: "",
            url: null,
            category: "provider",
            is_password: true,
            tools: [],
            advanced: false,
          },
        };
      }
      return {};
    });

    const store = createStore();
    store.set(activeProfileAtom, "work");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "work"], {
      stt: { enabled: true, provider: "openai" },
      tts: { provider: "openai" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    qc.setQueryData(["config-schema"], extendedSchema);
    qc.setQueryData(["env", "work"], {
      VOICE_TOOLS_OPENAI_KEY: {
        is_set: true,
        redacted_value: "sk-***",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // 1. Switching STT provider from OpenAI to xAI must clear the OpenAI draft secret instead of carrying it into xAI.
    const keyInputsBefore = screen.getAllByLabelText("API Key") as HTMLInputElement[];
    fireEvent.change(keyInputsBefore[0]!, { target: { value: "sk-openai-only" } });
    fireEvent.click(screen.getByRole("button", { name: /xAI Grok STT/ }));
    expect((screen.getAllByLabelText("API Key")[0] as HTMLInputElement).value).toBe("");

    // Switch back to OpenAI and type draft, then trigger clear.
    const sttGrid = screen.getByTestId("voice-provider-grid-stt");
    fireEvent.click(within(sttGrid).getByRole("button", { name: /OpenAI/ }));
    fireEvent.change(screen.getAllByLabelText("API Key")[0]!, { target: { value: "sk-openai-pending" } });
    fireEvent.click(screen.getByTestId("voice-clear-stt-key"));

    // P2-6: confirm copy honestly mentions fallback OpenAI key without leaking raw env var names.
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("通用 OpenAI 密钥");
    expect(dialog.textContent).not.toContain("OPENAI_API_KEY");
    fireEvent.click(within(dialog).getByRole("button", { name: /确认清除/ }));
    await waitFor(() => expect(mockDeleteJSON).toHaveBeenCalledTimes(1));

    // P1-1 & P2-1: While DELETE is pending, test/save/provider/key-input AND experience controls must be disabled!
    const ttsTestBtn = screen.getByRole("button", { name: "试听" }) as HTMLButtonElement;
    const sttTestBtn = screen.getByRole("button", { name: "测试识别" }) as HTMLButtonElement;
    const xaiProviderBtn = screen.getByRole("button", { name: /xAI Grok STT/ }) as HTMLButtonElement;
    const sttInputPending = screen.getAllByLabelText("API Key")[0] as HTMLInputElement;
    const autoTtsBtn = screen.getByRole("button", { name: "全部新回复" }) as HTMLButtonElement;
    const maxRecInput = screen.getByLabelText("最长录音时长") as HTMLInputElement;
    expect(ttsTestBtn.disabled).toBe(true);
    expect(sttTestBtn.disabled).toBe(true);
    expect(xaiProviderBtn.disabled).toBe(true);
    expect(sttInputPending.disabled).toBe(true);
    expect(autoTtsBtn.disabled).toBe(true);
    expect(maxRecInput.disabled).toBe(true);
    fireEvent.click(ttsTestBtn);
    fireEvent.click(xaiProviderBtn);
    expect(mockPutJSON).not.toHaveBeenCalled();
    expect(mockPostJSON).not.toHaveBeenCalled();

    await act(async () => {
      resolveDelete({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByTestId("voice-clear-stt-key")).toBeNull());
    expect((screen.getAllByLabelText("API Key")[0] as HTMLInputElement).value).toBe("");
  });

  it("H301: saves VOLCENGINE env credentials without leaking redacted masks, shows probe latency receipt, and gracefully degrades on cn.18 404", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const initialConfig = {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    };
    const initialEnv = {
      VOLCENGINE_VOICE_APP_ID: {
        is_set: true,
        redacted_value: "«redacted:2000...4920»",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
      VOLCENGINE_VOICE_ACCESS_TOKEN: {
        is_set: true,
        redacted_value: "«redacted:volc...89ab»",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    };
    qc.setQueryData(["config", "default"], initialConfig);
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], initialEnv);
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/audio/voice-live/status")) throw new Error("HTTP 404: Not Found");
      if (path.startsWith("/api/config/schema")) return SCHEMA;
      if (path.startsWith("/api/config")) return initialConfig;
      if (path.startsWith("/api/env")) return initialEnv;
      return {};
    });

    render(
      <MemoryRouter initialEntries={["/voice"]}>
        <JotaiProvider store={store}>
          <QueryClientProvider client={qc}>
            <ConfirmProvider>
              <Routes>
                <Route path="/voice" element={<VoiceRoute />} />
                <Route path="/" element={<div data-testid="chat-home-route">CHAT_HOME</div>} />
              </Routes>
            </ConfirmProvider>
          </QueryClientProvider>
        </JotaiProvider>
      </MemoryRouter>,
    );

    // Expand Doubao panel from compact summary
    fireEvent.click(screen.getByRole("button", { name: "展开详细配置" }));
    expect(screen.getByTestId("doubao-config-drawer")).toBeTruthy();
    // Legacy cn.18 without engines["doubao-live"] displays gentle downgrade notice
    expect(await screen.findByTestId("doubao-kernel-downgrade-notice")).toBeTruthy();
    expect(screen.getByTestId("doubao-kernel-downgrade-notice").textContent).toContain(
      "当前内核版本暂未开启豆包实时语音接口，升级内核后即可生效",
    );
    // Credential statuses never expose raw «redacted:» wrapper
    expect(screen.getByTestId("doubao-app-id-status").textContent).not.toContain("«redacted:");
    expect(screen.getByTestId("doubao-token-status").textContent).not.toContain("«redacted:");

    // Pasting redacted sentinels into App ID / Access Token must NEVER write /api/env
    const appIdInput = screen.getByLabelText("App ID") as HTMLInputElement;
    const tokenInput = screen.getByLabelText("Access Token") as HTMLInputElement;
    fireEvent.change(appIdInput, { target: { value: "«redacted:2000...4920»" } });
    fireEvent.change(tokenInput, { target: { value: "«redacted:***»" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(1));
    expect(mockPutJSON.mock.calls[0]![0]).toBe("/api/config");
    expect(mockPutJSON.mock.calls.some((call) => String(call[0]).includes("/api/env"))).toBe(false);

    // Typing real VOLCENGINE_VOICE_APP_ID & VOLCENGINE_VOICE_ACCESS_TOKEN writes each via individual PUT /api/env FIRST, then sparse PUT /api/config
    mockPutJSON.mockClear();
    fireEvent.change(appIdInput, { target: { value: "2000184920" } });
    fireEvent.change(tokenInput, { target: { value: "real-volc-token-123" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(3));
    expect(mockPutJSON.mock.calls[0]).toEqual([
      "/api/env",
      { key: "VOLCENGINE_VOICE_APP_ID", value: "2000184920" },
      expect.anything(),
    ]);
    expect(mockPutJSON.mock.calls[1]).toEqual([
      "/api/env",
      { key: "VOLCENGINE_VOICE_ACCESS_TOKEN", value: "real-volc-token-123" },
      expect.anything(),
    ]);
    expect(mockPutJSON.mock.calls[2]![0]).toBe("/api/config");

    // Connectivity probe returning 404 on legacy cn.18 degrades gracefully without uncaught error
    mockPostJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));
    fireEvent.click(screen.getByRole("button", { name: "测试连通性与延迟" }));
    const receipt404 = await screen.findByTestId("doubao-probe-receipt");
    expect(receipt404.getAttribute("data-state")).toBe("unsupported");
    expect(receipt404.textContent).toContain("当前内核版本暂未开启豆包实时语音接口，升级内核后即可生效");

    // Connectivity probe succeeding on new kernel sends strict contract body & renders latency receipt
    mockPostJSON.mockResolvedValueOnce({
      ok: true,
      provider: "doubao",
      latency_ms: 128,
      detail: "ok",
    });
    fireEvent.click(screen.getByRole("button", { name: "测试连通性与延迟" }));
    await waitFor(() => {
      const okReceipt = screen.getByTestId("doubao-probe-receipt");
      expect(okReceipt.getAttribute("data-state")).toBe("ok");
      expect(okReceipt.textContent).toContain("128 ms");
      expect(okReceipt.textContent).toContain("volc.speech.dialog");
    });
    expect(mockPostJSON).toHaveBeenLastCalledWith("/api/audio/probe", {
      provider: "doubao",
      capability: "live",
      resource_id: "volc.speech.dialog",
      speaker: "zh_female_vv_jupiter_bigtts",
    });

    // P1-02: no dead-link chat navigation button on /voice; copy reflects live call entry in chat composer.
    expect(screen.queryByRole("button", { name: "进入对话通话" })).toBeNull();
    expect(screen.queryByRole("button", { name: "前往对话发起通话" })).toBeNull();
    expect(document.body.textContent).toContain("对话输入框旁");
    expect(document.body.textContent).toContain("同步用于语音识别与回复朗读");
  });

  it("P1-1 & P1-2: uses sparse PUT /api/config, writes .env before config, and reports partial failure cleanly without tearing config", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const fullConfig = {
      model: { default: "claude-opus-5-5" },
      terminal: { backend: "docker" },
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    };
    qc.setQueryData(["config", "default"], fullConfig);
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], {});
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/audio/voice-live/status")) {
        return { ok: true, engines: { "doubao-live": { available: false } } };
      }
      if (path.startsWith("/api/config/schema")) return SCHEMA;
      if (path.startsWith("/api/config")) return fullConfig;
      if (path.startsWith("/api/env")) return {};
      return {};
    });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开详细配置" }));
    // Legacy credentials start collapsed on a fresh profile; expand disclosure to test legacy pair
    expect(screen.queryByTestId("doubao-legacy-creds-body")).toBeNull();
    fireEvent.click(screen.getByTestId("doubao-legacy-creds-toggle"));
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "2000184920" } });
    fireEvent.change(screen.getByLabelText("Access Token"), { target: { value: "tok-fail-second" } });

    // Case 1: 1st env write succeeds, 2nd env write fails -> config PUT must NOT run, 1st draft cleared
    mockPutJSON
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error("HTTP 500: env disk full"));

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(2));
    expect(mockPutJSON.mock.calls[0]![0]).toBe("/api/env");
    expect(mockPutJSON.mock.calls[1]![0]).toBe("/api/env");
    expect(mockPutJSON.mock.calls.some((call) => String(call[0]).includes("/api/config"))).toBe(false);
    expect(await screen.findByText(/配置尚未更改/)).toBeTruthy();
    // Already-saved App ID draft is cleared; failed token remains so user can retry
    expect((screen.getByLabelText("App ID") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Access Token") as HTMLInputElement).value).toBe("tok-fail-second");

    // Case 2: Retry succeeds -> env written FIRST, sparse config patch SECOND (no model/terminal keys)
    mockPutJSON.mockReset().mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(2));
    expect(mockPutJSON.mock.calls[0]![0]).toBe("/api/env");
    expect(mockPutJSON.mock.calls[1]![0]).toBe("/api/config");
    const sentBody = mockPutJSON.mock.calls[1]![1] as { config: Record<string, unknown> };
    expect(sentBody.config).not.toHaveProperty("model");
    expect(sentBody.config).not.toHaveProperty("terminal");
    // R2 P1-1: saving Doubao App ID + Token on a fresh profile (no prior voice_chat_mode) persists voice_chat_mode: "doubao-live"
    expect((sentBody.config.voice as Record<string, unknown>).voice_chat_mode).toBe("doubao-live");
    expect((sentBody.config.voice as Record<string, unknown>).doubao_live).toMatchObject({
      resource_id: "volc.speech.dialog",
      speaker: "zh_female_vv_jupiter_bigtts",
    });
  });

  it("P1-4, P1-5, P1-6, P1-7 & P2: distinguishes 500 status error with retry, handles DELETE 404 idempotently, keeps probe/audition non-persisting, resets stale probe on edits/clear, drops 422 non-Doubao probe button, clears revealed secrets on collapse, allows clearing model, and disables unified toggle on legacy cn.18", async () => {
    const pauseSpy = vi.fn();
    const playSpy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "Audio",
      class MockAudio {
        src = "";
        play = playSpy;
        pause = pauseSpy;
      },
    );

    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const doubaoConfig = {
      stt: { enabled: true, provider: "volcengine", doubao: { resource_id: "volc.custom.asr" } },
      tts: { provider: "volcengine", doubao: { resource_id: "volc.service_type.10029", speaker: "custom_tts_speaker" } },
      voice: {
        voice_chat_mode: "doubao-live",
        auto_tts: false,
        max_recording_seconds: 120,
        doubao_live: {
          resource_id: "volc.speech.dialog",
          speaker: "zh_female_vv_jupiter_bigtts",
          model: "1.2.1.1",
        },
      },
    };
    const doubaoEnv = {
      VOLCENGINE_VOICE_APP_ID: {
        is_set: true,
        redacted_value: "«redacted:2000...4920»",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
      VOLCENGINE_VOICE_ACCESS_TOKEN: {
        is_set: true,
        redacted_value: "«redacted:volc...89ab»",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    };
    qc.setQueryData(["config", "default"], doubaoConfig);
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], doubaoEnv);

    let statusCall = 0;
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/audio/voice-live/status")) {
        statusCall += 1;
        if (statusCall === 1) throw new Error("HTTP 500: temporary upstream failure");
        return {
          ok: true,
          engines: { "doubao-live": { available: true } },
        };
      }
      if (path.startsWith("/api/config/schema")) return SCHEMA;
      if (path.startsWith("/api/config")) return doubaoConfig;
      if (path.startsWith("/api/env")) return doubaoEnv;
      return {};
    });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // P2-12: subtitle normalizes "volcengine" alias to "豆包语音"
    expect(screen.getByText(/语音识别：豆包语音/)).toBeTruthy();
    expect(screen.getByText(/回复朗读：豆包语音/)).toBeTruthy();

    // P2-12: custom stt.doubao.resource_id & tts.doubao.speaker render fallback <option>
    expect(
      (document.getElementById("voice-field-stt.doubao.resource_id") as HTMLSelectElement).value,
    ).toBe("volc.custom.asr");
    expect(
      (document.getElementById("voice-field-tts.doubao.speaker") as HTMLSelectElement).value,
    ).toBe("custom_tts_speaker");

    // P1-4: HTTP 500 on voice-live/status renders retry alert and does NOT show legacy downgrade notice
    const statusErr = await screen.findByTestId("voice-live-status-error");
    expect(statusErr).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "展开详细配置" }));
    expect(screen.queryByTestId("doubao-kernel-downgrade-notice")).toBeNull();

    // Clicking retry succeeds and clears the 500 error banner
    fireEvent.click(within(statusErr).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByTestId("voice-live-status-error")).toBeNull());

    // P2-9: Doubao model input can be cleared to ""
    const modelInput = screen.getByLabelText("实时模型版本") as HTMLInputElement;
    fireEvent.change(modelInput, { target: { value: "" } });
    expect(modelInput.value).toBe("");

    // P1-5 & P1-6: Change Doubao speaker (unsaved), probe -> NO PUT /api/config, receipt shows new speaker, changing speaker resets receipt!
    const speakerSelect = screen.getByLabelText("实时通话音色") as HTMLSelectElement;
    fireEvent.change(speakerSelect, { target: { value: "zh_female_xiaohe_jupiter_bigtts" } });
    mockPostJSON.mockResolvedValueOnce({ ok: true, provider: "doubao", latency_ms: 88, detail: "ok" });
    fireEvent.click(screen.getByRole("button", { name: "测试连通性与延迟" }));

    await waitFor(() => {
      const receipt = screen.getByTestId("doubao-probe-receipt");
      expect(receipt.getAttribute("data-state")).toBe("ok");
      expect(receipt.textContent).toContain("小何");
    });
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Changing speaker immediately invalidates stale receipt
    fireEvent.change(speakerSelect, { target: { value: "zh_male_yunzhou_jupiter_bigtts" } });
    expect(screen.queryByTestId("doubao-probe-receipt")).toBeNull();

    // R2 P1-2: if speaker changes while a probe request is STILL in flight, the stale response must be discarded
    let resolveStaleProbe!: (val: { ok: boolean; provider: string; latency_ms: number; detail: string }) => void;
    mockPostJSON.mockImplementationOnce(
      () => new Promise((resolve) => { resolveStaleProbe = resolve; }),
    );
    fireEvent.click(screen.getByRole("button", { name: "测试连通性与延迟" }));
    await waitFor(() =>
      expect(mockPostJSON.mock.calls.filter((c) => String(c[0]).includes("/api/audio/probe")).length).toBe(2),
    );
    // Change speaker mid-flight -> resetProbe bumps probeSeqRef and clears probing state
    fireEvent.change(speakerSelect, { target: { value: "zh_male_xiaotian_jupiter_bigtts" } });
    await act(async () => {
      resolveStaleProbe({ ok: true, provider: "doubao", latency_ms: 77, detail: "ok" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.queryByTestId("doubao-probe-receipt")).toBeNull();
    expect(screen.queryByText(/77 ms/)).toBeNull();

    // P1-5: Doubao audition with unsaved speaker does NOT silently write /api/config, and rapid double-click triggers only one request (no overlapping audio)
    let resolveAudition!: (val: { ok: boolean; provider: string; mime_type: string; data_url: string }) => void;
    mockPostJSON.mockImplementationOnce(
      () => new Promise((resolve) => { resolveAudition = resolve; }),
    );
    const auditionBtn = screen.getByRole("button", { name: "试听音色" });
    fireEvent.click(auditionBtn);
    fireEvent.click(auditionBtn);
    await waitFor(() =>
      expect(mockPostJSON.mock.calls.filter((c) => String(c[0]).includes("/api/audio/speak")).length).toBe(1),
    );
    await act(async () => {
      resolveAudition({
        ok: true,
        provider: "doubao-live",
        mime_type: "audio/wav",
        data_url: "data:audio/wav;base64,AAA",
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(1));
    expect(mockPutJSON).not.toHaveBeenCalled();

    // Starting TTS audition stops previous playing audio before playing new audio
    mockPostJSON.mockResolvedValueOnce({
      ok: true,
      provider: "doubao",
      mime_type: "audio/mpeg",
      data_url: "data:audio/mpeg;base64,BBB",
    });
    fireEvent.click(screen.getByRole("button", { name: "试听" }));
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(2));
    expect(pauseSpy).toHaveBeenCalled();
    expect(mockPutJSON).not.toHaveBeenCalled();

    // P1-7: Double-clicking eye reveal calls reveal only once; collapsing drawer clears revealed plaintext
    let resolveReveal!: (val: { key: string; value: string }) => void;
    mockPostJSON.mockImplementationOnce(
      () => new Promise<{ key: string; value: string }>((resolve) => { resolveReveal = resolve; }),
    );
    const revealTokenBtn = screen.getByRole("button", { name: "显示或隐藏令牌" });
    fireEvent.click(revealTokenBtn);
    fireEvent.click(revealTokenBtn);
    await waitFor(() =>
      expect(
        mockPostJSON.mock.calls.filter((call) => String(call[0]).includes("/api/env/reveal")).length,
      ).toBe(1),
    );
    await act(async () => {
      resolveReveal({ key: "VOLCENGINE_VOICE_ACCESS_TOKEN", value: "plain-secret-val" });
      await Promise.resolve();
    });
    expect(await screen.findByTestId("doubao-revealed-token")).toBeTruthy();

    // Collapse & re-expand -> revealed token MUST be wiped
    fireEvent.click(screen.getByRole("button", { name: "收起配置" }));
    fireEvent.click(screen.getByRole("button", { name: "展开详细配置" }));
    expect(screen.queryByTestId("doubao-revealed-token")).toBeNull();

    // P1-4: DELETE /api/env returning HTTP 404 is treated idempotently (never says "当前内核不支持语音功能")
    mockDeleteJSON.mockRejectedValueOnce(new Error("HTTP 404: key not found"));
    fireEvent.click(screen.getByTestId("voice-clear-doubao-key"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /确认清除/ }));
    await waitFor(() => expect(mockDeleteJSON).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/已不存在，状态已刷新/)).toBeTruthy();
    expect(screen.queryByText(/当前内核不支持语音功能/)).toBeNull();

    // P1-6: Selecting OpenAI live provider does NOT render a 422-guaranteed probe button
    const liveGrid = screen.getByTestId("voice-provider-grid-live");
    fireEvent.click(within(liveGrid).getByRole("button", { name: /OpenAI/ }));
    const otherDrawer = screen.getByTestId("other-live-drawer");
    expect(within(otherDrawer).queryByRole("button", { name: /测试连接/ })).toBeNull();
  });

  it("R3: entering unsaved Doubao App ID + Access Token and clicking probe immediately saves .env, sends /api/audio/probe, renders receipt, and never calls PUT /api/config", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const freshConfig = {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    };
    let savedEnvState: Record<string, { is_set: boolean; redacted_value: string; description: string; url: null; category: string; is_password: boolean; tools: string[]; advanced: boolean }> = {};
    qc.setQueryData(["config", "default"], freshConfig);
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], savedEnvState);

    mockPutJSON.mockImplementation(async (path: string, body: unknown) => {
      // Simulate real async network round-trip so React flushes setDraft/env invalidation effects mid-probe.
      await new Promise((resolve) => window.setTimeout(resolve, 15));
      if (path.startsWith("/api/env")) {
        const { key, value } = body as { key: string; value: string };
        savedEnvState = {
          ...savedEnvState,
          [key]: {
            is_set: true,
            redacted_value: `«redacted:${value.slice(0, 4)}...${value.slice(-4)}»`,
            description: "",
            url: null,
            category: "provider",
            is_password: true,
            tools: [],
            advanced: false,
          },
        };
      }
      return { ok: true };
    });
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/audio/voice-live/status")) {
        return { ok: true, engines: { "doubao-live": { available: Object.keys(savedEnvState).length === 2 } } };
      }
      if (path.startsWith("/api/config/schema")) return SCHEMA;
      if (path.startsWith("/api/config")) return freshConfig;
      if (path.startsWith("/api/env")) return savedEnvState;
      return {};
    });
    mockPostJSON.mockImplementationOnce(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 15));
      return {
        ok: true,
        provider: "doubao",
        latency_ms: 112,
        detail: "ok",
      };
    });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开详细配置" }));
    // Expand collapsed legacy section to exercise legacy App ID + Access Token probe pre-save
    fireEvent.click(screen.getByTestId("doubao-legacy-creds-toggle"));
    fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "2000184920" } });
    fireEvent.change(screen.getByLabelText("Access Token"), { target: { value: "volc-secret-9876" } });

    // Click probe directly WITHOUT clicking "保存配置" first
    fireEvent.click(screen.getByRole("button", { name: "测试连通性与延迟" }));

    await waitFor(() => {
      const receipt = screen.getByTestId("doubao-probe-receipt");
      expect(receipt.getAttribute("data-state")).toBe("ok");
      expect(receipt.textContent).toContain("112 ms");
    });

    // Must have persisted both .env keys via PUT /api/env, called POST /api/audio/probe, and NEVER called PUT /api/config
    expect(mockPutJSON.mock.calls.map((c) => [c[0], (c[1] as { key?: string })?.key])).toEqual([
      ["/api/env", "VOLCENGINE_VOICE_APP_ID"],
      ["/api/env", "VOLCENGINE_VOICE_ACCESS_TOKEN"],
    ]);
    expect(mockPostJSON).toHaveBeenCalledWith("/api/audio/probe", {
      provider: "doubao",
      capability: "live",
      resource_id: "volc.speech.dialog",
      speaker: "zh_female_vv_jupiter_bigtts",
    });
    expect(mockPutJSON.mock.calls.some((c) => String(c[0]).includes("/api/config"))).toBe(false);
  });

  it("H340b: saves single VOLCENGINE_VOICE_API_KEY directly without legacy pair, handles resource_not_granted probe receipt, and reveals/clears API Key", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const freshConfig = {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    };
    let savedEnv: Record<string, { is_set: boolean; redacted_value: string; description: string; url: null; category: string; is_password: boolean; tools: string[]; advanced: boolean }> = {};
    qc.setQueryData(["config", "default"], freshConfig);
    qc.setQueryData(["config-schema"], SCHEMA);
    qc.setQueryData(["env", "default"], savedEnv);

    mockPutJSON.mockImplementation(async (path: string, body: unknown) => {
      if (path.startsWith("/api/env")) {
        const { key, value } = body as { key: string; value: string };
        savedEnv = {
          ...savedEnv,
          [key]: {
            is_set: true,
            redacted_value: `«redacted:${value.slice(0, 4)}...${value.slice(-4)}»`,
            description: "",
            url: null,
            category: "voice",
            is_password: true,
            tools: [],
            advanced: false,
          },
        };
      }
      return { ok: true };
    });
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/audio/voice-live/status")) {
        return { ok: true, engines: { "doubao-live": { available: Boolean(savedEnv.VOLCENGINE_VOICE_API_KEY?.is_set) } } };
      }
      if (path.startsWith("/api/config/schema")) return SCHEMA;
      if (path.startsWith("/api/config")) return freshConfig;
      if (path.startsWith("/api/env")) return savedEnv;
      return {};
    });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开详细配置" }));
    // Legacy pair is collapsed by default; single API Key input is immediately visible.
    expect(screen.queryByTestId("doubao-legacy-creds-body")).toBeNull();
    const apiKeyInput = screen.getByLabelText("新版 API Key（推荐，免 App ID）") as HTMLInputElement;
    fireEvent.change(apiKeyInput, { target: { value: "volc-single-key-12345" } });

    // Probe saves VOLCENGINE_VOICE_API_KEY and displays distinct resource_not_granted warning receipt.
    mockPostJSON.mockResolvedValueOnce({
      ok: false,
      provider: "doubao",
      latency_ms: 58,
      detail: "resource_not_granted",
    });
    fireEvent.click(screen.getByRole("button", { name: "测试连通性与延迟" }));

    await waitFor(() => {
      const receipt = screen.getByTestId("doubao-probe-receipt");
      expect(receipt.getAttribute("data-state")).toBe("warning");
      expect(receipt.getAttribute("data-detail")).toBe("resource_not_granted");
      expect(receipt.textContent).toContain("尚未向该 Key 开通对应语音模型资源");
      expect(receipt.textContent).toContain("volc.speech.dialog");
    });

    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/env",
      { key: "VOLCENGINE_VOICE_API_KEY", value: "volc-single-key-12345" },
      expect.anything(),
    );
  });

  it("renders Chinese auto subtitle and 7 deduplicated Core VOICE_CHAT_MODES without auto配置 or raw IDs", async () => {
    const core7Schema: ConfigSchemaResponse = {
      category_order: ["stt", "tts", "voice"],
      fields: {
        "voice.voice_chat_mode": {
          type: "select",
          description: "Desktop voice conversation engine",
          category: "voice",
          options: ["auto", "chained", "gpt-live", "grok-live", "gemini-live", "doubao-live", "elevenlabs-live"],
        },
        "stt.provider": {
          type: "select",
          description: "Speech-to-text provider",
          category: "stt",
          options: ["doubao", "local", "openai"],
        },
        "tts.provider": {
          type: "select",
          description: "Text-to-speech provider",
          category: "tts",
          options: ["doubao", "edge", "openai"],
        },
      },
    };
    const autoConfig = {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { voice_chat_mode: "auto", auto_tts: false, max_recording_seconds: 120 },
    };
    const emptyCoreStatus = {
      ok: true,
      supported: true,
      selected: "auto",
      mode: "chained",
      greeting: true,
      engines: {
        "gpt-live": { available: false },
        "grok-live": { available: false },
        "gemini-live": { available: false },
        "doubao-live": { available: false },
        "elevenlabs-live": { available: false },
      },
    };

    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["config", "default"], autoConfig);
    qc.setQueryData(["config-schema"], core7Schema);
    qc.setQueryData(["env", "default"], {});
    qc.setQueryData(["audio-voice-live-status", "default"], emptyCoreStatus);

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <VoiceRoute />
          </ConfirmProvider>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Header subtitle shows Chinese auto label + resolved fallback target, never raw "auto".
    expect(screen.getByText(/实时通话：自动选择（分段串联）/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("实时通话：auto");
    expect(document.body.textContent).not.toContain("auto配置");
    expect(document.body.textContent).not.toContain("桌面端暂时还没有它的说明");

    const liveGrid = screen.getByTestId("voice-provider-grid-live");
    expect(within(liveGrid).getAllByRole("button")).toHaveLength(7);
    expect(screen.getByTestId("auto-live-summary")).toBeTruthy();

    // Quick switch button jumps to Doubao config drawer cleanly.
    fireEvent.click(screen.getByRole("button", { name: "切换并配置豆包语音" }));
    expect(screen.getByTestId("doubao-config-drawer")).toBeTruthy();

    // Switching to Grok Live opens canonical provider config with space-safe Chinese heading.
    fireEvent.click(within(liveGrid).getByRole("button", { name: /Grok 实时语音/ }));
    const grokDrawer = screen.getByTestId("other-live-drawer");
    expect(grokDrawer.textContent).toContain("Grok 实时语音配置");
  });
});
