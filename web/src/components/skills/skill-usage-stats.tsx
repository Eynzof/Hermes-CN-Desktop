import { useMemo, useState } from "react";
import {
  AiSkillsIcon,
  AiToolsIcon,
  CtrlChevronRightIcon,
  ImRefreshIcon,
  SysAnalyticsIcon,
  SysClockIcon,
} from "@hermes/icons";
import type { AnalyticsResponse, SkillInfo } from "@hermes/protocol";
import { Button, LoadingIndicator, LoadingState } from "@hermes/shared-ui";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatOperationError } from "@/lib/error-normalizer";
import { relativeTime } from "@/lib/format";
import { isUserSkill, normalizedSkillDirPath } from "@/lib/skill-origin";
import { resolveSkillCategory, skillTranslations } from "@/lib/skill-translations";
import s from "./skill-usage-stats.module.css";

const PERIODS = [
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
  { days: 90, label: "90 天" },
] as const;

type SkillUsageEntry = AnalyticsResponse["skills"]["top_skills"][number];
export type InstalledSkillTab = "builtin" | "user";
export type SkillsAvailabilityStatus = "loading" | "ready" | "error";

export interface SkillUsageRow extends SkillUsageEntry {
  displayName: string;
  invocationShare: number;
  matchedSkill: SkillInfo | null;
  installedTab: InstalledSkillTab | null;
}

export interface SkillUsageStatsProps {
  profileOverride?: string | null;
  /** Skills currently installed in the scoped profile, used to resolve jump targets and availability. */
  availableSkills?: readonly SkillInfo[];
  /** Availability query status for `availableSkills` so loading/error never mislabels rows as uninstalled. */
  skillsStatus?: SkillsAvailabilityStatus;
  /** Called when the user clicks an installed skill row or the top-called KPI metric card. */
  onSelectSkill?: (skill: SkillInfo) => void;
}

