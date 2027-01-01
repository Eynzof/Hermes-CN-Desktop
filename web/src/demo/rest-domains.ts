import type { CronCoreRun } from "@hermes/protocol";
import type { DemoKanbanEventBus } from "./kanban-events";
import type { DemoStore } from "./store";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function handleKanbanRoute(
  store: DemoStore,
  kanbanBus: DemoKanbanEventBus,
  subpath: string,
  method: string,
  url: URL,
  body: Record<string, unknown>,
): unknown {
  const boardSlug = url.searchParams.get("board") || store.kanban.currentBoard;

  if (subpath === "/boards" && method === "GET") {
    return { boards: clone(store.kanban.boards), current: store.kanban.currentBoard };
  }
  if (subpath === "/board" && method === "GET") {
    return store.getKanbanBoard(boardSlug);
  }
  if (subpath === "/orchestration") {
    if (method === "PUT" || method === "PATCH") {
      store.kanban.orchestration = { ...store.kanban.orchestration, ...(body as Record<string, never>) };
    }
    return clone(store.kanban.orchestration);
  }
  if (subpath === "/profiles" && method === "GET") {
    return { profiles: clone(store.kanban.profiles) };
  }
  if (subpath === "/projects" && method === "GET") {
    return { projects: clone(store.kanban.projects) };
  }

  if (subpath === "/tasks" && method === "POST") {
    const id = store.nextId("demo-k");
    const nowSec = Math.floor(Date.now() / 1000);
    const task = {
      id,
      title: String(body.title || "新建演示任务"),
      body: typeof body.body === "string" ? body.body : "",
      status: typeof body.status === "string" ? body.status : "ready",
      assignee: typeof body.assignee === "string" ? body.assignee : "office-ops",
      priority: typeof body.priority === "number" ? body.priority : 2,
      tenant: typeof body.tenant === "string" ? body.tenant : "日常办公",
      created_at: nowSec,
      latest_summary: "演示模式新建任务",
      comment_count: 0,
    };
    const list = (store.kanban.tasksByBoard[boardSlug] ??= []);
    list.unshift({
      task,
      comments: [],
      events: [{ id: ++store.kanban.latestEventId, kind: "task.created", payload: { title: task.title }, created_at: nowSec }],
      attachments: [],
      links: { parents: [], children: [] },
      link_tasks: [],
      runs: [],
    });
    const meta = store.kanban.boards.find((b) => b.slug === boardSlug);
    if (meta) meta.total = list.length;
    kanbanBus.emit(boardSlug, store.kanban.latestEventId, [
      { id: store.kanban.latestEventId, kind: "task.created", task_id: id },
    ]);
    return { task: clone(task) };
  }

  const taskMatch = subpath.match(/^\/tasks\/([^/]+)(?:\/(.*))?$/);
  if (taskMatch) {
    const taskId = decodeURIComponent(taskMatch[1]!);
    const action = taskMatch[2] ?? "";
    const found = store.findKanbanTask(taskId, boardSlug);
    if (!found) throw new Error(`HTTP 404: task ${taskId} not found`);

    if (!action && method === "GET") return clone(found.detail);
    if (!action && (method === "PATCH" || method === "PUT")) {
      if (typeof body.title === "string") found.detail.task.title = body.title;
      if (typeof body.body === "string") found.detail.task.body = body.body;
      if (typeof body.status === "string") found.detail.task.status = body.status;
      if ("assignee" in body) found.detail.task.assignee = (body.assignee as string | null) ?? null;
      if (typeof body.priority === "number") found.detail.task.priority = body.priority;
      store.kanban.latestEventId += 1;
      kanbanBus.emit(found.board, store.kanban.latestEventId, [
        { id: store.kanban.latestEventId, kind: "task.updated", task_id: taskId },
      ]);
      return { task: clone(found.detail.task) };
    }
    if (action === "move" && method === "POST") {
      const nextStatus =
        typeof body.status === "string"
          ? body.status
          : typeof body.column === "string"
            ? body.column
            : found.detail.task.status;
      found.detail.task.status = nextStatus;
      store.kanban.latestEventId += 1;
      kanbanBus.emit(found.board, store.kanban.latestEventId, [
        { id: store.kanban.latestEventId, kind: "task.moved", task_id: taskId },
      ]);
      return { ok: true, task: clone(found.detail.task) };
    }
    if (action === "comments" && method === "POST") {
      const comment = {
        id: store.nextId("demo-c"),
        author: "你（演示模式）",
        body: String(body.body || body.text || ""),
        created_at: Math.floor(Date.now() / 1000),
      };
      found.detail.comments.push(comment);
      found.detail.task.comment_count = found.detail.comments.length;
      store.kanban.latestEventId += 1;
      kanbanBus.emit(found.board, store.kanban.latestEventId, [
        { id: store.kanban.latestEventId, kind: "comment.created", task_id: taskId },
      ]);
      return { comment: clone(comment) };
    }
    if (action === "log" && method === "GET") return clone(store.getKanbanLog(taskId));
    if (!action && method === "DELETE") {
      const list = store.kanban.tasksByBoard[found.board] ?? [];
      store.kanban.tasksByBoard[found.board] = list.filter((item) => item.task.id !== taskId);
      store.kanban.latestEventId += 1;
      kanbanBus.emit(found.board, store.kanban.latestEventId, [
        { id: store.kanban.latestEventId, kind: "task.deleted", task_id: taskId },
      ]);
      return { ok: true };
    }
    return { ok: true, task: clone(found.detail.task) };
  }

  return { ok: true };
}

