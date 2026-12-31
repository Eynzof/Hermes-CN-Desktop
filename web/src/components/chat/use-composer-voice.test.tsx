// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";
import { smartJoinTranscript, VOICE_CANCEL_DRAG_PX, VOICE_HOLD_MS } from "./use-composer-voice";

const mockStart = vi.fn();
const mockStop = vi.fn();
const mockCancel = vi.fn();
const mockTranscribe = vi.fn();

vi.mock("@/hooks/use-mic-recorder", () => ({
  useMicRecorder: () => ({
    handle: {
      start: mockStart,
      stop: mockStop,
      cancel: mockCancel,
    },
    level: 0.6,
    recording: false,
  }),
}));

vi.mock("@/lib/voice", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice")>();
  return {
    ...actual,
    transcribeAudioBlob: (...args: unknown[]) => mockTranscribe(...args),
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mockStart.mockReset();
  mockStop.mockReset();
  mockCancel.mockReset();
  mockTranscribe.mockReset();
});

const VOICE_CONFIG = { stt: { enabled: true }, voice: { max_recording_seconds: 60 } };

describe("smartJoinTranscript", () => {
  it("never inserts stray ASCII space at CJK-to-CJK or CJK-punctuation boundaries", () => {
    expect(smartJoinTranscript("你好", "世界", "")).toEqual({ text: "你好世界", cursor: 4 });
    expect(smartJoinTranscript("你好，", "请帮我检查", "")).toEqual({ text: "你好，请帮我检查", cursor: 8 });
    expect(smartJoinTranscript("前面", "中间", "后面")).toEqual({ text: "前面中间后面", cursor: 4 });
    expect(smartJoinTranscript("检查", "，然后再部署", "")).toEqual({ text: "检查，然后再部署", cursor: 8 });
  });

  it("inserts a single space between adjacent Latin or digit tokens", () => {
    expect(smartJoinTranscript("hello", "world", "")).toEqual({ text: "hello world", cursor: 11 });
    expect(smartJoinTranscript("version 2", "release", "notes")).toEqual({
      text: "version 2 release notes",
      cursor: 17,
    });
    expect(smartJoinTranscript("hello ", "world", " next")).toEqual({
      text: "hello world next",
      cursor: 11,
    });
  });

  it("does not insert stray spaces between CJK and Latin tokens", () => {
    expect(smartJoinTranscript("打开", "Settings", "页面")).toEqual({
      text: "打开Settings页面",
      cursor: 10,
    });
  });
});

