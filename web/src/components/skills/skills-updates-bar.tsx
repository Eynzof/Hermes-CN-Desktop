import { useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { ImRefreshIcon } from "@hermes/icons";
import { Alert, Button } from "@hermes/shared-ui";
import { invalidateCommandsCatalogCache } from "@/hooks/use-commands-catalog";
import { explicitProfile } from "@/lib/session-profile";
import {
  fetchSkillHubUpdates,
  isUnsupportedSkillReviewEndpointError,
  runSkillHubUninstall,
  runSkillHubUpdate,
  type SkillHubUpdateItem,
} from "@/lib/skill-review";
import { SkillReviewModal, type SkillReviewTarget } from "./skill-review-modal";
import s from "./skills-updates-bar.module.css";

export interface SkillUpdatesFeedback {
  tone: "info" | "success" | "warning" | "danger";
  text: string;
}

interface ProfileUpdatesSlice {
  updates: SkillHubUpdateItem[];
  checking: boolean;
  updating: boolean;
  uninstallingId: string | null;
  feedback: SkillUpdatesFeedback | null;
}

const EMPTY_SLICE: ProfileUpdatesSlice = {
  updates: [],
  checking: false,
  updating: false,
  uninstallingId: null,
  feedback: null,
};

const listeners = new Set<() => void>();
const stateByProfile = new Map<string, ProfileUpdatesSlice>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function readProfileSlice(profile: string): ProfileUpdatesSlice {
  return stateByProfile.get(explicitProfile(profile)) ?? EMPTY_SLICE;
}

function updateProfileSlice(
  profile: string,
  updater: (prev: ProfileUpdatesSlice) => ProfileUpdatesSlice,
): void {
  const key = explicitProfile(profile);
  const prev = stateByProfile.get(key) ?? EMPTY_SLICE;
  stateByProfile.set(key, updater(prev));
  emit();
}

export function __resetSkillHubUpdatesStoreForTests(): void {
  stateByProfile.clear();
  emit();
}

export function useSkillHubUpdatesController(profile: string) {
  const targetProfile = explicitProfile(profile);
  const queryClient = useContext(QueryClientContext);
  const slice = useSyncExternalStore(
    subscribe,
    () => readProfileSlice(targetProfile),
    () => EMPTY_SLICE,
  );

  const updatesByIdentifier = useMemo(() => {
    const map = new Map<string, SkillHubUpdateItem>();
    for (const item of slice.updates) {
      map.set(item.identifier, item);
      map.set(item.name, item);
    }
    return map;
  }, [slice.updates]);

  const checkUpdates = useCallback(async () => {
    const owner = targetProfile;
    if (readProfileSlice(owner).checking) return;
    updateProfileSlice(owner, (prev) => ({ ...prev, checking: true, feedback: null }));
    try {
      const updates = await fetchSkillHubUpdates(owner);
      updateProfileSlice(owner, (prev) => ({
        ...prev,
        checking: false,
        updates,
        feedback:
          updates.length === 0
            ? { tone: "success", text: "检查完成：当前档案已安装的扩展技能均为最新版本。" }
            : null,
      }));
    } catch (error) {
      const unsupported = isUnsupportedSkillReviewEndpointError(error);
      updateProfileSlice(owner, (prev) => ({
        ...prev,
        checking: false,
        feedback: unsupported
          ? { tone: "info", text: "当前内核版本暂不支持在线检查技能更新，请升级内核后再试。" }
          : {
              tone: "danger",
              text: `检查技能更新失败：${error instanceof Error ? error.message : "请稍后重试。"}`,
            },
      }));
    }
  }, [targetProfile]);

  const applyUpdates = useCallback(async () => {
    const owner = targetProfile;
    if (readProfileSlice(owner).updating) return;
    const expectedCount = readProfileSlice(owner).updates.length;
    updateProfileSlice(owner, (prev) => ({ ...prev, updating: true, feedback: null }));
    try {
      const res = await runSkillHubUpdate(owner);
      invalidateCommandsCatalogCache();
      if (queryClient) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["skills"] }),
          queryClient.invalidateQueries({ queryKey: ["skills-hub"] }),
        ]);
      }
      updateProfileSlice(owner, (prev) => ({
        ...prev,
        updating: false,
        updates: res.confirmed ? [] : prev.updates,
        feedback: res.confirmed
          ? {
              tone: "success",
              text:
                expectedCount > 0
                  ? `已完成 ${expectedCount} 个已安装技能的更新，新版本将在下次对话生效。`
                  : "已完成技能更新，新版本将在下次对话生效。",
            }
          : {
              tone: "warning",
              text: "技能更新请求已提交，结果尚未确认，请稍后刷新查看。",
            },
      }));
    } catch (error) {
      updateProfileSlice(owner, (prev) => ({
        ...prev,
        updating: false,
        feedback: {
          tone: "danger",
          text: `更新技能失败：${error instanceof Error ? error.message : "请稍后重试。"}`,
        },
      }));
    }
  }, [queryClient, targetProfile]);

  const uninstallSkill = useCallback(
    async (target: Pick<SkillReviewTarget, "identifier" | "name" | "title">) => {
      const owner = targetProfile;
      if (readProfileSlice(owner).uninstallingId) return;
      updateProfileSlice(owner, (prev) => ({
        ...prev,
        uninstallingId: target.identifier,
        feedback: null,
      }));
      try {
        const res = await runSkillHubUninstall(target.name, owner);
        invalidateCommandsCatalogCache();
        if (queryClient) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["skills"] }),
            queryClient.invalidateQueries({ queryKey: ["skills-hub"] }),
          ]);
        }
        updateProfileSlice(owner, (prev) => ({
          ...prev,
          uninstallingId:
            prev.uninstallingId === target.identifier ? null : prev.uninstallingId,
          updates: prev.updates.filter(
            (item) => item.name !== target.name && item.identifier !== target.identifier,
          ),
          feedback: res.confirmed
            ? {
                tone: "success",
                text: `已从档案「${owner}」卸载「${target.title}」。`,
              }
            : {
                tone: "warning",
                text: `「${target.title}」的卸载结果尚未确认，请稍后刷新查看。`,
              },
        }));
      } catch (error) {
        updateProfileSlice(owner, (prev) => ({
          ...prev,
          uninstallingId:
            prev.uninstallingId === target.identifier ? null : prev.uninstallingId,
          feedback: {
            tone: "danger",
            text: `卸载「${target.title}」失败：${error instanceof Error ? error.message : "请稍后重试。"}`,
          },
        }));
        throw error;
      }
    },
    [queryClient, targetProfile],
  );

  const clearFeedback = useCallback(() => {
    updateProfileSlice(targetProfile, (prev) => ({ ...prev, feedback: null }));
  }, [targetProfile]);

  const removeUpdateByName = useCallback(
    (name: string, identifier?: string, ownerProfile?: string) => {
      const owner = explicitProfile(ownerProfile || targetProfile);
      updateProfileSlice(owner, (prev) => ({
        ...prev,
        updates: prev.updates.filter(
          (item) => item.name !== name && (!identifier || item.identifier !== identifier),
        ),
      }));
    },
    [targetProfile],
  );

  return {
    updates: slice.updates,
    updatesByIdentifier,
    checking: slice.checking,
    updating: slice.updating,
    uninstalling: Boolean(slice.uninstallingId),
    uninstallingId: slice.uninstallingId,
    feedback: slice.feedback,
    checkUpdates,
    applyUpdates,
    uninstallSkill,
    clearFeedback,
    removeUpdateByName,
  };
}

