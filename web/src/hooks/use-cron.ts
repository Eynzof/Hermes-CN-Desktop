import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJSON, postJSON, putJSON, deleteJSON } from "@/lib/transport";
import { getGatewayClient } from "@/lib/gateway-client";
import { isExplicitProfileRouting } from "@/lib/session-profile";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  CronJob as CronJobSchema,
  CronJobsResponse,
  CronRunDetail,
  CronRunsResponse,
  MutationOkResponse,
  ProfilesListResponse,
  type CronJob,
  type CronRun,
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
    mutationFn: (job: { prompt: string; schedule: string; name?: string; deliver?: string; profile?: string; context_from?: string[]; monitor_url?: string | null }) => {
      const { profile = "default", ...body } = job;
      return postJSON(`/api/cron/jobs?profile=${encodePart(profile)}`, body, CronJobSchema);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cron-jobs"] }),
  });
}

export function useUpdateCronJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, profile = "default", updates }: { id: string; profile?: string; updates: Record<string, any> }) =>
      putJSON(`/api/cron/jobs/${encodePart(id)}?profile=${encodePart(profile)}`, { updates }, CronJobSchema),
    onSuccess: (_job, vars) => {
      qc.invalidateQueries({ queryKey: ["cron-jobs"] });
      qc.invalidateQueries({ queryKey: ["cron-runs", vars.profile ?? "default", vars.id] });
    },
  });
}

export function useDeleteCronJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, profile = "default" }: { id: string; profile?: string }) =>
      deleteJSON(`/api/cron/jobs/${encodePart(id)}?profile=${encodePart(profile)}`, undefined, MutationOkResponse),
    onSuccess: (_result, vars) => {
      qc.invalidateQueries({ queryKey: ["cron-jobs"] });
      qc.removeQueries({ queryKey: ["cron-runs", vars.profile ?? "default", vars.id] });
    },
  });
}

export function useCronAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, profile = "default", action }: { id: string; profile?: string; action: "pause" | "resume" | "trigger" }) =>
      postJSON(`/api/cron/jobs/${encodePart(id)}/${action}?profile=${encodePart(profile)}`, {}, CronJobSchema),
    onSuccess: (_job, vars) => {
      qc.invalidateQueries({ queryKey: ["cron-jobs"] });
      qc.invalidateQueries({ queryKey: ["cron-runs", vars.profile ?? "default", vars.id] });
    },
  });
}

export function useCronRuns(job: CronJob | null | undefined, limit = 30) {
  const profile = cronJobProfile(job);
  const id = job?.id ?? "";
  return useQuery<CronRun[]>({
    queryKey: ["cron-runs", profile, id, limit],
    enabled: Boolean(job?.id),
    queryFn: async ({ signal }) => {
      const result = await fetchJSON(
        `/__hermes_cron_runs/${encodePart(profile)}/${encodePart(id)}?limit=${limit}`,
        { signal },
        CronRunsResponse,
      );
      return result.runs;
    },
    retry: 1,
    staleTime: 10_000,
  });
}

export function useCronRunDetail(run: CronRun | null | undefined) {
  const profile = run?.profile ?? "default";
  const jobId = run?.job_id ?? "";
  const filename = run?.filename ?? "";
  return useQuery({
    queryKey: ["cron-run-detail", profile, jobId, filename],
    enabled: Boolean(run?.job_id && run?.filename),
    queryFn: ({ signal }) => fetchJSON(
      `/__hermes_cron_runs/${encodePart(profile)}/${encodePart(jobId)}/${encodePart(filename)}`,
      { signal },
      CronRunDetail,
    ),
    retry: 1,
    staleTime: 60_000,
  });
}
