import { useEffect, useRef } from "react";
import { useQuery, useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { isHttpStatus } from "@/lib/http-error";
import { fetchJSON, postJSON, putJSON, deleteJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { runtime } from "@/lib/runtime";
import { sessionStorageKey } from "@/lib/connection-scope";
import { getGatewayClient } from "@/lib/gateway-client";
import { isExplicitProfileRouting } from "@/lib/session-profile";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  CronCancelResponse,
  CronCoreRunsResponse,
  CronDeliveryTargetsResponse,
  CronJob as CronJobSchema,
  CronJobsResponse,
  CronRunDetail,
  CronRunsResponse,
  MutationOkResponse,
  ProfilesListResponse,
  type CronJob,
  type CronCoreRun,
} from "@hermes/protocol";

function encodePart(value: string): string {
  return encodeURIComponent(value || "default");
}

export function cronJobProfile(job: Pick<CronJob, "profile" | "profile_name"> | null | undefined): string {
  return job?.profile || job?.profile_name || "default";
}

function isProfileScopeMismatchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /403|profile_scope_mismatch/i.test(message);
}

function isAbortError(error: unknown): boolean {
  if (error && typeof error === "object" && "name" in error) {
    return (error as { name?: unknown }).name === "AbortError";
  }
  return false;
}

function makeAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error && isAbortError(signal.reason)) {
    return signal.reason;
  }
  return new DOMException("Aborted", "AbortError");
}

/**
 * Fan out `GET /api/cron/jobs?profile=<name>` per profile.
 * Canonical Gateway's `native_http.py` rejects `?profile=all` with 403 because
 * each ticket is scoped to one concrete profile home.
 */
