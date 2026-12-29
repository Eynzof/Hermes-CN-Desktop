import type {
  HermesUIMessage,
  MessagesResponse,
  RouteView,
  SessionMessage,
  SessionSummary,
} from "@hermes/protocol";
import { DEMO_WORKSPACE_ROOT } from "./media";
import { createOfficeAndVisualSessions } from "./sessions-office-visual";

export interface DemoSessionRecord {
  summary: SessionSummary;
  route: RouteView;
  messages: SessionMessage[];
  uiMessages: HermesUIMessage[];
}

function makeRoute(model: string, provider: string, label: string, token: string): RouteView {
  return {
    model,
    provider,
    provider_label: label,
    api_mode: "chat_completions",
    source: "profile_default",
    revision: 1,
    token,
    pending: null,
    conflict: null,
  };
}

function toLegacyMessages(sessionId: string, uiMessages: HermesUIMessage[]): SessionMessage[] {
  return uiMessages.map((msg, idx) => {
    const text = msg.parts
      .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
      .map((p) => p.text)
      .join("\n\n");
    const reasoning = msg.parts
      .filter((p): p is Extract<typeof p, { type: "reasoning" }> => p.type === "reasoning")
      .map((p) => p.text)
      .join("\n");
    const images = msg.parts
      .filter((p): p is Extract<typeof p, { type: "image" }> => p.type === "image")
      .map((p) => ({
        url: p.url,
        alt: p.alt,
        name: p.name,
        title: p.title,
        mimeType: p.mimeType,
      }));
    return {
      id: idx + 1,
      session_id: sessionId,
      role: msg.role,
      content: text,
      ...(images.length ? { images } : {}),
      ...(reasoning ? { reasoning } : {}),
      timestamp: Math.floor(msg.createdAt / 1000),
      token_count: msg.metadata?.usage?.tokensOutput ?? null,
      finish_reason: msg.metadata?.finishReason ?? "stop",
      active: 1,
      compacted: 0,
    };
  });
}

export function toMessagesResponse(record: DemoSessionRecord): MessagesResponse {
  return {
    session_id: record.summary.id,
    profile: record.summary.profile ?? "default",
    messages: record.messages,
    ui_messages: record.uiMessages,
    pagination: {
      limit: 40,
      offset: 0,
      order: "latest",
      returned: record.messages.length,
      has_more: false,
      next_cursor: null,
      oldest_id: record.messages[0]?.id ?? null,
      total_count: record.messages.length,
      revision: "demo-1",
      turn_aligned: true,
    },
  };
}