export function SkillsUpdatesTrigger({ profile }: { profile: string }) {
  const { updates, checking, updating, checkUpdates } = useSkillHubUpdatesController(profile);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={checking}
      disabled={checking || updating}
      leadingIcon={checking ? undefined : <ImRefreshIcon size={12} />}
      onClick={() => void checkUpdates()}
      data-testid="skills-check-updates-btn"
    >
      检查更新
      {updates.length > 0 ? (
        <span className={s.updatesCountBadge} data-testid="skills-updates-count">
          {updates.length}
        </span>
      ) : null}
    </Button>
  );
}

export function SkillsUpdatesBanner({
  profile,
  onUpdated,
  onUninstalled,
}: {
  profile: string;
  onUpdated?: () => void;
  onUninstalled?: () => void;
}) {
  const targetProfile = explicitProfile(profile);
  const {
    updates,
    checking,
    updating,
    uninstallingId,
    feedback,
    checkUpdates,
    applyUpdates,
    uninstallSkill,
    clearFeedback,
  } = useSkillHubUpdatesController(targetProfile);
  const [reviewState, setReviewState] = useState<{
    profile: string;
    target: SkillReviewTarget;
  } | null>(null);

  const activeTarget =
    reviewState && reviewState.profile === targetProfile ? reviewState.target : null;

  if (updates.length === 0 && !feedback && !activeTarget) return null;
  const first = updates[0];

  return (
    <>
      {updates.length > 0 || feedback ? (
        <div className={s.scopeRail}>
          {updates.length > 0 && first ? (
            <Alert
              tone="info"
              size="sm"
              layout="inline"
              data-testid="skills-updates-banner"
              actions={(
                <div className={s.bannerActions}>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={updating}
                    onClick={() =>
                      setReviewState({
                        profile: targetProfile,
                        target: {
                          identifier: first.identifier,
                          name: first.name,
                          title: first.name,
                          source: first.source || "official",
                          installedVersion: first.installed_version,
                          latestVersion: first.latest_version,
                          installed: true,
                          hasUpdate: true,
                        },
                      })
                    }
                  >
                    审查更新
                  </Button>
                  <Button
                    type="button"
                    variant="solid"
                    tone="accent"
                    size="xs"
                    loading={updating}
                    disabled={updating}
                    onClick={() =>
                      void applyUpdates().then(() => {
                        onUpdated?.();
                      })
                    }
                  >
                    一键更新
                  </Button>
                </div>
              )}
            >
              检测到 {updates.length} 个已安装技能有可用更新：「{first.name}」
              {first.installed_version && first.latest_version
                ? `可从 v${first.installed_version} 更新至 v${first.latest_version}`
                : "有新版本可更新"}
              。
            </Alert>
          ) : null}

          {feedback ? (
            <Alert
              tone={feedback.tone}
              size="sm"
              layout="inline"
              data-testid="skills-updates-feedback"
              actions={(
                <Button type="button" variant="ghost" size="xs" onClick={clearFeedback}>
                  关闭
                </Button>
              )}
            >
              {feedback.text}
            </Alert>
          ) : null}
        </div>
      ) : null}

      <SkillReviewModal
        key={targetProfile}
        open={Boolean(activeTarget)}
        target={activeTarget}
        profile={targetProfile}
        checkingUpdates={checking}
        updating={updating}
        uninstalling={Boolean(activeTarget && uninstallingId === activeTarget.identifier)}
        onClose={() => setReviewState(null)}
        onCheckUpdates={() => checkUpdates()}
        onApplyUpdate={async () => {
          const owner = targetProfile;
          await applyUpdates();
          setReviewState((prev) => (prev && prev.profile === owner ? null : prev));
          onUpdated?.();
        }}
        onUninstall={async (target) => {
          const owner = targetProfile;
          await uninstallSkill(target);
          setReviewState((prev) =>
            prev && prev.profile === owner && prev.target.identifier === target.identifier
              ? null
              : prev,
          );
          onUninstalled?.();
        }}
      />
    </>
  );
}

