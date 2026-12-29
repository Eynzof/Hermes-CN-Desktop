import { DEMO_LAUNCH_COVER_DATA_URL } from "./fixtures/media";

export interface SimulatedReplyPlan {
  reasoning: string;
  toolName: string;
  toolContext: string;
  toolSummary: string;
  chunks: string[];
  imageUrl?: string;
}

export function buildSimulatedReplyPlan(promptText: string): SimulatedReplyPlan {
  const lower = promptText.toLowerCase();

  if (/视频|生视频|video|mp4|动画短片/.test(lower)) {
    return {
      reasoning: "检查当前现网能力清单：图片理解与图片生成已完备，视频生成尚未完整支持，应诚实说明边界并给出替代方案。",
      toolName: "memory",
      toolContext: "核对现网多模态能力支持清单",
      toolSummary: "已核对：图片理解 ✓ · 图片生成 ✓ · 视频生成（暂未完整支持）",
      chunks: [
        "先直接说明能力边界：",
        "Hermes 现网对 **图片理解** 与 **图片生成** 已经支持得比较稳定，但 **视频生成目前尚未完整支持**，这里不虚构生视频过程或假成片。\n\n",
        "如果你需要准备发版宣传素材，我可以立刻帮你做两件现网成熟的事：\n1. 生成 16:9 高对比封面配图和 5 页结构化幻灯片；\n2. 整理 15 秒口播分镜脚本与字幕稿，导出后用剪映或录屏直接成片。",
      ],
    };
  }

  if (/海报|封面|画图|配图|生图|图片|poster|image/.test(lower)) {
    return {
      reasoning: "调用图片生成与版式校验流程，按高对比暗色规范输出 16:9 宣传封面预览。",
      toolName: "image_generate",
      toolContext: "按 16:9 高对比版式规范生成封面图（演示模拟）",
      toolSummary: "已生成 16:9 封面预览图（演示模式离线素材）",
      imageUrl: DEMO_LAUNCH_COVER_DATA_URL,
      chunks: [
        "已按「高对比暗色版式 + 16px 安全留白」规范生成模拟封面预览（上方图片仅在演示模式内存中展示）。\n\n",
        "- 主标题与背景对比度 14.2:1，适合公众号首图与社群分享；\n",
        "- 退出演示模式并接通模型与生图通道后，即可按你的真实文案实时出图。",
      ],
    };
  }

  if (/代码|快捷键|导出|bug|单测|diff|vitest|功能|组件|ts|react/.test(lower)) {
    return {
      reasoning: "先检索演示工作区相关源码文件并运行 Vitest 回归验证，再给出具体改动建议。",
      toolName: "terminal",
      toolContext: "pnpm --filter @hermes/web test session-export.test.ts（演示模拟）",
      toolSummary: "✓ 12 tests passed (1.2s) · 零类型错误",
      chunks: [
        "已在演示工作区 `/demo/workspace/Hermes-CN-Desktop` 核对相关文件并完成模拟单测：\n\n",
        "1. 你可以点击右侧预览栏的 **「改动」** 查看 Unified Diff，或切到 **「产物」** 交互体验 `⌘⇧E` 导出与脱敏开关；\n",
        "2. 演示模式内所有终端与读写操作都在内存中模拟，不会修改你本机硬盘上的真实代码仓库。",
      ],
    };
  }

  if (/周报|文案|会议|纪要|待办|看板|宣发|公众号/.test(lower)) {
    return {
      reasoning: "先读取用户写作偏好记忆（平实短句、结论先行），再拆解行动项与摘要结构。",
      toolName: "todo_write",
      toolContext: "按平实短句风格整理结构化要点与待办（演示模拟）",
      toolSummary: "已提炼 3 条核心要点并同步模拟待办",
      chunks: [
        "已按你偏好的平实短句风格整理好演示草稿：\n\n",
        "- **核心结论**：先交代本周推进最关键的交付物，不写空泛修饰词；\n",
        "- **下一步分工**：明确负责人与截止时间，复杂事项直接挂进「看板」追踪；\n",
        "- **延伸体验**：点击左侧「看板」可以试拖任务卡片，点击「定时任务」可以看到周五 17:00 自动出周报草稿的配置。",
      ],
    };
  }

  return {
    reasoning: "这是演示模式中的离线模拟回复，快速展示流式思考、工具调用轨迹与回复渲染效果。",
    toolName: "memory",
    toolContext: "检索演示沙箱长期记忆与当前工作区上下文",
    toolSummary: "命中 2 条日常偏好记忆（离线模拟）",
    chunks: [
      `收到你的演示消息：「${promptText.slice(0, 48)}${promptText.length > 48 ? "…" : ""}」。\n\n`,
      "当前处于 **离线演示模式**：这条回复与上方工具步骤均在内存中本地模拟生成，**不消耗 API 额度、不发任何外部网络请求、也不修改你的真实配置**。\n\n",
      "你可以试试：\n- 输入「帮我写份周报」或「画一张发版封面图」看不同工具轨迹；\n- 点底部导览条切换「多智能体群聊」「任务看板」「能力总览」；\n- 随时点顶部 **「退出演示」** 回到真实工作台配置你的模型。",
    ],
  };
}
