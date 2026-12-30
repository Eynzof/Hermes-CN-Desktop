import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import type { EnvVarInfo } from "@hermes/protocol";
import { useConfig, useConfigSchema, useSaveConfig } from "@/hooks/use-config";
import { useDeleteEnv, useEnvVars, useSetEnv } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useMicRecorder } from "@/hooks/use-mic-recorder";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  useProfileSwitchGeneration,
} from "@/lib/session-profile";
import { useConfirm } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import {
  getElevenLabsVoices,
  speakText,
  transcribeAudioBlob,
  voiceErrorMessage,
} from "@/lib/voice";
import {
  buildVoiceEnvUpdates,
  buildVoiceSaveConfig,
  getVoiceConfigValue,
  voiceProviderEnvKey,
  voiceProviderLabel,
  voiceProviderOptions,
  voiceSettingsDraftFromConfig,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { MediaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { SHARED_KEY_DEPENDENTS } from "@/components/settings/toolset-shared";
import { SectionShell } from "./section-shell";
import { VoiceSettingsView, type VoiceFeedback } from "./voice-view";

export { VoiceSettingsView } from "./voice-view";

function isVoiceDraftDirty(draft: VoiceSettingsDraft, baseline: VoiceSettingsDraft): boolean {
  if (draft.sttApiKey !== "" || draft.ttsApiKey !== "") return true;
  if (
    draft.sttProvider !== baseline.sttProvider ||
    draft.ttsProvider !== baseline.ttsProvider ||
    draft.sttEnabled !== baseline.sttEnabled ||
    draft.autoTts !== baseline.autoTts ||
    draft.maxRecordingSeconds !== baseline.maxRecordingSeconds
  ) {
    return true;
  }
  const draftKeys = Object.keys(draft.values);
  const baseKeys = Object.keys(baseline.values);
  if (draftKeys.length !== baseKeys.length) return true;
  return draftKeys.some((key) => draft.values[key] !== baseline.values[key]);
}

export function VoiceRoute() {
  const profile = useActiveProfileName();
  return <VoiceRouteInner key={profile} profile={profile} />;
}

function VoiceRouteInner({ profile }: { profile: string }) {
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
  const saveConfig = useSaveConfig(profile);
  const setEnv = useSetEnv(profile);
  const deleteEnv = useDeleteEnv(profile);
  const { handle: micRecorder } = useMicRecorder();
  const micRecorderRef = useRef(micRecorder);
  micRecorderRef.current = micRecorder;
  const initialDraft = config ? voiceSettingsDraftFromConfig(config) : null;
  const [draft, setDraft] = useState<VoiceSettingsDraft | null>(() => initialDraft);
  const baselineRef = useRef<VoiceSettingsDraft | null>(initialDraft);
  const draftRef = useRef<VoiceSettingsDraft | null>(draft);
  draftRef.current = draft;
  const [feedback, setFeedback] = useState<VoiceFeedback | null>(null);
  const [clearingEnvKey, setClearingEnvKey] = useState<string | null>(null);
  const clearingKeyRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const envWriteEpochRef = useRef(0);
  const [sttTesting, setSttTesting] = useState(false);
  const [ttsTesting, setTtsTesting] = useState(false);
  const sttTestingRef = useRef(false);
  const ttsTestingRef = useRef(false);
  const [ttsSampleText, setTtsSampleText] = useState("你好，我是 Hermes。听到这段话，说明语音朗读已经配置好了。");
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

  // Cancel active mic/audio immediately if a soft profile switch begins before key={profile} unmounts.
  useLayoutEffect(() => {
    if (switchGen !== mountSwitchGenRef.current) {
      cancelActiveMedia();
    }
  }, [cancelActiveMedia, switchGen]);

  // Only clean up media resources on true unmount / key={profile} switch — never on rerenders.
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

  const sttProviders = useMemo(
    () => activeDraft && schema ? voiceProviderOptions("stt", schema, activeDraft.sttProvider) : [],
    [activeDraft, schema],
  );
  const ttsProviders = useMemo(
    () => activeDraft && schema ? voiceProviderOptions("tts", schema, activeDraft.ttsProvider) : [],
    [activeDraft, schema],
  );

  const isDraftDirty = Boolean(
    activeDraft && baselineRef.current && isVoiceDraftDirty(activeDraft, baselineRef.current),
  );

  const saveDraft = async (options?: { silentSuccess?: boolean; startGen?: number }): Promise<boolean> => {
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
      const nextSavedDraft = { ...activeDraft, sttApiKey: "", ttsApiKey: "" };
      baselineRef.current = nextSavedDraft;
      if (isScopeActive(startGen)) {
        setDraft(nextSavedDraft);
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
  };

  const save = async () => {
    await saveDraft();
  };

  const clearEnvKey = async (_kind: "stt" | "tts", envKey: string) => {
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
      const dependents = SHARED_KEY_DEPENDENTS[envKey];
      const sharedNote = dependents ? `该密钥同时供 ${dependents.join("、")} 使用。` : "";
      const fallbackNote =
        envKey === "VOICE_TOOLS_OPENAI_KEY"
          ? "仅清除此专用密钥；如果当前档案已配置通用 OpenAI 密钥，语音服务仍可能继续使用。"
          : envKey === "XAI_API_KEY"
            ? "仅清除此密钥；如果当前档案已登录 xAI 账号，服务仍可能继续使用。"
            : "清除后，依赖此密钥的语音服务将停止生效。";
      const ok = await confirm({
        title: "清除语音 API Key",
        body: `将从档案「${targetProfile}」移除该语音密钥。${sharedNote}${fallbackNote}此操作不可撤销。`,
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
        // 优先信赖 useDeleteEnv.onSuccess 触发的服务端权威 refetch；仅在 refetch 未落盘时做兜底更新。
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
      }
      if (!isScopeActive(startGen) || !isLatestWrite) return;

      setDraft((prev) => {
        if (!prev) return prev;
        const clearStt = voiceProviderEnvKey("stt", prev.sttProvider) === envKey;
        const clearTts = voiceProviderEnvKey("tts", prev.ttsProvider) === envKey;
        if (!clearStt && !clearTts) return prev;
        return {
          ...prev,
          sttApiKey: clearStt ? "" : prev.sttApiKey,
          ttsApiKey: clearTts ? "" : prev.ttsApiKey,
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

  const testStt = async () => {
    if (!activeDraft || clearingKeyRef.current !== null || deleteEnv.isPending) return;
    const startGen = getProfileSwitchGeneration();
    sttTestingRef.current = true;
    setSttTesting(true);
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
      setFeedback({
        tone: "ok",
        message: result.transcript
          ? `识别成功：${result.transcript}`
          : "识别完成，但没有识别出文字。请说得清楚一些，或换一个服务商试试。",
      });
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

  const testTts = async () => {
    if (clearingKeyRef.current !== null || deleteEnv.isPending) return;
    const text = ttsSampleText.trim();
    if (!text) {
      setFeedback({ tone: "error", message: "请先填写试听文本。" });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    ttsTestingRef.current = true;
    setTtsTesting(true);
    setFeedback(null);
    try {
      if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen)) return;
      }
      audioRef.current?.pause();
      const result = await speakText(text, profile);
      if (!isScopeActive(startGen)) return;
      const audio = new Audio(result.data_url);
      audioRef.current = audio;
      await audio.play();
      if (!isScopeActive(startGen)) {
        audio.pause();
        audio.src = "";
        return;
      }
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
      <SectionShell title="语音" sub="配置语音识别与回复朗读" tabs={<MediaHubTabs active="voice" />}>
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
      <SectionShell title="语音" sub="配置语音识别与回复朗读" tabs={<MediaHubTabs active="voice" />}>
        <LoadingState variant="page" label="正在加载语音配置…" />
      </SectionShell>
    );
  }

  const existingStt = getVoiceConfigValue(config, "stt.provider");
  const existingTts = getVoiceConfigValue(config, "tts.provider");
  const sttId = typeof existingStt === "string" && existingStt.trim() ? existingStt : "local";
  const ttsId = typeof existingTts === "string" && existingTts.trim() ? existingTts : "edge";
  const sub = `语音识别：${voiceProviderLabel("stt", sttId)} · 回复朗读：${voiceProviderLabel("tts", ttsId)}`;

  return (
    <SectionShell title="语音" sub={sub} tabs={<MediaHubTabs active="voice" />}>
      <VoiceSettingsView
        draft={activeDraft}
        schema={schema}
        envVars={envVars}
        sttProviders={sttProviders}
        ttsProviders={ttsProviders}
        elevenLabsVoices={elevenLabsVoices.data ?? null}
        saving={saveConfig.isPending || setEnv.isPending || deleteEnv.isPending}
        clearingEnvKey={clearingEnvKey}
        sttTesting={sttTesting}
        ttsTesting={ttsTesting}
        feedback={feedback}
        ttsSampleText={ttsSampleText}
        onDraftChange={(next) => {
          if (clearingKeyRef.current === null && !deleteEnv.isPending) setDraft(next);
        }}
        onSave={() => void save()}
        onClearEnvKey={(kind, envKey) => void clearEnvKey(kind, envKey)}
        onPermissionCleared={() => setFeedback(null)}
        onTestStt={() => void testStt()}
        onTestTts={() => void testTts()}
        onTtsSampleTextChange={setTtsSampleText}
      />
    </SectionShell>
  );
}
