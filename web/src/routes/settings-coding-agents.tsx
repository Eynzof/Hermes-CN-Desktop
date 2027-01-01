// 「编程 Agent」设置分区：15 款内置 CLI 紧凑双列管理面。
//
// Rust 声明式注册表负责 PATH 短路快检与零密文登录态探测；
// 委派技能按当前档案管理，未安装的官方离线技能支持一键安装并启用。
import { useEffect, useMemo, useState } from "react";
import {
  ChatCopyIcon,
  CodingAgentBrandIcon,
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  DocFolderOpenIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysKeyIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { CodingAgentStatus, SkillInfo } from "@hermes/protocol";
import { Button, LoadingState, SegmentedControl, Tooltip } from "@hermes/shared-ui";
import { formatOfficialSkillInstallError } from "@/components/skills/skill-errors";
import { CopyButton } from "@/components/ui/copy-button";
import { DiagnosticCopyButton } from "@/components/ui/diagnostic-copy-button";
import { useCodingAgentsCheck } from "@/hooks/use-coding-agents";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  useInstallOfficialSkill,
  useOfficialOfflineSkills,
  useSkills,
  useToggleSkill,
} from "@/hooks/use-skills";
import cs from "./coding-agents.module.css";

type AgentFilter = "all" | "installed" | "uninstalled";

const LOGIN_LABELS: Record<CodingAgentStatus["loginState"], string> = {
  logged_in: "已登录",
  expired: "登录已过期",
  not_logged_in: "未登录",
  unknown: "登录未知",
};

const FALLBACK_DESCRIPTIONS: Record<string, string> = {
  dsh: "DeepSeek 官方命令行编程 Agent",
  codex: "OpenAI 出品的命令行编程 Agent",
  antigravity: "Google Antigravity 命令行编程 Agent",
  "claude-code": "Anthropic 出品的命令行编程 Agent",
  "gemini-cli": "Google 开源命令行编程 Agent",
  opencode: "多模型开源终端编程 Agent",
  pi: "极简可扩展的多模型编程 Agent",
  zcode: "智谱 AI / Z.ai 编程智能体（桌面端与 CLI）",
  "qwen-code": "阿里通义千问开源命令行编程 Agent",
  "kimi-code": "月之暗面 Kimi 官方命令行编程 Agent",
  qoder: "阿里云 Qoder 命令行编程 Agent",
  codebuddy: "腾讯云 CodeBuddy 命令行编程 Agent",
  traecli: "字节跳动 TRAE 官方商业版编程 CLI",
  mcode: "MiniMax 官方命令行编程 Agent",
  "cursor-agent": "Cursor 官方命令行编程 Agent",
};

function resolveAgentDescription(agent: CodingAgentStatus): string {
  return agent.description?.trim() || FALLBACK_DESCRIPTIONS[agent.id] || "命令行编程 Agent";
}

function isUrlHint(hint: string): boolean {
  return /^https?:\/\//i.test(hint.trim());
}

/** 提炼短版本号供卡片标题行胶囊展示；异常错误文本不作为版本胶囊显示（保留在详情抽屉）。 */
export function formatCompactVersion(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u4e00-\u9fff]/.test(trimmed)) return null;
  const calver = trimmed.match(/\b(20\d{2}\.\d{2}\.\d{2}(?:[-+][0-9a-zA-Z.-]+)?)\b/);
  if (calver?.[1]) return calver[1];
  const semver = trimmed.match(/v?(\d+\.\d+\.\d+(?:[-+][0-9a-zA-Z.-]+)?)/);
  if (semver?.[1]) return `v${semver[1]}`;
  const firstToken = trimmed.split(/\s+/)[0];
  return firstToken && firstToken.length <= 24 ? firstToken : null;
}

/** 从中文登录提示里提取可直接复制执行的 CLI 命令；提取不到时回退原提示文本。 */
function extractCopyableLoginText(loginHint: string): string {
  const match = loginHint.match(/运行\s+([a-z0-9_.-]+(?:\s+[a-z0-9_.-]+)*)/i);
  return match?.[1]?.trim() || loginHint;
}

/** 排序桶：已安装且已登录 -> 已安装（登录未知）-> 已安装未登录/过期 -> 未安装（同桶保持注册表原序）。 */
function agentSortBucket(agent: CodingAgentStatus): number {
  if (!agent.installed) return 3;
  if (agent.loginState === "logged_in") return 0;
  if (agent.loginState === "unknown") return 1;
  return 2;
}

