import { useEffect, useMemo, useState } from "react";
import {
  AiVoiceIcon,
  ChatDescIcon,
  ChatMuteIcon,
  ChatStopIcon,
  ImDisconnectIcon,
} from "@hermes/icons";
import { Button, CloseButton } from "@hermes/shared-ui";
import { DOUBAO_KERNEL_UPGRADE_NOTICE } from "@/lib/voice";
import s from "./live-voice-call-bar.module.css";

export type LiveVoiceCallPhase = "listening" | "thinking" | "speaking";
export type LiveVoiceCallStatus =
  | "idle"
  | "connecting"
  | "active"
  | "ended"
  | "unsupported"
  | "error";

export interface LiveVoiceTranscriptEntry {
  userText?: string;
  assistantText?: string;
  userStreaming?: boolean;
  assistantStreaming?: boolean;
}

export interface LiveVoiceCallBarProps {
  status: LiveVoiceCallStatus;
  phase?: LiveVoiceCallPhase;
  muted?: boolean;
  providerLabel?: string;
  voiceLabel?: string;
  latencyMs?: number | null;
  elapsedSeconds?: number;
  /** Optional 0..1 audio amplitude samples (up to 16 bars); falls back to smooth phase profile. */
  audioLevels?: readonly number[];
  transcript?: LiveVoiceTranscriptEntry | null;
  /** Controlled expanded state for the collapsible live transcript drawer. */
  captionsOpen?: boolean;
  defaultCaptionsOpen?: boolean;
  onCaptionsOpenChange?: (open: boolean) => void;
  onToggleMute?: () => void;
  onInterrupt?: () => void;
  onHangup?: () => void;
  onRedial?: () => void;
  onDismiss?: () => void;
  /** Optional secondary action shown on notice bars (e.g. "前往语音设置"). */
  actionLabel?: string;
  onAction?: () => void;
  /** Optional message shown in unsupported or error states. */
  statusMessage?: string;
  /** Optional hint shown during thinking phase (e.g. "正在读取日程与文档"). */
  activityHint?: string;
  /** Disable periodic waveform motion (useful for reduced motion or deterministic screenshots). */
  staticWaveform?: boolean;
  className?: string;
}

const WAVE_BAR_COUNT = 16;

const PHASE_WAVE_PROFILES: Record<LiveVoiceCallPhase | "muted" | "connecting", readonly number[]> = {
  listening: [0.28, 0.56, 0.82, 0.48, 0.94, 0.66, 0.42, 0.88, 0.72, 0.36, 0.76, 0.92, 0.54, 0.4, 0.68, 0.3],
  thinking: [0.24, 0.32, 0.46, 0.58, 0.46, 0.32, 0.24, 0.22, 0.24, 0.34, 0.48, 0.56, 0.42, 0.3, 0.24, 0.22],
  speaking: [0.36, 0.74, 0.96, 0.62, 0.88, 0.98, 0.52, 0.84, 0.92, 0.58, 0.86, 0.72, 0.94, 0.6, 0.78, 0.4],
  connecting: [0.22, 0.28, 0.36, 0.44, 0.36, 0.28, 0.22, 0.2, 0.22, 0.28, 0.36, 0.44, 0.36, 0.28, 0.22, 0.2],
  muted: [0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14],
};

