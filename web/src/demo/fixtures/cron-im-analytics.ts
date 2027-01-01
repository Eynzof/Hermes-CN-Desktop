import type {
  AnalyticsResponse,
  CronCoreRun,
  CronJob,
  MessagingPlatformInfo,
} from "@hermes/protocol";
import type { UiTurnStats } from "@/lib/runtime";

export interface DemoCronImAnalyticsSeed {
  cronJobs: CronJob[];
  cronRunsByJobId: Record<string, CronCoreRun[]>;
  messagingPlatforms: MessagingPlatformInfo[];
  analytics: AnalyticsResponse;
  turnStats: UiTurnStats[];
}

export function createDemoCronImAnalytics(nowMs: number): DemoCronImAnalyticsSeed {
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowMs).toISOString();

  // Cron single-canvas list (3 representative real-world schedules)
  const cronJobs: CronJob[] = [
    {
      id: "cron-morning-brief",
      name: "每日 08:30 行业简报",
      schedule: "30 8 * * 1-5",
      schedule_display: "工作日 08:30",
      prompt: "检索近 24 小时 AI 桌面工具、开源 Agent 与办公效率产品动态，去重整理成 5 条要点并投递到飞书日常群。",
      deliver: "feishu",
      enabled: true,
      state: "active",
      last_run: nowSec - 6 * 3600,
      next_run: nowSec + 18 * 3600,
      last_run_at: new Date(nowMs - 6 * 3600_000).toISOString(),
      next_run_at: new Date(nowMs + 18 * 3600_000).toISOString(),
      last_status: "completed",
      latest_execution: { id: "exec-brief-3", status: "completed", delivery_outcome: "delivered" },
      live_execution: null,
      profile: "default",
      is_default_profile: true,
    },
    {
      id: "cron-weekly-digest",
      name: "每周五 17:00 周报草稿汇总",
      schedule: "0 17 * * 5",
      schedule_display: "每周五 17:00",
      prompt: "汇总本周看板已完成事项、重点产物链接和社区反馈工单，生成一页可读周报草稿并投递飞书。",
      deliver: "feishu",
      enabled: true,
      state: "active",
      last_run: nowSec - 86_400 * 4,
      next_run: nowSec + 86_400 * 3,
      last_run_at: new Date(nowMs - 86_400_000 * 4).toISOString(),
      next_run_at: new Date(nowMs + 86_400_000 * 3).toISOString(),
      last_status: "completed",
      latest_execution: { id: "exec-week-2", status: "completed", delivery_outcome: "delivered" },
      live_execution: null,
      profile: "office-ops",
      is_default_profile: false,
    },
    {
      id: "cron-community-pulse",
      name: "每日 09:00 社区动态整理",
      schedule: "0 9 * * *",
      schedule_display: "每天 09:00",
      prompt: "梳理 GitHub Issues 新增反馈与社区高频提问，按 Bug / 功能建议 / 使用答疑分类写入本地备忘。",
      deliver: "local",
      enabled: true,
      state: "active",
      last_run: nowSec - 5 * 3600,
      next_run: nowSec + 19 * 3600,
      last_run_at: new Date(nowMs - 5 * 3600_000).toISOString(),
      next_run_at: new Date(nowMs + 19 * 3600_000).toISOString(),
      last_status: "completed",
      latest_execution: { id: "exec-pulse-2", status: "completed", delivery_outcome: "local" },
      live_execution: null,
      profile: "default",
      is_default_profile: true,
    },
  ];

  const cronRunsByJobId: Record<string, CronCoreRun[]> = {
    "cron-morning-brief": [
      {
        id: "run-brief-3",
        source: "cron_output",
        started_at: nowSec - 6 * 3600,
        ended_at: nowSec - 6 * 3600 + 38,
        last_active: nowSec - 6 * 3600 + 38,
        end_reason: "completed",
        is_active: false,
        profile: "default",
        model: "deepseek-flash",
        title: "今日行业简报（已投递飞书）",
        preview: "汇总 5 条开源桌面 Agent 与多模型协议更新，已推送至「产品与运营日常群」。",
        summary: "汇总 5 条开源桌面 Agent 与多模型协议更新，已推送至「产品与运营日常群」。",
        cron_job_id: "cron-morning-brief",
        cron_execution_id: "exec-brief-3",
        execution_outcome: { status: "completed", delivery_outcome: "delivered" },
      },
      {
        id: "run-brief-2",
        source: "cron_output",
        started_at: nowSec - 30 * 3600,
        ended_at: nowSec - 30 * 3600 + 41,
        last_active: nowSec - 30 * 3600 + 41,
        end_reason: "completed",
        is_active: false,
        profile: "default",
        model: "deepseek-flash",
        title: "昨日行业简报（已投递飞书）",
        preview: "整理 4 条端侧隐私沙箱与多模态读图能力进展，无异常。",
        summary: "整理 4 条端侧隐私沙箱与多模态读图能力进展，无异常。",
        cron_job_id: "cron-morning-brief",
        cron_execution_id: "exec-brief-2",
        execution_outcome: { status: "completed", delivery_outcome: "delivered" },
      },
    ],
    "cron-weekly-digest": [
      {
        id: "run-week-2",
        source: "cron_output",
        started_at: nowSec - 86_400 * 4,
        ended_at: nowSec - 86_400 * 4 + 54,
        last_active: nowSec - 86_400 * 4 + 54,
        end_reason: "completed",
        is_active: false,
        profile: "office-ops",
        model: "qwen3.5-plus",
        title: "上周周报草稿（已投递飞书）",
        preview: "汇总 16 项已完成任务与 3 件产物链接，已发送草稿到产品与运营日常群。",
        summary: "汇总 16 项已完成任务与 3 件产物链接，已发送草稿到产品与运营日常群。",
        cron_job_id: "cron-weekly-digest",
        cron_execution_id: "exec-week-2",
        execution_outcome: { status: "completed", delivery_outcome: "delivered" },
      },
    ],
    "cron-community-pulse": [
      {
        id: "run-pulse-2",
        source: "cron_output",
        started_at: nowSec - 5 * 3600,
        ended_at: nowSec - 5 * 3600 + 27,
        last_active: nowSec - 5 * 3600 + 27,
        end_reason: "completed",
        is_active: false,
        profile: "default",
        model: "deepseek-flash",
        title: "今日社区动态整理",
        preview: "归类 9 条新帖：功能建议 4 条、配置答疑 3 条、Bug 反馈 2 条。",
        summary: "归类 9 条新帖：功能建议 4 条、配置答疑 3 条、Bug 反馈 2 条。",
        cron_job_id: "cron-community-pulse",
        cron_execution_id: "exec-pulse-2",
        execution_outcome: { status: "completed", delivery_outcome: "local" },
      },
    ],
  };

  const messagingPlatforms: MessagingPlatformInfo[] = [
    {
      id: "feishu",
      name: "飞书",
      description: "支持私聊与群聊 @ 远程派活、定时简报投递与会议纪要同步",
      docs_url: "https://hermesagent.org.cn/docs/im/feishu",
      enabled: true,
      configured: true,
      gateway_running: true,
      state: "connected",
      error_code: null,
      error_message: null,
      updated_at: nowIso,
      home_channel: { chat_id: "oc_demo_ops_group", name: "产品与运营日常群", platform: "feishu" },
      env_vars: [
        { key: "FEISHU_APP_ID", required: true, is_set: true, redacted_value: "cli_demo***89", prompt: "App ID", description: "飞书应用 App ID", advanced: false, is_password: false },
        { key: "FEISHU_APP_SECRET", required: true, is_set: true, redacted_value: "demo-placeholder-key", prompt: "App Secret", description: "飞书应用 App Secret", advanced: false, is_password: true },
      ],
    },
    {
      id: "weixin",
      name: "微信",
      description: "微信扫码即连，出门在外发一条消息远程让电脑干活",
      docs_url: "https://hermesagent.org.cn/docs/im/weixin",
      enabled: true,
      configured: true,
      gateway_running: true,
      state: "connected",
      error_code: null,
      error_message: null,
      updated_at: nowIso,
      home_channel: { chat_id: "wx_demo_home", name: "文件传输与个人工作台", platform: "weixin" },
      env_vars: [
        { key: "WEIXIN_ACCOUNT_ID", required: true, is_set: true, redacted_value: "wx_demo***01", prompt: "账号 ID", description: "已扫码绑定的微信通道（演示）", advanced: false, is_password: false },
      ],
    },
    {
      id: "dingtalk",
      name: "钉钉",
      description: "连接钉钉机器人接收消息与回传工作结果",
      docs_url: "https://hermesagent.org.cn/docs/im/dingtalk",
      enabled: false,
      configured: false,
      gateway_running: true,
      state: "disabled",
      env_vars: [
        { key: "DINGTALK_CLIENT_ID", required: true, is_set: false, redacted_value: null, prompt: "Client ID", description: "钉钉应用 Client ID", advanced: false, is_password: false },
        { key: "DINGTALK_CLIENT_SECRET", required: true, is_set: false, redacted_value: null, prompt: "Client Secret", description: "钉钉应用 Client Secret", advanced: false, is_password: true },
        { key: "DINGTALK_DM_POLICY", required: false, is_set: true, redacted_value: "pairing", prompt: "私聊策略", description: "钉钉私聊访问策略", advanced: false, is_password: false },
      ],
    },
    {
      id: "wecom",
      name: "企业微信",
      description: "连接企业微信自建应用或群机器人",
      docs_url: "https://hermesagent.org.cn/docs/im/wecom",
      enabled: false,
      configured: false,
      gateway_running: true,
      state: "disabled",
      env_vars: [
        { key: "WECOM_BOT_ID", required: true, is_set: false, redacted_value: null, prompt: "Bot ID", description: "企业微信智能机器人 ID", advanced: false, is_password: false },
        { key: "WECOM_SECRET", required: true, is_set: false, redacted_value: null, prompt: "Secret", description: "企业微信应用 Secret", advanced: false, is_password: true },
        { key: "WECOM_GROUP_POLICY", required: false, is_set: true, redacted_value: "pairing", prompt: "群聊策略", description: "企业微信群聊访问策略", advanced: false, is_password: false },
      ],
    },
    {
      id: "qqbot",
      name: "QQ 机器人",
      description: "连接 QQ 开放平台机器人",
      docs_url: "https://hermesagent.org.cn/docs/im/qq",
      enabled: false,
      configured: false,
      gateway_running: true,
      state: "disabled",
      env_vars: [
        { key: "QQ_APP_ID", required: true, is_set: false, redacted_value: null, prompt: "App ID", description: "QQ 开放平台机器人 App ID", advanced: false, is_password: false },
        { key: "QQ_CLIENT_SECRET", required: true, is_set: false, redacted_value: null, prompt: "Client Secret", description: "QQ 开放平台机器人密钥", advanced: false, is_password: true },
        { key: "QQ_DM_POLICY", required: false, is_set: true, redacted_value: "pairing", prompt: "私聊策略", description: "QQ 私聊访问策略", advanced: false, is_password: false },
      ],
    },
    {
      id: "telegram",
      name: "Telegram",
      description: "通过 @BotFather 获取 Bot Token，支持白名单私聊、群组 @ 触发与代理出站",
      docs_url: "https://hermesagent.org.cn/docs/im/telegram",
      enabled: true,
      configured: true,
      gateway_running: true,
      state: "connected",
      error_code: null,
      error_message: null,
      updated_at: nowIso,
      home_channel: { chat_id: "100861001", name: "产品研发通知", platform: "telegram" },
      env_vars: [
        { key: "TELEGRAM_BOT_TOKEN", required: true, is_set: true, redacted_value: "8041...TgDemo", prompt: "Bot Token", description: "Telegram Bot Token", advanced: false, is_password: true },
        { key: "TELEGRAM_ALLOWED_USERS", required: false, is_set: true, redacted_value: "100861001", value: "100861001", prompt: "允许用户 ID", description: "允许私聊的 Telegram 数字用户 ID", advanced: false, is_password: false } as MessagingPlatformInfo["env_vars"][number],
      ],
    },
  ];

  const daily = Array.from({ length: 30 }, (_, idx) => {
    const dayDate = new Date(nowMs - (29 - idx) * 86_400_000);
    const day = dayDate.toISOString().slice(0, 10);
    const wave = idx % 7 === 5 || idx % 7 === 6 ? 0.65 : 1 + (idx % 5) * 0.14;
    const trend = 1 + idx * 0.025;
    const input = Math.round(14_000 * wave * trend);
    const output = Math.round(4_200 * wave * trend);
    const cacheRead = Math.round(input * 0.68);
    return {
      day,
      input_tokens: input,
      output_tokens: output,
      cache_read_tokens: cacheRead,
      cache_write_tokens: Math.round(input * 0.12),
      reasoning_tokens: Math.round(output * 0.25),
      sessions: Math.max(1, Math.round(3 * wave)),
      api_calls: Math.max(4, Math.round(14 * wave * trend)),
    };
  });
  const totalInput = daily.reduce((s, d) => s + d.input_tokens, 0);
  const totalOutput = daily.reduce((s, d) => s + d.output_tokens, 0);
  const totalCacheRead = daily.reduce((s, d) => s + d.cache_read_tokens, 0);
  const totalCacheWrite = daily.reduce((s, d) => s + d.cache_write_tokens, 0);
  const totalReasoning = daily.reduce((s, d) => s + d.reasoning_tokens, 0);
  const totalSessions = daily.reduce((s, d) => s + d.sessions, 0);
  const totalCalls = daily.reduce((s, d) => s + d.api_calls, 0);

  const analytics: AnalyticsResponse = {
    period_days: 30,
    daily,
    totals: {
      total_input: totalInput,
      total_output: totalOutput,
      total_tokens: totalInput + totalOutput,
      total_cache_read: totalCacheRead,
      total_cache_write: totalCacheWrite,
      total_reasoning: totalReasoning,
      total_sessions: totalSessions,
      total_api_calls: totalCalls,
      avg_tokens_per_session: Math.round((totalInput + totalOutput) / Math.max(1, totalSessions)),
    },
    comparison: {
      previous_totals: {
        total_input: Math.round(totalInput * 0.78),
        total_output: Math.round(totalOutput * 0.8),
        total_tokens: Math.round((totalInput + totalOutput) * 0.79),
        total_cache_read: Math.round(totalCacheRead * 0.72),
        total_cache_write: Math.round(totalCacheWrite * 0.8),
        total_reasoning: Math.round(totalReasoning * 0.75),
        total_sessions: Math.round(totalSessions * 0.82),
        total_api_calls: Math.round(totalCalls * 0.8),
        avg_tokens_per_session: Math.round(((totalInput + totalOutput) * 0.79) / Math.max(1, totalSessions * 0.82)),
      },
    },
    by_model: [
      { model: "deepseek-flash", provider: "deepseek", input_tokens: Math.round(totalInput * 0.52), output_tokens: Math.round(totalOutput * 0.5), cache_read_tokens: Math.round(totalCacheRead * 0.55), cache_write_tokens: Math.round(totalCacheWrite * 0.5), reasoning_tokens: Math.round(totalReasoning * 0.6), sessions: Math.round(totalSessions * 0.48), api_calls: Math.round(totalCalls * 0.5) },
      { model: "qwen3.5-plus", provider: "dashscope", input_tokens: Math.round(totalInput * 0.34), output_tokens: Math.round(totalOutput * 0.36), cache_read_tokens: Math.round(totalCacheRead * 0.32), cache_write_tokens: Math.round(totalCacheWrite * 0.34), reasoning_tokens: Math.round(totalReasoning * 0.25), sessions: Math.round(totalSessions * 0.36), api_calls: Math.round(totalCalls * 0.35) },
      { model: "glm-5", provider: "zhipu", input_tokens: Math.round(totalInput * 0.09), output_tokens: Math.round(totalOutput * 0.09), cache_read_tokens: Math.round(totalCacheRead * 0.08), cache_write_tokens: Math.round(totalCacheWrite * 0.1), reasoning_tokens: Math.round(totalReasoning * 0.1), sessions: Math.round(totalSessions * 0.1), api_calls: Math.round(totalCalls * 0.09) },
      { model: "kimi-k2.5", provider: "moonshot", input_tokens: Math.round(totalInput * 0.05), output_tokens: Math.round(totalOutput * 0.05), cache_read_tokens: Math.round(totalCacheRead * 0.05), cache_write_tokens: Math.round(totalCacheWrite * 0.06), reasoning_tokens: Math.round(totalReasoning * 0.05), sessions: Math.round(totalSessions * 0.06), api_calls: Math.round(totalCalls * 0.06) },
    ],
    top_sessions: [
      { session_id: "demo-dev-feature", title: "桌面端新增快捷键面板与对话导出优化", model: "deepseek-flash", provider: "deepseek", started_at: nowSec - 115 * 60, ended_at: nowSec - 25 * 60, input_tokens: 10_960, output_tokens: 2_820, cache_read_tokens: 7_680, cache_write_tokens: 1_200, reasoning_tokens: 640, api_calls: 8 },
      { session_id: "demo-visual-cover", title: "活动海报版式诊断与新版本封面配图生成", model: "qwen3.5-plus", provider: "dashscope", started_at: nowSec - 76 * 60, ended_at: nowSec - 70 * 60, input_tokens: 4_120, output_tokens: 1_310, cache_read_tokens: 2_340, cache_write_tokens: 510, reasoning_tokens: 0, api_calls: 3 },
      { session_id: "demo-office-meeting", title: "周一例会纪要整理、周报看板与待办拆解", model: "qwen3.5-plus", provider: "dashscope", started_at: nowSec - 165 * 60, ended_at: nowSec - 155 * 60, input_tokens: 3_420, output_tokens: 1_460, cache_read_tokens: 2_010, cache_write_tokens: 420, reasoning_tokens: 0, api_calls: 3 },
      { session_id: "demo-office-copy", title: "v1.1.1 发版宣发文案三版本润色", model: "qwen3.5-plus", provider: "dashscope", started_at: nowSec - 98 * 60, ended_at: nowSec - 95 * 60, input_tokens: 2_650, output_tokens: 1_120, cache_read_tokens: 1_480, cache_write_tokens: 320, reasoning_tokens: 0, api_calls: 2 },
    ],
    skills: {
      summary: { total_skill_loads: 102, total_skill_edits: 6, total_skill_actions: 108, distinct_skills_used: 8 },
      top_skills: [
        { skill: "desktop-code-review", view_count: 20, manage_count: 2, total_count: 22, percentage: 21.6, last_used_at: nowSec - 25 * 60 },
        { skill: "weekly-report-digest", view_count: 17, manage_count: 1, total_count: 18, percentage: 17.6, last_used_at: nowSec - 155 * 60 },
        { skill: "wechat-copy-polish", view_count: 13, manage_count: 1, total_count: 14, percentage: 13.7, last_used_at: nowSec - 95 * 60 },
        { skill: "meeting-to-kanban", view_count: 12, manage_count: 1, total_count: 13, percentage: 12.7, last_used_at: nowSec - 155 * 60 },
        { skill: "visual-poster-review", view_count: 10, manage_count: 1, total_count: 11, percentage: 10.8, last_used_at: nowSec - 70 * 60 },
      ],
    },
  };

  const sessionIds = ["demo-dev-feature", "demo-visual-cover", "demo-office-copy", "demo-office-meeting"];
  const turnStats: UiTurnStats[] = Array.from({ length: 24 }, (_, idx) => {
    const sid = sessionIds[idx % sessionIds.length]!;
    const isDev = sid === "demo-dev-feature";
    const startedAt = nowMs - (24 - idx) * 2_400_000;
    const ttftMs = 340 + (idx % 6) * 65;
    const durationMs = 2_100 + (idx % 5) * 480;
    const tokensOutput = 420 + (idx % 7) * 140;
    const tokensInput = 2_400 + (idx % 6) * 580;
    return {
      id: `demo-turn-stat-${idx + 1}`,
      sessionId: sid,
      gatewaySessionId: sid,
      turnIndex: idx + 1,
      model: isDev ? "deepseek-flash" : "qwen3.5-plus",
      provider: isDev ? "deepseek" : "dashscope",
      startedAt,
      firstTokenAt: startedAt + ttftMs,
      completedAt: startedAt + durationMs,
      ttftMs,
      durationMs,
      tokensInput,
      tokensOutput,
      tokensTotal: tokensInput + tokensOutput,
      cacheRead: Math.round(tokensInput * 0.66),
      cacheWrite: Math.round(tokensInput * 0.1),
      apiCalls: 2 + (idx % 3),
      finishReason: "stop",
      status: "complete",
      createdAt: startedAt + durationMs,
    };
  });

  return { cronJobs, cronRunsByJobId, messagingPlatforms, analytics, turnStats };
}
