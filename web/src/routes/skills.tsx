import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ChatSearchIcon,
  CtrlPlusIcon,
  DocBundleIcon,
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
  useSkills,
  useSwitchBundledSkills,
} from "@/hooks/use-skills";
import { useSafeSkillDelete } from "@/hooks/use-safe-skill-delete";
import { useSkillEditorSession } from "@/hooks/use-skill-editor-session";
import { useSkillLockController } from "@/hooks/use-skill-lock";
import { useSkillToggleController } from "@/hooks/use-skill-toggle";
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
} from "@/lib/skill-translations";
import { REQUIRED_CORE_SKILLS, isRequiredCoreSkill } from "@/lib/required-skills";
import { TopBar } from "@/components/top-bar/top-bar";
import { BundledSkillsBar } from "@/components/skills/bundled-skills-bar";
import { CopySkillDialog } from "@/components/skills/copy-skill-dialog";
import {
  suggestedSkillCopyName,
  useSkillCopyDialog,
} from "@/components/skills/use-skill-copy-dialog";
import { OfflineOfficialSkillsPanel } from "@/components/skills/offline-official-skills-panel";
import { SkillUsageStats } from "@/components/skills/skill-usage-stats";
import { isSkillDeletable, isUserSkill, skillDeleteBlockReason } from "@/lib/skill-origin";
import {
  CategorySwitch,
  childPath,
  parseSkillTabParam,
  resolveSkillsManagementScope,
  SkillDetail,
  SkillMarket,
  UserEmptyState,
  type SkillLang,
  type SkillTab,
} from "./skills-panels";
import {
  groupBuiltinByCategory,
  SkillCategoryGroup,
  useSkillCategoryCollapse,
} from "./skill-category-group";
export { CategorySwitch, childPath, resolveSkillsManagementScope, suggestedSkillCopyName };
import s from "./skills.module.css";

