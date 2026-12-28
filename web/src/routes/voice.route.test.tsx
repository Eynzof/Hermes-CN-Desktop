// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider as JotaiProvider, createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigSchemaResponse } from "@hermes/protocol";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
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

vi.mock("@/hooks/use-mic-recorder", () => ({
  useMicRecorder: () => ({
    handle: micMocks,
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
  mockFetchJSON.mockReset();
  mockPutJSON.mockReset().mockResolvedValue({ ok: true });
  mockPostJSON.mockReset();
  micMocks.start.mockReset().mockResolvedValue(undefined);
  micMocks.stop.mockReset().mockResolvedValue(null);
  micMocks.cancel.mockReset();
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "default",
  };
});

afterEach(() => {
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
});
