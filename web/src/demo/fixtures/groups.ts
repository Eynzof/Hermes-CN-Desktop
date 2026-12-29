import type {
  GroupDriverStatus,
  GroupRoom,
  GroupRoomContext,
  GroupRoomEvent,
} from "@hermes/protocol";

export interface DemoGroupRoomState {
  room: GroupRoom;
  context: GroupRoomContext;
  driver_status: GroupDriverStatus;
  events: GroupRoomEvent[];
}

export function createDemoGroups(nowSec: number): DemoGroupRoomState[] {
  const t = (minsAgo: number) => nowSec - minsAgo * 60;

  const launchRoom: GroupRoom = {
    room_id: "demo-room-launch",
    name: "新版本上线检查清单",
    members: [
      {
        member_id: "visual-advisor",
        profile: "visual-advisor",
        handle: "product-pm",
        display_name: "产品经理",
        target: { kind: "local", profile: "visual-advisor" },
      },
      {
        member_id: "desktop-dev",
        profile: "desktop-dev",
        handle: "desktop-dev",
        display_name: "全栈研发",
        target: { kind: "local", profile: "desktop-dev" },
      },
      {
        member_id: "office-ops",
        profile: "office-ops",
        handle: "office-ops",
        display_name: "品牌文案",
        target: { kind: "local", profile: "office-ops" },
      },
    ],
    authority_gateway_id: "demo-gateway",
    revision: 4,
    created_at: t(420),
    updated_at: t(18),
    disbanded_at: null,
    latest_seq: 7,
  };

  const launchEvents: GroupRoomEvent[] = [
    {
      room_id: launchRoom.room_id,
      seq: 1,
      event_id: "evt-launch-1",
      kind: "message.user",
      actor: { kind: "user", id: "demo-user", display_name: "我" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-launch-1",
        text: "这周五准备发 Hermes 中文社区桌面版 v1.0.10，请三位按顺序过一遍「新版本上线检查清单」：研发验收、宣发文案配图、以及需要拍板的发布窗口。",
      },
      created_at: t(52),
    },
    {
      room_id: launchRoom.room_id,
      seq: 2,
      event_id: "evt-launch-2",
      kind: "message.member",
      actor: { kind: "member", id: "visual-advisor", profile: "visual-advisor", display_name: "产品经理" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-launch-1",
        member_id: "visual-advisor",
        text: "收到，我先拉齐本次上线的 4 项硬门槛：\n1. 离线演示模式零网络、零落盘且冷启动包增量 0 KB；\n2. ⌘⇧E 对话脱敏导出单测全绿；\n3. 公众号 / 朋友圈 / 社群 FAQ 三版本文案定稿，并说明「图片理解与生图成熟，视频生成暂不虚构」；\n4. 16:9 宣传封面配图验收通过。\n\n@desktop-dev 请先同步代码与构建检查结果。",
      },
      created_at: t(48),
    },
    {
      room_id: launchRoom.room_id,
      seq: 3,
      event_id: "evt-launch-3",
      kind: "message.member",
      actor: { kind: "member", id: "desktop-dev", profile: "desktop-dev", display_name: "全栈研发" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-launch-1",
        member_id: "desktop-dev",
        text: "研发侧已核验完成：\n- `session-export.ts` 与 `export-shortcut.ts` 新增 12 条单测全部通过，路径脱敏覆盖 macOS / Windows 绝对路径；\n- 离线演示模式走独立懒加载分包 `demo-sandbox`，主入口 0 KB 增量；\n- 交互预览页已发布到产物库：[桌面端快捷键与脱敏导出交互预览](/artifacts?slug=desktop-export-preview)。\n\n@office-ops 文案和配图那边就绪了吗？",
      },
      created_at: t(39),
    },
    {
      room_id: launchRoom.room_id,
      seq: 4,
      event_id: "evt-launch-4",
      kind: "message.member",
      actor: { kind: "member", id: "office-ops", profile: "office-ops", display_name: "品牌文案" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-launch-1",
        member_id: "office-ops",
        text: "宣发与办公素材已全部备齐：\n- 三版本文案已按平实短句风格润色并入库：[v1.0.10 发版宣发文案（三版本）](/artifacts?slug=release-copy-pack)；\n- 16:9 暗色高对比封面图已完成初稿诊断并重绘输出：[v1.0.10 发版宣传封面配图](/artifacts?slug=launch-cover-poster)；\n- 社群 FAQ 里已明确写清当前仅支持读图与生图、不做虚假视频生成宣传。",
      },
      created_at: t(31),
    },
    {
      room_id: launchRoom.room_id,
      seq: 5,
      event_id: "evt-launch-5",
      kind: "message.user",
      actor: { kind: "user", id: "demo-user", display_name: "我" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-launch-1",
        text: "不错，灰度推送窗口定在周五 15:00 还是 18:00？给个建议并把剩余待办挂到看板。",
      },
      created_at: t(25),
    },
    {
      room_id: launchRoom.room_id,
      seq: 6,
      event_id: "evt-launch-6",
      kind: "message.member",
      actor: { kind: "member", id: "desktop-dev", profile: "desktop-dev", display_name: "全栈研发" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-launch-1",
        member_id: "desktop-dev",
        text: "建议选 **周五 15:00**：留出 2 小时工作时段盯用户反馈和下载镜像校验，避免下班点发版无人值守。",
      },
      created_at: t(21),
    },
    {
      room_id: launchRoom.room_id,
      seq: 7,
      event_id: "evt-launch-7",
      kind: "message.member",
      actor: { kind: "member", id: "visual-advisor", profile: "visual-advisor", display_name: "产品经理" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-launch-1",
        member_id: "visual-advisor",
        text: "结论汇总：\n- [x] 研发单测与分包校验通过\n- [x] 三版本宣发文案与 16:9 封面配图就绪\n- [ ] 唯一待拍板项：确认 **周五 15:00** 灰度窗口（已在看板标为待确认卡片）\n\n随时在下方输入新问题，体验多智能体群聊接力回复。",
      },
      created_at: t(18),
    },
  ];

  const weeklyRoom: GroupRoom = {
    room_id: "demo-room-weekly",
    name: "日常办公与内容排期",
    members: [
      {
        member_id: "office-ops",
        profile: "office-ops",
        handle: "office-ops",
        display_name: "文案与周报专员",
        target: { kind: "local", profile: "office-ops" },
      },
      {
        member_id: "visual-advisor",
        profile: "visual-advisor",
        handle: "visual-advisor",
        display_name: "视觉配图顾问",
        target: { kind: "local", profile: "visual-advisor" },
      },
    ],
    authority_gateway_id: "demo-gateway",
    revision: 2,
    created_at: t(1_440),
    updated_at: t(140),
    disbanded_at: null,
    latest_seq: 3,
  };

  const weeklyEvents: GroupRoomEvent[] = [
    {
      room_id: weeklyRoom.room_id,
      seq: 1,
      event_id: "evt-weekly-1",
      kind: "message.user",
      actor: { kind: "user", id: "demo-user", display_name: "我" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-weekly-1",
        text: "把周一例会的待办和本周社区反馈整理一下，配一张清爽的周报封面。",
      },
      created_at: t(150),
    },
    {
      room_id: weeklyRoom.room_id,
      seq: 2,
      event_id: "evt-weekly-2",
      kind: "message.member",
      actor: { kind: "member", id: "office-ops", profile: "office-ops", display_name: "文案与周报专员" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-weekly-1",
        member_id: "office-ops",
        text: "已整理完 4 项会议行动项并生成交互周报看板：[本周运营与办公周报数据看板](/artifacts?slug=weekly-ops-dashboard)。本周社群平均响应缩短到了 14 分钟。",
      },
      created_at: t(145),
    },
    {
      room_id: weeklyRoom.room_id,
      seq: 3,
      event_id: "evt-weekly-3",
      kind: "message.member",
      actor: { kind: "member", id: "visual-advisor", profile: "visual-advisor", display_name: "视觉配图顾问" },
      authority_epoch: 1,
      payload: {
        thread_id: "evt-weekly-1",
        member_id: "visual-advisor",
        text: "版式规范已同步：[16:9 宣传海报安全区与对比度版式图](/artifacts?slug=brand-visual-spec)，后续周报长图都按这套间距和对比度出图。",
      },
      created_at: t(140),
    },
  ];

  const idleDriver: GroupDriverStatus = {
    running: true,
    working: false,
    blocked: false,
    counts: { queued: 0, running: 0, failed: 0 },
    pending_actions: [],
    member_activity: [],
    last_error: null,
    max_rounds: 6,
    max_continues: 3,
    routing_modes: ["everyone", "lead", "auto"],
  };

  return [
    {
      room: launchRoom,
      context: {
        purpose: "围绕 Hermes 中文社区桌面版 v1.0.10 完成上线前研发、文案、视觉三方核对。",
        notes: "发版口径严格诚实：图片理解与图片生成能力已就绪，视频生成不虚构。",
        routing: "lead",
        lead_member_id: "visual-advisor",
      },
      driver_status: { ...idleDriver },
      events: launchEvents,
    },
    {
      room: weeklyRoom,
      context: {
        purpose: "每周例会纪要汇总、公众号与社群排期及配图对齐。",
        notes: "每周五 17:00 自动出周报草稿。",
        routing: "auto",
        lead_member_id: "",
      },
      driver_status: { ...idleDriver },
      events: weeklyEvents,
    },
  ];
}