export async function openSkillsDirectoryPath(
  userSkillsPath: string | null,
): Promise<{ tone: "ok" | "error"; text: string } | null> {
  if (!userSkillsPath) {
    return { tone: "error", text: "还没读到当前档案的目录，请刷新后重试。" };
  }
  if (!window.hermesDesktop?.openWorkspacePath) {
    return { tone: "error", text: "网页版无法打开本机目录，请在桌面端操作。" };
  }
  try {
    const result = await window.hermesDesktop.openWorkspacePath({ path: userSkillsPath });
    if (!result.ok) {
      return {
        tone: "error",
        text: result.body || result.statusText || "没能打开技能目录。",
      };
    }
    return null;
  } catch (error) {
    return {
      tone: "error",
      text: error instanceof Error ? error.message : "没能打开技能目录。",
    };
  }
}

export interface SkillsStatusBannersProps {
  tab: string;
  visibleToggleErrors: ReadonlyArray<{ key: string; message: string }>;
  visibleLockErrors: ReadonlyArray<{ key: string; message: string }>;
  onDismissToggleAndLockErrors: () => void;
  userActionMessage: { tone: "ok" | "error"; text: string } | null;
  canOpenSkillsDir: boolean;
  onOpenUserSkillsDir: () => void;
  onDismissUserActionMessage: () => void;
  showStaleListError: boolean;
  listError: unknown;
  isFetching: boolean;
  onRetryList: () => void;
}

