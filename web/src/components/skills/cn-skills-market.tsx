import { useContext, useMemo, useState, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import {
  ChatSearchIcon,
  CtrlCheckIcon,
  CtrlPlusIcon,
  ImRefreshIcon,
} from "@hermes/icons";
import type { SkillHubResult } from "@hermes/protocol";
import { Alert, Badge, Button, LoadingState } from "@hermes/shared-ui";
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
import { categoryTranslations, translateCategory } from "@/lib/skill-translations";
import s from "./cn-skills-market.module.css";

interface InstallFeedback {
  tone: "success" | "danger";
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

function collectInstalledIdentifiers(
  sourcesInstalled: Record<string, unknown> | undefined,
  catalogInstalled: Record<string, unknown> | undefined,
): { identifiers: Set<string>; names: Set<string> } {
  const identifiers = new Set<string>();
  const names = new Set<string>();
  for (const map of [sourcesInstalled, catalogInstalled]) {
    if (!map) continue;
    for (const [key, value] of Object.entries(map)) {
      if (key) identifiers.add(key);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.identifier === "string" && record.identifier) {
          identifiers.add(record.identifier);
        }
        if (typeof record.name === "string" && record.name) {
          names.add(record.name);
        }
      }
    }
  }
  return { identifiers, names };
}

function CnSkillsMarketPanelActive({
  profileOverride,
  onOpenInstalledSkill,
  renderExternalMarketplaces,
}: CnSkillsMarketPanelProps) {
  const activeProfile = useActiveProfileName();
  const targetProfile = explicitProfile(profileOverride || activeProfile);

  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<InstallFeedback | null>(null);

  const sourcesQuery = useSkillsHubSources(profileOverride);
  const cnSource = useMemo(
    () => findCnRegistrySource(sourcesQuery.data),
    [sourcesQuery.data],
  );
  const cnAvailable = isCnRegistryAvailable(sourcesQuery.data);

  const catalogQuery = useCnSkillsHubCatalog(search, profileOverride, {
    enabled: cnAvailable,
  });
  const installMutation = useInstallHubSkill(profileOverride);

  const results = useMemo<SkillHubResult[]>(
    () => catalogQuery.data?.results ?? [],
    [catalogQuery.data],
  );

  const installedSet = useMemo(
    () =>
      collectInstalledIdentifiers(
        sourcesQuery.data?.installed,
        catalogQuery.data?.installed,
      ),
    [catalogQuery.data?.installed, sourcesQuery.data?.installed],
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

  const handleInstall = async (entry: SkillHubResult) => {
    if (staleExpired || installingId) return;
    const displayName = entry.title_zh?.trim() || entry.name;
    setInstallingId(entry.identifier);
    setFeedback(null);
    try {
      await installMutation.mutateAsync({
        identifier: entry.identifier,
        profile: targetProfile,
      });
      setFeedback({
        tone: "success",
        text: `已安装「${displayName}」，可在「我的技能」中查看与管理。`,
        installedSkillName: entry.name,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "请稍后重试。";
      setFeedback({
        tone: "danger",
        text: `安装「${displayName}」失败：${detail}`,
      });
    } finally {
      setInstallingId((current) => (current === entry.identifier ? null : current));
    }
  };

  return (
    <div className={s.root} data-testid="cn-skills-market">
      <header className={s.hero}>
        <div className={s.heroText}>
          <h1 className={s.heroTitle}>中文社区技能市场</h1>
          <p className={s.heroDesc}>
            精选并经签名校验的中文社区技能，支持实时搜索与一键安装到当前档案。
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
          title="部分已安装技能已被社区撤回"
          data-testid="cn-skills-revoked-banner"
        >
          <div>以下技能已自动停用（未删除本地文件，如需清理请前往「我的技能」）：</div>
          <ul className={s.revokedList}>
            {revokedWarnings.map((item) => (
              <li key={`${item.identifier}:${item.name ?? ""}`}>
                <strong>{item.name || item.identifier}</strong>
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
            const isInstalled =
              !isBundled &&
              (installedSet.identifiers.has(entry.identifier) ||
                installedSet.names.has(entry.name));
            const isInstallingThis = installingId === entry.identifier;

            return (
              <article
                key={entry.identifier}
                className={s.card}
                role="listitem"
                data-testid={`cn-skill-card-${entry.name}`}
              >
                <div className={s.cardHead}>
                  <div className={s.cardTitleGroup}>
                    <h2 className={s.cardTitle}>{title}</h2>
                    {title !== entry.name ? (
                      <span className={s.cardId} title={entry.identifier}>
                        {entry.name}
                      </span>
                    ) : null}
                  </div>
                  <div className={s.cardAction}>
                    {isBundled ? (
                      <Badge tone="neutral" variant="soft" size="md">
                        已内置
                      </Badge>
                    ) : isInstalled ? (
                      <Badge tone="success" variant="soft" size="md">
                        <CtrlCheckIcon size={12} aria-hidden="true" />
                        已安装
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        variant="solid"
                        tone="accent"
                        size="sm"
                        loading={isInstallingThis}
                        disabled={staleExpired || Boolean(installingId)}
                        leadingIcon={isInstallingThis ? undefined : <CtrlPlusIcon size={12} />}
                        aria-label={`安装 ${title}`}
                        onClick={() => void handleInstall(entry)}
                      >
                        {isInstallingThis ? "安装中…" : "安装"}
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
    </div>
  );
}

/**
 * Native Chinese Community Skills Store (`CnSkillsMarketPanel`).
 * Fail-closed on Enterprise/Pure builds and degrades seamlessly to external
 * marketplace cards when Core lacks `cn-registry` or no QueryClient is mounted.
 */
export function CnSkillsMarketPanel(props: CnSkillsMarketPanelProps) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient || !isCommunityFeaturesEnabled()) {
    return <>{props.renderExternalMarketplaces?.("fallback") ?? null}</>;
  }
  return <CnSkillsMarketPanelActive {...props} />;
}