function uniqueMatch(matches: readonly SkillInfo[]): SkillInfo | null {
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

function matchSkillByRelativePath(
  candidatePath: string,
  skills: readonly SkillInfo[],
): SkillInfo | null {
  const lowerCand = candidatePath.toLowerCase();

  // 1) Exact & case-insensitive match against skill directory suffix (`skill_file` / `source_path`).
  const dirExact = uniqueMatch(
    skills.filter((sk) => {
      const dir = normalizedSkillDirPath(sk.skill_file || sk.source_path);
      return Boolean(dir && (dir === candidatePath || dir.endsWith(`/${candidatePath}`)));
    }),
  );
  if (dirExact) return dirExact;

  const dirCi = uniqueMatch(
    skills.filter((sk) => {
      const dir = normalizedSkillDirPath(sk.skill_file || sk.source_path)?.toLowerCase();
      return Boolean(dir && (dir === lowerCand || dir.endsWith(`/${lowerCand}`)));
    }),
  );
  if (dirCi) return dirCi;

  // 2) Match against `<category>/<name>` (raw backend category or resolved UI category).
  const catExact = uniqueMatch(
    skills.filter((sk) => {
      const rawCat = sk.category?.trim();
      const resolvedCat = resolveSkillCategory(sk.name, sk.category);
      return (
        (Boolean(rawCat) && `${rawCat}/${sk.name}` === candidatePath) ||
        `${resolvedCat}/${sk.name}` === candidatePath
      );
    }),
  );
  if (catExact) return catExact;

  return uniqueMatch(
    skills.filter((sk) => {
      const rawCat = sk.category?.trim().toLowerCase();
      const resolvedCat = resolveSkillCategory(sk.name, sk.category).toLowerCase();
      const skName = sk.name.toLowerCase();
      return (
        (Boolean(rawCat) && `${rawCat}/${skName}` === lowerCand) ||
        `${resolvedCat}/${skName}` === lowerCand
      );
    }),
  );
}

/**
 * Resolves a historical analytics skill identifier (`skill_view` / `skill_manage` `name` argument)
 * against the currently scoped profile's installed `SkillInfo` list without ambiguous guesses.
 */
export function resolveSkillForUsageEntry(
  rawSkillKey: string,
  skills: readonly SkillInfo[],
): SkillInfo | null {
  if (!skills.length) return null;
  const trimmed = rawSkillKey.trim();
  if (!trimmed) return null;

  // 1) Exact match on `skill.name` (raw first, then trimmed).
  const exact =
    skills.find((sk) => sk.name === rawSkillKey) ??
    (trimmed !== rawSkillKey ? skills.find((sk) => sk.name === trimmed) : undefined);
  if (exact) return exact;

  // 2) Case-insensitive unique match on `skill.name`.
  const lowerTrimmed = trimmed.toLowerCase();
  const ciExact = uniqueMatch(
    skills.filter((sk) => sk.name.trim().toLowerCase() === lowerTrimmed),
  );
  if (ciExact) return ciExact;

  // 3) Path-qualified (`category/name`, `03-fine-tuning/axolotl`) or `namespace:name` forms.
  const normalizedPath = trimmed.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (normalizedPath.includes("/")) {
    const byPath = matchSkillByRelativePath(normalizedPath, skills);
    if (byPath) return byPath;
  } else if (normalizedPath.includes(":") && !/^[a-zA-Z]:/.test(normalizedPath)) {
    const colonAsPath = normalizedPath.replace(":", "/");
    const byColonPath = matchSkillByRelativePath(colonAsPath, skills);
    if (byColonPath) return byColonPath;
  } else {
    // 4) Bare name matching a uniquely named path-qualified skill (e.g. `axolotl` -> `03-fine-tuning/axolotl`).
    const tailExact = uniqueMatch(
      skills.filter((sk) => sk.name.includes("/") && sk.name.split("/").pop() === normalizedPath),
    );
    if (tailExact) return tailExact;

    const tailCi = uniqueMatch(
      skills.filter(
        (sk) =>
          sk.name.includes("/") &&
          sk.name.split("/").pop()?.toLowerCase() === lowerTrimmed,
      ),
    );
    if (tailCi) return tailCi;
  }

  return null;
}

export function buildSkillUsageRows(
  entries: SkillUsageEntry[],
  totalInvocations: number,
  availableSkills?: readonly SkillInfo[],
): SkillUsageRow[] {
  return entries
    .map((entry) => {
      const matchedSkill = availableSkills
        ? resolveSkillForUsageEntry(entry.skill, availableSkills)
        : null;
      const installedTab: InstalledSkillTab | null = matchedSkill
        ? isUserSkill(matchedSkill)
          ? "user"
          : "builtin"
        : null;
      const displayName =
        (matchedSkill ? skillTranslations[matchedSkill.name]?.displayName : undefined) ??
        skillTranslations[entry.skill]?.displayName ??
        matchedSkill?.name ??
        entry.skill;
      return {
        ...entry,
        displayName,
        invocationShare: totalInvocations > 0 ? entry.view_count / totalInvocations : 0,
        matchedSkill,
        installedTab,
      };
    })
    .sort((a, b) =>
      b.view_count - a.view_count
      || b.manage_count - a.manage_count
      || (b.last_used_at ?? 0) - (a.last_used_at ?? 0)
      || a.skill.localeCompare(b.skill),
    );
}

function integer(value: number): string {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value);
}

function percent(value: number): string {
  return `${(value * 100).toFixed(value >= 0.1 ? 1 : 2)}%`;
}

function tabLocationLabel(tab: InstalledSkillTab): string {
  return tab === "user" ? "我的技能" : "内置技能";
}

function tabShortBadge(tab: InstalledSkillTab): string {
  return tab === "user" ? "我的" : "内置";
}