describe("GooseComposer voice polish", () => {
  it("keeps microphone enabled while loading so users can dictate next-turn messages", async () => {
    mockStart.mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <GooseComposer loading busySubmitMode="queue" voiceConfig={VOICE_CONFIG} />
      </MemoryRouter>,
    );

    const micBtn = screen.getByRole("button", { name: /语音输入/ }) as HTMLButtonElement;
    expect(micBtn.disabled).toBe(false);

    fireEvent.click(micBtn);
    await waitFor(() => expect(screen.getByTestId("voice-recording-capsule")).toBeTruthy());
    expect(mockStart).toHaveBeenCalledOnce();
  });

  it("cancels recording via inline × button or Escape without calling STT", async () => {
    mockStart.mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <GooseComposer voiceConfig={VOICE_CONFIG} />
      </MemoryRouter>,
    );

    // 1. Cancel via inline × 取消 button
    fireEvent.click(screen.getByRole("button", { name: /语音输入/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "取消录音" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "取消录音" }));
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockStop).not.toHaveBeenCalled();
    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(screen.queryByTestId("voice-recording-capsule")).toBeNull();

    // 2. Cancel via Escape key — flush async start + passive keydown listener effect first.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /语音输入/ }));
    });
    await waitFor(() => expect(screen.getByTestId("voice-recording-capsule")).toBeTruthy());

    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    await waitFor(() => expect(mockCancel).toHaveBeenCalledTimes(2));
    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(screen.queryByTestId("voice-recording-capsule")).toBeNull();
  });

  it("completes recording via inline ✓ 完成 button and joins CJK text without stray spaces", async () => {
    mockStart.mockResolvedValue(undefined);
    mockStop.mockResolvedValue({ audio: new Blob(["wav"]), durationMs: 800, heardSpeech: true });
    mockTranscribe.mockResolvedValue({ transcript: "检查一下日志" });

    render(
      <MemoryRouter>
        <GooseComposer initial="帮我" voiceConfig={VOICE_CONFIG} />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(2, 2);

    fireEvent.click(screen.getByRole("button", { name: /语音输入/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "完成录音" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "完成录音" }));
    await waitFor(() => expect(textarea.value).toBe("帮我检查一下日志"));
    expect(mockTranscribe).toHaveBeenCalledOnce();
  });

  it("supports press-and-hold (>350ms) with drag-up (>56px) to cancel without calling STT", async () => {
    vi.useFakeTimers();
    mockStart.mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <GooseComposer voiceConfig={VOICE_CONFIG} />
      </MemoryRouter>,
    );

    const micBtn = screen.getByRole("button", { name: /语音输入/ });
    const pd = new MouseEvent("pointerdown", { bubbles: true, button: 0, clientY: 200 });
    Object.defineProperty(pd, "pointerId", { value: 1 });
    fireEvent(micBtn, pd);

    await act(async () => {
      vi.advanceTimersByTime(VOICE_HOLD_MS + 20);
      await Promise.resolve();
    });
    expect(mockStart).toHaveBeenCalledOnce();
    expect(screen.getByTestId("voice-recording-capsule")).toBeTruthy();

    // Drag up more than 56px -> arms cancel
    const pm = new MouseEvent("pointermove", { bubbles: true, clientY: 200 - VOICE_CANCEL_DRAG_PX - 10 });
    Object.defineProperty(pm, "pointerId", { value: 1 });
    fireEvent(micBtn, pm);
    expect(screen.getByTestId("voice-recording-capsule").getAttribute("data-cancel-armed")).toBe("true");
    expect(screen.getByText("松手取消录音")).toBeTruthy();

    // Release -> cancels without STT
    const pu = new MouseEvent("pointerup", { bubbles: true, clientY: 120 });
    Object.defineProperty(pu, "pointerId", { value: 1 });
    fireEvent(micBtn, pu);
    expect(mockCancel).toHaveBeenCalledOnce();
    expect(mockStop).not.toHaveBeenCalled();
    expect(mockTranscribe).not.toHaveBeenCalled();
  });

  it("P0-5: cancels cleanly during pending async micRecorder.start() and does not swallow the next click after drag-up cancel", async () => {
    vi.useFakeTimers();
    let resolveStart!: () => void;
    mockStart.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveStart = resolve; }),
    );

    render(
      <MemoryRouter>
        <GooseComposer voiceConfig={VOICE_CONFIG} />
      </MemoryRouter>,
    );

    const micBtn = screen.getByRole("button", { name: /语音输入/ });
    const pd = new MouseEvent("pointerdown", { bubbles: true, button: 0, clientY: 200 });
    Object.defineProperty(pd, "pointerId", { value: 2 });
    fireEvent(micBtn, pd);

    await act(async () => { vi.advanceTimersByTime(VOICE_HOLD_MS + 20); });
    expect(mockStart).toHaveBeenCalledTimes(1);

    // Drag up & release BEFORE micRecorder.start() resolves (and NO synthetic click fires off-button!)
    const pm = new MouseEvent("pointermove", { bubbles: true, clientY: 200 - VOICE_CANCEL_DRAG_PX - 12 });
    Object.defineProperty(pm, "pointerId", { value: 2 });
    fireEvent(micBtn, pm);
    const pu = new MouseEvent("pointerup", { bubbles: true, clientY: 110 });
    Object.defineProperty(pu, "pointerId", { value: 2 });
    fireEvent(micBtn, pu);

    // Now async micRecorder.start() resolves -> MUST immediately cancel and stay idle (not stuck recording!)
    await act(async () => {
      resolveStart();
      await Promise.resolve();
    });
    expect(mockCancel).toHaveBeenCalled();
    expect(screen.queryByTestId("voice-recording-capsule")).toBeNull();

    // Flush the 0ms timer that clears suppressNextClickRef -> next normal click MUST work!
    await act(async () => { vi.advanceTimersByTime(10); });
    mockStart.mockResolvedValueOnce(undefined);
    await act(async () => {
      fireEvent.click(micBtn);
      await Promise.resolve();
    });
    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("voice-recording-capsule")).toBeTruthy();
  });

  it("P2: Escape does not cancel recording while a modal dialog is open, and blank transcript preserves selection", async () => {
    mockStart.mockResolvedValue(undefined);
    mockStop.mockResolvedValue({ audio: new Blob(["wav"]), durationMs: 500, heardSpeech: false });
    mockTranscribe.mockResolvedValue({ transcript: "   " });

    render(
      <MemoryRouter>
        <GooseComposer initial="保留这段选中文本" voiceConfig={VOICE_CONFIG} />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(0, 4);

    fireEvent.click(screen.getByRole("button", { name: /语音输入/ }));
    await waitFor(() => expect(screen.getByTestId("voice-recording-capsule")).toBeTruthy());

    // Open a top-level aria-modal -> Escape must NOT cancel voice recording
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mockCancel).not.toHaveBeenCalled();
    expect(screen.getByTestId("voice-recording-capsule")).toBeTruthy();
    modal.remove();

    // Finish recording with whitespace-only transcript -> selected text is NOT deleted
    fireEvent.click(screen.getByRole("button", { name: "完成录音" }));
    await waitFor(() => expect(mockTranscribe).toHaveBeenCalledOnce());
    expect(textarea.value).toBe("保留这段选中文本");
  });
});
