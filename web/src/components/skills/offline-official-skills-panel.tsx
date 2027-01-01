import { useContext, useMemo, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import {
  ChatSearchIcon,
  CtrlCheckIcon,
  ImRefreshIcon,
  SysInfoIcon,
  SysShieldIcon,
} from "@hermes/icons";
import type { OfficialSkillItem } from "@hermes/protocol";
import { Alert, Badge, Button, LoadingState } from "@hermes/shared-ui";
import { CatalogItemIcon } from "@/components/catalog";
import { invalidateCommandsCatalogCache } from "@/hooks/use-commands-catalog";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useInstallOfficialSkill, useOfficialOfflineSkills } from "@/hooks/use-skills";
import { explicitProfile } from "@/lib/session-profile";
import { formatOperationError } from "@/lib/error-normalizer";
import { runSkillHubUninstall } from "@/lib/skill-review";
import {
  categoryTranslations,
  translateCategory,
  translateSkill,
} from "@/lib/skill-translations";
import {
  clearOfflineInstallFeedback,
  offlineInstallKey,
  setOfflineInstallFeedback,
  startOfflineInstallDeduped,
  useOfflineInstallSnapshot,
} from "./offline-official-install-store";
import { formatOfficialSkillInstallError } from "./skill-errors";
import { SkillReviewModal, type SkillReviewTarget } from "./skill-review-modal";
import { useSkillHubUpdatesController } from "./skills-updates-bar";
import s from "./offline-official-skills-panel.module.css";

type InstallFilter = "all" | "available" | "installed";

export interface OfflineOfficialSkillsPanelProps {
  profileOverride?: string | null;
  onOpenInstalledSkill?: (name: string) => void;
}

