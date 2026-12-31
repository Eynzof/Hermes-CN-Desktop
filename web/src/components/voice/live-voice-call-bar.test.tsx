// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveVoiceCallBar } from "./live-voice-call-bar";

afterEach(cleanup);

describe("LiveVoiceCallBar", () => {
  it("returns null when idle", () => {
    const { container } = render(<LiveVoiceCallBar status="idle" />);
    expect(container.firstChild).toBeNull();
  });

  it("renders listening, thinking, and speaking phases with 16 waveform bars and proper interrupt button gating", () => {
    const onInterrupt = vi.fn();
    const { rerender, container } = render(
      <LiveVoiceCallBar
        status="active"
        phase="listening"
        providerLabel="豆包实时语音"
        voiceLabel="爽快思思"
        latencyMs={168}
        elapsedSeconds={84}
        transcript={{
          userText: "帮我写入明天上午十点的日历",
          userStreaming: true,
        }}
        onInterrupt={onInterrupt}
        staticWaveform
      />,
    );

    expect(screen.getByText("正在聆听")).toBeTruthy();
    expect(screen.getByText("豆包实时语音 · 爽快思思")).toBeTruthy();
    expect(screen.getByText("延迟 168 ms · 通话 01:24")).toBeTruthy();
    expect(screen.getByText("帮我写入明天上午十点的日历")).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="live-wave-bar"]').length).toBe(16);

    const interruptBtn = screen.getByRole("button", { name: "打断" }) as HTMLButtonElement;
    expect(interruptBtn.disabled).toBe(true);

    // Thinking phase enables interrupt
    rerender(
      <LiveVoiceCallBar
        status="active"
        phase="thinking"
        providerLabel="豆包实时语音"
        voiceLabel="爽快思思"
        elapsedSeconds={85}
        activityHint="正在读取日程与文档"
        transcript={{
          userText: "帮我写入明天上午十点的日历。",
          assistantText: "正在检查明天上午 10:00 的日程安排…",
        }}
        onInterrupt={onInterrupt}
        staticWaveform
      />,
    );
    expect(screen.getByText("正在思考")).toBeTruthy();
    expect(screen.getByText("正在读取日程与文档 · 通话 01:25")).toBeTruthy();
    expect((screen.getByRole("button", { name: "打断" }) as HTMLButtonElement).disabled).toBe(false);

    // Speaking phase emphasizes interrupt and fires callback
    rerender(
      <LiveVoiceCallBar
        status="active"
        phase="speaking"
        providerLabel="豆包实时语音"
        voiceLabel="爽快思思"
        elapsedSeconds={90}
        transcript={{
          userText: "帮我写入明天上午十点的日历。",
          assistantText: "已经帮你在明天上午十点建好日程。",
          assistantStreaming: true,
        }}
        onInterrupt={onInterrupt}
        staticWaveform
      />,
    );
    expect(screen.getByText("正在回复")).toBeTruthy();
    expect(screen.getByText("流式播报中 · 可随时开口打断 · 01:30")).toBeTruthy();
    const speakingInterrupt = screen.getByRole("button", { name: "打断" }) as HTMLButtonElement;
    expect(speakingInterrupt.disabled).toBe(false);
    expect(speakingInterrupt.getAttribute("data-emphasis")).toBe("true");
    fireEvent.click(speakingInterrupt);
    expect(onInterrupt).toHaveBeenCalledTimes(1);
  });

  it("toggles collapsible live transcript captions, mute state, hangup, and redial", () => {
    const onToggleMute = vi.fn();
    const onHangup = vi.fn();
    const onRedial = vi.fn();
    const { rerender } = render(
      <LiveVoiceCallBar
        status="active"
        phase="listening"
        elapsedSeconds={84}
        transcript={{ userText: "实时转写测试字幕" }}
        onToggleMute={onToggleMute}
        onHangup={onHangup}
        onRedial={onRedial}
        staticWaveform
      />,
    );

    // Captions start open by default and collapse when clicking 字幕
    expect(screen.getByTestId("live-call-captions").getAttribute("data-collapsed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "字幕" }));
    expect(screen.getByTestId("live-call-captions").getAttribute("data-collapsed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "字幕" }));
    expect(screen.getByTestId("live-call-captions").getAttribute("data-collapsed")).toBe("false");

    // Mute button triggers callback and renders muted banner when muted=true
    fireEvent.click(screen.getByRole("button", { name: "静音" }));
    expect(onToggleMute).toHaveBeenCalledTimes(1);

    rerender(
      <LiveVoiceCallBar
        status="active"
        phase="speaking"
        muted
        elapsedSeconds={84}
        onToggleMute={onToggleMute}
        onHangup={onHangup}
        onRedial={onRedial}
        staticWaveform
      />,
    );
    expect(screen.getByText("已静音")).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消静音" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "打断" }) as HTMLButtonElement).disabled).toBe(true);

    // Hangup fires callback
    fireEvent.click(screen.getByRole("button", { name: "挂断" }));
    expect(onHangup).toHaveBeenCalledTimes(1);

    // Ended state shows duration summary & redial action
    rerender(
      <LiveVoiceCallBar
        status="ended"
        elapsedSeconds={84}
        onRedial={onRedial}
        staticWaveform
      />,
    );
    expect(screen.getByText(/实时语音通话已结束（时长 01:24）/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新发起通话" }));
    expect(onRedial).toHaveBeenCalledTimes(1);
  });

  it("renders a gentle fallback notice when the connected kernel does not support live voice yet", () => {
    render(<LiveVoiceCallBar status="unsupported" />);
    expect(screen.getByText(/当前内核版本暂未开启豆包实时语音接口/)).toBeTruthy();
  });

  it("P2-10: defaults voiceLabel to Live speaker VV instead of TTS speaker", () => {
    render(<LiveVoiceCallBar status="active" phase="listening" staticWaveform />);
    expect(screen.getByText("豆包实时语音 · VV")).toBeTruthy();
  });

  it("enforces zero hardcoded colors, zero shadows, and zero focus-visible outlines in CSS module", () => {
    const css = readFileSync(resolve(__dirname, "./live-voice-call-bar.module.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\bbox-shadow\s*:/);
    expect(css).not.toMatch(/:focus(?:-visible)?\s*\{[^}]*outline\s*:\s*(?!none|0)/);
  });
});
