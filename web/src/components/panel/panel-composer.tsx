import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CtrlArrowRightIcon, CtrlCloseIcon, SysWarnIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { hasConfiguredModel } from "@/lib/onboarding-state";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { NewChatProfilePicker } from "@/components/panel/new-chat-profile-picker";
import { openPendingMemoryDialogAtom } from "@/stores/pending-memory";
import { parseSlashExecution } from "@/lib/slash-catalog";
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
import { useConfig, useModelInfo, useSaveConfig } from "@/hooks/use-config";
import { useModelOptions } from "@/hooks/use-model-options";
import type { ContextInspector } from "@/hooks/use-context-inventory";
import { useSkills } from "@/hooks/use-skills";
import { useSessions } from "@/hooks/use-sessions";
import { useCommandsCatalog } from "@/hooks/use-commands-catalog";
import { listWorkspaceFsEntries, useWorkspaceGitStatus } from "@/hooks/use-workspace-git-status";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { buildPickerDefaultUpdate } from "@/lib/provider-catalog";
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

export function PanelComposer() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    connect,
    getModelOptions,
    completePath,
    createSession,
    closeSession,
    adoptCreatedSession,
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
  const isOtherProfile = chatProfile !== activeProfile;
  const profileOverride = isOtherProfile ? chatProfile : undefined;
  const { data: config } = useConfig(true, profileOverride);
  const { data: modelInfo, isLoading: modelInfoLoading } = useModelInfo(profileOverride);
  const { data: modelOptionsCache } = useModelOptions();
  const skillsQuery = useSkills(profileOverride);
  const { data: sessionsData } = useSessions(50, 0, { profile: chatProfile });
  const saveConfig = useSaveConfig();
  const sendingRef = useRef(false);
  const [slowSending, setSlowSending] = useState(false);
  const [showNoModelHint, setShowNoModelHint] = useState(false);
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
    // Eagerly warm DetailRoute + markdown chunk on mount so pressing Enter
    // immediately after opening Home never flashes a Suspense fallback frame.
    preloadRoute("/tasks/preload");
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Pre-warmed draft session (created by the effect below). Holds the backend
  // session id + the cwd, resolved chatProfile, model/provider selection, and
  // switch generation it was built for, so a soft profile switch or model pick
  // change never reuses a mismatched warm draft.
  const draftRef = useRef<{
    id: string;
    cwd: string;
    profile: string;
    switchGen: number;
    model?: string;
    provider?: string;
  } | null>(null);
  // 占用分析要看的就是这个提前准备好的会话；它还在建时等它建完。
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

  // Pre-warm: create a draft session as soon as the new-task composer mounts so
  // the backend starts building the agent (tool/model/MCP discovery) while the
  // user is still typing. The first prompt then only waits on the model, not a
  // cold agent build — which is the bulk of the desktop-vs-CLI first-token gap.
  // `activate: false` keeps it off-screen; send adopts it. An unused draft is
  // closed on unmount / workspace change so it never holds an active-session
  // slot. Any failure (e.g. the server's session-slot limit) just leaves
  // draftRef null and send falls back to a normal cold create.
  const prewarmProfile = profileOverride ?? (isExplicitProfileRouting() ? chatProfile : undefined);
  const prewarmModel = selectedModel?.model?.trim() || undefined;
  const prewarmProvider = prewarmModel ? (selectedModel?.provider?.trim() || undefined) : undefined;
  useEffect(() => {
    if (!shouldPrewarmDraftSession(window.__HERMES_RUNTIME__?.connectionMode)) return;
    // The composer sends `activeWorkspace`; a draft built for another folder,
    // model selection, or profile (including after soft-switch) is thrown away on send.
    const cwd = activeWorkspace || "";
    const capturedGen = profileSwitchGen;
    let cancelled = false;
    draftReadyRef.current = (async () => {
      try {
        await connect();
        if (cancelled || !isCurrentProfileGeneration(capturedGen)) return;
        const id = await createSession({
          cwd: cwd || undefined,
          activate: false,
          profile: prewarmProfile,
          ...(prewarmModel ? { model: prewarmModel } : {}),
          ...(prewarmProvider ? { provider: prewarmProvider } : {}),
        });
        if (cancelled || !isCurrentProfileGeneration(capturedGen)) {
          void closeSession(id).catch(() => {});
          return;
        }
        draftRef.current = {
          id,
          cwd,
          profile: chatProfile,
          switchGen: capturedGen,
          model: prewarmModel,
          provider: prewarmProvider,
        };
      } catch {
        draftRef.current = null;
      }
    })();
    return () => {
      cancelled = true;
      const draft = draftRef.current;
      draftRef.current = null;
      if (draft) void closeSession(draft.id).catch(() => {});
    };
  }, [
    activeWorkspace,
    chatProfile,
    connect,
    createSession,
    closeSession,
    draftRevision,
    prewarmModel,
    prewarmProfile,
    prewarmProvider,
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

  const configReasoningEffort = useMemo(() => reasoningEffortFromConfig(config), [config]);
  const reasoningEffort = reasoningEffortOverride ?? configReasoningEffort;

  const onReasoningEffortSelect = useCallback((effort: ReasoningEffort) => {
    if (profileOverride) {
      setOtherProfileEffort({ profile: profileOverride, effort });
      return;
    }
    setRememberedEffort(effort);
    rememberNewChatReasoningEffort(effort);
  }, [profileOverride]);

  const onSelectAndSetDefault = useCallback(async (selection: ComposerModelSelection) => {
    if (!config) throw new Error("配置还没加载完，请稍后再试");
    await saveConfig.mutateAsync(buildPickerDefaultUpdate(config, selection));
    onModelSelect(selection);
  }, [config, onModelSelect, saveConfig]);

  const hasUsableModel = hasConfiguredModel(modelInfo) || Boolean(selectedModel);

  useEffect(() => {
    if (hasUsableModel) setShowNoModelHint(false);
  }, [hasUsableModel]);

  const onSend = useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
  ) => {
    if (sendingRef.current) return;
    const slashExec = parseSlashExecution(payload.text, commandsCatalog.commands);
    if (slashExec?.mode === "client" && slashExec.action === "memory_pending") {
      openPendingMemoryDialog(profileOverride);
      return;
    }
    if (!hasUsableModel) {
      setShowNoModelHint(true);
      throw new UnconfiguredModelBlocked();
    }
    sendingRef.current = true;
    // Keep the home composer visually calm during typical 1–150ms session
    // creation; only show disabled/loading chrome if creation stalls > 260ms.
    const slowTimer = window.setTimeout(() => {
      if (mountedRef.current && sendingRef.current) setSlowSending(true);
    }, 260);
    try {
      const draft = draftRef.current;
      const requestedCwd = payload.workspacePath?.trim() || "";
      const requestedModel = payload.modelSelection?.model?.trim() || undefined;
      const requestedProvider = requestedModel
        ? (payload.modelSelection?.provider?.trim() || undefined)
        : undefined;
      const draftMatchesModel =
        draft !== null &&
        (draft.model ?? undefined) === requestedModel &&
        (draft.provider ?? undefined) === requestedProvider;
      let options: { createSession: () => Promise<string> } | undefined;
      if (
        draft &&
        draft.cwd === requestedCwd &&
        draft.profile === chatProfile &&
        draft.switchGen === profileSwitchGen &&
        draftMatchesModel &&
        isCurrentProfileGeneration(profileSwitchGen)
      ) {
        // Reuse the pre-warmed draft — its agent has been building for this exact
        // cwd and model selection. Claim it and adopt it as the live session.
        draftRef.current = null;
        const draftId = draft.id;
        options = {
          createSession: async () => {
            adoptCreatedSession(draftId);
            return draftId;
          },
        };
      } else if (draft) {
        // Workspace, profile, or model selection changed since pre-warm → drop the warm draft.
        draftRef.current = null;
        void closeSession(draft.id).catch(() => {});
      }
      let opened = false;
      const createdSessionId = await createAndSendSession(payload, controls, {
        ...options,
        defaultModel: contextSelection,
        profile: profileOverride,
        onBeforeOpen(sessionId, meta) {
          opened = true;
          recordLastSubmittedPrompt([sessionId], payload);
          const box =
            wrapperRef.current?.querySelector<HTMLElement>('[data-part="composer-box"]') ??
            wrapperRef.current;
          if (box) {
            const pageRoot = wrapperRef.current?.closest("main") ?? document;
            const textareaEl = box.querySelector<HTMLTextAreaElement>("textarea");
            const heroEl = pageRoot.querySelector<HTMLElement>('[data-send-depart="hero"]');
            const belowEl = pageRoot.querySelector<HTMLElement>('[data-send-depart="below"]');
            recordComposerSendSnapshot(sessionId, box.getBoundingClientRect(), undefined, {
              boxEl: box,
              textareaEl,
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
      if (isCurrentProfileGeneration(profileSwitchGen)) {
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
      if (!(err instanceof ModelSelectionCancelled) && !(err instanceof UnconfiguredModelBlocked)) {
        console.error("Failed to create session:", err);
      }
      throw err;
    } finally {
      window.clearTimeout(slowTimer);
      sendingRef.current = false;
      if (mountedRef.current) setSlowSending(false);
    }
  }, [
    hasUsableModel,
    createAndSendSession,
    contextSelection,
    adoptCreatedSession,
    closeSession,
    commandsCatalog.commands,
    newTaskDraftKey,
    openPendingMemoryDialog,
    profileOverride,
    profileSwitchGen,
    targetFolder,
    chatProfile,
  ]);

  const onBeforeSend = useCallback(() => {
    if (!modelInfoLoading && !hasUsableModel) {
      setShowNoModelHint(true);
      return false;
    }
    return true;
  }, [hasUsableModel, modelInfoLoading]);

  const onDraftChange = useCallback((text: string) => {
    // A late acknowledgement can reach the old composer after navigation or a
    // soft profile switch; fence against the captured switch generation (#2).
    if (wrapperRef.current && isCurrentProfileGeneration(profileSwitchGen)) {
      writeComposerDraftByKey(newTaskDraftKey, text);
    }
  }, [newTaskDraftKey, profileSwitchGen]);

  return (
    <div ref={wrapperRef}>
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
            disabled={slowSending}
          />
        ) : null}
        showCompressCommand={false}
        showMeta={false}
        loading={slowSending}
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
          disabled: slowSending,
        }}
        reasoningPicker={{
          value: reasoningEffort,
          onSelect: onReasoningEffortSelect,
          disabled: slowSending,
        }}
        skillPicker={{
          skills: enabledSkills,
          loading: skillsQuery.isLoading || skillsQuery.isFetching,
          error: skillsQuery.isError
            ? (skillsQuery.error instanceof Error ? skillsQuery.error.message : "技能加载失败")
            : undefined,
          disabled: slowSending,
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
          disabled: slowSending,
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
