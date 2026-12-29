import { useState } from "react";
import { DocMarkdownIcon, ImRefreshIcon } from "@hermes/icons";
import type { CronJob } from "@hermes/protocol";
import { Alert, Badge, Button, EmptyState, IconButton, LoadingState, StatusDot } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { isMissingCronEndpoint, useCronRunDetail, type CronHistoryRun, type useCronRuns } from "@/hooks/use-cron";
import { cronRunResponse } from "@/lib/cron-results";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { describeRun, formatFullTime, relativeTime } from "./cron-display";
import b from "./cron-schedule-builder.module.css";
import s from "@/routes/cron.module.css";

interface RunHistoryProps {
  job: CronJob | null;
  query: ReturnType<typeof useCronRuns>;
}

// Ledger-only ids can be positional (cron_output:…:exec:0) and change on refresh.
function rowKey(run: CronHistoryRun) {
  return `${run.kind}:${run.id}:${run.started_at}`;
}

export function RunHistory({ job, query }: RunHistoryProps) {
  const [selectedKey, select] = useState<string | null>(null);
  const runs = query.data ?? [];
  const selected = runs.find(run => rowKey(run) === selectedKey) ?? runs[0];

  return (
    <div className={s.historyContainer} aria-label="运行历史记录">
      <div className={s.historyHeader}>
        <span className={s.historySubtitle}>最近 30 次执行</span>
        <IconButton
          variant="ghost"
          size="sm"
          aria-label="刷新运行记录"
          title="刷新运行记录"
          disabled={!job || query.isFetching}
          onClick={() => void query.refetch()}
        >
          <ImRefreshIcon size={16} />
        </IconButton>
      </div>

      {!job ? <div className={s.emptyInline}>还没有选中任务。</div> : null}
      {job && query.isLoading ? <LoadingState variant="block" label="正在加载运行历史…" /> : null}
      {job && query.isError ? (
        <Alert tone="danger" size="sm">
          {isMissingCronEndpoint(query.error) ? "当前内核不支持查看运行历史，请升级内核。" : `运行历史加载失败：${query.error.message}`}
        </Alert>
      ) : null}
      {job && query.isSuccess && runs.length === 0 ? (
        <EmptyState variant="subtle" title="还没有运行记录" description="点击「立即运行」或等待下次计划执行。" />
      ) : null}

      {runs.length > 0 ? (
        <div className={s.runList} data-scroll-region="true">
          {runs.map(run => {
            const { label, tone, title, missed } = describeRun(run, job);
            return (
              <button
                key={rowKey(run)}
                type="button"
                className={s.runRow}
                data-selected={selected === run ? "true" : undefined}
                data-missed={missed ? "true" : undefined}
                aria-pressed={selected === run}
                onClick={() => select(rowKey(run))}
              >
                <StatusDot tone={tone} />
                <span className={s.runMain}>
                  {missed ? (
                    <span className={b.missedTitleRow}>
                      <Badge tone="warning" variant="soft" size="sm">{missed.badgeLabel}</Badge>
                      <Badge tone="neutral" variant="soft" size="sm">{missed.actionLabel}</Badge>
                      <span className={`${s.runTitle} ${b.missedSummary}`}>{missed.explanation}</span>
                    </span>
                  ) : (
                    <span className={s.runTitle}>{label} · {stripMarkdownPreview(title) || title}</span>
                  )}
                  <span className={s.runMeta}>
                    {formatFullTime(run.started_at)}{run.kind === "disk" ? ` · ${Math.ceil(run.size_bytes / 1024)} KB` : ""}
                  </span>
                </span>
                <span className={s.runAgo}>{relativeTime(run.started_at)}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {selected && <RunDetail key={rowKey(selected)} run={selected} job={job} />}
    </div>
  );
}

function RunDetail({ run, job }: { run: CronHistoryRun; job: CronJob | null }) {
  const { label, tone, title, preview, missed } = describeRun(run, job);
  const badgeTone = tone === "ok" ? "success" : tone === "err" ? "danger" : tone === "warn" ? "warning" : tone === "live" ? "live" : "neutral";
  return (
    <div className={s.runDetailBox}>
      <div className={s.runDetailHeader}>
        <span className={s.runDetailHeading}>
          <DocMarkdownIcon size={12} /> {missed ? "调度漏跑记录" : run.kind === "disk" ? "输出详情" : "服务端摘要"}
        </span>
        <Badge tone={badgeTone} size="sm">{label}</Badge>
      </div>
      {missed ? (
        <div className={b.missedDetail}>
          <p className={b.missedDetailNote}>{missed.explanation}</p>
          <small className={s.fieldHint}>
            {missed.action === "collapsed"
              ? "这是调度器的合并补跑记账，不是任务崩溃或运行报错。"
              : "这是调度器的离线漏跑记录，不是任务崩溃或运行报错。"}
          </small>
          <pre className={b.missedDetailRaw}>{missed.rawDetail}</pre>
        </div>
      ) : run.kind === "disk" ? <DiskOutput run={run} /> : (
        <div className={s.outputMarkdown}>
          <div>{title}</div>
          {preview && preview !== title && <p>{preview}</p>}
          <small className={s.fieldHint}>内核仅提供这条记录的摘要，未返回完整输出。</small>
        </div>
      )}
    </div>
  );
}

function DiskOutput({ run }: { run: CronHistoryRun }) {
  const detail = useCronRunDetail(run);
  if (detail.isLoading) return <LoadingState variant="block" label="正在读取输出…" />;
  if (detail.isError) return <Alert tone="danger" size="sm">读取输出失败：{detail.error.message}</Alert>;
  if (!detail.data) return null;
  return (
    <>
      {detail.data.truncated && (
        <div className={s.truncated}>
          <Alert tone="warning" size="sm">输出超过 2 MiB，只显示了前面一部分。</Alert>
        </div>
      )}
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
        <div className={s.outputMarkdown} data-scroll-region="true">
          <MarkdownText text={response} />
        </div>
      ) : (
        <pre className={s.outputPre} data-scroll-region="true">{content || "（没有输出）"}</pre>
      )}
      {response ? (
        <Button
          variant="ghost"
          size="sm"
          fullWidth
          className={s.outputToggle}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? "只看结果" : "查看完整记录"}
        </Button>
      ) : null}
    </>
  );
}