export function sortCodingAgents(agents: readonly CodingAgentStatus[]): CodingAgentStatus[] {
  return agents
    .map((agent, index) => ({ agent, index }))
    .sort((a, b) => {
      const bucketDiff = agentSortBucket(a.agent) - agentSortBucket(b.agent);
      return bucketDiff !== 0 ? bucketDiff : a.index - b.index;
    })
    .map((item) => item.agent);
}

function loginPillTone(state: CodingAgentStatus["loginState"]): "ok" | "warning" | "unknown" {
  if (state === "logged_in") return "ok";
  if (state === "not_logged_in" || state === "expired") return "warning";
  return "unknown";
}

function isAgentReady(agent: CodingAgentStatus, skillEnabled: boolean): boolean {
  return (
    skillEnabled &&
    agent.installed &&
    agent.loginState !== "expired" &&
    agent.loginState !== "not_logged_in"
  );
}

export function DelegationSkillControl({
  agent,
  skill,
  onToggle,
  onInstall,
  pending,
}: {
  agent: CodingAgentStatus;
  skill: SkillInfo | undefined;
  onToggle: (name: string, enabled: boolean) => void;
  onInstall?: () => void;
  pending: boolean;
}) {
  if (!skill && !onInstall) {
    return (
      <div
        className={cs.skillControl}
        data-delegation-skill="true"
        data-state="missing"
        role="group"
        aria-label={`${agent.label} 委派技能`}
      >
        <Tooltip content={`当前内核暂未找到「${agent.skillName}」技能，请更新内核后再试。`}>
          <span className={cs.skillMissingTag} role="status">
            <SysWarnIcon size={12} aria-hidden="true" />
            技能缺失
          </span>
        </Tooltip>
      </div>
    );
  }

  const enabled = skill?.enabled ?? false;
  const state = enabled ? "enabled" : skill ? "disabled" : "installable";
  const label = pending
    ? "处理中…"
    : enabled
      ? "已启用"
      : skill
        ? "启用技能"
        : "安装并启用";
  const tooltipText = enabled
    ? `点击停用「${agent.skillName}」委派技能`
    : skill
      ? `启用后可在对话中将任务交给 ${agent.label}`
      : `从离线官方技能库一键安装并启用「${agent.skillName}」`;

  return (
    <div
      className={cs.skillControl}
      data-delegation-skill="true"
      data-state={state}
      role="group"
      aria-label={`${agent.label} 委派技能`}
    >
      <Tooltip content={tooltipText}>
        <Button
          variant={enabled ? "soft" : "outline"}
          tone={enabled ? "success" : "neutral"}
          size="xs"
          type="button"
          aria-pressed={enabled}
          loading={pending}
          loadingLabel="处理中…"
          leadingIcon={enabled && !pending ? <CtrlCheckIcon size={12} aria-hidden="true" /> : undefined}
          onClick={() => (skill ? onToggle(skill.name, !enabled) : onInstall?.())}
        >
          {label}
        </Button>
      </Tooltip>
    </div>
  );
}

export function CodingAgentToolbar({
  isFetching,
  hasBridge,
  onRefresh,
  diagnostics,
}: {
  isFetching: boolean;
  hasBridge: boolean;
  onRefresh: () => void;
  diagnostics: () => string;
}) {
  return (
    <div className={cs.toolbar} role="toolbar" aria-label="编程 Agent 操作">
      <Button
        className={cs.toolbarButton}
        variant="outline"
        size="md"
        type="button"
        data-coding-agent-action="true"
        onClick={onRefresh}
        disabled={!hasBridge}
        loading={isFetching}
        leadingIcon={<ImRefreshIcon size={16} />}
      >
        刷新检测
      </Button>
      <DiagnosticCopyButton
        className={cs.toolbarButton}
        data-coding-agent-action="true"
        text={diagnostics}
      />
    </div>
  );
}

