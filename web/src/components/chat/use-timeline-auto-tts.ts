import { useEffect, useRef } from "react";
import type { VoiceAutoTtsMode } from "@/lib/voice-config";
import type { ChatMessage } from "./chat-types";
import { getReadableText } from "./timeline/message-blocks";

interface UseTimelineAutoTtsParams {
  active: boolean;
  messages: readonly ChatMessage[];
  sessionKey?: string;
  autoTtsMode: VoiceAutoTtsMode;
  onConsumeVoiceAutoTts?: () => boolean;
  playSpeech: (messageId: string, text: string) => Promise<void> | void;
}

export function useTimelineAutoTts({
  active,
  messages,
  sessionKey,
  autoTtsMode,
  onConsumeVoiceAutoTts,
  playSpeech,
}: UseTimelineAutoTtsParams): void {
  const seenRef = useRef<Set<string>>(new Set());
  const sessionKeyRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!active) return;
    const completed = messages.filter(
      (message) =>
        message.role === "assistant" &&
        message.status === "complete" &&
        Boolean(getReadableText(message)),
    );
    const ttsSessionKey = sessionKey || messages[0]?.id;
    if (sessionKeyRef.current !== ttsSessionKey) {
      sessionKeyRef.current = ttsSessionKey;
      seenRef.current = new Set(completed.map((message) => message.id));
      return;
    }

    const fresh = completed.filter((message) => !seenRef.current.has(message.id));
    for (const message of completed) seenRef.current.add(message.id);
    if (autoTtsMode === "off" || fresh.length === 0) return;
    if (autoTtsMode === "voice_only" && !onConsumeVoiceAutoTts?.()) return;

    const target = fresh[fresh.length - 1];
    const text = target ? getReadableText(target) : undefined;
    if (target && text) void playSpeech(target.id, text);
  }, [active, autoTtsMode, messages, onConsumeVoiceAutoTts, playSpeech, sessionKey]);
}
