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
  fetchCronRuns: vi.fn(async () => [{ summary: "该喝水了！" }]),
  cronJobProfile: (job: { profile?: string }) => job.profile ?? "default",
}));
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({ on: (_type: string, cb: () => void) => { state.changed = cb; return () => {}; } }),
}));

const job = (at: string | null, over: Partial<CronJob> = {}): CronJob => ({
  id: "j1", name: "喝水提醒", schedule: "every 5m", enabled: true, deliver: "local",
  profile: "default", last_run_at: at, last_status: at ? "ok" : null, ...over,
});

const [T1, T2, T3] = [1, 2, 3].map((n) => `2026-12-16T08:0${n}:00+08:00`);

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
    localStorage.clear();
    store = createStore();
    store.set(cronSeenAtom, null as any);
    localStorage.clear();
    client = new QueryClient();
    state.jobs = undefined;
    notify.mockClear();
    (window as any).hermesDesktop = { desktopNotify: notify };
  });
  afterEach(() => { cleanup(); delete (window as any).hermesDesktop; });

  it("打开应用时已有的结果不弹通知；之后每次新结果弹一次，并带上任务", async () => {
    state.jobs = [job(T1)];
    const view = render(ui());
    await waitFor(() => expect(store.get(cronSeenAtom)).toEqual({ "default:j1": T1 }));
    expect(notify).not.toHaveBeenCalled();

    state.jobs = [job(T2)];
    view.rerender(ui());
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: "cron", title: "定时任务「喝水提醒」有结果了", body: "该喝水了！", cronJob: "default:j1",
    }));

    // 同一次运行再刷新列表，不重复提醒。
    state.jobs = [job(T2)];
    view.rerender(ui());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("应用开着时新建的任务，第一次运行就提醒", async () => {
    state.jobs = [];
    const view = render(ui());
    state.jobs = [job(null)];
    view.rerender(ui());
    state.jobs = [job(T1)];
    view.rerender(ui());
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
  });

  it("已经发到飞书的结果不提醒", async () => {
    state.jobs = [job(T1, { deliver: "feishu" })];
    const view = render(ui());
    state.jobs = [job(T2, { deliver: "feishu" })];
    view.rerender(ui());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notify).not.toHaveBeenCalled();
  });

  it("切档案先拿到旧列表、再拿到新列表，都不重复提醒", async () => {
    state.jobs = [job(T1)];
    const view = render(ui());
    for (const at of [T3, T1, T3]) {
      state.jobs = [job(at)];
      view.rerender(ui());
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("排队投递的结果后来没发出去，补一次提醒", async () => {
    state.jobs = [job(T1, { deliver: "feishu" })];
    const view = render(ui());
    state.jobs = [job(T2, { deliver: "feishu", last_status: "delivery_queued" })];
    view.rerender(ui());
    state.jobs = [job(T2, { deliver: "feishu", last_status: "delivery_failed", last_delivery_error: "no chat" })];
    view.rerender(ui());
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
  });

  it("已读记录不分档案，重新打开也还在", async () => {
    state.jobs = [job(T1)];
    render(ui());
    await waitFor(() => expect(JSON.parse(localStorage.getItem("hermes:cron-results-seen")!)).toEqual({ "default:j1": T1 }));
  });

  it("收到 cron.changed 就刷新任务和运行记录", () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    render(ui());
    state.changed?.();
    expect(spy).toHaveBeenCalledWith({ queryKey: ["cron-jobs"] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["cron-runs"] });
  });

  it("免打扰生效时不弹定时任务桌面通知；投屏脱敏模式隐藏任务名和正文 (P0-2)", async () => {
    const dnd = await import("@/lib/notification-dnd");
    dnd.__resetNotificationControlsForTests();
    dnd.setNotificationDndPreset("30m");

    state.jobs = [job(T1)];
    const view = render(ui());
    state.jobs = [job(T2)];
    view.rerender(ui());
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(notify).not.toHaveBeenCalled();

    dnd.clearNotificationDnd();
    dnd.setNotificationPrivacyMode(true);
    state.jobs = [job(T3)];
    view.rerender(ui());
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const sent = (notify.mock.calls[0] as unknown[] | undefined)?.[0] as {
      title: string;
      body: string;
    };
    expect(sent.title).toBe("收到一条新消息");
    expect(sent.title).not.toContain("喝水提醒");
    expect(sent.body).not.toContain("该喝水了");

    dnd.setNotificationPrivacyMode(false);
  });
});
