import { useEffect, useState } from "react";
import { SAVED_MICROPHONE_BLOCK, savedMicrophoneBlock } from "@/lib/microphone-permission";

interface Props {
  className?: string;
  recordingError?: boolean;
  refreshOnDenial?: boolean;
  onCleared?: () => void;
}

export function MicrophonePermissionRecovery({ className, recordingError = false, refreshOnDenial, onCleared }: Props) {
  const [blocked, setBlocked] = useState(recordingError);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (recordingError) return;
    let active = true;
    void savedMicrophoneBlock().then((value) => {
      if (active) {
        setBlocked(value === true);
        if (value) setFeedback("");
      }
    });
    return () => { active = false; };
  }, [recordingError, refreshOnDenial]);

  async function reset() {
    const clear = window.hermesDesktop?.resetMicrophonePermission;
    if (!clear) return;
    setPending(true);
    try {
      await clear();
      setBlocked(false);
      setFeedback("已恢复询问。下次录音时，请在权限窗口中选择是否允许。");
      onCleared?.();
    } catch {
      setFeedback("未能重新请求麦克风权限，请重试。");
    } finally {
      setPending(false);
    }
  }

  return <>
    {blocked && recordingError && <span>{SAVED_MICROPHONE_BLOCK}</span>}
    {blocked && <button type="button" className={className} onClick={() => void reset()} disabled={pending}>重新请求麦克风权限</button>}
    {feedback && <span role="status">{feedback}</span>}
  </>;
}
