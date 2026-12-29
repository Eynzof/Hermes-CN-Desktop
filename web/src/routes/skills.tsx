import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ChatSearchIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  ImRefreshIcon,
  NavArtifactsIcon,
  NavMarketplaceIcon,
  NavUserIcon,
  SysAnalyticsIcon,
  SysInfoIcon,
} from "@hermes/icons";
import type { SkillInfo } from "@hermes/protocol";
import {
  Alert,
  Button,
  LoadingState,
  PageTabs,
  type PageTabItem,
} from "@hermes/shared-ui";
import {
  useBundledSkills,
  useCopyBuiltinSkill,
  useDeleteSkill,
  useSkills,
  useSwitchBundledSkills,
  useToggleSkill,
} from "@/hooks/use-skills";
import {
  useActiveProfileName,
  useManagementProfile,
  useProfiles,
  useSetManagementProfile,
} from "@/hooks/use-profiles";
import { ProfileScopeBanner } from "@/components/profiles";
import {
  categoryTranslations,
  resolveSkillCategory,
  skillTranslations,
  translateCategory,
  translateSkill,
} from "@/lib/skill-translations";
import { REQUIRED_CORE_SKILLS, isRequiredCoreSkill } from "@/lib/required-skills";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import { useConfirm } from "@/lib/use-confirm";
import { TopBar } from "@/components/top-bar/top-bar";
import { BundledSkillsBar } from "@/components/skills/bundled-skills-bar";
import { CopySkillDialog } from "@/components/skills/copy-skill-dialog";
import { OfflineOfficialSkillsPanel } from "@/components/skills/offline-official-skills-panel";
import { formatSkillDeleteError } from "@/components/skills/skill-errors";
import { SkillUsageStats } from "@/components/skills/skill-usage-stats";
import { isSkillDeletable, isUserSkill } from "@/lib/skill-origin";
import {
  CategorySwitch,
  SkillDetail,
  SkillMarket,
  SkillRow,
  UserEmptyState,
  type SkillLang,
  type SkillTab,
} from "./skills-panels";
export { CategorySwitch };
import s from "./skills.module.css";

type Tab = SkillTab;
type Filter = "all" | "enabled" | "disabled";
type Lang = SkillLang;

export function childPath(parent: string | undefined, child: string): string | null {
  const normalized = parent?.trim().replace(/[\\/]+$/, "");
  if (!normalized) return null;
  const separator = normalized.includes("\\") ? "\\" : "/";
  return `${normalized}${separator}${child}`;
}

export function suggestedSkillCopyName(source: string, existing: readonly string[]): string {
  const occupied = new Set(existing);
  const base = `${source}-custom`.slice(0, 64).replace(/[._-]+$/, "") || "custom-skill";
  if (!occupied.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const marker = `-${suffix}`;
    const candidate = `${base.slice(0, 64 - marker.length).replace(/[._-]+$/, "")}${marker}`;
    if (!occupied.has(candidate)) return candidate;
  }
  return "custom-skill";
}

export function resolveSkillsManagementScope(
  managementProfile: string | null,
  activeProfile: string,
  profileNames: readonly string[],
  profilesLoaded: boolean,
): string | null {
  if (!managementProfile || managementProfile === activeProfile) return null;
  if (profilesLoaded && !profileNames.includes(managementProfile)) return null;
  return managementProfile;
}

