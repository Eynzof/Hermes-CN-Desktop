import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import { CtrlArrowRightIcon } from "@hermes/icons";
import { Button, LoadingState } from "@hermes/shared-ui";
import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  AUXILIARY_MIGRATED_TASK_LINKS,
  AUXILIARY_OWNED_TASKS,
  AUXILIARY_TASK_BY_ID,
  buildOwnedAuxiliaryResetPatch,
  describeAuxiliarySlot,
  getAuxiliarySlot,
  hasNonEmptyExtraBody,
} from "@/lib/auxiliary-config";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import type { AuxiliaryTaskId } from "./settings-models-constants";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

function ownedTaskFromLocation(search: string, hash: string): AuxiliaryTaskId | null {
  const params = new URLSearchParams(search);
  const rawFocus = params.get("focus")?.trim() || params.get("task")?.trim() || "";
  const rawSection = params.get("section")?.trim() || "";
  const fromQuery = rawFocus
    || (rawSection.startsWith("auxiliary-") ? rawSection.slice("auxiliary-".length).trim() : "");
  const fromHashMatch = hash.match(/^#auxiliary-(.+)$/);
  const candidate = (fromQuery || fromHashMatch?.[1]?.trim() || "") as AuxiliaryTaskId;
  if (!candidate) return null;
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
  const { data: config, isLoading } = useConfig(true, profile);
  const patchConfig = usePatchConfig(profile);

  const [selectedTask, setSelectedTask] = useState<AuxiliaryTaskId>(
    () => ownedTaskFromLocation(search, hash) ?? AUXILIARY_OWNED_TASKS[0].id,
  );
  const [resetFeedback, setResetFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    const target = ownedTaskFromLocation(search, hash);
    if (!target) return;
    setSelectedTask(target);
    if (isLoading || !config || typeof window === "undefined") return;
    const rafHandle = window.requestAnimationFrame(() => {
      const el = document.getElementById(`auxiliary-${target}`);
      if (!el) return;
      el.scrollIntoView?.({ behavior: "smooth", block: "center" });
      el.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafHandle);
  }, [config, hash, isLoading, search]);

  const visibleMigratedLinks = AUXILIARY_MIGRATED_TASK_LINKS.filter((item) => item.id !== "web_extract");
  const currentDef = AUXILIARY_TASK_BY_ID[selectedTask] ?? AUXILIARY_OWNED_TASKS[0];
  const commonTasks = AUXILIARY_OWNED_TASKS.filter((task) => task.group === "common");
  const advancedTasks = AUXILIARY_OWNED_TASKS.filter((task) => task.group === "advanced");

  const handleResetOwned = async () => {
    setResetFeedback(null);
    const startGen = getProfileSwitchGeneration();
    const tasksWithExtraBody = AUXILIARY_OWNED_TASKS.filter((task) =>
      hasNonEmptyExtraBody(getAuxiliarySlot(config, task.id).extra_body),
    );
    const extraBodyTaskIds = new Set<string>(tasksWithExtraBody.map((task) => task.id));
    try {
      // T5 guardrail: reset ONLY the background tasks owned by this page and clear inline secrets/extra_body.
      const basePatch = buildOwnedAuxiliaryResetPatch();
      const auxiliary = Object.fromEntries(
        Object.entries(basePatch.auxiliary as Record<string, Record<string, unknown>>).map(
          ([taskId, slot]) => [
            taskId,
            { ...slot, api_key: "", extra_body: extraBodyTaskIds.has(taskId) ? "" : {} },
          ],
        ),
      );
      await patchConfig.mutateAsync({ auxiliary });
      if (!isSameProfileScope(startGen)) return;
      if (tasksWithExtraBody.length > 0) {
        const restoreEmptyExtraBody = Object.fromEntries(
          tasksWithExtraBody.map((task) => [task.id, { extra_body: {} }]),
        );
        await patchConfig.mutateAsync({ auxiliary: restoreEmptyExtraBody });
      }
      if (!isScopeActive(startGen)) return;
      setResetFeedback({
        tone: "ok",
        text: `已将本页 ${AUXILIARY_OWNED_TASKS.length} 项后台辅助任务全部重置为自动（不影响视觉与上下文压缩）。`,
      });
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setResetFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "重置失败",
      });
    }
  };

  return (
    <SectionShell title="模型" sub={sub} tabs={<ModelsHubTabs active="auxiliary" counts={counts} />}>
      {isLoading || !config ? (
        <LoadingState variant="page" label="正在加载辅助模型配置…" />
      ) : (
        <div className={s.page}>
          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>由专用页面管理的辅助任务</h3>
                <p className={s.cardSub}>
                  以下 {visibleMigratedLinks.length} 项已合并至各自对应的能力页中统一配置，这里仅展示当前生效状态。
                </p>
              </div>
            </div>
            <div>
              {visibleMigratedLinks.map((item) => (
                <div key={item.id} className={s.row}>
                  <div className={s.rowText}>
                    <div className={s.rowLabel}>
                      <span>{item.name}</span>
                      <code className={s.mono}>{item.configKeys}</code>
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

          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>后台辅助任务（{AUXILIARY_OWNED_TASKS.length} 项）</h3>
                <p className={s.cardSub}>
                  选「自动」时沿用主模型；为高频低成本任务指定独立模型可降低开销并加快响应。
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={patchConfig.isPending}
                onClick={() => void handleResetOwned()}
              >
                全部改回自动（仅本页 {AUXILIARY_OWNED_TASKS.length} 项）
              </Button>
            </div>

            {resetFeedback ? (
              <div
                className={resetFeedback.tone === "ok" ? s.feedbackOk : s.feedbackErr}
                role={resetFeedback.tone === "err" ? "alert" : "status"}
              >
                {resetFeedback.text}
              </div>
            ) : null}

            <div className={s.auxSplit}>
              <div className={s.auxList} role="listbox" aria-label="后台辅助任务列表">
                <div className={s.sectionHeading}>常用任务</div>
                {commonTasks.map((task) => (
                  <button
                    key={task.id}
                    id={`auxiliary-${task.id}`}
                    type="button"
                    role="option"
                    aria-selected={selectedTask === task.id}
                    className={s.auxItem}
                    data-active={selectedTask === task.id ? "true" : undefined}
                    onClick={() => setSelectedTask(task.id)}
                  >
                    <span>{task.name}</span>
                    <span className={s.auxItemVal}>{describeAuxiliarySlot(config, task.id)}</span>
                  </button>
                ))}
                <div className={s.sectionHeading} style={{ marginTop: 8 }}>看板与维护</div>
                {advancedTasks.map((task) => (
                  <button
                    key={task.id}
                    id={`auxiliary-${task.id}`}
                    type="button"
                    role="option"
                    aria-selected={selectedTask === task.id}
                    className={s.auxItem}
                    data-active={selectedTask === task.id ? "true" : undefined}
                    onClick={() => setSelectedTask(task.id)}
                  >
                    <span>{task.name}</span>
                    <span className={s.auxItemVal}>{describeAuxiliarySlot(config, task.id)}</span>
                  </button>
                ))}
              </div>

              <div className={s.card}>
                <div className={s.cardHead}>
                  <div className={s.cardHeadMeta}>
                    <h4 className={s.cardTitle}>{currentDef.name}</h4>
                    <p className={s.cardSub}>{currentDef.description}</p>
                  </div>
                  <div className={s.rowActions}>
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
