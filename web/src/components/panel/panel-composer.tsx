import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type { ModelInfo } from "@hermes/protocol";
import { CtrlArrowRightIcon, CtrlCloseIcon, SysWarnIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { hasConfiguredModel } from "@/lib/onboarding-state";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { NewChatProfilePicker } from "@/components/panel/new-chat-profile-picker";
import { openPendingMemoryDialogAtom } from "@/stores/pending-memory";
import {
  isReservedSwarmSlashCommand,
  parseSlashExecution,
  UNSUPPORTED_SWARM_SLASH_NOTICE,
} from "@/lib/slash-catalog";
import {
  isCurrentProfileGeneration,
  isExplicitProfileRouting,
  newChatProfileAtom,
  useProfileSwitchGeneration,
} from "@/lib/session-profile";
import { subscribeUiStore, uiStoreGeneration } from "@/lib/ui-store";
import { runtime } from "@/lib/runtime";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useGateway } from "@/hooks/use-gateway";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import {
  fetchModelInfo,
  modelInfoQueryKey,
  useConfig,
  useModelInfo,
  useSaveConfig,
} from "@/hooks/use-config";
import { useModelOptions } from "@/hooks/use-model-options";
import type { ContextInspector } from "@/hooks/use-context-inventory";
import { useSkills } from "@/hooks/use-skills";
import { useSessions } from "@/hooks/use-sessions";
import { useCommandsCatalog } from "@/hooks/use-commands-catalog";
import { listWorkspaceFsEntries, useWorkspaceGitStatus } from "@/hooks/use-workspace-git-status";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { buildPickerDefaultUpdate } from "@/lib/provider-catalog";
import { planProviderWrite, putProviderEnv, readProviderEnv, writeProviderEnv } from "@/lib/provider-settings-write";
import { resolveModelContextWindow } from "@/lib/model-context";
import { useLastUsedModel, rememberLastUsedModel } from "@/lib/last-used-model";
import { isSubscriptionProviderSlug } from "@/lib/subscription-providers";
import { recordModelUsage } from "@/lib/model-usage-log";
import {
  composerDraftStorageKey,
  forgetComposerDraftByKey,
  readComposerDraftByKey,
  writeComposerDraftByKey,
} from "@/lib/composer-drafts";
import {
  readNewChatReasoningEffort,
  reasoningEffortFromConfig,
  rememberNewChatReasoningEffort,
  type ReasoningEffort,
} from "@/lib/reasoning-effort";
import { composerSubmitShortcutHint } from "@/lib/composer-submit-shortcut";
import { shouldPrewarmDraftSession } from "@/lib/draft-session-prewarm";
import {
  normalizeWorkspacePath,
  readWorkspacePath,
  rememberWorkspaceProject,
  subscribeWorkspaceChanges,
  writeWorkspacePath,
} from "@/lib/workspaces";
import {
  assignSessionToFolder,
  readSessionGroupingState,
} from "@/lib/session-folders";
import { composerPrefillAtom } from "@/stores/panel";
import { composerSubmitShortcutAtom } from "@/stores/ui";
import { GooseComposer } from "@/components/chat/goose-composer";
import { recordLastSubmittedPrompt } from "@/lib/retry-last-prompt";
import { recordComposerSendSnapshot } from "@/components/chat/send-transition";
import { afterFirstPaint } from "@/lib/first-paint";
import { preloadRoute } from "@/lib/route-preload";
import type {
  ComposerModelSelection,
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import s from "./panel-composer.module.css";

class UnconfiguredModelBlocked extends Error {
  constructor() {
    super("");
    this.name = "UnconfiguredModelBlocked";
  }
}

class ModelInfoUnavailableBlocked extends Error {
  constructor() {
    super("");
    this.name = "ModelInfoUnavailableBlocked";
  }
}

const MODEL_INFO_SEND_WAIT_TIMEOUT_MS = 10_000;
const MODEL_INFO_UNAVAILABLE_NOTICE = "暂时无法获取当前模型配置，请稍后重试发送。";

interface ResolvedPendingModelInfo {
  data?: ModelInfo;
  failed: boolean;
}

async function resolvePendingModelInfo(params: {
  queryClient: QueryClient | null;
  profile: string;
  refetch?: () => Promise<{ data?: ModelInfo; isError?: boolean; error?: unknown }>;
  forceRefetch?: boolean;
}): Promise<ResolvedPendingModelInfo> {
  const { queryClient, profile, refetch, forceRefetch = false } = params;
  const key = modelInfoQueryKey(profile);
  const runRefetch = () =>
    refetch!()
      .then((res) => ({ data: res?.data, failed: Boolean(res?.isError || res?.error) }))
      .catch(() => ({ data: undefined, failed: true }));
  const runEnsure = () =>
    queryClient!
      .ensureQueryData<ModelInfo>({
        queryKey: key,
        queryFn: ({ signal }) => fetchModelInfo(profile, signal),
        staleTime: 15_000,
      })
      .then((data) => ({ data, failed: false }))
      .catch(() => ({ data: undefined, failed: true }));

  let fetchPromise: Promise<ResolvedPendingModelInfo> | null = null;
  if (forceRefetch && typeof refetch === "function") {
    fetchPromise = runRefetch();
  } else if (forceRefetch && queryClient && runtime.isBackendReady()) {
    fetchPromise = queryClient
      .fetchQuery<ModelInfo>({ queryKey: key, queryFn: ({ signal }) => fetchModelInfo(profile, signal) })
      .then((data) => ({ data, failed: false }))
      .catch(() => ({ data: undefined, failed: true }));
  } else if (queryClient && runtime.isBackendReady() && queryClient.getQueryCache().find({ queryKey: key })) {
    fetchPromise = runEnsure();
  } else if (typeof refetch === "function") {
    fetchPromise = runRefetch();
  } else if (queryClient && runtime.isBackendReady()) {
    fetchPromise = runEnsure();
  }
  if (!fetchPromise) return { data: undefined, failed: false };
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<ResolvedPendingModelInfo>((resolve) => {
    timeoutId = setTimeout(() => resolve({ data: undefined, failed: true }), MODEL_INFO_SEND_WAIT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([fetchPromise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

export function PanelComposer() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    connect,
    getModelOptions,
    completePath,
    createSession,
    closeSession,
  } = useGateway();
  const createAndSendSession = useCreateAndSendSession();
  const activeProfile = useActiveProfileName();
  const profileSwitchGen = useProfileSwitchGeneration();
  const storeGen = useSyncExternalStore(subscribeUiStore, uiStoreGeneration, uiStoreGeneration);
  // 新对话发给哪个档案：默认当前档案；选了别的档案就直接在那个档案里新建，不切换、不重启内核。
  // 只在内置内核下提供（外接的 Hermes 未必认 profile 参数）。
  const profilesQuery = useProfiles();
  const profileNames = useMemo(
    () => (profilesQuery.data ?? []).map((profile) => profile.name).filter(Boolean),
    [profilesQuery.data],
  );
  const [pickedProfile, setPickedProfile] = useAtom(newChatProfileAtom);
  const canPickProfile = runtime.isManaged() && profileNames.length > 1;
  const chatProfile = canPickProfile && pickedProfile && profileNames.includes(pickedProfile)
    ? pickedProfile
    : activeProfile;
  const chatProfileRef = useRef(chatProfile);
  chatProfileRef.current = chatProfile;
  const isOtherProfile = chatProfile !== activeProfile;
  const profileOverride = isOtherProfile ? chatProfile : undefined;
  const queryClient = useContext(QueryClientContext) ?? null;
  const { data: config } = useConfig(true, profileOverride);
  const {
    data: modelInfo,
    isLoading: modelInfoLoading,
    isPending: modelInfoIsPending,
    isFetching: modelInfoFetching,
    isError: modelInfoError,
    refetch: refetchModelInfo,
  } = useModelInfo(profileOverride);
  const modelInfoPending = Boolean(
    !modelInfo && !modelInfoError && (modelInfoIsPending || modelInfoLoading || modelInfoFetching),
  );
  const canRetryModelInfo = Boolean(modelInfoError && !modelInfo);
  const { data: modelOptionsCache } = useModelOptions();
  const skillsQuery = useSkills(profileOverride);
  const { data: sessionsData } = useSessions(50, 0, { profile: chatProfile });
  const saveConfig = useSaveConfig();
  const sendingRef = useRef<{ gen: number; profile: string } | null>(null);
  const [departure, setDeparture] = useState<{ text: string; generation: number; profile: string } | null>(null);
  const sending = departure?.generation === profileSwitchGen && departure.profile === chatProfile;
  const departureRef = useRef<HTMLDivElement>(null);
  const [showNoModelHint, setShowNoModelHint] = useState(false);
  const [showModelInfoErrorHint, setShowModelInfoErrorHint] = useState(false);
  const [showUnsupportedSwarmHint, setShowUnsupportedSwarmHint] = useState(false);
  const lastUsedModel = useLastUsedModel();
  // 「上次用的模型」是当前档案的；发给别的档案时只记这次在这里选的，默认用那个档案自己的模型。
  const [otherProfileModel, setOtherProfileModel] =
    useState<{ profile: string; selection: ComposerModelSelection } | null>(null);
  const selectedModel = isOtherProfile
    ? (otherProfileModel?.profile === chatProfile ? otherProfileModel.selection : null)
    : lastUsedModel;
  // 思考强度和模型一样：记住的是当前档案的；发给别的档案时只用这次在这里选的，默认按那个档案自己的配置，
  // 也不写回当前档案的记录。
  const [rememberedEffort, setRememberedEffort] =
    useState<ReasoningEffort | null>(readNewChatReasoningEffort);
  const [otherProfileEffort, setOtherProfileEffort] =
    useState<{ profile: string; effort: ReasoningEffort } | null>(null);
  const reasoningEffortOverride = isOtherProfile
    ? (otherProfileEffort?.profile === chatProfile ? otherProfileEffort.effort : null)
    : rememberedEffort;
  const [prefilledDraft, setPrefilledDraft] = useState<{
    text: string;
    nonce: number;
    profile: string;
    switchGen: number;
  }>({ text: "", nonce: 0, profile: "", switchGen: -1 });
  const [prefill, setPrefill] = useAtom(composerPrefillAtom);
  const openPendingMemoryDialog = useSetAtom(openPendingMemoryDialogAtom);
  const composerSubmitShortcut = useAtomValue(composerSubmitShortcutAtom);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    // Keep Markdown parsing off the first composer paint, then warm
    // DetailRoute for the first send. Hover/focus preloads still take priority.
    const cancel = afterFirstPaint(() => preloadRoute("/tasks/preload"), 240);
    return () => {
      cancel?.();
      mountedRef.current = false;
    };
  }, []);
  const draftRef = useRef<{
    id: string;
    cwd: string;
    profile: string;
    switchGen: number;
  } | null>(null);
  const draftReadyRef = useRef<Promise<void>>(Promise.resolve());
  // 在占用分析里关掉技能、工具后加一，换一个按新设置准备的会话。
  const [draftRevision, setDraftRevision] = useState(0);
  const targetFolderId = searchParams.get("folder")?.trim() || null;
  const targetFolder = useMemo(() => {
    if (!targetFolderId) return null;
    return readSessionGroupingState().folders.find((item) => item.id === targetFolderId) ?? null;
  }, [targetFolderId]);
  const explicitWorkspaceParam = normalizeWorkspacePath(searchParams.get("workspace"));
  const initialWorkspacePath =
    explicitWorkspaceParam || normalizeWorkspacePath(targetFolder?.defaultCwd);
  const [activeWorkspace, setActiveWorkspace] = useState(
    () => initialWorkspacePath || readWorkspacePath(),
  );
  useEffect(() => {
    if (initialWorkspacePath) setActiveWorkspace(initialWorkspacePath);
  }, [initialWorkspacePath]);
  useEffect(
    () => subscribeWorkspaceChanges(() => setActiveWorkspace(initialWorkspacePath || readWorkspacePath())),
    [initialWorkspacePath],
  );
  const commandsCatalog = useCommandsCatalog({
    cwd: activeWorkspace || undefined,
    profile: profileOverride,
    skillsAvailable: true,
    includeSessionCommands: false,
  });
  const isGitRepo = useWorkspaceGitStatus(activeWorkspace || undefined);
  const submitShortcutHint = composerSubmitShortcutHint(composerSubmitShortcut);
  const newTaskDraftKey = useMemo(
    () => composerDraftStorageKey({ kind: "new", profile: activeProfile }),
    [activeProfile],
  );
  const storedDraft = useMemo(
    () => readComposerDraftByKey(newTaskDraftKey),
    [newTaskDraftKey, storeGen, profileSwitchGen],
  );
  const prefillMatches =
    prefilledDraft.nonce > 0 &&
    prefilledDraft.profile === activeProfile &&
    prefilledDraft.switchGen === profileSwitchGen;
  const composerInitial = prefillMatches ? prefilledDraft.text : storedDraft;

  useEffect(() => {
    setPrefilledDraft((prev) =>
      prev.nonce === 0 ? prev : { text: "", nonce: 0, profile: "", switchGen: -1 },
    );
  }, [activeProfile, profileSwitchGen]);
  useEffect(() => {
    setShowUnsupportedSwarmHint(false);
    setShowModelInfoErrorHint(false);
  }, [activeProfile, profileSwitchGen, chatProfile]);

  useEffect(() => {
    setRememberedEffort(readNewChatReasoningEffort());
  }, [activeProfile, storeGen, profileSwitchGen]);
  const enabledSkills = useMemo(
    () => (skillsQuery.data ?? []).filter((skill) => skill.enabled),
    [skillsQuery.data],
  );

  useEffect(() => {
    if (!explicitWorkspaceParam) return;
    writeWorkspacePath(explicitWorkspaceParam);
    rememberWorkspaceProject(explicitWorkspaceParam);
  }, [explicitWorkspaceParam]);

  useEffect(() => {
    if (!prefill) return;
    setPrefilledDraft({
      ...prefill,
      profile: activeProfile,
      switchGen: profileSwitchGen,
    });
    wrapperRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    // Consume the signal so re-renders don't replay it.
    setPrefill(null);
  }, [prefill, setPrefill, activeProfile, profileSwitchGen]);

  // The authority persists session.create immediately. Detach only ends a
  // subscription, so warm the socket and chunks only. The legacy dashboard
  // still benefits from a disposable pre-built agent.
  useEffect(() => {
    if (!shouldPrewarmDraftSession(window.__HERMES_RUNTIME__?.connectionMode)) return;
    const cwd = activeWorkspace || "";
    const capturedGen = profileSwitchGen;
    let cancelled = false;
    draftReadyRef.current = (async () => {
      try {
        await connect();
        if (cancelled || isExplicitProfileRouting() || !isCurrentProfileGeneration(capturedGen)) return;
        const id = await createSession({
          cwd: cwd || undefined,
          activate: false,
          profile: profileOverride,
        });
        if (cancelled || !isCurrentProfileGeneration(capturedGen)) {
          void closeSession(id, chatProfile).catch(() => {});
          return;
        }
        draftRef.current = {
          id,
          cwd,
          profile: chatProfile,
          switchGen: capturedGen,
        };
      } catch {
        if (!cancelled) draftRef.current = null;
      }
    })();
    return () => {
      cancelled = true;
      const draft = draftRef.current;
      draftRef.current = null;
      if (draft) void closeSession(draft.id, draft.profile).catch(() => {});
    };
  }, [
    activeWorkspace,
    chatProfile,
    connect,
    createSession,
    closeSession,
    draftRevision,
    profileOverride,
    profileSwitchGen,
  ]);

  const contextInspector = useMemo<ContextInspector>(() => ({
    key: `new:${chatProfile}:${activeWorkspace}`,
    revision: draftRevision,
    resolveSession: async () => {
      // 弹层的 effect 比这里先跑：让一步，等上面的 effect 换好新会话再读。
      await null;
      await draftReadyRef.current;
      return draftRef.current?.id ?? null;
    },
    profile: profileOverride,
    onSettingsChanged: () => setDraftRevision((revision) => revision + 1),
  }), [activeWorkspace, chatProfile, draftRevision, profileOverride]);

  const contextSelection = useMemo(() => {
    const model = selectedModel?.model ?? modelInfo?.model;
    if (!model) return null;
    return {
      model,
      provider: selectedModel?.provider ?? modelInfo?.provider,
      providerName: selectedModel?.providerName,
      contextWindow: selectedModel?.contextWindow,
    };
  }, [modelInfo?.model, modelInfo?.provider, selectedModel]);

  const contextMax = useMemo(
    () =>
      resolveModelContextWindow(config, contextSelection) ??
      modelInfo?.effective_context_length ??
      modelInfo?.auto_context_length,
    [config, contextSelection, modelInfo?.auto_context_length, modelInfo?.effective_context_length],
  );

  const onModelSelect = useCallback((selection: ComposerModelSelection) => {
    const enriched: ComposerModelSelection = {
      ...selection,
      contextWindow: resolveModelContextWindow(config, selection),
    };
    if (profileOverride) {
      setOtherProfileModel({ profile: profileOverride, selection: enriched });
    } else {
      rememberLastUsedModel(enriched);
    }
    recordModelUsage(enriched);
  }, [config, profileOverride]);

  const onConfigureProvider = useCallback((providerId: string) => {
    const base = isSubscriptionProviderSlug(providerId) ? "/subscriptions" : "/models";
    navigate(`${base}#provider-${encodeURIComponent(providerId)}`);
  }, [navigate]);

  const configReasoningEffort = useMemo(() => reasoningEffortFromConfig(config, contextSelection?.model), [config, contextSelection?.model]);
  const reasoningEffort = reasoningEffortOverride ?? configReasoningEffort;

  const onReasoningEffortSelect = useCallback((effort: ReasoningEffort | null) => {
    if (profileOverride) {
      setOtherProfileEffort(effort ? { profile: profileOverride, effort } : null);
      return;
    }
    setRememberedEffort(effort);
    rememberNewChatReasoningEffort(effort);
  }, [profileOverride]);

  const onSelectAndSetDefault = useCallback(async (selection: ComposerModelSelection) => {
    if (!config) throw new Error("配置还没加载完，请稍后再试");
    const update = buildPickerDefaultUpdate(config, selection);
    const env = update.providers ? await readProviderEnv(activeProfile) : undefined;
    const plan = planProviderWrite(config, [], env, { update });
    const active = () => isCurrentProfileGeneration(profileSwitchGen);
    if (!await writeProviderEnv(plan, item => putProviderEnv(activeProfile, item), active)) return;
    await saveConfig.mutateAsync(plan.patch);
    if (active()) onModelSelect(selection);
  }, [activeProfile, config, onModelSelect, profileSwitchGen, saveConfig]);

  const hasUsableModel = hasConfiguredModel(modelInfo) || Boolean(selectedModel);

  useEffect(() => {
    if (hasUsableModel) {
      setShowNoModelHint(false);
      setShowModelInfoErrorHint(false);
    }
  }, [hasUsableModel]);

  const onSend = useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
  ) => {
    if (sendingRef.current?.gen === profileSwitchGen && sendingRef.current.profile === chatProfile) throw new ModelSelectionCancelled();
    const isCurrent = () =>
      mountedRef.current && isCurrentProfileGeneration(profileSwitchGen) && chatProfileRef.current === chatProfile;
    const needsCatalogSyncWait = Boolean(
      isReservedSwarmSlashCommand(payload.text) &&
      typeof commandsCatalog.ensureSynced === "function" &&
      !commandsCatalog.synced,
    );
    const sendToken = { gen: profileSwitchGen, profile: chatProfile };
    sendingRef.current = sendToken;
    try {
      let effectiveCatalogCommands = commandsCatalog.commands;
      let effectiveRemoteCatalogLoaded =
        commandsCatalog.rawCatalog !== undefined ? Boolean(commandsCatalog.rawCatalog) : true;
      if (needsCatalogSyncWait) {
        const ensured = await commandsCatalog.ensureSynced!();
        if (!isCurrent()) throw new ModelSelectionCancelled();
        effectiveCatalogCommands = ensured.commands;
        effectiveRemoteCatalogLoaded = Boolean(ensured.rawCatalog);
      }

      const slashExec = parseSlashExecution(payload.text, effectiveCatalogCommands, {
        remoteCatalogLoaded: effectiveRemoteCatalogLoaded,
      });
      if (slashExec?.mode === "client" && slashExec.action === "memory_pending") {
        openPendingMemoryDialog(profileOverride);
        return;
      }
      if (slashExec?.mode === "client" && slashExec.action === "unsupported_swarm") {
        setShowUnsupportedSwarmHint(true);
        return;
      }
      setShowUnsupportedSwarmHint(false);
      const needsModelInfoWait =
        !hasUsableModel && !selectedModel && (modelInfoPending || canRetryModelInfo);
      if (!hasUsableModel && !needsModelInfoWait) {
        setShowNoModelHint(true);
        throw new UnconfiguredModelBlocked();
      }
      setShowModelInfoErrorHint(false);
      // Start the visual departure in the keyboard event. No session, prompt
      // or route is committed by this reversible step.
      setDeparture({
        text: payload.text || payload.attachments.map((file) => file.name).join("、"),
        generation: profileSwitchGen,
        profile: chatProfile,
      });
      let effectiveContextSelection: ComposerModelSelection | null = contextSelection;
      if (needsModelInfoWait) {
        const resolved = await resolvePendingModelInfo({
          queryClient,
          profile: profileOverride?.trim() || activeProfile,
          refetch: typeof refetchModelInfo === "function" ? refetchModelInfo : undefined,
          forceRefetch: canRetryModelInfo,
        });
        if (!isCurrent()) throw new ModelSelectionCancelled();
        if (resolved.failed) {
          setShowNoModelHint(false);
          setShowModelInfoErrorHint(true);
          throw new ModelInfoUnavailableBlocked();
        }
        if (!hasConfiguredModel(resolved.data)) {
          setShowModelInfoErrorHint(false);
          setShowNoModelHint(true);
          throw new UnconfiguredModelBlocked();
        }
        setShowNoModelHint(false);
        setShowModelInfoErrorHint(false);
        if (resolved.data?.model) {
          effectiveContextSelection = {
            model: resolved.data.model,
            provider: resolved.data.provider,
          };
        }
      }
      // A fast Enter can overtake a legacy session.create. Claim that result
      // before considering a cold create, including after a failed prewarm.
      if (!isExplicitProfileRouting()) await draftReadyRef.current;
      if (!isCurrent()) throw new ModelSelectionCancelled();
      const draft = draftRef.current;
      const requestedCwd = payload.workspacePath?.trim() || "";
      draftRef.current = null;
      const draftSessionId = draft && draft.cwd === requestedCwd &&
        draft.profile === chatProfile && draft.switchGen === profileSwitchGen ? draft.id : undefined;
      if (draft && !draftSessionId) void closeSession(draft.id, draft.profile).catch(() => {});
      let opened = false;
      const createdSessionId = await createAndSendSession(payload, controls, {
        draftSessionId,
        defaultModel: effectiveContextSelection,
        profile: profileOverride ?? (isExplicitProfileRouting() ? chatProfile : undefined),
        isCurrent,
        onBeforeOpen(sessionId, meta) {
          opened = true;
          recordLastSubmittedPrompt([sessionId], payload, chatProfile);
          const box =
            wrapperRef.current?.querySelector<HTMLElement>('[data-part="composer-box"]') ??
            wrapperRef.current;
          if (box) {
            // Already faded during the local launch. Cloning the Home hero
            // again would make it flash back over the arriving timeline.
            const pageRoot = departureRef.current ? null : wrapperRef.current?.closest("main");
            const textareaEl = box.querySelector<HTMLTextAreaElement>("textarea");
            const heroEl = pageRoot?.querySelector<HTMLElement>('[data-send-depart="hero"]');
            const belowEl = pageRoot?.querySelector<HTMLElement>('[data-send-depart="below"]');
            recordComposerSendSnapshot(sessionId, box.getBoundingClientRect(), undefined, {
              boxEl: box,
              textareaEl,
              departureEl: departureRef.current,
              heroEl,
              belowEl,
              optimisticTitle: meta?.title,
            });
          }
        },
      });
      if (targetFolder && createdSessionId) {
        assignSessionToFolder(createdSessionId, targetFolder.id, chatProfile);
      }
      if (isCurrent()) {
        forgetComposerDraftByKey(newTaskDraftKey);
      }
      // Let React commit the DetailRoute mount before GooseComposer clears its
      // departing textarea so the home screen never flashes an empty placeholder
      // during route transition commit.
      if (opened && typeof window !== "undefined") {
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
        });
      }
    } catch (err) {
      if (
        !(err instanceof ModelSelectionCancelled) &&
        !(err instanceof UnconfiguredModelBlocked) &&
        !(err instanceof ModelInfoUnavailableBlocked)
      ) {
        console.error("Failed to create session:", err);
      }
      throw err;
    } finally {
      if (sendingRef.current === sendToken) {
        sendingRef.current = null;
        if (mountedRef.current) setDeparture(null);
      }
    }
  }, [
    activeProfile,
    canRetryModelInfo,
    hasUsableModel,
    modelInfoPending,
    refetchModelInfo,
    queryClient,
    selectedModel,
    createAndSendSession,
    contextSelection,
    closeSession,
    commandsCatalog.commands,
    commandsCatalog.ensureSynced,
    commandsCatalog.rawCatalog,
    commandsCatalog.synced,
    newTaskDraftKey,
    openPendingMemoryDialog,
    profileOverride,
    profileSwitchGen,
    targetFolder,
    chatProfile,
  ]);

  const onBeforeSend = useCallback(() => {
    if (!modelInfoPending && !modelInfoLoading && !canRetryModelInfo && !hasUsableModel) {
      setShowNoModelHint(true);
      return false;
    }
    return true;
  }, [canRetryModelInfo, hasUsableModel, modelInfoLoading, modelInfoPending]);

  const onDraftChange = useCallback((text: string) => {
    // A late acknowledgement can reach the old composer after navigation or a
    // soft profile switch; fence against the captured switch generation (#2).
    if (wrapperRef.current && isCurrentProfileGeneration(profileSwitchGen)) {
      writeComposerDraftByKey(newTaskDraftKey, text);
    }
  }, [newTaskDraftKey, profileSwitchGen]);

  return (
    <div ref={wrapperRef} className={s.composer} data-departing={sending || undefined}>
      {sending && departure && (
        <div className={s.departure} data-testid="home-send-departure">
          <div ref={departureRef} className={s.departingMessage} aria-hidden="true">{departure.text}</div>
          <span className={s.preparing} role="status">正在准备对话…</span>
        </div>
      )}
      {showUnsupportedSwarmHint && (
        <div className={s.noModelBanner} role="status" data-testid="composer-unsupported-swarm-hint">
          <span className={s.noModelText}>
            <SysWarnIcon size={16} aria-hidden="true" />
            <span>{UNSUPPORTED_SWARM_SLASH_NOTICE}</span>
          </span>
          <div className={s.noModelActions}>
            <button
              type="button"
              className={s.noModelClose}
              aria-label="关闭提示"
              onClick={() => setShowUnsupportedSwarmHint(false)}
            >
              <CtrlCloseIcon size={12} />
            </button>
          </div>
        </div>
      )}
      {showModelInfoErrorHint && !hasUsableModel && (
        <div className={s.noModelBanner} role="status" data-testid="composer-model-info-error-hint">
          <span className={s.noModelText}>
            <SysWarnIcon size={16} aria-hidden="true" />
            <span>{MODEL_INFO_UNAVAILABLE_NOTICE}</span>
          </span>
          <div className={s.noModelActions}>
            <button
              type="button"
              className={s.noModelClose}
              aria-label="关闭提示"
              onClick={() => setShowModelInfoErrorHint(false)}
            >
              <CtrlCloseIcon size={12} />
            </button>
          </div>
        </div>
      )}
      {showNoModelHint && !hasUsableModel && (
        <div className={s.noModelBanner} role="status" data-testid="composer-no-model-hint">
          <span className={s.noModelText}>
            <SysWarnIcon size={16} aria-hidden="true" />
            <span>还没有接通大模型，2 分钟即可配好</span>
          </span>
          <div className={s.noModelActions}>
            <Button
              variant="solid"
              tone="accent"
              size="xs"
              trailingIcon={<CtrlArrowRightIcon size={12} />}
              onClick={() => navigate("/guide?replay=1&step=2")}
            >
              去接通模型
            </Button>
            <button
              type="button"
              className={s.noModelClose}
              aria-label="关闭提示"
              onClick={() => setShowNoModelHint(false)}
            >
              <CtrlCloseIcon size={12} />
            </button>
          </div>
        </div>
      )}
      <GooseComposer
        key={`${initialWorkspacePath || "default-workspace"}:${newTaskDraftKey ?? "draft"}:${profileSwitchGen}:${storeGen}`}
        onSend={onSend}
        onBeforeSend={onBeforeSend}
        initial={composerInitial}
        initialNonce={prefillMatches ? prefilledDraft.nonce : 0}
        initialWorkspacePath={initialWorkspacePath}
        onDraftChange={onDraftChange}
        placeholder={`说说你想做什么，${submitShortcutHint}…`}
        variant="big"
        headerLabel="新对话"
        headerExtra={canPickProfile ? (
          <NewChatProfilePicker
            profiles={profileNames}
            launchProfile={activeProfile}
            value={chatProfile}
            onChange={(name) => setPickedProfile(name === activeProfile ? null : name)}
            disabled={sending}
          />
        ) : null}
        showCompressCommand={false}
        showMeta={false}
        disabled={sending}
        voiceConfig={config ?? null}
        voiceProfile={chatProfile}
        modelPicker={{
          selected: selectedModel,
          defaultSelection: contextSelection,
          profileScope: chatProfile,
          label: modelInfo?.model,
          loadOptions: () => getModelOptions(undefined, profileOverride),
          initialOptions: profileOverride ? null : modelOptionsCache ?? null,
          onSelect: onModelSelect,
          // 「设为默认」写的是当前档案的配置；发给别的档案时不提供。
          onSelectAndSetDefault: profileOverride ? undefined : onSelectAndSetDefault,
          onConfigureProvider,
          disabled: sending,
        }}
        reasoningPicker={{
          value: reasoningEffort,
          override: reasoningEffortOverride,
          onSelect: onReasoningEffortSelect,
          disabled: sending,
        }}
        skillPicker={{
          skills: enabledSkills,
          loading: skillsQuery.isLoading || skillsQuery.isFetching,
          error: skillsQuery.isError
            ? (skillsQuery.error instanceof Error ? skillsQuery.error.message : "技能加载失败")
            : undefined,
          disabled: sending,
        }}
        slashCatalog={{
          commands: commandsCatalog.commands,
          loading: commandsCatalog.loading,
        }}
        mentionPicker={{
          completePath: (word, cwd) =>
            completePath(word, { cwd: cwd || initialWorkspacePath || undefined }),
          sessions: sessionsData?.sessions,
          profile: chatProfile,
          isGitRepo,
          listWorkspaceEntries: listWorkspaceFsEntries,
          disabled: sending,
        }}
        contextInspector={contextInspector}
        contextUsage={
          contextSelection
            ? {
                max: contextMax,
                model: contextSelection.model,
              }
            : null
        }
      />
    </div>
  );
}