export function formatLiveCallDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function LiveVoiceCallBar({
  status,
  phase = "listening",
  muted = false,
  providerLabel = "豆包实时语音",
  voiceLabel = "VV",
  latencyMs = null,
  elapsedSeconds = 0,
  audioLevels,
  transcript,
  captionsOpen,
  defaultCaptionsOpen = true,
  onCaptionsOpenChange,
  onToggleMute,
  onInterrupt,
  onHangup,
  onRedial,
  onDismiss,
  actionLabel,
  onAction,
  statusMessage,
  activityHint,
  staticWaveform = false,
  className,
}: LiveVoiceCallBarProps) {
  const [uncontrolledCaptionsOpen, setUncontrolledCaptionsOpen] = useState(defaultCaptionsOpen);
  const [waveTick, setWaveTick] = useState(0);

  const isCaptionsOpen = captionsOpen ?? uncontrolledCaptionsOpen;
  const setCaptionsOpen = (next: boolean) => {
    if (captionsOpen === undefined) setUncontrolledCaptionsOpen(next);
    onCaptionsOpenChange?.(next);
  };

  const effectivePhase: LiveVoiceCallPhase | "muted" | "connecting" =
    status === "connecting" ? "connecting" : muted ? "muted" : phase;

  useEffect(() => {
    if (staticWaveform || (status !== "active" && status !== "connecting") || effectivePhase === "muted") {
      return;
    }
    if (audioLevels && audioLevels.length > 0) return;
    const timer = window.setInterval(() => {
      setWaveTick((prev) => (prev + 1) % 1000);
    }, 160);
    return () => window.clearInterval(timer);
  }, [audioLevels, effectivePhase, staticWaveform, status]);

  const bars = useMemo(() => {
    if (effectivePhase === "muted") {
      return PHASE_WAVE_PROFILES.muted;
    }
    if (audioLevels && audioLevels.length > 0) {
      return Array.from({ length: WAVE_BAR_COUNT }, (_, idx) => {
        const raw = audioLevels[idx % audioLevels.length] ?? 0.2;
        return Math.max(0.16, Math.min(1, Number.isFinite(raw) ? raw : 0.2));
      });
    }
    const base = PHASE_WAVE_PROFILES[effectivePhase];
    if (staticWaveform) return base;
    const amp = effectivePhase === "thinking" || effectivePhase === "connecting" ? 0.14 : 0.22;
    return base.map((level, idx) => {
      const mod = Math.sin(waveTick * 0.45 + idx * 0.68) * amp;
      return Math.max(0.16, Math.min(1, Number((level + mod).toFixed(2))));
    });
  }, [audioLevels, effectivePhase, staticWaveform, waveTick]);

  if (status === "idle") return null;

  const durationText = formatLiveCallDuration(elapsedSeconds);

  if (status === "ended") {
    return (
      <div
        className={className ? `${s.noticeBar} ${className}` : s.noticeBar}
        data-testid="live-voice-call-ended"
        role="status"
      >
        <span className={s.noticeText}>
          {statusMessage ?? `实时语音通话已结束（时长 ${durationText}），完整对话内容已保留在上方记录中。`}
        </span>
        <span className={s.noticeActions}>
          {onRedial ? (
            <button type="button" className={s.redialBtn} onClick={onRedial}>
              重新发起通话
            </button>
          ) : null}
          {onDismiss ? (
            <CloseButton aria-label="关闭通话提示" size="sm" onClick={onDismiss} />
          ) : null}
        </span>
      </div>
    );
  }

  if (status === "unsupported" || status === "error") {
    return (
      <div
        className={className ? `${s.noticeBar} ${className}` : s.noticeBar}
        data-tone={status === "unsupported" ? "warn" : "danger"}
        data-testid={`live-voice-call-${status}`}
        role="status"
      >
        <span className={s.noticeText}>
          {statusMessage ?? (status === "unsupported" ? DOUBAO_KERNEL_UPGRADE_NOTICE : "实时语音连接已断开，请重试。")}
        </span>
        <span className={s.noticeActions}>
          {actionLabel && onAction ? (
            <Button variant="outline" size="sm" onClick={onAction}>
              {actionLabel}
            </Button>
          ) : null}
          {onRedial ? (
            <button type="button" className={s.redialBtn} onClick={onRedial}>
              重新发起通话
            </button>
          ) : null}
          {onDismiss ? (
            <CloseButton aria-label="关闭通话提示" size="sm" onClick={onDismiss} />
          ) : null}
        </span>
      </div>
    );
  }

  const phaseLabel =
    effectivePhase === "connecting"
      ? "正在连接"
      : effectivePhase === "muted"
        ? "已静音"
        : effectivePhase === "listening"
          ? "正在聆听"
          : effectivePhase === "thinking"
            ? "正在思考"
            : "正在回复";

  const metaTop = voiceLabel ? `${providerLabel} · ${voiceLabel}` : providerLabel;
  const metaSub =
    effectivePhase === "connecting"
      ? `正在建立实时语音通道 · ${durationText}`
      : effectivePhase === "muted"
        ? `麦克风已暂停 · 通话 ${durationText}`
        : effectivePhase === "listening"
          ? latencyMs !== null
            ? `延迟 ${latencyMs} ms · 通话 ${durationText}`
            : `通话 ${durationText}`
          : effectivePhase === "thinking"
            ? `${activityHint || "正在整理回复"} · 通话 ${durationText}`
            : `流式播报中 · 可随时开口打断 · ${durationText}`;

  const canInterrupt = status === "active" && !muted && (phase === "thinking" || phase === "speaking");
  const emphasizeInterrupt = status === "active" && !muted && phase === "speaking";

  const userCaption =
    effectivePhase === "muted"
      ? "麦克风已静音，点击「取消静音」继续说话。"
      : transcript?.userText?.trim() || "请直接开口说话，实时字幕会同步显示在这里。";
  const showAssistantCaption =
    effectivePhase !== "muted" &&
    Boolean(transcript?.assistantText?.trim());
  const userStreaming =
    effectivePhase === "listening" &&
    (transcript?.userStreaming ?? Boolean(transcript?.userText?.trim()));
  const assistantStreaming =
    effectivePhase === "speaking" &&
    (transcript?.assistantStreaming ?? showAssistantCaption);

  return (
    <section
      className={className ? `${s.dock} ${className}` : s.dock}
      data-phase={effectivePhase}
      data-testid="live-voice-call-bar"
      aria-label="实时语音通话状态"
    >
      <div className={s.main}>
        <div className={s.left}>
          <span className={s.statePill} data-phase={effectivePhase}>
            <span className={s.stateDot} aria-hidden="true" />
            <span>{phaseLabel}</span>
          </span>

          <div className={s.waveform} role="img" aria-label="实时音频波形">
            {bars.map((level, idx) => (
              <span
                key={idx}
                className={s.waveBar}
                data-testid="live-wave-bar"
                style={{ transform: `scaleY(${level})` }}
              />
            ))}
          </div>

          <div className={s.meta}>
            <span className={s.metaTop}>{metaTop}</span>
            <span className={s.metaSub}>{metaSub}</span>
          </div>
        </div>

        <div className={s.controls}>
          <button
            type="button"
            className={s.ctrlBtn}
            data-active={isCaptionsOpen ? "true" : "false"}
            aria-expanded={isCaptionsOpen}
            title="展开或折叠实时字幕"
            onClick={() => setCaptionsOpen(!isCaptionsOpen)}
          >
            <ChatDescIcon size={12} aria-hidden="true" />
            <span>字幕</span>
          </button>
          <button
            type="button"
            className={s.ctrlBtn}
            data-warn={muted ? "true" : "false"}
            aria-pressed={muted}
            title="静音或恢复麦克风"
            onClick={onToggleMute}
          >
            {muted ? <ChatMuteIcon size={12} aria-hidden="true" /> : <AiVoiceIcon size={12} aria-hidden="true" />}
            <span>{muted ? "取消静音" : "静音"}</span>
          </button>
          <button
            type="button"
            className={s.ctrlBtn}
            data-emphasis={emphasizeInterrupt ? "true" : "false"}
            disabled={!canInterrupt}
            title="打断当前回复并开始说话"
            onClick={onInterrupt}
          >
            <ChatStopIcon size={12} aria-hidden="true" />
            <span>打断</span>
          </button>
          <button
            type="button"
            className={s.ctrlBtn}
            data-danger="true"
            title="挂断实时语音通话"
            onClick={onHangup}
          >
            <ImDisconnectIcon size={12} aria-hidden="true" />
            <span>挂断</span>
          </button>
        </div>
      </div>

      <div
        className={s.captionDrawer}
        data-collapsed={isCaptionsOpen ? "false" : "true"}
        data-testid="live-call-captions"
      >
        <div className={s.captionLine}>
          <span className={s.captionSpeaker}>你</span>
          <span className={s.captionText}>
            <span className={userStreaming ? s.captionStrong : undefined}>{userCaption}</span>
            {userStreaming ? <span className={s.captionCursor} aria-hidden="true" /> : null}
          </span>
        </div>
        {showAssistantCaption ? (
          <div className={s.captionLine}>
            <span className={s.captionSpeaker}>Hermes</span>
            <span className={s.captionText}>
              <span className={s.captionStrong}>{transcript?.assistantText}</span>
              {assistantStreaming ? <span className={s.captionCursor} aria-hidden="true" /> : null}
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
