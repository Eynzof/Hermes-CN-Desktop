// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CronHistoryRun, useCronRuns } from "@/hooks/use-cron";
import { RunHistory } from "./run-history";

vi.mock("@/components/chat/markdown-renderer", () => ({
  MarkdownText: ({ text }: { text: string }) => text,
}));

vi.mock("@/hooks/use-cron", () => ({
  isMissingCronEndpoint: () => false,
  inactiveCronExecution: () => null,
  useCronRunDetail: () => ({ data: null, isLoading: false, isError: false }),
}));

function makeQuery(runs: CronHistoryRun[]): ReturnType<typeof useCronRuns> {
  return {
    data: runs,
    isLoading: false,
    isError: false,
    isSuccess: true,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useCronRuns>;
}

afterEach(cleanup);

describe("RunHistory missed ×N rendering", () => {
  it("renders skipped, collapsed catch-up, expired one-shot, and capped missed rows calmly without danger tone", () => {
    const runs: CronHistoryRun[] = [
      {
        kind: "core",
        id: "cron_output:j1:exec:0",
        source: "cron_output",
        title: "MISSED · missed ×3 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00)",
        preview: "missed ×3 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00)",
        summary: "missed ×3 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00)",
        started_at: 1767050000,
        ended_at: 1767050000,
        is_active: false,
      },
      {
        kind: "core",
        id: "cron_output:j1:exec:1",
        source: "cron_output",
        title: "MISSED · missed ×2 (collapsed into one catch-up run)",
        preview: "missed ×2 (collapsed into one catch-up run)",
        summary: "missed ×2 (collapsed into one catch-up run)",
        started_at: 1767040000,
        ended_at: 1767040000,
        is_active: false,
      },
      {
        kind: "core",
        id: "cron_output:j1:exec:2",
        source: "cron_output",
        title: "MISSED · missed ×1 (one-shot past its grace window; catch-up off)",
        preview: "missed ×1 (one-shot past its grace window; catch-up off)",
        summary: "missed ×1 (one-shot past its grace window; catch-up off)",
        started_at: 1767030000,
        ended_at: 1767030000,
        is_active: false,
      },
      {
        kind: "core",
        id: "cron_output:j1:exec:3",
        source: "cron_output",
        title: "MISSED · missed ×1000 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00; counting stopped at 1000)",
        preview: "missed ×1000 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00; counting stopped at 1000)",
        summary: "missed ×1000 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00; counting stopped at 1000)",
        started_at: 1767020000,
        ended_at: 1767020000,
        is_active: false,
      },
    ];

    const { container } = render(
      <RunHistory job={{ id: "j1", enabled: true }} query={makeQuery(runs)} />,
    );

    expect(screen.getAllByText("错过 ×3").length).toBeGreaterThan(0);
    expect(screen.getAllByText("已跳过").length).toBeGreaterThan(0);
    expect(screen.getByText("错过 ×2")).toBeTruthy();
    expect(screen.getByText("已合并补跑")).toBeTruthy();
    expect(screen.getByText("错过 ×1")).toBeTruthy();
    expect(screen.getByText("错过 ×1000+")).toBeTruthy();
    expect(screen.getByText("调度漏跑记录")).toBeTruthy();
    expect(screen.getByText("这是调度器的离线漏跑记录，不是任务崩溃或运行报错。")).toBeTruthy();

    // Never render missed ledger entries with scary red danger tone.
    expect(container.querySelector('[data-tone="danger"], [data-tone="err"]')).toBeNull();
    expect(container.querySelectorAll('[data-tone="warn"], [data-tone="warning"]').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /错过 ×2/ }));
    expect(screen.getByText("这是调度器的合并补跑记账，不是任务崩溃或运行报错。")).toBeTruthy();
    expect(screen.getByText("missed ×2 (collapsed into one catch-up run)")).toBeTruthy();
  });
});