export function createDemoSessions(nowSec: number): DemoSessionRecord[] {
  const ts = (minsAgo: number) => (nowSec - minsAgo * 60) * 1000;
  const dsRoute = makeRoute("deepseek-v3.2", "deepseek", "DeepSeek", "demo-route-ds-v1");
  const qwenRoute = makeRoute("qwen3.5-plus", "dashscope", "阿里云百炼", "demo-route-qwen-v1");

  const devUi: HermesUIMessage[] = [
    {
      id: "demo-dev-u1",
      sessionId: "demo-dev-feature",
      role: "user",
      createdAt: ts(115),
      status: "complete",
      parts: [
        {
          type: "text",
          text: "帮我给 Hermes 中文社区桌面版加一个「快捷键导出当前对话为 Markdown（⌘⇧E）」的功能：先检查快捷键注册表和导出模块，写好代码和单测，顺便生成一个可交互的导出面板 HTML 预览让我看看效果。",
        },
      ],
      metadata: { persistedId: 1, clientKind: "desktop" },
    },
    {
      id: "demo-dev-a1",
      sessionId: "demo-dev-feature",
      role: "assistant",
      createdAt: ts(110),
      status: "complete",
      parts: [
        {
          type: "reasoning",
          text: "先读取 shortcut-registry.ts 确认 Mod+Shift+E 没有与现有全局快捷键冲突，再检查 session-export.ts 的格式化输出结构，补充 frontmatter 与工具摘要开关，最后跑 Vitest 回归并发布交互式 HTML 预览产物。",
        },
        {
          type: "tool",
          toolCallId: "tc-dev-1",
          name: "read_file",
          state: "done",
          input: { path: "web/src/lib/shortcut-registry.ts" },
          preview: "已读取 shortcut-registry.ts（priority 10–50，Mod+Shift+E 未占用）",
          startedAt: ts(114),
          completedAt: ts(114) + 320,
        },
        {
          type: "tool",
          toolCallId: "tc-dev-2",
          name: "patch",
          state: "done",
          input: { path: "web/src/components/chat/export-shortcut.ts" },
          preview: "新增 registerConversationExportShortcut（Mod+Shift+E，priority 40）",
          startedAt: ts(113),
          completedAt: ts(113) + 640,
        },
        {
          type: "tool",
          toolCallId: "tc-dev-3",
          name: "terminal",
          state: "done",
          input: { command: "pnpm --filter @hermes/web test session-export.test.ts" },
          preview: "✓ web/src/lib/session-export.test.ts (12 tests) 1.4s",
          startedAt: ts(112),
          completedAt: ts(112) + 1_420,
        },
        {
          type: "tool",
          toolCallId: "tc-dev-4",
          name: "publish_artifact",
          state: "done",
          input: { slug: "desktop-export-preview", title: "桌面端快捷键与脱敏导出交互预览", kind: "page" },
          preview: JSON.stringify({
            ok: true,
            slug: "desktop-export-preview",
            title: "桌面端快捷键与脱敏导出交互预览",
            kind: "page",
            current_version: 1,
            entry_file: "index.html",
            file_count: 1,
            size_bytes: 1620,
            summary: "初版 ⌘⇧E 快捷键导出面板草案",
            created: true,
          }),
          startedAt: ts(111),
          completedAt: ts(111) + 480,
        },
        {
          type: "text",
          text: "已经实现初版并通过单测，核心改动如下：\n\n1. **快捷键注册**：在 `web/src/components/chat/export-shortcut.ts` 注册了 `Mod+Shift+E`（macOS `⌘⇧E` / Windows `Ctrl+Shift+E`），优先级 40，不与输入框编辑态冲突。\n2. **Markdown 导出增强**：在 `web/src/lib/session-export.ts` 增加了 YAML frontmatter 与可选工具调用摘要。\n3. **交互预览**：右侧预览栏已挂载 `v1` 交互预览页，你可以在右侧点击「改动」查看完整 Git Diff，或在「文件」浏览源码。",
        },
      ],
      metadata: {
        persistedId: 2,
        model: "deepseek-v3.2",
        finishReason: "stop",
        executedRoute: { model: "deepseek-v3.2", provider: "deepseek" },
        usage: {
          tokensInput: 4_820,
          tokensOutput: 1_240,
          tokensTotal: 6_060,
          cacheRead: 3_120,
          apiCalls: 4,
          contextUsed: 12_400,
          contextMax: 128_000,
          contextPercent: 10,
        },
        timing: { ttftMs: 420, durationMs: 3_680, startedAt: ts(114), completedAt: ts(110) },
      },
    },
    {
      id: "demo-dev-u2",
      sessionId: "demo-dev-feature",
      role: "user",
      createdAt: ts(30),
      status: "complete",
      parts: [
        {
          type: "text",
          text: "不错，再补一个「脱敏导出（隐藏本机绝对路径）」的复选框，把预览更新到 v2，再把最终 Diff 打包成代码产物方便我发群里评审。",
        },
      ],
      metadata: { persistedId: 3, clientKind: "desktop" },
    },
    {
      id: "demo-dev-a2",
      sessionId: "demo-dev-feature",
      role: "assistant",
      createdAt: ts(25),
      status: "complete",
      parts: [
        {
          type: "tool",
          toolCallId: "tc-dev-5",
          name: "patch",
          state: "done",
          input: { path: "web/src/lib/session-export.ts" },
          preview: "新增 sanitizeExportText：自动替换 /Users/...、/home/... 与盘符路径为 <local-path>",
          startedAt: ts(28),
          completedAt: ts(28) + 520,
        },
        {
          type: "tool",
          toolCallId: "tc-dev-6",
          name: "terminal",
          state: "done",
          input: { command: "pnpm --filter @hermes/web test session-export.test.ts && git diff --stat" },
          preview: "✓ 12 passed (1.3s) · 3 files changed, 82 insertions(+), 8 deletions(-)",
          startedAt: ts(27),
          completedAt: ts(27) + 1_310,
        },
        {
          type: "tool",
          toolCallId: "tc-dev-7",
          name: "publish_artifact",
          state: "done",
          input: { slug: "desktop-export-preview", title: "桌面端快捷键与脱敏导出交互预览", kind: "page" },
          preview: JSON.stringify({
            ok: true,
            slug: "desktop-export-preview",
            title: "桌面端快捷键与脱敏导出交互预览",
            kind: "page",
            current_version: 2,
            entry_file: "index.html",
            file_count: 1,
            size_bytes: 3320,
            summary: "新增本地路径脱敏开关与实时 Markdown 预览",
            created: false,
          }),
          startedAt: ts(26),
          completedAt: ts(26) + 410,
        },
        {
          type: "tool",
          toolCallId: "tc-dev-8",
          name: "publish_artifact",
          state: "done",
          input: { slug: "shortcut-export-diff", title: "session-export 与快捷键注册补丁", kind: "code" },
          preview: JSON.stringify({
            ok: true,
            slug: "shortcut-export-diff",
            title: "session-export 与快捷键注册补丁",
            kind: "code",
            current_version: 1,
            entry_file: "session-export.diff",
            file_count: 1,
            size_bytes: 1940,
            summary: "导出脱敏与快捷键 Diff",
            created: true,
          }),
          startedAt: ts(25),
          completedAt: ts(25) + 350,
        },
        {
          type: "text",
          text: "已更新到 **v2** 并同步产出代码补丁：\n\n- **脱敏开关生效**：勾选「脱敏导出」后，对话正文里的本机绝对路径会自动替换为 `<local-path>`，你在右侧预览页里可以直接勾选/取消看实时变化。\n- **版本对比**：右侧「产物」顶栏支持在 `v1` 与 `v2` 之间切换对比。\n- **代码审查**：切到右侧「改动」标签页可以直接审阅 3 个文件的 Unified Diff，或在下方输入框直接发消息体验模拟对话。",
        },
      ],
      metadata: {
        persistedId: 4,
        model: "deepseek-v3.2",
        finishReason: "stop",
        executedRoute: { model: "deepseek-v3.2", provider: "deepseek" },
        usage: {
          tokensInput: 6_140,
          tokensOutput: 1_580,
          tokensTotal: 7_720,
          cacheRead: 4_560,
          apiCalls: 4,
          contextUsed: 18_200,
          contextMax: 128_000,
          contextPercent: 14,
        },
        timing: { ttftMs: 380, durationMs: 3_120, startedAt: ts(28), completedAt: ts(25) },
      },
    },
  ];

  const botDevUi: HermesUIMessage[] = [
    { id: "demo-bot-dev-u1", sessionId: "demo-bot-dev", role: "user", createdAt: ts(26), status: "complete", parts: [{ type: "text", text: "确认一下桌面端当前分支的构建体积和快捷键改动状态。" }], metadata: { persistedId: 1 } },
    { id: "demo-bot-dev-a1", sessionId: "demo-bot-dev", role: "assistant", createdAt: ts(24), status: "complete", parts: [{ type: "text", text: "已核对完毕：\n- `Mod+Shift+E` 快捷键与 `session-export.ts` 路径脱敏已就绪，12 条单测全绿；\n- `demo-sandbox` 独立懒加载分包，冷启动主包增量 0 KB。\n随时在这里继续给我派桌面端研发任务。" }], metadata: { persistedId: 2, model: "deepseek-v3.2", finishReason: "stop" } },
  ];

  const botOfficeUi: HermesUIMessage[] = [
    { id: "demo-bot-office-u1", sessionId: "demo-bot-office", role: "user", createdAt: ts(45), status: "complete", parts: [{ type: "text", text: "本周宣发文案和周报汇总还差什么没对齐？" }], metadata: { persistedId: 1 } },
    { id: "demo-bot-office-a1", sessionId: "demo-bot-office", role: "assistant", createdAt: ts(43), status: "complete", parts: [{ type: "text", text: "三版本发版文案和周一例会周报看板都已放进产物库，目前只差你拍板 **周五 15:00** 的灰度发布窗口；周五 17:00 定时任务也会自动汇总周报草稿发到飞书群。" }], metadata: { persistedId: 2, model: "qwen3.5-plus", finishReason: "stop" } },
  ];

  const botVisualUi: HermesUIMessage[] = [
    { id: "demo-bot-visual-u1", sessionId: "demo-bot-visual", role: "user", createdAt: ts(72), status: "complete", parts: [{ type: "text", text: "记住这次的 16:9 暗色高对比封面规范，以后配图统一沿用。" }], metadata: { persistedId: 1 } },
    { id: "demo-bot-visual-a1", sessionId: "demo-bot-visual", role: "assistant", createdAt: ts(70), status: "complete", parts: [{ type: "text", text: "已记入规范：暗色底 + 14:1 高对比主标题 + 四周至少 16px 安全留白。后续发我草稿截图我会先做图片理解体检，再按规范出图；需要视频类素材时也会提前说明边界并给出静帧成片建议。" }], metadata: { persistedId: 2, model: "qwen3.5-plus", finishReason: "stop" } },
  ];

  const makeRecord = (summary: SessionSummary, route: RouteView, uiMessages: HermesUIMessage[]): DemoSessionRecord => ({
    summary,
    route,
    uiMessages,
    messages: toLegacyMessages(summary.id, uiMessages),
  });

  const officeVisual = createOfficeAndVisualSessions(nowSec, qwenRoute).map((s) =>
    makeRecord(s.summary, s.route, s.uiMessages),
  );

  return [
    makeRecord(
      {
        id: "demo-dev-feature",
        parent_session_id: null,
        source: "gui",
        user_id: "demo-user",
        model: "deepseek-v3.2",
        provider: "deepseek",
        title: "桌面端新增快捷键面板与对话导出优化",
        preview: "已更新到 v2：新增本地路径脱敏开关与 ⌘⇧E 快捷键，12 条单测通过",
        cwd: DEMO_WORKSPACE_ROOT,
        started_at: nowSec - 115 * 60,
        ended_at: nowSec - 25 * 60,
        last_activity_at: nowSec - 25 * 60,
        last_active: nowSec - 25 * 60,
        end_reason: "completed",
        message_count: 4,
        tool_call_count: 8,
        input_tokens: 10_960,
        output_tokens: 2_820,
        cache_read_tokens: 7_680,
        reasoning_tokens: 640,
        estimated_cost_usd: 0.018,
        actual_cost_usd: 0.018,
        is_active: false,
        api_call_count: 8,
        profile: "default",
        initiated_client_kind: "desktop",
        last_client_kind: "desktop",
        unread: false,
        session_surface_mode: "local",
      },
      dsRoute,
      devUi,
    ),
    ...officeVisual,
    makeRecord(
      {
        id: "demo-bot-dev",
        parent_session_id: null,
        source: "gui",
        user_id: "demo-user",
        model: "deepseek-v3.2",
        provider: "deepseek",
        title: "Bot Chat",
        preview: "已核对快捷键注册优先级与 pnpm web:build 分包体积，随时可以继续迭代。",
        cwd: DEMO_WORKSPACE_ROOT,
        started_at: nowSec - 86_400 * 6,
        ended_at: nowSec - 24 * 60,
        last_activity_at: nowSec - 24 * 60,
        last_active: nowSec - 24 * 60,
        end_reason: "completed",
        message_count: 2,
        tool_call_count: 0,
        input_tokens: 920,
        output_tokens: 340,
        estimated_cost_usd: 0.002,
        is_active: false,
        profile: "desktop-dev",
        session_surface_mode: "local",
      },
      dsRoute,
      botDevUi,
    ),
    makeRecord(
      {
        id: "demo-bot-office",
        parent_session_id: null,
        source: "gui",
        user_id: "demo-user",
        model: "qwen3.5-plus",
        provider: "dashscope",
        title: "Bot Chat",
        preview: "本周运营周报草稿与公众号发版通告三版本已整理完毕，待确认周五发布时间。",
        cwd: null,
        started_at: nowSec - 86_400 * 5,
        ended_at: nowSec - 43 * 60,
        last_activity_at: nowSec - 43 * 60,
        last_active: nowSec - 43 * 60,
        end_reason: "completed",
        message_count: 2,
        tool_call_count: 0,
        input_tokens: 780,
        output_tokens: 280,
        estimated_cost_usd: 0.002,
        is_active: false,
        profile: "office-ops",
        session_surface_mode: "local",
      },
      qwenRoute,
      botOfficeUi,
    ),
    makeRecord(
      {
        id: "demo-bot-visual",
        parent_session_id: null,
        source: "gui",
        user_id: "demo-user",
        model: "qwen3.5-plus",
        provider: "dashscope",
        title: "Bot Chat",
        preview: "16:9 封面配图已按高对比版式出图；如需短视频建议直接用静帧图配字幕剪辑。",
        cwd: null,
        started_at: nowSec - 86_400 * 4,
        ended_at: nowSec - 70 * 60,
        last_activity_at: nowSec - 70 * 60,
        last_active: nowSec - 70 * 60,
        end_reason: "completed",
        message_count: 2,
        tool_call_count: 0,
        input_tokens: 810,
        output_tokens: 310,
        estimated_cost_usd: 0.002,
        is_active: false,
        profile: "visual-advisor",
        session_surface_mode: "local",
      },
      qwenRoute,
      botVisualUi,
    ),
  ];
}
