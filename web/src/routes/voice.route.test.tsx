// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider as JotaiProvider, createStore, getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigSchemaResponse } from "@hermes/protocol";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { advanceProfileSwitchGeneration, __resetSessionProfilesForTests } from "@/lib/session-profile";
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
            <RenderObserver />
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
          <VoiceRoute />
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
          <VoiceRoute />
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Dirty the draft by changing TTS provider before clicking "试听".
    const openaiButtons = screen.getAllByRole("button", { name: /OpenAI/ });
    fireEvent.click(openaiButtons[1]!);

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
          <VoiceRoute />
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
          <VoiceRoute />
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Dirty TTS provider + OPENAI_API_KEY on Profile A and click "试听" (triggers config PUT then env PUT).
    const openaiButtons = screen.getAllByRole("button", { name: /OpenAI/ });
    fireEvent.click(openaiButtons[1]!);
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
          <VoiceRoute />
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
          <VoiceRoute />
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
          <VoiceRoute />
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
          <VoiceRoute />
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
});
