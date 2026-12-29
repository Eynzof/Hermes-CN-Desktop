import { useState } from "react";
import { DocMarkdownIcon, SysClockIcon } from "@hermes/icons";
import type { CronJob } from "@hermes/protocol";
import { LoadingState, StatusDot } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { isMissingCronEndpoint, useCronRunDetail, type CronHistoryRun, type useCronRuns } from "@/hooks/use-cron";
import { cronRunResponse } from "@/lib/cron-results";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { describeRun, formatFullTime, relativeTime } from "./cron-display";
import s from "@/routes/cron.module.css";

interface RunHistoryProps {
  job: CronJob | null;
  jobTitle?: string;
  query: ReturnType<typeof useCronRuns>;
}

// Ledger-only ids can be positional (cron_output:…:exec:0) and change on refresh.
function rowKey(run: CronHistoryRun) {
  return `${run.kind}:${run.id}:${run.started_at}`;
}

export function RunHistory({ job, jobTitle, query }: RunHistoryProps) {
  const [selectedKey, select] = useState<string | null>(null);
  const runs = query.data ?? [];
  const selected = runs.find(run => rowKey(run) === selectedKey) ?? runs[0];
  return (
    <aside className={s.historyPane} aria-label="运行历史记录">
      <div className={s.panelHeader}>
        <div className={s.panelHeaderMeta}>
          <div className={s.panelTitle}>运行历史记录</div>
          <div className={s.panelSub}>{jobTitle ? `${jobTitle.slice(0, 28)} · 最近 30 次` : "选中任务后可查看"}</div>
        </div>
        <SysClockIcon size={16} />
      </div>
      {!jobTitle ? <div className={s.empty}>还没有选中任务。</div> : null}
      {jobTitle && query.isLoading ? <LoadingState variant="block" label="正在加载运行历史…" /> : null}
      {jobTitle && query.isError ? (
        <div className={s.errorState} role="alert">
          {isMissingCronEndpoint(query.error) ? "当前内核不支持查看运行历史，请升级内核。" : `运行历史加载失败：${query.error.message}`}
        </div>
      ) : null}
      {jobTitle && query.isSuccess && runs.length === 0 ? <div className={s.empty}>还没有运行记录。</div> : null}
      <div className={s.runList}>
        {runs.map(run => {
          const { label, tone, title } = describeRun(run, job);
          return (
            <button
              key={rowKey(run)}
              type="button"
              className={s.runRow}
              data-selected={selected === run ? "true" : undefined}
              aria-pressed={selected === run}
              onClick={() => select(rowKey(run))}
            >
              <StatusDot tone={tone} />
              <span className={s.runMain}>
                <span className={s.runTitle}>{label} · {stripMarkdownPreview(title) || title}</span>
                <span className={s.runMeta}>
                  {formatFullTime(run.started_at)}{run.kind === "disk" ? ` · ${Math.ceil(run.size_bytes / 1024)} KB` : ""}
                </span>
              </span>
              <span className={s.runAgo}>{relativeTime(run.started_at)}</span>
            </button>
          );
        })}
      </div>
      {selected && <RunDetail key={rowKey(selected)} run={selected} job={job} />}
    </aside>
  );
}

function RunDetail({ run, job }: { run: CronHistoryRun; job: CronJob | null }) {
  const { label, title, preview } = describeRun(run, job);
  return (
    <div className={s.runDetailBox}>
      <div className={s.runDetailHeader}>
        <span><DocMarkdownIcon size={12} /> {run.kind === "disk" ? "输出详情" : "服务端摘要"}</span>
        <span>{label}</span>
      </div>
      {run.kind === "disk" ? <DiskOutput run={run} /> : (
        <div className={s.outputMarkdown}>
          <div>{title}</div>
          {preview && preview !== title && <p>{preview}</p>}
          <small>内核仅提供这条记录的摘要，未返回完整输出。</small>
        </div>
      )}
    </div>
  );
}

function DiskOutput({ run }: { run: CronHistoryRun }) {
  const detail = useCronRunDetail(run);
  if (detail.isLoading) return <LoadingState variant="block" label="正在读取输出…" />;
  if (detail.isError) return <div className={s.errorState}>读取输出失败：{detail.error.message}</div>;
  if (!detail.data) return null;
  return (
    <>
      {detail.data.truncated && <div className={s.truncated}>输出超过 2 MiB，只显示了前面一部分。</div>}
      <RunOutput content={detail.data.content} />
    </>
  );
}

/** 先只显示回答（Markdown 渲染）；整段记录（含内核拼的提示词）收在后面，需要排查时再展开。 */
function RunOutput({ content }: { content: string }) {
  const [showAll, setShowAll] = useState(false);
  const response = cronRunResponse(content);
  return (
    <>
      {!showAll && response ? (
        <div className={s.outputMarkdown}>
          <MarkdownText text={response} />
        </div>
      ) : (
        <pre className={s.outputPre}>{content || "（没有输出）"}</pre>
      )}
      {response ? (
        <button type="button" className={s.outputToggle} onClick={() => setShowAll(!showAll)}>
          {showAll ? "只看结果" : "查看完整记录"}
        </button>
      ) : null}
    </>
  );
}
