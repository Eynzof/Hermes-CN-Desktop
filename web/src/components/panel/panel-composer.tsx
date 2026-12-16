import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { useAtom, useAtomValue } from "jotai";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useGateway } from "@/hooks/use-gateway";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import { useConfig, useModelInfo, useSaveConfig } from "@/hooks/use-config";
import { useModelOptions } from "@/hooks/use-model-options";
import { useSkills } from "@/hooks/use-skills";
import { useSessions } from "@/hooks/use-sessions";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { buildPickerDefaultUpdate } from "@/lib/provider-catalog";
import { resolveModelContextWindow } from "@/lib/model-context";
import { useLastUsedModel, rememberLastUsedModel } from "@/lib/last-used-model";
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
  rememberWorkspaceProject,
  writeWorkspacePath,
} from "@/lib/workspaces";
import { composerPrefillAtom } from "@/stores/panel";
import { composerSubmitShortcutAtom } from "@/stores/ui";
import { GooseComposer } from "@/components/chat/goose-composer";
import type {
  ComposerModelSelection,
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";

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
  const { data: config } = useConfig();
  const { data: modelInfo } = useModelInfo();
  const { data: modelOptionsCache } = useModelOptions();
  const skillsQuery = useSkills();
  const { data: sessionsData } = useSessions();
  const activeProfile = useActiveProfileName();
  const saveConfig = useSaveConfig();
  const [sending, setSending] = useState(false);
  const selectedModel = useLastUsedModel();
  const [reasoningEffortOverride, setReasoningEffortOverride] =
    useState<ReasoningEffort | null>(readNewChatReasoningEffort);
  const [prefilledDraft, setPrefilledDraft] = useState({ text: "", nonce: 0 });
  const [prefill, setPrefill] = useAtom(composerPrefillAtom);
  const composerSubmitShortcut = useAtomValue(composerSubmitShortcutAtom);
  const wrapperRef = useRef<HTMLDivElement>(null);
  // Pre-warmed draft session (created by the effect below). Holds the backend
  // session id + the cwd it was built for, so send only reuses it while the
  // requested workspace still matches.
  const draftRef = useRef<{ id: string; cwd: string } | null>(null);
  const initialWorkspacePath = normalizeWorkspacePath(searchParams.get("workspace"));
  const submitShortcutHint = composerSubmitShortcutHint(composerSubmitShortcut);
  const newTaskDraftKey = useMemo(
    () => composerDraftStorageKey({ kind: "new", profile: activeProfile }),
    [activeProfile],
  );
  const storedDraft = useMemo(
    () => readComposerDraftByKey(newTaskDraftKey),
    [newTaskDraftKey],
  );
  const composerInitial = prefilledDraft.nonce > 0 ? prefilledDraft.text : storedDraft;
  const enabledSkills = useMemo(
    () => (skillsQuery.data ?? []).filter((skill) => skill.enabled),
    [skillsQuery.data],
  );

  useEffect(() => {
    if (!initialWorkspacePath) return;
    writeWorkspacePath(initialWorkspacePath);
    rememberWorkspaceProject(initialWorkspacePath);
  }, [initialWorkspacePath]);

  useEffect(() => {
    if (!prefill) return;
    setPrefilledDraft(prefill);
    wrapperRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    // Consume the signal so re-renders don't replay it.
    setPrefill(null);
  }, [prefill, setPrefill]);

  // Pre-warm: create a draft session as soon as the new-task composer mounts so
  // the backend starts building the agent (tool/model/MCP discovery) while the
  // user is still typing. The first prompt then only waits on the model, not a
  // cold agent build — which is the bulk of the desktop-vs-CLI first-token gap.
  // `activate: false` keeps it off-screen; send adopts it. An unused draft is
  // closed on unmount / workspace change so it never holds an active-session
  // slot. Any failure (e.g. the server's session-slot limit) just leaves
  // draftRef null and send falls back to a normal cold create.
  useEffect(() => {
    if (!shouldPrewarmDraftSession(window.__HERMES_RUNTIME__?.connectionMode)) return;
    const cwd = initialWorkspacePath || "";
    let cancelled = false;
    void (async () => {
      try {
        await connect();
        if (cancelled) return;
        const id = await createSession({ cwd: cwd || undefined, activate: false });
        if (cancelled) {
          void closeSession(id).catch(() => {});
          return;
        }
        draftRef.current = { id, cwd };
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
  }, [connect, createSession, closeSession, initialWorkspacePath]);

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
    rememberLastUsedModel(enriched);
    recordModelUsage(enriched);
  }, [config]);

  const onConfigureProvider = useCallback((providerId: string) => {
    navigate(`/models#provider-${providerId}`);
  }, [navigate]);

  const configReasoningEffort = useMemo(() => reasoningEffortFromConfig(config), [config]);
  const reasoningEffort = reasoningEffortOverride ?? configReasoningEffort;

  const onReasoningEffortSelect = useCallback((effort: ReasoningEffort) => {
    setReasoningEffortOverride(effort);
    rememberNewChatReasoningEffort(effort);
  }, []);

  const onSelectAndSetDefault = useCallback(async (selection: ComposerModelSelection) => {
    if (!config) throw new Error("配置还没加载完，请稍后再试");
    await saveConfig.mutateAsync(buildPickerDefaultUpdate(config, selection));
    onModelSelect(selection);
  }, [config, onModelSelect, saveConfig]);

  const onSend = useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
  ) => {
    if (sending) return;
    setSending(true);
    try {
      const draft = draftRef.current;
      const requestedCwd = payload.workspacePath?.trim() || "";
      let options: { createSession: () => Promise<string> } | undefined;
      if (draft && draft.cwd === requestedCwd) {
        // Reuse the pre-warmed draft — its agent has been building for this exact
        // cwd. Claim it (null the ref so unmount cleanup won't close it) and
        // adopt it as the live session, mirroring a normal create.
        draftRef.current = null;
        const draftId = draft.id;
        options = {
          createSession: async () => {
            adoptCreatedSession(draftId);
            return draftId;
          },
        };
      } else if (draft) {
        // Workspace changed since pre-warm → the warm agent has the wrong cwd.
        // Release it and let createAndSendSession make a fresh (cold) session.
        draftRef.current = null;
        void closeSession(draft.id).catch(() => {});
      }
      await createAndSendSession(payload, controls, { ...options, defaultModel: contextSelection });
      forgetComposerDraftByKey(newTaskDraftKey);
    } catch (err) {
      if (!(err instanceof ModelSelectionCancelled)) console.error("Failed to create session:", err);
      throw err;
    } finally {
      setSending(false);
    }
  }, [
    sending,
    createAndSendSession,
    contextSelection,
    adoptCreatedSession,
    closeSession,
    newTaskDraftKey,
  ]);

  const onDraftChange = useCallback((text: string) => {
    // A late acknowledgement can reach the old composer after navigation.
    if (wrapperRef.current) writeComposerDraftByKey(newTaskDraftKey, text);
  }, [newTaskDraftKey]);

  return (
    <div ref={wrapperRef}>
      <GooseComposer
        key={`${initialWorkspacePath || "default-workspace"}:${newTaskDraftKey ?? "draft"}`}
        onSend={onSend}
        initial={composerInitial}
        initialNonce={prefilledDraft.nonce}
        initialWorkspacePath={initialWorkspacePath}
        onDraftChange={onDraftChange}
        placeholder={`说说你想做什么，${submitShortcutHint}…`}
        variant="big"
        headerLabel="新对话"
        showCompressCommand={false}
        showMeta={false}
        loading={sending}
        voiceConfig={config ?? null}
        modelPicker={{
          selected: selectedModel,
          defaultSelection: contextSelection,
          label: modelInfo?.model,
          loadOptions: () => getModelOptions(),
          initialOptions: modelOptionsCache ?? null,
          onSelect: onModelSelect,
          onSelectAndSetDefault,
          onConfigureProvider,
          disabled: sending,
        }}
        reasoningPicker={{
          value: reasoningEffort,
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
        mentionPicker={{
          completePath: (word) =>
            completePath(word, { cwd: initialWorkspacePath || undefined }),
          sessions: sessionsData?.sessions,
          profile: activeProfile,
          disabled: sending,
        }}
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
