import { AiAudioIcon } from "@hermes/icons";
import { IconButton, LoadingIndicator } from "@hermes/shared-ui";
import type { ComposerLiveVoiceCallProps } from "./composer-types";
import s from "./composer-live-voice-button.module.css";

export interface ComposerLiveVoiceButtonProps {
  liveVoiceCall?: ComposerLiveVoiceCallProps | null;
  disabled?: boolean;
  onBeforeToggle?: () => void;
}

export function ComposerLiveVoiceButton({
  liveVoiceCall,
  disabled = false,
  onBeforeToggle,
}: ComposerLiveVoiceButtonProps) {
  if (!liveVoiceCall?.visible) return null;
  const label = liveVoiceCall.title || (liveVoiceCall.active ? "结束实时语音通话" : "实时语音通话");
  const isDisabled = disabled || Boolean(liveVoiceCall.disabled);

  return (
    <IconButton
      variant={liveVoiceCall.active ? "soft" : "ghost"}
      tone={liveVoiceCall.active ? "accent" : "neutral"}
      size="sm"
      active={liveVoiceCall.active}
      disabled={isDisabled}
      className={s.trigger}
      data-testid="composer-live-voice-btn"
      data-active={liveVoiceCall.active ? "true" : undefined}
      title={label}
      aria-label={label}
      aria-pressed={liveVoiceCall.active}
      onClick={() => {
        if (!liveVoiceCall.active) onBeforeToggle?.();
        liveVoiceCall.onToggle();
      }}
    >
      {liveVoiceCall.connecting ? (
        <LoadingIndicator size="xs" />
      ) : (
        <AiAudioIcon size={16} aria-hidden="true" />
      )}
    </IconButton>
  );
}