export function SkillsStatusBanners({
  tab,
  visibleToggleErrors,
  visibleLockErrors,
  onDismissToggleAndLockErrors,
  userActionMessage,
  canOpenSkillsDir,
  onOpenUserSkillsDir,
  onDismissUserActionMessage,
  showStaleListError,
  listError,
  isFetching,
  onRetryList,
}: SkillsStatusBannersProps) {
  const showToggleLock =
    (visibleToggleErrors.length > 0 || visibleLockErrors.length > 0) &&
    (tab === "builtin" || tab === "user");
  const showUserMsg = tab === "user" && Boolean(userActionMessage);
  const showListErr = showStaleListError && (tab === "builtin" || tab === "user");

  if (!showToggleLock && !showUserMsg && !showListErr) return null;

  return (
    <div className={s.scopeRail}>
      {showToggleLock ? (
        <Alert
          tone="error"
          size="sm"
          layout="inline"
          actions={(
            <Button type="button" variant="ghost" size="xs" onClick={onDismissToggleAndLockErrors}>
              关闭
            </Button>
          )}
        >
          {visibleToggleErrors.map((entry) => (
            <div key={entry.key}>{entry.message}</div>
          ))}
          {visibleLockErrors.map((entry) => (
            <div key={entry.key}>{entry.message}</div>
          ))}
        </Alert>
      ) : null}

      {showUserMsg && userActionMessage ? (
        <Alert
          tone={userActionMessage.tone}
          size="sm"
          layout="inline"
          actions={(
            <div className={s.bannerActions}>
              {userActionMessage.tone === "ok" && canOpenSkillsDir ? (
                <Button type="button" variant="outline" size="xs" onClick={onOpenUserSkillsDir}>
                  打开技能目录
                </Button>
              ) : null}
              <Button type="button" variant="ghost" size="xs" onClick={onDismissUserActionMessage}>
                关闭
              </Button>
            </div>
          )}
        >
          {userActionMessage.text}
        </Alert>
      ) : null}

      {showListErr ? (
        <Alert
          tone="error"
          size="sm"
          layout="inline"
          role="alert"
          actions={(
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isFetching}
              loading={isFetching}
              onClick={onRetryList}
            >
              重试
            </Button>
          )}
        >
          技能列表刷新失败：{listError instanceof Error ? listError.message : "未知错误"}
        </Alert>
      ) : null}
    </div>
  );
}
