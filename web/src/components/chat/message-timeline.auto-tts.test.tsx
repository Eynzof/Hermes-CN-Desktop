// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __clearRecordedPromptsForTests,
  consumeSessionVoiceAutoTts,
  recordLastSubmittedPrompt,
} from "@/lib/retry-last-prompt";
import type { ChatMessage } from "./chat-types";
import { MessageTimeline } from "./message-timeline";

const playSpeechMock = vi.fn().mockResolvedValue(undefined);

vi.mock("@/hooks/use-speech-playback", () => ({
  useSpeechPlayback: () => ({
    controls: {
      state: {
        messageId: null,
        status: "idle",
        error: null,
      },
      toggle: vi.fn(),
      stop: vi.fn(),
    },
    play: (...args: unknown[]) => playSpeechMock(...args),
  }),
}));

function makeMsg(
  id: string,
  role: "user" | "assistant",
  text: string,
  status: ChatMessage["status"] = "complete",
): ChatMessage {
  return { id, role, text, createdAt: 1, status };
}

describe("MessageTimeline autoTtsMode ('off' | 'voice_only' | 'all')", () => {
  beforeEach(() => {
    playSpeechMock.mockReset().mockResolvedValue(undefined);
    __clearRecordedPromptsForTests();
  });

  afterEach(() => {
    cleanup();
    __clearRecordedPromptsForTests();
  });

  it("stays silent in 'voice_only' mode for typed prompts and speaks once for voice-dictated prompts", () => {
    const consume = () => consumeSessionVoiceAutoTts(["sess-1"], "default");
    const initial: ChatMessage[] = [
      makeMsg("u1", "user", "你好"),
      makeMsg("a1", "assistant", "历史回复"),
    ];

    const { rerender } = render(
      <MemoryRouter>
        <MessageTimeline
          sessionKey="default:sess-1"
          messages={initial}
          autoTts
          autoTtsMode="voice_only"
          onConsumeVoiceAutoTts={consume}
        />
      </MemoryRouter>,
    );
    expect(playSpeechMock).not.toHaveBeenCalled();

    // 1. Typed turn completes -> must NOT speak under voice_only.
    recordLastSubmittedPrompt(["sess-1"], { text: "打字提问", attachments: [] }, "default");
    rerender(
      <MemoryRouter>
        <MessageTimeline
          sessionKey="default:sess-1"
          messages={[...initial, makeMsg("u2", "user", "打字提问"), makeMsg("a2", "assistant", "这是打字回复")]}
          autoTts
          autoTtsMode="voice_only"
          onConsumeVoiceAutoTts={consume}
        />
      </MemoryRouter>,
    );
    expect(playSpeechMock).not.toHaveBeenCalled();

    // 2. Voice-dictated turn completes -> MUST speak once.
    recordLastSubmittedPrompt(["sess-1"], { text: "语音提问", attachments: [], fromVoice: true }, "default");
    rerender(
      <MemoryRouter>
        <MessageTimeline
          sessionKey="default:sess-1"
          messages={[
            ...initial,
            makeMsg("u2", "user", "打字提问"),
            makeMsg("a2", "assistant", "这是打字回复"),
            makeMsg("u3", "user", "语音提问"),
            makeMsg("a3", "assistant", "这是语音提问后的回复"),
          ]}
          autoTts
          autoTtsMode="voice_only"
          onConsumeVoiceAutoTts={consume}
        />
      </MemoryRouter>,
    );
    expect(playSpeechMock).toHaveBeenCalledTimes(1);
    expect(playSpeechMock).toHaveBeenCalledWith("a3", "这是语音提问后的回复");

    // 3. Subsequent unsolicited assistant message without a new voice turn -> must NOT re-trigger.
    rerender(
      <MemoryRouter>
        <MessageTimeline
          sessionKey="default:sess-1"
          messages={[
            ...initial,
            makeMsg("u2", "user", "打字提问"),
            makeMsg("a2", "assistant", "这是打字回复"),
            makeMsg("u3", "user", "语音提问"),
            makeMsg("a3", "assistant", "这是语音提问后的回复"),
            makeMsg("a4", "assistant", "后台追加通知"),
          ]}
          autoTts
          autoTtsMode="voice_only"
          onConsumeVoiceAutoTts={consume}
        />
      </MemoryRouter>,
    );
    expect(playSpeechMock).toHaveBeenCalledTimes(1);
  });

  it("speaks all fresh replies in 'all' mode and stays silent in 'off' mode", () => {
    const initial: ChatMessage[] = [makeMsg("u1", "user", "hi")];
    const { rerender } = render(
      <MemoryRouter>
        <MessageTimeline
          sessionKey="default:sess-2"
          messages={initial}
          autoTts={false}
          autoTtsMode="off"
        />
      </MemoryRouter>,
    );

    rerender(
      <MemoryRouter>
        <MessageTimeline
          sessionKey="default:sess-2"
          messages={[...initial, makeMsg("a1", "assistant", "关闭时不读")]}
          autoTts={false}
          autoTtsMode="off"
        />
      </MemoryRouter>,
    );
    expect(playSpeechMock).not.toHaveBeenCalled();

    rerender(
      <MemoryRouter>
        <MessageTimeline
          sessionKey="default:sess-2"
          messages={[...initial, makeMsg("a1", "assistant", "关闭时不读"), makeMsg("a2", "assistant", "全部模式会读")]}
          autoTts
          autoTtsMode="all"
        />
      </MemoryRouter>,
    );
    expect(playSpeechMock).toHaveBeenCalledTimes(1);
    expect(playSpeechMock).toHaveBeenCalledWith("a2", "全部模式会读");
  });
});
