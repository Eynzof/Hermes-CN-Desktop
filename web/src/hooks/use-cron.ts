import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJSON, postJSON, putJSON, deleteJSON } from "@/lib/transport";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  CronJob as CronJobSchema,
  CronJobsResponse,
  CronRunDetail,
  CronRunsResponse,
  MutationOkResponse,
  type CronJob,
  type CronRun,
} from "@hermes/protocol";

function encodePart(value: string): string {
  return encodeURIComponent(value || "default");
}

export function cronJobProfile(job: Pick<CronJob, "profile" | "profile_name"> | null | undefined): string {
  return job?.profile || job?.profile_name || "default";
}

const CRON_WATCH_MS = 60_000;

/** `watch`：有启用的任务时每分钟刷新一次，窗口藏进托盘也照常，用来发现新结果。 */
export function useCronJobs({ watch = false }: { watch?: boolean } = {}) {
  const profile = useActiveProfileName();
  return useQuery<CronJob[]>({
    queryKey: ["cron-jobs", profile],
    queryFn: ({ signal }) => fetchJSON("/api/cron/jobs?profile=all", { signal }, CronJobsResponse),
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
