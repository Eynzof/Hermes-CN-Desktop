import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { EnvVarInfo } from "@hermes/protocol";
import { usePatchConfig } from "@/hooks/use-config";
import { useDeleteEnv, useRevealEnv, useSetEnv } from "@/hooks/use-env";
import { useMicRecorder } from "@/hooks/use-mic-recorder";
import { getProfileSwitchGeneration, useProfileSwitchGeneration } from "@/lib/session-profile";
import { useConfirm } from "@/lib/use-confirm";
import {
  DOUBAO_KERNEL_UPGRADE_NOTICE,
  extractHttpStatus,
  isUnsupportedAudioEndpointError,
  speakText,
  transcribeAudioBlob,
  voiceErrorMessage,
} from "@/lib/voice";
import {
  DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_PROVIDER_ID,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  buildVoiceEnvUpdates,
  buildVoiceSavePatch,
  doubaoLiveSpeakerShortLabel,
  voiceProviderEnvKey,
  type VoiceConfigKind,
  type VoiceKernelCapabilities,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { SHARED_KEY_DEPENDENTS } from "@/components/settings/toolset-shared";
import type { VoiceFeedback } from "@/routes/voice-view";

function stripSavedEnvKeyFromDraft(draft: VoiceSettingsDraft, envKey: string): VoiceSettingsDraft {
  const clearStt = voiceProviderEnvKey("stt", draft.sttProvider) === envKey;
  const clearTts = voiceProviderEnvKey("tts", draft.ttsProvider) === envKey;
  const clearLive =
    draft.liveProvider !== undefined &&
    voiceProviderEnvKey("live", draft.liveProvider) === envKey;
  const clearApiKey = envKey === VOLCENGINE_VOICE_API_KEY_ENV_KEY;
  const clearAppId = envKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY;
  const clearToken = envKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY;
  if (!clearStt && !clearTts && !clearLive && !clearApiKey && !clearAppId && !clearToken) return draft;
  return {
    ...draft,
    sttApiKey: clearStt ? "" : draft.sttApiKey,
    ttsApiKey: clearTts ? "" : draft.ttsApiKey,
    liveApiKey: clearLive ? "" : draft.liveApiKey,
    doubaoApiKey: clearApiKey ? "" : draft.doubaoApiKey,
    doubaoAppId: clearAppId ? "" : draft.doubaoAppId,
    doubaoAccessToken: clearToken ? "" : draft.doubaoAccessToken,
  };
}

function isDoubaoEnvKey(envKey: string): boolean {
  return (
    envKey === VOLCENGINE_VOICE_API_KEY_ENV_KEY ||
    envKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY ||
    envKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY
  );
}

export interface UseVoiceActionsOptions {
  profile: string;
  config: Record<string, unknown> | undefined;
  activeDraft: VoiceSettingsDraft | null;
  draftRef: MutableRefObject<VoiceSettingsDraft | null>;
  baselineRef: MutableRefObject<VoiceSettingsDraft | null>;
  isDraftDirty: boolean;
  kernelCapabilities: VoiceKernelCapabilities;
  ttsSampleText: string;
  probingRef: MutableRefObject<boolean>;
  isScopeActive: (startGen: number) => boolean;
  setDraft: Dispatch<SetStateAction<VoiceSettingsDraft | null>>;
  setFeedback: Dispatch<SetStateAction<VoiceFeedback | null>>;
  onResetProbe: () => void;
}

export function useVoiceActions({
  profile,
  config,
  activeDraft,
  draftRef,
  baselineRef,
  isDraftDirty,
  kernelCapabilities,
  ttsSampleText,
  probingRef,
  isScopeActive,
  setDraft,
  setFeedback,
  onResetProbe,
}: UseVoiceActionsOptions) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const patchConfig = usePatchConfig(profile);
  const setEnv = useSetEnv(profile);
  const deleteEnv = useDeleteEnv(profile);
  const revealEnv = useRevealEnv(profile);
  const { handle: micRecorder } = useMicRecorder();
  const micRecorderRef = useRef(micRecorder);
  micRecorderRef.current = micRecorder;

  const [sttTestHint, setSttTestHint] = useState<string | null>(null);
  const [ttsTestHint, setTtsTestHint] = useState<string | null>(null);
  const [doubaoAuditioning, setDoubaoAuditioning] = useState(false);
  const [revealedEnvValues, setRevealedEnvValues] = useState<Record<string, string>>({});
  const [revealingEnvKey, setRevealingEnvKey] = useState<string | null>(null);
  const [clearingEnvKey, setClearingEnvKey] = useState<string | null>(null);
  const [sttTesting, setSttTesting] = useState(false);
  const [ttsTesting, setTtsTesting] = useState(false);

  const clearingKeyRef = useRef<string | null>(null);
  const revealingKeyRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const envWriteEpochRef = useRef(0);
  const auditioningRef = useRef(false);
  const sttTestingRef = useRef(false);
  const ttsTestingRef = useRef(false);
  const mediaPlaySeqRef = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sttTimerRef = useRef<number | null>(null);
  const sttTimerResolveRef = useRef<(() => void) | null>(null);
  const sttRecordingRef = useRef(false);

  const switchGen = useProfileSwitchGeneration();
  const mountSwitchGenRef = useRef(switchGen);

  const stopActiveAudio = useCallback(() => {
    mediaPlaySeqRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
  }, []);

  const cancelActiveStt = useCallback(() => {
    if (sttTimerRef.current !== null) {
      window.clearTimeout(sttTimerRef.current);
      sttTimerRef.current = null;
    }
    sttTimerResolveRef.current?.();
    sttTimerResolveRef.current = null;
    if (sttRecordingRef.current) {
      sttRecordingRef.current = false;
      micRecorderRef.current.cancel();
    }
  }, []);

  const cancelActiveMedia = useCallback(() => {
    cancelActiveStt();
    stopActiveAudio();
  }, [cancelActiveStt, stopActiveAudio]);

  useLayoutEffect(() => {
    if (switchGen !== mountSwitchGenRef.current) {
      cancelActiveMedia();
    }
  }, [cancelActiveMedia, switchGen]);

  useLayoutEffect(
    () => () => {
      cancelActiveMedia();
    },
    [cancelActiveMedia],
  );

  const hideRevealedEnvKey = useCallback((envKey: string) => {
    setRevealedEnvValues((prev) => {
      if (!(envKey in prev)) return prev;
      const next = { ...prev };
      delete next[envKey];
      return next;
    });
  }, []);

  const clearRevealedEnvValues = useCallback(() => {
    setRevealedEnvValues((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, []);

  // P1-2: persist pending .env credentials one by one, clearing each draft & refreshing cache immediately.
  const persistEnvUpdates = useCallback(
    async (
      sourceDraft: VoiceSettingsDraft,
      startGen: number,
    ): Promise<{
      ok: boolean;
      draftAfter: VoiceSettingsDraft;
      savedKeys: string[];
      failedKey?: string;
      error?: unknown;
    }> => {
      const envUpdates = buildVoiceEnvUpdates(sourceDraft);
      let workingDraft = sourceDraft;
      const savedKeys: string[] = [];

      for (const update of envUpdates) {
        if (!isScopeActive(startGen)) {
          return { ok: false, draftAfter: workingDraft, savedKeys };
        }
        try {
          envWriteEpochRef.current += 1;
          await setEnv.mutateAsync(update);
        } catch (error) {
          return { ok: false, draftAfter: workingDraft, savedKeys, failedKey: update.key, error };
        }
        savedKeys.push(update.key);
        workingDraft = stripSavedEnvKeyFromDraft(workingDraft, update.key);
        if (isScopeActive(startGen)) {
          draftRef.current = workingDraft;
          setDraft((prev) => (prev ? stripSavedEnvKeyFromDraft(prev, update.key) : prev));
          hideRevealedEnvKey(update.key);
        }
        void qc.invalidateQueries({ queryKey: ["env", profile] });
        void qc.invalidateQueries({ queryKey: ["audio-voice-live-status", profile] });
        if (!isScopeActive(startGen)) {
          return { ok: false, draftAfter: workingDraft, savedKeys };
        }
      }

      return { ok: true, draftAfter: workingDraft, savedKeys };
    },
    [draftRef, hideRevealedEnvKey, isScopeActive, profile, qc, setDraft, setEnv],
  );

  // P1-2: write .env credentials FIRST, then sparse PUT /api/config via usePatchConfig.
  const saveDraft = useCallback(
    async (options?: { silentSuccess?: boolean; startGen?: number }): Promise<boolean> => {
      const currentDraft = draftRef.current ?? activeDraft;
      if (!config || !currentDraft) return false;
      if (clearingKeyRef.current !== null || deleteEnv.isPending || savingRef.current) return false;
      const startGen = options?.startGen ?? getProfileSwitchGeneration();
      if (!isScopeActive(startGen)) return false;
      savingRef.current = true;
      setFeedback(null);
      try {
        const envResult = await persistEnvUpdates(currentDraft, startGen);
        if (!envResult.ok) {
          if (envResult.error && isScopeActive(startGen)) {
            const detail = voiceErrorMessage(envResult.error, "写入凭据失败");
            const prefix =
              envResult.savedKeys.length > 0
                ? `已保存 ${envResult.savedKeys.join("、")}，但保存 ${envResult.failedKey ?? "凭据"} 失败（配置尚未更改）`
                : "保存凭据失败（配置尚未更改）";
            setFeedback({ tone: "error", message: `${prefix}：${detail}` });
          }
          return false;
        }
        if (!isScopeActive(startGen)) return false;

        const shouldPromoteDoubaoLive =
          kernelCapabilities.supportsDoubaoLive &&
          kernelCapabilities.liveStatusState !== "error" &&
          envResult.draftAfter.liveProvider === undefined &&
          envResult.savedKeys.some(isDoubaoEnvKey);
        const draftForPatch: VoiceSettingsDraft = shouldPromoteDoubaoLive
          ? { ...envResult.draftAfter, liveProvider: DOUBAO_LIVE_PROVIDER_ID }
          : envResult.draftAfter;

        try {
          const sparsePatch = buildVoiceSavePatch(config, draftForPatch, {
            supportsDoubaoLive: kernelCapabilities.supportsDoubaoLive,
          });
          await patchConfig.mutateAsync(sparsePatch);
        } catch (error) {
          if (isScopeActive(startGen)) {
            const detail = voiceErrorMessage(error, "保存语音配置失败");
            const message =
              envResult.savedKeys.length > 0
                ? `凭据（${envResult.savedKeys.join("、")}）已写入当前档案，但保存语音配置失败：${detail}`
                : detail;
            setFeedback({ tone: "error", message });
          }
          return false;
        }

        const nextSavedDraft: VoiceSettingsDraft = {
          ...draftForPatch,
          sttApiKey: "",
          ttsApiKey: "",
          liveApiKey: "",
          doubaoApiKey: "",
          doubaoAppId: "",
          doubaoAccessToken: "",
        };
        baselineRef.current = nextSavedDraft;
        void qc.invalidateQueries({ queryKey: ["audio-voice-live-status", profile] });
        if (isScopeActive(startGen)) {
          draftRef.current = nextSavedDraft;
          setDraft(nextSavedDraft);
          clearRevealedEnvValues();
          if (!options?.silentSuccess) {
            setFeedback({ tone: "ok", message: "语音设置已保存。" });
          }
        }
        return true;
      } finally {
        savingRef.current = false;
      }
    },
    [
      activeDraft,
      baselineRef,
      clearRevealedEnvValues,
      config,
      deleteEnv.isPending,
      draftRef,
      isScopeActive,
      kernelCapabilities.supportsDoubaoLive,
      patchConfig,
      persistEnvUpdates,
      profile,
      qc,
      setDraft,
      setFeedback,
    ],
  );

  // P1-5: Contract §3/§4 — Doubao probe and audition accept override params without persisting config.yaml.
  // Only persist unsaved .env credentials if the user typed them before testing.
  const savePendingEnvUpdatesOnly = useCallback(
    async (startGen: number): Promise<boolean> => {
      const currentDraft = draftRef.current ?? activeDraft;
      if (!currentDraft) return false;
      if (buildVoiceEnvUpdates(currentDraft).length === 0) return true;
      if (clearingKeyRef.current !== null || deleteEnv.isPending || savingRef.current) return false;
      if (!isScopeActive(startGen)) return false;
      savingRef.current = true;
      try {
        const envResult = await persistEnvUpdates(currentDraft, startGen);
        if (!envResult.ok) {
          if (envResult.error && isScopeActive(startGen)) {
            const detail = voiceErrorMessage(envResult.error, "写入凭据失败");
            setFeedback({ tone: "error", message: `保存凭据失败（未修改配置）：${detail}` });
          }
          return false;
        }
        return isScopeActive(startGen);
      } finally {
        savingRef.current = false;
      }
    },
    [activeDraft, deleteEnv.isPending, draftRef, isScopeActive, persistEnvUpdates, setFeedback],
  );

  // P1-7: synchronous ref lock prevents duplicate /api/env/reveal calls on rapid double-click.
  const revealEnvKey = useCallback(
    async (envKey: string) => {
      if (clearingKeyRef.current !== null || deleteEnv.isPending || revealingKeyRef.current !== null) return;
      const startGen = getProfileSwitchGeneration();
      if (!isScopeActive(startGen)) return;
      revealingKeyRef.current = envKey;
      setRevealingEnvKey(envKey);
      try {
        const res = await revealEnv.mutateAsync(envKey);
        if (!isScopeActive(startGen)) return;
        if (res.value) {
          setRevealedEnvValues((prev) => ({ ...prev, [envKey]: res.value }));
        }
      } catch (error) {
        if (isScopeActive(startGen)) {
          setFeedback({ tone: "error", message: voiceErrorMessage(error, "读取已保存凭据失败") });
        }
      } finally {
        if (revealingKeyRef.current === envKey) revealingKeyRef.current = null;
        if (isScopeActive(startGen)) setRevealingEnvKey(null);
      }
    },
    [deleteEnv.isPending, isScopeActive, revealEnv, setFeedback],
  );

  const clearEnvKey = useCallback(
    async (_kind: VoiceConfigKind, envKey: string) => {
      if (
        clearingKeyRef.current !== null ||
        deleteEnv.isPending ||
        savingRef.current ||
        patchConfig.isPending ||
        setEnv.isPending ||
        probingRef.current ||
        auditioningRef.current ||
        sttTestingRef.current ||
        ttsTestingRef.current
      ) {
        return;
      }
      const startGen = getProfileSwitchGeneration();
      const targetProfile = profile;
      if (!isScopeActive(startGen)) return;

      clearingKeyRef.current = envKey;
      try {
        const isDoubao = isDoubaoEnvKey(envKey);
        const dependents = isDoubao
          ? ["豆包实时语音通话", "豆包语音识别", "豆包回复朗读"]
          : SHARED_KEY_DEPENDENTS[envKey];
        const sharedNote = dependents ? `该凭据同时供 ${dependents.join("、")} 使用。` : "";
        const fallbackNote =
          envKey === "VOICE_TOOLS_OPENAI_KEY"
            ? "仅清除此专用密钥；如果当前档案已配置通用 OpenAI 密钥，语音服务仍可能继续使用。"
            : envKey === "XAI_API_KEY"
              ? "仅清除此密钥；如果当前档案已登录 xAI 账号，服务仍可能继续使用。"
              : envKey === "GEMINI_API_KEY"
                ? "仅清除此密钥；如果当前档案已配置通用 Google 密钥，服务仍可能继续使用。"
                : "清除后，依赖此凭据的语音服务将停止生效。";
        const ok = await confirm({
          title: "清除语音 API Key",
          body: `将从档案「${targetProfile}」移除该语音凭据。${sharedNote}${fallbackNote}此操作不可撤销。`,
          confirmLabel: "确认清除",
          cancelLabel: "取消",
          danger: true,
        });
        if (!ok || !isScopeActive(startGen)) return;

        const clearEpoch = ++envWriteEpochRef.current;
        const beforeUpdatedAt = qc.getQueryState(["env", targetProfile])?.dataUpdatedAt ?? 0;
        setClearingEnvKey(envKey);
        setFeedback(null);

        let alreadyAbsent404 = false;
        try {
          await deleteEnv.mutateAsync(envKey);
        } catch (error) {
          // P1-4: DELETE /api/env returning HTTP 404 means the key was already absent — treat idempotently.
          if (extractHttpStatus(error) === 404) {
            alreadyAbsent404 = true;
          } else {
            throw error;
          }
        }

        const isLatestWrite = envWriteEpochRef.current === clearEpoch;
        let serverStillConfigured = false;
        if (isLatestWrite) {
          const afterUpdatedAt = qc.getQueryState(["env", targetProfile])?.dataUpdatedAt ?? 0;
          if (alreadyAbsent404 || afterUpdatedAt <= beforeUpdatedAt) {
            qc.setQueryData<Record<string, EnvVarInfo>>(["env", targetProfile], (prev) => {
              if (!prev || !(envKey in prev)) return prev;
              return {
                ...prev,
                [envKey]: { ...prev[envKey], is_set: false, redacted_value: "" },
              };
            });
          } else {
            const fresh = qc.getQueryData<Record<string, EnvVarInfo>>(["env", targetProfile]);
            serverStillConfigured = Boolean(fresh?.[envKey]?.is_set);
          }
          if (envKey === "ELEVENLABS_API_KEY") {
            void qc.invalidateQueries({ queryKey: ["audio-elevenlabs-voices", targetProfile] });
          }
          void qc.invalidateQueries({ queryKey: ["audio-voice-live-status", targetProfile] });
        }
        if (!isScopeActive(startGen) || !isLatestWrite) return;

        hideRevealedEnvKey(envKey);
        if (isDoubao) onResetProbe();
        setDraft((prev) => (prev ? stripSavedEnvKeyFromDraft(prev, envKey) : prev));
        setFeedback(
          alreadyAbsent404
            ? { tone: "info", message: "该语音凭据已不存在，状态已刷新。" }
            : serverStillConfigured
              ? { tone: "info", message: "已刷新密钥状态，当前档案仍有可用密钥配置。" }
              : { tone: "ok", message: "已清除当前档案的语音 API Key。" },
        );
      } catch (error) {
        if (isScopeActive(startGen)) {
          setFeedback({ tone: "error", message: voiceErrorMessage(error, `清除密钥 ${envKey} 失败`) });
        }
      } finally {
        if (clearingKeyRef.current === envKey) clearingKeyRef.current = null;
        if (isScopeActive(startGen)) setClearingEnvKey(null);
      }
    },
    [
      confirm,
      deleteEnv,
      hideRevealedEnvKey,
      isScopeActive,
      onResetProbe,
      patchConfig.isPending,
      probingRef,
      profile,
      qc,
      setDraft,
      setEnv.isPending,
      setFeedback,
    ],
  );

  // P1-5 & Contract §4: Live audition uses provider:"doubao-live" override without silently saving config.yaml.
  const auditionDoubaoVoice = useCallback(async () => {
    const currentDraft = draftRef.current ?? activeDraft;
    if (
      !currentDraft ||
      clearingKeyRef.current !== null ||
      deleteEnv.isPending ||
      auditioningRef.current ||
      ttsTestingRef.current ||
      sttTestingRef.current
    ) {
      return;
    }
    if (!kernelCapabilities.supportsDoubaoLive) {
      setFeedback({ tone: "info", message: DOUBAO_KERNEL_UPGRADE_NOTICE });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    auditioningRef.current = true;
    setDoubaoAuditioning(true);
    setFeedback(null);
    stopActiveAudio();
    const playSeq = mediaPlaySeqRef.current;

    try {
      const envOk = await savePendingEnvUpdatesOnly(startGen);
      if (!envOk || !isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) return;
      const latestDraft = draftRef.current ?? currentDraft;
      const speaker = latestDraft.doubaoLiveSpeaker || DOUBAO_LIVE_DEFAULT_SPEAKER;
      const resourceId = latestDraft.doubaoLiveResourceId || DOUBAO_LIVE_DEFAULT_RESOURCE_ID;
      const speakerName = doubaoLiveSpeakerShortLabel(speaker);
      const result = await speakText(
        `你好，我是 ${speakerName}，豆包实时语音通道已经准备好了。`,
        profile,
        {
          provider: DOUBAO_LIVE_PROVIDER_ID,
          speaker,
          resourceId,
        },
      );
      if (!isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) return;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
      const audio = new Audio(result.data_url);
      audioRef.current = audio;
      await audio.play();
      if (!isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) {
        audio.pause();
        audio.src = "";
        if (audioRef.current === audio) audioRef.current = null;
        return;
      }
      setFeedback({ tone: "ok", message: `正在试听实时通话音色「${speakerName}」…` });
    } catch (error) {
      if (!isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) return;
      if (isUnsupportedAudioEndpointError(error)) {
        setFeedback({ tone: "info", message: DOUBAO_KERNEL_UPGRADE_NOTICE });
      } else {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "音色试听失败") });
      }
    } finally {
      auditioningRef.current = false;
      if (isScopeActive(startGen)) setDoubaoAuditioning(false);
    }
  }, [
    activeDraft,
    deleteEnv.isPending,
    draftRef,
    isScopeActive,
    kernelCapabilities.supportsDoubaoLive,
    profile,
    savePendingEnvUpdatesOnly,
    setFeedback,
    stopActiveAudio,
  ]);

  const testStt = useCallback(async () => {
    const currentDraft = draftRef.current ?? activeDraft;
    if (
      !currentDraft ||
      clearingKeyRef.current !== null ||
      deleteEnv.isPending ||
      sttTestingRef.current ||
      auditioningRef.current ||
      ttsTestingRef.current
    ) {
      return;
    }
    const startGen = getProfileSwitchGeneration();
    sttTestingRef.current = true;
    setSttTesting(true);
    stopActiveAudio();
    const startedAt = Date.now();
    try {
      if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen)) return;
      }
      const testSeconds = Math.min(5, Math.max(1, Math.trunc(currentDraft.maxRecordingSeconds || 5)));
      setFeedback({ tone: "info", message: `请开始说话，试录将在 ${testSeconds} 秒后自动停止并识别。` });
      const recorder = micRecorderRef.current;
      sttRecordingRef.current = true;
      await recorder.start();
      if (!isScopeActive(startGen)) {
        sttRecordingRef.current = false;
        recorder.cancel();
        return;
      }
      await new Promise<void>((resolve) => {
        sttTimerResolveRef.current = resolve;
        sttTimerRef.current = window.setTimeout(() => {
          sttTimerRef.current = null;
          sttTimerResolveRef.current = null;
          resolve();
        }, testSeconds * 1000);
      });
      if (!isScopeActive(startGen)) {
        cancelActiveStt();
        return;
      }
      const recording = await recorder.stop();
      sttRecordingRef.current = false;
      if (!isScopeActive(startGen)) return;
      if (!recording?.audio) throw new Error("没有录到声音，请再试一次。");
      const result = await transcribeAudioBlob(recording.audio, profile);
      if (!isScopeActive(startGen)) return;
      const elapsedMs = Math.max(1, Date.now() - startedAt);
      const summary = result.transcript
        ? `识别成功：${result.transcript}`
        : "识别完成，但没有识别出文字。请说得清楚一些，或换一个服务商试试。";
      setSttTestHint(result.transcript ? `上次识别通过（耗时 ${elapsedMs} ms）` : null);
      setFeedback({ tone: "ok", message: summary });
    } catch (error) {
      cancelActiveStt();
      if (isScopeActive(startGen)) {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "语音识别测试失败") });
      }
    } finally {
      sttTestingRef.current = false;
      if (sttRecordingRef.current) cancelActiveStt();
      if (isScopeActive(startGen)) setSttTesting(false);
    }
  }, [
    activeDraft,
    cancelActiveStt,
    deleteEnv.isPending,
    draftRef,
    isDraftDirty,
    isScopeActive,
    profile,
    saveDraft,
    setFeedback,
    stopActiveAudio,
  ]);

  // P1-5 & Contract §4: Doubao TTS audition sends override params without writing config.yaml;
  // legacy non-Doubao TTS providers still persist config before speaking so Core selects them.
  const testTts = useCallback(async () => {
    const currentDraft = draftRef.current ?? activeDraft;
    if (
      !currentDraft ||
      clearingKeyRef.current !== null ||
      deleteEnv.isPending ||
      ttsTestingRef.current ||
      auditioningRef.current ||
      sttTestingRef.current
    ) {
      return;
    }
    const text = ttsSampleText.trim();
    if (!text) {
      setFeedback({ tone: "error", message: "请先填写试听文本。" });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    ttsTestingRef.current = true;
    setTtsTesting(true);
    setFeedback(null);
    stopActiveAudio();
    const playSeq = mediaPlaySeqRef.current;
    const startedAt = Date.now();
    try {
      const isDoubaoTts = currentDraft.ttsProvider === DOUBAO_PROVIDER_ID;
      if (isDoubaoTts) {
        const envOk = await savePendingEnvUpdatesOnly(startGen);
        if (!envOk || !isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) return;
      } else if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) return;
      }
      const latestDraft = draftRef.current ?? currentDraft;
      const speakOpts = isDoubaoTts
        ? {
            provider: DOUBAO_PROVIDER_ID,
            speaker: latestDraft.doubaoTtsSpeaker || DOUBAO_TTS_DEFAULT_SPEAKER,
            resourceId: latestDraft.doubaoTtsResourceId || DOUBAO_TTS_DEFAULT_RESOURCE_ID,
          }
        : undefined;
      const result = await speakText(text, profile, speakOpts);
      if (!isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) return;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
      const audio = new Audio(result.data_url);
      audioRef.current = audio;
      await audio.play();
      if (!isScopeActive(startGen) || mediaPlaySeqRef.current !== playSeq) {
        audio.pause();
        audio.src = "";
        if (audioRef.current === audio) audioRef.current = null;
        return;
      }
      const latencyMs = Math.max(1, Date.now() - startedAt);
      setTtsTestHint(`首句合成耗时 ${latencyMs} ms`);
      setFeedback({ tone: "ok", message: "正在播放试听…" });
    } catch (error) {
      if (isScopeActive(startGen) && mediaPlaySeqRef.current === playSeq) {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "朗读测试失败") });
      }
    } finally {
      ttsTestingRef.current = false;
      if (isScopeActive(startGen)) setTtsTesting(false);
    }
  }, [
    activeDraft,
    deleteEnv.isPending,
    draftRef,
    isDraftDirty,
    isScopeActive,
    profile,
    saveDraft,
    savePendingEnvUpdatesOnly,
    setFeedback,
    stopActiveAudio,
    ttsSampleText,
  ]);

  return {
    saving: patchConfig.isPending || setEnv.isPending || deleteEnv.isPending,
    isClearingKey: clearingKeyRef.current !== null || deleteEnv.isPending,
    clearingEnvKey,
    clearingKeyRef,
    deletePending: deleteEnv.isPending,
    sttTesting,
    ttsTesting,
    doubaoAuditioning,
    revealedEnvValues,
    revealingEnvKey,
    sttTestHint,
    ttsTestHint,
    saveDraft,
    savePendingEnvUpdatesOnly,
    revealEnvKey,
    hideRevealedEnvKey,
    clearRevealedEnvValues,
    clearEnvKey,
    auditionDoubaoVoice,
    testStt,
    testTts,
  };
}
