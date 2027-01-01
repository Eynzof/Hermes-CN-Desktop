/**
 * 内置 Skill 的中文翻译表。
 *
 * 后端 `/api/skills` 返回的 name / description 是上游英文。这里在 UI 层
 * 叠一层中文展示，方便中文用户快速理解。键是上游 `name` 字段，未命中
 * 时回退到原文。
 *
 * 翻译来自 SKILL.md 的 description 字段，做了二次润色 — 不是机翻直出。
 * 类目翻译在 `categoryTranslations` 里。
 */

import { optionalSkillTranslations } from "./skill-translations-optional";

export interface SkillTranslation {
  /** 中文展示名 */
  displayName: string;
  /** 中文描述。比 SKILL.md 的英文 description 更可读。 */
  description: string;
}

export const categoryTranslations: Record<string, string> = {
  apple: "苹果生态",
  "autonomous-ai-agents": "自治 Agent",
  blockchain: "区块链",
  communication: "通讯协作",
  creative: "创意制作",
  curated: "精选技能",
  "data-science": "数据科学",
  databases: "数据库",
  desktop: "桌面操控",
  devops: "运维 / DevOps",
  dogfood: "产品自测",
  email: "邮件",
  finance: "金融财务",
  gaming: "游戏",
  general: "通用",
  github: "GitHub",
  health: "健康",
  leisure: "生活",
  mcp: "MCP",
  media: "音视频",
  mlops: "ML 运维",
  "note-taking": "笔记",
  payments: "支付",
  productivity: "效率工具",
  "red-teaming": "红队 / 越狱",
  research: "研究 / 资料",
  security: "安全",
  "smart-home": "智能家居",
  "social-media": "社交媒体",
  "software-development": "软件开发",
  testing: "测试",
  web: "网页与抓取",
  "web-development": "Web 开发",
  other: "其他",
};