export function handleArtifactRoute(
  store: DemoStore,
  pathname: string,
  method: string,
  url: URL,
  body: Record<string, unknown>,
): unknown {
  if (pathname === "/api/artifacts" && method === "GET") {
    return store.listArtifacts({
      q: url.searchParams.get("q") ?? undefined,
      kind: url.searchParams.get("kind") ?? undefined,
      project: url.searchParams.get("project") ?? undefined,
      session_id: url.searchParams.get("session_id") ?? undefined,
    });
  }
  if (pathname === "/api/artifacts/reindex" && method === "POST") {
    return { scanned_sessions: store.sessions.size, indexed_artifacts: store.artifacts.size, duration_ms: 12 };
  }
  const versionedContentMatch = pathname.match(/^\/api\/artifacts\/([^/]+)\/versions\/(\d+)\/content$/);
  if (versionedContentMatch && method === "GET") {
    const slug = decodeURIComponent(versionedContentMatch[1]!);
    const version = Number(versionedContentMatch[2]);
    const filePath = url.searchParams.get("path") ?? undefined;
    const content = store.getArtifactContent(slug, Number.isFinite(version) ? version : undefined, filePath);
    if (!content) throw new Error(`HTTP 404: artifact ${slug} v${version} not found`);
    return content;
  }
  const contentMatch = pathname.match(/^\/api\/artifacts\/([^/]+)\/content$/);
  if (contentMatch && method === "GET") {
    const slug = decodeURIComponent(contentMatch[1]!);
    const vRaw = url.searchParams.get("version");
    const version = vRaw ? Number(vRaw) : undefined;
    const filePath = url.searchParams.get("path") ?? undefined;
    const content = store.getArtifactContent(slug, Number.isFinite(version) ? version : undefined, filePath);
    if (!content) throw new Error(`HTTP 404: artifact ${slug} not found`);
    return content;
  }
  const editMatch = pathname.match(/^\/api\/artifacts\/([^/]+)\/edit$/);
  if (editMatch && method === "PATCH") {
    const slug = decodeURIComponent(editMatch[1]!);
    const record = store.artifacts.get(slug);
    if (!record) throw new Error(`HTTP 404: artifact ${slug} not found`);
    const targetPath = typeof body.path === "string" && body.path ? body.path : record.detail.entry_file;
    const prevFiles = record.filesByVersion[record.detail.current_version] ?? [];
    const nextVersion = record.detail.current_version + 1;
    const updatedFiles = prevFiles.map((file) => {
      if (file.path !== targetPath) return { ...file };
      if (typeof body.content === "string") return { ...file, content: body.content };
      return { ...file };
    });
    record.filesByVersion[nextVersion] = updatedFiles;
    record.detail.current_version = nextVersion;
    record.detail.version_count = nextVersion;
    record.detail.updated_at = new Date().toISOString();
    const totalBytes = updatedFiles.reduce((acc, f) => acc + f.content.length, 0);
    record.detail.versions.push({
      version: nextVersion,
      label: typeof body.change_note === "string" ? body.change_note : "演示模式内存编辑",
      entry_file: record.detail.entry_file,
      file_count: updatedFiles.length,
      size_bytes: totalBytes,
      sha256: `demo-v${nextVersion}-${totalBytes}`,
      created_at: record.detail.updated_at,
    });
    return clone(record.detail);
  }
  const versionsMatch = pathname.match(/^\/api\/artifacts\/([^/]+)\/versions$/);
  if (versionsMatch && method === "GET") {
    const slug = decodeURIComponent(versionsMatch[1]!);
    const detail = store.getArtifactDetail(slug);
    if (!detail) throw new Error(`HTTP 404: artifact ${slug} not found`);
    return { slug: detail.slug, current_version: detail.current_version, versions: detail.versions };
  }
  const detailMatch = pathname.match(/^\/api\/artifacts\/([^/]+)$/);
  if (detailMatch) {
    const slug = decodeURIComponent(detailMatch[1]!);
    if (method === "GET") {
      const detail = store.getArtifactDetail(slug);
      if (!detail) throw new Error(`HTTP 404: artifact ${slug} not found`);
      return detail;
    }
    if (method === "PATCH") {
      const record = store.artifacts.get(slug);
      if (!record) throw new Error(`HTTP 404: artifact ${slug} not found`);
      if (typeof body.title === "string" && body.title.trim()) record.detail.title = body.title.trim();
      if (typeof body.summary === "string") record.detail.summary = body.summary;
      if ("project" in body) record.detail.project = (body.project as string | null) ?? null;
      return clone(record.detail);
    }
    if (method === "DELETE") {
      store.artifacts.delete(slug);
      return { deleted: true, slug };
    }
  }
  return { ok: true };
}

