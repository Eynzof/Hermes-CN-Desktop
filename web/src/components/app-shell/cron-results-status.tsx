import { Link } from "react-router-dom";
import { AiCronIcon } from "@hermes/icons";
import { useUnseenCronJobs } from "@/hooks/use-cron-results";
import { cronJobKey } from "@/lib/cron-results";
import s from "./app-status-bar.module.css";

/** 状态栏里的「定时任务有新结果」入口；没有新结果时不占位置。 */
export function CronResultsStatus() {
  const { unseen } = useUnseenCronJobs();
  if (unseen.length === 0) return null;
  const label = unseen.length === 1 ? "定时任务有新结果" : `${unseen.length} 个定时任务有新结果`;
  return (
    <Link
      to={`/cron?job=${encodeURIComponent(cronJobKey(unseen[0]))}`}
      className={s.updateLink}
      data-attention="true"
      title="查看最新的结果"
    >
      <AiCronIcon size={12} aria-hidden="true" />
      <span>{label}</span>
    </Link>
  );
}
