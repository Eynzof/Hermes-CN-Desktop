// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";

const cronState = vi.hoisted(() => ({
  isError: true,
  isLoading: false,
  isFetching: false,
  error: new Error("HTTP 500: Cron service unavailable"),
  refetch: vi.fn(),
}));

vi.mock("@/hooks/use-cron", () => ({
  cronJobProfile: (job: { profile?: string; profile_name?: string } | null | undefined) =>
    job?.profile || job?.profile_name || "default",
  useCronJobs: () => ({
    data: undefined,
    isError: cronState.isError,
    isLoading: cronState.isLoading,
    isFetching: cronState.isFetching,
    error: cronState.error,
    refetch: cronState.refetch,
  }),
  useCreateCronJob: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateCronJob: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteCronJob: () => ({ mutate: vi.fn(), isPending: false }),
  useCronAction: () => ({ mutate: vi.fn(), isPending: false }),
  useCronRuns: () => ({ data: [], isLoading: false, isError: false, isFetching: false, refetch: vi.fn() }),
  useCronRunDetail: () => ({ data: null, isLoading: false, isError: false }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "default" }] }),
}));

vi.mock("@/hooks/use-cron-results", () => ({
  useUnseenCronJobs: () => ({ unseen: [], markSeen: vi.fn() }),
}));

import { CronRoute } from "./cron";

function renderCron() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ConfirmProvider>
          <CronRoute />
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  cronState.isError = true;
  cronState.isFetching = false;
  cronState.refetch.mockReset();
});

describe("CronRoute error recovery", () => {
  it("renders alert with error message and retry button when loading cron jobs fails", () => {
    renderCron();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("加载定时任务失败：服务暂时不可用，请稍后重试");
    expect(alert.textContent).not.toContain("HTTP 500");
    expect(screen.queryByText(/0 个任务 · 0 个运行中/)).toBeNull();

    const retryBtn = screen.getByRole("button", { name: "重试" });
    fireEvent.click(retryBtn);
    expect(cronState.refetch).toHaveBeenCalledTimes(1);
  });
});