export function OfflineOfficialSkillsPanel({
  profileOverride,
  onOpenInstalledSkill,
}: OfflineOfficialSkillsPanelProps) {
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useActiveProfileName();
  const targetProfile = explicitProfile(profileOverride || activeProfile);

  const catalogQuery = useOfficialOfflineSkills(profileOverride);
  const installMutation = useInstallOfficialSkill(profileOverride);
  const { inFlightKeys, feedbackByProfile } = useOfflineInstallSnapshot();
  const updatesCtrl = useSkillHubUpdatesController(targetProfile);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<InstallFilter>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [reviewState, setReviewState] = useState<{
    profile: string;
    item: OfficialSkillItem;
    target: SkillReviewTarget;
  } | null>(null);
  const [uninstallingKeys, setUninstallingKeys] = useState<Record<string, true>>({});

  const activeReview =
    reviewState && reviewState.profile === targetProfile ? reviewState : null;

  const skills = useMemo<OfficialSkillItem[]>(
    () => (catalogQuery.data?.supported ? catalogQuery.data.skills : []),
    [catalogQuery.data],
  );

  const installedCount = useMemo(
    () => skills.filter((item) => item.installed).length,
    [skills],
  );
  const availableCount = skills.length - installedCount;

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of skills) {
      const cat = item.category || "general";
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const knownOrder = Object.keys(categoryTranslations);
    return Array.from(counts.entries()).sort(([a], [b]) => {
      const ai = knownOrder.indexOf(a);
      const bi = knownOrder.indexOf(b);
      if (ai === -1 && bi === -1) return a.localeCompare(b);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }, [skills]);

  const effectiveCategory =
    selectedCategory === "all" || categories.some(([cat]) => cat === selectedCategory)
      ? selectedCategory
      : "all";

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter((item) => {
      if (statusFilter === "installed" && !item.installed) return false;
      if (statusFilter === "available" && item.installed) return false;
      const cat = item.category || "general";
      if (effectiveCategory !== "all" && cat !== effectiveCategory) return false;
      if (!q) return true;
      const tr = translateSkill(item.name, item.description);
      const haystack = [
        item.name,
        item.identifier,
        item.description,
        tr.displayName,
        tr.description,
        cat,
        translateCategory(cat),
        ...item.tags,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [effectiveCategory, search, skills, statusFilter]);

  const isInstalling = (identifier: string) =>
    inFlightKeys.has(offlineInstallKey(targetProfile, identifier));

  const handleInstall = async (item: OfficialSkillItem) => {
    const owner = targetProfile;
    const displayName = translateSkill(item.name, item.description).displayName;

    const work = startOfflineInstallDeduped(owner, item.identifier, () =>
      installMutation.mutateAsync({
        identifier: item.identifier,
        profile: owner,
      }),
    );
    if (!work) return;

    clearOfflineInstallFeedback(owner);
    const otherProfile = owner !== explicitProfile(activeProfile);
    try {
      const result = await work;
      setReviewState((prev) =>
        prev && prev.profile === owner && prev.item.identifier === item.identifier ? null : prev,
      );
      setOfflineInstallFeedback(owner, {
        tone: result.already_installed ? "info" : "success",
        text: result.already_installed
          ? otherProfile
            ? `「${displayName}」已在档案「${owner}」中启用。`
            : `「${displayName}」已启用。`
          : otherProfile
            ? `已在档案「${owner}」启用「${displayName}」，可在「我的技能」中管理。`
            : `已启用「${displayName}」，可在「我的技能」中管理。`,
        installedSkillName: result.name || item.name,
      });
    } catch (error) {
      const formatted = formatOfficialSkillInstallError(displayName, error);
      setOfflineInstallFeedback(owner, {
        tone: "danger",
        text: formatted,
      });
      throw new Error(formatted);
    }
  };

  const handleUninstall = async (target: SkillReviewTarget) => {
    const owner = targetProfile;
    const key = `${owner}::${target.identifier}`;
    if (uninstallingKeys[key]) return;
    setUninstallingKeys((prev) => ({ ...prev, [key]: true }));
    clearOfflineInstallFeedback(owner);
    try {
      const res = await runSkillHubUninstall(target.name, owner);
      invalidateCommandsCatalogCache();
      updatesCtrl.removeUpdateByName(target.name, target.identifier, owner);
      if (queryClient) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["skills"] }),
          queryClient.invalidateQueries({ queryKey: ["skills-hub"] }),
        ]);
      } else {
        void catalogQuery.refetch();
      }
      setReviewState((prev) =>
        prev && prev.profile === owner && prev.target.identifier === target.identifier ? null : prev,
      );
      setOfflineInstallFeedback(owner, {
        tone: res.confirmed ? "success" : "info",
        text: res.confirmed
          ? `已从档案「${owner}」卸载「${target.title}」。`
          : `「${target.title}」的卸载请求已提交，请稍后刷新查看。`,
      });
    } catch (error) {
      setOfflineInstallFeedback(owner, {
        tone: "danger",
        text: formatOperationError(error, `卸载「${target.title}」`),
      });
      throw error;
    } finally {
      setUninstallingKeys((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const visibleFeedback = feedbackByProfile.get(targetProfile) ?? null;

  return (
    <section className={s.page} aria-label="官方技能库" data-tour="skills-official-hub">
      <header className={s.hero}>
        <div className={s.heroText}>
          <h1 className={s.heroTitle}>官方技能库</h1>
          <p className={s.heroDesc}>
            随应用附带的官方扩展技能，点击任意技能即可先审查源码与静态安全扫描报告，再启用到当前档案。
          </p>
        </div>
        <div className={s.heroActions}>
          {catalogQuery.data?.supported ? (
            <span className={s.summaryMeta}>
              共 {skills.length} 个 · 已启用 {installedCount} 个
            </span>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void catalogQuery.refetch()}
            disabled={catalogQuery.isFetching}
            loading={catalogQuery.isFetching}
            leadingIcon={<ImRefreshIcon size={12} />}
          >
            刷新目录
          </Button>
        </div>
      </header>

      {visibleFeedback ? (
        <Alert
          tone={visibleFeedback.tone}
          size="sm"
          layout="inline"
          actions={(
            <>
              {visibleFeedback.installedSkillName && onOpenInstalledSkill ? (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenInstalledSkill(visibleFeedback.installedSkillName!)}
                >
                  前往「我的技能」查看
                </Button>
              ) : null}
              <Button variant="ghost" size="xs" onClick={() => clearOfflineInstallFeedback(targetProfile)}>
                关闭
              </Button>
            </>
          )}
        >
          {visibleFeedback.text}
        </Alert>
      ) : null}

      {catalogQuery.isLoading ? (
        <LoadingState variant="block" label="正在读取官方技能目录…" />
      ) : catalogQuery.isError ? (
        <Alert
          tone="danger"
          size="md"
          layout="inline"
          title="官方技能目录加载失败"
          actions={(
            <Button
              variant="outline"
              size="sm"
              loading={catalogQuery.isFetching}
              onClick={() => void catalogQuery.refetch()}
            >
              重试
            </Button>
          )}
        >
          {catalogQuery.error instanceof Error ? catalogQuery.error.message : "读取目录失败，请稍后重试。"}
        </Alert>
      ) : catalogQuery.data?.supported === false ? (
        <Alert
          tone="info"
          size="md"
          icon={<SysInfoIcon size={16} />}
          title="当前内核版本暂不支持官方技能库"
        >
          请先升级内核，升级后即可在此一键启用官方技能。现有的「内置技能」和「我的技能」不受影响。
        </Alert>
      ) : skills.length === 0 ? (
        <div className={s.emptyPane}>
          暂无可启用的官方技能，请稍后点击「刷新目录」重试。
        </div>
      ) : (
        <>
          <div className={s.toolbar}>
            <div className={s.searchInput}>
              <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
              <input
                type="search"
                placeholder="搜索官方技能…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="搜索官方技能"
              />
            </div>
            <div className={s.seg} role="group" aria-label="启用状态筛选">
              <button
                type="button"
                data-active={statusFilter === "all"}
                onClick={() => setStatusFilter("all")}
              >
                全部 {skills.length}
              </button>
              <button
                type="button"
                data-active={statusFilter === "available"}
                onClick={() => setStatusFilter("available")}
              >
                未启用 {availableCount}
              </button>
              <button
                type="button"
                data-active={statusFilter === "installed"}
                onClick={() => setStatusFilter("installed")}
              >
                已启用 {installedCount}
              </button>
            </div>
          </div>

          <div className={s.categoryBar} role="group" aria-label="分类筛选">
            <button
              type="button"
              className={s.categoryChip}
              data-active={effectiveCategory === "all"}
              onClick={() => setSelectedCategory("all")}
            >
              全部分类
              <span className={s.categoryCount}>{skills.length}</span>
            </button>
            {categories.map(([cat, count]) => (
              <button
                key={cat}
                type="button"
                className={s.categoryChip}
                data-active={effectiveCategory === cat}
                onClick={() => setSelectedCategory(cat)}
              >
                {translateCategory(cat)}
                <span className={s.categoryCount}>{count}</span>
              </button>
            ))}
          </div>

          {filtered.length === 0 ? (
            <div className={s.emptyPane}>没有匹配的官方技能，请调整搜索关键词或分类筛选。</div>
          ) : (
            <div className={s.grid} role="list" aria-label="官方技能列表">
              {filtered.map((item) => {
                const tr = translateSkill(item.name, item.description);
                const installing = isInstalling(item.identifier);
                const cat = item.category || "general";
                const updateEntry =
                  updatesCtrl.updatesByIdentifier.get(item.identifier) ??
                  updatesCtrl.updatesByIdentifier.get(item.name);
                const hasUpdate = Boolean(item.installed && updateEntry);
                const openReview = () => {
                  setReviewState({
                    profile: targetProfile,
                    item,
                    target: {
                      identifier: item.identifier,
                      name: item.name,
                      title: tr.displayName,
                      description: tr.description || item.description,
                      source: item.source || "official",
                      installedVersion: updateEntry?.installed_version,
                      latestVersion: updateEntry?.latest_version,
                      installed: Boolean(item.installed),
                      hasUpdate,
                    },
                  });
                };

                return (
                  <article
                    key={item.identifier}
                    className={`${s.card} ${s.cardInteractive}`}
                    role="listitem"
                    onClick={openReview}
                  >
                    <div className={s.cardHead}>
                      <div className={s.cardIdentity}>
                        <CatalogItemIcon
                          name={item.name}
                          title={tr.displayName}
                          description={`${tr.description} ${item.description}`.trim()}
                          category={cat}
                          tags={item.tags}
                          size={40}
                        />
                        <div className={s.cardTitleGroup}>
                          <h2 className={s.cardTitle}>{tr.displayName}</h2>
                          {tr.displayName !== item.name ? (
                            <span className={s.cardId} title={item.identifier}>
                              {item.name}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className={s.cardAction} onClick={(e) => e.stopPropagation()}>
                        {hasUpdate ? (
                          <Button
                            variant="solid"
                            tone="accent"
                            size="sm"
                            aria-label={`审查更新 ${item.name}`}
                            onClick={openReview}
                          >
                            审查更新
                          </Button>
                        ) : item.installed ? (
                          <Badge tone="success" variant="soft" size="md">
                            <CtrlCheckIcon size={12} aria-hidden="true" />
                            已启用
                          </Badge>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            loading={installing}
                            disabled={installing}
                            leadingIcon={installing ? undefined : <SysShieldIcon size={12} />}
                            aria-label={`审查并安装 ${item.name}`}
                            onClick={openReview}
                          >
                            {installing ? "启用中…" : "审查并安装"}
                          </Button>
                        )}
                      </div>
                    </div>
                    <p className={s.cardDesc}>{tr.description || "官方扩展技能"}</p>
                    <div className={s.cardMeta}>
                      <Badge tone="neutral" variant="soft" size="sm">
                        {translateCategory(cat)}
                      </Badge>
                      {item.tags.slice(0, 3).map((tag) => (
                        <span key={tag} className={s.tag}>
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      <SkillReviewModal
        key={targetProfile}
        open={Boolean(activeReview)}
        target={activeReview?.target ?? null}
        profile={targetProfile}
        installing={Boolean(activeReview && isInstalling(activeReview.item.identifier))}
        checkingUpdates={updatesCtrl.checking}
        updating={updatesCtrl.updating}
        uninstalling={Boolean(
          activeReview &&
            uninstallingKeys[`${targetProfile}::${activeReview.target.identifier}`],
        )}
        onClose={() => setReviewState(null)}
        onInstall={() => (activeReview ? handleInstall(activeReview.item) : undefined)}
        onCheckUpdates={() => updatesCtrl.checkUpdates()}
        onApplyUpdate={async () => {
          await updatesCtrl.applyUpdates();
          setReviewState(null);
        }}
        onUninstall={(target) => handleUninstall(target)}
      />
    </section>
  );
}