export const skillTranslations: Record<string, SkillTranslation> = {
  // —— apple ——
  "apple-notes": {
    displayName: "Apple Notes 备忘录",
    description: "通过 memo CLI 管理 Apple 备忘录：新建、检索、编辑。",
  },
  "apple-reminders": {
    displayName: "Apple 提醒事项",
    description: "通过 remindctl 管理 Apple 提醒事项：添加、列出、完成。",
  },
  findmy: {
    displayName: "查找我的设备",
    description: "在 macOS 上通过 FindMy.app 追踪 Apple 设备 / AirTag。",
  },
  imessage: {
    displayName: "iMessage 收发",
    description: "在 macOS 上通过 imsg CLI 收发 iMessage / SMS。",
  },

  // —— autonomous-ai-agents ——
  "claude-code": {
    displayName: "Claude Code 代写",
    description: "委托 Claude Code CLI 完成代码任务（功能开发、PR）。",
  },
  "computer-use": {
    displayName: "桌面操控（Computer Use）",
    description: "在后台直接操控桌面应用与界面，不抢占光标或焦点，遇到关键信号时再提醒用户。",
  },
  codex: {
    displayName: "Codex 代写",
    description: "委托 OpenAI Codex CLI 完成代码任务：功能、重构、PR 审查、批量修复。需要 codex CLI 和 git 仓库。",
  },
  dsh: {
    displayName: "DeepSeek Harness 代写",
    description: "委托 DeepSeek Harness (dsh) CLI 完成代码任务（功能开发、重构、PR 审查）。",
  },
  "antigravity-cli": {
    displayName: "Antigravity CLI (AGY) 代写",
    description: "委托 Google Antigravity CLI (agy) 开发功能、重构代码或审查变更。",
  },
  "gemini-cli": {
    displayName: "Gemini CLI 代写",
    description: "委托 Google Gemini CLI 完成代码任务（功能开发、重构、PR 审查）。",
  },
  "hermes-agent": {
    displayName: "Hermes Agent 自身",
    description: "配置、扩展或为 Hermes Agent 贡献代码。",
  },
  opencode: {
    displayName: "OpenCode 代写",
    description: "委托 OpenCode CLI 完成代码任务（功能开发、PR 审查）。",
  },
  pi: {
    displayName: "Pi Coding Agent 代写",
    description: "委托 Pi Coding Agent (pi) 完成代码开发、重构与多模型编程任务。",
  },
  zcode: {
    displayName: "Z Code 代写",
    description: "委托智谱 Z Code CLI 完成代码开发、重构与问题排查。",
  },
  "qwen-code": {
    displayName: "Qwen Code 代写",
    description: "委托阿里通义千问 Qwen Code CLI 完成代码开发、重构与审查。",
  },
  "kimi-code": {
    displayName: "Kimi Code CLI 代写",
    description: "委托月之暗面 Kimi Code CLI 处理长上下文代码库理解与开发任务。",
  },
  qoder: {
    displayName: "Qoder CLI 代写",
    description: "委托阿里云 Qoder CLI (qodercli) 完成功能开发与代码修改。",
  },
  codebuddy: {
    displayName: "CodeBuddy CLI 代写",
    description: "委托腾讯云 CodeBuddy CLI 完成代码编写、调试与审查任务。",
  },
  traecli: {
    displayName: "TRAE CLI 代写",
    description: "委托字节跳动 TRAE CLI (traecli) 执行非交互式代码开发与审查。",
  },
  mcode: {
    displayName: "MiniMax Code CLI 代写",
    description: "委托 MiniMax Code CLI (mcode) 完成功能开发与代码重构。",
  },
  "cursor-agent": {
    displayName: "Cursor CLI 代写",
    description: "委托 Cursor CLI (cursor-agent) 完成代码开发、修复与重构任务。",
  },
  "swarm-it": {
    displayName: "蜂群并行协作",
    description: "将复杂任务拆分给多个子任务并行处理，并汇总各自结果。",
  },

  // —— creative ——
  "architecture-diagram": {
    displayName: "架构示意图",
    description: "生成深色主题的 SVG 架构图 / 云图 / 基础设施图（HTML 输出）。",
  },
  "ascii-art": {
    displayName: "ASCII 字符艺术",
    description: "使用 pyfiglet、cowsay、boxes、image-to-ascii 生成字符艺术。",
  },
  "ascii-video": {
    displayName: "ASCII 视频",
    description: "把视频 / 音频转换成彩色 ASCII MP4 / GIF。",
  },
  "baoyu-comic": {
    displayName: "宝玉风格漫画",
    description: "宝玉风格的针织漫画生成。",
  },
  "baoyu-infographic": {
    displayName: "宝玉风格信息图",
    description: "宝玉风格的信息图（infographic）生成。",
  },
  "claude-design": {
    displayName: "Claude 设计稿",
    description: "通过 Claude 生成设计稿与 UI 草图。",
  },
  comfyui: {
    displayName: "ComfyUI 工作流",
    description: "用 ComfyUI 节点工作流跑图像生成。",
  },
  ideation: {
    displayName: "创意发散",
    description: "结构化的创意发散：产品、功能、命名、海报。",
  },
  "design-md": {
    displayName: "Markdown 设计稿",
    description: "把设计稿写成结构化 Markdown，便于交付与版本管理。",
  },
  excalidraw: {
    displayName: "Excalidraw 手绘图",
    description: "生成 Excalidraw 风格的手绘示意图。",
  },
  humanizer: {
    displayName: "AI 文本去机感",
    description: "把 AI 生成的文本改写得更像人写。",
  },
  "manim-video": {
    displayName: "Manim 数学动画",
    description: "用 Manim 生成数学公式 / 教学动画。",
  },
  p5js: {
    displayName: "p5.js 创意编程",
    description: "用 p5.js 生成创意代码（视觉、动画、互动）。",
  },
  "pixel-art": {
    displayName: "像素画",
    description: "生成像素艺术风格的图片。",
  },
  "popular-web-designs": {
    displayName: "流行网页设计",
    description: "参考主流网站风格生成网页设计稿。",
  },
  pretext: {
    displayName: "PreText 学术排版",
    description: "用 PreText 排版数学 / 学术文档。",
  },
  sketch: {
    displayName: "Sketch 草图",
    description: "生成 Sketch 风格的设计草图。",
  },
  "songwriting-and-ai-music": {
    displayName: "AI 词曲创作",
    description: "AI 词曲生成、配器、demo 制作。",
  },
  "touchdesigner-mcp": {
    displayName: "TouchDesigner",
    description: "通过 MCP 控制 TouchDesigner 实时视觉。",
  },

  // —— data-science ——
  "jupyter-live-kernel": {
    displayName: "Jupyter 实时内核",
    description: "通过 hamelnb 的实时 Jupyter 内核迭代式跑 Python。",
  },

  // —— devops ——
  "kanban-orchestrator": {
    displayName: "看板调度器",
    description: "拆解任务 + 角色分工的调度 playbook，给 orchestrator-style 项目用。",
  },
  "kanban-worker": {
    displayName: "看板工作者",
    description: "Hermes Kanban worker 的常见坑、示例与边界场景。",
  },
  "sdlc-review": {
    displayName: "看板交付评审（SDLC）",
    description: "独立核验看板交付成果与测试证据，决定通过、退回修改或升级处理。",
  },
  "webhook-subscriptions": {
    displayName: "Webhook 订阅",
    description: "为外部系统配置 / 调试 webhook 订阅。",
  },

  // —— email ——
  "email-inbox-triage": {
    displayName: "收件箱分诊与起草",
    description: "按优先级梳理邮件会话，筛出需要关注的事项并安全起草回复草稿。",
  },
  himalaya: {
    displayName: "Himalaya 邮件",
    description: "用 Himalaya CLI 在终端收发 IMAP / SMTP 邮件。",
  },

  // —— gaming ——
  "minecraft-modpack-server": {
    displayName: "Minecraft 模组服务器",
    description: "搭建模组化 Minecraft 服务器（CurseForge、Modrinth）。",
  },
  "pokemon-player": {
    displayName: "宝可梦自动游玩",
    description: "通过无头模拟器 + 内存读取自动游玩宝可梦。",
  },

  // —— github ——
  github: {
    displayName: "GitHub 工作流",
    description: "通过 gh CLI 一站式处理 GitHub 鉴权、Issue、PR 生命周期、代码审查与仓库管理。",
  },
  "codebase-inspection": {
    displayName: "代码库审查",
    description: "用 pygount 检查代码库：行数、语言占比、复杂度。",
  },
  "github-auth": {
    displayName: "GitHub 鉴权",
    description: "GitHub 鉴权配置：HTTPS token、SSH key、gh CLI 登录。",
  },
  "github-code-review": {
    displayName: "GitHub Code Review",
    description: "在 GitHub PR 上做代码审查 的标准流程与建议。",
  },
  "github-issues": {
    displayName: "GitHub Issue 管理",
    description: "Issue 创建、分类、检索、批量操作。",
  },
  "github-pr-workflow": {
    displayName: "GitHub PR 流程",
    description: "PR 工作流：创建、审查、合并、cherry-pick。",
  },
  "github-repo-management": {
    displayName: "GitHub 仓库管理",
    description: "仓库设置、分支保护、协作者管理、release 发布。",
  },

  // —— leisure ——
  "find-nearby": {
    displayName: "附近的店",
    description: "用 OpenStreetMap 找附近的餐厅 / 咖啡厅 / 酒吧 / 药店。支持坐标 / 地址输入。",
  },

  // —— mcp ——
  mcporter: {
    displayName: "mcporter CLI",
    description: "用 mcporter CLI 列举、配置、鉴权、直接调用 MCP server / tool（HTTP 或 stdio）。",
  },
  "native-mcp": {
    displayName: "原生 MCP 客户端",
    description: "MCP 客户端：连接 server、注册 tool（stdio / HTTP）。",
  },

  // —— media ——
  "gif-search": {
    displayName: "GIF 搜索",
    description: "通过 curl + jq 在 Tenor 上搜索 / 下载 GIF。",
  },
  heartmula: {
    displayName: "HeartMuLa 歌曲生成",
    description: "类 Suno 的歌词 + 标签到歌曲生成。",
  },
  songsee: {
    displayName: "音频频谱分析",
    description: "通过 CLI 提取音频频谱与特征：mel、chroma、MFCC。",
  },
  spotify: {
    displayName: "Spotify",
    description: "Spotify 控制：播放、搜索、队列、歌单与设备管理。",
  },
  "youtube-content": {
    displayName: "YouTube 内容提取",
    description: "把 YouTube 字幕转成摘要、推文串或博客文章。",
  },

  // —— mlops ——
  "modal-serverless-gpu": {
    displayName: "Modal 无服务器 GPU",
    description: "无服务器 GPU 平台，按需运行 ML workload，无需自管 GPU 集群。",
  },
  "evaluating-llms-harness": {
    displayName: "LLM 评测套件",
    description: "用 lm-eval-harness 跑 LLM benchmark（MMLU、GSM8K 等）。",
  },
  "weights-and-biases": {
    displayName: "Weights & Biases",
    description: "W&B 实验跟踪：log 指标、artifact、sweep。",
  },
  "huggingface-hub": {
    displayName: "Hugging Face Hub",
    description: "拉取 / 上传 HF 模型与数据集。",
  },
  "gguf-quantization": {
    displayName: "GGUF 量化",
    description: "把模型量化成 GGUF 格式以适配 llama.cpp。",
  },
  guidance: {
    displayName: "Guidance 受控生成",
    description: "用 Guidance 库做受控的 LLM 生成。",
  },
  "llama-cpp": {
    displayName: "llama.cpp",
    description: "用 llama.cpp 跑量化后的本地 LLM。",
  },
  obliteratus: {
    displayName: "Obliteratus 拒答消除",
    description: "去除 LLM 的拒答行为（abliteration）。",
  },
  outlines: {
    displayName: "Outlines 结构化生成",
    description: "用 Outlines 让 LLM 输出严格结构化（JSON / regex）。",
  },
  "serving-llms-vllm": {
    displayName: "vLLM 推理服务",
    description: "用 vLLM 高吞吐推理 LLM。",
  },
  "audiocraft-audio-generation": {
    displayName: "Audiocraft 音频生成",
    description: "Meta Audiocraft：MusicGen / AudioGen 音频生成。",
  },
  clip: {
    displayName: "CLIP 图文嵌入",
    description: "OpenAI CLIP：图文对比学习 / 嵌入。",
  },
  "segment-anything-model": {
    displayName: "Segment Anything",
    description: "Meta SAM：万物分割。",
  },
  "stable-diffusion-image-generation": {
    displayName: "Stable Diffusion 出图",
    description: "用 Stable Diffusion 生成图像。",
  },
  whisper: {
    displayName: "Whisper 语音识别",
    description: "OpenAI Whisper：多语种语音转写。",
  },
  dspy: {
    displayName: "DSPy 提示工程",
    description: "用 DSPy 做声明式 LLM 提示与流水线。",
  },
  axolotl: {
    displayName: "Axolotl 微调",
    description: "用 Axolotl 框架微调 LLM。",
  },
  "grpo-rl-training": {
    displayName: "GRPO 强化学习",
    description: "GRPO 算法做 LLM 的 RL 训练。",
  },
  "peft-fine-tuning": {
    displayName: "PEFT 参数高效微调",
    description: "用 PEFT（LoRA / QLoRA 等）做参数高效微调。",
  },
  "pytorch-fsdp": {
    displayName: "PyTorch FSDP 分布式",
    description: "用 PyTorch FSDP 做大模型分布式训练。",
  },
  "fine-tuning-with-trl": {
    displayName: "TRL 微调",
    description: "用 Hugging Face TRL（SFT / DPO / RLHF）做微调。",
  },
  unsloth: {
    displayName: "Unsloth 极速微调",
    description: "用 Unsloth 显著加速 LoRA 微调。",
  },

  // —— note-taking ——
  obsidian: {
    displayName: "Obsidian 笔记",
    description: "读取、检索、新建 Obsidian Vault 中的笔记。",
  },

  // —— productivity ——
  airtable: {
    displayName: "Airtable",
    description: "通过 curl 调 Airtable REST API：记录 CRUD、过滤、upsert。",
  },
  artifacts: {
    displayName: "产物库发布规范",
    description: "发布、版本管理与增量编辑 HTML 页面、Markdown 报告、幻灯片、SVG 与文件包到产物库。",
  },
  "document-to-action-items": {
    displayName: "文档待办提取",
    description: "从合同、报告等文档中提取带出处的义务条款、截止日期与可执行待办事项。",
  },
  "google-workspace": {
    displayName: "Google Workspace",
    description: "通过 gws CLI 或 Python 调用 Gmail、Calendar、Drive、Docs、Sheets。",
  },
  linear: {
    displayName: "Linear 工单",
    description: "Linear 工单管理：拉取、创建、状态变更、批量分流。",
  },
  maps: {
    displayName: "地图",
    description: "地图查询、路径规划、地理编码。",
  },
  "meeting-action-items": {
    displayName: "会议纪要待办提取",
    description: "将会议记录整理为带出处的结论、负责人与后续跟进工单。",
  },
  "microsoft-office": {
    displayName: "Office 文档（Word/PPT/Excel）",
    description: "创建、读取与编辑 Word（docx）、PowerPoint（pptx）和 Excel（xlsx/csv）文档。",
  },
  "nano-pdf": {
    displayName: "Nano PDF",
    description: "PDF 处理：合并、拆分、提取文本、加水印。",
  },
  notion: {
    displayName: "Notion",
    description: "Notion 页面 / 数据库读写。",
  },
  "ocr-and-documents": {
    displayName: "OCR 与文档",
    description: "OCR 识别和文档处理。",
  },
  pdf: {
    displayName: "PDF 处理",
    description: "创建、解析、合并、拆分、表单填写、OCR 识别与自然语言编辑 PDF 文件。",
  },
  powerpoint: {
    displayName: "PowerPoint",
    description: "生成 / 编辑 PowerPoint 演示文稿。",
  },
  "product-price-monitor": {
    displayName: "商品与机票价格监控",
    description: "追踪指定商品、机票或房源的总价与库存变化，达到目标价位时自动提醒。",
  },
  "teams-meeting-pipeline": {
    displayName: "Teams 会议流水线",
    description: "对接 Microsoft Graph 处理 Teams 会议纪要生成、任务重放与事件订阅。",
  },
  "weekly-review-planning": {
    displayName: "每周复盘与计划",
    description: "定期梳理未完成承诺、停滞任务与日程安排，生成下一周行动计划。",
  },

  // —— red-teaming ——
  godmode: {
    displayName: "GodMode 越狱",
    description: "LLM 越狱：Parseltongue、GODMODE、ULTRAPLINIAN 等技术。",
  },

  // —— research ——
  arxiv: {
    displayName: "arXiv 论文检索",
    description: "在 arXiv 上按关键词、作者、分类或论文编号检索学术论文。",
  },
  blogwatcher: {
    displayName: "博客 / RSS 监控",
    description: "通过 blogwatcher-cli 监控博客、RSS / Atom 订阅。",
  },
  "competitor-news-monitor": {
    displayName: "竞品动态监控",
    description: "持续追踪指定公司的重要动态与行业新闻，去重并输出带一手信源引用的简报。",
  },
  "grounded-citations": {
    displayName: "可溯源引用写作",
    description: "基于可验证的一手信息源撰写回答与报告，为关键论断附上准确引用出处。",
  },
  "llm-wiki": {
    displayName: "LLM 维基",
    description: "查询 LLM 相关知识库。",
  },
  polymarket: {
    displayName: "Polymarket 预测市场",
    description: "Polymarket 预测市场：查询赔率、市场动态。",
  },
  "research-paper-writing": {
    displayName: "学术论文写作",
    description: "学术论文写作流程：选题、综述、实验、写作、投稿。",
  },

  // —— smart-home ——
  openhue: {
    displayName: "Philips Hue 灯",
    description: "通过 OpenHue CLI 控制飞利浦 Hue 灯：场景、房间、亮度。",
  },

  // —— social-media ——
  xitter: {
    displayName: "X / Twitter (xitter)",
    description: "通过 x-cli 终端客户端使用官方 X API：发推、检索、转发等。",
  },
  xurl: {
    displayName: "X / Twitter (xurl)",
    description: "通过 xurl CLI 操作 X / Twitter：发推、检索、私信、媒体、v2 API。",
  },

  // —— software-development ——
  "architecture-review": {
    displayName: "架构梳理",
    description: "梳理项目架构：模块布局、数据流、技术栈与关键抽象。",
  },
  "debugging-hermes-tui-commands": {
    displayName: "Hermes TUI 调试",
    description: "调试 Hermes TUI 斜杠命令：Python、gateway、Ink UI。",
  },
  "hermes-agent-skill-authoring": {
    displayName: "Hermes Skill 编写指南",
    description: "为 Hermes Agent 编写新 Skill 的格式与最佳实践。",
  },
  "node-inspect-debugger": {
    displayName: "Node 调试器",
    description: "用 node --inspect 调试 Node.js 程序。",
  },
  plan: {
    displayName: "规划",
    description: "在动手前做结构化的实施规划。",
  },
  "python-debugpy": {
    displayName: "Python 调试器",
    description: "用 debugpy 调试 Python 程序。",
  },
  "requesting-code-review": {
    displayName: "请求代码 review",
    description: "怎么准备 / 发起一次有效的代码 review 请求。",
  },
  "simplify-code": {
    displayName: "代码精简重构",
    description: "并行调度 4 个审查代理清理近期代码改动，消除重复与冗余复杂度。",
  },
  spike: {
    displayName: "Spike 探针",
    description: "用最小代价的 spike 验证可行性 / 收集信息。",
  },
  "subagent-driven-development": {
    displayName: "Subagent 驱动开发",
    description: "把任务拆给多个 subagent 并行推进。",
  },
  "systematic-debugging": {
    displayName: "系统化调试",
    description: "结构化的调试流程：复现、二分、假设、验证。",
  },
  "test-driven-development": {
    displayName: "测试驱动开发",
    description: "TDD：先写失败的测试，再实现，最后重构。",
  },
  "writing-plans": {
    displayName: "写实施计划",
    description: "如何写一份能被多人协作的清晰实施计划。",
  },

  // —— testing ——
  "hello-world-test": {
    displayName: "Hello World 测试",
    description: "演示 Hermes Agent skill 格式与结构的最小测试 skill。",
  },

  // —— web ——
  "blocked-page-recovery": {
    displayName: "受限网页恢复抓取",
    description: "网页抓取遇到 403/429、付费墙、WAF 或人机验证时，从缓存与存档渠道恢复页面内容。",
  },

  // —— curated: 第一方元技能与社区精选研发技能 ——
  "evidence-gate": {
    displayName: "完成前证据门禁",
    description: "宣称完成、修复或已验证前，强制提供本轮亲眼看到的退出码、返回结果或截图证据。",
  },
  "lesson-capture": {
    displayName: "教训沉淀（自动记忆）",
    description: "从对话与历史记录中提取用户反复纠偏，写入当前档案 MEMORY.md，同类 3 次升级硬检查。",
  },
  "consolidate-memory": {
    displayName: "记忆整理与去重",
    description: "在字符预算上限内合并重复记忆、核实过期条目并压缩 MEMORY.md 与 USER.md。",
  },
  "explain-usage": {
    displayName: "上下文与 Token 拆解",
    description: "分析当前会话的上下文占用结构、绘制条形图并给出压缩或交接瘦身建议。",
  },
  "fewer-permission-prompts": {
    displayName: "只读命令白名单建议",
    description: "扫描项目脚本与近期会话，仅推荐安全的纯只读 command_allowlist 放行规则。",
  },
  "app-scripting": {
    displayName: "桌面软件原生脚本操控",
    description: "操作桌面软件时优先走无头 CLI、系统脚本或 Electron CDP 调试端口，避免盲点像素。",
  },
  "code-map": {
    displayName: "防漏改代码地图",
    description: "按代码路径维护一起改、踩过的雷、拍板决策与验证命令，防止高风险模块漏改。",
  },
  "vercel-react-best-practices": {
    displayName: "React / Next.js 性能规范",
    description: "Vercel 工程团队整理的 React 与 Next.js 性能优化规则，涵盖数据获取、渲染与包体积。",
  },
  shadcn: {
    displayName: "shadcn/ui 组件规范",
    description: "基于 shadcn CLI 检索、安装与定制组件，遵循语义色、内置变体与表单组合规范。",
  },
  "playwright-best-practices": {
    displayName: "Playwright 测试最佳实践",
    description: "编写与修复 Playwright 自动化测试：稳定定位器、等待策略、夹具、接口模拟与 CI 运行。",
  },
  "webapp-testing": {
    displayName: "本地 Web 应用测试",
    description: "用 Playwright 启动并验证本地 Web 应用交互、截取页面状态并排查浏览器控制台日志。",
  },
  "supabase-postgres-best-practices": {
    displayName: "PostgreSQL 建表与调优规范",
    description: "PostgreSQL 表结构设计、索引优化、迁移安全、RLS 权限与慢查询连接池排查指南。",
  },
  mysql: {
    displayName: "MySQL / InnoDB 调优规范",
    description: "MySQL 与 InnoDB 建表改表、索引设计、事务锁等待、慢查询及迁移复制排查指南。",
  },
  "redis-core": {
    displayName: "Redis 数据建模规范",
    description: "按缓存、计数器、排行榜与会话场景选择 Redis 数据结构、键命名及 Hash/JSON 方案。",
  },
  fastapi: {
    displayName: "FastAPI 接口开发规范",
    description: "使用 Pydantic 模型、依赖注入、路径操作与流式 SSE 编写现代 FastAPI 后端服务。",
  },
  architecture: {
    displayName: "架构决策与评审（ADR）",
    description: "面向技术选型与设计评审：枚举候选方案、分析取舍并产出结构化架构决策记录。",
  },
  "system-design": {
    displayName: "系统与服务架构设计",
    description: "系统性梳理需求与非功能指标、模块边界、API、数据模型、缓存队列与高可用扩展。",
  },
  "ci-cd-and-automation": {
    displayName: "CI/CD 流水线与自动化",
    description: "搭建与优化 CI/CD 流水线：自动执行检查测试构建、质量门禁与发布部署策略。",
  },
  "git-commit": {
    displayName: "Git 规范提交",
    description: "按改动 diff 判定提交类型与范围、精准暂存文件并生成 Conventional Commits 提交说明。",
  },
  "gh-fix-ci": {
    displayName: "GitHub Actions 失败排查",
    description: "通过 gh CLI 拉取 PR 检查状态与失败日志、定位根因并在确认后实施修复。",
  },
  handoff: {
    displayName: "会话交接文档生成",
    description: "将当前长会话压缩整理为结构化交接简报，便于新会话或其他智能体无缝接手。",
  },
  "writing-for-agents": {
    displayName: "智能体文档编写规范",
    description: "编写高信噪比的 SKILL.md、AGENTS.md 与指令文档，减少上下文噪音与理解偏差。",
  },
  "resolving-merge-conflicts": {
    displayName: "Git 合并冲突解决",
    description: "系统性排查进行中的 git merge 与 rebase 冲突，厘清双方改动意图后安全合入验证。",
  },
  "domain-modeling": {
    displayName: "领域建模与术语沉淀",
    description: "统一项目代码术语表、维护 CONTEXT.md 与核心领域边界模型。",
  },
  "codebase-design": {
    displayName: "深模块代码架构设计",
    description: "设计边界清晰、接口简洁且易于测试与智能体理解的深模块代码结构。",
  },
  wizard: {
    displayName: "交互式人工操作向导",
    description: "生成分步交互式终端向导，引导用户完成开通资源、配置密钥等只能本人执行的步骤。",
  },

  // —— other ——
  dogfood: {
    displayName: "产品自测（Dogfood）",
    description: "对 Web 应用做探索性 QA：发现 bug、收集证据、写报告。",
  },
  yuanbao: {
    displayName: "元宝群组",
    description: "元宝群组：@提及成员，查询信息 / 成员列表。",
  },
  ...optionalSkillTranslations,
};

