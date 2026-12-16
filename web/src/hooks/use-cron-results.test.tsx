// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CronJob } from "@hermes/protocol";
import { cronSeenAtom } from "@/stores/ui";
import { CronResultNotifier } from "./use-cron-results";

const state = vi.hoisted(() => ({ jobs: undefined as unknown, changed: undefined as (() => void) | undefined }));
vi.mock("@/hooks/use-cron", () => ({
  useCronJobs: () => ({ data: state.jobs }),
  cronJobProfile: (job: { profile?: string }) => job.profile ?? "default",
}));
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({ on: (_type: string, cb: () => void) => { state.changed = cb; return () => {}; } }),
}));
vi.mock("@/lib/transport", () => ({ fetchJSON: vi.fn(async () => ({ runs: [{ summary: "该喝水了！" }] })) }));

const job = (at: string | null, over: Partial<CronJob> = {}): CronJob => ({
  id: "j1", name: "喝水提醒", schedule: "every 5m", enabled: true, deliver: "local",
  profile: "default", last_run_at: at, last_status: at ? "ok" : null, ...over,
});

describe("CronResultNotifier", () => {
  const notify = vi.fn(async () => ({ delivered: true, focused: false, attentionRequested: true }));
  let store: ReturnType<typeof createStore>;
  let client: QueryClient;
  const ui = () => (
    <Provider store={store}>
      <QueryClientProvider client={client}><CronResultNotifier /></QueryClientProvider>
    </Provider>
  );

  beforeEach(() => {
    store = createStore();
    client = new QueryClient();
    state.jobs = undefined;
    notify.mockClear();
    (window as any).hermesDesktop = { desktopNotify: notify };
  });
  afterEach(() => { cleanup(); delete (window as any).hermesDesktop; });

  it("打开应用时已有的结果不弹通知；之后每次新结果弹一次，并带上任务", async () => {
    state.jobs = [job("t1")];
    const view = render(ui());
    await waitFor(() => expect(store.get(cronSeenAtom)).toEqual({ "default:j1": "t1" }));
    expect(notify).not.toHaveBeenCalled();

    state.jobs = [job("t2")];
    view.rerender(ui());
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: "cron", title: "定时任务「喝水提醒」有结果了", body: "该喝水了！", cronJob: "default:j1",
    }));

    // 同一次运行再刷新列表，不重复提醒。
    state.jobs = [job("t2")];
    view.rerender(ui());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("应用开着时新建的任务，第一次运行就提醒", async () => {
    state.jobs = [];
    const view = render(ui());
    state.jobs = [job(null)];
    view.rerender(ui());
    state.jobs = [job("t1")];
    view.rerender(ui());
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
  });

  it("已经发到飞书的结果不提醒", async () => {
    state.jobs = [job("t1", { deliver: "feishu" })];
    const view = render(ui());
    state.jobs = [job("t2", { deliver: "feishu" })];
    view.rerender(ui());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notify).not.toHaveBeenCalled();
  });

  it("收到 cron.changed 就刷新任务和运行记录", () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    render(ui());
    state.changed?.();
    expect(spy).toHaveBeenCalledWith({ queryKey: ["cron-jobs"] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["cron-runs"] });
  });
});
