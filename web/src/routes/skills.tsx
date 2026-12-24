import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Copy,
  ExternalLink,
  BarChart3,
  Folder,
  Info,
  Languages,
  Lock,
  Package,
  Plus,
  RefreshCw,
  Store,
  User,
} from "lucide-react";
import type { SkillInfo } from "@hermes/protocol";
import {
  Button,
  Dialog,
  Input as UiInput,
  LoadingState,
  PageTabs,
  Select as UiSelect,
  type PageTabItem,
} from "@hermes/shared-ui";
import {
  useBundledSkills,
  useCopyBuiltinSkill,
  useSkillMarkdown,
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
import { Pill, Dot } from "@/components/ui/pill";
import {
  categoryTranslations,
  skillTranslations,
  translateCategory,
  translateSkill,
} from "@/lib/skill-translations";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { TopBar, TopBarActionButton } from "@/components/top-bar/top-bar";
import { CopyButton } from "@/components/ui/copy-button";
import { BundledSkillsBar } from "@/components/skills/bundled-skills-bar";
import { SkillUsageStats } from "@/components/skills/skill-usage-stats";
import {
  isUserSkill,
  resolveSkillOrigin,
  skillDirectory,
  type SkillOrigin,
} from "@/lib/skill-origin";
import s from "./skills.module.css";

type Tab = "builtin" | "market" | "stats" | "user";
type Filter = "all" | "enabled" | "disabled";
type Lang = "zh" | "en";

type Marketplace = {
  name: string;
  url: string;
  host: string;
  tagline: string;
  why: string;
  cta: string;
};

const marketplaces: Marketplace[] = [
  {
    name: "虾评",
    url: "https://xiaping.coze.com/",
    host: "xiaping.coze.com",
    tagline: "技能分享与评测平台，470 多个技能按场景分类。",
    why: "有排行榜、合集和真实评测，能看到别人在用什么、哪些好用，不用一个个翻。覆盖开发辅助、效率工具、办公、自媒体、设计等 17 个以上的类别。",
    cta: "去虾评逛逛",
  },
  {
    name: "SkillHub",
    url: "https://skillhub.cn/skills",
    host: "skillhub.cn",
    tagline: "腾讯运营的 AI 技能社区，面向国内用户，精选前 50 个。",
    why: "由腾讯团队运营，每个技能都经过安全审核和多方面评估才上架。数量不多，但都靠谱，适合不想自己一个个甄别的人。",
    cta: "去 SkillHub 看精选",
  },
  {
    name: "Skills.sh",
    url: "https://www.skills.sh/",
    host: "skills.sh",
    tagline: "开放 Agent Skills 生态目录，有排行榜、趋势榜和安装量。",
    why: "如果你想知道大家最近在装什么，先看这里很省事。它把 GitHub 上的技能整理成榜单和主题目录，支持 Claude Code、Codex、Cursor 等工具，适合用来找灵感、看热度、追踪新技能。",
    cta: "去 Skills.sh 看榜单",
  },
  {
    name: "SkillsMP",
    url: "https://skillsmp.com/zh",
    host: "skillsmp.com",
    tagline: "中文 Agent Skills 市场，支持搜索、职业筛选和分类浏览。",
    why: "当你已经知道自己要解决什么问题时，它更像一本可搜索的技能黄页。可以按职业、用途、作者和热度筛选，也能查看质量指标，适合从海量开源技能里快速缩小范围。",
    cta: "去 SkillsMP 搜索",
  },
];

function sourceLabel(origin: SkillOrigin): string {
  if (origin === "builtin") return "Hermes 内置";
  if (origin === "external") return "外部目录";
  return "用户自建";
}

function markdownWithoutFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  if (!match) return content;
  return normalized.slice(match[0].length).replace(/^\s+/, "");
}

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
  useEffect(() => {
    if (urlProfile) setMgmt(urlProfile);
  }, [urlProfile, setMgmt]);

  useEffect(() => {
    if (mgmt && profilesQuery.isSuccess && !profileNames.includes(mgmt)) {
      setMgmt(null);
    }
  }, [mgmt, profileNames, profilesQuery.isSuccess, setMgmt]);

  // Sync management scope TO the URL whenever it changes, so the scope
  // survives page refresh (Bug #4 fix — URL-Driven Scope).
  // Handles both onSelect changes and external clearing (active-profile switch).
  useEffect(() => {
    setSearchParams((prev) => {
      const current = scope;
      const inUrl = prev.get("profile");
      if (current && current !== inUrl) {
        prev.set("profile", current);
      } else if (!current && inUrl) {
        prev.delete("profile");
      } else {
        return prev; // already in sync — skip update
      }
      return prev;
    }, { replace: true });
  }, [scope, setSearchParams]);

  const { data: skills, isLoading, isFetching, isError, error, refetch } = useSkills(scope);
  const toggleSkill = useToggleSkill(scope);
  const bundledQuery = useBundledSkills(scope);
  const switchBundled = useSwitchBundledSkills(scope);
  const bundledStatus = bundledQuery.data ?? null;
  const essential = useMemo(() => new Set(bundledStatus?.essential ?? []), [bundledStatus]);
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
  const [userActionMessage, setUserActionMessage] = useState("");
  const selectedFromQuery = searchParams.get("skill");

  const { builtin, user } = useMemo(() => {
    const all = skills ?? [];
    return {
      builtin: all.filter((sk) => !isUserSkill(sk)),
      user: all.filter((sk) => isUserSkill(sk)),
    };
  }, [skills]);

  const currentList = tab === "builtin" ? builtin : tab === "user" ? user : [];
  const enabledCount = (skills ?? []).filter((sk) => sk.enabled).length;
  const managedProfileName = scope || active;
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
    setUserActionMessage("");
    if (!userSkillsPath) {
      setUserActionMessage("还没读到当前档案的目录，请刷新后重试。");
      return;
    }
    if (!window.hermesDesktop?.openWorkspacePath) {
      setUserActionMessage("网页版无法打开本机目录，请在桌面端操作。");
      return;
    }
    try {
      const result = await window.hermesDesktop.openWorkspacePath({ path: userSkillsPath });
      if (!result.ok) {
        setUserActionMessage(result.body || result.statusText || "没能打开技能目录。");
      }
    } catch (error) {
      setUserActionMessage(error instanceof Error ? error.message : "没能打开技能目录。");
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
      setUserActionMessage(`已创建 ${name}，可以打开目录继续编辑。`);
    } catch {
      // Mutation state renders the backend's validated error below.
    }
  };

  useEffect(() => {
    if (!selectedFromQuery || !skills?.length) return;
    const target = skills.find((sk) => sk.name === selectedFromQuery);
    if (!target) return;
    setTab(isUserSkill(target) ? "user" : "builtin");
    setFilter("all");
    setSearch("");
    setSelectedName(target.name);
  }, [selectedFromQuery, skills]);

  // 过滤 + 搜索
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return currentList.filter((sk) => {
      if (filter === "enabled" && !sk.enabled) return false;
      if (filter === "disabled" && sk.enabled) return false;
      if (!q) return true;
      const tr = skillTranslations[sk.name];
      const haystack = [
        sk.name,
        sk.description,
        tr?.displayName ?? "",
        tr?.description ?? "",
        translateCategory(sk.category),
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
      const cat = sk.category ?? "other";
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

  const tabHint = (
    <span className={s.tabHint}>
      <Info size={12} />
      {tab === "builtin"
        ? "内置技能由 Hermes 团队维护，只能启用或停用"
        : tab === "market"
          ? "精选的技能市场和目录，点击卡片会在浏览器中打开"
          : tab === "stats"
            ? "统计当前档案里各技能的使用次数"
            : "自建技能保存在"}
      {tab === "user" && <code>~/.hermes/skills/</code>}
    </span>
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
        right={
          <>
            {tab === "user" && user.length > 0 && (
              <TopBarActionButton
                type="button"
                onClick={openCopyDialog}
                disabled={builtin.length === 0}
                leadingIcon={<Plus size={12} />}
              >
                复制内置技能
              </TopBarActionButton>
            )}
            <TopBarActionButton
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              loading={isFetching}
              leadingIcon={<RefreshCw size={12} />}
            >
              同步内置技能
            </TopBarActionButton>
          </>
        }
      />

      <PageTabs
        aria-label="技能页面"
        items={[
          { value: "builtin", label: "内置技能", icon: <Package />, count: builtin.length },
          { value: "market", label: "技能市场", icon: <Store /> },
          { value: "stats", label: "统计", icon: <BarChart3 /> },
          { value: "user", label: "我的技能", icon: <User />, count: user.length },
        ] satisfies readonly PageTabItem<Tab>[]}
        value={tab}
        onValueChange={(nextTab) => {
          setTab(nextTab);
          setSelectedName(null);
        }}
        end={tabHint}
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

      {/* 主体 */}
      {tab === "market" ? (
        <SkillMarket />
      ) : tab === "stats" ? (
        <SkillUsageStats profileOverride={scope} />
      ) : isLoading ? (
        <LoadingState variant="page" label="正在加载技能…" />
      ) : isError ? (
        <div className={s.statePane}>
          技能加载失败：{error instanceof Error ? error.message : "未知错误"}
        </div>
      ) : tab === "user" && user.length === 0 ? (
        <UserEmptyState
          canCopy={builtin.length > 0}
          canOpen={Boolean(userSkillsPath && window.hermesDesktop?.openWorkspacePath)}
          message={userActionMessage}
          onCopy={openCopyDialog}
          onOpen={() => void openUserSkillsDirectory()}
        />
      ) : (
        <div className={s.split}>
          <aside className={s.listSide}>
            <div className={s.listTools}>
              {tab === "builtin" && bundledStatus && (
                <BundledSkillsBar
                  // 个别内置技能在这台电脑上用不了，列表不显示；数字按列表里看得到的算。
                  status={{
                    ...bundledStatus,
                    total: builtin.length,
                    enabled: builtin.filter((sk) => sk.enabled).length,
                  }}
                  pending={switchBundled.isPending}
                  error={switchBundled.error}
                  onAction={(action) => switchBundled.mutate({ action })}
                />
              )}
              <div className={s.searchInput}>
                <span style={{ opacity: 0.6 }}>⌕</span>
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
                      {tab === "builtin" && bundledStatus && (
                        <CategorySwitch
                          label={translateCategory(category)}
                          // 整组开关管这个分类的全部内置技能，和当前的搜索、筛选无关。
                          skills={builtin.filter((sk) => (sk.category ?? "other") === category && !essential.has(sk.name))}
                          pending={switchBundled.isPending}
                          onSwitch={(action, names) => switchBundled.mutate({ action, names })}
                        />
                      )}
                    </div>
                    {items.map((sk) => (
                      <SkillRow
                        key={sk.name}
                        skill={sk}
                        active={selected?.name === sk.name}
                        onSelect={() => setSelectedName(sk.name)}
                        onToggle={() =>
                          toggleSkill.mutate({ name: sk.name, enabled: !sk.enabled })
                        }
                        showBuiltinTag={tab === "builtin" && selected?.name === sk.name}
                        essential={essential.has(sk.name)}
                      />
                    ))}
                  </div>
                ))
              )}

              {tab === "builtin" && filtered.length > 0 && (
                <div className={s.listFooterHint}>
                  共 {filtered.length} 个内置技能，还没翻译的显示英文原名。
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
              essential={essential.has(selected.name)}
              onToggle={() =>
                toggleSkill.mutate({ name: selected.name, enabled: !selected.enabled })
              }
            />
          ) : (
            <section className={s.detail}>
              <div className={s.detailEmpty}>在左侧选一个技能，查看详情</div>
            </section>
          )}
        </div>
      )}

      <Dialog.Root
        open={copyDialogOpen}
        onOpenChange={(open) => {
          setCopyDialogOpen(open);
          if (!open) {
            setCopyValidationError("");
            copyBuiltinSkill.reset();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content className={s.copyDialog} aria-describedby="copy-skill-description">
            <div className={s.copyDialogHeader}>
              <Dialog.Title className={s.copyDialogTitle}>复制内置技能</Dialog.Title>
              <Dialog.Description id="copy-skill-description" className={s.copyDialogDescription}>
                选一个内置技能作为模板，并给副本起一个不重复的 ID。副本保存在当前档案，可以随意修改。
              </Dialog.Description>
            </div>
            <div className={s.copyDialogBody}>
              <label className={s.copyField} htmlFor="copy-skill-source">
                <span>内置技能</span>
                <UiSelect
                  id="copy-skill-source"
                  value={copySourceName}
                  onChange={(event) => selectCopySource(event.target.value)}
                >
                  {builtin.map((skill) => (
                    <option key={skill.name} value={skill.name}>
                      {translateSkill(skill.name, skill.description).displayName} · {skill.name}
                    </option>
                  ))}
                </UiSelect>
              </label>
              <label className={s.copyField} htmlFor="copy-skill-name">
                <span>副本 ID</span>
                <UiInput
                  id="copy-skill-name"
                  value={copyName}
                  onChange={(event) => {
                    setCopyName(event.target.value);
                    setCopyValidationError("");
                    copyBuiltinSkill.reset();
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  mono
                />
              </label>
              {(copyValidationError || copyBuiltinSkill.isError) && (
                <div className={s.copyDialogError} role="alert">
                  {copyValidationError || (copyBuiltinSkill.error instanceof Error
                    ? copyBuiltinSkill.error.message
                    : "复制技能失败。")}
                </div>
              )}
            </div>
            <div className={s.copyDialogActions}>
              <Dialog.Close asChild>
                <Button variant="ghost">取消</Button>
              </Dialog.Close>
              <Button
                variant="solid"
                tone="accent"
                loading={copyBuiltinSkill.isPending}
                onClick={() => void submitSkillCopy()}
              >
                创建副本
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}

/* ── 分类整组开关 ─────────────────────────────────────────── */

export function CategorySwitch({ label, skills, pending, onSwitch }: {
  label: string;
  skills: SkillInfo[];
  pending: boolean;
  onSwitch: (action: "enable" | "disable", names: string[]) => void;
}) {
  if (skills.length === 0) return null; // 只有必需技能的分类没有可关的
  const anyOn = skills.some((sk) => sk.enabled);
  return (
    <button
      type="button"
      className={s.groupSwitch}
      disabled={pending}
      aria-label={`${anyOn ? "关闭" : "开启"}「${label}」整组`}
      onClick={() => onSwitch(anyOn ? "disable" : "enable", skills.map((sk) => sk.name))}
    >
      {anyOn ? "整组关闭" : "整组开启"}
    </button>
  );
}

/* ── Skill 行 ─────────────────────────────────────────────── */

interface SkillRowProps {
  skill: SkillInfo;
  active: boolean;
  onSelect: () => void;
  onToggle: () => void;
  showBuiltinTag: boolean;
  essential: boolean;
}

function SkillRow({ skill, active, onSelect, onToggle, showBuiltinTag, essential }: SkillRowProps) {
  const tr = translateSkill(skill.name, skill.description);
  const isTranslated = skill.name in skillTranslations;

  return (
    <div
      role="button"
      tabIndex={0}
      className={s.skillRow}
      data-active={active}
      data-disabled={!skill.enabled}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <div className={s.skillRowHead}>
        <Dot tone={skill.enabled ? "ok" : "neutral"} />
        <span className={s.skillRowName}>{tr.displayName}</span>
        {showBuiltinTag && <span className={`${s.rowTag} ${s.rowTagBuiltin}`}>内置</span>}
        <span className={s.skillToggleSlot} onClick={(e) => e.stopPropagation()}>
          {essential ? <span className={s.essentialTag} title="Hermes 运行需要它，不能关闭">必需</span> : <button
            type="button"
            className={s.toggle}
            data-on={skill.enabled}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            aria-label={skill.enabled ? "停用" : "启用"}
          />}
        </span>
      </div>
      {isTranslated && <div className={s.skillRowNameEn}>{skill.name}</div>}
      <div className={s.skillRowDesc}>{tr.description}</div>
    </div>
  );
}

/* ── 详情面板（内置 / 自建 共用骨架，按 tab 分支渲染） ─────── */

interface SkillDetailProps {
  skill: SkillInfo;
  tab: Tab;
  lang: Lang;
  setLang: (l: Lang) => void;
  profileOverride?: string | null;
  essential: boolean;
  onToggle: () => void;
}

function SkillDetail({
  essential,
  skill,
  tab,
  lang,
  setLang,
  profileOverride,
  onToggle,
}: SkillDetailProps) {
  const tr = translateSkill(skill.name, skill.description);
  const isTranslated = skill.name in skillTranslations;
  const cnCategory = translateCategory(skill.category);
  const origin = resolveSkillOrigin(skill);
  const markdownQuery = useSkillMarkdown(skill.name, profileOverride);
  const markdown = markdownQuery.data;
  const skillFile = markdown?.path || skill.skill_file || "";
  const resolvedSourcePath =
    skill.source_path || (markdown?.path ? skillDirectory(markdown.path) : "");
  const sourcePath =
    resolvedSourcePath || (markdownQuery.isError ? "内核没有返回来源目录" : "正在读取来源目录…");

  return (
    <section className={s.detail}>
      <div className={s.detailHead}>
        <div className={s.detailHeadRow1}>
          <h1 className={s.detailHeadTitle}>{tr.displayName}</h1>
        </div>
        <div className={s.detailHeadRow2}>
          <span className={`${s.rowTag} ${tab === "builtin" ? s.rowTagBuiltin : s.rowTagUser}`}>
            {tab === "builtin" ? "内置" : "自建"}
          </span>
          <div className={s.detailPills}>
            <Pill tone={skill.enabled ? "ok" : "neutral"}>
              <Dot tone={skill.enabled ? "ok" : "neutral"} />
              {skill.enabled ? "已启用" : "已停用"}
            </Pill>
            <Pill>分类 · {cnCategory}</Pill>
            {!isTranslated && tab === "builtin" && (
              <Pill tone="warn">暂无翻译 · 显示英文原文</Pill>
            )}
          </div>
          <div className={s.detailHeadActions}>
            <CopyButton
              text={skill.name}
              className={s.btn}
              title="复制原文 ID"
            >
              <Copy size={12} />
              复制 ID
            </CopyButton>
            {!essential && <button
              type="button"
              className={s.btn}
              onClick={onToggle}
              title={skill.enabled ? "停用" : "启用"}
            >
              {skill.enabled ? "停用" : "启用"}
            </button>}
          </div>
        </div>
        {isTranslated && (
          <div className={s.nameEnBig}>
            <span>{skill.name}</span>
            <CopyButton
              text={skill.name}
              className={s.nameEnCopy}
            >
              复制
            </CopyButton>
          </div>
        )}


        {tab === "builtin" && (
          <div className={s.readonlyNotice}>
            <Lock size={16} className={s.readonlyLock} />
            <div>
              <strong>这是 Hermes 内置技能。</strong>
              只能启用或停用，不能修改，下次“同步内置技能”时会被覆盖。
              想自定义的话，请复制一份到“我的技能”再改。
            </div>
          </div>
        )}

        <div className={s.metaRow}>
          <span className={s.metaItem}>
            <span className={s.metaK}>原文 ID</span>
            <span className={s.metaV}>{skill.name}</span>
          </span>
          <span className={s.metaItem}>
            <span className={s.metaK}>分类</span>
            <span className={s.metaV}>{skill.category ?? "other"}</span>
          </span>
          <span className={s.metaItem}>
            <span className={s.metaK}>来源</span>
            <span className={s.metaV}>{sourceLabel(origin)}</span>
          </span>
        </div>
      </div>

      <div className={s.detailBody}>
        <section className={s.sec}>
          <div className={s.secHead}>
            <h2>说明</h2>
            <div className={s.secHeadRight}>
              {isTranslated && (
                <>
                  <span>由 Hermes 中文社区维护翻译</span>
                  <div className={s.langSeg}>
                    <button
                      type="button"
                      data-active={lang === "zh"}
                      onClick={() => setLang("zh")}
                    >
                      中
                    </button>
                    <button
                      type="button"
                      data-active={lang === "en"}
                      onClick={() => setLang("en")}
                    >
                      EN 原文
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
          <div className={s.descriptionCard}>
            {lang === "zh" && isTranslated ? (
              <p>{tr.description}</p>
            ) : (
              <p className={s.descriptionCardOriginal}>{skill.description}</p>
            )}
            {isTranslated ? (
              <div className={s.descriptionCardFooter}>
                <Languages size={12} />
                中文说明译自 SKILL.md 的 description 字段，完整内容请到来源目录查看。
              </div>
            ) : null}
          </div>
        </section>

        <section className={s.sec}>
          <div className={s.secHead}>
            <h2>SKILL.md</h2>
            <div className={s.secHeadRight}>
              {markdown?.content ? (
                <CopyButton text={markdown.content} className={s.btn}>
                  <Copy size={12} />
                  复制 Markdown
                </CopyButton>
              ) : null}
            </div>
          </div>
          <div className={s.markdownCard} aria-busy={markdownQuery.isFetching}>
            {markdownQuery.isLoading ? (
              <LoadingState variant="block" label="正在读取 SKILL.md…" />
            ) : markdownQuery.isError ? (
              <div className={s.markdownState} data-tone="error">
                读取失败：{markdownQuery.error instanceof Error ? markdownQuery.error.message : "未知错误"}
              </div>
            ) : markdown?.content ? (
              <div className={s.skillMarkdown}>
                <MarkdownText text={markdownWithoutFrontmatter(markdown.content)} />
              </div>
            ) : (
              <div className={s.markdownState}>SKILL.md 是空的。</div>
            )}
          </div>
        </section>

        <section className={s.sec}>
          <div className={s.secHead}>
            <h2>来源目录</h2>
          </div>
          <div className={`${s.descriptionCard} ${s.sourceCard}`}>
            <div className={s.sourceRow}>
              <Folder size={16} className={s.sourceIcon} />
              <div className={s.sourceText}>
                <span className={s.sourceLabel}>实际安装目录</span>
                <code>{sourcePath}</code>
              </div>
              {resolvedSourcePath && (
                <CopyButton text={resolvedSourcePath} className={s.btn}>
                  <Copy size={12} />
                  复制
                </CopyButton>
              )}
            </div>
            {skillFile && (
              <div className={s.sourceRow}>
                <Folder size={16} className={s.sourceIcon} />
                <div className={s.sourceText}>
                  <span className={s.sourceLabel}>SKILL.md</span>
                  <code>{skillFile}</code>
                </div>
                <CopyButton text={skillFile} className={s.btn}>
                  <Copy size={12} />
                  复制
                </CopyButton>
              </div>
            )}
            <p className={s.sourceHint}>
              这里显示的是内核实际加载的技能文件。内置技能会从自带的内核同步到当前 Hermes 主目录，
              自建技能和外部目录中的技能则显示各自的位置。
            </p>
          </div>
        </section>
      </div>
    </section>
  );
}

/* ── 「我的 Skills」空状态 ─────────────────────────────────── */

function UserEmptyState({
  canCopy,
  canOpen,
  message,
  onCopy,
  onOpen,
}: {
  canCopy: boolean;
  canOpen: boolean;
  message: string;
  onCopy: () => void;
  onOpen: () => void;
}) {
  return (
    <div className={s.emptyState}>
      <div className={s.emptyStateIcon}>
        <User size={28} />
      </div>
      <h2 className={s.emptyStateTitle}>还没有自建技能</h2>
      <p className={s.emptyStateBody}>
        把你常用的工作流写成技能：写一份 <code>SKILL.md</code>，
        放到 <code>~/.hermes/skills/&lt;分类&gt;/&lt;名称&gt;/</code> 目录下，
        刷新就会出现在这里。
        <br />
        也可以先复制一个内置技能，再在文件里修改。
      </p>
      <div className={s.emptyStateActions}>
        <button type="button" className={s.btn} onClick={onOpen} disabled={!canOpen}>
          <Folder size={12} />
          打开 ~/.hermes/skills/
        </button>
        <button type="button" className={s.btnPrimary} onClick={onCopy} disabled={!canCopy}>
          <Plus size={12} />
          复制内置技能
        </button>
      </div>
      {message && <div className={s.emptyStateMessage} role="status">{message}</div>}
    </div>
  );
}

function SkillMarket() {
  return (
    <section className={s.marketPage}>
      <div className={s.marketHero}>
        <span className={s.marketEyebrow}>Skill Market</span>
        <h1>去哪找好用的技能？</h1>
        <p>
          下面这几个网站都能找技能：有的像精选书单，帮你先筛一遍；有的像搜索引擎，
          适合按场景慢慢淘。找到合适的，按页面上的说明安装到 Hermes 即可。
        </p>
      </div>

      <div className={s.marketGrid} aria-label="技能市场与目录">
        {marketplaces.map((item) => (
          <a
            key={item.url}
            className={s.marketCard}
            href={item.url}
            target="_blank"
            rel="noreferrer"
          >
            <div className={s.marketCardHead}>
              <h2>{item.name}</h2>
              <span>{item.host}</span>
            </div>
            <p className={s.marketTagline}>{item.tagline}</p>
            <p className={s.marketWhy}>{item.why}</p>
            <span className={s.marketCta}>
              {item.cta}
              <ExternalLink size={12} />
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}
