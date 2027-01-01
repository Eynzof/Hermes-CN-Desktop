import type {
  ClarifyItemDto,
  NoteBlockDto,
  NotePageDto,
  WikiActivityBucketDto,
  WikiJournalItemDto,
  WikiLinkDto,
  WikiMaintenanceStatusDto,
  WikiMilestoneDto,
} from "@hermes/wiki-ui";
import { DEMO_WIKI_PAGE_SEEDS } from "./wander-wiki-pages";

export interface DemoWanderWikiUndoSnapshot {
  readonly batchId: string;
  readonly pages: NotePageDto[];
  readonly blocks: NoteBlockDto[];
  readonly links: WikiLinkDto[];
  readonly clarifyItems: ClarifyItemDto[];
  readonly humanDecisions: number;
  readonly humanOps: number;
}

export interface DemoWanderWikiState {
  epoch: string;
  seq: number;
  firstAt: number;
  companionDays: number;
  atlasSessions: number;
  humanDecisions: number;
  humanOps: number;
  migrationAwakened: boolean;
  optedOut: boolean;
  providerActive: boolean;
  builtinMemoryDisabled: boolean;
  pages: NotePageDto[];
  blocks: NoteBlockDto[];
  links: WikiLinkDto[];
  clarifyItems: ClarifyItemDto[];
  journal: WikiJournalItemDto[];
  activityBuckets: WikiActivityBucketDto[];
  milestones: WikiMilestoneDto[];
  maintenance: WikiMaintenanceStatusDto;
  undoStack: DemoWanderWikiUndoSnapshot[];
}

const EXTRA_MENTION_LINKS: readonly WikiLinkDto[] = [
  { src: "wm-leaf-doubao-voice", dst: "wm-ns-writing", kind: "mention", count: 2 },
  { src: "wm-leaf-im-channels", dst: "wm-leaf-friday-report", kind: "mention", count: 2 },
  { src: "wm-leaf-telegram-bot", dst: "wm-leaf-im-channels", kind: "mention", count: 1 },
  { src: "wm-leaf-mcp-filtering", dst: "wm-ns-product", kind: "mention", count: 2 },
  { src: "wm-leaf-skills-review", dst: "wm-leaf-react-arch", kind: "mention", count: 2 },
  { src: "wm-leaf-computer-use", dst: "wm-ns-product", kind: "mention", count: 2 },
  { src: "wm-leaf-network-proxy", dst: "wm-leaf-cron-digest", kind: "mention", count: 1 },
  { src: "wm-leaf-demo-sandbox", dst: "wm-ns-product", kind: "mention", count: 3 },
  { src: "wm-leaf-doc-archive", dst: "wm-leaf-cover-style", kind: "mention", count: 2 },
  { src: "wm-leaf-kanban-rules", dst: "wm-ns-release", kind: "mention", count: 2 },
  { src: "wm-leaf-css-grid", dst: "wm-leaf-poster-layout", kind: "mention", count: 1 },
  { src: "wm-leaf-shortcuts", dst: "wm-leaf-demo-sandbox", kind: "mention", count: 1 },
];

