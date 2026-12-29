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
});