export async function fetchCronJobsAcrossProfiles(
  options?: {
    signal?: AbortSignal;
    fetchProfiles?: (signal?: AbortSignal) => Promise<string[]>;
    fetchJobsForProfile?: (profileName: string, signal?: AbortSignal) => Promise<CronJob[]>;
  },
): Promise<CronJob[]> {
  const signal = options?.signal;
  const loadProfiles =
    options?.fetchProfiles ??
    (async (sig) => {
      const list = await fetchJSON("/api/profiles", { signal: sig }, ProfilesListResponse);
      return list.profiles.map((entry) => entry.name).filter(Boolean);
    });
  const loadJobs =
    options?.fetchJobsForProfile ??
    ((name, sig) =>
      fetchJSON(`/api/cron/jobs?profile=${encodePart(name)}`, { signal: sig }, CronJobsResponse));

  let names: string[];
  try {
    names = [...new Set(await loadProfiles(signal))];
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (signal?.aborted) throw makeAbortError(signal);
    names = ["default"];
  }
  if (names.length === 0) names = ["default"];

  const settled = await Promise.allSettled(
    names.map(async (name) => {
      const jobs = await loadJobs(name, signal);
      return jobs.map((job) => (job.profile || job.profile_name ? job : { ...job, profile: name }));
    }),
  );

  // Scan ALL settled outcomes for AbortError first so an earlier HTTP failure (e.g. 503)
  // never masks a concurrent cancellation.
  for (const outcome of settled) {
    if (outcome.status === "rejected" && isAbortError(outcome.reason)) {
      throw outcome.reason;
    }
  }
  if (signal?.aborted) {
    throw makeAbortError(signal);
  }

  const seen = new Set<string>();
  const merged: CronJob[] = [];
  let fulfilledCount = 0;
  let hasError = false;
  let firstError: unknown;
  for (const outcome of settled) {
    if (outcome.status !== "fulfilled") {
      if (!hasError) {
        hasError = true;
        firstError = outcome.reason;
      }
      continue;
    }
    fulfilledCount += 1;
    for (const job of outcome.value) {
      const key = `${cronJobProfile(job)}:${job.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(job);
    }
  }
  if (fulfilledCount === 0 && hasError) {
    throw firstError instanceof Error ? firstError : new Error(String(firstError || "加载定时任务失败"));
  }
  return merged;
}

const CRON_WATCH_MS = 60_000;

/** `watch`：有启用的任务时每分钟刷新一次，窗口藏进托盘也照常，用来发现新结果。 */
export function useCronJobs({ watch = false }: { watch?: boolean } = {}) {
  const profile = useActiveProfileName();
  return useQuery<CronJob[]>({
    queryKey: ["cron-jobs", profile],
    queryFn: async ({ signal }) => {
      if (isExplicitProfileRouting() || getGatewayClient().isCanonicalGateway) {
        return fetchCronJobsAcrossProfiles({ signal });
      }
      try {
        return await fetchJSON("/api/cron/jobs?profile=all", { signal }, CronJobsResponse);
      } catch (error) {
        if (isProfileScopeMismatchError(error)) {
          return fetchCronJobsAcrossProfiles({ signal });
        }
        throw error;
      }
    },
    retry: 1,
    staleTime: 30_000,
    refetchInterval: watch ? (query) => (query.state.data?.some((job) => job.enabled) ? CRON_WATCH_MS : false) : false,
    refetchIntervalInBackground: watch,
  });
}

export function useCreateCronJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (job: {
      prompt: string;
      schedule: string;
      name?: string;
      deliver?: string;
      profile?: string;
      context_from?: string[];
      monitor_url?: string | null;
      timezone?: string | null;
      grace_minutes?: number | null;
      catch_up?: boolean | null;
    }) => {
      const { profile = "default", ...body } = job;
      return postJSON(`/api/cron/jobs?profile=${encodePart(profile)}`, body, CronJobSchema);
    },
    onSuccess: () => {
      recordFeatureUsed("cron");
      return qc.invalidateQueries({ queryKey: ["cron-jobs"] });
    },
  });
}

export function useUpdateCronJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, profile = "default", updates }: { id: string; profile?: string; updates: Record<string, any> }) =>
      putJSON(`/api/cron/jobs/${encodePart(id)}?profile=${encodePart(profile)}`, { updates }, CronJobSchema),
    onSuccess: (_job, vars) => {
      recordFeatureUsed("cron");
      qc.invalidateQueries({ queryKey: ["cron-jobs"] });
      qc.invalidateQueries({ queryKey: ["cron-runs", vars.profile ?? "default", vars.id] });
    },
  });
}

interface CronJobTarget {
  id: string;
  profile?: string;
}

interface CronAction extends CronJobTarget {
  action: "pause" | "resume" | "trigger";
}

const jobMutationKey = () => ["cron-job-action", sessionStorageKey(cronEnvironment())];

// A mutation observer only sees its last call. Keep earlier triggers visible
// across concurrent actions and when the user leaves and reopens a job.
export function usePendingCronActions(job: CronJob) {
  const pending = useMutationState({
    filters: { mutationKey: jobMutationKey(), status: "pending" },
    select: ({ state }) => state.variables as CronAction | CronJobTarget,
  });
  const actions = pending
    .filter(({ id, profile = "default" }) => id === job.id && profile === cronJobProfile(job))
    .map(vars => "action" in vars ? vars.action : "delete");
  return {
    triggering: actions.includes("trigger"),
    changingSchedule: actions.includes("pause") || actions.includes("resume"),
    deleting: actions.includes("delete"),
  };
}

export function useDeleteCronJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: jobMutationKey(),
    mutationFn: ({ id, profile = "default" }: CronJobTarget) =>
      deleteJSON(`/api/cron/jobs/${encodePart(id)}?profile=${encodePart(profile)}`, undefined, MutationOkResponse),
    onSuccess: (_result, vars) => {
      qc.invalidateQueries({ queryKey: ["cron-jobs"] });
      qc.removeQueries({ queryKey: ["cron-runs", vars.profile ?? "default", vars.id] });
    },
  });
}

export function useCronAction({ followUp = false } = {}) {
  const qc = useQueryClient();
  const refreshTimers = useRef<Set<number> | null>(null);
  useEffect(() => {
    if (!followUp) return;
    const timers = new Set<number>();
    refreshTimers.current = timers;
    return () => {
      timers.forEach(id => window.clearTimeout(id));
      refreshTimers.current = null;
    };
  }, [followUp]);

  return useMutation({
    mutationKey: jobMutationKey(),
    mutationFn: ({ id, profile = "default", action }: CronAction) =>
      postJSON(`/api/cron/jobs/${encodePart(id)}/${action}?profile=${encodePart(profile)}`, {}, CronJobSchema),
    onSuccess: (_job, vars) => {
      if (vars.action === "trigger" || vars.action === "resume") recordFeatureUsed("cron");
      const refresh = () => {
        void qc.invalidateQueries({ queryKey: ["cron-jobs"] });
        void qc.invalidateQueries({ queryKey: ["cron-runs", vars.profile ?? "default", vars.id] });
      };
      refresh();
      // Every trigger needs its own follow-up, including one that finished
      // after a pause or a request for another job.
      const timers = refreshTimers.current;
      if (vars.action !== "trigger" || !timers) return;
      for (const delay of [2_000, 8_000, 30_000, 65_000]) {
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          refresh();
        }, delay);
        timers.add(timer);
      }
    },
  });
}

// A missing job/profile also yields 404. Only a missing route qualifies for
// compatibility mode. Match transport's HTTP status, never one in a 5xx body.
export function isMissingCronEndpoint(error: unknown): boolean {
  if (!(error instanceof Error) || isAbortError(error)) return false;
  return isHttpStatus(error, 404, 405)
    && !/job not found|profile .*does not exist|profile not found|unknown profile/i.test(error.message);
}

export function cronEnvironment(): string {
  if (runtime.isGatewayWebapp()) return "Gateway Webapp";
  if (runtime.isRemote()) return "远程内核";
  if (runtime.platform === "web" || window.__HERMES_RUNTIME__?.browserCompanion) return "浏览器";
  return runtime.isLocalConnection() ? "本地内核" : "本地托管";
}

function canReadCronDisk(): boolean {
  return (runtime.platform === "tauri" || runtime.platform === "electron")
    && typeof window.hermesDesktop?.request === "function"
    && !runtime.isGatewayWebapp() && !window.__HERMES_RUNTIME__?.browserCompanion
    && (runtime.isManaged() || runtime.isLocalConnection());
}

export function useCronDeliveryTargets(profile: string) {
  return useQuery({
    queryKey: ["cron-delivery-targets", profile, sessionStorageKey(cronEnvironment())],
    queryFn: async ({ signal }) => {
      try {
        const { targets } = await fetchJSON(
          `/api/cron/delivery-targets?profile=${encodePart(profile)}`,
          { signal }, CronDeliveryTargetsResponse,
        );
        return targets;
      } catch (error) {
        if (isMissingCronEndpoint(error)) return null;
        throw error;
      }
    },
    retry: false,
    staleTime: 0,
  });
}

// The trigger POST can wait for the entire execution. Refresh while it is
// pending so a real claim (including a script-only one) enables Stop in time.
export function useRefreshActiveCronJob(job: CronJob | null, active: boolean) {
  const qc = useQueryClient();
  const profile = cronJobProfile(job);
  const id = job?.id;
  useEffect(() => {
    if (!active || !id) return;
    const timer = window.setInterval(() => {
      void qc.invalidateQueries({ queryKey: ["cron-jobs"] }, { cancelRefetch: false });
      void qc.invalidateQueries({ queryKey: ["cron-runs", profile, id] }, { cancelRefetch: false });
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [qc, profile, id, active]);
}

const terminalExecutionStates = new Set(["completed", "failed", "cancelled", "unknown", "missed"]);

// The jobs response can settle before /runs. An explicit null owner also
// invalidates a stale claim, but gives us no verdict for that execution.
export function inactiveCronExecution(job: CronJob, id?: string | null) {
  const latest = job.latest_execution;
  if (!id || latest?.id !== id) return null;
  if (terminalExecutionStates.has(latest.status)) return latest;
  return job.live_execution === null ? { ...latest, status: "unknown" } : null;
}

export function useCancelCronRun(job: CronJob, active: { id?: string | null } | null) {
  const qc = useQueryClient();
  const submitting = useRef(false);
  const mutation = useMutation({
    mutationFn: async ({ id, profile }: { id: string; profile: string; executionId?: string | null }) => {
      const result = await postJSON(
        `/api/cron/jobs/${encodePart(id)}/cancel?profile=${encodePart(profile)}`,
        {}, CronCancelResponse,
      );
      if (result.success === false || result.job_id !== id) throw new Error(result.detail || "停止请求未确认");
      return result;
    },
    onSettled: (_result, _error, { id, profile }) => {
      submitting.current = false;
      void qc.invalidateQueries({ queryKey: ["cron-jobs"] });
      void qc.invalidateQueries({ queryKey: ["cron-runs", profile, id] });
    },
    retry: false,
  });
  const { data, error } = mutation;
  // A new execution under the same job must have its own Stop button.
  const requestedId = data?.execution_id ?? mutation.variables?.executionId;
  const finished = inactiveCronExecution(job, requestedId);
  const stopping = data?.cancelled && !finished && active && (!active.id || !requestedId || active.id === requestedId);
  const disabled = mutation.isPending || Boolean(stopping);
  const stop = () => {
    if (!active || disabled || submitting.current) return;
    submitting.current = true;
    mutation.mutate({ id: job.id, profile: cronJobProfile(job), executionId: active.id });
  };
  let message: string | undefined;
  if (error) {
    message = isMissingCronEndpoint(error)
      ? "当前内核不支持「停止本次」，请升级内核。"
      : `停止本次运行失败：${error.message}`;
  } else if (data) {
    if (!data.cancelled && !finished) message = "当前无进行中的执行。";
    else if (stopping) message = "已请求停止本次运行，后续计划不变。";
    else message = "本次运行已结束。";
  }
  return { stop, disabled, message, error, reset: mutation.reset };
}

export type CronHistoryRun =
  | (CronCoreRun & { kind: "core" })
  | (CronRunsResponse["runs"][number] & { kind: "disk"; id: string });

/** Shared by the history pane and result notifications, including in Remote mode. */
export async function fetchCronRuns(profile: string, id: string, limit: number, signal?: AbortSignal): Promise<CronHistoryRun[]> {
  const local = canReadCronDisk();
  try {
    const { runs } = await fetchJSON(
      `/api/cron/jobs/${encodePart(id)}/runs?profile=${encodePart(profile)}&limit=${limit}`,
      { signal }, CronCoreRunsResponse,
    );
    return runs.map(run => ({ ...run, kind: "core" }));
  } catch (error) {
    if (!local || !canReadCronDisk() || signal?.aborted || !isMissingCronEndpoint(error)) throw error;
    const { runs } = await fetchJSON(
      `/__hermes_cron_runs/${encodePart(profile)}/${encodePart(id)}?limit=${limit}`,
      { signal }, CronRunsResponse,
    );
    return runs.map(run => ({ ...run, kind: "disk", id: run.filename }));
  }
}

export function useCronRuns(job: CronJob | null | undefined, limit = 30) {
  const profile = cronJobProfile(job);
  const id = job?.id ?? "";
  return useQuery({
    queryKey: ["cron-runs", profile, id, limit, sessionStorageKey(cronEnvironment())],
    enabled: Boolean(id),
    queryFn: ({ signal }) => fetchCronRuns(profile, id, limit, signal),
    retry: (count, error) => count < 1 && !isMissingCronEndpoint(error),
    staleTime: 10_000,
  });
}

export function useCronRunDetail(run: CronHistoryRun | null | undefined) {
  const disk = run?.kind === "disk" && canReadCronDisk() ? run : null;
  return useQuery({
    queryKey: ["cron-run-detail", disk?.profile, disk?.job_id, disk?.filename, sessionStorageKey(cronEnvironment())],
    enabled: Boolean(disk),
    queryFn: ({ signal }) => {
      if (!disk || !canReadCronDisk()) return null;
      return fetchJSON(
        `/__hermes_cron_runs/${encodePart(disk.profile)}/${encodePart(disk.job_id)}/${encodePart(disk.filename)}`,
        { signal }, CronRunDetail,
      );
    },
    retry: 1,
    staleTime: 60_000,
  });
}
