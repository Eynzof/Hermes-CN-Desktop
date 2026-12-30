import { useEffect, useRef } from "react";
import {
  ChatCopyIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  CtrlPlusIcon,
  DocFolderIcon,
  NavExternalIcon,
  NavUserIcon,
  SysInfoIcon,
  SysLockIcon,
  SysShieldIcon,
  SysShieldOkIcon,
  SysUnlockIcon,
} from "@hermes/icons";
import type { SkillInfo } from "@hermes/protocol";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import { useSkillMarkdown } from "@/hooks/use-skills";
import type { EditingSkillTarget } from "@/hooks/use-skill-editor-session";
import { Pill, Dot } from "@/components/ui/pill";
import {
  resolveSkillCategory,
  skillTranslations,
  translateCategory,
  translateSkill,
} from "@/lib/skill-translations";
import { requiredSkillLockReason } from "@/lib/required-skills";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { CopyButton } from "@/components/ui/copy-button";
import {
  detectSkillPathConflict,
  isSkillEditable,
  isSkillLockable,
  resolveSkillOrigin,
  skillDirectory,
} from "@/lib/skill-origin";
import { SkillEditorPanel } from "@/components/skills/skill-editor-panel";
import { CnSkillsMarketPanel } from "@/components/skills/cn-skills-market";
import { getParkedSkillDraft } from "@/components/skills/skill-draft-store";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import lockStyles from "@/components/skills/skill-lock-badges.module.css";
import s from "./skills.module.css";

export type SkillTab = "builtin" | "official" | "market" | "stats" | "user";
export type SkillLang = "zh" | "en";

const VALID_SKILL_TABS = new Set<SkillTab>(["builtin", "official", "market", "stats", "user"]);

export function parseSkillTabParam(raw: string | null): SkillTab | null {
  if (!raw) return null;
  return VALID_SKILL_TABS.has(raw as SkillTab) ? (raw as SkillTab) : null;
}

