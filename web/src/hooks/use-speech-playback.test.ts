// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as voice from "@/lib/voice";
import { useSpeechPlayback } from "./use-speech-playback";

describe("useSpeechPlayback profile forwarding (P0-13)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("forwards session profile to speakText during playback", async () => {
    const speakSpy = vi.spyOn(voice, "speakText").mockResolvedValue({
      ok: true,
      data_url: "data:audio/mpeg;base64,AAAA",
      mime_type: "audio/mpeg",
    });

    class MockAudio {
      src = "";
      private listeners = new Map<string, Array<() => void>>();
      addEventListener(type: string, fn: () => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: () => void) {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(type, list.filter((item) => item !== fn));
      }
      play() {
        for (const fn of this.listeners.get("ended") ?? []) fn();
        return Promise.resolve();
      }
      pause() {}
      load() {}
    }
    vi.stubGlobal("Audio", MockAudio);

    const { result } = renderHook(() => useSpeechPlayback("profile-work"));
    await act(async () => {
      await result.current.play("msg-1", "测试朗读内容");
    });

    expect(speakSpy).toHaveBeenCalledWith("测试朗读内容", "profile-work");
  });
});
