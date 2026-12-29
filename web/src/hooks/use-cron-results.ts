import { useCallback, useEffect, useMemo, useRef } from "react";
import { useAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import type { CronJob } from "@hermes/protocol";
import { cronJobProfile, fetchCronRuns, useCronJobs } from "@/hooks/use-cron";
import {
  cronJobKey,
  cronNotificationText,
  cronResultStamp,
  hasReportableResult,
  isNewerResult,
  markCronJobsSeen,
  pruneCronSeen,
  unseenCronJobs,
} from "@/lib/cron-results";
import { getGatewayClient } from "@/lib/gateway-client";
import { isNotificationDndActive, redactNotificationCopy } from "@/lib/notification-dnd";
import { playChime, shouldPlayFallbackSound } from "@/lib/notifications";
import { cronSeenAtom, readNotificationSettings } from "@/stores/ui";

/** 没看过的定时任务结果，和「标为看过」。 */
export function useUnseenCronJobs() {
  const jobs = useCronJobs().data;
  const [seen, setSeen] = useAtom(cronSeenAtom);
  const unseen = useMemo(() => unseenCronJobs(jobs ?? [], seen), [jobs, seen]);
  const markSeen = useCallback(
    (viewed: readonly CronJob[]) => {
      const next = markCronJobsSeen(seen, viewed);
      if (next !== seen) setSeen(next);
    },
    [seen, setSeen],
  );
  return { unseen, markSeen };
}

async function notifyCronResult(job: CronJob): Promise<void> {
  const notify = window.hermesDesktop?.desktopNotify;
  const settings = readNotificationSettings();
  if (
    typeof notify !== "function" ||
    isNotificationDndActive() ||
    !settings.onCron ||
    (!settings.system && !settings.sound)
  ) {
    return;
  }
  const profile = cronJobProfile(job);
  // 摘要取不到（例如连的是别处的内核）也要提醒，只是正文简单些。
  const run = await fetchCronRuns(profile, job.id, 1).then(runs => runs[0], () => undefined);
  if (isNotificationDndActive()) return;
  const rawCopy = cronNotificationText(job, run);
  const failed = job.last_status === "error" || job.last_status === "delivery_failed";
  const copy = redactNotificationCopy({
    kind: failed ? "error" : "cron",
    title: rawCopy.title,
    body: rawCopy.body,
  });
  const result = await notify({
    kind: "cron",
    title: copy.title,
    body: copy.body,
    showSystemNotification: settings.system,
    withSound: settings.sound,
    respectFocus: settings.onlyBackground,
    requestAttention: true,
    cronJob: cronJobKey(job),
  });
  if (result && shouldPlayFallbackSound(settings, result)) playChime();
}

/**
 * 发现定时任务的新结果并提醒。整个应用挂一次。
 * 内核改动任务文件时会推 `cron.changed`；别的档案、或者连接还没建立时收不到这个
 * 事件，由 useCronJobs 的定时刷新兜底。
 */
export function CronResultNotifier() {
  const queryClient = useQueryClient();
  const jobs = useCronJobs({ watch: true }).data;
  const [seen, setSeen] = useAtom(cronSeenAtom);
  const known = useRef<Map<string, string> | null>(null);

  useEffect(
    () =>
      getGatewayClient().on("cron.changed", () => {
        void queryClient.invalidateQueries({ queryKey: ["cron-jobs"] });
        void queryClient.invalidateQueries({ queryKey: ["cron-runs"] });
      }),
    [queryClient],
  );

  useEffect(() => {
    // 第一次用到这个功能：已有的结果都当作看过，不要一上来就是一堆未读。
    if (jobs && seen === null) setSeen(markCronJobsSeen(null, jobs));
  }, [jobs, seen, setSeen]);

  useEffect(() => {
    if (!jobs) return;
    // 刚打开应用时拿到的是关着的时候跑出来的结果：只算未读，不逐条弹通知。
    const first = known.current === null;
    const latest = (known.current ??= new Map<string, string>());
    if (first && seen) {
      const kept = pruneCronSeen(seen, jobs);
      if (kept !== seen) setSeen(kept);
    }
    for (const job of jobs) {
      const key = cronJobKey(job);
      const stamp = cronResultStamp(job);
      if (!isNewerResult(stamp, latest.get(key))) continue;
      latest.set(key, stamp);
      if (!first && hasReportableResult(job)) void notifyCronResult(job).catch(() => {});
    }
    // 只在任务列表变化时检查；seen 只在第一次用来清理旧记录。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);

  return null;
}