export function SkillsRoute() {
  const [searchParams, setSearchParams] = useSearchParams();
  // 管理范围：/skills?profile=X 深链或档案页「管理技能」会设它。scope ≠ 活跃档案时，
  // 技能列表/启停就地作用于该档案（不切换 dashboard），并显示提示横幅。
  const active = useActiveProfileName();
  const mgmt = useManagementProfile();
  const setMgmt = useSetManagementProfile();
  const profilesQuery = useProfiles();
  const profileNames = useMemo(
    () => (profilesQuery.data ?? []).map((profile) => profile.name),
    [profilesQuery.data],
  );
  const scope = resolveSkillsManagementScope(
    mgmt,
    active,
    profileNames,
    profilesQuery.isSuccess,
  );
  const urlProfile = searchParams.get("profile");
  const lastSeenUrlProfileRef = useRef<string | null>(null);
  const pendingDeepLinkProfileRef = useRef<string | null>(null);
  if (pendingDeepLinkProfileRef.current && (mgmt === pendingDeepLinkProfileRef.current || !urlProfile)) {
    pendingDeepLinkProfileRef.current = null;
  }
  const awaitingDeepLink =
    Boolean(urlProfile) &&
    urlProfile !== active &&
    mgmt !== urlProfile &&
    (urlProfile !== lastSeenUrlProfileRef.current || pendingDeepLinkProfileRef.current === urlProfile) &&
    (!profilesQuery.isSuccess || profileNames.includes(urlProfile!));
  useEffect(() => {
    if (urlProfile && urlProfile !== lastSeenUrlProfileRef.current) {
      lastSeenUrlProfileRef.current = urlProfile;
      if (mgmt !== urlProfile) {
        pendingDeepLinkProfileRef.current = urlProfile;
        setMgmt(urlProfile);
      }
    } else if (!urlProfile) {
      lastSeenUrlProfileRef.current = null;
      pendingDeepLinkProfileRef.current = null;
    }
  }, [mgmt, setMgmt, urlProfile]);

  useEffect(() => {
    if (mgmt && profilesQuery.isSuccess && !profileNames.includes(mgmt)) {
      setMgmt(null);
    }
  }, [mgmt, profileNames, profilesQuery.isSuccess, setMgmt]);

  // Sync management scope TO the URL without clobbering a pending initial `?profile=`
  // or sibling params like `?skill=` (always clone prev rather than mutating in place).
  useEffect(() => {
    if (awaitingDeepLink) return;
    setSearchParams((prev) => {
      const inUrl = prev.get("profile");
      if (scope && scope !== inUrl) {
        const next = new URLSearchParams(prev);
        next.set("profile", scope);
        return next;
      }
      if (!scope && inUrl) {
        const next = new URLSearchParams(prev);
        next.delete("profile");
        return next;
      }
      return prev;
    }, { replace: true });
  }, [awaitingDeepLink, scope, setSearchParams]);

  const { confirm } = useConfirm();
  const { data: skills, isLoading, isFetching, isError, error, refetch } = useSkills(scope);
  const toggleSkill = useToggleSkill(scope);
  const deleteSkill = useDeleteSkill(scope);
  const bundledQuery = useBundledSkills(scope);
  const switchBundled = useSwitchBundledSkills(scope);
  const bundledStatus = bundledQuery.data ?? null;
  const essential = useMemo(() => {
    const set = new Set<string>(REQUIRED_CORE_SKILLS);
    for (const name of bundledStatus?.essential ?? []) set.add(name);
    for (const sk of skills ?? []) {
      if (sk.required) set.add(sk.name);
    }
    return set;
  }, [bundledStatus, skills]);
  const copyBuiltinSkill = useCopyBuiltinSkill(scope);
  const [tab, setTab] = useState<Tab>("builtin");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [lang, setLang] = useState<Lang>("zh");
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);
  const [copySourceName, setCopySourceName] = useState("");
  const [copyName, setCopyName] = useState("");
  const [copyValidationError, setCopyValidationError] = useState("");
  const [userActionMessage, setUserActionMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [toggleErrors, setToggleErrors] = useState<Array<{ key: string; owner: string; message: string }>>([]);
  const [pendingToggleKeys, setPendingToggleKeys] = useState<ReadonlySet<string>>(() => new Set());
  const pendingToggleKeysRef = useRef<Set<string>>(new Set());
  const [pendingDeleteKeys, setPendingDeleteKeys] = useState<ReadonlySet<string>>(() => new Set());
  const pendingDeleteKeysRef = useRef<Set<string>>(new Set());
  const selectedFromQuery = searchParams.get("skill");

  const managedProfileName = scope || active;
  const managedProfileRef = useRef(managedProfileName);
  managedProfileRef.current = managedProfileName;

  useEffect(() => {
    setUserActionMessage(null);
    toggleSkill.reset?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  const effectiveSkills = useMemo(
    () =>
      (skills ?? []).map((sk) =>
        isRequiredCoreSkill(sk, essential) ? { ...sk, enabled: true, required: true } : sk,
      ),
    [skills, essential],
  );

  const { builtin, user } = useMemo(() => {
    return {
      builtin: effectiveSkills.filter((sk) => !isUserSkill(sk)),
      user: effectiveSkills.filter((sk) => isUserSkill(sk)),
    };
  }, [effectiveSkills]);

  const visibleEssential = useMemo(
    () => builtin.filter((sk) => isRequiredCoreSkill(sk, essential)).map((sk) => sk.name),
    [builtin, essential],
  );

  const currentList = tab === "builtin" ? builtin : tab === "user" ? user : [];
  const enabledCount = effectiveSkills.filter((sk) => sk.enabled).length;
  const managedProfilePath = profilesQuery.data?.find(
    (profile) => profile.name === managedProfileName,
  )?.path;
  const userSkillsPath = childPath(managedProfilePath, "skills");

  const selectCopySource = (sourceName: string) => {
    setCopySourceName(sourceName);
    setCopyName(suggestedSkillCopyName(sourceName, (skills ?? []).map((skill) => skill.name)));
    setCopyValidationError("");
    copyBuiltinSkill.reset();
  };

  const openCopyDialog = () => {
    const first = builtin[0];
    if (!first) return;
    selectCopySource(first.name);
    setCopyDialogOpen(true);
  };

  const openUserSkillsDirectory = async () => {
    setUserActionMessage(null);
    if (!userSkillsPath) {
      setUserActionMessage({ tone: "error", text: "还没读到当前档案的目录，请刷新后重试。" });
      return;
    }
    if (!window.hermesDesktop?.openWorkspacePath) {
      setUserActionMessage({ tone: "error", text: "网页版无法打开本机目录，请在桌面端操作。" });
      return;
    }
    try {
      const result = await window.hermesDesktop.openWorkspacePath({ path: userSkillsPath });
      if (!result.ok) {
        setUserActionMessage({
          tone: "error",
          text: result.body || result.statusText || "没能打开技能目录。",
        });
      }
    } catch (error) {
      setUserActionMessage({
        tone: "error",
        text: error instanceof Error ? error.message : "没能打开技能目录。",
      });
    }
  };

  const submitSkillCopy = async () => {
    const name = copyName.trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) {
      setCopyValidationError("名称只能用小写字母、数字、点、下划线或连字符，长度 1–64 位，并以字母或数字开头。");
      return;
    }
    if ((skills ?? []).some((skill) => skill.name === name)) {
      setCopyValidationError("已经有同名的技能了，请换一个名称。");
      return;
    }
    const source = builtin.find((skill) => skill.name === copySourceName);
    if (!source) {
      setCopyValidationError("请选择要复制的内置技能。");
      return;
    }
    setCopyValidationError("");
    try {
      await copyBuiltinSkill.mutateAsync({
        sourceName: source.name,
        name,
        category: source.category,
      });
      await refetch();
      setSelectedName(name);
      setFilter("all");
      setSearch("");
      setTab("user");
      setCopyDialogOpen(false);
      setUserActionMessage({
        tone: "ok",
        text: `已创建 ${name}，可以打开目录继续编辑。`,
      });
    } catch {
      // Mutation state renders the backend's validated error below.
    }
  };

  useEffect(() => {
    if (!selectedFromQuery || !skills?.length) return;
    if (urlProfile && urlProfile !== active && scope !== urlProfile) return;
    const target = skills.find((sk) => sk.name === selectedFromQuery);
    if (!target) return;
    setTab(isUserSkill(target) ? "user" : "builtin");
    setFilter("all");
    setSearch("");
    setSelectedName(target.name);
    setSearchParams(
      (prev) => {
        if (!prev.has("skill")) return prev;
        const next = new URLSearchParams(prev);
        next.delete("skill");
        return next;
      },
      { replace: true },
    );
  }, [active, scope, selectedFromQuery, setSearchParams, skills, urlProfile]);

  const visibleToggleErrors = toggleErrors.filter((entry) => entry.owner === managedProfileName);

  const toggleKeyOf = (owner: string, skillName: string) => `${owner}:${skillName}`;
  const isSkillTogglePending = (skillName: string): boolean =>
    pendingToggleKeys.has(toggleKeyOf(managedProfileName, skillName));
  const isSkillDeletePending = (skillName: string): boolean =>
    pendingDeleteKeys.has(toggleKeyOf(managedProfileName, skillName));

  const handleToggleSkill = async (sk: SkillInfo) => {
    const owner = managedProfileName;
    const key = toggleKeyOf(owner, sk.name);
    if (isRequiredCoreSkill(sk, essential) || pendingToggleKeysRef.current.has(key)) return;
    pendingToggleKeysRef.current.add(key);
    setToggleErrors((prev) => prev.filter((entry) => entry.key !== key));
    setPendingToggleKeys(new Set(pendingToggleKeysRef.current));
    try {
      await toggleSkill.mutateAsync({ name: sk.name, enabled: !sk.enabled });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "未知错误");
      const message = `切换技能「${translateSkill(sk.name, sk.description).displayName}」失败：${msg}`;
      setToggleErrors((prev) => [...prev.filter((entry) => entry.key !== key), { key, owner, message }]);
    } finally {
      pendingToggleKeysRef.current.delete(key);
      setPendingToggleKeys(new Set(pendingToggleKeysRef.current));
    }
  };

  const handleDeleteSkill = async (sk: SkillInfo) => {
    const owner = managedProfileName;
    const key = toggleKeyOf(owner, sk.name);
    if (!isSkillDeletable(sk, essential) || pendingDeleteKeysRef.current.has(key)) return;
    const startGeneration = getProfileSwitchGeneration();
    const displayName = translateSkill(sk.name, sk.description).displayName;
    const confirmed = await confirm({
      title: `删除技能「${displayName}」？`,
      body: (
        <>
          将从档案 <code>{owner}</code> 永久删除技能 <code>{sk.name}</code>，此操作无法撤销。
        </>
      ),
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      danger: true,
      focusMessage: true,
    });
    if (!confirmed) return;
    if (
      managedProfileRef.current !== owner ||
      getProfileSwitchGeneration() !== startGeneration
    ) {
      setUserActionMessage({
        tone: "error",
        text: `确认期间目标档案已切换，已取消删除档案「${owner}」中的技能「${sk.name}」。`,
      });
      return;
    }
    pendingDeleteKeysRef.current.add(key);
    setPendingDeleteKeys(new Set(pendingDeleteKeysRef.current));
    setUserActionMessage(null);
    try {
      await deleteSkill.mutateAsync({ name: sk.name, profile: owner });
      if (managedProfileRef.current === owner) {
        if (selectedName === sk.name) setSelectedName(null);
        setUserActionMessage({
          tone: "ok",
          text: `已从档案「${owner}」删除技能「${sk.name}」。`,
        });
      }
    } catch (err) {
      const { message, shouldRefetch } = formatSkillDeleteError(sk.name, err);
      if (shouldRefetch) void refetch();
      if (managedProfileRef.current === owner) {
        setUserActionMessage({ tone: "error", text: message });
      }
    } finally {
      pendingDeleteKeysRef.current.delete(key);
      setPendingDeleteKeys(new Set(pendingDeleteKeysRef.current));
    }
  };

  // 过滤 + 搜索
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return currentList.filter((sk) => {
      if (filter === "enabled" && !sk.enabled) return false;
      if (filter === "disabled" && sk.enabled) return false;
      if (!q) return true;
      const tr = skillTranslations[sk.name];
      const effectiveCategory = resolveSkillCategory(sk.name, sk.category);
      const haystack = [
        sk.name,
        sk.description,
        tr?.displayName ?? "",
        tr?.description ?? "",
        effectiveCategory,
        translateCategory(effectiveCategory),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [currentList, filter, search]);

  // 按类目分组
  const grouped = useMemo(() => {
    const map = new Map<string, SkillInfo[]>();
    for (const sk of filtered) {
      const cat = resolveSkillCategory(sk.name, sk.category);
      const arr = map.get(cat) ?? [];
      arr.push(sk);
      map.set(cat, arr);
    }
    // 确保 categoryTranslations 里的顺序优先（已知类目按表序，未知类目按字母序）
    const knownOrder = Object.keys(categoryTranslations);
    return Array.from(map.entries()).sort(([a], [b]) => {
      const ai = knownOrder.indexOf(a);
      const bi = knownOrder.indexOf(b);
      if (ai === -1 && bi === -1) return a.localeCompare(b);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }, [filtered]);

  // 选中态：默认选第一个
  const selected =
    filtered.find((sk) => sk.name === selectedName) ?? filtered[0] ?? null;

  const tabActions = (
    <div className={s.tabActions}>
      {tab === "user" && user.length > 0 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={openCopyDialog}
          disabled={builtin.length === 0}
          leadingIcon={<CtrlPlusIcon size={12} />}
        >
          复制内置技能
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void refetch()}
        disabled={isFetching}
        loading={isFetching}
        leadingIcon={<ImRefreshIcon size={12} />}
      >
        同步内置技能
      </Button>
    </div>
  );

  return (
    <main className={s.page}>
      <TopBar
        title="技能"
        sub={skills
          ? `${builtin.length} 个内置 · ${user.length} 个自建 · ${enabledCount} 个已启用`
          : isLoading
            ? "加载中…"
            : "—"}
      />

      <PageTabs
        aria-label="技能页面"
        items={[
          { value: "builtin", label: "内置技能", icon: <NavArtifactsIcon />, count: builtin.length },
          { value: "official", label: "官方技能库（离线）", icon: <DocDownloadIcon /> },
          { value: "market", label: "技能市场", icon: <NavMarketplaceIcon /> },
          { value: "stats", label: "统计", icon: <SysAnalyticsIcon /> },
          { value: "user", label: "我的技能", icon: <NavUserIcon />, count: user.length },
        ] satisfies readonly PageTabItem<Tab>[]}
        value={tab}
        onValueChange={(nextTab) => {
          setTab(nextTab);
          setSelectedName(null);
          if (nextTab !== "user") setUserActionMessage(null);
        }}
        end={tabActions}
      />

      {scope && (
        <div className={s.scopeRail}>
          <ProfileScopeBanner
            scope={scope}
            profileNames={profileNames}
            onSelect={(name) => setMgmt(name && name !== active ? name : null)}
          />
        </div>
      )}

      {visibleToggleErrors.length > 0 && (tab === "builtin" || tab === "user") && (
        <div className={s.scopeRail}>
          <Alert
            tone="error"
            size="sm"
            layout="inline"
            actions={(
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setToggleErrors((prev) => prev.filter((entry) => entry.owner !== managedProfileName));
                  toggleSkill.reset?.();
                }}
              >
                关闭
              </Button>
            )}
          >
            {visibleToggleErrors.map((entry) => (
              <div key={entry.key}>{entry.message}</div>
            ))}
          </Alert>
        </div>
      )}

      {tab === "user" && userActionMessage && (
        <div className={s.scopeRail}>
          <Alert
            tone={userActionMessage.tone}
            size="sm"
            layout="inline"
            actions={(
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                {userActionMessage.tone === "ok" && Boolean(userSkillsPath && window.hermesDesktop?.openWorkspacePath) && (
                  <Button type="button" variant="outline" size="xs" onClick={() => void openUserSkillsDirectory()}>
                    打开技能目录
                  </Button>
                )}
                <Button type="button" variant="ghost" size="xs" onClick={() => setUserActionMessage(null)}>
                  关闭
                </Button>
              </div>
            )}
          >
            {userActionMessage.text}
          </Alert>
        </div>
      )}

      {/* 主体 */}
      {tab === "official" ? (
        <OfflineOfficialSkillsPanel
          profileOverride={scope}
          onOpenInstalledSkill={(name) => {
            setTab("user");
            setFilter("all");
            setSearch("");
            setSelectedName(name);
          }}
        />
      ) : tab === "market" ? (
        <SkillMarket />
      ) : tab === "stats" ? (
        <SkillUsageStats profileOverride={scope} />
      ) : isLoading ? (
        <LoadingState variant="page" label="正在加载技能…" />
      ) : isError ? (
        <div className={s.statePane} role="alert">
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span>技能加载失败：{error instanceof Error ? error.message : "未知错误"}</span>
            <Button type="button" variant="outline" size="sm" disabled={isFetching} loading={isFetching} onClick={() => void refetch()}>
              重试
            </Button>
          </div>
        </div>
      ) : tab === "user" && user.length === 0 ? (
        <UserEmptyState
          canCopy={builtin.length > 0}
          canOpen={Boolean(userSkillsPath && window.hermesDesktop?.openWorkspacePath)}
          message=""
          onCopy={openCopyDialog}
          onOpen={() => void openUserSkillsDirectory()}
        />
      ) : (
        <div className={s.split}>
          <aside className={s.listSide}>
            <div className={s.listTools}>
              {tab === "builtin" && bundledStatus && (
                <BundledSkillsBar
                  // 个别内置技能在这台电脑上用不了，列表不显示；数字与必选集合按列表里看得到的算。
                  status={{
                    ...bundledStatus,
                    total: builtin.length,
                    enabled: builtin.filter((sk) => sk.enabled).length,
                    essential: visibleEssential,
                  }}
                  pending={switchBundled.isPending}
                  error={switchBundled.error}
                  onAction={(action) => switchBundled.mutate({ action })}
                />
              )}
              <div className={s.searchInput}>
                <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
                <input
                  placeholder={
                    tab === "builtin" ? "搜索技能名称或描述…" : "搜索我的技能…"
                  }
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className={s.seg}>
                <button
                  type="button"
                  data-active={filter === "all"}
                  onClick={() => setFilter("all")}
                >
                  全部 {currentList.length}
                </button>
                <button
                  type="button"
                  data-active={filter === "enabled"}
                  onClick={() => setFilter("enabled")}
                >
                  已启用 {currentList.filter((sk) => sk.enabled).length}
                </button>
                <button
                  type="button"
                  data-active={filter === "disabled"}
                  onClick={() => setFilter("disabled")}
                >
                  已停用 {currentList.filter((sk) => !sk.enabled).length}
                </button>
              </div>
            </div>

            <div className={s.skillsList}>
              {filtered.length === 0 ? (
                <div className={s.statePane}>没有匹配的技能。</div>
              ) : (
                grouped.map(([category, items]) => (
                  <div key={category}>
                    <div className={s.groupHead}>
                      <span className={s.groupHeadCn}>{translateCategory(category)}</span>
                      <span className={s.groupHeadEn}>{category}</span>
                      <span className={s.groupHeadNum}>{items.length}</span>
                      {tab === "builtin" && bundledStatus && (() => {
                        const categoryBuiltin = builtin.filter(
                          (sk) => resolveSkillCategory(sk.name, sk.category) === category,
                        );
                        const switchableInCategory = categoryBuiltin.filter(
                          (sk) => !isRequiredCoreSkill(sk, essential),
                        );
                        const lockedInCategory = categoryBuiltin.length - switchableInCategory.length;
                        return (
                          <CategorySwitch
                            label={translateCategory(category)}
                            // 整组开关管这个分类的全部可停用内置技能，和当前的搜索、筛选无关，自动跳过系统必选。
                            skills={switchableInCategory}
                            lockedCount={lockedInCategory}
                            pending={switchBundled.isPending}
                            onSwitch={(action, names) => switchBundled.mutate({ action, names })}
                          />
                        );
                      })()}
                    </div>
                    {items.map((sk) => {
                      const required = isRequiredCoreSkill(sk, essential);
                      return (
                        <SkillRow
                          key={sk.name}
                          skill={sk}
                          active={selected?.name === sk.name}
                          onSelect={() => setSelectedName(sk.name)}
                          onToggle={() => void handleToggleSkill(sk)}
                          showBuiltinTag={tab === "builtin" && selected?.name === sk.name}
                          essential={required}
                          pending={isSkillTogglePending(sk.name)}
                        />
                      );
                    })}
                  </div>
                ))
              )}

              {tab === "builtin" && filtered.length > 0 && (
                <div className={s.listFooterHint}>
                  <SysInfoIcon size={12} />
                  <span>内置技能由 Hermes 团队维护，只能启用或停用；共 {filtered.length} 个，还没翻译的显示英文原名。</span>
                </div>
              )}
              {tab === "user" && filtered.length > 0 && (
                <div className={s.listFooterHint}>
                  <SysInfoIcon size={12} />
                  <span>自建技能保存在 <code>~/.hermes/skills/</code></span>
                </div>
              )}
            </div>
          </aside>

          {selected ? (
            <SkillDetail
              skill={selected}
              tab={tab}
              lang={lang}
              setLang={setLang}
              profileOverride={scope}
              essential={isRequiredCoreSkill(selected, essential)}
              pending={isSkillTogglePending(selected.name)}
              deletable={tab === "user" && isSkillDeletable(selected, essential)}
              deleting={isSkillDeletePending(selected.name)}
              onToggle={() => void handleToggleSkill(selected)}
              onDelete={() => void handleDeleteSkill(selected)}
            />
          ) : (
            <section className={s.detail}>
              <div className={s.detailEmpty}>在左侧选一个技能，查看详情</div>
            </section>
          )}
        </div>
      )}

      <CopySkillDialog
        open={copyDialogOpen}
        onOpenChange={(open) => {
          setCopyDialogOpen(open);
          if (!open) {
            setCopyValidationError("");
            copyBuiltinSkill.reset();
          }
        }}
        builtinSkills={builtin}
        sourceName={copySourceName}
        onSelectSource={selectCopySource}
        copyName={copyName}
        onCopyNameChange={(nextName) => {
          setCopyName(nextName);
          setCopyValidationError("");
          copyBuiltinSkill.reset();
        }}
        validationError={copyValidationError}
        submitError={
          copyBuiltinSkill.isError
            ? (copyBuiltinSkill.error instanceof Error ? copyBuiltinSkill.error.message : "复制技能失败。")
            : ""
        }
        submitting={copyBuiltinSkill.isPending}
        onSubmit={() => void submitSkillCopy()}
      />
    </main>
  );
}