export function handleCronRoute(
  store: DemoStore,
  pathname: string,
  method: string,
  url: URL,
  body: Record<string, unknown>,
): unknown {
  if (pathname === "/api/cron/delivery-targets" && method === "GET") {
    return {
      targets: [
        { id: "local", name: "仅本地记录", home_target_set: true },
        { id: "feishu", name: "飞书（产品与运营日常群）", home_target_set: true, home_env_var: "FEISHU_HOME_CHANNEL" },
        { id: "weixin", name: "微信（文件传输工作台）", home_target_set: true, home_env_var: "WEIXIN_HOME_CHANNEL" },
        { id: "telegram", name: "Telegram（产品研发通知）", home_target_set: true, home_env_var: "TELEGRAM_HOME_CHANNEL" },
      ],
    };
  }
  if (pathname === "/api/cron/jobs" && method === "GET") {
    const profile = url.searchParams.get("profile");
    const list =
      !profile || profile === "all"
        ? store.cronJobs
        : store.cronJobs.filter((job) => (job.profile || "default") === profile);
    return clone(list);
  }
  if (pathname === "/api/cron/jobs" && method === "POST") {
    const profile = url.searchParams.get("profile") || "default";
    const id = store.nextId("cron-demo");
    const job = {
      id,
      name: String(body.name || "新建演示定时任务"),
      schedule: String(body.schedule || "0 9 * * *"),
      schedule_display: String(body.schedule || "每天 09:00"),
      prompt: String(body.prompt || ""),
      deliver: String(body.deliver || "local"),
      enabled: true,
      state: "active",
      profile,
      is_default_profile: profile === "default",
      last_status: null,
      next_run: Math.floor(Date.now() / 1000) + 3600,
      next_run_at: new Date(Date.now() + 3600_000).toISOString(),
    };
    store.cronJobs.unshift(job);
    store.cronRunsByJobId[id] = [];
    return clone(job);
  }
  const jobActionMatch = pathname.match(/^\/api\/cron\/jobs\/([^/]+)\/(pause|resume|trigger|cancel|runs)$/);
  if (jobActionMatch) {
    const jobId = decodeURIComponent(jobActionMatch[1]!);
    const action = jobActionMatch[2]!;
    const job = store.cronJobs.find((item) => item.id === jobId);
    if (!job) throw new Error(`HTTP 404: job ${jobId} not found`);

    if (action === "runs" && method === "GET") {
      return { runs: clone(store.cronRunsByJobId[jobId] ?? []), limit: 30 };
    }
    if (action === "pause") {
      job.enabled = false;
      job.state = "paused";
      job.paused_at = new Date().toISOString();
      return clone(job);
    }
    if (action === "resume") {
      job.enabled = true;
      job.state = "active";
      job.paused_at = null;
      return clone(job);
    }
    if (action === "trigger") {
      const nowSec = Math.floor(Date.now() / 1000);
      const execId = store.nextId("exec-demo");
      job.enabled = true;
      job.state = "active";
      job.last_run = nowSec;
      job.last_run_at = new Date().toISOString();
      job.last_status = "completed";
      job.latest_execution = { id: execId, status: "completed", delivery_outcome: job.deliver === "feishu" ? "delivered" : "local" };
      const run: CronCoreRun = {
        id: store.nextId("run-demo"),
        source: "cron_output",
        started_at: nowSec - 2,
        ended_at: nowSec,
        last_active: nowSec,
        end_reason: "completed",
        is_active: false,
        profile: job.profile ?? "default",
        model: "deepseek-flash",
        title: `${job.name ?? job.id}（演示立即运行）`,
        preview: "演示模式模拟执行完成，已生成最新简报摘要（未真实外发消息）。",
        summary: "演示模式模拟执行完成，已生成最新简报摘要（未真实外发消息）。",
        cron_job_id: jobId,
        cron_execution_id: execId,
        execution_outcome: { status: "completed", delivery_outcome: job.deliver === "feishu" ? "delivered" : "local" },
      };
      (store.cronRunsByJobId[jobId] ??= []).unshift(run);
      return clone(job);
    }
    if (action === "cancel") return { job_id: jobId, cancelled: false, success: true, status: "idle" };
  }
  const jobMatch = pathname.match(/^\/api\/cron\/jobs\/([^/]+)$/);
  if (jobMatch) {
    const jobId = decodeURIComponent(jobMatch[1]!);
    const idx = store.cronJobs.findIndex((item) => item.id === jobId);
    if (idx < 0) throw new Error(`HTTP 404: job ${jobId} not found`);
    if (method === "DELETE") {
      store.cronJobs.splice(idx, 1);
      delete store.cronRunsByJobId[jobId];
      return { ok: true };
    }
    if (method === "PUT") {
      const updates = (body.updates && typeof body.updates === "object" ? body.updates : body) as Record<string, unknown>;
      store.cronJobs[idx] = { ...store.cronJobs[idx]!, ...updates };
      return clone(store.cronJobs[idx]!);
    }
  }
  return { ok: true };
}

