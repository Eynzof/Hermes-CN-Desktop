// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaPreview } from "./media-preview";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MediaPreview", () => {
  it("renders native video streaming element and surfaces clear Chinese codec hint on playback error", () => {
    const onOpenExternal = vi.fn();
    render(
      <MediaPreview
        filePath="/ws/demo.mp4"
        kind="video"
        streamUrl="http://127.0.0.1:45678/w/abc123/demo.mp4"
        onOpenExternal={onOpenExternal}
      />,
    );

    const video = screen.getByTestId("media-preview-video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe("http://127.0.0.1:45678/w/abc123/demo.mp4");
    expect(video.controls).toBe(true);

    // Simulate unsupported codec (e.g. H.265 / HEVC) decode error
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 4, message: "MEDIA_ERR_SRC_NOT_SUPPORTED" },
    });
    fireEvent.error(video);

    expect(screen.getByText(/H\.265/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /用系统默认应用打开/ }));
    expect(onOpenExternal).toHaveBeenCalledWith("/ws/demo.mp4");
  });

  it("renders native audio player for mp3/wav and degrades gracefully when loopback URL is unavailable", () => {
    const { rerender } = render(
      <MediaPreview
        filePath="/ws/voice.mp3"
        kind="audio"
        streamUrl="http://127.0.0.1:45678/w/abc123/voice.mp3"
      />,
    );

    const audio = screen.getByTestId("media-preview-audio") as HTMLAudioElement;
    expect(audio.getAttribute("src")).toBe("http://127.0.0.1:45678/w/abc123/voice.mp3");
    expect(audio.controls).toBe(true);

    rerender(
      <MediaPreview
        filePath="/ws/voice.wav"
        kind="audio"
        streamUrl={null}
      />,
    );
    expect(screen.getByText(/暂无法建立本地流式预览地址/)).toBeTruthy();
  });
});
