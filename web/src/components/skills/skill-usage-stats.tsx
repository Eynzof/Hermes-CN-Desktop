import { useMemo, useState } from "react";
import {
  AiSkillsIcon,
  AiToolsIcon,
  ImRefreshIcon,
  SysAnalyticsIcon,
  SysClockIcon,
} from "@hermes/icons";
import type { AnalyticsResponse } from "@hermes/protocol";
import { LoadingIndicator, LoadingState } from "@hermes/shared-ui";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatOperationError } from "@/lib/error-normalizer";
import { relativeTime } from "@/lib/format";
import { skillTranslations } from "@/lib/skill-translations";
import s from "./skill-usage-stats.module.css";

const PERIODS = [
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
  { days: 90, label: "90 天" },
] as const;

type SkillUsageEntry = AnalyticsResponse["skills"]["top_skills"][number];

export interface SkillUsageRow extends SkillUsageEntry {
  displayName: string;
  invocationShare: number;
}

export function buildSkillUsageRows(
  entries: SkillUsageEntry[],
  totalInvocations: number,
): SkillUsageRow[] {
  return entries
    .map((entry) => ({
      ...entry,
      displayName: skillTranslations[entry.skill]?.displayName ?? entry.skill,
      invocationShare: totalInvocations > 0 ? entry.view_count / totalInvocations : 0,
    }))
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

export function SkillUsageStats({ profileOverride }: { profileOverride?: string | null }) {
  const [days, setDays] = useState(30);
  const query = useAnalytics(days, profileOverride);
  const skills = query.data?.skills;
  const rows = useMemo(
    () => buildSkillUsageRows(skills?.top_skills ?? [], skills?.summary.total_skill_loads ?? 0),
    [skills],
  );
  const invokedSkills = rows.filter((row) => row.view_count > 0).length;
  const maxInvocations = Math.max(...rows.map((row) => row.view_count), 1);
  const leader = rows.find((row) => row.view_count > 0) ?? null;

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
            <article className={s.kpiCard}>
              <div className={s.kpiIcon}><SysClockIcon size={16} /></div>
              <div className={s.leaderMetric}>
                <span>最常调用</span>
                <strong title={leader?.skill}>{leader?.displayName ?? "—"}</strong>
                <small>{leader ? `${integer(leader.view_count)} 次调用` : "暂无调用"}</small>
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
                <p>按使用次数排序，进度条表示在这段时间里的占比。</p>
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
                {rows.map((row, index) => (
                  <div className={s.rankingRow} role="row" key={row.skill}>
                    <div className={s.skillName} role="cell">
                      <span className={s.rank}>{String(index + 1).padStart(2, "0")}</span>
                      <span>
                        <strong>{row.displayName}</strong>
                        <small>{row.skill}</small>
                      </span>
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
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
