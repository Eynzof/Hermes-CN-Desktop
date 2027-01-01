export interface DemoWikiPageSeed {
  uid: string;
  title: string;
  kind: "rule" | "hub" | "topic" | "entity";
  parentUid?: string | null;
  pinned?: boolean;
  summary: string;
  aliases?: string[];
  daysAgo: number;
  blocks: Array<{
    uid: string;
    text: string;
    sessionId?: string;
    superseded?: { oldUid: string; oldText: string; slot: string; oldDaysAgo: number };
  }>;
}

export const DEMO_WIKI_PAGE_SEEDS: readonly DemoWikiPageSeed[] = [
  // Ring-0: 3 North Star rules (pinned)
  {
    uid: "wm-ns-writing",
    title: "沟通与文档写作原则",
    kind: "rule",
    pinned: true,
    summary: "结论先行、短句拆清取舍，方案与对外通告保持平实工程语气。",
    aliases: ["写作风格", "宣发口径"],
    daysAgo: 42,
    blocks: [
      {
        uid: "wb-writing-1",
        text: "汇报和文档一律先给结论，再用 3 到 5 条短句拆清背景、取舍和下一步，避免堆砌营销修饰词。",
        sessionId: "demo-office-copy",
      },
      {
        uid: "wb-writing-2",
        text: "面向社区的发版说明必须区分「已上线能力」与「暂未支持边界」，参考 [[读图与生图能力说明口径]] 与 [[产物库沉淀与版本归档习惯]]。",
        sessionId: "demo-office-copy",
      },
    ],
  },
  {
    uid: "wm-ns-product",
    title: "产品验收与诚实边界",
    kind: "rule",
    pinned: true,
    summary: "任何可见界面改动先过真实渲染自检，不夸大或虚构未完备能力。",
    aliases: ["产品边界", "交付底线"],
    daysAgo: 40,
    blocks: [
      {
        uid: "wb-product-1",
        text: "桌面端与网页演示涉及可见改动时，交付前必须完成真渲染目视核验，确认无空白状态、无文字重叠与无横向溢出，配合 [[页面排版与主题色彩令牌]]。",
        sessionId: "demo-dev-feature",
      },
      {
        uid: "wb-product-2",
        text: "能力边界说明坚持诚实原则：图片理解与图片生成已稳定可用，视频生成仍未完备时必须直接告知用户，详见 [[读图与生图能力说明口径]]。",
        sessionId: "demo-visual-cover",
      },
    ],
  },
  {
    uid: "wm-ns-release",
    title: "版本发布与灰度节奏",
    kind: "rule",
    pinned: true,
    summary: "小步快跑发版，留出观察窗口并同步核对看板、宣发与回滚方案。",
    aliases: ["发版窗口", "灰度规范"],
    daysAgo: 38,
    blocks: [
      {
        uid: "wb-release-1",
        text: "版本灰度推送优先安排在周五 15:00，预留 2 小时观察社区反馈与镜像校验，并同步更新 [[任务看板列流转与阻塞标记]]。",
        sessionId: "demo-office-meeting",
        superseded: {
          oldUid: "wb-release-1-old",
          oldText: "早期版本一般在周五晚间 20:00 后直接全量发布，未单独预留两小时灰度观察期。",
          slot: "release_window",
          oldDaysAgo: 36,
        },
      },
      {
        uid: "wb-release-2",
        text: "每次发布前由研发、文案与视觉三方核对检查清单，关联 [[桌面端研发与工程规范]] 和 [[周五周报汇总与关键指标]]。",
        sessionId: "demo-office-meeting",
      },
    ],
  },

  // Ring-1: 5 Domain Hubs
  {
    uid: "wm-hub-desktop",
    title: "桌面端研发与工程规范",
    kind: "hub",
    summary: "桌面端架构分层、组件样式约束、脱敏导出与离线沙箱的长期技术沉淀。",
    aliases: ["桌面端工程", "前端规范"],
    daysAgo: 37,
    blocks: [
      {
        uid: "wb-hub-desktop-1",
        text: "桌面端以 React、TypeScript 与 Tauri 为核心，所有界面改动受 [[前端组件与状态分层约定]] 和 [[页面排版与主题色彩令牌]] 约束。",
        sessionId: "demo-dev-feature",
      },
      {
        uid: "wb-hub-desktop-2",
        text: "演示环境采用纯内存零写入架构，见 [[离线演示模式与零写入沙箱]]，对外分享默认走 [[对话导出脱敏与路径保护]]。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-hub-workflow",
    title: "例会协同与看板节奏",
    kind: "hub",
    summary: "周一例会拆解、任务看板流转、周五周报与产物归档的标准协作闭环。",
    aliases: ["团队协同", "办公流程"],
    daysAgo: 35,
    blocks: [
      {
        uid: "wb-hub-workflow-1",
        text: "每周节奏从 [[周一例会纪要与行动项拆解]] 开始，任务统一落在 [[任务看板列流转与阻塞标记]]，周五汇总成 [[周五周报汇总与关键指标]]。",
        sessionId: "demo-office-meeting",
      },
      {
        uid: "wb-hub-workflow-2",
        text: "周报、宣发文案与海报终稿全部发布至 [[产物库沉淀与版本归档习惯]]，方便跨会话直接检索和比对版本。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-hub-voice-im",
    title: "语音交互与多端消息接入",
    kind: "hub",
    summary: "豆包流式语音配置、六平台远程派活接入与定时简报投递经验。",
    aliases: ["语音与IM", "远程协作"],
    daysAgo: 31,
    blocks: [
      {
        uid: "wb-hub-voice-im-1",
        text: "日常通勤或外出时，通过 [[飞书与微信日常远程派活]] 和 [[Telegram 机器人白名单与群触发]] 遥控桌面工作台。",
        sessionId: "demo-office-meeting",
      },
      {
        uid: "wb-hub-voice-im-2",
        text: "桌面端语音统一走 [[豆包流式语音识别与播报偏好]]，定时简报配合 [[工作日晨间简报与定时投递]] 自动推送。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-hub-visual",
    title: "视觉设计规范与配图标准",
    kind: "hub",
    summary: "封面配图版式、对比度基线、二维码安全区与视觉能力口径。",
    aliases: ["视觉规范", "配图指南"],
    daysAgo: 29,
    blocks: [
      {
        uid: "wb-hub-visual-1",
        text: "所有活动与版本配图先按 [[活动海报对比度与二维码留白]] 做读图诊断，再套用 [[版本封面暗色高对比版式]] 输出成品。",
        sessionId: "demo-visual-cover",
      },
      {
        uid: "wb-hub-visual-2",
        text: "对外视觉能力说明严格遵循 [[读图与生图能力说明口径]] 和 [[产品验收与诚实边界]]。",
        sessionId: "demo-visual-cover",
      },
    ],
  },
  {
    uid: "wm-hub-tools",
    title: "本地环境与扩展工具链",
    kind: "hub",
    summary: "MCP 工具按需裁剪、官方技能安全审查、全局代理与桌面操控权限管理。",
    aliases: ["工具链", "扩展治理"],
    daysAgo: 27,
    blocks: [
      {
        uid: "wb-hub-tools-1",
        text: "扩展接入坚持最小权限原则：[[MCP 工具按需启停与省流原则]] 控制上下文开销，[[官方技能安全扫描与锁定规则]] 防范提示词篡改。",
        sessionId: "demo-dev-feature",
      },
      {
        uid: "wb-hub-tools-2",
        text: "联网与系统控制分别由 [[全局网络代理与本机回环直连]] 和 [[桌面操控权限与安全拦截边界]] 兜底。",
        sessionId: "demo-dev-feature",
      },
    ],
  },

  // Ring-2: 20 Leaf Pages
  {
    uid: "wm-leaf-react-arch",
    title: "前端组件与状态分层约定",
    kind: "topic",
    parentUid: "wm-hub-desktop",
    summary: "单文件控制在 800 行内，网络调用统一经由传输层封装。",
    daysAgo: 26,
    blocks: [
      {
        uid: "wb-react-1",
        text: "业务路由拆分到独立子模块，单个 TypeScript 文件保持在 800 行以内，所有接口调用统一通过传输层封装而非裸写 fetch。",
        sessionId: "demo-dev-feature",
      },
      {
        uid: "wb-react-2",
        text: "数据查询按档案名隔离缓存键，切档时自动清理旧状态，关联 [[桌面端研发与工程规范]]。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-css-grid",
    title: "页面排版与主题色彩令牌",
    kind: "topic",
    parentUid: "wm-hub-desktop",
    summary: "遵循 4px 间距网格与语义色令牌，明暗主题自动切换。",
    daysAgo: 25,
    blocks: [
      {
        uid: "wb-css-1",
        text: "组件样式使用 CSS Modules 与全局语义色令牌，禁止写死十六进制颜色，确保明暗主题文字对比度稳定达标。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-export-redact",
    title: "对话导出脱敏与路径保护",
    kind: "rule",
    parentUid: "wm-hub-desktop",
    summary: "导出对外分享的对话 Markdown 时默认替换本机绝对路径与工作区目录。",
    daysAgo: 24,
    blocks: [
      {
        uid: "wb-redact-1",
        text: "导出 Markdown 对话记录时默认开启路径脱敏开关，自动将本机用户目录与仓库绝对路径替换为相对占位符。",
        sessionId: "demo-dev-feature",
        superseded: {
          oldUid: "wb-redact-1-old",
          oldText: "导出对话时原样保留完整绝对路径，分享到社群前需要手动查找替换。",
          slot: "export_redaction",
          oldDaysAgo: 32,
        },
      },
      {
        uid: "wb-redact-2",
        text: "快捷触发入口收拢在 [[跨平台快捷键映射习惯]] 面板内，一键即可生成可外发摘要。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-shortcuts",
    title: "跨平台快捷键映射习惯",
    kind: "topic",
    parentUid: "wm-hub-desktop",
    summary: "使用统一快捷键注册表格式化显示，不在文案中硬编码平台修饰符。",
    daysAgo: 23,
    blocks: [
      {
        uid: "wb-shortcut-1",
        text: "界面上的快捷键提示统一通过平台格式化函数生成，避免把单一系统按键符号硬编码进界面文案。",
        sessionId: "demo-dev-feature",
      },
      {
        uid: "wb-shortcut-2",
        text: "记忆星图隐私遮罩与快捷搜索入口均支持单键触发，演示录屏时可一键隐藏敏感记忆。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-demo-sandbox",
    title: "离线演示模式与零写入沙箱",
    kind: "topic",
    parentUid: "wm-hub-desktop",
    summary: "官网嵌入式交互沙箱全程内存运行，不触碰本机磁盘和真实账号。",
    daysAgo: 21,
    blocks: [
      {
        uid: "wb-sandbox-1",
        text: "交互演示模式隔离了接口请求、实时连接、本地存储与桌面桥接，支持自由体验改配置、解冲突和切换工具，刷新即可重置。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-monday-sync",
    title: "周一例会纪要与行动项拆解",
    kind: "topic",
    parentUid: "wm-hub-workflow",
    summary: "例会后 15 分钟内提炼决议、负责人与截止时间并同步看板。",
    daysAgo: 20,
    blocks: [
      {
        uid: "wb-monday-1",
        text: "周一例会录音或速记整理为三段结构：本周核心目标、按负责人拆分的行动项、需要提前排雷的阻塞依赖。",
        sessionId: "demo-office-meeting",
      },
      {
        uid: "wb-monday-2",
        text: "所有行动项经确认后直接建卡写入 [[任务看板列流转与阻塞标记]]，不再散落在聊天记录里。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-leaf-friday-report",
    title: "周五周报汇总与关键指标",
    kind: "topic",
    parentUid: "wm-hub-workflow",
    summary: "每周五下午自动汇总已完成任务、产物链接与下周重点。",
    daysAgo: 18,
    blocks: [
      {
        uid: "wb-friday-1",
        text: "周五 17:00 由定时任务自动拉取本周看板完成项与社区工单分类，生成一页可读周报草稿并投递飞书日常群，关联 [[工作日晨间简报与定时投递]]。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-leaf-kanban-rules",
    title: "任务看板列流转与阻塞标记",
    kind: "topic",
    parentUid: "wm-hub-workflow",
    summary: "保持「待分拣 → 待开始 → 进行中 → 待复核 → 已完成」五列清晰推进。",
    daysAgo: 17,
    blocks: [
      {
        uid: "wb-kanban-1",
        text: "每张任务卡必须写明负责人和验收标准，超过 24 小时未推进的卡片标为高优先级并在例会上重点同步。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-leaf-doc-archive",
    title: "产物库沉淀与版本归档习惯",
    kind: "topic",
    parentUid: "wm-hub-workflow",
    summary: "长文、交互看板与封面图统一归档到产物库并保留修订版本。",
    daysAgo: 16,
    blocks: [
      {
        uid: "wb-archive-1",
        text: "重要文案、周报 HTML 面板与封面配图统一以产物卡片保存，支持按版本回看修订记录，避免重复翻找聊天历史。",
        sessionId: "demo-office-copy",
      },
    ],
  },
  {
    uid: "wm-leaf-doubao-voice",
    title: "豆包流式语音识别与播报偏好",
    kind: "topic",
    parentUid: "wm-hub-voice-im",
    summary: "使用豆包流式识别与 V3 语音合成，支持凭据预配与延迟探测。",
    aliases: ["豆包语音", "流式朗读"],
    daysAgo: 15,
    blocks: [
      {
        uid: "wb-voice-1",
        text: "语音输入优先开启豆包流式识别，回复朗读默认选用豆包 V3 清晰中文音色，每次更换凭据后先运行延迟探测与本地试听确认连通。",
        sessionId: "demo-office-meeting",
        superseded: {
          oldUid: "wb-voice-1-old",
          oldText: "之前桌面端仅使用本地离线识别搭配系统自带基础朗读，中文标点断句经常偏硬。",
          slot: "voice_provider",
          oldDaysAgo: 28,
        },
      },
      {
        uid: "wb-voice-2",
        text: "当前版本语音页聚焦流式识别、V3 播报、实时凭据预配、延迟探测与试听，不在对话栏强行开启实验性双向通话条。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-leaf-im-channels",
    title: "飞书与微信日常远程派活",
    kind: "topic",
    parentUid: "wm-hub-voice-im",
    summary: "飞书群承接周报与研发通知，微信用于外出时随手远程发指令。",
    daysAgo: 14,
    blocks: [
      {
        uid: "wb-im-1",
        text: "飞书主通道绑定「产品与运营日常群」，默认采用配对审批策略，陌生人私聊不自动放行。",
        sessionId: "demo-office-meeting",
      },
      {
        uid: "wb-im-2",
        text: "微信通道用于下班路上或差旅途中随手派发资料整理与代码检查任务，结果直接回传原窗口。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-leaf-telegram-bot",
    title: "Telegram 机器人白名单与群触发",
    kind: "topic",
    parentUid: "wm-hub-voice-im",
    summary: "Telegram 走数字 ID 白名单与群内 @ 触发，按需沿用全局代理。",
    daysAgo: 12,
    blocks: [
      {
        uid: "wb-tg-1",
        text: "Telegram 机器人开启纯数字用户 ID 白名单与「群聊仅在被提及时回复」，网络出站默认继承 [[全局网络代理与本机回环直连]]。",
        sessionId: "demo-dev-feature",
        superseded: {
          oldUid: "wb-tg-1-old",
          oldText: "初测阶段曾临时开放所有 Telegram 私聊并单独配置静态代理地址。",
          slot: "telegram_policy",
          oldDaysAgo: 22,
        },
      },
    ],
  },
  {
    uid: "wm-leaf-cron-digest",
    title: "工作日晨间简报与定时投递",
    kind: "topic",
    parentUid: "wm-hub-voice-im",
    summary: "工作日 08:30 自动整理行业动态并推送主通道，周末免打扰。",
    daysAgo: 11,
    blocks: [
      {
        uid: "wb-cron-1",
        text: "每日 08:30 行业简报仅在周一至周五触发，去重提炼 5 条重点后投递到 [[飞书与微信日常远程派活]] 设定的主通道。",
        sessionId: "demo-office-meeting",
      },
    ],
  },
  {
    uid: "wm-leaf-poster-layout",
    title: "活动海报对比度与二维码留白",
    kind: "rule",
    parentUid: "wm-hub-visual",
    summary: "主标题对比度不低于 10:1，二维码四周保留不少于 16px 安全留白。",
    daysAgo: 10,
    blocks: [
      {
        uid: "wb-poster-1",
        text: "审查活动海报时重点核对三项：主副标题字号拉开层级、正文对比度达标、二维码四周保留至少 16px 纯色留白确保手机一眼可扫。",
        sessionId: "demo-visual-cover",
      },
    ],
  },
  {
    uid: "wm-leaf-cover-style",
    title: "版本封面暗色高对比版式",
    kind: "topic",
    parentUid: "wm-hub-visual",
    summary: "版本宣发封面统一使用 16:9 暗色底板与高对比核心要点排版。",
    daysAgo: 9,
    blocks: [
      {
        uid: "wb-cover-1",
        text: "桌面端发版封面统一 16:9 比例，深色底板配清爽亮色核心标题，单图信息点不超过 3 个，关联 [[活动海报对比度与二维码留白]]。",
        sessionId: "demo-visual-cover",
        superseded: {
          oldUid: "wb-cover-1-old",
          oldText: "旧封面尝试过浅灰渐变背景配小字功能清单，在公众号信息流缩略图里辨识度偏弱。",
          slot: "cover_style",
          oldDaysAgo: 25,
        },
      },
    ],
  },
  {
    uid: "wm-leaf-vision-honesty",
    title: "读图与生图能力说明口径",
    kind: "rule",
    parentUid: "wm-hub-visual",
    summary: "清楚界定图片理解、封面生成与视频生成的真实支持现状。",
    daysAgo: 8,
    blocks: [
      {
        uid: "wb-vision-1",
        text: "向用户和社区介绍多模态能力时，明确说明图片理解与图片生成现网已稳定可用，视频生成暂不虚构也不承诺上线日期。",
        sessionId: "demo-visual-cover",
      },
    ],
  },
  {
    uid: "wm-leaf-mcp-filtering",
    title: "MCP 工具按需启停与省流原则",
    kind: "topic",
    parentUid: "wm-hub-tools",
    summary: "按服务粒度关闭用不到的写入或破坏性 MCP 工具，节省每轮上下文 Token。",
    aliases: ["MCP 裁剪", "工具过滤"],
    daysAgo: 7,
    blocks: [
      {
        uid: "wb-mcp-1",
        text: "接入 GitHub、文件系统和飞书文档等 MCP 服务后，按单个工具开关停用低频写入操作，每轮对话可稳定节省约 30% 工具描述上下文。",
        sessionId: "demo-dev-feature",
        superseded: {
          oldUid: "wb-mcp-1-old",
          oldText: "最初接入 MCP 服务时默认暴露全部工具定义，导致日常简单问答也附带大量冗余 schema。",
          slot: "mcp_filtering",
          oldDaysAgo: 19,
        },
      },
      {
        uid: "wb-mcp-2",
        text: "只读检索类高频工具可固定常驻，其余按需加载，减少误触发风险。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-skills-review",
    title: "官方技能安全扫描与锁定规则",
    kind: "rule",
    parentUid: "wm-hub-tools",
    summary: "安装任何官方或社区技能前先看源码与静态安全扫描报告，关键工程技能加锁保护。",
    aliases: ["技能审查", "安全扫描"],
    daysAgo: 6,
    blocks: [
      {
        uid: "wb-skills-1",
        text: "从官方技能库启用新技能前，在审阅弹窗查看 SKILL.md 与附属脚本，并确认静态安全扫描结论后再安装。",
        sessionId: "demo-dev-feature",
      },
      {
        uid: "wb-skills-2",
        text: "研发代码审查等核心技能启用「防自动改写锁定」，防止对话过程中被助手意外覆盖规则。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-network-proxy",
    title: "全局网络代理与本机回环直连",
    kind: "topic",
    parentUid: "wm-hub-tools",
    summary: "桌面端与内置内核共享全局代理策略，127.0.0.1 与内网地址始终强制直连。",
    aliases: ["网络代理", "回环直连"],
    daysAgo: 4,
    blocks: [
      {
        uid: "wb-proxy-1",
        text: "日常默认开启「跟随系统」代理模式，需要排查外网连通性时可在连接设置页对 DuckDuckGo 与模型接口做即时探测。",
        sessionId: "demo-dev-feature",
      },
      {
        uid: "wb-proxy-2",
        text: "本机回环地址与局域网模型服务自动绕过代理，防止开启系统代理后误伤本地网关通信。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
  {
    uid: "wm-leaf-computer-use",
    title: "桌面操控权限与安全拦截边界",
    kind: "topic",
    parentUid: "wm-hub-tools",
    summary: "开启桌面操控前校验辅助功能与录屏权限，危险系统组合键默认硬拦截。",
    aliases: ["桌面操控", "CuaDriver"],
    daysAgo: 2,
    blocks: [
      {
        uid: "wb-cua-1",
        text: "使用桌面操控驱动前先在权限页确认辅助功能与屏幕录制均已授予，默认保持智能审批，锁屏与高危终端输入由驱动层硬拦截。",
        sessionId: "demo-dev-feature",
      },
    ],
  },
];
