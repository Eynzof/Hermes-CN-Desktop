import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import {
  probeAudioProvider,
  type AudioProbeRequest,
  type AudioProbeResult,
} from "@/lib/voice";

export interface UseVoiceProbeOptions {
  profile: string;
  isScopeActive: (startGen: number) => boolean;
  ensureSavedBeforeProbe?: (startGen: number) => Promise<boolean>;
  onProbeFinished?: (result: AudioProbeResult) => void;
  probingRef?: MutableRefObject<boolean>;
}

export function useVoiceProbe({
  profile,
  isScopeActive,
  ensureSavedBeforeProbe,
  onProbeFinished,
  probingRef: externalProbingRef,
}: UseVoiceProbeOptions) {
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<AudioProbeResult | null>(null);
  const internalProbingRef = useRef(false);
  const probingRef = externalProbingRef ?? internalProbingRef;
  const probeSeqRef = useRef(0);

  const runProbe = useCallback(
    async (request: AudioProbeRequest): Promise<AudioProbeResult | null> => {
      if (probingRef.current) return null;
      const startGen = getProfileSwitchGeneration();
      if (!isScopeActive(startGen)) return null;
      const seq = ++probeSeqRef.current;
      probingRef.current = true;
      setProbing(true);
      try {
        if (ensureSavedBeforeProbe) {
          const saved = await ensureSavedBeforeProbe(startGen);
          if (!saved || !isScopeActive(startGen) || probeSeqRef.current !== seq) return null;
        }
        const result = await probeAudioProvider(request, profile);
        if (!isScopeActive(startGen) || probeSeqRef.current !== seq) return null;
        setProbeResult(result);
        onProbeFinished?.(result);
        return result;
      } finally {
        if (probeSeqRef.current === seq) {
          probingRef.current = false;
          if (isScopeActive(startGen)) setProbing(false);
        }
      }
    },
    [ensureSavedBeforeProbe, isScopeActive, onProbeFinished, probingRef, profile],
  );

  const resetProbe = useCallback(() => {
    probeSeqRef.current += 1;
    probingRef.current = false;
    setProbing(false);
    setProbeResult(null);
  }, [probingRef]);

  return {
    probing,
    probingRef,
    probeResult,
    runProbe,
    resetProbe,
  };
}
