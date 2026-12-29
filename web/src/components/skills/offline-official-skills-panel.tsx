import { useMemo, useRef, useState } from "react";
import {
  ChatSearchIcon,
  CtrlCheckIcon,
  DocDownloadIcon,
  ImRefreshIcon,
  SysInfoIcon,
  SysOfflineIcon,
} from "@hermes/icons";
import type { OfficialSkillItem } from "@hermes/protocol";
import { Alert, Badge, Button, LoadingState } from "@hermes/shared-ui";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useInstallOfficialSkill, useOfficialOfflineSkills } from "@/hooks/use-skills";
import { explicitProfile } from "@/lib/session-profile";
import {
  categoryTranslations,
  translateCategory,
  translateSkill,
} from "@/lib/skill-translations";
import { formatOfficialSkillInstallError } from "./skill-errors";
import s from "./offline-official-skills-panel.module.css";

type InstallFilter = "all" | "available" | "installed";

interface FeedbackNotice {
  owner: string;
  tone: "success" | "danger" | "info";
  text: string;
  installedSkillName?: string;
}

export interface OfflineOfficialSkillsPanelProps {
  profileOverride?: string | null;
  onOpenInstalledSkill?: (name: string) => void;
}

export function OfflineOfficialSkillsPanel({
  profileOverride,
  onOpenInstalledSkill,
}: OfflineOfficialSkillsPanelProps) {
  const activeProfile = useActiveProfileName();
  const targetProfile = explicitProfile(profileOverride || activeProfile);

  const catalogQuery = useOfficialOfflineSkills(profileOverride);
  const installMutation = useInstallOfficialSkill(profileOverride);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<InstallFilter>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [installingKeys, setInstallingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const installingKeysRef = useRef<Set<string>>(new Set());
  const [feedback, setFeedback] = useState<FeedbackNotice | null>(null);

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

  const installKeyOf = (owner: string, identifier: string) => `${owner}:${identifier}`;
  const isInstalling = (identifier: string) =>
    installingKeys.has(installKeyOf(targetProfile, identifier));

  const handleInstall = async (item: OfficialSkillItem) => {
    const owner = targetProfile;
    const key = installKeyOf(owner, item.identifier);
    if (installingKeysRef.current.has(key)) return;

    installingKeysRef.current.add(key);
    setInstallingKeys(new Set(installingKeysRef.current));
    if (feedback?.owner === owner) setFeedback(null);

    const displayName = translateSkill(item.name, item.description).displayName;
    try {
      const result = await installMutation.mutateAsync({
        identifier: item.identifier,
        profile: owner,
      });
      setFeedback({
        owner,
        tone: result.already_installed ? "info" : "success",
        text: result.already_installed
          ? `「${displayName}」已在档案「${owner}」中安装。`
          : `已离线安装「${displayName}」到档案「${owner}」，可在「我的技能」中查看、启停或删除。`,
        installedSkillName: result.name || item.name,
      });
    } catch (error) {
      setFeedback({
        owner,
        tone: "danger",
        text: formatOfficialSkillInstallError(displayName, error),
      });
    } finally {
      installingKeysRef.current.delete(key);
      setInstallingKeys(new Set(installingKeysRef.current));
    }
  };

  const visibleFeedback = feedback?.owner === targetProfile ? feedback : null;

  return (
    <section className={s.page} aria-label="内置官方技能库（离线）">
      <header className={s.hero}>
        <div className={s.heroText}>
          <span className={s.eyebrow}>
            <SysOfflineIcon size={12} aria-hidden="true" />
            Offline Official Skills
          </span>
          <h1 className={s.heroTitle}>内置官方技能库（离线）</h1>
          <p className={s.heroDesc}>
            仅展示随当前内核本地打包的官方可选技能，一键离线安装到档案 <code>{targetProfile}</code>
            （全程零联网）。安装后自动出现在「我的技能」中。
          </p>
        </div>
        <div className={s.heroActions}>
          {catalogQuery.data?.supported ? (
            <span className={s.summaryMeta}>
              共 {skills.length} 个 · 已安装 {installedCount} 个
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
                  查看已安装技能
                </Button>
              ) : null}
              <Button variant="ghost" size="xs" onClick={() => setFeedback(null)}>
                关闭
              </Button>
            </>
          )}
        >
          {visibleFeedback.text}
        </Alert>
      ) : null}

      {catalogQuery.isLoading ? (
        <LoadingState variant="block" label="正在读取本地官方技能目录…" />
      ) : catalogQuery.isError ? (
        <Alert
          tone="danger"
          size="md"
          layout="inline"
          title="离线官方技能目录加载失败"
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
          title="当前内核版本暂不支持离线官方技能库"
        >
          内置官方可选技能目录与零联网安装需要 Hermes Core cn.17 及以上版本。
          当前已安装的「内置技能」和「我的技能」不受影响，升级内核后即可在此一键离线安装。
        </Alert>
      ) : skills.length === 0 ? (
        <div className={s.emptyPane}>
          当前内核未打包离线官方可选技能，请确认内核版本或点击「刷新目录」重试。
        </div>
      ) : (
        <>
          <div className={s.toolbar}>
            <div className={s.searchInput}>
              <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
              <input
                type="search"
                placeholder="搜索离线官方技能名称、分类、标签或描述…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="搜索离线官方技能"
              />
            </div>
            <div className={s.seg} role="group" aria-label="安装状态筛选">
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
                未安装 {availableCount}
              </button>
              <button
                type="button"
                data-active={statusFilter === "installed"}
                onClick={() => setStatusFilter("installed")}
              >
                已安装 {installedCount}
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
            <div className={s.emptyPane}>没有匹配的离线官方技能，请调整搜索关键词或分类筛选。</div>
          ) : (
            <div className={s.grid} role="list" aria-label="离线官方技能列表">
              {filtered.map((item) => {
                const tr = translateSkill(item.name, item.description);
                const installing = isInstalling(item.identifier);
                const cat = item.category || "general";
                return (
                  <article key={item.identifier} className={s.card} role="listitem">
                    <div className={s.cardHead}>
                      <div className={s.cardTitleGroup}>
                        <h2 className={s.cardTitle}>{tr.displayName}</h2>
                        {tr.displayName !== item.name ? (
                          <span className={s.cardId} title={item.identifier}>
                            {item.name}
                          </span>
                        ) : null}
                      </div>
                      <div className={s.cardAction}>
                        {item.installed ? (
                          <Badge tone="success" variant="soft" size="md">
                            <CtrlCheckIcon size={12} aria-hidden="true" />
                            已安装
                          </Badge>
                        ) : (
                          <Button
                            variant="solid"
                            tone="accent"
                            size="sm"
                            loading={installing}
                            disabled={installing}
                            leadingIcon={installing ? undefined : <DocDownloadIcon size={12} />}
                            aria-label={`安装 ${item.name}`}
                            onClick={() => void handleInstall(item)}
                          >
                            {installing ? "安装中…" : "安装"}
                          </Button>
                        )}
                      </div>
                    </div>
                    <p className={s.cardDesc}>{tr.description || "官方内置可选技能"}</p>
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
    </section>
  );
}