export function handleDashboardPluginsRoute(
  pathname: string,
  method: string,
  body: Record<string, unknown>,
): unknown {
  const nowIso = new Date().toISOString();
  if (pathname === "/api/dashboard/plugins/hub") {
    return {
      plugins: [
        {
          name: "wander_wiki",
          title: "个人记忆星图（WanderMemory）",
          version: "1.1.1",
          description: "仅存本机的个人长期记忆星图与规则冲突拍板台，自动沉淀对话事实与演进脉络。",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: true,
          dashboard_manifest: {
            name: "wander_wiki",
            label: "记忆星图",
            description: "个人记忆星图观测与冲突决策",
            icon: "Network",
            version: "1.1.1",
            tab: { path: "/knowledge", position: "main" },
            slots: [],
            has_api: true,
            source: "bundled",
          },
          path: "/demo/.hermes/plugins/wander_wiki",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
          category: "memory",
          catalog_tier: "official",
          capabilities: {
            provides_tools: ["wiki_search", "wiki_read", "wiki_write"],
            provides_hooks: ["session.end.intake"],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
        },
        {
          name: "kanban",
          title: "任务看板",
          version: "1.1.1",
          description: "多列任务看板与实时事件流插件，把会议纪要和发版事项可视化推进。",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: true,
          dashboard_manifest: {
            name: "kanban",
            label: "任务看板",
            description: "多列任务看板与实时事件流",
            icon: "Kanban",
            version: "1.1.1",
            tab: { path: "/kanban", position: "main" },
            slots: [],
            has_api: true,
            source: "bundled",
          },
          path: "/demo/.hermes/plugins/kanban",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
          category: "desktop",
          catalog_tier: "official",
          capabilities: {
            provides_tools: ["kanban_task_create", "kanban_task_move"],
            provides_hooks: [],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
        },
        {
          name: "feishu-bridge",
          title: "飞书消息通道",
          version: "1.1.1",
          description: "通过飞书机器人随时远程派活、接收日报与定时汇报。",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: true,
          dashboard_manifest: {
            name: "feishu-bridge",
            label: "飞书接入",
            description: "飞书消息通道配置",
            icon: "MessageSquare",
            version: "1.1.1",
            tab: { path: "/im/feishu", position: "secondary" },
            slots: [],
            has_api: true,
            source: "bundled",
          },
          path: "/demo/.hermes/plugins/feishu-bridge",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
          category: "platform",
          catalog_tier: "official",
          capabilities: {
            provides_tools: ["feishu_send_message"],
            provides_hooks: ["gateway.im.inbound"],
            provides_middleware: [],
            provides_commands: [],
            requires_env: ["FEISHU_APP_ID"],
          },
        },
        {
          name: "weixin-bridge",
          title: "微信消息通道",
          version: "1.1.1",
          description: "扫码连上微信，合上电脑也能用手机遥控桌面工作台。",
          source: "bundled",
          runtime_status: "enabled",
          has_dashboard_manifest: true,
          dashboard_manifest: {
            name: "weixin-bridge",
            label: "微信接入",
            description: "微信远程遥控通道",
            icon: "Smartphone",
            version: "1.1.1",
            tab: { path: "/im/weixin", position: "secondary" },
            slots: [],
            has_api: true,
            source: "bundled",
          },
          path: "/demo/.hermes/plugins/weixin-bridge",
          can_remove: false,
          can_update_git: false,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
          category: "platform",
          catalog_tier: "official",
          capabilities: {
            provides_tools: ["weixin_send_message"],
            provides_hooks: ["gateway.im.inbound"],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
        },
        {
          name: "weekly-digest",
          title: "周报与纪要助手",
          version: "1.1.1",
          description: "每周自动汇总待办、例会纪要与看板进度，生成周报草稿与 SVG 看板。",
          source: "community",
          runtime_status: "enabled",
          has_dashboard_manifest: false,
          dashboard_manifest: null,
          path: "/demo/.hermes/plugins/weekly-digest",
          can_remove: true,
          can_update_git: true,
          auth_required: false,
          auth_command: "",
          user_hidden: false,
          removed_reason: null,
          category: "automation",
          catalog_tier: "community",
          capabilities: {
            provides_tools: ["weekly_summary_compile"],
            provides_hooks: [],
            provides_middleware: [],
            provides_commands: ["/weekly"],
            requires_env: [],
          },
        },
      ],
      orphan_dashboard_plugins: [],
      providers: {
        memory_provider: "wander_memory_core",
        memory_options: [
          {
            name: "wander_memory_core",
            description: "个人记忆星图（WanderMemory）本地长期记忆引擎",
            available: true,
            configured: true,
          },
          {
            name: "openviking",
            description: "本地结构化外置记忆服务（演示就绪）",
            available: true,
            configured: true,
          },
        ],
        context_engine: "default",
        context_options: [
          { name: "default", description: "内置上下文压缩与检索管线" },
        ],
      },
    };
  }
  if (pathname === "/api/dashboard/plugins/catalog") {
    return {
      entries: [
        {
          name: "wander_wiki",
          title: "个人记忆星图（WanderMemory）",
          description: "本地长期记忆星图观测、演进脉络回溯与规则冲突拍板",
          repo: "Eynzof/Hermes-CN-Core",
          sha: "demo111000000000000000000000000000000000",
          sha_short: "demo1110",
          tier: "official",
          category: "memory",
          maintainer: "Hermes CN Community",
          requires_hermes: ">=1.0.3",
          version: "1.1.1",
          platforms: ["macos", "windows", "linux"],
          capabilities: {
            provides_tools: ["wiki_search", "wiki_read", "wiki_write"],
            provides_hooks: ["session.end.intake"],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
          known_issues: [],
          capability_summary: "个人记忆星图检索与沉淀",
          installed: true,
          installed_sha: "demo111000000000000000000000000000000000",
          update_available: false,
          runtime_status: "enabled",
        },
        {
          name: "kanban",
          title: "任务看板",
          description: "多列任务流转、负责人分配与实时进度追踪",
          repo: "Eynzof/Hermes-CN-Core",
          sha: "demo111000000000000000000000000000000001",
          sha_short: "demo1111",
          tier: "official",
          category: "desktop",
          maintainer: "Hermes CN Community",
          requires_hermes: ">=1.0.3",
          version: "1.1.1",
          platforms: ["macos", "windows", "linux"],
          capabilities: {
            provides_tools: ["kanban_task_create", "kanban_task_move"],
            provides_hooks: [],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
          known_issues: [],
          capability_summary: "2 个看板协作工具",
          installed: true,
          installed_sha: "demo111000000000000000000000000000000001",
          update_available: false,
          runtime_status: "enabled",
        },
        {
          name: "weekly-digest",
          title: "周报与纪要助手",
          description: "将会议纪要与日常任务汇总为周报草稿与可视化看板",
          repo: "hermes-cn-plugins/weekly-digest",
          sha: "demo111000000000000000000000000000000002",
          sha_short: "demo1112",
          tier: "community",
          category: "automation",
          maintainer: "Hermes CN Community",
          requires_hermes: ">=1.0.3",
          version: "1.1.1",
          platforms: ["macos", "windows", "linux"],
          capabilities: {
            provides_tools: ["weekly_summary_compile"],
            provides_hooks: [],
            provides_middleware: [],
            provides_commands: ["/weekly"],
            requires_env: [],
          },
          known_issues: [],
          capability_summary: "周报汇总工具 + /weekly 指令",
          installed: true,
          installed_sha: "demo111000000000000000000000000000000002",
          update_available: false,
          runtime_status: "enabled",
        },
        {
          name: "feishu-bridge",
          title: "飞书消息通道",
          description: "手机端飞书随时派发任务并接收定时汇报",
          repo: "Eynzof/Hermes-CN-Core",
          sha: "demo111000000000000000000000000000000003",
          sha_short: "demo1113",
          tier: "official",
          category: "platform",
          maintainer: "Hermes CN Community",
          requires_hermes: ">=1.0.3",
          version: "1.1.1",
          platforms: ["macos", "windows", "linux"],
          capabilities: {
            provides_tools: ["feishu_send_message"],
            provides_hooks: ["gateway.im.inbound"],
            provides_middleware: [],
            provides_commands: [],
            requires_env: ["FEISHU_APP_ID"],
          },
          known_issues: [],
          capability_summary: "飞书收发消息与定时汇报",
          installed: true,
          installed_sha: "demo111000000000000000000000000000000003",
          update_available: false,
          runtime_status: "enabled",
        },
        {
          name: "weixin-bridge",
          title: "微信消息通道",
          description: "扫码连接微信，出门在外远程遥控桌面工作台",
          repo: "Eynzof/Hermes-CN-Core",
          sha: "demo111000000000000000000000000000000004",
          sha_short: "demo1114",
          tier: "official",
          category: "platform",
          maintainer: "Hermes CN Community",
          requires_hermes: ">=1.0.3",
          version: "1.1.1",
          platforms: ["macos", "windows", "linux"],
          capabilities: {
            provides_tools: ["weixin_send_message"],
            provides_hooks: ["gateway.im.inbound"],
            provides_middleware: [],
            provides_commands: [],
            requires_env: [],
          },
          known_issues: [],
          capability_summary: "微信远程遥控与结果回传",
          installed: true,
          installed_sha: "demo111000000000000000000000000000000004",
          update_available: false,
          runtime_status: "enabled",
        },
      ],
      removed: [],
      generated_at: nowIso,
    };
  }
  if (pathname === "/api/dashboard/plugins/auto-update") {
    const autoApply = method === "PUT" || method === "POST" ? Boolean(body.enabled ?? true) : true;
    return {
      auto_apply: autoApply,
      check_hours: 24,
    };
  }
  if (pathname === "/api/dashboard/plugins/rescan") {
    return { ok: true, count: 5 };
  }
  if (pathname === "/api/dashboard/agent-plugins/update-all") {
    return { results: [], skipped: [], current: 5 };
  }
  if (pathname === "/api/dashboard/agent-plugins/install") {
    return {
      ok: true,
      plugin_name: String(body.catalog_name || body.identifier || "demo-plugin"),
      enabled: true,
      warnings: ["演示模式仅在内存中模拟安装，不写入本地插件目录。"],
    };
  }
  if (pathname.startsWith("/api/dashboard/agent-plugins/")) {
    const parts = pathname.slice("/api/dashboard/agent-plugins/".length).split("/");
    const name = decodeURIComponent(parts[0] ?? "demo-plugin");
    if (method === "DELETE") return { ok: true, name };
    return { ok: true, name, unchanged: false, gateway_reloaded: false };
  }
  return { ok: true };
}
