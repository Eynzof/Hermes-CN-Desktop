// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";

const micStartMock = vi.fn().mockResolvedValue(undefined);
const micStopMock = vi.fn();
const transcribeMock = vi.fn();

vi.mock("@/hooks/use-mic-recorder", () => ({
  useMicRecorder: () => ({
    handle: {
      start: micStartMock,
      stop: micStopMock,
    },
    level: 0,
  }),
}));

vi.mock("@/lib/voice", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice")>();
  return {
    ...actual,
    transcribeAudioBlob: (...args: unknown[]) => transcribeMock(...args),
  };
});

describe("GooseComposer session switch isolation & voice profile forwarding (P0-13)", () => {
  beforeEach(() => {
    micStartMock.mockReset().mockResolvedValue(undefined);
    micStopMock.mockReset();
    transcribeMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("passes voiceProfile to transcribeAudioBlob and ignores stale transcription after switching draftScopeKey", async () => {
    let resolveTranscript!: (value: { ok: boolean; transcript: string }) => void;
    const blob = new Blob(["audio"], { type: "audio/webm" });
    micStopMock.mockResolvedValue({ audio: blob });
    transcribeMock.mockImplementation(
      () => new Promise<{ ok: boolean; transcript: string }>((resolve) => {
        resolveTranscript = resolve;
      }),
    );

    const { rerender } = render(
      <MemoryRouter>
        <GooseComposer
          draftScopeKey="session-A"
          initial=""
          voiceProfile="profile-work"
          voiceConfig={{ stt: { enabled: true } }}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const micButton = screen.getByRole("button", { name: /语音输入/ });
    await act(async () => {
      fireEvent.click(micButton);
      await Promise.resolve();
    });
    expect(micStartMock).toHaveBeenCalledTimes(1);

    const stopButton = await screen.findByRole("button", { name: "停止录音并转写" });
    await act(async () => {
      fireEvent.click(stopButton);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(transcribeMock).toHaveBeenCalledTimes(1);
    });
    expect(transcribeMock).toHaveBeenCalledWith(blob, "profile-work");

    // Switch to session B before transcription completes.
    rerender(
      <MemoryRouter>
        <GooseComposer
          draftScopeKey="session-B"
          initial="B 原有草稿"
          voiceProfile="default"
          voiceConfig={{ stt: { enabled: true } }}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    expect(textarea.value).toBe("B 原有草稿");

    // Session A's late transcription resolves: must NOT pollute Session B's draft.
    await act(async () => {
      resolveTranscript({ ok: true, transcript: "来自会话 A 的语音转写" });
      await Promise.resolve();
    });

    expect(textarea.value).toBe("B 原有草稿");
    expect(textarea.value).not.toContain("来自会话 A");
  });

  it("isolates in-flight send settlement and errors when switching draftScopeKey", async () => {
    let finishSendA!: () => void;
    let rejectSendB!: (error: Error) => void;
    const onSendA = vi.fn(() => new Promise<void>((resolve) => { finishSendA = resolve; }));
    const onSendB = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectSendB = reject; }));
    const onDraftChangeA = vi.fn();
    const onDraftChangeB = vi.fn();
    const onDraftChangeC = vi.fn();

    const { rerender } = render(
      <MemoryRouter>
        <GooseComposer
          draftScopeKey="session-A"
          initial=""
          onDraftChange={onDraftChangeA}
          onSend={onSendA}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "发给 A 的消息" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    expect(onSendA).toHaveBeenCalledTimes(1);

    // Switch to Session B whose initial is also "" (so [initial, initialNonce] effect does not run).
    rerender(
      <MemoryRouter>
        <GooseComposer
          draftScopeKey="session-B"
          initial=""
          onDraftChange={onDraftChangeB}
          onSend={onSendB}
        />
      </MemoryRouter>,
    );

    onDraftChangeB.mockClear();

    // Session A's send resolves after switch: must NOT invoke Session B's onDraftChange("").
    await act(async () => {
      finishSendA();
      await Promise.resolve();
    });
    expect(onDraftChangeB).not.toHaveBeenCalled();

    // Now send in Session B, switch to Session C, and reject Session B's send.
    fireEvent.change(textarea, { target: { value: "发给 B 的消息" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    expect(onSendB).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter>
        <GooseComposer
          draftScopeKey="session-C"
          initial=""
          onDraftChange={onDraftChangeC}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    await act(async () => {
      rejectSendB(new Error("会话 B 发送失败"));
      await Promise.resolve();
    });

    expect(screen.queryByText("会话 B 发送失败")).toBeNull();
  });

  it("marks submitted payloads with fromVoice only when prompt contains voice dictation", async () => {
    const blob = new Blob(["audio"], { type: "audio/webm" });
    micStopMock.mockResolvedValue({ audio: blob });
    transcribeMock.mockResolvedValue({ ok: true, transcript: "今天天气怎么样" });
    const onSend = vi.fn().mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <GooseComposer
          draftScopeKey="session-voice-origin"
          initial=""
          voiceProfile="default"
          voiceConfig={{ stt: { enabled: true } }}
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;

    // 1. Plain typed message -> fromVoice must be absent/falsy.
    fireEvent.change(textarea, { target: { value: "纯打字提问" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
      await Promise.resolve();
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0]?.[0]?.fromVoice).toBeUndefined();

    // 2. Voice-dictated message -> fromVoice must be true.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /语音输入/ }));
      await Promise.resolve();
    });
    const stopButton = await screen.findByRole("button", { name: "停止录音并转写" });
    await act(async () => {
      fireEvent.click(stopButton);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(textarea.value).toBe("今天天气怎么样");
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
      await Promise.resolve();
    });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[1]?.[0]?.fromVoice).toBe(true);

    // 3. Subsequent typed message after voice send -> fromVoice reset to absent.
    fireEvent.change(textarea, { target: { value: "再打字问一句" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
      await Promise.resolve();
    });
    expect(onSend).toHaveBeenCalledTimes(3);
    expect(onSend.mock.calls[2]?.[0]?.fromVoice).toBeUndefined();
  });
});