function AgentCard({
  agent,
  skill,
  skillControl,
  skillError,
  onOpenPath,
  onOpenExternal,
}: {
  agent: CodingAgentStatus;
  skill: SkillInfo | undefined;
  skillControl: React.ReactNode;
  skillError?: string;
  onOpenPath: (path: string | undefined) => Promise<void>;
  onOpenExternal: (url: string | undefined) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const compactVersion = agent.installed ? formatCompactVersion(agent.version) : null;
  const ready = isAgentReady(agent, Boolean(skill?.enabled));
  const needsLogin =
    agent.installed &&
    (agent.loginState === "not_logged_in" || agent.loginState === "expired");
  const canOpenPath = Boolean(
    agent.installed && agent.path && window.hermesDesktop?.openWorkspacePath,
  );
  const urlInstall = !agent.installed && isUrlHint(agent.installHint);

  return (
    <section
      className={cs.card}
      data-coding-agent-card="true"
      data-agent-id={agent.id}
      data-installed={agent.installed ? "true" : "false"}
      data-ready={ready ? "true" : undefined}
    >
      {/* Zone 1: 品牌图标 + 标题/版本 + 单行简介 + 内联委派技能开关 */}
      <header className={cs.cardHeader}>
        <div className={cs.identity}>
          <div className={cs.iconBadge} aria-hidden="true">
            <CodingAgentBrandIcon brand={agent.brandId ?? agent.id} size={20} />
          </div>
          <div className={cs.identityText}>
            <div className={cs.titleRow}>
              <h3 className={cs.title}>{agent.label}</h3>
              {compactVersion ? (
                <code className={cs.versionPill}>{compactVersion}</code>
              ) : null}
            </div>
            <p className={cs.description}>{resolveAgentDescription(agent)}</p>
          </div>
        </div>
        <div className={cs.skillSlot}>{skillControl}</div>
      </header>

      {skillError ? (
        <p className={cs.inlineError} role="alert">
          {skillError}
        </p>
      ) : null}

      {/* Zone 2: 状态胶囊 + 展开详情开关 + 单行最相关操作 */}
      <div className={cs.cardBody}>
        <div className={cs.statusRow}>
          <div className={cs.statusPills} aria-label={`${agent.label} 当前状态`}>
            <span className={cs.statusPill} data-status={agent.installed ? "ok" : "unknown"}>
              <span className={cs.statusDot} aria-hidden="true" />
              {agent.installed ? "已安装" : "未安装"}
            </span>
            {agent.installed ? (
              <span className={cs.statusPill} data-status={loginPillTone(agent.loginState)}>
                <SysKeyIcon size={12} aria-hidden="true" />
                {LOGIN_LABELS[agent.loginState]}
              </span>
            ) : null}
          </div>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? `收起 ${agent.label} 详情` : `展开 ${agent.label} 详情`}
            onClick={() => setExpanded((prev) => !prev)}
            trailingIcon={
              <CtrlChevronDownIcon
                size={12}
                className={cs.chevron}
                data-open={expanded ? "true" : undefined}
                aria-hidden="true"
              />
            }
          >
            详情
          </Button>
        </div>

        <div className={cs.contextRow}>
          {!agent.installed ? (
            <>
              <div className={cs.contextContent}>
                <code className={cs.monoInline}>
                  {urlInstall ? `${agent.installHint}（桌面端 / 源码编译）` : agent.installHint}
                </code>
              </div>
              <div className={cs.contextActions}>
                {urlInstall ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    leadingIcon={<NavExternalIcon size={12} aria-hidden="true" />}
                    onClick={() => void onOpenExternal(agent.docsUrl ?? agent.installHint)}
                  >
                    官网
                  </Button>
                ) : null}
                <CopyButton
                  variant="ghost"
                  size="xs"
                  text={agent.installHint}
                  copiedLabel="已复制"
                  aria-label={`复制 ${agent.label} 安装指引`}
                >
                  <ChatCopyIcon size={12} aria-hidden="true" />
                  复制
                </CopyButton>
              </div>
            </>
          ) : needsLogin ? (
            <>
              <div className={cs.contextContent}>
                <span className={cs.hintInline}>{agent.loginHint}</span>
              </div>
              <div className={cs.contextActions}>
                <CopyButton
                  variant="ghost"
                  size="xs"
                  text={extractCopyableLoginText(agent.loginHint)}
                  copiedLabel="已复制"
                  aria-label={`复制 ${agent.label} 登录命令`}
                >
                  <ChatCopyIcon size={12} aria-hidden="true" />
                  复制
                </CopyButton>
              </div>
            </>
          ) : (
            <div className={cs.contextContent}>
              <code className={cs.skillChip}>{agent.skillName}</code>
              {agent.loginDetail ? (
                <span className={cs.detailInline}>{agent.loginDetail}</span>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Zone 3: 可折叠详情抽屉（默认收起） */}
      {expanded ? (
        <div className={cs.drawer} data-coding-agent-drawer="true">
          {agent.installed && agent.version ? (
            <div className={cs.drawerRow}>
              <span className={cs.drawerLabel}>版本</span>
              <span className={cs.drawerValue} data-mono="true">
                {agent.version}
              </span>
            </div>
          ) : null}
          {agent.installed && agent.path ? (
            <div className={cs.drawerRow}>
              <span className={cs.drawerLabel}>路径</span>
              <div className={cs.drawerPathWrap}>
                <span className={cs.drawerPathText}>{agent.path}</span>
                {canOpenPath ? (
                  <Button
                    variant="outline"
                    size="xs"
                    type="button"
                    leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />}
                    onClick={() => void onOpenPath(agent.path)}
                  >
                    打开目录
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className={cs.drawerRow}>
            <span className={cs.drawerLabel}>配置目录</span>
            <span className={cs.drawerValue} data-mono="true">
              {agent.configDir}
            </span>
          </div>
          <div className={cs.drawerRow}>
            <span className={cs.drawerLabel}>登录说明</span>
            <span className={cs.drawerValue}>{agent.loginDetail || agent.loginHint}</span>
          </div>
          <div className={cs.drawerRow}>
            <span className={cs.drawerLabel}>委派技能</span>
            <span className={cs.drawerValue} data-mono="true">
              {agent.skillName}
            </span>
          </div>
          {agent.docsUrl ? (
            <div className={cs.drawerFooter}>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                leadingIcon={<NavExternalIcon size={12} aria-hidden="true" />}
                onClick={() => void onOpenExternal(agent.docsUrl)}
              >
                官方文档
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function CodingAgentsSection({ showHeading = true }: { showHeading?: boolean }) {
  const query = useCodingAgentsCheck();
  const data = query.data;
  const activeProfile = useActiveProfileName();
  const skillsQuery = useSkills();
  const toggleSkill = useToggleSkill();
  const installOfficialSkill = useInstallOfficialSkill();
  const { reset: resetInstall, variables: installTarget } = installOfficialSkill;
  const [filter, setFilter] = useState<AgentFilter>("all");

  useEffect(() => {
    resetInstall();
  }, [activeProfile, resetInstall]);

  const hasBridge =
    typeof window !== "undefined" && Boolean(window.hermesDesktop?.codingAgentsCheck);

  const skillByName = useMemo(() => {
    const map = new Map<string, SkillInfo>();
    for (const skill of skillsQuery.data ?? []) map.set(skill.name, skill);
    return map;
  }, [skillsQuery.data]);

  const officialQuery = useOfficialOfflineSkills(undefined, {
    enabled: Boolean(
      skillsQuery.data && data?.agents.some((agent) => !skillByName.has(agent.skillName)),
    ),
  });

  const sortedAgents = useMemo(() => sortCodingAgents(data?.agents ?? []), [data?.agents]);

  const installedCount = useMemo(
    () => sortedAgents.filter((agent) => agent.installed).length,
    [sortedAgents],
  );
  const uninstalledCount = sortedAgents.length - installedCount;

  const visibleAgents = useMemo(() => {
    if (filter === "installed") return sortedAgents.filter((a) => a.installed);
    if (filter === "uninstalled") return sortedAgents.filter((a) => !a.installed);
    return sortedAgents;
  }, [filter, sortedAgents]);

  const readyCount = useMemo(
    () =>
      sortedAgents.filter((agent) =>
        isAgentReady(agent, Boolean(skillByName.get(agent.skillName)?.enabled)),
      ).length,
    [sortedAgents, skillByName],
  );

  const total = sortedAgents.length;
  const checked = Boolean(data) && !skillsQuery.isPending;
  const allReady = checked && total > 0 && readyCount === total;

  let badgeLabel = data || query.isLoading ? "检测中" : "未连接";
  let badgeTone: "ok" | "muted" | "empty" = "muted";
  if (data && total === 0) {
    badgeLabel = "暂无结果";
    badgeTone = "empty";
  } else if (checked) {
    badgeLabel = `${readyCount}/${total} 已就绪`;
    badgeTone = readyCount > 0 ? "ok" : "muted";
  }

  const summaryText =
    data && total === 0
      ? "未检测到编程 Agent"
      : allReady
        ? "全部编程 CLI 已就绪"
        : "本机编程 CLI 委派管理";

  const filterOptions = useMemo(
    () => [
      { value: "all" as const, label: "全部", count: total },
      { value: "installed" as const, label: "已安装", count: installedCount },
      { value: "uninstalled" as const, label: "未安装", count: uninstalledCount },
    ],
    [installedCount, total, uninstalledCount],
  );

  const openPath = async (path: string | undefined) => {
    if (!path || !window.hermesDesktop?.openWorkspacePath) return;
    await window.hermesDesktop.openWorkspacePath({ path }).catch(() => undefined);
  };

  const openExternal = async (url: string | undefined) => {
    if (!url) return;
    if (window.hermesDesktop?.openExternalUrl) {
      await window.hermesDesktop.openExternalUrl({ url }).catch(() => undefined);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const diagnostics = () =>
    JSON.stringify({ generatedAt: new Date().toISOString(), codingAgents: data ?? null }, null, 2);

  const resolveSkillUi = (agent: CodingAgentStatus, skill: SkillInfo | undefined) => {
    if (!skill) {
      const failed = skillsQuery.isError
        ? skillsQuery
        : officialQuery.isError
          ? officialQuery
          : null;
      if (failed) {
        return {
          control: (
            <Button
              variant="outline"
              size="xs"
              type="button"
              onClick={() => void failed.refetch()}
            >
              重试技能
            </Button>
          ),
          error: "暂时无法查询委派技能。",
        };
      }
      if (skillsQuery.isPending || officialQuery.isPending) {
        return {
          control: <span className={cs.skillLoadingTag}>加载中…</span>,
          error: undefined,
        };
      }
    }

    const official = skill
      ? undefined
      : officialQuery.data?.skills.find(
          (item) =>
            item.name === agent.skillName ||
            item.identifier.split("/").pop() === agent.skillName,
        );
    const isInstallTarget =
      official &&
      installTarget?.profile === activeProfile &&
      installTarget.identifier === official.identifier;
    const isToggleTarget = Boolean(
      skill && toggleSkill.isPending && toggleSkill.variables?.name === skill.name,
    );

    return {
      control: (
        <DelegationSkillControl
          agent={agent}
          skill={skill}
          onToggle={(name, enabled) => toggleSkill.mutate({ name, enabled })}
          onInstall={
            official
              ? () =>
                  installOfficialSkill.mutate({
                    identifier: official.identifier,
                    profile: activeProfile,
                  })
              : undefined
          }
          pending={
            skill
              ? isToggleTarget
              : Boolean(isInstallTarget && installOfficialSkill.isPending)
          }
        />
      ),
      error:
        isInstallTarget && installOfficialSkill.error
          ? formatOfficialSkillInstallError(agent.skillName, installOfficialSkill.error)
          : undefined,
    };
  };

  return (
    <div className={cs.page}>
      {showHeading ? <h2 className={cs.heading}>编程 Agent</h2> : null}

      <div className={cs.summaryBar} data-ok={allReady ? "true" : undefined}>
        <div className={cs.summaryLead}>
          <span className={cs.readyPill} data-tone={badgeTone}>
            {badgeTone === "ok" ? <SysSuccessIcon size={12} aria-hidden="true" /> : null}
            {badgeLabel}
          </span>
          <p className={cs.summarySub}>{summaryText}</p>
        </div>

        <div className={cs.summaryControls}>
          {data && total > 0 ? (
            <SegmentedControl
              value={filter}
              options={filterOptions}
              onValueChange={setFilter}
              ariaLabel="筛选编程 Agent"
              size="sm"
              surface="bordered"
            />
          ) : null}
          <CodingAgentToolbar
            isFetching={query.isFetching}
            hasBridge={hasBridge}
            onRefresh={() => void query.refetch()}
            diagnostics={diagnostics}
          />
        </div>
      </div>

      {!hasBridge ? (
        <div className={cs.notice} data-tone="error">
          检测编程 Agent 需要在桌面端进行。
        </div>
      ) : null}

      {query.isError ? (
        <div className={cs.notice} data-tone="error" role="alert">
          本机编程 Agent 检测未能完成，请点击「刷新检测」重试。
        </div>
      ) : null}

      {data && visibleAgents.length > 0 ? (
        <div className={cs.grid} data-coding-agent-grid="true">
          {visibleAgents.map((agent) => {
            const skill = skillByName.get(agent.skillName);
            const { control, error } = resolveSkillUi(agent, skill);
            return (
              <AgentCard
                key={agent.id}
                agent={agent}
                skill={skill}
                skillControl={control}
                skillError={error}
                onOpenPath={openPath}
                onOpenExternal={openExternal}
              />
            );
          })}
        </div>
      ) : null}

      {data && total > 0 && visibleAgents.length === 0 ? (
        <div className={cs.emptyFilter}>
          <span>当前筛选下没有匹配的编程 Agent。</span>
          <Button variant="ghost" size="xs" type="button" onClick={() => setFilter("all")}>
            查看全部
          </Button>
        </div>
      ) : null}

      {!data && query.isLoading ? (
        <LoadingState variant="block" label="正在检测本机编程 Agent…" />
      ) : null}
    </div>
  );
}
