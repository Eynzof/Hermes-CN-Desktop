import type {
  BoardMeta,
  KanbanAgentProject,
  KanbanProfile,
  KanbanTaskDetail,
  KanbanTaskFull,
  OrchestrationSettings,
  WorkerLog,
} from "@/lib/kanban/types";
import { DEMO_WORKSPACE_ROOT } from "./media";

export interface DemoKanbanState {
  currentBoard: string;
  boards: BoardMeta[];
  tasksByBoard: Record<string, KanbanTaskDetail[]>;
  logsByTaskId: Record<string, WorkerLog>;
  orchestration: OrchestrationSettings;
  profiles: KanbanProfile[];
  projects: KanbanAgentProject[];
  latestEventId: number;
}

export const DEMO_KANBAN_COLUMNS = ["triage", "ready", "running", "blocked", "review", "done"] as const;

export function createDemoKanban(nowSec: number): DemoKanbanState {
  const ago = (mins: number) => nowSec - mins * 60;

  const makeDetail = (
    task: KanbanTaskFull,
    comments: KanbanTaskDetail["comments"] = [],
    runs: KanbanTaskDetail["runs"] = [],
  ): KanbanTaskDetail => ({
    task,
    comments,
    events: [
      {
        id: 100 + Math.floor(Math.random() * 10),
        kind: "task.created",
        payload: { title: task.title, status: task.status },
        created_at: task.created_at ?? ago(180),
      },
    ],
    attachments: [],
    links: { parents: [], children: [] },
    link_tasks: [],
    runs,
  });

  const tasks: KanbanTaskDetail[] = [
    makeDetail(
      {
        id: "demo-k-triage-1",
        title: "整理下周社区用户反馈 Top 5 与工单分类",
        body: "从飞书反馈群与 GitHub Issues 汇总本周最高频的 5 条体验诉求，按研发/文档归类。",
        status: "triage",
        assignee: "office-ops",
        priority: 2,
        tenant: "日常运营",
        created_at: ago(240),
        latest_summary: "待分诊确认优先级",
        comment_count: 1,
      },
      [
        {
          id: "c-t1",
          author: "office-ops",
          body: "已初步收集 14 条反馈，排名前两项分别是「免配置先逛逛」和「脱敏导出对话」。",
          created_at: ago(200),
        },
      ],
    ),
    makeDetail({
      id: "demo-k-ready-1",
      title: "补齐 Windows 下 Ctrl+Shift+E 快捷键冲突单测",
      body: "核查 Windows WebView2 环境下 Ctrl+Shift+E 是否与输入法热键冲突并补充 Vitest 用例。",
      status: "ready",
      assignee: "desktop-dev",
      priority: 1,
      tenant: "桌面端研发",
      created_at: ago(190),
      latest_summary: "已就绪，等待空闲 Worker 认领",
      workspace_kind: "dir",
      workspace_path: DEMO_WORKSPACE_ROOT,
      comment_count: 0,
    }),
    makeDetail({
      id: "demo-k-ready-2",
      title: "排版公众号 v1.0.10 发版图文并核对链接",
      body: "使用已定稿的三版本文案和 16:9 封面配图，完成公众号草稿箱排版与下载链接核验。",
      status: "ready",
      assignee: "office-ops",
      priority: 2,
      tenant: "日常运营",
      created_at: ago(150),
      latest_summary: "文案与封面图已齐备，待排版",
      comment_count: 0,
    }),
    makeDetail(
      {
        id: "demo-k-running-1",
        title: "生成活动宣传封面图与多端适配裁切版本",
        body: "根据高对比暗色版式规范生成 16:9 公众号首图与 4:3 社群通知配图，校验安全留白。",
        status: "running",
        assignee: "visual-advisor",
        priority: 1,
        tenant: "视觉配图",
        created_at: ago(85),
        started_at: ago(12),
        current_run_started_at: ago(12),
        worker_pid: 41092,
        last_heartbeat_at: nowSec - 15,
        latest_summary: "正在校核 4:3 裁切安全区与暗色文字对比度",
        comment_count: 1,
      },
      [
        {
          id: "c-r1",
          author: "visual-advisor",
          body: "16:9 主图已生成并通过对比度检查（14.2:1），正在输出 4:3 社群卡片裁切版。",
          created_at: ago(6),
        },
      ],
      [
        {
          id: "run-vis-1",
          profile: "visual-advisor",
          status: "running",
          summary: "正在校核封面裁切尺寸",
          started_at: ago(12),
          ended_at: null,
          worker_pid: 41092,
        },
      ],
    ),
    makeDetail(
      {
        id: "demo-k-blocked-1",
        title: "确认周五版本灰度推送时间窗口（15:00 vs 18:00）",
        body: "研发与运营建议选周五 15:00 留足 2 小时值守观察期，等待最终拍板后排期。",
        status: "blocked",
        assignee: "office-ops",
        priority: 1,
        tenant: "发版协同",
        created_at: ago(130),
        block_kind: "needs_input",
        block_recurrences: 0,
        latest_summary: "需要人工确认最终灰度时间窗口",
        comment_count: 1,
        warnings: { count: 1, highest_severity: "warning" },
        diagnostics: [
          {
            kind: "needs_input",
            severity: "warning",
            title: "等待确认灰度时间窗口",
            detail: "研发与文案均建议周五 15:00 发布；可直接拖动到「就绪」或留言确认。",
            actions: [],
            count: 1,
            last_seen_at: ago(25),
            data: {},
          },
        ],
      },
      [
        {
          id: "c-b1",
          author: "desktop-dev",
          body: "建议定周五 15:00，方便发版后 2 小时内盯住镜像校验和社区群反馈。",
          created_at: ago(28),
        },
      ],
    ),
    makeDetail(
      {
        id: "demo-k-review-1",
        title: "桌面端新增 ⌘⇧E 对话导出快捷键与路径脱敏开关",
        body: "关联对话 demo-dev-feature：已完成快捷键注册、绝对路径脱敏及交互式 HTML 预览。",
        status: "review",
        assignee: "desktop-dev",
        priority: 1,
        tenant: "桌面端研发",
        created_at: ago(120),
        latest_summary: "12 条单测全部通过，待人工审查 Diff",
        result: "已修改 session-export.ts 与 export-shortcut.ts，产物 desktop-export-preview v2 已发布。",
        workspace_kind: "dir",
        workspace_path: DEMO_WORKSPACE_ROOT,
        branch_name: "feat/shortcut-export-redact",
        comment_count: 1,
      },
      [
        {
          id: "c-rv1",
          author: "desktop-dev",
          body: "已发布交互预览 v2 与 Unified Diff，可在对话 `demo-dev-feature` 右侧直接验收。",
          created_at: ago(24),
        },
      ],
      [
        {
          id: "run-dev-1",
          profile: "desktop-dev",
          status: "completed",
          outcome: "success",
          summary: "12/12 Vitest 单测通过，产物已更新到 v2",
          started_at: ago(32),
          ended_at: ago(25),
        },
      ],
    ),
    makeDetail(
      {
        id: "demo-k-review-2",
        title: "周一例会纪要汇总与本周运营数据周报看板",
        body: "关联对话 demo-office-meeting：已输出交互式周报 HTML 看板与 5 页例会幻灯片。",
        status: "review",
        assignee: "office-ops",
        priority: 2,
        tenant: "日常运营",
        created_at: ago(165),
        latest_summary: "周报看板与幻灯片已出稿，待审校",
        result: "已发布 weekly-ops-dashboard 与 ops-meeting-minutes 两件产物。",
        comment_count: 0,
      },
      [],
      [
        {
          id: "run-meet-1",
          profile: "office-ops",
          status: "completed",
          outcome: "success",
          summary: "已拆解 4 条行动项并生成周报看板",
          started_at: ago(162),
          ended_at: ago(155),
        },
      ],
    ),
    makeDetail(
      {
        id: "demo-k-done-1",
        title: "v1.0.10 发版宣发文案三版本润色（公众号/朋友圈/FAQ）",
        body: "关联对话 demo-office-copy：严格按平实克制风格定稿并明确能力边界。",
        status: "done",
        assignee: "office-ops",
        priority: 2,
        tenant: "日常运营",
        created_at: ago(260),
        completed_at: ago(95),
        latest_summary: "三版本文案已入库，可直接复制",
        result: "已发布 release-copy-pack 产物。",
        comment_count: 1,
      },
      [
        {
          id: "c-d1",
          author: "office-ops",
          body: "已核对全篇语气，无营销号词汇，FAQ 中诚实说明当前暂不支持视频生成。",
          created_at: ago(94),
        },
      ],
    ),
  ];

  const logsByTaskId: Record<string, WorkerLog> = {
    "demo-k-running-1": {
      exists: true,
      size_bytes: 412,
      truncated: false,
      content: [
        "[09:42:11] [visual-advisor] 读取品牌版式规范 brand-visual-spec.svg",
        "[09:42:14] [visual-advisor] 校验 16:9 封面图对比度：14.2:1 (AAA 通过)",
        "[09:42:19] [visual-advisor] 生成 4:3 社群通知卡片裁切预览（演示沙箱模拟运行）",
      ].join("\n"),
    },
    "demo-k-review-1": {
      exists: true,
      size_bytes: 388,
      truncated: false,
      content: [
        "[09:18:04] [desktop-dev] pnpm --filter @hermes/web test session-export.test.ts",
        "[09:18:06] ✓ web/src/lib/session-export.test.ts (12 tests) 1.3s",
        "[09:18:09] [desktop-dev] 已发布产物 desktop-export-preview@v2 与 shortcut-export-diff@v1",
      ].join("\n"),
    },
  };

  return {
    currentBoard: "weekly-ops-release",
    boards: [
      {
        slug: "weekly-ops-release",
        name: "本周日常事务与版本发布",
        description: "研发迭代、办公周报与发版宣发协同看板（演示沙箱）",
        is_current: true,
        total: tasks.length,
        default_workdir: DEMO_WORKSPACE_ROOT,
        default_workspace_kind: "dir",
        project_id: "proj-hermes-desktop",
        project_name: "Hermes 中文社区桌面版",
        project_profile: "default",
      },
    ],
    tasksByBoard: {
      "weekly-ops-release": tasks,
    },
    logsByTaskId,
    orchestration: {
      orchestrator_profile: "office-ops",
      default_assignee: "desktop-dev",
      auto_decompose: true,
      resolved_orchestrator_profile: "office-ops",
      resolved_default_assignee: "desktop-dev",
    },
    profiles: [
      {
        name: "default",
        is_default: true,
        description: "Hermes 主助手",
        description_auto: false,
      },
      {
        name: "desktop-dev",
        is_default: false,
        description: "桌面端研发搭档",
        description_auto: false,
      },
      {
        name: "office-ops",
        is_default: false,
        description: "文案与周报专员",
        description_auto: false,
      },
      {
        name: "visual-advisor",
        is_default: false,
        description: "视觉配图顾问",
        description_auto: false,
      },
    ],
    projects: [
      {
        id: "proj-hermes-desktop",
        name: "Hermes 中文社区桌面版",
        profile: "default",
      },
      {
        id: "proj-daily-ops",
        name: "日常办公与宣发协同",
        profile: "office-ops",
      },
    ],
    latestEventId: 240,
  };
}
