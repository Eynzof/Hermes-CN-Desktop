import { useContext, useMemo, useState, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import {
  ChatSearchIcon,
  CtrlCheckIcon,
  ImRefreshIcon,
  SysShieldIcon,
} from "@hermes/icons";
import type { SkillHubResult } from "@hermes/protocol";
import { Alert, Badge, Button, LoadingState } from "@hermes/shared-ui";
import { CatalogItemIcon } from "@/components/catalog";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { invalidateCommandsCatalogCache } from "@/hooks/use-commands-catalog";
import {
  findCnRegistrySource,
  isCnRegistryAvailable,
  useCnSkillsHubCatalog,
  useInstallHubSkill,
  useSkillsHubSources,
} from "@/hooks/use-cn-skills-market";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { isCommunityFeaturesEnabled } from "@/lib/remote-config";
import { explicitProfile } from "@/lib/session-profile";
import { classifyOperationError } from "@/lib/error-normalizer";
import { runSkillHubUninstall } from "@/lib/skill-review";
import { categoryTranslations, translateCategory } from "@/lib/skill-translations";
import { SkillReviewModal, type SkillReviewTarget } from "./skill-review-modal";
import { useSkillHubUpdatesController } from "./skills-updates-bar";
import s from "./cn-skills-market.module.css";

interface InstallFeedback {
  tone: "success" | "warning" | "danger";
  text: string;
  installedSkillName?: string;
}

export interface CnSkillsMarketPanelProps {
  profileOverride?: string | null;
  onOpenInstalledSkill?: (name: string) => void;
  /**
   * Renders the existing external marketplace links:
   * - `"fallback"` when cn-registry is unavailable, errors, or Enterprise/Pure isolated.
   * - `"secondary"` below the native Chinese skills catalog when cn-registry is active.
   */
  renderExternalMarketplaces?: (mode: "fallback" | "secondary") => ReactNode;
}

interface InstalledState {
  identifiers: Set<string>;
  ownersByName: Map<string, Set<string>>;
}

function addNameOwner(map: Map<string, Set<string>>, name: string, identifier: string): void {
  const cleanName = name.trim();
  if (!cleanName || !identifier) return;
  const set = map.get(cleanName) ?? new Set<string>();
  set.add(identifier);
  map.set(cleanName, set);
}

function collectInstalledState(
  sourcesInstalled: Record<string, unknown> | undefined,
  catalogInstalled: Record<string, unknown> | undefined,
): InstalledState {
  const identifiers = new Set<string>();
  const ownersByName = new Map<string, Set<string>>();
  for (const map of [sourcesInstalled, catalogInstalled]) {
    if (!map) continue;
    for (const [key, value] of Object.entries(map)) {
      let resolvedId = key;
      let resolvedName = "";
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.identifier === "string" && record.identifier.trim()) {
          resolvedId = record.identifier.trim();
        }
        if (typeof record.name === "string" && record.name.trim()) {
          resolvedName = record.name.trim();
        }
      }
      if (key) identifiers.add(key);
      if (resolvedId) identifiers.add(resolvedId);
      if (resolvedName && resolvedId) {
        addNameOwner(ownersByName, resolvedName, resolvedId);
      } else if (resolvedId.includes("/")) {
        const slug = resolvedId.slice(resolvedId.lastIndexOf("/") + 1);
        if (slug) addNameOwner(ownersByName, slug, resolvedId);
      }
    }
  }
  return { identifiers, ownersByName };
}

function revocationStatusLabel(action: string | undefined, staleExpired: boolean): string {
  if (action === "disable") {
    return staleExpired
      ? "目录缓存已过期，待联网核验后自动停用"
      : "已自动停用（本地文件未删除）";
  }
  return "安全提醒（未自动停用，请核查）";
}