export function createDemoWanderWikiState(nowMs: number): DemoWanderWikiState {
  const dayMs = 86_400_000;
  const firstAt = nowMs - 42 * dayMs;
  const epoch = "demo-wm-v111";

  const pages: NotePageDto[] = [];
  const blocks: NoteBlockDto[] = [];
  const titleToUid = new Map<string, string>();
  for (const seed of DEMO_WIKI_PAGE_SEEDS) {
    titleToUid.set(seed.title, seed.uid);
  }

  for (const seed of DEMO_WIKI_PAGE_SEEDS) {
    const createdAt = nowMs - seed.daysAgo * dayMs;
    const updatedAt = nowMs - Math.max(1, Math.floor(seed.daysAgo / 3)) * 3_600_000;
    pages.push({
      uid: seed.uid,
      title: seed.title,
      createdAt,
      updatedAt,
      shortcut: null,
      viewType: "bullets",
      createdBy: seed.pinned ? "human" : "agent:hermes",
      kind: seed.kind,
      parentUid: seed.parentUid ?? null,
      summary: seed.summary,
      pinned: Boolean(seed.pinned),
      aliases: seed.aliases ?? [],
    });

    let order = 0;
    for (const blk of seed.blocks) {
      if (blk.superseded) {
        const oldTs = nowMs - blk.superseded.oldDaysAgo * dayMs;
        blocks.push({
          uid: blk.superseded.oldUid,
          pageUid: seed.uid,
          parentUid: seed.uid,
          order: order++,
          string: blk.superseded.oldText,
          open: true,
          heading: 0,
          createdAt: oldTs,
          updatedAt: oldTs,
          createdBy: "agent:hermes",
          editedBy: "agent:hermes",
          textVersion: 1,
          props: {
            status: "superseded",
            slot: blk.superseded.slot,
            superseded_by: blk.uid,
            ...(blk.sessionId ? { source_ref: { session_id: blk.sessionId } } : {}),
          },
        });
      }
      blocks.push({
        uid: blk.uid,
        pageUid: seed.uid,
        parentUid: seed.uid,
        order: order++,
        string: blk.text,
        open: true,
        heading: 0,
        createdAt,
        updatedAt,
        createdBy: seed.pinned ? "human" : "agent:hermes",
        editedBy: seed.pinned ? "human" : "agent:hermes",
        textVersion: blk.superseded ? 2 : 1,
        props: {
          status: "active",
          ...(blk.superseded ? { slot: blk.superseded.slot } : {}),
          ...(blk.sessionId ? { source_ref: { session_id: blk.sessionId } } : {}),
        },
      });
    }
  }

  const linkMap = new Map<string, WikiLinkDto>();
  const addLink = (src: string, dst: string, kind: "page" | "mention", count = 1) => {
    if (src === dst) return;
    const key = `${src}::${dst}::${kind}`;
    const existing = linkMap.get(key);
    linkMap.set(key, {
      src,
      dst,
      kind,
      count: existing ? existing.count + count : count,
    });
  };

  for (const page of pages) {
    if (page.parentUid) addLink(page.uid, page.parentUid, "page", 1);
  }
  const wikilinkRe = /\[\[([^\]]+)\]\]/g;
  for (const block of blocks) {
    if (block.props?.status === "superseded") continue;
    for (const match of block.string.matchAll(wikilinkRe)) {
      const targetUid = titleToUid.get(match[1] ?? "");
      if (targetUid) addLink(block.pageUid, targetUid, "page", 1);
    }
  }
  for (const mention of EXTRA_MENTION_LINKS) {
    addLink(mention.src, mention.dst, "mention", mention.count);
  }

  const clarifyItems: ClarifyItemDto[] = [
    {
      uid: "clarify-release-window",
      pageUid: "wm-ns-release",
      blockUid: "wb-release-1",
      question:
        "版本灰度发布窗口出现两种约定：旧北极星规则写「周五 15:00 推送灰度并留出两小时观察」，最近一次例会提到「改为周四 17:00 推送，留出周五全天收口」。后续统一按哪一条执行？",
      options: [
        "采用新规则（周四 17:00 灰度）",
        "保留原规则（周五 15:00 灰度）",
        "小版本走周四，大版本保持周五",
      ],
      evidence: [
        "现有北极星（版本发布与灰度节奏）：版本灰度推送优先安排在周五 15:00，预留 2 小时观察社区反馈。",
        "近期例会（周一例会纪要）：建议将常规灰度提前到周四 17:00，减少周末值守风险。",
      ],
      answer: null,
      answeredBy: null,
      status: "open",
      createdAt: nowMs - 4 * 3_600_000,
      updatedAt: nowMs - 4 * 3_600_000,
    },
    {
      uid: "clarify-voice-auto-tts",
      pageUid: "wm-leaf-doubao-voice",
      blockUid: "wb-voice-1",
      question:
        "豆包语音回复朗读范围存在分歧：先前习惯「仅语音提问后自动朗读」，最近一次配置调整提到「所有对话回复自动使用豆包 V3 音色朗读」。希望怎么保留？",
      options: [
        "采用全部回复自动朗读",
        "保留仅语音提问后朗读",
        "按办公与居家场景手动切换",
      ],
      evidence: [
        "原记录（豆包流式语音识别与播报偏好）：办公期间默认仅在语音输入后触发朗读。",
        "最新线索（语音设置草稿）：开启豆包 V3 音色后希望边看代码边听完整回复。",
      ],
      answer: null,
      answeredBy: null,
      status: "open",
      createdAt: nowMs - 9 * 3_600_000,
      updatedAt: nowMs - 9 * 3_600_000,
    },
  ];

  const journal: WikiJournalItemDto[] = [
    {
      seq: 48,
      batchId: "wm-batch-48",
      createdAt: nowMs - 4 * 3_600_000,
      actor: "agent:hermes",
      provider: "deepseek",
      model: "deepseek-flash",
      summary: "从周一例会记录中发现灰度窗口冲突，生成 1 条「等你决定」待拍板项。",
      counts: { created: 1, updated: 0, superseded: 0, pages: 1 },
    },
    {
      seq: 47,
      batchId: "wm-batch-47",
      createdAt: nowMs - 14 * 3_600_000,
      actor: "agent:hermes",
      provider: "deepseek",
      model: "deepseek-flash",
      summary: "沉淀豆包流式识别与 V3 朗读配置经验，更新旧版离线语音习惯。",
      counts: { created: 2, updated: 1, superseded: 1, pages: 2 },
    },
    {
      seq: 46,
      batchId: "wm-batch-46",
      createdAt: nowMs - 2 * dayMs,
      actor: "human",
      provider: null,
      model: null,
      summary: "将「产品验收与诚实边界」固定为北极星规则，并补充桌面操控安全边界。",
      counts: { created: 1, updated: 2, superseded: 0, pages: 2 },
    },
    {
      seq: 45,
      batchId: "wm-batch-45",
      createdAt: nowMs - 5 * dayMs,
      actor: "agent:hermes",
      provider: "deepseek",
      model: "deepseek-flash",
      summary: "归档 MCP 按工具裁剪省流规则与官方技能静态安全扫描流程。",
      counts: { created: 4, updated: 1, superseded: 1, pages: 3 },
    },
  ];

  const activityBuckets: WikiActivityBucketDto[] = Array.from({ length: 92 }, (_, idx) => {
    const dayDate = new Date(nowMs - (91 - idx) * dayMs);
    const day = dayDate.toISOString().slice(0, 10);
    if (idx < 50) {
      return { day, ops: 0, created: 0, superseded: 0, human: 0, migration: 0 };
    }
    const activeIdx = idx - 50;
    const isMigration = activeIdx === 0;
    const ops = isMigration ? 14 : (activeIdx % 4 === 0 ? 5 : activeIdx % 2 === 0 ? 3 : 1);
    return {
      day,
      ops,
      created: Math.max(1, ops - 1),
      superseded: activeIdx % 7 === 0 ? 1 : 0,
      human: activeIdx % 5 === 0 ? 1 : 0,
      migration: isMigration ? 12 : 0,
    };
  });

  const milestones: WikiMilestoneDto[] = [
    { id: "first_light", unlockedAt: firstAt, targetPageUid: "wm-ns-writing" },
    { id: "north_star", unlockedAt: nowMs - 38 * dayMs, targetPageUid: "wm-ns-product" },
    { id: "first_web", unlockedAt: nowMs - 34 * dayMs, targetPageUid: "wm-hub-desktop" },
    { id: "first_mention", unlockedAt: nowMs - 26 * dayMs, targetPageUid: "wm-leaf-mcp-filtering" },
    { id: "first_evolution", unlockedAt: nowMs - 22 * dayMs, targetPageUid: "wm-leaf-export-redact" },
    { id: "first_sovereignty", unlockedAt: nowMs - 15 * dayMs, targetPageUid: "wm-ns-release" },
    { id: "hundred_facts", unlockedAt: null, targetPageUid: null },
    { id: "ninety_days", unlockedAt: null, targetPageUid: null },
  ];

  return {
    epoch,
    seq: 48,
    firstAt,
    companionDays: 42,
    atlasSessions: 36,
    humanDecisions: 5,
    humanOps: 11,
    migrationAwakened: true,
    optedOut: false,
    providerActive: true,
    builtinMemoryDisabled: true,
    pages,
    blocks,
    links: Array.from(linkMap.values()),
    clarifyItems,
    journal,
    activityBuckets,
    milestones,
    maintenance: {
      taskKey: "wander_wiki_maintain",
      autonomyMode: "auto",
      lastRunAt: nowMs - 28 * 60_000,
      lastProvider: "deepseek",
      lastModel: "deepseek-flash",
      lastStatus: "ok",
    },
    undoStack: [],
  };
}