type Tab = SkillTab;
type Filter = "all" | "enabled" | "disabled";
type Lang = SkillLang;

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

  const { data: skills, dataUpdatedAt, isLoading, isFetching, isError, error, refetch } = useSkills(scope);
  const skillsRef = useRef(skills);
  skillsRef.current = skills;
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
  const effectiveUrlTab: Tab = parseSkillTabParam(searchParams.get("tab")) ?? "builtin";
  const [tab, setTab] = useState<Tab>(() => effectiveUrlTab);
  const pendingUrlTabRef = useRef<Tab | null>(null);
  const expectedUrlTabRef = useRef<Tab | null>(null);
  const effectiveUrlTabRef = useRef<Tab>(effectiveUrlTab);
  effectiveUrlTabRef.current = effectiveUrlTab;
  const syncUrlTab = useCallback((nextTab: Tab, opts?: { stripSkill?: boolean }) => {
    expectedUrlTabRef.current = effectiveUrlTabRef.current === nextTab ? null : nextTab;
    setSearchParams((prev) => {
      const want = nextTab === "builtin" ? null : nextTab;
      const tabSame = prev.get("tab") === want;
      const skillSame = !opts?.stripSkill || !prev.has("skill");
      if (tabSame && skillSame) return prev;
      const next = new URLSearchParams(prev);
      if (want) next.set("tab", want); else next.delete("tab");
      if (opts?.stripSkill) next.delete("skill");
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const { isCategoryOpen, toggleCategory, ensureExpanded } = useSkillCategoryCollapse(tab, search);
  const [lang, setLang] = useState<Lang>("zh");
  const [userActionMessage, setUserActionMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const pendingDeepLinkSkillRef = useRef<string | null>(null);
  const selectedFromQuery = searchParams.get("skill");

  const managedProfileName = scope || active;
  const managedProfileRef = useRef(managedProfileName);
  managedProfileRef.current = managedProfileName;
  const {
    handleToggleSkill,
    isSkillTogglePending,
    visibleToggleErrors,
    dismissToggleErrors,
  } = useSkillToggleController({
    scope,
    managedProfileName,
    essential,
  });
  const {
    editingTarget,
    editorDirtyRef,
    handleEditorDirtyChange,
    startEditing,
    clearEditing,
    runAfterDiscardGuard,
  } = useSkillEditorSession({
    managedProfileName,
    onRestoredDraft: (restoredName) => {
      ensureExpanded("user", resolveSkillCategory(restoredName, skillsRef.current?.find((sk) => sk.name === restoredName)?.category));
      setTab("user");
      syncUrlTab("user");
      setSelectedName(restoredName);
    },
  });
  useEffect(() => {
    if (expectedUrlTabRef.current !== null) {
      if (effectiveUrlTab === expectedUrlTabRef.current) expectedUrlTabRef.current = null;
      return;
    }
    if (effectiveUrlTab === tab) { pendingUrlTabRef.current = null; return; }
    if (pendingUrlTabRef.current === effectiveUrlTab) return;
    pendingUrlTabRef.current = effectiveUrlTab;
    runAfterDiscardGuard(
      () => { pendingUrlTabRef.current = null; setTab(effectiveUrlTab); setSelectedName(null); if (effectiveUrlTab !== "user") setUserActionMessage(null); },
      () => { pendingUrlTabRef.current = null; syncUrlTab(tab); },
    );
  }, [effectiveUrlTab, runAfterDiscardGuard, syncUrlTab, tab]);
  const { handleDeleteSkill, isSkillDeletePending } = useSafeSkillDelete({
    scope,
    managedProfileName,
    essential,
    skillsDataUpdatedAt: dataUpdatedAt ?? 0,
    refetch,
    onDeleted: (deletedName) => {
      setSelectedName((current) => (current === deletedName ? null : current));
      clearEditing(deletedName);
    },
    onFeedback: setUserActionMessage,
  });

  useEffect(() => {
    setUserActionMessage(null);
  }, [scope, active]);

  const effectiveSkills = useMemo(
    () =>
      (skills ?? []).map((sk) =>
        isRequiredCoreSkill(sk, essential) ? { ...sk, enabled: true, required: true } : sk,
      ),
    [skills, essential],
  );

  const { builtin, user } = useMemo(
    () => ({ builtin: effectiveSkills.filter((sk) => !isUserSkill(sk)), user: effectiveSkills.filter((sk) => isUserSkill(sk)) }),
    [effectiveSkills],
  );
  const visibleEssential = useMemo(
    () => builtin.filter((sk) => isRequiredCoreSkill(sk, essential)).map((sk) => sk.name),
    [builtin, essential],
  );
  const currentList = tab === "builtin" ? builtin : tab === "user" ? user : [];
  const enabledCount = effectiveSkills.filter((sk) => sk.enabled).length;
  const managedProfilePath = profilesQuery.data?.find((profile) => profile.name === managedProfileName)?.path;
  const userSkillsPath = childPath(managedProfilePath, "skills");

  const copyDialog = useSkillCopyDialog({
    scope,
    effectiveProfile: managedProfileName,
    skills,
    builtin,
    refetch,
    onCopied: (name, copiedProfile) => {
      if (copiedProfile !== managedProfileRef.current) return;
      if (editorDirtyRef.current) {
        setUserActionMessage({
          tone: "ok",
          text: `已创建 ${name}，当前有未保存修改，已保留在当前编辑页。`,
        });
        return;
      }
      clearEditing();
      ensureExpanded("user", resolveSkillCategory(name, skillsRef.current?.find((sk) => sk.name === name)?.category));
      setSelectedName(name);
      setFilter("all");
      setSearch("");
      setTab("user");
      syncUrlTab("user");
      setUserActionMessage({
        tone: "ok",
        text: `已创建 ${name}，可以打开目录继续编辑。`,
      });
    },
  });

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

  useEffect(() => {
    if (!selectedFromQuery) {
      pendingDeepLinkSkillRef.current = null;
      return;
    }
    if (!skills?.length) return;
    if (urlProfile && urlProfile !== active && scope !== urlProfile) return;
    const target = skills.find((sk) => sk.name === selectedFromQuery);
    if (!target) return;
    if (pendingDeepLinkSkillRef.current === target.name) return;

    const stripSkillQuery = () => {
      setSearchParams(
        (prev) => {
          if (!prev.has("skill")) return prev;
          const next = new URLSearchParams(prev);
          next.delete("skill");
          return next;
        },
        { replace: true },
      );
    };

    if (editingTarget && editingTarget.profile === managedProfileName && editingTarget.skill.name === target.name) {
      stripSkillQuery();
      return;
    }

    pendingDeepLinkSkillRef.current = target.name;
    runAfterDiscardGuard(
      () => {
        pendingDeepLinkSkillRef.current = null;
        const nextTab: Tab = isUserSkill(target) ? "user" : "builtin";
        ensureExpanded(nextTab, resolveSkillCategory(target.name, target.category));
        setTab(nextTab);
        setFilter("all");
        setSearch("");
        setSelectedName(target.name);
        syncUrlTab(nextTab, { stripSkill: true });
      },
      () => {
        pendingDeepLinkSkillRef.current = null;
        stripSkillQuery();
      },
    );
  }, [active, editingTarget, ensureExpanded, managedProfileName, runAfterDiscardGuard, scope, selectedFromQuery, setSearchParams, skills, urlProfile]);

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

  const builtinByCategory = useMemo(() => groupBuiltinByCategory(builtin), [builtin]);
  const handleSwitchCategory = useCallback(
    (action: "enable" | "disable", names: string[]) => switchBundled.mutate({ action, names }),
    [switchBundled],
  );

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

  // 编辑中保持当前编辑项聚焦，避免搜索、筛选、停用或 404 重拉静默卸载脏编辑器。
  const activeEditingTarget =
    editingTarget && editingTarget.profile === managedProfileName ? editingTarget : null;
  const liveEditingSkill = activeEditingTarget
    ? (effectiveSkills.find((sk) => sk.name === activeEditingTarget.skill.name) ?? null)
    : null;
  const editingTargetMissing = Boolean(activeEditingTarget && !liveEditingSkill);

  // 选中态：编辑中锁定当前目标，否则默认选第一个
  const selected = activeEditingTarget
    ? (liveEditingSkill ?? activeEditingTarget.skill)
    : (filtered.find((sk) => sk.name === selectedName) ?? filtered[0] ?? null);

  const { handleToggleLock, isSkillLockPending, visibleLockErrors, dismissLockErrors, lockUnsupported } =
    useSkillLockController({ scope, managedProfileName, selectedSkillName: selected?.name ?? null, skills: effectiveSkills, listStaleOrFailed: isError, refetch });

  const tabActions = (
    <div className={s.tabActions}>
      {tab === "user" && user.length > 0 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => runAfterDiscardGuard(() => copyDialog.openCopyDialog())}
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
          { value: "official", label: "官方技能库", icon: <DocBundleIcon /> },
          { value: "market", label: "技能市场", icon: <NavMarketplaceIcon /> },
          { value: "stats", label: "统计", icon: <SysAnalyticsIcon /> },
          { value: "user", label: "我的技能", icon: <NavUserIcon />, count: user.length },
        ] satisfies readonly PageTabItem<Tab>[]}
        value={tab}
        onValueChange={(nextTab) => {
          if (nextTab === tab) return;
          runAfterDiscardGuard(() => {
            setTab(nextTab);
            setSelectedName(null);
            if (nextTab !== "user") setUserActionMessage(null);
            syncUrlTab(nextTab);
          });
        }}
        end={tabActions}
      />

      {scope && (
        <div className={s.scopeRail}>
          <ProfileScopeBanner
            scope={scope}
            profileNames={profileNames}
            onSelect={(name) => {
              const nextScope = name && name !== active ? name : null;
              if (nextScope === scope) return;
              runAfterDiscardGuard(() => {
                setMgmt(nextScope);
              });
            }}
          />
        </div>
      )}

      {(visibleToggleErrors.length > 0 || visibleLockErrors.length > 0) &&
        (tab === "builtin" || tab === "user") && (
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
                  dismissToggleErrors();
                  dismissLockErrors();
                }}
              >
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

      {isError && (Boolean(skills?.length) || Boolean(activeEditingTarget)) && (tab === "builtin" || tab === "user") && (
        <div className={s.scopeRail}>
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
                onClick={() => void refetch()}
              >
                重试
              </Button>
            )}
          >
            技能列表刷新失败：{error instanceof Error ? error.message : "未知错误"}
          </Alert>
        </div>
      )}

      {/* 主体 */}
      {tab === "official" ? (
        <OfflineOfficialSkillsPanel
          profileOverride={scope}
          onOpenInstalledSkill={(name) => {
            ensureExpanded("user", resolveSkillCategory(name, skillsRef.current?.find((sk) => sk.name === name)?.category));
            setTab("user");
            syncUrlTab("user");
            setFilter("all");
            setSearch("");
            setSelectedName(name);
          }}
        />
      ) : tab === "market" ? (
        <SkillMarket
          profileOverride={scope}
          onOpenInstalledSkill={(name) => {
            ensureExpanded("user", resolveSkillCategory(name, skillsRef.current?.find((sk) => sk.name === name)?.category));
            setTab("user"); syncUrlTab("user"); setFilter("all"); setSearch(""); setSelectedName(name);
          }}
        />
      ) : tab === "stats" ? (
        <SkillUsageStats profileOverride={scope} />
      ) : isLoading ? (
        <LoadingState variant="page" label="正在加载技能…" />
      ) : isError && !skills?.length && !activeEditingTarget ? (
        <div className={s.statePane} role="alert">
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span>技能加载失败：{error instanceof Error ? error.message : "未知错误"}</span>
            <Button type="button" variant="outline" size="sm" disabled={isFetching} loading={isFetching} onClick={() => void refetch()}>
              重试
            </Button>
          </div>
        </div>
      ) : tab === "user" && user.length === 0 && !activeEditingTarget ? (
        <UserEmptyState
          canCopy={builtin.length > 0}
          canOpen={Boolean(userSkillsPath && window.hermesDesktop?.openWorkspacePath)}
          message=""
          onCopy={() => copyDialog.openCopyDialog()}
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
                  <SkillCategoryGroup
                    key={`${tab}:${category}`}
                    category={category}
                    label={translateCategory(category)}
                    items={items}
                    open={isCategoryOpen(category)}
                    onToggle={() => toggleCategory(category)}
                    tab={tab}
                    selectedSkillName={selected?.name ?? null}
                    essential={essential}
                    isSkillTogglePending={isSkillTogglePending}
                    onSelectSkill={(sk) => {
                      if (sk.name === selected?.name) return;
                      runAfterDiscardGuard(() => { setSelectedName(sk.name); });
                    }}
                    onToggleSkill={(sk) => void handleToggleSkill(sk)}
                    categoryBuiltinSkills={tab === "builtin" && bundledStatus ? (builtinByCategory.get(category) ?? []) : undefined}
                    switchPending={switchBundled.isPending}
                    onSwitchCategory={tab === "builtin" && bundledStatus ? handleSwitchCategory : undefined}
                  />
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
              profileName={managedProfileName}
              profileOverride={scope}
              essential={isRequiredCoreSkill(selected, essential)}
              pending={isSkillTogglePending(selected.name)}
              lockPending={isSkillLockPending(selected.name)}
              lockUnsupported={lockUnsupported}
              editingSeed={activeEditingTarget?.skill.name === selected.name ? activeEditingTarget : null}
              targetMissing={editingTargetMissing && activeEditingTarget?.skill.name === selected.name}
              listStaleOrFailed={isError}
              listFetching={isFetching}
              listDataUpdatedAt={dataUpdatedAt ?? 0}
              deletable={tab === "user" && !editingTargetMissing && isSkillDeletable(selected, essential)}
              deleteBlockReason={tab === "user" ? skillDeleteBlockReason(selected, essential) : null}
              deleting={isSkillDeletePending(selected.name)}
              onToggle={() => void handleToggleSkill(selected)}
              onToggleLock={(loadedPath, capturedPath) =>
                void handleToggleLock(selected, loadedPath, capturedPath)
              }
              onDelete={() => void handleDeleteSkill(selected)}
              onStartEdit={(initialContent, capturedPath) => {
                setUserActionMessage(null);
                startEditing(selected, initialContent, capturedPath);
              }}
              onCancelEdit={() => clearEditing(selected.name)}
              onSavedEdit={(msg) => {
                clearEditing(selected.name);
                setUserActionMessage({ tone: "ok", text: msg });
              }}
              onEditorDirtyChange={handleEditorDirtyChange}
              onCopyBuiltin={tab === "builtin" ? () => copyDialog.openCopyDialog(selected.name) : undefined}
              onRefetchSkills={() => void refetch()}
            />
          ) : (
            <section className={s.detail}>
              <div className={s.detailEmpty}>在左侧选一个技能，查看详情</div>
            </section>
          )}
        </div>
      )}

      <CopySkillDialog
        open={copyDialog.open}
        onOpenChange={copyDialog.handleOpenChange}
        builtinSkills={builtin}
        sourceName={copyDialog.sourceName}
        onSelectSource={copyDialog.selectSource}
        copyName={copyDialog.copyName}
        onCopyNameChange={copyDialog.handleCopyNameChange}
        validationError={copyDialog.validationError}
        submitError={copyDialog.submitError}
        submitting={copyDialog.submitting}
        onSubmit={() => void copyDialog.submit()}
      />
    </main>
  );
}