export function childPath(parent: string | undefined, child: string): string | null {
  const normalized = parent?.trim().replace(/[\\/]+$/, "");
  if (!normalized) return null;
  const separator = normalized.includes("\\") ? "\\" : "/";
  return `${normalized}${separator}${child}`;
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

function sourceLabel(skill: SkillInfo): string {
  if (skill.provenance === "bundled") return "Hermes 内置";
  if (skill.provenance === "hub") return "官方技能库";
  if (skill.provenance === "external") return "外部目录";
  if (skill.provenance === "agent") return "用户自建";
  const origin = resolveSkillOrigin(skill);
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

export interface SkillRowProps {
  skill: SkillInfo;
  active: boolean;
  onSelect: () => void;
  onToggle: () => void;
  showBuiltinTag: boolean;
  essential: boolean;
  pending?: boolean;
}

export function SkillRow({ skill, active, onSelect, onToggle, essential, pending = false }: SkillRowProps) {
  const tr = translateSkill(skill.name, skill.description);
  const isTranslated = skill.name in skillTranslations;
  const effectiveEnabled = essential || skill.enabled;
  const lockReason = essential ? requiredSkillLockReason(skill.name) : undefined;
  const rowCanEdit = !essential && isSkillEditable(skill);
  const agentLockTooltip = rowCanEdit
    ? "已开启防改写锁定：禁止助手自动改写，仍允许你手动编辑"
    : "桌面端默认保持内置/必选技能只读，锁定后同时禁止助手自动改写；如需修改请先复制为我的技能";

  return (
    <div
      role="button"
      tabIndex={0}
      className={s.skillRow}
      data-active={active}
      data-disabled={!effectiveEnabled}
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
        <span className={s.skillRowName}>{tr.displayName}</span>
        <span className={s.skillToggleSlot} onClick={(e) => e.stopPropagation()}>
          {skill.locked ? (
            <span
              className={lockStyles.agentLockBadge}
              data-testid={`skill-row-locked-${skill.name}`}
              title={agentLockTooltip}
            >
              <SysShieldOkIcon size={12} aria-hidden="true" />
              防改写
            </span>
          ) : null}
          {essential ? (
            <>
              <span className={s.requiredBadge} title={lockReason}>
                <SysLockIcon size={12} aria-hidden="true" />
                系统必选
              </span>
              <button
                type="button"
                className={s.toggle}
                data-on="true"
                data-locked="true"
                disabled
                aria-label={`${tr.displayName}（系统必选，不可停用）`}
                title={lockReason}
              />
            </>
          ) : (
            <button
              type="button"
              className={s.toggle}
              data-on={skill.enabled}
              disabled={pending}
              aria-busy={pending || undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (pending) return;
                onToggle();
              }}
              aria-label={skill.enabled ? "停用" : "启用"}
            />
          )}
        </span>
      </div>
      {isTranslated && <div className={s.skillRowNameEn}>{skill.name}</div>}
      <div className={s.skillRowDesc}>{tr.description}</div>
    </div>
  );
}

export interface SkillDetailProps {
  skill: SkillInfo;
  tab: SkillTab;
  lang: SkillLang;
  setLang: (l: SkillLang) => void;
  profileName: string;
  profileOverride?: string | null;
  essential: boolean;
  pending?: boolean;
  lockPending?: boolean;
  lockUnsupported?: boolean;
  editingSeed?: EditingSkillTarget | null;
  targetMissing?: boolean;
  listStaleOrFailed?: boolean;
  listFetching?: boolean;
  listDataUpdatedAt?: number;
  deletable?: boolean;
  deleteBlockReason?: string | null;
  deleting?: boolean;
  onToggle: () => void;
  onToggleLock?: (loadedContentPath: string | null, capturedEditPath: string | null) => void;
  onDelete?: () => void;
  onStartEdit?: (initialContent: string, capturedPath: string) => void;
  onCancelEdit?: () => void;
  onSavedEdit?: (message: string) => void;
  onEditorDirtyChange?: (dirty: boolean) => void;
  onCopyBuiltin?: () => void;
  onRefetchSkills?: () => void;
}

export function SkillDetail({
  essential,
  pending = false,
  lockPending = false,
  lockUnsupported = false,
  editingSeed = null,
  targetMissing = false,
  listStaleOrFailed = false,
  listFetching = false,
  listDataUpdatedAt = 0,
  deletable = false,
  deleteBlockReason = null,
  deleting = false,
  skill,
  tab,
  lang,
  setLang,
  profileName,
  profileOverride,
  onToggle,
  onToggleLock,
  onDelete,
  onStartEdit,
  onCancelEdit,
  onSavedEdit,
  onEditorDirtyChange,
  onCopyBuiltin,
  onRefetchSkills,
}: SkillDetailProps) {
  const tr = translateSkill(skill.name, skill.description);
  const isTranslated = skill.name in skillTranslations;
  const effectiveCategory = resolveSkillCategory(skill.name, skill.category);
  const cnCategory = translateCategory(effectiveCategory);
  const effectiveEnabled = essential || skill.enabled;
  const lockReason = essential ? requiredSkillLockReason(skill.name) : undefined;
  const markdownQuery = useSkillMarkdown(skill.name, profileOverride);
  const markdown = markdownQuery.data;
  const markdownReady = Boolean(markdown && markdown.name === skill.name);
  const canEdit = !essential && isSkillEditable(skill);
  const canLock = isSkillLockable(skill);
  const capturedEditPath =
    editingSeed?.capturedPath ?? getParkedSkillDraft(profileName, skill.name)?.capturedPath ?? null;
  const pathConflict = detectSkillPathConflict(
    skill,
    markdownReady ? markdown?.path : null,
    capturedEditPath,
  );
  // Deduplicated one-shot list refresh when an initial path conflict is detected (R2 P2-1).
  const autoRefetchedConflictRef = useRef<string | null>(null);
  const conflictSignature = pathConflict
    ? `${profileName}::${skill.name}::${skill.skill_file ?? skill.source_path ?? ""}::${markdownReady ? (markdown?.path ?? "") : ""}::${capturedEditPath ?? ""}`
    : null;
  useEffect(() => {
    if (!conflictSignature || !onRefetchSkills) {
      autoRefetchedConflictRef.current = null;
      return;
    }
    if (autoRefetchedConflictRef.current === conflictSignature) return;
    autoRefetchedConflictRef.current = conflictSignature;
    onRefetchSkills();
  }, [conflictSignature, onRefetchSkills]);

  // Keep an active editor mounted even across transient editable -> bundled -> editable flickers (R2 P1-5).
  const targetReadOnly = Boolean(editingSeed && !canEdit);
  const showEditor = Boolean(editingSeed);
  const skillFile = markdown?.path || skill.skill_file || "";
  const resolvedSourcePath =
    skill.source_path || (markdown?.path ? skillDirectory(markdown.path) : "");
  const sourcePath =
    resolvedSourcePath || (markdownQuery.isError ? "内核没有返回来源目录" : "正在读取来源目录…");
  const lockToggleTitle = skill.locked
    ? "解除防改写锁定，允许助手自动更新此技能"
    : canEdit
      ? "锁定防改写：禁止助手自动改写，仍允许你手动编辑"
      : "锁定防改写：禁止助手自动改写（内置/必选技能在桌面端默认只读，如需修改请先复制为我的技能）";

  return (
    <section className={s.detail}>
      <div className={s.detailHead}>
        <div className={s.detailHeadRow1}>
          <h1 className={s.detailHeadTitle}>{tr.displayName}</h1>
        </div>
        <div className={s.detailHeadRow2}>
          <span className={`${s.rowTag} ${tab === "builtin" ? s.rowTagBuiltin : s.rowTagUser}`}>
            {tab === "builtin" ? "内置" : sourceLabel(skill)}
          </span>
          <div className={s.detailPills}>
            <Pill tone={effectiveEnabled ? "ok" : "neutral"}>
              <Dot tone={effectiveEnabled ? "ok" : "neutral"} />
              {effectiveEnabled ? "已启用" : "已停用"}
            </Pill>
            <Pill>分类 · {cnCategory}</Pill>
            {skill.locked ? (
              <Pill tone="warn">
                <SysShieldOkIcon size={12} aria-hidden="true" />
                防改写已锁
              </Pill>
            ) : null}
            {skill.pinned ? <Pill>已固定</Pill> : null}
            {!isTranslated && tab === "builtin" && (
              <Pill tone="warn">暂无翻译 · 显示英文原文</Pill>
            )}
          </div>
          <div className={s.detailHeadActions}>
            {essential ? (
              <button
                type="button"
                className={s.btn}
                disabled
                title={lockReason}
              >
                <SysLockIcon size={12} aria-hidden="true" />
                系统必选
              </button>
            ) : (
              <button
                type="button"
                className={s.btn}
                disabled={pending || deleting}
                aria-busy={pending || undefined}
                onClick={onToggle}
                title={skill.enabled ? "停用" : "启用"}
              >
                {pending ? "处理中…" : skill.enabled ? "停用" : "启用"}
              </button>
            )}
            {canLock && onToggleLock ? (
              lockUnsupported ? (
                <button
                  type="button"
                  className={s.btn}
                  disabled
                  title="当前内核版本不支持防改写锁定，请升级内核。"
                >
                  <SysShieldIcon size={12} aria-hidden="true" />
                  防改写锁不可用
                </button>
              ) : (
                <button
                  type="button"
                  className={s.btn}
                  disabled={lockPending || deleting}
                  aria-busy={lockPending || undefined}
                  onClick={() =>
                    onToggleLock(markdownReady ? (markdown?.path ?? null) : null, capturedEditPath)
                  }
                  title={lockToggleTitle}
                >
                  {skill.locked ? (
                    <SysUnlockIcon size={12} aria-hidden="true" />
                  ) : (
                    <SysShieldIcon size={12} aria-hidden="true" />
                  )}
                  {lockPending
                    ? skill.locked
                      ? "解锁中…"
                      : "锁定中…"
                    : skill.locked
                      ? "解除锁定"
                      : "锁定防改写"}
                </button>
              )
            ) : null}
            {deletable && onDelete ? (
              <Button
                type="button"
                variant="outline"
                tone="danger"
                size="md"
                disabled={pending || deleting || showEditor}
                loading={deleting}
                leadingIcon={deleting ? undefined : <ChatDeleteIcon size={12} />}
                onClick={onDelete}
                title={`删除技能 ${skill.name}`}
              >
                {deleting ? "删除中…" : "删除"}
              </Button>
            ) : null}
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
          <div className={lockStyles.readonlyRow}>
            <div className={s.readonlyNotice}>
              <SysLockIcon size={12} className={s.readonlyLock} aria-hidden="true" />
              <span>
                {essential
                  ? `${lockReason} 如需参考或改写，可复制一份到“我的技能”。`
                  : "内置只读技能，仅支持启停；如需修改请复制一份到“我的技能”。"}
              </span>
            </div>
            {onCopyBuiltin ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                leadingIcon={<CtrlPlusIcon size={12} />}
                onClick={onCopyBuiltin}
              >
                复制为我的技能
              </Button>
            ) : null}
          </div>
        )}
        {skill.locked ? (
          <div className={lockStyles.lockInfoNotice} role="note">
            <SysShieldOkIcon size={12} aria-hidden="true" />
            <span>
              {canEdit
                ? "已开启防改写锁定，助手不会自动修改此技能，你仍可手动编辑。"
                : "内置技能默认只读，锁定后助手不会自动修改；如需修改请先复制为我的技能。"}
            </span>
          </div>
        ) : null}
        {lockUnsupported ? (
          <div className={lockStyles.lockUnsupportedNotice} role="status">
            <SysInfoIcon size={12} aria-hidden="true" />
            <span>当前内核版本不支持防改写锁定，请升级内核。</span>
          </div>
        ) : null}
        {tab === "user" && !deletable && deleteBlockReason && (
          <div className={s.readonlyNotice}>
            <SysLockIcon size={12} className={s.readonlyLock} aria-hidden="true" />
            <span>{deleteBlockReason}</span>
          </div>
        )}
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
          </div>
        </section>

        <section className={s.sec}>
          <div className={s.secHead}>
            <h2>SKILL.md</h2>
            <div className={s.secHeadRight}>
              {!showEditor && markdown?.content ? (
                <CopyButton text={markdown.content} className={s.btn}>
                  <ChatCopyIcon size={12} />
                  复制 Markdown
                </CopyButton>
              ) : null}
              {!showEditor && canEdit && onStartEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  leadingIcon={<ChatEditIcon size={12} />}
                  disabled={
                    markdownQuery.isLoading ||
                    markdownQuery.isError ||
                    !markdownReady ||
                    Boolean(pathConflict) ||
                    deleting
                  }
                  onClick={() => {
                    if (!markdown || !markdownReady || pathConflict) return;
                    onStartEdit(markdown.content, markdown.path);
                  }}
                >
                  编辑 SKILL.md
                </Button>
              ) : null}
              {!showEditor && !canEdit && tab === "builtin" && onCopyBuiltin ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  leadingIcon={<CtrlPlusIcon size={12} />}
                  onClick={onCopyBuiltin}
                >
                  复制为我的技能
                </Button>
              ) : null}
            </div>
          </div>
          {!showEditor && pathConflict ? (
            <Alert
              tone="error"
              size="sm"
              role="alert"
              actions={
                onRefetchSkills ? (
                  <Button type="button" variant="outline" size="xs" onClick={onRefetchSkills}>
                    刷新列表
                  </Button>
                ) : undefined
              }
            >
              {pathConflict}
            </Alert>
          ) : null}
          {showEditor && editingSeed ? (
            <SkillEditorPanel
              key={`${profileName}::${skill.name}`}
              skill={skill}
              displayName={tr.displayName}
              baselineContent={editingSeed.initialContent}
              latestDiskContent={markdownReady && markdown ? markdown.content : null}
              initialDraft={editingSeed.initialDraft}
              capturedPath={editingSeed.capturedPath}
              latestContentPath={markdownReady ? (markdown?.path ?? null) : null}
              profileName={profileName}
              profileOverride={profileOverride}
              targetMissing={targetMissing}
              targetReadOnly={targetReadOnly}
              listStaleOrFailed={listStaleOrFailed}
              listFetching={listFetching}
              listDataUpdatedAt={listDataUpdatedAt}
              restoredFromPark={editingSeed.restoredFromPark}
              onDirtyChange={onEditorDirtyChange ?? (() => {})}
              onSaved={onSavedEdit ?? (() => {})}
              onCancel={onCancelEdit ?? (() => {})}
              onRefetchSkills={onRefetchSkills}
            />
          ) : (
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
          )}
        </section>

        <section className={s.sec}>
          <div className={s.secHead}>
            <h2>来源目录</h2>
          </div>
          <div className={`${s.descriptionCard} ${s.sourceCard}`}>
            <div className={s.sourceRow}>
              <DocFolderIcon size={16} className={s.sourceIcon} />
              <div className={s.sourceText}>
                <span className={s.sourceLabel}>所在目录</span>
                <code>{sourcePath}</code>
              </div>
              {resolvedSourcePath && (
                <CopyButton text={resolvedSourcePath} className={s.btn}>
                  <ChatCopyIcon size={12} />
                  复制
                </CopyButton>
              )}
            </div>
            {skillFile && (
              <div className={s.sourceRow}>
                <DocFolderIcon size={16} className={s.sourceIcon} />
                <div className={s.sourceText}>
                  <span className={s.sourceLabel}>SKILL.md</span>
                  <code>{skillFile}</code>
                </div>
                <CopyButton text={skillFile} className={s.btn}>
                  <ChatCopyIcon size={12} />
                  复制
                </CopyButton>
              </div>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}

export function UserEmptyState({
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
        <NavUserIcon size={28} />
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
          <DocFolderIcon size={12} />
          打开 ~/.hermes/skills/
        </button>
        <button type="button" className={s.btnPrimary} onClick={onCopy} disabled={!canCopy}>
          <CtrlPlusIcon size={12} />
          复制内置技能
        </button>
      </div>
      {message && <div className={s.emptyStateMessage} role="status">{message}</div>}
    </div>
  );
}

export function SkillMarket({
  profileOverride,
  onOpenInstalledSkill,
}: {
  profileOverride?: string | null;
  onOpenInstalledSkill?: (name: string) => void;
} = {}) {
  const externalGrid = (
    <div className={s.marketGrid} aria-label="技能市场与目录">
      {marketplaces.map((item) => (
        <a key={item.url} className={s.marketCard} href={item.url} target="_blank" rel="noreferrer">
          <div className={s.marketCardHead}>
            <h2>{item.name}</h2>
            <span>{item.host}</span>
          </div>
          <p className={s.marketTagline}>{item.tagline}</p>
          <p className={s.marketWhy}>{item.why}</p>
          <span className={s.marketCta}>
            {item.cta}
            <NavExternalIcon size={12} />
          </span>
        </a>
      ))}
    </div>
  );

  return (
    <section className={s.marketPage}>
      <PlacementSlot slot="skills.market" className={s.marketSlot} />
      <CnSkillsMarketPanel
        profileOverride={profileOverride}
        onOpenInstalledSkill={onOpenInstalledSkill}
        renderExternalMarketplaces={(mode) =>
          mode === "secondary" ? (
            <div className={s.marketSecondary}>
              <h2 className={s.marketSecondaryTitle}>更多社区技能目录</h2>
              {externalGrid}
            </div>
          ) : (
            <>
              <div className={s.marketHero}>
                <h1>去哪找好用的技能？</h1>
                <p>
                  下面这几个网站都能找技能：有的像精选书单，帮你先筛一遍；有的像搜索引擎，
                  适合按场景慢慢淘。找到合适的，按页面上的说明安装到 Hermes 即可。
                </p>
              </div>
              {externalGrid}
            </>
          )
        }
      />
    </section>
  );
}

/* ── 分类整组开关 ─────────────────────────────────────────── */

export function CategorySwitch({ label, skills, lockedCount = 0, pending, onSwitch }: {
  label: string;
  skills: SkillInfo[];
  lockedCount?: number;
  pending: boolean;
  onSwitch: (action: "enable" | "disable", names: string[]) => void;
}) {
  if (skills.length === 0) return null; // 只有系统必选技能的分类没有可关的
  const anyOn = skills.some((sk) => sk.enabled);
  const title = anyOn
    ? lockedCount > 0
      ? `关闭「${label}」组内 ${skills.length} 个可停用技能（自动跳过 ${lockedCount} 个系统必选）`
      : `关闭「${label}」组内全部 ${skills.length} 个技能`
    : `开启「${label}」组内 ${skills.length} 个可停用技能`;
  return (
    <button
      type="button"
      className={s.groupSwitch}
      disabled={pending}
      title={title}
      aria-label={`${anyOn ? "关闭" : "开启"}「${label}」整组${anyOn && lockedCount > 0 ? `（跳过 ${lockedCount} 个系统必选）` : ""}`}
      onClick={() => onSwitch(anyOn ? "disable" : "enable", skills.map((sk) => sk.name))}
    >
      {anyOn ? "整组关闭" : "整组开启"}
    </button>
  );
}