export function SkillUsageStats({
  profileOverride,
  availableSkills,
  skillsStatus,
  onSelectSkill,
}: SkillUsageStatsProps) {
  const [days, setDays] = useState(30);
  const query = useAnalytics(days, profileOverride);
  const skills = query.data?.skills;
  const effectiveSkillsStatus: SkillsAvailabilityStatus | null =
    skillsStatus ?? (availableSkills !== undefined ? "ready" : null);
  const canResolveAvailability =
    Boolean(onSelectSkill) && effectiveSkillsStatus === "ready" && availableSkills !== undefined;

  const rows = useMemo(
    () =>
      buildSkillUsageRows(
        skills?.top_skills ?? [],
        skills?.summary.total_skill_loads ?? 0,
        canResolveAvailability ? availableSkills : undefined,
      ),
    [availableSkills, canResolveAvailability, skills],
  );
  const invokedSkills = rows.filter((row) => row.view_count > 0).length;
  const maxInvocations = Math.max(...rows.map((row) => row.view_count), 1);
  const leader = rows.find((row) => row.view_count > 0) ?? null;
  const leaderJumpable = Boolean(canResolveAvailability && leader?.matchedSkill && onSelectSkill);
  const leaderUnavailable = Boolean(canResolveAvailability && leader && !leader.matchedSkill);

  return (
    <section className={s.page} aria-label="技能使用统计">
      <header className={s.hero}>
        <div>
          <span className={s.eyebrow}>使用统计</span>
          <h2>技能使用统计</h2>
          <p>
            统计每个技能被加载使用的次数；编辑技能的操作单独计数，不算在使用次数里。
          </p>
        </div>
        <div className={s.toolbar}>
          <div className={s.periods} role="group" aria-label="统计周期">
            {PERIODS.map((period) => (
              <button
                key={period.days}
                type="button"
                data-active={days === period.days ? "true" : undefined}
                aria-pressed={days === period.days}
                onClick={() => setDays(period.days)}
              >
                {period.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={s.refreshButton}
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            {query.isFetching ? <LoadingIndicator size="xs" /> : <ImRefreshIcon size={12} />}
            刷新
          </button>
        </div>
      </header>

      {query.isLoading ? (
        <LoadingState variant="block" label="正在读取调用统计…" />
      ) : query.isError ? (
        <div className={s.stateCard} data-tone="error" role="alert">
          <SysAnalyticsIcon size={24} />
          <div>
            <strong>技能统计加载失败</strong>
            <p>{formatOperationError(query.error, "读取技能统计")}</p>
          </div>
        </div>
      ) : skills ? (
        <>
          <div className={s.kpiGrid} data-testid="skill-usage-summary">
            <article className={s.kpiCard} data-accent="true">
              <div className={s.kpiIcon}><SysAnalyticsIcon size={16} /></div>
              <div>
                <span>调用总数</span>
                <strong>{integer(skills.summary.total_skill_loads)}</strong>
                <small>最近 {query.data?.period_days ?? days} 天</small>
              </div>
            </article>
            <article className={s.kpiCard}>
              <div className={s.kpiIcon}><AiSkillsIcon size={16} /></div>
              <div>
                <span>用过的技能</span>
                <strong>{integer(invokedSkills)}</strong>
                <small>至少用过一次</small>
              </div>
            </article>
            <article
              className={s.kpiCard}
              data-interactive={leaderJumpable ? "true" : undefined}
              data-unavailable={leaderUnavailable ? "true" : undefined}
              data-testid="skill-usage-leader-card"
            >
              <div className={s.kpiIcon}><SysClockIcon size={16} /></div>
              <div className={s.leaderMetric}>
                <span>最常调用</span>
                {leaderJumpable && leader?.matchedSkill && leader.installedTab ? (
                  <Button
                    variant="plain"
                    className={s.leaderJumpButton}
                    onClick={() => onSelectSkill?.(leader.matchedSkill!)}
                    aria-label={`跳转到最常调用技能 ${leader.displayName}（${tabLocationLabel(leader.installedTab)}）`}
                  >
                    <strong title={leader.skill}>{leader.displayName}</strong>
                    <CtrlChevronRightIcon size={12} className={s.jumpChevron} aria-hidden="true" />
                  </Button>
                ) : (
                  <strong title={leader?.skill}>{leader?.displayName ?? "—"}</strong>
                )}
                <small>
                  {leader
                    ? leaderUnavailable
                      ? `${integer(leader.view_count)} 次调用 · 当前档案未安装`
                      : `${integer(leader.view_count)} 次调用`
                    : "暂无调用"}
                </small>
              </div>
            </article>
            <article className={s.kpiCard}>
              <div className={s.kpiIcon}><AiToolsIcon size={16} /></div>
              <div>
                <span>编辑操作</span>
                <strong>{integer(skills.summary.total_skill_edits)}</strong>
                <small>新建、修改和管理技能</small>
              </div>
            </article>
          </div>

          <section className={s.rankingPanel}>
            <div className={s.panelHead}>
              <div>
                <h3>调用排行</h3>
                <p>
                  {onSelectSkill
                    ? "按使用次数排序，点击当前档案已安装的技能可直接跳转到对应详情。"
                    : "按使用次数排序，进度条表示在这段时间里的占比。"}
                </p>
              </div>
              <span>{integer(skills.summary.total_skill_actions)} 次总操作</span>
            </div>

            {rows.length === 0 ? (
              <div className={s.emptyState}>
                <SysAnalyticsIcon size={24} />
                <strong>这段时间还没有用过技能</strong>
                <p>Hermes 在对话中用到技能后，统计会显示在这里。</p>
              </div>
            ) : (
              <div className={s.ranking} role="table" aria-label="技能使用排行">
                <div className={s.rankingHead} role="row">
                  <span role="columnheader">技能</span>
                  <span role="columnheader">调用分布</span>
                  <span role="columnheader">调用</span>
                  <span role="columnheader">编辑</span>
                  <span role="columnheader">最近活动</span>
                </div>
                {rows.map((row, index) => {
                  const jumpable = Boolean(
                    canResolveAvailability && row.matchedSkill && row.installedTab && onSelectSkill,
                  );
                  const unavailable = Boolean(canResolveAvailability && !row.matchedSkill);
                  return (
                    <div
                      className={s.rankingRow}
                      role="row"
                      key={row.skill}
                      data-jumpable={jumpable ? "true" : undefined}
                      data-unavailable={unavailable ? "true" : undefined}
                      data-skill-tab={row.installedTab ?? undefined}
                    >
                      <div className={s.skillName} role="cell">
                        <span className={s.rank}>{String(index + 1).padStart(2, "0")}</span>
                        {jumpable && row.matchedSkill && row.installedTab ? (
                          <Button
                            variant="plain"
                            className={s.skillJumpButton}
                            onClick={() => onSelectSkill?.(row.matchedSkill!)}
                            aria-label={`跳转到技能 ${row.displayName}（${tabLocationLabel(row.installedTab)}）`}
                          >
                            <span className={s.skillTitleRow}>
                              <strong className={s.skillTitle}>{row.displayName}</strong>
                              <span
                                className={s.originBadge}
                                data-origin={row.installedTab}
                              >
                                {tabShortBadge(row.installedTab)}
                              </span>
                              <CtrlChevronRightIcon
                                size={12}
                                className={s.jumpChevron}
                                aria-hidden="true"
                              />
                            </span>
                            <small className={s.skillSlug}>{row.skill}</small>
                          </Button>
                        ) : (
                          <span className={s.skillNameBody}>
                            <span className={s.skillTitleRow}>
                              <strong
                                className={unavailable ? s.skillTitleMuted : s.skillTitle}
                              >
                                {row.displayName}
                              </strong>
                              {unavailable ? (
                                <span
                                  className={s.unavailableBadge}
                                  title="该技能当前未安装在此档案中"
                                >
                                  当前档案未安装
                                </span>
                              ) : null}
                            </span>
                            <small className={s.skillSlug}>{row.skill}</small>
                          </span>
                        )}
                      </div>
                      <div className={s.distribution} role="cell">
                        <span className={s.barTrack}>
                          <span
                            className={s.barFill}
                            style={{ width: `${(row.view_count / maxInvocations) * 100}%` }}
                          />
                        </span>
                        <small>{percent(row.invocationShare)}</small>
                      </div>
                      <strong className={s.count} role="cell">{integer(row.view_count)}</strong>
                      <span className={s.editCount} role="cell">{integer(row.manage_count)}</span>
                      <span className={s.lastUsed} role="cell">
                        {row.last_used_at ? relativeTime(row.last_used_at) : "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
