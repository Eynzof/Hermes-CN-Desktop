import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useStore } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import { CtrlArrowRightIcon } from "@hermes/icons";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { useAuxiliaryModels } from "@/hooks/use-auxiliary-models";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  AUXILIARY_MIGRATED_TASK_LINKS,
  AUXILIARY_OWNED_TASKS,
  AUXILIARY_TASK_BY_ID,
  buildOwnedAuxiliaryResetPatch,
  describeAuxiliarySlot,
  fetchProfileConfigDirect,
  getAuxiliarySlot,
  hasAuxiliaryRouteChanged,
  hasNonEmptyExtraBody,
  isAuxiliaryProfileBusy,
  isEffectiveAuxiliaryRouteSettled,
  mergePluginAuxiliaryTasks,
  resolveAuxiliaryTaskDefinition,
  runSerializedAuxiliaryMutation,
  subscribeAuxiliaryProfileBusy,
} from "@/lib/auxiliary-config";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import type { AuxiliaryTaskId } from "./settings-models-constants";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

function focusTaskIdFromLocation(search: string, hash: string): AuxiliaryTaskId | null {
  const params = new URLSearchParams(search);
  const rawFocus = params.get("focus")?.trim() || params.get("task")?.trim() || "";
  const rawSection = params.get("section")?.trim() || "";
  const fromQuery = rawFocus
    || (rawSection.startsWith("auxiliary-") ? rawSection.slice("auxiliary-".length).trim() : "");
  const fromHashMatch = hash.match(/^#auxiliary-(.+)$/);
  const candidate = fromQuery || fromHashMatch?.[1]?.trim() || "";
  return candidate ? candidate : null;
}

function ownedTaskFromLocation(
  search: string,
  hash: string,
  allowedIds?: ReadonlySet<string>,
): AuxiliaryTaskId | null {
  const candidate = focusTaskIdFromLocation(search, hash);
  if (!candidate) return null;
  if (allowedIds) return allowedIds.has(candidate) ? candidate : null;
  return AUXILIARY_OWNED_TASKS.some((task) => task.id === candidate) ? candidate : null;
}

export function ModelsAuxiliaryRoute() {
  const profile = useActiveProfileName();
  return <ModelsAuxiliaryRouteInner key={profile} profile={profile} />;
}

function ModelsAuxiliaryRouteInner({ profile }: { profile: string }) {
  const navigate = useNavigate();
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isSameProfileScope = useCallback(
    (startGen: number) =>
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );
  const isScopeActive = useCallback(
    (startGen: number) => mountedRef.current && isSameProfileScope(startGen),
    [isSameProfileScope],
  );
  const { hash, search } = useLocation();
  const { sub, counts } = useModelsHubMeta();
  const { data: config, isLoading, refetch: refetchConfig } = useConfig(true, profile);
  const auxiliaryModelsQuery = useAuxiliaryModels(true, profile);
  const patchConfig = usePatchConfig(profile);
  const pluginTasks = useMemo(
    () => mergePluginAuxiliaryTasks(auxiliaryModelsQuery.data?.tasks),
    [auxiliaryModelsQuery.data?.tasks],
  );
  const allOwnedTasks = useMemo(
    () => [...AUXILIARY_OWNED_TASKS, ...pluginTasks],
    [pluginTasks],
  );
  const allOwnedTaskIds = useMemo(
    () => new Set<string>(allOwnedTasks.map((task) => task.id)),
    [allOwnedTasks],
  );
  const profileBusy = useSyncExternalStore(
    useCallback((listener) => subscribeAuxiliaryProfileBusy(profile, listener), [profile]),
    useCallback(() => isAuxiliaryProfileBusy(profile), [profile]),
    () => false,
  );

  const locationKey = `${search}${hash}`;
  const prevLocationKeyRef = useRef(locationKey);
  const requestedFocusTask = useMemo(() => focusTaskIdFromLocation(search, hash), [search, hash]);
  const pendingFocusRef = useRef<AuxiliaryTaskId | null>(requestedFocusTask);

  const [selectedTask, setSelectedTask] = useState<AuxiliaryTaskId>(
    () => ownedTaskFromLocation(search, hash, allOwnedTaskIds) ?? AUXILIARY_OWNED_TASKS[0].id,
  );
  const [resetFeedback, setResetFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const missingFocusTask =
    requestedFocusTask !== null &&
    !auxiliaryModelsQuery.isLoading &&
    !auxiliaryModelsQuery.isFetching &&
    !allOwnedTaskIds.has(requestedFocusTask)
      ? requestedFocusTask
      : null;

  // Only react to actual route navigation changes so config refetches never yank
  // the user back to the ?focus= slot after they manually selected another slot (R3 P2).
  useEffect(() => {
    if (locationKey === prevLocationKeyRef.current) return;
    prevLocationKeyRef.current = locationKey;
    const target = focusTaskIdFromLocation(search, hash);
    if (!target) return;
    if (allOwnedTaskIds.has(target)) {
      setSelectedTask(target);
    }
    pendingFocusRef.current = target;
  }, [allOwnedTaskIds, hash, locationKey, search]);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target || isLoading || !config || typeof window === "undefined") return;
    if (!allOwnedTaskIds.has(target)) {
      // Keep pendingFocusRef so refreshing after plugin registration auto-focuses the target.
      return;
    }
    setSelectedTask(target);
    const rafHandle = window.requestAnimationFrame(() => {
      if (pendingFocusRef.current !== target) return;
      pendingFocusRef.current = null;
      const el = document.getElementById(`auxiliary-${target}`);
      if (!el) return;
      el.scrollIntoView?.({ behavior: "smooth", block: "center" });
      el.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafHandle);
  }, [allOwnedTaskIds, auxiliaryModelsQuery.isFetching, auxiliaryModelsQuery.isLoading, config, isLoading, locationKey]);

  const handleRefreshAuxiliary = () => {
    if (requestedFocusTask) pendingFocusRef.current = requestedFocusTask;
    if ("refetch" in auxiliaryModelsQuery && typeof auxiliaryModelsQuery.refetch === "function") {
      void auxiliaryModelsQuery.refetch();
    }
    void refetchConfig?.();
  };

  const handleSelectTask = (taskId: AuxiliaryTaskId) => {
    pendingFocusRef.current = null;
    setSelectedTask(taskId);
  };

  const visibleMigratedLinks = AUXILIARY_MIGRATED_TASK_LINKS.filter((item) => item.id !== "web_extract");
  const currentDef = resolveAuxiliaryTaskDefinition(selectedTask, pluginTasks) ?? AUXILIARY_OWNED_TASKS[0];
  const taskGroups = [
    {
      label: "常用任务",
      tasks: AUXILIARY_OWNED_TASKS.filter((task) => (task.category ?? task.group) === "common"),
    },
    {
      label: "协作与路由",
      tasks: AUXILIARY_OWNED_TASKS.filter((task) => task.category === "collaboration"),
    },
    {
      label: "后台维护与增强",
      tasks: AUXILIARY_OWNED_TASKS.filter(
        (task) => task.category === "automation" || (!task.category && task.group === "advanced"),
      ),
    },
    {
      label: "插件扩展任务",
      tasks: pluginTasks,
    },
  ].filter((group) => group.tasks.length > 0);

  const handleResetOwned = async () => {
    setResetFeedback(null);
    const startGen = getProfileSwitchGeneration();
    const boundProfile = profile;
    const ownedTaskIds = AUXILIARY_OWNED_TASKS.map((task) => task.id);
    try {
      await runSerializedAuxiliaryMutation(boundProfile, ownedTaskIds, async (ctx) => {
        const latestConfig = await fetchProfileConfigDirect(boundProfile);
        const tasksWithExtraBody = AUXILIARY_OWNED_TASKS.filter(
          (task) =>
            task.supportsExtraBody !== false &&
            hasNonEmptyExtraBody(getAuxiliarySlot(latestConfig, task.id).extra_body),
        );
        const extraBodyTaskIds = new Set<string>(tasksWithExtraBody.map((task) => task.id));
        const expectedApiModes = new Map<AuxiliaryTaskId, string>();
        for (const task of AUXILIARY_OWNED_TASKS) {
          if (!task.supportsApiMode) continue;
          const slot = getAuxiliarySlot(latestConfig, task.id);
          const existingApiMode = typeof slot.api_mode === "string" ? slot.api_mode.trim() : "";
          if (existingApiMode && hasAuxiliaryRouteChanged(slot, "auto", "")) {
            expectedApiModes.set(task.id, existingApiMode);
          }
        }

        // T5 guardrail: reset ONLY the background tasks owned by this page and clear inline secrets/extra_body
        // without wiping slot-specific fields like review.api_mode or background_review.enabled.
        const basePatch = buildOwnedAuxiliaryResetPatch();
        const auxiliary = Object.fromEntries(
          Object.entries(basePatch.auxiliary as Record<string, Record<string, unknown>>).map(
            ([taskId, slot]) => {
              const def = AUXILIARY_TASK_BY_ID[taskId as AuxiliaryTaskId];
              return [
                taskId,
                {
                  ...slot,
                  api_key: "",
                  ...(def?.supportsExtraBody !== false
                    ? { extra_body: extraBodyTaskIds.has(taskId) ? "" : {} }
                    : {}),
                },
              ];
            },
          ),
        );
        await patchConfig.mutateAsync({ auxiliary });

        const followUpAuxiliary: Record<string, Record<string, unknown>> = {};
        for (const task of tasksWithExtraBody) {
          if (!ctx.isLatest(task.id)) continue;
          followUpAuxiliary[task.id] = { ...(followUpAuxiliary[task.id] ?? {}), extra_body: {} };
        }
        const concurrentNotices: string[] = [];
        const verifyApiModes = new Map<AuxiliaryTaskId, string>();
        if (expectedApiModes.size > 0) {
          // Independent profile-bound GET cannot be canceled by profile switches (R4 P1-1),
          // and detects concurrent client writes on the settled route (R4 P1-3).
          const postStep1 = await fetchProfileConfigDirect(boundProfile);
          for (const [taskId, existingApiMode] of expectedApiModes.entries()) {
            if (!ctx.isLatest(taskId)) continue;
            const liveSlot = getAuxiliarySlot(postStep1, taskId);
            const liveApiMode = typeof liveSlot.api_mode === "string" ? liveSlot.api_mode.trim() : "";
            if (!isEffectiveAuxiliaryRouteSettled(liveSlot, "auto", "", true)) {
              concurrentNotices.push(
                `${taskId} 已由其他客户端修改（服务商 ${String(liveSlot.provider || "auto")}，协议 ${liveApiMode || "自动"}）`,
              );
              continue;
            }
            if (liveApiMode && liveApiMode !== existingApiMode) {
              concurrentNotices.push(
                `${taskId}.api_mode 已由其他客户端更新为 ${liveApiMode}（已保留最新值，未覆盖为 ${existingApiMode}）`,
              );
              continue;
            }
            verifyApiModes.set(taskId, existingApiMode);
            if (!liveApiMode) {
              followUpAuxiliary[taskId] = {
                ...(followUpAuxiliary[taskId] ?? {}),
                api_mode: existingApiMode,
              };
            }
          }
        }
        if (Object.keys(followUpAuxiliary).length > 0) {
          await patchConfig.mutateAsync({ auxiliary: followUpAuxiliary });
        }
        if (verifyApiModes.size > 0) {
          const readback = await fetchProfileConfigDirect(boundProfile);
          for (const [taskId, expectedMode] of verifyApiModes.entries()) {
            const persistedMode = String(getAuxiliarySlot(readback, taskId).api_mode ?? "").trim();
            if (persistedMode !== expectedMode) {
              throw new Error(
                `批量重置后 ${taskId}.api_mode 未保留：期望 ${expectedMode}，实际回读为 ${persistedMode || "空"}。`,
              );
            }
          }
        }
        if (concurrentNotices.length > 0) {
          if (isScopeActive(startGen)) void refetchConfig?.();
          throw new Error(`批量重置已执行，但检测到并发修改并保留了服务端最新配置：${concurrentNotices.join("；")}。`);
        }
      });

      if (!isScopeActive(startGen)) return;
      setResetFeedback({
        tone: "ok",
        text: `已将本页 ${AUXILIARY_OWNED_TASKS.length} 项后台辅助任务全部重置为自动（不影响视觉与上下文压缩）。`,
      });
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setResetFeedback({
        tone: "err",
        text: formatOperationError(err, "重置辅助模型"),
      });
    }
  };

  return (
    <SectionShell
      title="辅助模型"
      sub={sub}
      tabs={<ModelsHubTabs active="auxiliary" counts={counts} />}
      fitViewport
    >
      {isLoading || !config ? (
        <LoadingState variant="page" label="正在加载辅助模型配置…" />
      ) : (
        <div className={`${s.page} ${s.auxPage}`}>
          <section className={`${s.card} ${s.auxMigratedCard}`}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>由专用页面管理的辅助任务</h3>
                <p className={s.cardSub}>
                  以下能力可在各自页面单独配置，这里展示当前生效的模型。
                </p>
              </div>
            </div>
            <div className={s.auxMigratedGrid}>
              {visibleMigratedLinks.map((item) => (
                <div key={item.id} className={s.auxMigratedItem}>
                  <div className={s.rowText}>
                    <div className={s.rowLabel}>
                      <span>{item.name}</span>
                    </div>
                    <div className={s.rowSub}>
                      当前：{describeAuxiliarySlot(config, item.id)}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    trailingIcon={<CtrlArrowRightIcon size={12} />}
                    onClick={() => navigate(item.to)}
                  >
                    前往「{item.destination}」
                  </Button>
                </div>
              ))}
            </div>
          </section>

          <section className={`${s.card} ${s.auxMainCard}`}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>后台辅助任务（{allOwnedTasks.length} 项）</h3>
                <p className={s.cardSub}>
                  选「自动」时沿用主模型；为高频低成本任务或插件任务指定独立模型可降低开销并隔离失败回退。
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={patchConfig.isPending}
                disabled={patchConfig.isPending || profileBusy}
                onClick={() => void handleResetOwned()}
              >
                全部改回自动
              </Button>
            </div>

            {missingFocusTask ? (
              <Alert
                tone="warn"
                size="sm"
                layout="inline"
                data-testid="aux-missing-focus-alert"
                actions={(
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid="aux-missing-focus-refresh-btn"
                    onClick={handleRefreshAuxiliary}
                  >
                    刷新
                  </Button>
                )}
              >
                未找到辅助模型槽位「{missingFocusTask}」，请确认对应插件已启用并刷新页面；下方当前显示默认任务，请勿误改。
              </Alert>
            ) : null}

            {resetFeedback ? (
              <div
                className={resetFeedback.tone === "ok" ? s.feedbackOk : s.feedbackErr}
                role={resetFeedback.tone === "err" ? "alert" : "status"}
              >
                {resetFeedback.text}
              </div>
            ) : null}

            <div className={s.auxSplit}>
              <div
                className={s.auxListPane}
                data-testid="aux-list-pane"
                role="listbox"
                aria-label="后台辅助任务列表"
              >
                {taskGroups.map((group) => (
                  <div key={group.label} className={s.auxGroup}>
                    <div className={s.sectionHeading}>{group.label}</div>
                    {group.tasks.map((task) => (
                      <button
                        key={task.id}
                        id={`auxiliary-${task.id}`}
                        type="button"
                        role="option"
                        aria-selected={selectedTask === task.id}
                        className={s.auxItem}
                        data-active={selectedTask === task.id ? "true" : undefined}
                        onClick={() => handleSelectTask(task.id)}
                      >
                        <span>{task.name}</span>
                        <span className={s.auxItemVal}>{describeAuxiliarySlot(config, task.id)}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>

              <div className={`${s.card} ${s.auxDetailPane}`} data-testid="aux-detail-pane">
                <div className={s.cardHead}>
                  <div className={s.cardHeadMeta}>
                    <h4 className={s.cardTitle}>{currentDef.name}</h4>
                    <p className={s.cardSub}>{currentDef.description}</p>
                  </div>
                  <div className={s.rowActions}>
                    {currentDef.plugin ? (
                      <span className={s.badge} data-testid="aux-plugin-badge">
                        插件：{currentDef.plugin}
                      </span>
                    ) : null}
                    <span className={s.badge}>{describeAuxiliarySlot(config, currentDef.id)}</span>
                    {currentDef.id === "approval" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => navigate("/security#approval-mode")}
                      >
                        审批模式设置
                      </Button>
                    ) : null}
                  </div>
                </div>
                <AuxiliarySlotEditor
                  key={currentDef.id}
                  taskId={currentDef.id}
                  taskDef={currentDef}
                  mainModelFallback={auxiliaryModelsQuery.data?.main}
                  saveLabel={`保存「${currentDef.name}」`}
                />
              </div>
            </div>
          </section>
        </div>
      )}
    </SectionShell>
  );
}