function CnSkillsMarketPanelScoped({
  targetProfile,
  profileOverride,
  onOpenInstalledSkill,
  renderExternalMarketplaces,
}: CnSkillsMarketPanelProps & { targetProfile: string }) {
  const queryClient = useContext(QueryClientContext);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);
  const [reviewTarget, setReviewTarget] = useState<SkillReviewTarget | null>(null);
  const [feedback, setFeedback] = useState<InstallFeedback | null>(null);
  const updatesCtrl = useSkillHubUpdatesController(targetProfile);

  const sourcesQuery = useSkillsHubSources(profileOverride);
  const sourcesReady = sourcesQuery.isSuccess && !sourcesQuery.isPlaceholderData;
  const cnSource = useMemo(
    () => (sourcesReady ? findCnRegistrySource(sourcesQuery.data) : null),
    [sourcesQuery.data, sourcesReady],
  );
  const cnAvailable = sourcesReady && isCnRegistryAvailable(sourcesQuery.data);

  const catalogQuery = useCnSkillsHubCatalog(search, profileOverride, {
    enabled: cnAvailable,
  });
  const installMutation = useInstallHubSkill(profileOverride);

  const catalogConfirmed = catalogQuery.isSuccess && !catalogQuery.isPlaceholderData;
  const results = useMemo<SkillHubResult[]>(
    () => (cnAvailable ? (catalogQuery.data?.results ?? []) : []),
    [catalogQuery.data, cnAvailable],
  );

  const installedState = useMemo(
    () =>
      collectInstalledState(
        sourcesReady ? sourcesQuery.data?.installed : undefined,
        catalogConfirmed ? catalogQuery.data?.installed : undefined,
      ),
    [catalogConfirmed, catalogQuery.data?.installed, sourcesQuery.data?.installed, sourcesReady],
  );

  const staleExpired = Boolean(
    cnSource?.stale_expired || results.some((item) => item.stale_expired === true),
  );
  const revokedWarnings = cnSource?.revoked ?? [];

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of results) {
      const cat = item.category?.trim() || "general";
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
  }, [results]);

  const effectiveCategory =
    selectedCategory === "all" || categories.some(([cat]) => cat === selectedCategory)
      ? selectedCategory
      : "all";

  const filtered = useMemo(() => {
    if (effectiveCategory === "all") return results;
    return results.filter((item) => (item.category?.trim() || "general") === effectiveCategory);
  }, [effectiveCategory, results]);

  if (!cnAvailable) {
    return <>{renderExternalMarketplaces?.("fallback") ?? null}</>;
  }

  const handleRefresh = () => {
    void Promise.all([sourcesQuery.refetch(), catalogQuery.refetch()]);
  };

  const handleInstall = async (entry: Pick<SkillReviewTarget, "identifier" | "name" | "title">) => {
    if (!cnAvailable || !catalogConfirmed || staleExpired || installingId) return;
    const displayName = entry.title;
    setInstallingId(entry.identifier);
    setFeedback(null);
    try {
      const result = await installMutation.mutateAsync({
        identifier: entry.identifier,
        profile: targetProfile,
      });
      if (result.confirmed) {
        setReviewTarget(null);
        setFeedback({
          tone: "success",
          text: `已安装「${displayName}」，可在「我的技能」中查看与管理。`,
          installedSkillName: entry.name,
        });
      } else {
        setReviewTarget(null);
        setFeedback({
          tone: "warning",
          text: `「${displayName}」的安装结果未确认，请稍后刷新查看。`,
        });
      }
    } catch (error) {
      const formatted = classifyOperationError(error, {
        domain: "operation",
        action: `安装「${displayName}」`,
      }).title;
      setFeedback({
        tone: "danger",
        text: formatted,
      });
      throw new Error(formatted);
    } finally {
      setInstallingId((current) => (current === entry.identifier ? null : current));
    }
  };

  const handleUninstall = async (target: SkillReviewTarget) => {
    if (uninstallingId) return;
    setUninstallingId(target.identifier);
    setFeedback(null);
    try {
      const res = await runSkillHubUninstall(target.name, targetProfile);
      invalidateCommandsCatalogCache();
      updatesCtrl.removeUpdateByName(target.name, target.identifier, targetProfile);
      if (queryClient) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["skills"] }),
          queryClient.invalidateQueries({ queryKey: ["skills-hub"] }),
        ]);
      }
      setReviewTarget(null);
      setFeedback({
        tone: res.confirmed ? "success" : "warning",
        text: res.confirmed
          ? `已从档案「${targetProfile}」卸载「${target.title}」。`
          : `「${target.title}」的卸载请求已提交，结果尚未确认，请稍后刷新查看。`,
      });
    } catch (error) {
      setFeedback({
        tone: "danger",
        text: classifyOperationError(error, {
          domain: "operation",
          action: `卸载「${target.title}」`,
        }).title,
      });
      throw error;
    } finally {
      setUninstallingId((current) => (current === target.identifier ? null : current));
    }
  };

  return (
    <div className={s.root} data-testid="cn-skills-market">
      <PlacementSlot slot="skills.market" requireVerified />

      <header className={s.hero}>
        <div className={s.heroText}>
          <h1 className={s.heroTitle}>中文社区技能市场</h1>
          <p className={s.heroDesc}>
            精选并经签名校验的中文社区技能，点击任意技能即可先审查源码与静态安全扫描结果，再安装到当前档案。
          </p>
        </div>
        <div className={s.heroActions}>
          {typeof cnSource?.count === "number" ? (
            <span className={s.summaryMeta}>共 {cnSource.count} 个精选技能</span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            leadingIcon={<ImRefreshIcon size={12} />}
            loading={sourcesQuery.isFetching || catalogQuery.isFetching}
            disabled={sourcesQuery.isFetching || catalogQuery.isFetching}
            onClick={handleRefresh}
          >
            刷新目录
          </Button>
        </div>
      </header>

      {revokedWarnings.length > 0 ? (
        <Alert
          tone="warning"
          size="sm"
          title="已安装技能安全提醒"
          data-testid="cn-skills-revoked-banner"
        >
          <div>以下已安装技能触发了社区目录安全通知（本地文件均未删除，如需处理请前往「我的技能」）：</div>
          <ul className={s.revokedList}>
            {revokedWarnings.map((item) => (
              <li key={`${item.identifier}:${item.name ?? ""}:${item.action ?? ""}`}>
                <strong>{item.name || item.identifier}</strong>
                {" · "}
                <span>{revocationStatusLabel(item.action, staleExpired)}</span>
                {item.reason_zh ? `：${item.reason_zh}` : ""}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {staleExpired ? (
        <Alert
          tone="warning"
          size="sm"
          title="本地技能目录缓存已过期"
          data-testid="cn-skills-stale-banner"
          actions={(
            <Button
              type="button"
              variant="outline"
              size="xs"
              loading={sourcesQuery.isFetching || catalogQuery.isFetching}
              onClick={handleRefresh}
            >
              联网刷新
            </Button>
          )}
        >
          当前仅可浏览缓存目录，已暂停新技能安装。请联网刷新目录后再执行安装。
        </Alert>
      ) : null}

      {feedback ? (
        <Alert
          tone={feedback.tone}
          size="sm"
          layout="inline"
          actions={(
            <>
              {feedback.installedSkillName && onOpenInstalledSkill ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenInstalledSkill(feedback.installedSkillName!)}
                >
                  前往「我的技能」查看
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setFeedback(null)}
              >
                关闭
              </Button>
            </>
          )}
        >
          {feedback.text}
        </Alert>
      ) : null}

      <div className={s.toolbar}>
        <div className={s.searchInput}>
          <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索中文社区技能名称、简介或标签…"
            aria-label="搜索中文社区技能"
          />
        </div>
      </div>

      {categories.length > 0 ? (
        <div className={s.categoryBar} role="group" aria-label="技能分类筛选">
          <button
            type="button"
            className={s.categoryChip}
            data-active={effectiveCategory === "all"}
            onClick={() => setSelectedCategory("all")}
          >
            全部
            <span className={s.categoryCount}>{results.length}</span>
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
      ) : null}

      {catalogQuery.isLoading ? (
        <LoadingState variant="block" label="正在加载中文社区技能目录…" />
      ) : catalogQuery.isError ? (
        <Alert
          tone="danger"
          size="sm"
          layout="inline"
          title="技能目录加载失败"
          actions={(
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void catalogQuery.refetch()}
            >
              重试
            </Button>
          )}
        >
          {catalogQuery.error instanceof Error ? catalogQuery.error.message : "请稍后重试。"}
        </Alert>
      ) : filtered.length === 0 ? (
        <div className={s.emptyPane}>
          {search.trim()
            ? "没有匹配的中文社区技能，请尝试其他关键词。"
            : "当前目录暂无可浏览技能，可稍后点击「刷新目录」重试。"}
        </div>
      ) : (
        <div className={s.grid} role="list" aria-label="中文社区技能列表">
          {filtered.map((entry) => {
            const title = entry.title_zh?.trim() || entry.name;
            const summary = entry.summary_zh?.trim() || entry.description || "中文社区精选技能";
            const cat = entry.category?.trim() || "general";
            const isBundled = entry.bundled === true;
            const isInstalled = !isBundled && installedState.identifiers.has(entry.identifier);
            const nameOwners = installedState.ownersByName.get(entry.name);
            const hasLocalNameConflict =
              !isBundled &&
              !isInstalled &&
              Boolean(nameOwners && Array.from(nameOwners).some((id) => id !== entry.identifier));
            const isInstallingThis = installingId === entry.identifier;
            const updateEntry =
              updatesCtrl.updatesByIdentifier.get(entry.identifier) ??
              updatesCtrl.updatesByIdentifier.get(entry.name);
            const hasUpdate = isInstalled && Boolean(updateEntry);

            const openReview = () => {
              setReviewTarget({
                identifier: entry.identifier,
                name: entry.name,
                title,
                description: summary,
                source: entry.source || "cn-registry",
                version: entry.version,
                installedVersion: updateEntry?.installed_version ?? (isInstalled ? entry.version : undefined),
                latestVersion: updateEntry?.latest_version ?? entry.version,
                license: entry.license,
                installed: isInstalled,
                hasUpdate,
                bundled: isBundled,
                hasNameConflict: hasLocalNameConflict,
                staleExpired,
              });
            };

            return (
              <article
                key={entry.identifier}
                className={`${s.card} ${s.cardInteractive}`}
                role="listitem"
                data-testid={`cn-skill-card-${entry.name}`}
                onClick={openReview}
              >
                <div className={s.cardHead}>
                  <div className={s.cardIdentity}>
                    <CatalogItemIcon
                      name={entry.name}
                      title={title}
                      description={`${summary} ${entry.description || ""}`.trim()}
                      category={cat}
                      tags={entry.tags}
                      size={40}
                    />
                    <div className={s.cardTitleGroup}>
                      <h2 className={s.cardTitle}>{title}</h2>
                      {title !== entry.name ? (
                        <span className={s.cardId} title={entry.identifier}>
                          {entry.name}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className={s.cardAction} onClick={(e) => e.stopPropagation()}>
                    {isBundled ? (
                      <Badge tone="neutral" variant="soft" size="md">
                        已内置
                      </Badge>
                    ) : hasUpdate ? (
                      <Button
                        type="button"
                        variant="solid"
                        tone="accent"
                        size="sm"
                        aria-label={`审查更新 ${title}`}
                        onClick={openReview}
                      >
                        审查更新
                      </Button>
                    ) : isInstalled ? (
                      <Badge tone="success" variant="soft" size="md">
                        <CtrlCheckIcon size={12} aria-hidden="true" />
                        已安装
                      </Badge>
                    ) : hasLocalNameConflict ? (
                      <Badge
                        tone="warning"
                        variant="soft"
                        size="md"
                        data-testid={`cn-skill-conflict-${entry.name}`}
                        title="当前档案已从其他来源安装同名技能"
                      >
                        同名技能已存在
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={isInstallingThis}
                        disabled={!catalogConfirmed || staleExpired || Boolean(installingId)}
                        leadingIcon={isInstallingThis ? undefined : <SysShieldIcon size={12} />}
                        aria-label={`审查并安装 ${title}`}
                        onClick={openReview}
                      >
                        {isInstallingThis ? "安装中…" : "审查并安装"}
                      </Button>
                    )}
                  </div>
                </div>

                <p className={s.cardDesc}>{summary}</p>

                <div className={s.cardMeta}>
                  <Badge tone="neutral" variant="soft" size="sm">
                    {translateCategory(cat)}
                  </Badge>
                  {entry.version ? (
                    <Badge tone="neutral" variant="soft" size="sm">
                      v{entry.version}
                    </Badge>
                  ) : null}
                  {entry.license ? (
                    <Badge tone="neutral" variant="soft" size="sm">
                      {entry.license}
                    </Badge>
                  ) : null}
                  {entry.tags.slice(0, 3).map((tag) => (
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

      {renderExternalMarketplaces?.("secondary") ?? null}

      <SkillReviewModal
        open={Boolean(reviewTarget)}
        target={reviewTarget}
        profile={targetProfile}
        installing={Boolean(reviewTarget && installingId === reviewTarget.identifier)}
        checkingUpdates={updatesCtrl.checking}
        updating={updatesCtrl.updating}
        uninstalling={Boolean(reviewTarget && uninstallingId === reviewTarget.identifier)}
        onClose={() => setReviewTarget(null)}
        onInstall={(target) => handleInstall(target)}
        onCheckUpdates={() => updatesCtrl.checkUpdates()}
        onApplyUpdate={async () => {
          await updatesCtrl.applyUpdates();
          setReviewTarget(null);
        }}
        onUninstall={(target) => handleUninstall(target)}
      />
    </div>
  );
}

/**
 * Native Chinese Community Skills Store (`CnSkillsMarketPanel`).
 * Fail-closed on Enterprise/Pure builds, resets cleanly on profile changes,
 * and degrades seamlessly to external marketplace cards when Core lacks
 * `cn-registry` or no QueryClient is mounted.
 */
export function CnSkillsMarketPanel(props: CnSkillsMarketPanelProps) {
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useActiveProfileName();
  const targetProfile = explicitProfile(props.profileOverride || activeProfile);

  if (!queryClient || !isCommunityFeaturesEnabled()) {
    return <>{props.renderExternalMarketplaces?.("fallback") ?? null}</>;
  }
  return (
    <CnSkillsMarketPanelScoped
      key={targetProfile}
      targetProfile={targetProfile}
      {...props}
    />
  );
}