/** 部分顶层内置技能在内核未按目录归类（category 为空）；按其语义归入对应分组，避免落入「其他」。 */
export const SKILL_CATEGORY_FALLBACK: Readonly<Record<string, string>> = {
  artifacts: "productivity",
  "evidence-gate": "software-development",
  "lesson-capture": "productivity",
  "consolidate-memory": "productivity",
  "explain-usage": "productivity",
  "fewer-permission-prompts": "productivity",
  "app-scripting": "desktop",
  "code-map": "software-development",
  "vercel-react-best-practices": "web-development",
  shadcn: "web-development",
  "playwright-best-practices": "testing",
  "webapp-testing": "testing",
  "supabase-postgres-best-practices": "databases",
  mysql: "databases",
  "redis-core": "databases",
  fastapi: "software-development",
  architecture: "software-development",
  "system-design": "software-development",
  "ci-cd-and-automation": "devops",
  "git-commit": "software-development",
  "gh-fix-ci": "github",
  handoff: "productivity",
  "writing-for-agents": "productivity",
  "resolving-merge-conflicts": "software-development",
  "domain-modeling": "software-development",
  "codebase-design": "software-development",
  wizard: "software-development",
};

/** 计算技能的有效分组键：后端已有明确非 other 分类时优先保留，否则回退内置映射或 other。 */
export function resolveSkillCategory(name: string, category: string | null | undefined): string {
  const trimmed = category?.trim();
  if (trimmed && trimmed !== "other") return trimmed;
  return SKILL_CATEGORY_FALLBACK[name] ?? "other";
}

/** 取一个 skill 的中文展示信息，未命中翻译表时回退到上游英文。 */
export function translateSkill(name: string, fallbackDescription: string): SkillTranslation {
  const t = skillTranslations[name];
  if (t) return t;
  return { displayName: name, description: fallbackDescription };
}

/** 取一个类目的中文名，未命中时回退到原 key。 */
export function translateCategory(category: string | null | undefined): string {
  if (!category) return categoryTranslations.other;
  return categoryTranslations[category] ?? category;
}
