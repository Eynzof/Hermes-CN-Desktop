import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import { useConfig, useConfigSchema } from "@/hooks/use-config";
import { useEnvVars } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useVoiceActions } from "@/hooks/use-voice-actions";
import { useVoiceProbe } from "@/hooks/use-voice-probe";
import { isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { DOUBAO_KERNEL_UPGRADE_NOTICE, getElevenLabsVoices } from "@/lib/voice";
import { getVoiceLiveStatus } from "@/lib/voice-live-protocol";
import {
  AUTO_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_PROVIDER_ID,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  buildVoiceEnvUpdates,
  detectVoiceKernelCapabilities,
  getVoiceConfigValue,
  normalizeLiveProviderId,
  normalizeSttTtsProviderId,
  resolveAutoLiveTarget,
  resolveDraftAutoTtsMode,
  sanitizeSecretInput,
  voiceLiveProviderOptions,
  voiceProviderShortLabel,
  voiceSectionProviderOptions,
  voiceSettingsDraftFromConfig,
  type VoiceLiveStatusQueryState,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { MediaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { SectionShell } from "./section-shell";
import { VoiceSettingsView, type VoiceFeedback } from "./voice-view";

export { VoiceSettingsView } from "./voice-view";

function isVoiceDraftDirty(draft: VoiceSettingsDraft, baseline: VoiceSettingsDraft): boolean {
  if (
    sanitizeSecretInput(draft.sttApiKey) !== "" ||
    sanitizeSecretInput(draft.ttsApiKey) !== "" ||
    sanitizeSecretInput(draft.liveApiKey) !== "" ||
    sanitizeSecretInput(draft.doubaoApiKey) !== "" ||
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

export function VoiceRoute() {
  const profile = useActiveProfileName();
  return <VoiceRouteInner key={profile} profile={profile} />;
}

function VoiceRouteInner({
  profile,
}: {
  profile: string;
}) {
  const store = useStore();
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
  const {
    data: voiceLiveStatus,
    isPending: voiceLiveStatusPending,
    isError: voiceLiveStatusError,
    refetch: refetchVoiceLiveStatus,
  } = useQuery({
    queryKey: ["audio-voice-live-status", profile],
    queryFn: () => getVoiceLiveStatus(profile),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const liveStatusState: VoiceLiveStatusQueryState = voiceLiveStatusError
    ? "error"
    : voiceLiveStatusPending
      ? "loading"
      : "ready";

  const initialDraft = config ? voiceSettingsDraftFromConfig(config) : null;
  const [draft, setDraft] = useState<VoiceSettingsDraft | null>(() => initialDraft);
  const baselineRef = useRef<VoiceSettingsDraft | null>(initialDraft);
  const draftRef = useRef<VoiceSettingsDraft | null>(draft);
  draftRef.current = draft;

  const [feedback, setFeedback] = useState<VoiceFeedback | null>(null);
  const [doubaoExpanded, setDoubaoExpanded] = useState(false);
  const [ttsSampleText, setTtsSampleText] = useState(
    "你好，我是 Hermes。听到这段话，说明流式语音朗读已经准备好了。",
  );

  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isScopeActive = useCallback(
    (startGen: number) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );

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
    () => detectVoiceKernelCapabilities(schema, voiceLiveStatus, liveStatusState),
    [liveStatusState, schema, voiceLiveStatus],
  );
  const liveProviders = useMemo(
    () =>
      activeDraft && schema
        ? voiceLiveProviderOptions(
            schema,
            activeDraft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID,
            voiceLiveStatus,
            liveStatusState,
          )
        : [],
    [activeDraft, liveStatusState, schema, voiceLiveStatus],
  );
  const sttProviders = useMemo(
    () =>
      activeDraft && schema
        ? voiceSectionProviderOptions("stt", schema, activeDraft.sttProvider, voiceLiveStatus, liveStatusState)
        : [],
    [activeDraft, liveStatusState, schema, voiceLiveStatus],
  );
  const ttsProviders = useMemo(
    () =>
      activeDraft && schema
        ? voiceSectionProviderOptions("tts", schema, activeDraft.ttsProvider, voiceLiveStatus, liveStatusState)
        : [],
    [activeDraft, liveStatusState, schema, voiceLiveStatus],
  );

  const isDraftDirty = Boolean(
    activeDraft && baselineRef.current && isVoiceDraftDirty(activeDraft, baselineRef.current),
  );

  const sharedProbingRef = useRef(false);
  const resetProbeBridgeRef = useRef<() => void>(() => {});
  const handleResetProbe = useCallback(() => {
    resetProbeBridgeRef.current();
  }, []);

  const actions = useVoiceActions({
    profile,
    config,
    activeDraft,
    draftRef,
    baselineRef,
    isDraftDirty,
    kernelCapabilities,
    ttsSampleText,
    probingRef: sharedProbingRef,
    isScopeActive,
    setDraft,
    setFeedback,
    onResetProbe: handleResetProbe,
  });

  const ownProbeEnvRefreshRef = useRef(false);
  const ensureSavedBeforeProbe = useCallback(
    async (startGen: number) => {
      const currentDraft = draftRef.current ?? activeDraft;
      if (currentDraft && buildVoiceEnvUpdates(currentDraft).length > 0) {
        ownProbeEnvRefreshRef.current = true;
      }
      return actions.savePendingEnvUpdatesOnly(startGen);
    },
    [actions, activeDraft],
  );

  const { probing: probingLive, probeResult, runProbe, resetProbe } = useVoiceProbe({
    profile,
    isScopeActive,
    probingRef: sharedProbingRef,
    // P1-5: probe only saves unsaved .env credentials; never silently writes config.yaml.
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
  resetProbeBridgeRef.current = resetProbe;

  // P1-6 & R3: invalidate probe on external env removal/rotation (never self-cancelling
  // this probe's own pre-save env refresh while sharedProbingRef is active).
  const apiKeySet = Boolean(envVars?.[VOLCENGINE_VOICE_API_KEY_ENV_KEY]?.is_set);
  const apiKeyRedacted = envVars?.[VOLCENGINE_VOICE_API_KEY_ENV_KEY]?.redacted_value ?? "";
  const appIdSet = Boolean(envVars?.[VOLCENGINE_VOICE_APP_ID_ENV_KEY]?.is_set);
  const appIdRedacted = envVars?.[VOLCENGINE_VOICE_APP_ID_ENV_KEY]?.redacted_value ?? "";
  const tokenSet = Boolean(envVars?.[VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY]?.is_set);
  const tokenRedacted = envVars?.[VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY]?.redacted_value ?? "";
  const prevEnvSnapshotRef = useRef({
    apiKeySet,
    apiKeyRedacted,
    appIdSet,
    appIdRedacted,
    tokenSet,
    tokenRedacted,
  });
  useEffect(() => {
    const prev = prevEnvSnapshotRef.current;
    prevEnvSnapshotRef.current = {
      apiKeySet,
      apiKeyRedacted,
      appIdSet,
      appIdRedacted,
      tokenSet,
      tokenRedacted,
    };
    const externallyRemoved =
      (prev.apiKeySet && !apiKeySet) ||
      (prev.appIdSet && !appIdSet) ||
      (prev.tokenSet && !tokenSet);
    if (externallyRemoved) {
      ownProbeEnvRefreshRef.current = false;
      resetProbe();
      return;
    }
    const envChanged =
      prev.apiKeySet !== apiKeySet ||
      prev.apiKeyRedacted !== apiKeyRedacted ||
      prev.appIdSet !== appIdSet ||
      prev.tokenSet !== tokenSet ||
      prev.appIdRedacted !== appIdRedacted ||
      prev.tokenRedacted !== tokenRedacted;
    if (!envChanged) return;
    if (sharedProbingRef.current || ownProbeEnvRefreshRef.current) {
      if (!sharedProbingRef.current) ownProbeEnvRefreshRef.current = false;
      return;
    }
    resetProbe();
  }, [apiKeyRedacted, apiKeySet, appIdRedacted, appIdSet, resetProbe, tokenRedacted, tokenSet]);

  // P1-7: clear revealed plaintext secrets when drawer collapses or live provider switches away from Doubao.
  const handleDoubaoExpandedChange = useCallback(
    (expanded: boolean) => {
      setDoubaoExpanded(expanded);
      if (!expanded) {
        actions.clearRevealedEnvValues();
      }
    },
    [actions],
  );

  const handleDraftChange = useCallback(
    (next: VoiceSettingsDraft) => {
      if (actions.clearingKeyRef.current !== null || actions.deletePending) return;
      const prev = draftRef.current ?? activeDraft;
      const nextLive = next.liveProvider ? normalizeLiveProviderId(next.liveProvider) : undefined;
      if (nextLive && nextLive !== DOUBAO_LIVE_PROVIDER_ID) {
        actions.clearRevealedEnvValues();
      }
      // P1-6 & R3: user editing Doubao probe parameters immediately invalidates stale/in-flight probe.
      if (
        prev &&
        (normalizeLiveProviderId(prev.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID) !==
          normalizeLiveProviderId(next.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID) ||
          (prev.doubaoLiveResourceId ?? "") !== (next.doubaoLiveResourceId ?? "") ||
          (prev.doubaoLiveSpeaker ?? "") !== (next.doubaoLiveSpeaker ?? "") ||
          (prev.doubaoApiKey ?? "") !== (next.doubaoApiKey ?? "") ||
          (prev.doubaoAppId ?? "") !== (next.doubaoAppId ?? "") ||
          (prev.doubaoAccessToken ?? "") !== (next.doubaoAccessToken ?? ""))
      ) {
        resetProbe();
      }
      setDraft(next);
    },
    [actions, activeDraft, resetProbe],
  );

  // P1-6: POST /api/audio/probe only supports Doubao; ignore unsupported non-Doubao live providers.
  const testLiveConnection = useCallback(async () => {
    const currentDraft = draftRef.current ?? activeDraft;
    if (!currentDraft || actions.clearingKeyRef.current !== null || actions.deletePending) return;
    const liveId = normalizeLiveProviderId(currentDraft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
    if (liveId !== DOUBAO_LIVE_PROVIDER_ID) return;
    await runProbe({
      provider: DOUBAO_PROVIDER_ID,
      capability: "live",
      resourceId: currentDraft.doubaoLiveResourceId || DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
      speaker: currentDraft.doubaoLiveSpeaker || DOUBAO_LIVE_DEFAULT_SPEAKER,
    });
  }, [actions.clearingKeyRef, actions.deletePending, activeDraft, runProbe]);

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
  // P2-12: normalize "volcengine" aliases so the header subtitle displays "豆包语音".
  const sttId = normalizeSttTtsProviderId(typeof existingStt === "string" ? existingStt : undefined, "local");
  const ttsId = normalizeSttTtsProviderId(typeof existingTts === "string" ? existingTts : undefined, "edge");
  const liveSummaryLabel =
    liveId === AUTO_LIVE_PROVIDER_ID
      ? `自动选择（${voiceProviderShortLabel("live", resolveAutoLiveTarget(envVars, voiceLiveStatus))}）`
      : voiceProviderShortLabel("live", liveId);
  const sub =
    `实时通话：${liveSummaryLabel} · ` +
    `语音识别：${voiceProviderShortLabel("stt", sttId)} · ` +
    `回复朗读：${voiceProviderShortLabel("tts", ttsId)}`;

  return (
    <SectionShell title="语音" sub={sub} tabs={<MediaHubTabs active="voice" />}>
      <VoiceSettingsView
        draft={activeDraft}
        schema={schema}
        envVars={envVars}
        voiceLiveStatus={voiceLiveStatus}
        liveProviders={liveProviders}
        sttProviders={sttProviders}
        ttsProviders={ttsProviders}
        kernelCapabilities={kernelCapabilities}
        liveStatusError={voiceLiveStatusError}
        onRetryLiveStatus={() => void refetchVoiceLiveStatus()}
        elevenLabsVoices={elevenLabsVoices.data ?? null}
        saving={actions.saving}
        clearingEnvKey={actions.clearingEnvKey}
        sttTesting={actions.sttTesting}
        ttsTesting={actions.ttsTesting}
        probingLive={probingLive}
        probeResult={probeResult}
        doubaoExpanded={doubaoExpanded}
        doubaoAuditioning={actions.doubaoAuditioning}
        revealedEnvValues={actions.revealedEnvValues}
        revealingEnvKey={actions.revealingEnvKey}
        feedback={feedback}
        sttTestHint={actions.sttTestHint}
        ttsTestHint={actions.ttsTestHint}
        ttsSampleText={ttsSampleText}
        onDraftChange={handleDraftChange}
        onDoubaoExpandedChange={handleDoubaoExpandedChange}
        onSave={() => void actions.saveDraft()}
        onClearEnvKey={(kind, envKey) => void actions.clearEnvKey(kind, envKey)}
        onRevealEnvKey={(envKey) => void actions.revealEnvKey(envKey)}
        onHideRevealedEnvKey={actions.hideRevealedEnvKey}
        onTestLiveConnection={() => void testLiveConnection()}
        onAuditionDoubaoVoice={() => void actions.auditionDoubaoVoice()}
        onPermissionCleared={() => setFeedback(null)}
        onTestStt={() => void actions.testStt()}
        onTestTts={() => void actions.testTts()}
        onTtsSampleTextChange={setTtsSampleText}
      />
    </SectionShell>
  );
}
