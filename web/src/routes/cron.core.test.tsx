// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CronJob } from "@hermes/protocol";
import { CronResultNotifier } from "@/hooks/use-cron-results";
import { cronSeenAtom } from "@/stores/ui";
import { ConfirmProvider } from "@/lib/use-confirm";
import { CronRoute } from "./cron";

const api = vi.hoisted(() => ({
  get: vi.fn<(path: string) => unknown>(),
  post: vi.fn<(path: string, body: unknown) => unknown>(),
  put: vi.fn<(path: string, body: unknown) => unknown>(),
  del: vi.fn<(path: string) => unknown>(),
}));
vi.mock("@/lib/transport", () => {
  type Parser = { parse(data: unknown): unknown };
  return {
    fetchJSON: async (path: string, _: RequestInit, schema: Parser) => schema.parse(await api.get(path)),
    postJSON: async (path: string, body: unknown, schema: Parser) => schema.parse(await api.post(path, body)),
    putJSON: async (path: string, body: unknown, schema: Parser) => schema.parse(await api.put(path, body)),
    deleteJSON: async (path: string, _: unknown, schema: Parser) => schema.parse(await api.del(path)),
  };
});
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({ isCanonicalGateway: false, on: () => () => {} }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "default" }, { name: "work" }] }),
}));
vi.mock("@/components/top-bar/top-bar", () => ({ TopBar: () => null }));
vi.mock("@/components/chat/markdown-renderer", () => ({ MarkdownText: ({ text }: { text: string }) => text }));

const jobsPath = "/api/cron/jobs?profile=all";
const runsPath = "/api/cron/jobs/j%231/runs?profile=work&limit=30";
const diskPath = "/__hermes_cron_runs/work/j%231";
const targetsPath = "/api/cron/delivery-targets?profile=";
const live = { id: "e1", status: "running" };
const session = { id: "local-1", source: "cron", started_at: 1760000000, ended_at: 1760000010,
  preview: "服务端预览", title: "巡检摘要", cron_execution_id: "e1", profile: "work" };
const file = { profile: "work", job_id: "j#1", filename: "2026-10-09_11-30-00.md",
  started_at: "2026-10-09T11:30:00", summary: "旧记录", size_bytes: 24, status: "success" };
const target = (id: string, name = id, ready = true) =>
  ({ id, name, home_target_set: ready, home_env_var: ready ? null : "QQBOT_HOME_CHANNEL" });
const profiles = ["default", "work"].map(name =>
  ({ name, is_default: name === "default", path: name, has_env: true, skill_count: 0, provider: null, model: null }));
const paths = () => api.get.mock.calls.map(([path]) => path);
const diskRequests = () => paths().filter(path => path.startsWith("/__hermes_cron_runs/"));

function drawer() {
  return within(screen.getByRole("dialog"));
}

function drawerButton(name: string) {
  return drawer().getByRole("button", { name });
}

async function openJob(name = "每日巡检") {
  const trigger = await screen.findByRole("button", { name: new RegExp(`查看 ${name} 详情`) });
  fireEvent.click(trigger);
  await screen.findByRole("dialog");
  await screen.findByRole("heading", { name });
}

async function switchToRunsTab() {
  fireEvent.click(drawer().getByRole("tab", { name: /^运行记录/ }));
}

function selectStatusFilter(label: string) {
  const group = screen.getByRole("radiogroup", { name: "按状态筛选" });
  fireEvent.click(within(group).getByRole("radio", { name: new RegExp(`^${label}`) }));
}

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

let job: CronJob;
let history: () => unknown;
let targets: (name: string) => unknown;
let client: QueryClient;
let store: ReturnType<typeof createStore>;

function setup(mode: "remote" | "webapp" | "managed" | "local" | "web" = "remote") {
  if (mode === "webapp") window.__HERMES_UI_SURFACE__ = "webapp";
  window.__HERMES_RUNTIME__ = mode === "webapp" || mode === "web"
    ? { platform: "web" } : { platform: "tauri", connectionMode: mode };
  if (mode === "managed" || mode === "local" || mode === "remote") {
    window.hermesDesktop = { windowType: "tauri", request: vi.fn() };
  }
  return render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Link to="/cron?job=work%3Aj%231">查看新结果</Link>
          <ConfirmProvider><CronRoute /></ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  store = createStore();
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1, gcTime: Infinity } } });
  job = { id: "j#1", enabled: true, profile: "work", name: "每日巡检", schedule: "every 1h", prompt: "巡检", deliver: "local" };
  history = () => ({ runs: [], limit: 30 });
  targets = () => ({ targets: [target("local")] });
  api.get.mockImplementation((path) => {
    if (path === jobsPath || path === "/api/cron/jobs?profile=work") return [job];
    if (path === "/api/cron/jobs?profile=default") return [];
    if (path === "/api/profiles") return { profiles };
    if (path === runsPath) return history();
    if (path.startsWith(targetsPath)) return targets(path.slice(targetsPath.length));
    if (path === diskPath + "?limit=30") return { job_id: job.id, profile: "work", runs: [file] };
    if (path === diskPath + "/" + file.filename) return { ...file, content: "旧核原始输出", truncated: false };
    throw new Error("Unexpected GET " + path);
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.resetAllMocks();
  delete window.__HERMES_RUNTIME__;
  delete window.__HERMES_UI_SURFACE__;
  delete window.hermesDesktop;
  localStorage.clear();
});

