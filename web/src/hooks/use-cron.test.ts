import { describe, expect, it, vi } from "vitest";
import type { CronJob } from "@hermes/protocol";
import { cronJobProfile, fetchCronJobsAcrossProfiles } from "./use-cron";

describe("cronJobProfile", () => {
  it("prefers profile over profile_name", () => {
    expect(cronJobProfile({ profile: "alpha", profile_name: "beta" })).toBe("alpha");
  });

  it("falls back to profile_name and then default", () => {
    expect(cronJobProfile({ profile_name: "beta" })).toBe("beta");
    expect(cronJobProfile(null)).toBe("default");
  });
});

describe("fetchCronJobsAcrossProfiles", () => {
  it("throws the first error when every profile request fails instead of returning empty array", async () => {
    const firstErr = new Error("HTTP 401: Unauthorized");
    const secondErr = new Error("HTTP 500: Internal Server Error");

    await expect(
      fetchCronJobsAcrossProfiles({
        fetchProfiles: vi.fn().mockResolvedValue(["default", "work"]),
        fetchJobsForProfile: vi
          .fn()
          .mockRejectedValueOnce(firstErr)
          .mockRejectedValueOnce(secondErr),
      }),
    ).rejects.toThrow("HTTP 401: Unauthorized");
  });

  it("throws when profile listing fails and fallback default profile request also fails", async () => {
    await expect(
      fetchCronJobsAcrossProfiles({
        fetchProfiles: vi.fn().mockRejectedValue(new Error("profiles unreachable")),
        fetchJobsForProfile: vi.fn().mockRejectedValue(new Error("HTTP 503: Service Unavailable")),
      }),
    ).rejects.toThrow("HTTP 503: Service Unavailable");
  });

  it("returns jobs from healthy profiles when only a subset of profiles fails", async () => {
    const job: CronJob = {
      id: "job-1",
      name: "日报巡检",
      prompt: "汇报状态",
      schedule: "0 9 * * *",
      enabled: true,
    };

    const result = await fetchCronJobsAcrossProfiles({
      fetchProfiles: vi.fn().mockResolvedValue(["default", "work"]),
      fetchJobsForProfile: vi.fn().mockImplementation(async (name: string) => {
        if (name === "default") throw new Error("HTTP 500: boom");
        return [job];
      }),
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("job-1");
    expect(result[0]?.profile).toBe("work");
  });

  it("rethrows cross-realm AbortError from fetchProfiles without falling back to default profile", async () => {
    const abortErr = { name: "AbortError", message: "aborted" };
    const fetchJobs = vi.fn();

    await expect(
      fetchCronJobsAcrossProfiles({
        fetchProfiles: vi.fn().mockRejectedValue(abortErr),
        fetchJobsForProfile: fetchJobs,
      }),
    ).rejects.toBe(abortErr);
    expect(fetchJobs).not.toHaveBeenCalled();
  });

  it("rethrows cross-realm AbortError even when another profile succeeded instead of returning partial jobs", async () => {
    const abortErr = { name: "AbortError", message: "cancelled" };
    const job: CronJob = {
      id: "job-1",
      name: "日报巡检",
      prompt: "汇报状态",
      schedule: "0 9 * * *",
      enabled: true,
    };

    await expect(
      fetchCronJobsAcrossProfiles({
        fetchProfiles: vi.fn().mockResolvedValue(["default", "work"]),
        fetchJobsForProfile: vi.fn().mockImplementation(async (name: string) => {
          if (name === "default") return [job];
          throw abortErr;
        }),
      }),
    ).rejects.toBe(abortErr);
  });

  it("prioritizes AbortError over an earlier HTTP 503 rejection even when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const httpErr = new Error("HTTP 503: Service Unavailable");
    const abortErr = { name: "AbortError", message: "request aborted" };

    await expect(
      fetchCronJobsAcrossProfiles({
        signal: controller.signal,
        fetchProfiles: vi.fn().mockResolvedValue(["default", "work"]),
        fetchJobsForProfile: vi.fn().mockImplementation(async (name: string) => {
          if (name === "default") throw httpErr;
          throw abortErr;
        }),
      }),
    ).rejects.toBe(abortErr);
  });
});
