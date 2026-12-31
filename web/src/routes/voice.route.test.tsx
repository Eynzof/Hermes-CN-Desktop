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

    // Dirty TTS provider + OPENAI_API_KEY on Profile A and click "试听" (triggers config PUT then env PUT).
    const ttsGrid = screen.getByTestId("voice-provider-grid-tts");
    fireEvent.click(within(ttsGrid).getByRole("button", { name: /OpenAI/ }));
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-profile-a-voice-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "试听" }));

    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(1));
    expect(mockPutJSON.mock.calls[0]![0]).toBe("/api/config?profile=profile-a");

    // Soft-switch from Profile A to Profile B while Profile A's config PUT is still in flight.
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "profile-b");
    });

    // Now resolve Profile A's config PUT — Profile A's env key MUST NOT be written to Profile B!
    await act(async () => {
      resolveFirstPut({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    const putUrls = mockPutJSON.mock.calls.map((call) => String(call[0]));
    expect(putUrls).toEqual(["/api/config?profile=profile-a"]);
    expect(putUrls.some((url) => url.includes("/api/env"))).toBe(false);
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

    // Typing real VOLCENGINE_VOICE_APP_ID & VOLCENGINE_VOICE_ACCESS_TOKEN writes each via individual PUT /api/env
    mockPutJSON.mockClear();
    fireEvent.change(appIdInput, { target: { value: "2000184920" } });
    fireEvent.change(tokenInput, { target: { value: "real-volc-token-123" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(mockPutJSON).toHaveBeenCalledTimes(3));
    expect(mockPutJSON.mock.calls[1]).toEqual([
      "/api/env",
      { key: "VOLCENGINE_VOICE_APP_ID", value: "2000184920" },
      expect.anything(),
    ]);
    expect(mockPutJSON.mock.calls[2]).toEqual([
      "/api/env",
      { key: "VOLCENGINE_VOICE_ACCESS_TOKEN", value: "real-volc-token-123" },
      expect.anything(),
    ]);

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

    // Clicking "进入对话通话" inside Router navigates to chat route
    fireEvent.click(screen.getByRole("button", { name: "进入对话通话" }));
    expect(await screen.findByTestId("chat-home-route")).toBeTruthy();
  });
});
