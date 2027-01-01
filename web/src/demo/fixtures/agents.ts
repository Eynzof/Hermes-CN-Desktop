import type { ProfileSummary } from "@hermes/protocol";

export interface DemoRosterRow {
  name: string;
  is_default: boolean;
  display_name: string;
  description: string;
  model: string;
  provider: string;
  has_avatar: boolean;
  ui_meta: Record<string, unknown> | null;
  ui_meta_revisions: Record<string, number>;
  canonical_session: {
    id: string;
    resolved_id: string;
    preview: string;
    last_active: number;
    started_at: number;
  } | null;
}

export function createDemoProfiles(nowSec: number): {
  profiles: ProfileSummary[];
  roster: DemoRosterRow[];
} {
  const profiles: ProfileSummary[] = [
    {
      name: "default",
      path: "/demo/.hermes",
      is_default: true,
      model: "deepseek-flash",
      provider: "deepseek",
      has_env: true,
      skill_count: 8,
      gateway_running: true,
      description: "主工作台：日常研发、文档整理、配图审校与多模型协作",
      description_auto: false,
      distribution_name: null,
      distribution_version: null,
      distribution_source: null,
      has_alias: false,
    },
    {
      name: "desktop-dev",
      path: "/demo/.hermes/profiles/desktop-dev",
      is_default: false,
      model: "deepseek-flash",
      provider: "deepseek",
      has_env: true,
      skill_count: 5,
      gateway_running: true,
      description: "负责 Hermes 中文社区桌面版功能迭代、Vitest 单测回归与 Git Diff 审查",
      description_auto: false,
      distribution_name: null,
      distribution_version: null,
      distribution_source: null,
      has_alias: false,
    },
    {
      name: "office-ops",
      path: "/demo/.hermes/profiles/office-ops",
      is_default: false,
      model: "qwen3.5-plus",
      provider: "dashscope",
      has_env: true,
      skill_count: 6,
      gateway_running: true,
      description: "负责周报汇总、公众号与社群宣发文案润色、会议纪要拆解与待办跟踪",
      description_auto: false,
      distribution_name: null,
      distribution_version: null,
      distribution_source: null,
      has_alias: false,
    },
    {
      name: "visual-advisor",
      path: "/demo/.hermes/profiles/visual-advisor",
      is_default: false,
      model: "qwen3.5-plus",
      provider: "dashscope",
      has_env: true,
      skill_count: 4,
      gateway_running: true,
      description: "负责海报与配图版式诊断（图片理解）和宣发封面生成（图片生成），不虚构视频生成",
      description_auto: false,
      distribution_name: null,
      distribution_version: null,
      distribution_source: null,
      has_alias: false,
    },
  ];

  // H241 decoupling: `default` owns regular chats in「对话」; the 3 dedicated
  // agents own persistent `Bot Chat` sessions shown exclusively in「智能体」.
  const roster: DemoRosterRow[] = [
    {
      name: "default",
      is_default: true,
      display_name: "Hermes 主助手",
      description: profiles[0]!.description,
      model: "deepseek-flash",
      provider: "deepseek",
      has_avatar: false,
      ui_meta: null,
      ui_meta_revisions: {},
      canonical_session: null,
    },
    {
      name: "desktop-dev",
      is_default: false,
      display_name: "桌面端研发搭档",
      description: profiles[1]!.description,
      model: "deepseek-flash",
      provider: "deepseek",
      has_avatar: false,
      ui_meta: {
        "hermes-bots": {
          title: "桌面端研发搭档",
          blob: "blob-12",
          hidden: false,
          created: (nowSec - 86_400 * 14) * 1000,
          followDefaultModel: true,
        },
      },
      ui_meta_revisions: { "hermes-bots": 2 },
      canonical_session: {
        id: "demo-bot-dev",
        resolved_id: "demo-bot-dev",
        preview: "已核对快捷键注册优先级与 pnpm web:build 分包体积，随时可以继续迭代。",
        last_active: nowSec - 1_400,
        started_at: nowSec - 86_400 * 6,
      },
    },
    {
      name: "office-ops",
      is_default: false,
      display_name: "文案与周报专员",
      description: profiles[2]!.description,
      model: "qwen3.5-plus",
      provider: "dashscope",
      has_avatar: false,
      ui_meta: {
        "hermes-bots": {
          title: "文案与周报专员",
          blob: "blob-15",
          hidden: false,
          created: (nowSec - 86_400 * 12) * 1000,
          followDefaultModel: false,
        },
      },
      ui_meta_revisions: { "hermes-bots": 3 },
      canonical_session: {
        id: "demo-bot-office",
        resolved_id: "demo-bot-office",
        preview: "本周运营周报草稿与公众号发版通告三版本已整理完毕，待确认周五发布时间。",
        last_active: nowSec - 2_600,
        started_at: nowSec - 86_400 * 5,
      },
    },
    {
      name: "visual-advisor",
      is_default: false,
      display_name: "视觉配图顾问",
      description: profiles[3]!.description,
      model: "qwen3.5-plus",
      provider: "dashscope",
      has_avatar: false,
      ui_meta: {
        "hermes-bots": {
          title: "视觉配图顾问",
          blob: "blob-07",
          hidden: false,
          created: (nowSec - 86_400 * 9) * 1000,
          followDefaultModel: false,
        },
      },
      ui_meta_revisions: { "hermes-bots": 1 },
      canonical_session: {
        id: "demo-bot-visual",
        resolved_id: "demo-bot-visual",
        preview: "16:9 封面配图已按高对比版式出图；如需短视频建议直接用静帧图配字幕剪辑。",
        last_active: nowSec - 4_200,
        started_at: nowSec - 86_400 * 4,
      },
    },
  ];

  return { profiles, roster };
}
