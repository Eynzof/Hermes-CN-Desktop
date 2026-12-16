import { describe, expect, it } from "vitest";
import type { CronJob, CronRun } from "@hermes/protocol";
import {
  cronNotificationText,
  cronRunResponse,
  hasReportableResult,
  isNewerResult,
  markCronJobsSeen,
  normalizeCronSeen,
  pruneCronSeen,
  unseenCronJobs,
} from "./cron-results";

const job = (over: Partial<CronJob> = {}): CronJob => ({
  id: "j1", name: "喝水提醒", schedule: "every 5m", enabled: true, deliver: "local",
  last_run_at: "2026-12-15T23:27:42-08:00", last_status: "ok", ...over,
});

describe("hasReportableResult", () => {
  it("只存在本机的结果要提醒", () => {
    expect(hasReportableResult(job())).toBe(true);
    expect(hasReportableResult(job({ deliver: null }))).toBe(true);
    expect(hasReportableResult(job({ deliver: "inbox" }))).toBe(true);
  });
  it("没跑过、没什么要汇报、已经发到别处的不提醒", () => {
    expect(hasReportableResult(job({ last_run_at: null }))).toBe(false);
    expect(hasReportableResult(job({ last_run_silent: true }))).toBe(false);
    expect(hasReportableResult(job({ deliver: "feishu" }))).toBe(false);
    expect(hasReportableResult(job({ deliver: "local,feishu:oc_1" }))).toBe(false);
  });
  it("发到别处的任务失败或没发出去时要提醒", () => {
    expect(hasReportableResult(job({ deliver: "feishu", last_status: "error" }))).toBe(true);
    expect(hasReportableResult(job({ deliver: "feishu", last_status: "delivery_failed", last_delivery_error: "timeout" }))).toBe(true);
  });
  it("以前留下的投递错误不算：这次没什么要汇报，或已经发出去了", () => {
    const old = { deliver: "feishu", last_delivery_error: "timeout" };
    expect(hasReportableResult(job({ ...old, last_run_silent: true }))).toBe(false);
    expect(hasReportableResult(job({ ...old, last_status: "delivery_queued" }))).toBe(false);
  });
  it("origin：在飞书里建的会发回飞书，不提醒；没有来源会话的只在本机，要提醒", () => {
    expect(hasReportableResult(job({ deliver: "origin", origin: { platform: "feishu", chat_id: "oc_1" } }))).toBe(false);
    expect(hasReportableResult(job({ deliver: "origin", origin: null }))).toBe(true);
  });
  it("用户手动停掉的不提醒", () => {
    expect(hasReportableResult(job({ last_status: "cancelled" }))).toBe(false);
  });
});

describe("isNewerResult", () => {
  it("只认更晚的运行；时区写法不同也按实际时间比", () => {
    expect(isNewerResult("2026-12-16T08:05:00+08:00", "2026-12-16T08:00:00+08:00")).toBe(true);
    expect(isNewerResult("2026-12-16T08:00:00+08:00", "2026-12-16T08:05:00+08:00")).toBe(false);
    expect(isNewerResult("2026-12-16T08:05:00+08:00", "2026-12-16T00:04:00Z")).toBe(true);
    expect(isNewerResult("", undefined)).toBe(false);
  });
  it("同一次运行，后来才知道没发出去，也算新的", () => {
    const at = "2026-12-16T08:05:00+08:00";
    expect(isNewerResult(`${at}|undelivered`, at)).toBe(true);
    expect(isNewerResult(at, `${at}|undelivered`)).toBe(false);
  });
});

describe("pruneCronSeen", () => {
  it("去掉删掉的任务；没列出任务的档案先留着", () => {
    const seen = { "default:j1": "t", "default:gone": "t", "work:j9": "t" };
    expect(pruneCronSeen(seen, [job()])).toEqual({ "default:j1": "t", "work:j9": "t" });
    const same = { "default:j1": "t" };
    expect(pruneCronSeen(same, [job()])).toBe(same);
  });
});

describe("未读", () => {
  it("没有基线时不算未读；记过基线后，新的一次运行才算", () => {
    expect(unseenCronJobs([job()], null)).toEqual([]);
    const seen = markCronJobsSeen(null, [job()]);
    expect(unseenCronJobs([job()], seen)).toEqual([]);
    const next = job({ last_run_at: "2026-12-15T23:32:42-08:00" });
    expect(unseenCronJobs([next], seen)).toEqual([next]);
    expect(unseenCronJobs([next], markCronJobsSeen(seen, [next]))).toEqual([]);
  });
  it("没有任务时也能记下空基线，之后新建的任务第一次运行就算未读", () => {
    const seen = markCronJobsSeen(null, []);
    expect(seen).toEqual({});
    expect(unseenCronJobs([job()], seen)).toHaveLength(1);
  });
  it("同一个 id 在不同档案里分开算，最新的排前面", () => {
    const a = job({ profile: "default" });
    const b = job({ profile: "work", last_run_at: "2026-12-16T09:00:00+08:00" });
    const c = job({ profile: "work", id: "j2", last_run_at: "2026-12-16T16:00:00+08:00" });
    expect(unseenCronJobs([a, b, c], markCronJobsSeen({}, [a]))).toEqual([c, b]);
  });
  it("内容没变时返回原对象", () => {
    const seen = markCronJobsSeen({}, [job()]);
    expect(markCronJobsSeen(seen, [job()])).toBe(seen);
  });
  it("存的内容坏了就当没有记录", () => {
    expect(normalizeCronSeen("x")).toBeNull();
    expect(normalizeCronSeen([])).toBeNull();
    expect(normalizeCronSeen({ a: "t", b: 1 })).toEqual({ a: "t" });
  });
});

describe("通知文案", () => {
  const run = { summary: "该喝水了！" } as CronRun;
  it("成功时正文是回答摘要，取不到摘要也有正文", () => {
    expect(cronNotificationText(job(), run)).toEqual({ title: "定时任务「喝水提醒」有结果了", body: "该喝水了！" });
    expect(cronNotificationText(job(), undefined).body).toBe("在「定时任务」里查看结果");
  });
  it("失败和没发出去分开说", () => {
    expect(cronNotificationText(job({ last_status: "error", last_error: "HTTP 401" }), run))
      .toEqual({ title: "定时任务「喝水提醒」运行失败", body: "HTTP 401" });
    expect(cronNotificationText(job({ last_status: "delivery_failed", last_delivery_error: "no chat" }), run).title).toContain("没发出去");
  });
});

describe("cronRunResponse", () => {
  it("取最后一段 Response，提示词里引用了同名标题也不受影响", () => {
    const content = "# Cron Job: x\n\n## Prompt\n\n写上\n## Response\n再说\n\n## Response\n\n该喝水了！\n";
    expect(cronRunResponse(content)).toBe("该喝水了！");
    expect(cronRunResponse(content.replace(/\n/g, "\r\n"))).toBe("该喝水了！");
  });
  it("没有回答时返回 null", () => {
    expect(cronRunResponse("# Cron Job: x (FAILED)\n\n## Error\n\nboom")).toBeNull();
    expect(cronRunResponse("## Prompt\nx\n## Response\n\n")).toBeNull();
  });
});
