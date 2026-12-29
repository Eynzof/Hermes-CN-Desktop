import { describe, expect, it } from "vitest";
import {
  CronCancelResponse, CronCoreRunsResponse, CronDeliveryTargetsResponse, CronJob, CronRunsResponse,
} from "./hermes-api";

describe("Cron Core contracts", () => {
  it("distinguishes a live execution from a newer refused attempt", () => {
    const job = { id: "j", enabled: true, live_execution: { id: "a", status: "running" },
      latest_execution: { id: "b", status: "failed", error: "already running" } };
    expect(CronJob.parse(job)).toMatchObject(job);
    expect(CronJob.safeParse({ ...job, live_execution: { status: true } }).success).toBe(false);
  });

  it("accepts stop requests and idle replies separately from job mutations", () => {
    const accepted = { success: true, cancelled: true, execution_id: "a", job_id: "j",
      pid: 42, status: "claimed", detail: "Cancel requested", profile: "work" };
    const idle = { success: true, cancelled: false, execution_id: null, job_id: "j", detail: "No run" };
    expect(CronCancelResponse.parse(accepted)).toMatchObject(accepted);
    expect(CronCancelResponse.parse(idle)).toEqual(idle);
    expect(CronCancelResponse.safeParse({ id: "j", enabled: true }).success).toBe(false);
    expect(CronCancelResponse.safeParse({ cancelled: true }).success).toBe(false);
    expect(CronCancelResponse.safeParse({ ...accepted, cancelled: "yes" }).success).toBe(false);
  });

  it("parses merged session and script rows without inventing filenames", () => {
    const session = { id: "local-123", source: "cron", title: null, preview: "prompt",
      started_at: 1730450000.75, ended_at: 1730450012, scheduler_owned: false,
      cron_execution_id: "a", cron_job_id: "j", is_active: false, profile: "work",
      execution_outcome: { status: "failed", delivery_outcome: "suppressed" } };
    const output = { id: "cron_output:j:exec:2", source: "cron_output", title: "MISSED · offline",
      preview: null, started_at: 1730449900, ended_at: 1730449900, model: null, is_active: false };
    const data = { runs: [session, output], limit: 30 };
    expect(CronCoreRunsResponse.parse(data)).toMatchObject(data);
    expect(CronRunsResponse.safeParse(data).success).toBe(false);
    expect(CronCoreRunsResponse.safeParse({ ...data, runs: [{ ...session, started_at: "bad" }] }).success).toBe(false);
    expect(CronCoreRunsResponse.safeParse({ ...data, runs: [{ ...session, execution_outcome: {} }] }).success).toBe(false);
  });

  it("keeps the target id, name, home-channel flag and nullable environment key", () => {
    const targets = [
      { id: "local", name: "Local (save only)", home_target_set: true, home_env_var: null },
      { id: "qqbot", name: "Qqbot", home_target_set: false, home_env_var: "QQBOT_HOME_CHANNEL" },
    ];
    expect(CronDeliveryTargetsResponse.parse({ targets })).toEqual({ targets });
    expect(CronDeliveryTargetsResponse.safeParse(targets).success).toBe(false);
    expect(CronDeliveryTargetsResponse.safeParse({ targets: [{ ...targets[0], home_target_set: "true" }] }).success).toBe(false);
  });

  it("accepts a delivery target without a home environment key", () => {
    const targets = [{ id: "bot:ops", name: "Bot Chat (ops)", home_target_set: true }];
    expect(CronDeliveryTargetsResponse.parse({ targets })).toEqual({ targets });
    expect(CronDeliveryTargetsResponse.safeParse({ targets: [{ ...targets[0], home_env_var: false }] }).success).toBe(false);
  });

  it("preserves plugin-specific fields on delivery targets", () => {
    const targets = [{ id: "custom", name: "工作群", home_target_set: true, home_env_var: null,
      capabilities: { attachments: true }, channel_kind: "group" }];
    expect(CronDeliveryTargetsResponse.parse({ targets })).toEqual({ targets });
  });

  it("parses timezone, grace_minutes, tri-state catch_up, and missed execution outcome", () => {
    const job = {
      id: "j-policy",
      enabled: true,
      schedule: { kind: "interval", minutes: 30, display: "every 30m" },
      timezone: "Asia/Shanghai",
      grace_minutes: 0,
      catch_up: false,
      latest_execution: { id: "m1", status: "missed", error: "missed ×3 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00)" },
    };
    expect(CronJob.parse(job)).toMatchObject(job);
    expect(CronJob.parse({ id: "j-catchup", enabled: true, catch_up: true }).catch_up).toBe(true);
    expect(CronJob.parse({ id: "j-inherit", enabled: true, catch_up: null }).catch_up).toBeNull();
    expect(CronJob.parse({ id: "j-absent", enabled: true }).catch_up).toBeUndefined();
    expect(CronJob.safeParse({ id: "j-bad", enabled: true, catch_up: "false" }).success).toBe(false);
    expect(CronJob.safeParse({ id: "j-bad-grace", enabled: true, grace_minutes: "15" }).success).toBe(false);
    expect(CronJob.parse({ id: "j-once", enabled: true, schedule: { kind: "once", run_at: "2026-12-30T09:00:00+08:00" } }))
      .toMatchObject({ schedule: { kind: "once", run_at: "2026-12-30T09:00:00+08:00" } });
    const missedRuns = {
      limit: 30,
      runs: [
        {
          id: "cron_output:j-policy:exec:0",
          source: "cron_output",
          title: "MISSED · missed ×2 (collapsed into one catch-up run)",
          preview: "missed ×2 (collapsed into one catch-up run)",
          started_at: 1730449900,
          ended_at: 1730449900,
          is_active: false,
          execution_outcome: { status: "missed", delivery_outcome: null },
        },
      ],
    };
    expect(CronCoreRunsResponse.parse(missedRuns)).toMatchObject({
      runs: [{ execution_outcome: { status: "missed" } }],
    });
  });
});
