import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { useStore } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import type { EnvVarInfo } from "@hermes/protocol";
import { useConfig, useConfigSchema, useSaveConfig } from "@/hooks/use-config";
import { useDeleteEnv, useEnvVars, useRevealEnv, useSetEnv } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useMicRecorder } from "@/hooks/use-mic-recorder";
import { useVoiceProbe } from "@/hooks/use-voice-probe";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  useProfileSwitchGeneration,
} from "@/lib/session-profile";
import { useConfirm } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import {
  DOUBAO_KERNEL_UPGRADE_NOTICE,
  getElevenLabsVoices,
  isUnsupportedAudioEndpointError,
  speakText,
  transcribeAudioBlob,
  voiceErrorMessage,
} from "@/lib/voice";
import { getVoiceLiveStatus } from "@/lib/voice-live-protocol";
import {
  DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_PROVIDER_ID,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  buildVoiceEnvUpdates,
  buildVoiceSaveConfig,
  detectVoiceKernelCapabilities,
  doubaoLiveSpeakerShortLabel,
  getVoiceConfigValue,
  normalizeLiveProviderId,
  resolveDraftAutoTtsMode,
  sanitizeSecretInput,
  voiceLiveProviderOptions,
  voiceProviderEnvKey,
  voiceProviderShortLabel,
  voiceSectionProviderOptions,
  voiceSettingsDraftFromConfig,
  type VoiceConfigKind,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { MediaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { SHARED_KEY_DEPENDENTS } from "@/components/settings/toolset-shared";
import { SectionShell } from "./section-shell";
import { VoiceSettingsView, type VoiceFeedback } from "./voice-view";

export { VoiceSettingsView } from "./voice-view";

function isVoiceDraftDirty(draft: VoiceSettingsDraft, baseline: VoiceSettingsDraft): boolean {
  if (
    sanitizeSecretInput(draft.sttApiKey) !== "" ||
    sanitizeSecretInput(draft.ttsApiKey) !== "" ||
    sanitizeSecretInput(draft.liveApiKey) !== "" ||
    sanitizeSecretInput(draft.doubaoAppId) !== "" ||
    sanitizeSecretInput(draft.doubaoAccessToken) !== ""
  ) {
    return true;
  }
  if (
    draft.sttProvider !== baseline.sttProvider ||
    draft.ttsProvider !== baseline.ttsProvider ||
    draft.liveProvider !== baseline.liveProvider ||
    draft.sttEnabled !== baseline.sttEnabled ||
    draft.sttStreaming !== baseline.sttStreaming ||
    draft.sttLanguage !== baseline.sttLanguage ||
    draft.autoTts !== baseline.autoTts ||
    resolveDraftAutoTtsMode(draft) !== resolveDraftAutoTtsMode(baseline) ||
    draft.maxRecordingSeconds !== baseline.maxRecordingSeconds ||
    draft.ttsSpeed !== baseline.ttsSpeed ||
    draft.doubaoLiveResourceId !== baseline.doubaoLiveResourceId ||
    draft.doubaoLiveSpeaker !== baseline.doubaoLiveSpeaker ||
    draft.doubaoLiveModel !== baseline.doubaoLiveModel ||
    draft.doubaoLiveInstructions !== baseline.doubaoLiveInstructions ||
    draft.doubaoSttResourceId !== baseline.doubaoSttResourceId ||
    draft.doubaoTtsResourceId !== baseline.doubaoTtsResourceId ||
    draft.doubaoTtsSpeaker !== baseline.doubaoTtsSpeaker ||
    draft.doubaoUnifiedCredentials !== baseline.doubaoUnifiedCredentials ||
    draft.liveBargeIn !== baseline.liveBargeIn ||
    draft.liveGreeting !== baseline.liveGreeting ||
    draft.liveConciseReply !== baseline.liveConciseReply
  ) {
    return true;
  }
  const draftKeys = Object.keys(draft.values);
  const baseKeys = Object.keys(baseline.values);
  if (draftKeys.length !== baseKeys.length) return true;
  return draftKeys.some((key) => draft.values[key] !== baseline.values[key]);
}

function VoiceRouteWithRouter({ profile }: { profile: string }) {
  const navigate = useNavigate();
  const handleNavigateToChat = useCallback(() => {
    navigate("/");
  }, [navigate]);
  return <VoiceRouteInner key={profile} profile={profile} onNavigateToChat={handleNavigateToChat} />;
}

export function VoiceRoute() {
  const profile = useActiveProfileName();
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <VoiceRouteWithRouter profile={profile} />;
  }
  return <VoiceRouteInner key={profile} profile={profile} />;
}

function VoiceRouteInner({
  profile,
  onNavigateToChat,
}: {
  profile: string;
  onNavigateToChat?: () => void;
}) {
  const qc = useQueryClient();
  const store = useStore();
  const { confirm } = useConfirm();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const {
    data: config,
    isLoading: configLoading,
    isError: configIsError,
    error: configError,
    refetch: refetchConfig,
  } = useConfig(true, profile);
  const {
    data: schema,
    isLoading: schemaLoading,
    isError: schemaIsError,
    error: schemaError,
    refetch: refetchSchema,
  } = useConfigSchema();
  const { data: envVars } = useEnvVars(profile);
  const { data: voiceLiveStatus } = useQuery({
    queryKey: ["audio-voice-live-status", profile],
    queryFn: () => getVoiceLiveStatus(profile),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const saveConfig = useSaveConfig(profile);
  const setEnv = useSetEnv(profile);
  const deleteEnv = useDeleteEnv(profile);
  const revealEnv = useRevealEnv(profile);
  const { handle: micRecorder } = useMicRecorder();
  const micRecorderRef = useRef(micRecorder);
  micRecorderRef.current = micRecorder;

  const initialDraft = config ? voiceSettingsDraftFromConfig(config) : null;
  const [draft, setDraft] = useState<VoiceSettingsDraft | null>(() => initialDraft);
  const baselineRef = useRef<VoiceSettingsDraft | null>(initialDraft);
  const draftRef = useRef<VoiceSettingsDraft | null>(draft);
  draftRef.current = draft;

  const [feedback, setFeedback] = useState<VoiceFeedback | null>(null);
  const [sttTestHint, setSttTestHint] = useState<string | null>(null);
  const [ttsTestHint, setTtsTestHint] = useState<string | null>(null);
  const [doubaoExpanded, setDoubaoExpanded] = useState(false);
  const [doubaoAuditioning, setDoubaoAuditioning] = useState(false);
  const [revealedEnvValues, setRevealedEnvValues] = useState<Record<string, string>>({});
  const [revealingEnvKey, setRevealingEnvKey] = useState<string | null>(null);
  const [clearingEnvKey, setClearingEnvKey] = useState<string | null>(null);
  const clearingKeyRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const envWriteEpochRef = useRef(0);
  const [sttTesting, setSttTesting] = useState(false);
  const [ttsTesting, setTtsTesting] = useState(false);
  const sttTestingRef = useRef(false);
  const ttsTestingRef = useRef(false);
  const [ttsSampleText, setTtsSampleText] = useState(
    "你好，我是 Hermes。听到这段话，说明流式语音朗读已经准备好了。",
  );

  const switchGen = useProfileSwitchGeneration();
  const mountSwitchGenRef = useRef(switchGen);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mountedRef = useRef(true);
  const sttTimerRef = useRef<number | null>(null);
  const sttTimerResolveRef = useRef<(() => void) | null>(null);
  const sttRecordingRef = useRef(false);

  const isScopeActive = useCallback(
    (startGen: number) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );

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
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
  }, [cancelActiveStt]);

  useLayoutEffect(() => {
    if (switchGen !== mountSwitchGenRef.current) {
      cancelActiveMedia();
    }
  }, [cancelActiveMedia, switchGen]);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelActiveMedia();
    };
  }, [cancelActiveMedia]);

  useEffect(() => {
    if (!config) return;
    const nextFromConfig = voiceSettingsDraftFromConfig(config);
    const prevBaseline = baselineRef.current;
    const prevDraft = draftRef.current;
    const dirty = Boolean(prevBaseline && prevDraft && isVoiceDraftDirty(prevDraft, prevBaseline));
    baselineRef.current = nextFromConfig;
    if (!dirty) {
      setDraft(nextFromConfig);
    }
  }, [config]);

  const activeDraft = draft ?? (config ? voiceSettingsDraftFromConfig(config) : null);

  const elevenLabsVoices = useQuery({
    queryKey: ["audio-elevenlabs-voices", profile, activeDraft?.ttsProvider],
    queryFn: () => getElevenLabsVoices(profile),
    enabled: activeDraft?.ttsProvider === "elevenlabs",
    retry: false,
  });

  const kernelCapabilities = useMemo(
    () => detectVoiceKernelCapabilities(schema, voiceLiveStatus),
    [schema, voiceLiveStatus],
  );
  const liveProviders = useMemo(
    () =>
      activeDraft && schema
        ? voiceLiveProviderOptions(schema, activeDraft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID, voiceLiveStatus)
        : [],
    [activeDraft, schema, voiceLiveStatus],
  );
  const sttProviders = useMemo(
    () =>
      activeDraft && schema
        ? voiceSectionProviderOptions("stt", schema, activeDraft.sttProvider, voiceLiveStatus)
        : [],
    [activeDraft, schema, voiceLiveStatus],
  );
  const ttsProviders = useMemo(
    () =>
      activeDraft && schema
        ? voiceSectionProviderOptions("tts", schema, activeDraft.ttsProvider, voiceLiveStatus)
        : [],
    [activeDraft, schema, voiceLiveStatus],
  );

  const isDraftDirty = Boolean(
    activeDraft && baselineRef.current && isVoiceDraftDirty(activeDraft, baselineRef.current),
  );

  const saveDraft = useCallback(
    async (options?: { silentSuccess?: boolean; startGen?: number }): Promise<boolean> => {
      if (!config || !activeDraft) return false;
      if (clearingKeyRef.current !== null || deleteEnv.isPending || savingRef.current) return false;
      const startGen = options?.startGen ?? getProfileSwitchGeneration();
      if (!isScopeActive(startGen)) return false;
      savingRef.current = true;
      setFeedback(null);
      try {
        await saveConfig.mutateAsync(buildVoiceSaveConfig(config, activeDraft));
        if (!isScopeActive(startGen)) return false;
        for (const update of buildVoiceEnvUpdates(activeDraft)) {
          if (!isScopeActive(startGen)) return false;
          envWriteEpochRef.current += 1;
          await setEnv.mutateAsync(update);
          if (!isScopeActive(startGen)) return false;
        }
        const nextSavedDraft: VoiceSettingsDraft = {
          ...activeDraft,
          sttApiKey: "",
          ttsApiKey: "",
          liveApiKey: "",
          doubaoAppId: "",
          doubaoAccessToken: "",
        };
        baselineRef.current = nextSavedDraft;
        void qc.invalidateQueries({ queryKey: ["audio-voice-live-status", profile] });
        if (isScopeActive(startGen)) {
          setDraft(nextSavedDraft);
          setRevealedEnvValues({});
          if (!options?.silentSuccess) {
            setFeedback({ tone: "ok", message: "语音设置已保存。" });
          }
        }
        return true;
      } catch (error) {
        if (isScopeActive(startGen)) {
          setFeedback({ tone: "error", message: voiceErrorMessage(error, "保存语音配置失败") });
        }
        return false;
      } finally {
        savingRef.current = false;
      }
    },
    [activeDraft, config, deleteEnv.isPending, isScopeActive, profile, qc, saveConfig, setEnv],
  );

  const ensureSavedBeforeProbe = useCallback(
    async (startGen: number) => {
      if (!isDraftDirty) return true;
      return saveDraft({ silentSuccess: true, startGen });
    },
    [isDraftDirty, saveDraft],
  );

  const { probing: probingLive, probeResult, runProbe } = useVoiceProbe({
    profile,
    isScopeActive,
    ensureSavedBeforeProbe,
    onProbeFinished: (result) => {
      if (result.ok) {
        setFeedback({
          tone: "ok",
          message:
            result.latencyMs !== null
              ? `实时语音连通正常，往返延迟 ${result.latencyMs} ms。`
              : "实时语音连通性校验通过。",
        });
      } else if (!result.supported) {
        setFeedback({
          tone: "info",
          message: result.message || DOUBAO_KERNEL_UPGRADE_NOTICE,
        });
      } else {
        setFeedback({
          tone: "error",
          message: result.message || "实时语音连通性测试失败。",
        });
      }
    },
  });

  const testLiveConnection = async () => {
    if (!activeDraft || clearingKeyRef.current !== null || deleteEnv.isPending) return;
    const liveId = normalizeLiveProviderId(activeDraft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
    const isDoubao = liveId === DOUBAO_LIVE_PROVIDER_ID;
    await runProbe({
      provider: isDoubao ? DOUBAO_PROVIDER_ID : liveId,
      capability: "live",
      resourceId: isDoubao ? activeDraft.doubaoLiveResourceId || DOUBAO_LIVE_DEFAULT_RESOURCE_ID : undefined,
      speaker: isDoubao ? activeDraft.doubaoLiveSpeaker || DOUBAO_LIVE_DEFAULT_SPEAKER : undefined,
    });
  };

  const revealEnvKey = async (envKey: string) => {
    if (clearingKeyRef.current !== null || deleteEnv.isPending || revealingEnvKey) return;
    const startGen = getProfileSwitchGeneration();
    if (!isScopeActive(startGen)) return;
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
      if (isScopeActive(startGen)) setRevealingEnvKey(null);
    }
  };

  const hideRevealedEnvKey = (envKey: string) => {
    setRevealedEnvValues((prev) => {
      if (!(envKey in prev)) return prev;
      const next = { ...prev };
      delete next[envKey];
      return next;
    });
  };

  const clearEnvKey = async (_kind: VoiceConfigKind, envKey: string) => {
    if (
      clearingKeyRef.current !== null ||
      deleteEnv.isPending ||
      savingRef.current ||
      saveConfig.isPending ||
      setEnv.isPending ||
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
      const isDoubaoEnv =
        envKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY ||
        envKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY;
      const dependents = isDoubaoEnv
        ? ["豆包实时语音通话", "豆包语音识别", "豆包回复朗读"]
        : SHARED_KEY_DEPENDENTS[envKey];
      const sharedNote = dependents ? `该凭据同时供 ${dependents.join("、")} 使用。` : "";
      const fallbackNote =
        envKey === "VOICE_TOOLS_OPENAI_KEY"
          ? "仅清除此专用密钥；如果当前档案已配置通用 OpenAI 密钥，语音服务仍可能继续使用。"
          : envKey === "XAI_API_KEY"
            ? "仅清除此密钥；如果当前档案已登录 xAI 账号，服务仍可能继续使用。"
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
      await deleteEnv.mutateAsync(envKey);

      const isLatestWrite = envWriteEpochRef.current === clearEpoch;
      let serverStillConfigured = false;
      if (isLatestWrite) {
        const afterUpdatedAt = qc.getQueryState(["env", targetProfile])?.dataUpdatedAt ?? 0;
        if (afterUpdatedAt <= beforeUpdatedAt) {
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
      setDraft((prev) => {
        if (!prev) return prev;
        const clearStt = voiceProviderEnvKey("stt", prev.sttProvider) === envKey;
        const clearTts = voiceProviderEnvKey("tts", prev.ttsProvider) === envKey;
        const clearLive = voiceProviderEnvKey("live", prev.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID) === envKey;
        const clearAppId = envKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY;
        const clearToken = envKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY;
        if (!clearStt && !clearTts && !clearLive && !clearAppId && !clearToken) return prev;
        return {
          ...prev,
          sttApiKey: clearStt ? "" : prev.sttApiKey,
          ttsApiKey: clearTts ? "" : prev.ttsApiKey,
          liveApiKey: clearLive ? "" : prev.liveApiKey,
          doubaoAppId: clearAppId ? "" : prev.doubaoAppId,
          doubaoAccessToken: clearToken ? "" : prev.doubaoAccessToken,
        };
      });
      setFeedback(
        serverStillConfigured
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
  };

  // Contract Section 4: Live audition sends provider:"doubao-live" + speaker + resource_id (returns WAV).
  const auditionDoubaoVoice = async () => {
    if (!activeDraft || clearingKeyRef.current !== null || deleteEnv.isPending) return;
    if (!kernelCapabilities.supportsDoubaoLive) {
      setFeedback({ tone: "info", message: DOUBAO_KERNEL_UPGRADE_NOTICE });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    setDoubaoAuditioning(true);
    setFeedback(null);
    try {
      if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen)) return;
      }
      audioRef.current?.pause();
      const speaker = activeDraft.doubaoLiveSpeaker || DOUBAO_LIVE_DEFAULT_SPEAKER;
      const resourceId = activeDraft.doubaoLiveResourceId || DOUBAO_LIVE_DEFAULT_RESOURCE_ID;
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
      if (!isScopeActive(startGen)) return;
      const audio = new Audio(result.data_url);
      audioRef.current = audio;
      await audio.play();
      if (!isScopeActive(startGen)) {
        audio.pause();
        audio.src = "";
        return;
      }
      setFeedback({ tone: "ok", message: `正在试听实时通话音色「${speakerName}」…` });
    } catch (error) {
      if (!isScopeActive(startGen)) return;
      if (isUnsupportedAudioEndpointError(error)) {
        setFeedback({ tone: "info", message: DOUBAO_KERNEL_UPGRADE_NOTICE });
      } else {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "音色试听失败") });
      }
    } finally {
      if (isScopeActive(startGen)) setDoubaoAuditioning(false);
    }
  };

  const testStt = async () => {
    if (!activeDraft || clearingKeyRef.current !== null || deleteEnv.isPending) return;
    const startGen = getProfileSwitchGeneration();
    sttTestingRef.current = true;
    setSttTesting(true);
    const startedAt = Date.now();
    try {
      if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen)) return;
      }
      const testSeconds = Math.min(5, Math.max(1, Math.trunc(activeDraft.maxRecordingSeconds || 5)));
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
  };

  // Contract Section 4: TTS audition passes provider:"doubao", speaker, resource_id when Doubao TTS is selected.
  const testTts = async () => {
    if (!activeDraft || clearingKeyRef.current !== null || deleteEnv.isPending) return;
    const text = ttsSampleText.trim();
    if (!text) {
      setFeedback({ tone: "error", message: "请先填写试听文本。" });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    ttsTestingRef.current = true;
    setTtsTesting(true);
    setFeedback(null);
    const startedAt = Date.now();
    try {
      if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen)) return;
      }
      audioRef.current?.pause();
      const speakOpts =
        activeDraft.ttsProvider === DOUBAO_PROVIDER_ID
          ? {
              provider: DOUBAO_PROVIDER_ID,
              speaker: activeDraft.doubaoTtsSpeaker || DOUBAO_TTS_DEFAULT_SPEAKER,
              resourceId: activeDraft.doubaoTtsResourceId || DOUBAO_TTS_DEFAULT_RESOURCE_ID,
            }
          : undefined;
      const result = await speakText(text, profile, speakOpts);
      if (!isScopeActive(startGen)) return;
      const audio = new Audio(result.data_url);
      audioRef.current = audio;
      await audio.play();
      if (!isScopeActive(startGen)) {
        audio.pause();
        audio.src = "";
        return;
      }
      const latencyMs = Math.max(1, Date.now() - startedAt);
      setTtsTestHint(`首句合成耗时 ${latencyMs} ms`);
      setFeedback({ tone: "ok", message: "正在播放试听…" });
    } catch (error) {
      if (isScopeActive(startGen)) {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "朗读测试失败") });
      }
    } finally {
      ttsTestingRef.current = false;
      if (isScopeActive(startGen)) setTtsTesting(false);
    }
  };

  if (configIsError || schemaIsError) {
    const message =
      (configError instanceof Error ? configError.message : null) ??
      (schemaError instanceof Error ? schemaError.message : null) ??
      "语音配置加载失败";
    return (
      <SectionShell title="语音" sub="配置实时通话、语音识别与回复朗读" tabs={<MediaHubTabs active="voice" />}>
        <Alert
          tone="danger"
          title="语音配置加载失败"
          actions={(
            <Button
              variant="outline"
              onClick={() => {
                if (configIsError) void refetchConfig();
                if (schemaIsError) void refetchSchema();
              }}
            >
              重试
            </Button>
          )}
        >
          <p>{message}</p>
        </Alert>
      </SectionShell>
    );
  }

  if (configLoading || schemaLoading || !config || !schema || !activeDraft) {
    return (
      <SectionShell title="语音" sub="配置实时通话、语音识别与回复朗读" tabs={<MediaHubTabs active="voice" />}>
        <LoadingState variant="page" label="正在加载语音配置…" />
      </SectionShell>
    );
  }

  const existingMode = getVoiceConfigValue(config, "voice.voice_chat_mode");
  const existingStt = getVoiceConfigValue(config, "stt.provider");
  const existingTts = getVoiceConfigValue(config, "tts.provider");
  const liveId =
    typeof existingMode === "string" && existingMode.trim()
      ? normalizeLiveProviderId(existingMode)
      : activeDraft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID;
  const sttId = typeof existingStt === "string" && existingStt.trim() ? existingStt : "local";
  const ttsId = typeof existingTts === "string" && existingTts.trim() ? existingTts : "edge";
  const sub =
    `实时通话：${voiceProviderShortLabel("live", liveId)} · ` +
    `语音识别：${voiceProviderShortLabel("stt", sttId)} · ` +
    `回复朗读：${voiceProviderShortLabel("tts", ttsId)}`;

  return (
    <SectionShell title="语音" sub={sub} tabs={<MediaHubTabs active="voice" />}>
      <VoiceSettingsView
        draft={activeDraft}
        schema={schema}
        envVars={envVars}
        liveProviders={liveProviders}
        sttProviders={sttProviders}
        ttsProviders={ttsProviders}
        kernelCapabilities={kernelCapabilities}
        elevenLabsVoices={elevenLabsVoices.data ?? null}
        saving={saveConfig.isPending || setEnv.isPending || deleteEnv.isPending}
        clearingEnvKey={clearingEnvKey}
        sttTesting={sttTesting}
        ttsTesting={ttsTesting}
        probingLive={probingLive}
        probeResult={probeResult}
        doubaoExpanded={doubaoExpanded}
        doubaoAuditioning={doubaoAuditioning}
        revealedEnvValues={revealedEnvValues}
        revealingEnvKey={revealingEnvKey}
        feedback={feedback}
        sttTestHint={sttTestHint}
        ttsTestHint={ttsTestHint}
        ttsSampleText={ttsSampleText}
        onDraftChange={(next) => {
          if (clearingKeyRef.current === null && !deleteEnv.isPending) setDraft(next);
        }}
        onDoubaoExpandedChange={setDoubaoExpanded}
        onSave={() => void saveDraft()}
        onClearEnvKey={(kind, envKey) => void clearEnvKey(kind, envKey)}
        onRevealEnvKey={(envKey) => void revealEnvKey(envKey)}
        onHideRevealedEnvKey={hideRevealedEnvKey}
        onTestLiveConnection={() => void testLiveConnection()}
        onAuditionDoubaoVoice={() => void auditionDoubaoVoice()}
        onNavigateToChat={onNavigateToChat}
        onPermissionCleared={() => setFeedback(null)}
        onTestStt={() => void testStt()}
        onTestTts={() => void testTts()}
        onTtsSampleTextChange={setTtsSampleText}
      />
    </SectionShell>
  );
}