describe("Scheme A layout, unread badge, and inline controls", () => {
  it("renders a full-width list with humanized schedules and does not auto-clear unseen badge on load", async () => {
    job = {
      ...job,
      schedule: "0 8 * * *",
      prompt: "北京时间早上 8 点晨间点检，核对当日待办与昨日完成情况。",
      last_run_at: "2026-12-29T00:00:00Z",
      last_status: "ok",
    };
    store.set(cronSeenAtom, { "work:j#1": "2026-12-28T00:00:00Z" });
    setup();
    const list = await screen.findByRole("list", { name: "定时任务列表" });
    expect(within(list).getByText("每天 08:00")).toBeTruthy();
    expect(within(list).getByRole("button", { name: "查看 每日巡检 的新结果" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Initial browse must NOT mark the first job seen.
    expect(store.get(cronSeenAtom)).toEqual({ "work:j#1": "2026-12-28T00:00:00Z" });
    // No N+1 /runs requests while browsing the list.
    expect(paths().filter(p => p.includes("/runs?"))).toEqual([]);

    // Clicking the "新结果" badge opens the drawer directly on the 运行记录 tab and clears unseen.
    fireEvent.click(within(list).getByRole("button", { name: "查看 每日巡检 的新结果" }));
    await screen.findByRole("dialog");
    expect(drawer().getByRole("tab", { name: /^运行记录/ }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(store.get(cronSeenAtom)).toEqual({ "work:j#1": job.last_run_at }));
  });

  it("renders prompt only once inside detail tab and omits the pause lecture box", async () => {
    const prompt = "检查线上服务延迟、错误率与磁盘余量，异常时输出汇总。";
    job = { ...job, enabled: false, state: "paused", paused_reason: "模型配额不足", prompt };
    setup();
    await openJob();
    expect(drawer().getAllByText(prompt)).toHaveLength(1);
    expect(drawer().getByText(/已暂停：模型配额不足/)).toBeTruthy();
    expect(drawer().queryByText(/触发已暂停任务会同时恢复后续计划/)).toBeNull();
    expect(drawer().queryByText(/自动化 \//)).toBeNull();
  });

  it("toggles pause/resume and triggers/stops inline from the list row without opening the drawer", async () => {
    api.post
      .mockImplementationOnce(() => (job = { ...job, enabled: false, state: "paused" }))
      .mockImplementationOnce(() => (job = { ...job, live_execution: live }));
    setup();
    await screen.findByRole("list", { name: "定时任务列表" });
    fireEvent.click(screen.getByRole("switch", { name: "启停 每日巡检" }));
    await screen.findByText(/已暂停「每日巡检」的后续计划/);
    expect(api.post).toHaveBeenCalledWith("/api/cron/jobs/j%231/pause?profile=work", {});
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "恢复并立即运行 每日巡检" }));
    await screen.findByText(/已恢复后续计划.*立即运行/);
    expect(api.post).toHaveBeenCalledWith("/api/cron/jobs/j%231/trigger?profile=work", {});
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stops a live run inline from the list row", async () => {
    job = { ...job, live_execution: live };
    api.post.mockResolvedValue({ job_id: job.id, success: true, cancelled: true, execution_id: live.id });
    setup();
    await screen.findByRole("list", { name: "定时任务列表" });
    fireEvent.click(screen.getByRole("button", { name: "停止 每日巡检" }));
    await screen.findByText(/已请求停止本次运行/);
    expect(api.post).toHaveBeenCalledWith("/api/cron/jobs/j%231/cancel?profile=work", {});
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("supports preset schedule chips, live preview, close, and delete confirmation inside the drawer", async () => {
    const created: CronJob = {
      id: "new-1",
      name: "晨间汇总",
      profile: "default",
      enabled: true,
      schedule: "0 9 * * 1-5",
      prompt: "整理昨日动态",
      deliver: "local",
    };
    api.post.mockResolvedValue(created);
    api.del.mockResolvedValue({ ok: true });
    setup();
    await screen.findByRole("list", { name: "定时任务列表" });
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    await screen.findByRole("dialog");
    fireEvent.click(drawerButton("工作日 09:00"));
    expect((drawer().getByLabelText("运行计划") as HTMLInputElement).value).toBe("0 9 * * 1-5");
    expect(drawer().getByText("解析预览：工作日 09:00")).toBeTruthy();
    fireEvent.change(drawer().getByLabelText("名称（可选）"), { target: { value: "晨间汇总" } });
    fireEvent.change(drawer().getByLabelText("任务内容"), { target: { value: "整理昨日动态" } });
    fireEvent.click(drawerButton("创建任务"));
    await drawer().findByRole("heading", { name: "晨间汇总" });

    // Close drawer and reopen existing job to delete it.
    fireEvent.click(drawerButton("关闭抽屉"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openJob("每日巡检");
    fireEvent.click(drawerButton("删除"));
    const confirmDialog = screen.getByRole("dialog", { name: "删除定时任务" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(api.del).toHaveBeenCalledWith("/api/cron/jobs/j%231?profile=work"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("guards unsaved form edits on close/cancel and blocks close while saving", async () => {
    const save = deferred();
    api.post.mockReturnValue(save.promise);
    setup();
    await screen.findByRole("list", { name: "定时任务列表" });
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    await screen.findByRole("dialog", { name: "新建定时任务" });
    fireEvent.change(drawer().getByLabelText("名称（可选）"), { target: { value: "草稿任务" } });

    // Clicking close prompts discard confirmation instead of closing immediately.
    fireEvent.click(drawerButton("关闭抽屉"));
    const discardDialog = await screen.findByRole("dialog", { name: "放弃未保存的修改" });
    fireEvent.click(within(discardDialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "放弃未保存的修改" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "新建定时任务" })).toBeTruthy();

    // While saving, close button is disabled and Esc cannot dismiss the drawer.
    fireEvent.change(drawer().getByLabelText("运行计划"), { target: { value: "0 9 * * *" } });
    fireEvent.change(drawer().getByLabelText("任务内容"), { target: { value: "内容" } });
    fireEvent.click(drawerButton("创建任务"));
    await waitFor(() => expect(drawerButton("关闭抽屉").hasAttribute("disabled")).toBe(true));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "新建定时任务" }), { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "新建定时任务" })).toBeTruthy();
    save.resolve({ ...job, id: "saved-1", name: "草稿任务", profile: "default" });
    await drawer().findByRole("heading", { name: "草稿任务" });
  });

  it("clears editingJob when following a deep link while editing", async () => {
    setup();
    await openJob();
    fireEvent.click(drawerButton("编辑"));
    await screen.findByRole("dialog", { name: "编辑定时任务" });
    fireEvent.click(screen.getByRole("link", { name: "查看新结果", hidden: true }));
    await screen.findByRole("dialog");
    expect(drawer().getByRole("tab", { name: /^运行记录/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("dialog", { name: "编辑定时任务" })).toBeNull();
  });

  it("polls cron-jobs every 3s when closed with an active job and shares cancel state across row and drawer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      job = { ...job, live_execution: live };
      const cancelReq = deferred();
      api.post.mockReturnValue(cancelReq.promise);
      setup();
      await screen.findByRole("list", { name: "定时任务列表" });
      const initialJobsCalls = paths().filter(p => p === jobsPath).length;
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
      expect(paths().filter(p => p === jobsPath).length).toBeGreaterThan(initialJobsCalls);
      expect(paths().filter(p => p.includes("/runs?"))).toEqual([]);

      // Clicking Stop on the row disables Stop both on the row and inside the drawer.
      fireEvent.click(screen.getByRole("button", { name: "停止 每日巡检" }));
      await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/cron/jobs/j%231/cancel?profile=work", {}));
      await openJob();
      expect(drawerButton("停止本次").hasAttribute("disabled")).toBe(true);
      cancelReq.resolve({ job_id: job.id, success: true, cancelled: true, execution_id: live.id });
      await drawer().findByText(/已请求停止本次运行/);
      expect(drawerButton("停止本次").hasAttribute("disabled")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows loading state in drawer while deep-linked job list is still fetching", async () => {
    const pendingJobs = deferred();
    api.get.mockImplementation((path) => {
      if (path === jobsPath) return pendingJobs.promise;
      if (path === "/api/profiles") return { profiles };
      if (path === runsPath) return { runs: [], limit: 30 };
      throw new Error("Unexpected GET " + path);
    });
    render(
      <Provider store={store}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/cron?job=work%3Aj%231"]}>
            <ConfirmProvider><CronRoute /></ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );
    await screen.findByRole("dialog");
    expect(drawer().getByText("正在加载定时任务…")).toBeTruthy();
    expect(drawer().queryByText("未找到对应的定时任务。")).toBeNull();
    pendingJobs.resolve([job]);
    await drawer().findByRole("heading", { name: job.name! });
  });

  it("prevents synchronous duplicate action triggers on rapid double clicks", async () => {
    const req = deferred();
    api.post.mockReturnValue(req.promise);
    setup();
    await openJob();
    const runBtn = drawerButton("立即运行");
    fireEvent.click(runBtn);
    fireEvent.click(runBtn);
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    req.resolve(job);
  });

  it("ignores ArrowDown task switching while focus is inside a confirm dialog or scroll region", async () => {
    const other: CronJob = { ...job, id: "j2", name: "晚间任务" };
    api.get.mockImplementation((path) => {
      if (path === jobsPath) return [job, other];
      if (path === "/api/profiles") return { profiles };
      if (path.includes("/runs?")) return { runs: [], limit: 30 };
      throw new Error("Unexpected GET " + path);
    });
    setup();
    await openJob();
    const body = screen.getByRole("dialog").querySelector("[data-scroll-region='true']");
    expect(body).not.toBeNull();
    fireEvent.keyDown(body!, { key: "ArrowDown" });
    expect(drawer().getByRole("heading", { name: "每日巡检" })).toBeTruthy();
    fireEvent.click(drawerButton("删除"));
    const confirmDialog = await screen.findByRole("dialog", { name: "删除定时任务" });
    fireEvent.keyDown(confirmDialog, { key: "ArrowDown" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "删除定时任务" })).toBeNull());
    expect(drawer().getByRole("heading", { name: "每日巡检" })).toBeTruthy();
  });
});

describe("Cron controls", () => {
  it.each([{ enabled: false }, { state: "paused" }])("B02 supports paused reason alert and atomic trigger for %o", async (state) => {
    Object.assign(job, state, { paused_reason: "模型不可用" });
    api.post.mockImplementation(() => (job = { ...job, enabled: true, state: "scheduled", paused_reason: null }));
    setup();
    await openJob();
    expect(drawer().getByText(/已暂停：模型不可用/)).toBeTruthy();
    expect(drawer().queryByText(/触发已暂停任务会同时恢复后续计划/)).toBeNull();
    expect(drawer().getByRole("switch", { name: "恢复" })).toBeTruthy();
    fireEvent.click(drawerButton("恢复并立即运行"));
    await drawer().findByText(/已恢复后续计划.*立即运行/);
    expect(api.post.mock.calls).toEqual([["/api/cron/jobs/j%231/trigger?profile=work", {}]]);
  });

  it("B02 keeps a separate resume switch without triggering", async () => {
    job.enabled = false;
    api.post.mockResolvedValue({ ...job, enabled: true });
    setup();
    await openJob();
    fireEvent.click(drawer().getByRole("switch", { name: "恢复" }));
    await drawer().findByText(/已恢复.*后续计划/);
    expect(api.post.mock.calls).toEqual([["/api/cron/jobs/j%231/resume?profile=work", {}]]);
  });

  it("B03 stops the live execution even behind a later refusal, once, and refreshes both queries", async () => {
    job.live_execution = live;
    job.latest_execution = { id: "e2", status: "failed" };
    const reply = deferred();
    api.post.mockReturnValue(reply.promise);
    setup();
    await openJob();
    const stop = drawerButton("停止本次");
    expect(drawer().getByRole("switch", { name: "暂停后续计划" })).toBeTruthy();
    fireEvent.click(stop);
    fireEvent.click(stop);
    await waitFor(() => expect(api.post.mock.calls).toEqual([["/api/cron/jobs/j%231/cancel?profile=work", {}]]));
    expect(stop.hasAttribute("disabled")).toBe(true);
    reply.resolve({ job_id: job.id, success: true, cancelled: true, execution_id: live.id, status: "running", pid: 42 });
    await drawer().findByText(/已请求停止本次运行/);
    expect(paths().filter(p => p === jobsPath).length).toBeGreaterThan(1);
    expect(paths().filter(p => p === runsPath).length).toBeGreaterThan(1);
    expect(drawerButton("停止本次").hasAttribute("disabled")).toBe(true);
    job = { ...job, live_execution: null, latest_execution: { ...live, status: "cancelled" } };
    await switchToRunsTab();
    fireEvent.click(drawerButton("刷新运行记录"));
    await drawer().findByText(/本次运行已结束/);
    expect(drawer().queryByRole("button", { name: "停止本次" })).toBeNull();
  });

  it("B03 accepts scheduler ownership without a heartbeat, and handles an idle reply", async () => {
    history = () => ({ limit: 30, runs: [{ ...session, is_active: false, ended_at: null, scheduler_owned: true }] });
    api.post.mockResolvedValue({ job_id: job.id, success: true, cancelled: false, execution_id: null });
    setup();
    await openJob();
    fireEvent.click(await drawer().findByRole("button", { name: "停止本次" }));
    await drawer().findByText(/当前无进行中的执行/);
  });

  it("B03 does not treat recent activity, enabled schedules or a stale claim as a live owner", async () => {
    job.live_execution = null;
    job.latest_execution = { ...live };
    history = () => ({ limit: 30, runs: [{ ...session, is_active: true, ended_at: null, scheduler_owned: false }] });
    setup();
    await openJob();
    await switchToRunsTab();
    await drawer().findByText(/服务端摘要/);
    expect(drawer().queryByRole("button", { name: "停止本次" })).toBeNull();
    expect(drawerButton("立即运行").hasAttribute("disabled")).toBe(false);
  });

  it.each([404, 405])("B03 explains an unavailable cancel endpoint (HTTP %i)", async code => {
    job.state = "running";
    api.post.mockRejectedValue(new Error("HTTP " + code + ": Not Found"));
    setup();
    await openJob();
    fireEvent.click(drawerButton("停止本次"));
    await drawer().findByText(/内核.*不支持.*停止本次/);
    expect(api.post).toHaveBeenCalledOnce();
  });

  it("B03 distinguishes a finished attempt from an idle reply and leaves its successor stoppable", async () => {
    job.live_execution = live;
    api.post.mockImplementation(() => {
      job = { ...job, live_execution: { id: "next", status: "claimed" }, latest_execution: { ...live, status: "completed" } };
      return { job_id: job.id, success: true, cancelled: false, execution_id: null };
    });
    setup();
    await openJob();
    fireEvent.click(drawerButton("停止本次"));
    await drawer().findByText(/本次运行已结束/);
    expect(drawerButton("停止本次").hasAttribute("disabled")).toBe(false);
  });

  it("B03 does not lock Stop on a different profile's same-id job during trigger", async () => {
    const trigger = deferred();
    const other = { ...job, profile: "default", name: "背景任务", live_execution: live };
    api.get.mockImplementation(path => path === jobsPath ? [job, other] : { runs: [], limit: 30 });
    api.post.mockReturnValueOnce(trigger.promise).mockResolvedValue({ job_id: job.id, cancelled: false });
    setup();
    await openJob();
    fireEvent.click(drawerButton("立即运行"));
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    fireEvent.click(drawerButton("关闭抽屉"));
    await openJob("背景任务");
    const stop = await drawer().findByRole("button", { name: "停止本次" });
    expect(stop.hasAttribute("disabled")).toBe(false);
    fireEvent.click(stop);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/cron/jobs/j%231/cancel?profile=default", {}));
    trigger.resolve(job);
  });

  it("B03 allows stop while the synchronous trigger is still pending", async () => {
    const trigger = deferred();
    api.post.mockImplementationOnce(() => {
      job = { ...job, live_execution: live };
      return trigger.promise;
    }).mockResolvedValue({ job_id: job.id, cancelled: true, execution_id: "e1" });
    setup();
    await openJob();
    fireEvent.click(drawerButton("立即运行"));
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    await act(() => client.invalidateQueries({ queryKey: ["cron-jobs"] }));
    const stop = await drawer().findByRole("button", { name: "停止本次" });
    expect(stop.hasAttribute("disabled")).toBe(false);
    fireEvent.click(stop);
    await drawer().findByText(/已请求停止本次运行/);
    trigger.resolve(job);
  });
});

describe("R2 cron execution state", () => {
  const cached = { ...session, ended_at: null, scheduler_owned: true, is_active: true };

  it("does not offer a second stop when jobs settle before the history refetch", async () => {
    const refetch = deferred();
    job.live_execution = live;
    history = () => ({ limit: 30, runs: [cached] });
    api.post.mockImplementation(() => {
      job = { ...job, live_execution: null, latest_execution: { ...live, status: "cancelled" } };
      history = () => refetch.promise;
      return { job_id: job.id, cancelled: true, execution_id: live.id };
    });
    setup();
    await openJob();
    await switchToRunsTab();
    await drawer().findByText("服务端摘要");
    fireEvent.click(drawerButton("停止本次"));
    await drawer().findByText("本次运行已结束。");
    expect(client.isFetching({ queryKey: ["cron-runs"] })).toBe(1);
    expect(drawer().queryByRole("button", { name: "停止本次" })).toBeNull();
    expect(drawer().queryAllByText(/执行中/)).toHaveLength(0);
    expect(drawer().getByRole("button", { name: /已取消.*巡检摘要/ })).toBeTruthy();
    expect(api.post).toHaveBeenCalledOnce();
    refetch.resolve({ limit: 30, runs: [] });
  });

  it.each([
    ["completed", "成功"], ["failed", "失败"], ["cancelled", "已取消"],
    ["missed", "已错过"], ["unknown", "状态未知"],
  ])("respects the matching %s verdict even without live_execution", async (status, label) => {
    job.latest_execution = { ...live, status };
    history = () => ({ limit: 30, runs: [cached] });
    setup();
    await openJob();
    await switchToRunsTab();
    await drawer().findByText("服务端摘要");
    expect(drawer().queryByRole("button", { name: "停止本次" })).toBeNull();
    expect(drawer().queryAllByText(/执行中/)).toHaveLength(0);
    expect(drawer().getByRole("button", { name: new RegExp(label + ".*巡检摘要") })).toBeTruthy();
  });

  it("does not resurrect a stale claim when Core explicitly reports no live owner", async () => {
    job.state = "running";
    job.live_execution = null;
    job.latest_execution = live;
    history = () => ({ limit: 30, runs: [cached] });
    setup();
    await openJob();
    await switchToRunsTab();
    await drawer().findByText("服务端摘要");
    expect(drawer().queryByRole("button", { name: "停止本次" })).toBeNull();
    expect(drawer().queryAllByText(/执行中/)).toHaveLength(0);
  });

  it("keeps a different live attempt stoppable behind a terminal verdict", async () => {
    job.latest_execution = { id: "other", status: "failed" };
    history = () => ({ limit: 30, runs: [cached] });
    setup();
    await openJob();
    await switchToRunsTab();
    await drawer().findByText("服务端摘要");
    expect(drawerButton("停止本次").hasAttribute("disabled")).toBe(false);
  });
});

describe("R2 cron action concurrency", () => {
  it("pauses future slots independently while a trigger is waiting for the run", async () => {
    const trigger = deferred();
    api.post.mockImplementationOnce(() => {
      job = { ...job, live_execution: live };
      return trigger.promise;
    }).mockImplementationOnce(() => (job = { ...job, enabled: false, state: "paused" }));
    setup();
    await openJob();
    fireEvent.click(drawerButton("立即运行"));
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    await act(() => client.invalidateQueries({ queryKey: ["cron-jobs"] }));
    const pause = await drawer().findByRole("switch", { name: "暂停后续计划" });
    expect(pause.hasAttribute("disabled")).toBe(false);
    fireEvent.click(pause);
    const receipt = "已暂停「每日巡检」的后续计划。";
    await drawer().findByText(receipt);
    expect(api.post.mock.calls).toEqual([
      ["/api/cron/jobs/j%231/trigger?profile=work", {}],
      ["/api/cron/jobs/j%231/pause?profile=work", {}],
    ]);
    expect(drawerButton("停止本次").hasAttribute("disabled")).toBe(false);
    expect((await drawer().findByRole("switch", { name: "恢复" })).hasAttribute("disabled")).toBe(false);
    await act(async () => { trigger.resolve(job); });
    expect(drawer().getByText(receipt)).toBeTruthy();
  });

  it.each([
    ["default", "j#1", "j%231"], ["work", "j2", "j2"],
  ])("isolates simultaneous triggers by owner and id when switching to %s/%s", async (profile, id, encoded) => {
    const first = deferred();
    const second = deferred();
    const other = { ...job, id, profile, name: "其他任务" };
    api.get.mockImplementation(path => path === jobsPath ? [job, other] : { runs: [], limit: 30 });
    api.post.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    setup();
    await openJob();
    fireEvent.click(drawerButton("立即运行"));
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    fireEvent.click(drawerButton("关闭抽屉"));
    await openJob("其他任务");
    expect(drawer().getByRole("switch", { name: "暂停" }).hasAttribute("disabled")).toBe(false);
    for (const name of ["编辑", "立即运行", "删除"]) {
      expect(drawerButton(name).hasAttribute("disabled"), name).toBe(false);
    }
    fireEvent.click(drawerButton("立即运行"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/cron/jobs/" + encoded + "/trigger?profile=" + profile, {}));
    fireEvent.click(drawerButton("关闭抽屉"));
    await openJob("每日巡检");
    expect(drawerButton("立即运行").hasAttribute("disabled")).toBe(true);
    await act(async () => { second.resolve(other); });
    expect(drawerButton("立即运行").hasAttribute("disabled")).toBe(true);
    expect(drawer().queryByText(/已触发.*其他任务/)).toBeNull();
    fireEvent.click(drawerButton("关闭抽屉"));
    await openJob("其他任务");
    expect(drawerButton("立即运行").hasAttribute("disabled")).toBe(false);
    expect(drawer().getByText(/已触发.*其他任务/)).toBeTruthy();
    await act(async () => { first.resolve(job); });
    expect(drawer().queryByText(/已触发.*每日巡检/)).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(2);
    fireEvent.click(drawerButton("关闭抽屉"));
    await openJob("每日巡检");
    expect(drawer().getByText(/已触发.*每日巡检/)).toBeTruthy();
  });
});

describe("R2 terminal schedules", () => {
  it.each(["completed", "error"])("does not offer rejected schedule actions or paused filtering for %s", async state => {
    job = { ...job, enabled: false, state, schedule: { kind: "once" }, next_run_at: null, paused_reason: "过期原因" };
    setup();
    await openJob();
    expect(drawer().queryAllByText(/触发已暂停任务|过期原因/)).toHaveLength(0);
    expect(drawer().queryAllByRole("button", { name: /暂停|恢复|立即运行|停止本次/ })).toHaveLength(0);
    expect(drawer().queryByRole("switch")).toBeNull();
    expect(drawerButton("删除").hasAttribute("disabled")).toBe(false);
    fireEvent.click(drawerButton("关闭抽屉"));
    selectStatusFilter("已暂停");
    expect(screen.queryByRole("button", { name: /查看 每日巡检 详情/ })).toBeNull();
    selectStatusFilter(state === "completed" ? "已完成" : "出错");
    expect(await screen.findByRole("button", { name: /查看 每日巡检 详情/ })).toBeTruthy();
  });

  it.each(["cron", "interval"])("keeps the scheduler's recoverable %s error actionable without paused copy", async kind => {
    job = { ...job, state: "error", schedule: { kind }, enabled: false };
    setup();
    await openJob();
    expect(drawer().queryByText(/触发已暂停任务/)).toBeNull();
    expect(drawerButton("立即运行").hasAttribute("disabled")).toBe(false);
    expect(drawer().getByRole("switch", { name: "暂停" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(drawerButton("关闭抽屉"));
    selectStatusFilter("已暂停");
    expect(screen.queryByRole("button", { name: /查看 每日巡检 详情/ })).toBeNull();
  });
});

describe("Cron history and ownership", () => {
  it.each([["remote", "远程"], ["webapp", "Gateway Webapp"], ["managed", "本地"]] as const)(
    "B04 uses Core merged history and summaries on %s", async (mode, environment) => {
      const output = { id: "cron_output:j#1:exec:0", source: "cron_output", started_at: 1759999900, ended_at: 1759999900 };
      history = () => ({ limit: 30, runs: [
        { ...session, execution_outcome: { status: "failed", delivery_outcome: "suppressed" } },
        { ...output, title: "CANCELLED · 用户停止", preview: null },
        { ...output, id: "cron_output:j#1:latest", title: "FAILED · [blocked_config] missing key",
          preview: "# Cron Job: test **Status:** BLOCKED (configuration)" },
        { ...output, id: "cron_output:j#1:exec:2", title: "MISSED · 已离线", preview: "已离线" },
        { ...session, id: "local-2", title: "第二次", execution_outcome: { status: "completed", delivery_outcome: "failed" } },
      ] });
      setup(mode);
      await openJob();
      await waitFor(() => expect(paths()).toContain(runsPath));
      expect(drawer().getByText("运行环境").nextElementSibling?.textContent).toContain(environment);
      expect(drawer().getByText("档案").nextElementSibling?.textContent).toBe("work");
      expect(drawer().getByText("发送目标").nextElementSibling?.textContent).toContain("仅保存在本地");
      await switchToRunsTab();
      const panel = within(drawer().getByLabelText("运行历史记录"));
      await panel.findByText(/服务端摘要/);
      expect(panel.getByRole("button", { name: /失败.*巡检摘要/ })).toBeTruthy();
      expect(panel.getByText(/服务端预览/)).toBeTruthy();
      expect(panel.getByRole("button", { name: /被拦截.*missing key/ })).toBeTruthy();
      expect(panel.getByRole("button", { name: /错过.*已离线/ })).toBeTruthy();
      expect(panel.getByRole("button", { name: /投递失败.*第二次/ })).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: /已取消.*用户停止/ }));
      expect(panel.getByText("用户停止")).toBeTruthy();
      expect(panel.queryByText(/KB|查看完整记录|读取输出失败/)).toBeNull();
      expect(diskRequests()).toEqual([]);
    },
  );

  it.each([["managed", 404], ["local", 405]] as const)("B04 %s falls back to disk list and detail only on %i", async (mode, code) => {
    history = () => { throw new Error("HTTP " + code + ": Not Found"); };
    setup(mode);
    await openJob();
    await switchToRunsTab();
    await drawer().findByText("旧核原始输出");
    expect(paths().filter(path => path.includes("/runs?") || path.startsWith(diskPath))).toEqual([
      runsPath, diskPath + "?limit=30", diskPath + "/" + file.filename,
    ]);
  });

  it.each([
    ["webapp", "HTTP 404: Not Found"], ["remote", "HTTP 405: Method Not Allowed"],
    ["web", "HTTP 404: Not Found"], ["managed", "HTTP 403: profile_scope_mismatch"],
    ["local", "HTTP 500: nested HTTP 404"], ["managed", "HTTP 404: Job not found"],
  ] as const)("B04 %s never opens the disk route on %s", async (mode, error) => {
    history = () => { throw new Error(error); };
    setup(mode);
    await openJob();
    await switchToRunsTab();
    expect(diskRequests()).toEqual([]);
    await drawer().findByText(/运行历史加载失败|内核.*不支持.*运行历史/);
    expect(diskRequests()).toEqual([]);
  });

  it("B04 reopens the latest result on a notification link for the same job", async () => {
    history = () => ({ limit: 30, runs: [session, { ...session, id: "other", title: "早前巡检", preview: "早前预览" }] });
    setup();
    await openJob();
    await switchToRunsTab();
    fireEvent.click(await drawer().findByRole("button", { name: /早前巡检/ }));
    expect(drawer().getByText("早前预览")).toBeTruthy();
    fireEvent.click(drawerButton("关闭抽屉"));
    fireEvent.click(screen.getByRole("link", { name: "查看新结果" }));
    await screen.findByRole("dialog");
    expect(drawer().getByRole("tab", { name: /^运行记录/ }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(drawer().queryByText("服务端预览")).toBeTruthy(), { timeout: 1800 });
  });

  it("B04 never sends disk paths over HTTP if the native bridge disappears", async () => {
    history = () => {
      delete window.hermesDesktop;
      throw new Error('HTTP 404: {"detail":"Not Found"}');
    };
    setup("local");
    await openJob();
    await switchToRunsTab();
    await waitFor(() => expect(paths()).toContain(runsPath));
    expect(diskRequests()).toEqual([]);
    await drawer().findByText(/内核.*不支持.*运行历史/);
  });

  it("B04 identifies failures from old output metadata, without scanning prompts", async () => {
    const output = { ...session, source: "cron_output", title: null, id: "cron_output:j#1:one" };
    history = () => ({ limit: 30, runs: [
      { ...output, preview: "# Cron Job: 巡检 (FAILED) **Job ID:** j#1 ## Error Timeout" },
      { ...output, id: "cron_output:j#1:two", preview: "# Cron Job: 正常 ## Prompt **Status:** BLOCKED" },
    ] });
    setup();
    await openJob();
    await switchToRunsTab();
    await drawer().findByText(/服务端摘要/);
    expect(drawer().getByRole("button", { name: /失败.*Timeout/ })).toBeTruthy();
    expect(drawer().queryByRole("button", { name: /被拦截/ })).toBeNull();
  });

  it("B04 cannot fall through to disk after a connection switches mid-request", async () => {
    const pending = deferred();
    history = () => pending.promise;
    setup("managed");
    await openJob();
    await switchToRunsTab();
    await waitFor(() => expect(paths()).toContain(runsPath));
    window.__HERMES_RUNTIME__ = { platform: "tauri", connectionMode: "remote" };
    pending.reject(new Error("HTTP 404: Not Found"));
    await drawer().findByText(/运行历史加载失败|内核.*不支持.*运行历史/);
    expect(diskRequests()).toEqual([]);
  });

  it("A07 preserves the successful snapshot and seen stamps across all-profile failure, then notifies via Core", async () => {
    window.__HERMES_RUNTIME__ = { platform: "tauri", connectionMode: "remote", nativeGateway: true };
    const notify = vi.fn();
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), desktopNotify: notify };
    let down = false;
    job.last_run_at = "2026-12-29T00:00:00Z";
    job.last_status = "ok";
    api.get.mockImplementation(path => {
      if (path === "/api/profiles") return { profiles };
      if (path === runsPath.replace("limit=30", "limit=1")) return { limit: 1, runs: [session] };
      if (down) throw new Error("HTTP 503: unavailable");
      return path.endsWith("=work") ? [job] : [];
    });
    render(<Provider store={store}><QueryClientProvider client={client}><CronResultNotifier /></QueryClientProvider></Provider>);
    const key = ["cron-jobs", "default"];
    await waitFor(() => expect(store.get(cronSeenAtom)).toEqual({ "work:j#1": job.last_run_at }));
    const snapshot = client.getQueryData(key);
    down = true;
    await act(() => client.invalidateQueries({ queryKey: key }));
    expect(client.getQueryState(key)?.status).toBe("error");
    expect(client.getQueryData(key)).toBe(snapshot);
    expect(store.get(cronSeenAtom)).toEqual({ "work:j#1": job.last_run_at });
    expect(notify).not.toHaveBeenCalled();
    down = false;
    job = { ...job, last_run_at: "2026-12-29T01:00:00Z" };
    await act(() => client.invalidateQueries({ queryKey: key }));
    await waitFor(() => expect(notify).toHaveBeenCalledOnce());
    expect(paths()).toContain(runsPath.replace("limit=30", "limit=1"));
    expect(diskRequests()).toEqual([]);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ cronJob: "work:j#1", body: "服务端预览" }));
  });
});

describe("Cron delivery targets", () => {
  const select = () => drawer().getByRole("combobox", { name: "发送目标" }) as HTMLSelectElement;
  const profile = () => drawer().getByRole("combobox", { name: "档案" });
  const values = () => Array.from(select().options, option => option.value);

  it("T2-3 loads real channels per profile, resets selection and posts the new owner's id", async () => {
    const work = deferred();
    targets = name => name === "work" ? work.promise : { targets: [target("local"), target("telegram")] };
    api.post.mockResolvedValue({ ...job, id: "new" });
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "新建任务" }));
    await drawer().findByRole("option", { name: "Telegram" });
    expect(values()).toEqual(["local", "telegram"]);
    fireEvent.change(select(), { target: { value: "telegram" } });
    fireEvent.change(profile(), { target: { value: "work" } });
    expect(values()).not.toContain("telegram");
    expect(select().value).toBe("local");
    work.resolve({ targets: [
      target("local"), target("dingtalk"), target("wecom"), target("qqbot", "Qqbot", false),
      target("feishu"), target("weixin"), target("bot:ops", "Bot Chat (ops)"),
    ] });
    await drawer().findByRole("option", { name: "钉钉" });
    expect(paths().filter(p => p.startsWith(targetsPath))).toEqual([targetsPath + "default", targetsPath + "work"]);
    expect(values()).toEqual(["local", "dingtalk", "wecom", "qqbot", "feishu", "weixin", "bot:ops"]);
    for (const name of [/企业微信|企微/, /QQ.*未设置/, /飞书/, /微信/, /Bot Chat/]) {
      expect(within(select()).getAllByRole("option", { name }).length).toBeGreaterThan(0);
    }
    fireEvent.change(select(), { target: { value: "wecom" } });
    fireEvent.change(drawer().getByLabelText("运行计划"), { target: { value: "every 1h" } });
    fireEvent.change(drawer().getByLabelText("任务内容"), { target: { value: "report" } });
    fireEvent.click(drawerButton("创建任务"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/cron/jobs?profile=work", expect.objectContaining({ deliver: "wecom" })));
  });

  it("T2-3 edits in the owner profile and preserves an existing explicit target outside the list", async () => {
    job.deliver = "feishu:oc_custom";
    targets = () => ({ targets: [target("local"), target("qqbot")] });
    api.put.mockResolvedValue(job);
    setup();
    await openJob();
    fireEvent.click(drawerButton("编辑"));
    await drawer().findByRole("option", { name: /QQ/ });
    expect(paths().filter(p => p.startsWith(targetsPath))).toEqual([targetsPath + "work"]);
    expect(profile().hasAttribute("disabled")).toBe(true);
    expect(select().value).toBe(job.deliver);
    fireEvent.click(drawerButton("保存修改"));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/api/cron/jobs/j%231?profile=work", {
      updates: expect.objectContaining({ deliver: "feishu:oc_custom" }),
    }));
  });

  it.each([404, 405])("T2-3 provides the old static choices for a missing endpoint (%i)", async code => {
    targets = () => { throw new Error("HTTP " + code + ": Not Found"); };
    setup();
    await openJob();
    fireEvent.click(drawerButton("编辑"));
    expect(paths()).toContain(targetsPath + "work");
    await waitFor(() => expect(values()).toEqual(["local", "feishu", "weixin", "email"]));
  });

  it.each(["HTTP 503: unavailable", "HTTP 404: Profile 'work' does not exist."])(
    "T2-3 exposes real delivery lookup errors without guessing channels (%s)", async message => {
      targets = () => { throw new Error(message); };
      setup();
      await openJob();
      fireEvent.click(drawerButton("编辑"));
      await drawer().findByText(/加载发送目标失败/);
      expect(values()).toEqual(["local"]);
    },
  );
});

describe("H249 schedule builder, catch_up policy, and missed ×N history", () => {
  it("opens an existing weekly job in visual mode, tracks catch_up/timezone dirty state, and saves tri-state null reset", async () => {
    job = {
      ...job,
      schedule: "0 9 * * 1-5",
      timezone: "Asia/Shanghai",
      catch_up: true,
    };
    api.put.mockResolvedValue({ ...job, timezone: null, catch_up: null });
    setup();
    await openJob();
    expect(drawer().getByText("离线错过时补跑一次")).toBeTruthy();
    expect(drawer().getByText("Asia/Shanghai (GMT+8)")).toBeTruthy();

    fireEvent.click(drawerButton("编辑"));
    await screen.findByRole("dialog", { name: "编辑定时任务" });
    expect(within(drawer().getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "每周" }).getAttribute("aria-checked")).toBe("true");
    expect((drawer().getByLabelText("错过执行策略") as HTMLSelectElement).value).toBe("true");
    expect((drawer().getByLabelText("任务时区") as HTMLSelectElement).value).toBe("Asia/Shanghai");

    // Changing only catch_up triggers the unsaved dirty-state guard on close.
    fireEvent.change(drawer().getByLabelText("错过执行策略"), { target: { value: "default" } });
    fireEvent.click(drawerButton("关闭抽屉"));
    const discard = await screen.findByRole("dialog", { name: "放弃未保存的修改" });
    fireEvent.click(within(discard).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "放弃未保存的修改" })).toBeNull());

    // Clearing timezone back to default also submits explicit null.
    fireEvent.change(drawer().getByLabelText("任务时区"), { target: { value: "" } });
    fireEvent.click(drawerButton("保存修改"));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/api/cron/jobs/j%231?profile=work", {
      updates: expect.objectContaining({ timezone: null, catch_up: null }),
    }));
  });

  it("sends catch_up=false and timezone on create and renders missed ×N ledger rows calmly", async () => {
    api.post.mockResolvedValue({
      ...job,
      id: "new-h249",
      profile: "default",
      timezone: "Asia/Tokyo",
      catch_up: false,
    });
    history = () => ({
      limit: 30,
      runs: [
        {
          id: "cron_output:j#1:exec:0",
          source: "cron_output",
          title: "MISSED · missed ×3 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00)",
          preview: "missed ×3 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00)",
          started_at: 1767050000,
          ended_at: 1767050000,
          is_active: false,
        },
      ],
    });
    setup();
    await openJob();
    await switchToRunsTab();
    const historyPanel = within(drawer().getByLabelText("运行历史记录"));
    await historyPanel.findByText("错过 ×3");
    expect(historyPanel.getByText("已跳过")).toBeTruthy();
    expect(historyPanel.getByText("调度漏跑记录")).toBeTruthy();
    fireEvent.click(drawerButton("关闭抽屉"));

    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    await screen.findByRole("dialog", { name: "新建定时任务" });
    fireEvent.click(within(drawer().getByRole("radiogroup", { name: "运行频率" })).getByRole("radio", { name: "每天" }));
    fireEvent.change(drawer().getByLabelText("任务时区"), { target: { value: "Asia/Tokyo" } });
    fireEvent.change(drawer().getByLabelText("错过执行策略"), { target: { value: "false" } });
    fireEvent.change(drawer().getByLabelText("任务内容"), { target: { value: "每日汇报" } });
    fireEvent.click(drawerButton("创建任务"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/cron/jobs?profile=default", expect.objectContaining({
      schedule: "0 9 * * *",
      timezone: "Asia/Tokyo",
      catch_up: false,
    })));
  });

  it("resets dirty state to false when reverting catch_up, timezone, and schedule back to original values", async () => {
    job = {
      ...job,
      schedule: "0 9 * * *",
      timezone: "Asia/Shanghai",
      catch_up: true,
    };
    setup();
    await openJob();
    fireEvent.click(drawerButton("编辑"));
    await screen.findByRole("dialog", { name: "编辑定时任务" });

    fireEvent.change(drawer().getByLabelText("错过执行策略"), { target: { value: "false" } });
    fireEvent.change(drawer().getByLabelText("任务时区"), { target: { value: "Asia/Tokyo" } });
    fireEvent.change(drawer().getByLabelText("执行时间"), { target: { value: "10:30" } });

    // Revert every field back to its initial value.
    fireEvent.change(drawer().getByLabelText("错过执行策略"), { target: { value: "true" } });
    fireEvent.change(drawer().getByLabelText("任务时区"), { target: { value: "Asia/Shanghai" } });
    fireEvent.change(drawer().getByLabelText("执行时间"), { target: { value: "09:00" } });

    fireEvent.click(drawerButton("关闭抽屉"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改" })).toBeNull();
  });

  it("omits schedule from PUT when editing only name/prompt of a complex cron job", async () => {
    job = {
      ...job,
      schedule: { kind: "cron", expr: "0 9-17/2 * 1,6 *", display: "0 9-17/2 * 1,6 *" },
      schedule_display: "0 9-17/2 * 1,6 *",
    };
    api.put.mockResolvedValue({ ...job, name: "已改名" });
    setup();
    await openJob();
    fireEvent.click(drawerButton("编辑"));
    await screen.findByRole("dialog", { name: "编辑定时任务" });
    expect(within(drawer().getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "自定义 Cron" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.change(drawer().getByLabelText("名称（可选）"), { target: { value: "已改名" } });
    fireEvent.click(drawerButton("保存修改"));
    await waitFor(() => expect(api.put).toHaveBeenCalledOnce());
    const [, body] = api.put.mock.calls[0] as [string, { updates: Record<string, unknown> }];
    expect(body.updates.name).toBe("已改名");
    expect("schedule" in body.updates).toBe(false);
  });

  it("round-trips Core real once (run_at + schedule_display) cleanly without dropping offset", async () => {
    job = {
      ...job,
      schedule: { kind: "once", run_at: "2026-12-30T11:00:00+09:00", display: "once at 2026-12-30 11:00" },
      schedule_display: "once at 2026-12-30 11:00",
      timezone: "Asia/Tokyo",
    };
    api.put.mockResolvedValue(job);
    setup();
    await openJob();
    fireEvent.click(drawerButton("编辑"));
    await screen.findByRole("dialog", { name: "编辑定时任务" });
    expect(within(drawer().getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "单次执行" }).getAttribute("aria-checked")).toBe("true");
    expect(drawer().queryByRole("alert")).toBeNull();
    expect(drawer().getByText("2026-12-30T11:00:00+09:00")).toBeTruthy();

    // Switching timezone and switching back keeps dirty === false (closes with no discard dialog).
    fireEvent.change(drawer().getByLabelText("任务时区"), { target: { value: "Asia/Shanghai" } });
    fireEvent.change(drawer().getByLabelText("任务时区"), { target: { value: "Asia/Tokyo" } });
    fireEvent.click(drawerButton("关闭抽屉"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("round-trips Core natural-phrase cron (expr + schedule_display) cleanly without rewriting schedule", async () => {
    job = {
      ...job,
      schedule: { kind: "cron", expr: "0 9 * * 1" },
      schedule_display: "every monday 9am",
      timezone: null,
    };
    api.put.mockResolvedValue({ ...job, prompt: "更新提示词" });
    setup();
    await openJob();
    fireEvent.click(drawerButton("编辑"));
    await screen.findByRole("dialog", { name: "编辑定时任务" });
    expect(within(drawer().getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "每周" }).getAttribute("aria-checked")).toBe("true");
    expect(drawer().queryByRole("alert")).toBeNull();
    expect(drawer().getByText("0 9 * * 1")).toBeTruthy();
    fireEvent.change(drawer().getByLabelText("任务内容"), { target: { value: "更新提示词" } });
    fireEvent.click(drawerButton("保存修改"));
    await waitFor(() => expect(api.put).toHaveBeenCalledOnce());
    const [, body] = api.put.mock.calls[0] as [string, { updates: Record<string, unknown> }];
    expect("schedule" in body.updates).toBe(false);
  });
});
