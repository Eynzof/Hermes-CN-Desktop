import type { SkillTranslation } from "./skill-translations";

/**
 * Core `v1.0-stable` 可选技能（optional-skills）的中文展示表。
 * 与 `skill-translations.ts` 拆开存放，控制单文件行数符合架构棘轮上限。
 */
export const optionalSkillTranslations: Record<string, SkillTranslation> = {
  // —— autonomous-ai-agents ——
  "agent-merge-conflict-arbiter": {
    displayName: "多智能体合并冲突仲裁",
    description: "在两个智能体的代码改动发生合并冲突时，作为中立方分析意图并给出合并方案。",
  },
  blackbox: {
    displayName: "Blackbox AI 代写",
    description: "委托 Blackbox AI 多模型 CLI 完成编程任务。",
  },
  "dynamic-workflow": {
    displayName: "动态编排工作流",
    description: "用代码编排任务扇出、对抗核验与分波次并行执行。",
  },
  grok: {
    displayName: "Grok Build 代写",
    description: "委托 xAI Grok Build CLI 开发功能、修复问题与处理 PR。",
  },
  openhands: {
    displayName: "OpenHands 代写",
    description: "委托 OpenHands CLI 完成编程任务，支持通过 LiteLLM 接入多种模型。",
  },

  // —— blockchain ——
  evm: {
    displayName: "EVM 链上只读查询",
    description: "查询 8 条 EVM 网络上的钱包余额、代币与 Gas 费用（只读模式）。",
  },
  hyperliquid: {
    displayName: "Hyperliquid 行情与复盘",
    description: "查看 Hyperliquid 市场数据、账户历史记录并进行交易复盘。",
  },
  solana: {
    displayName: "Solana 链上查询",
    description: "查询 Solana 钱包资产、代币、交易记录及 NFT 的美元估值。",
  },

  // —— communication ——
  "one-three-one-rule": {
    displayName: "1-3-1 决策简报",
    description: "按“1 个问题、3 个备选方案、1 个推荐结论”的结构整理决策简报。",
  },

  // —— creative ——
  "ai-presenter-video": {
    displayName: "AI 数字人口播视频",
    description: "根据脚本与人物图片生成并核验 AI 口播讲解视频。",
  },
  anatomy: {
    displayName: "等距机械图解",
    description: "将抽象概念转化为可交互的等距视角机械结构图。",
  },
  archify: {
    displayName: "交互式 HTML 图表（archify）",
    description: "生成经过校验的可交互 HTML 图表，随上游规则持续维护。",
  },
  auteur: {
    displayName: "电影感网页设计",
    description: "设计与构建视觉表现力强、具有作品集质感的网页。",
  },
  "baoyu-article-illustrator": {
    displayName: "宝玉风格文章配图",
    description: "为文章生成风格、构图与配色保持一致的插画配图。",
  },
  "brag-slim": {
    displayName: "轻量发布宣传视频",
    description: "根据项目或网页链接快速生成精简版发布宣传视频。",
  },
  brag: {
    displayName: "Hyperframes 发布宣传视频",
    description: "借助 Hyperframes 制作项目发布与功能展示视频。",
  },
  "concept-diagrams": {
    displayName: "极简教学 SVG 图解",
    description: "生成扁平极简风格的教育类 SVG 示意图并封装为 HTML。",
  },
  "creative-ideation": {
    displayName: "结构化创意方法",
    description: "运用经典的创意工作方法进行头脑风暴与方案发散。",
  },
  "draw-your-font": {
    displayName: "手写照片转字体",
    description: "把手写字迹照片转换为可安装的 TTF 字体文件。",
  },
  "dream-loop": {
    displayName: "3D 场景精修循环",
    description: "围绕概念图还原度迭代构建高质量 3D 场景。",
  },
  hyperframes: {
    displayName: "HTML 转视频渲染",
    description: "将 HTML 动画合成渲染为 MP4 或 WebM 视频文件。",
  },
  impeccable: {
    displayName: "前端视觉设计规范",
    description: "提供上游维护的前端界面排版、配色与细节设计指导。",
  },
  "ip-as-logo": {
    displayName: "IP 吉祥物标志设计",
    description: "设计在 32px 小尺寸下仍清晰可辨的极简 IP 吉祥物图标。",
  },
  "kanban-video-orchestrator": {
    displayName: "多任务视频制作编排",
    description: "规划并调度多个子任务协同完成视频生产流水线。",
  },
  "meme-generation": {
    displayName: "表情包生成",
    description: "基于模板与 Pillow 文字叠加制作 PNG 表情包。",
  },
  "mono-color": {
    displayName: "单色 / 双色印刷海报",
    description: "生成单色或双色套印风格的杂志感海报图像。",
  },
  "simple-english": {
    displayName: "简化技术英语改写",
    description: "将英文内容改写为符合 ASD-STE100 标准的简明技术英语。",
  },
  "social-media-content-calendar": {
    displayName: "社媒内容日历规划",
    description: "从选题简报到排期发布，规划多平台社交媒体内容活动。",
  },
  "system-atlas": {
    displayName: "交互式等距架构图集",
    description: "构建可浏览探索的等距视角系统架构图集 HTML 页面。",
  },
  "tldraw-offline": {
    displayName: "tldraw 离线白板操控",
    description: "驱动并脚本化操作 tldraw 离线画布与图形元素。",
  },
  "unreal-mcp": {
    displayName: "Unreal Engine 自动化",
    description: "通过 MCP 操作虚幻引擎编辑器中的场景、对象与渲染任务。",
  },

  // —— data-science ——
  "jupyter-notebook": {
    displayName: "Jupyter 实时笔记本",
    description: "通过 hamelnb 提供的实时 Jupyter 内核交互运行 Python。",
  },

  // —— devops ——
  "actual-setup": {
    displayName: "Actual Computer 推理配置",
    description: "在 Hermes 中配置并接入 Actual Computer（actual.inc）推理服务。",
  },
  "docker-management": {
    displayName: "Docker 容器管理",
    description: "管理 Docker 容器、镜像、数据卷与 Compose 编排服务。",
  },
  "hermes-s6-container-supervision": {
    displayName: "Hermes 容器 s6 服务调试",
    description: "修改或排查 Hermes Docker 镜像中的 s6 进程托管服务。",
  },
  "inference-sh-cli": {
    displayName: "inference.sh 多模态 CLI",
    description: "通过 inference.sh CLI 调用 150+ 图像、视频与语言模型应用。",
  },
  "pinggy-tunnel": {
    displayName: "Pinggy 内网穿透隧道",
    description: "免安装软件，直接通过 SSH 使用 Pinggy 暴露本地端口。",
  },
  "setup-wizard-generator": {
    displayName: "Bash 配置向导生成",
    description: "生成分步交互式 Bash 脚本，引导用户完成手工环境配置。",
  },
  watchers: {
    displayName: "数据源轮询监控",
    description: "带水位线去重机制，定时轮询 RSS、JSON 接口与 GitHub 动态。",
  },

  // —— dogfood ——
  "adversarial-ux-test": {
    displayName: "挑刺式体验走查",
    description: "模拟挑剔用户视角操作产品，发现并梳理排序体验痛点。",
  },

  // —— email ——
  agentmail: {
    displayName: "AgentMail 邮箱接入",
    description: "通过 AgentMail CLI 为智能体创建与收发专属电子邮箱。",
  },

  // —— finance ——
  "3-statement-model": {
    displayName: "三张财务报表联动模型",
    description: "在 Excel 中构建利润表、资产负债表与现金流量表联动工作簿。",
  },
  "comps-analysis": {
    displayName: "可比公司估值分析",
    description: "在 Excel 中搭建可比公司倍数与估值对比工作簿。",
  },
  "dcf-model": {
    displayName: "DCF 现金流折现模型",
    description: "在 Excel 中构建折现现金流估值分析工作簿。",
  },
  "excel-author": {
    displayName: "Excel 财务模型生成",
    description: "通过 openpyxl 在无界面环境下生成可审计的财务工作簿。",
  },
  "lbo-model": {
    displayName: "LBO 杠杆收购模型",
    description: "在 Excel 中构建包含 IRR 与 MOIC 测算的杠杆收购模型。",
  },
  "merger-model": {
    displayName: "并购增厚 / 摊薄模型",
    description: "在 Excel 中建立并购交易每股收益增厚与摊薄分析表。",
  },
  "pptx-author": {
    displayName: "PPT 无界面生成",
    description: "使用 python-pptx 自动生成结构化 PowerPoint 演示文稿。",
  },
  stocks: {
    displayName: "股票与加密行情",
    description: "通过 Yahoo 数据源查询股价、历史走势、对比指标与加密货币行情。",
  },

  // —— health ——
  "fitness-nutrition": {
    displayName: "健身与营养规划",
    description: "结合 wger 与 USDA 数据规划训练计划、宏量营养素与身体指标。",
  },
  "neuroskill-bci": {
    displayName: "NeuroSkill 脑机状态接入",
    description: "读取 NeuroSkill 提供的实时脑机认知与情绪状态数据。",
  },

  // —— mcp ——
  fastmcp: {
    displayName: "FastMCP 服务开发",
    description: "编写、测试并部署基于 Python 的 MCP Server。",
  },
  "mcp-oauth-remote-gateway": {
    displayName: "远程 MCP OAuth 授权",
    description: "在无浏览器界面网关上为远程 MCP 服务完成手动 OAuth 授权。",
  },

  // —— mlops ——
  accelerate: {
    displayName: "Accelerate 多卡训练",
    description: "用极少改动将 PyTorch 训练代码扩展到多块 GPU 运行。",
  },
  chroma: {
    displayName: "Chroma 向量数据库",
    description: "用于检索增强生成（RAG）与语义搜索的嵌入式向量库。",
  },
  faiss: {
    displayName: "FAISS 向量检索",
    description: "面向十亿级规模的高速向量相似度检索库。",
  },
  "flash-attention": {
    displayName: "FlashAttention 加速",
    description: "加速长序列 Transformer 模型的训练与推理计算。",
  },
  "lambda-labs": {
    displayName: "Lambda Labs 云 GPU",
    description: "按需租用与管理用于模型训练的云端 GPU 实例。",
  },
  modal: {
    displayName: "Modal 无服务器 GPU",
    description: "在无服务器 GPU 云平台上运行训练任务与模型接口。",
  },
  "nemo-curator": {
    displayName: "NeMo 训练数据清洗",
    description: "清洗大模型训练语料，包括去重、过滤与去除个人敏感信息。",
  },
  peft: {
    displayName: "PEFT 轻量化微调",
    description: "在受限显存下通过 LoRA 等方法微调大语言模型。",
  },
  "pytorch-lightning": {
    displayName: "PyTorch Lightning 训练框架",
    description: "提供结构化训练循环与开箱即用的分布式训练支持。",
  },
  saelens: {
    displayName: "SAELens 稀疏自编码器",
    description: "训练稀疏自编码器以解析与理解模型内部特征。",
  },
  simpo: {
    displayName: "SimPO 偏好对齐",
    description: "无需参考模型的偏好对齐算法，流程较 DPO 更简洁。",
  },
  slime: {
    displayName: "SLIME 强化学习后训练",
    description: "结合 Megatron 与 SGLang 开展大模型强化学习后训练。",
  },
  "tensorrt-llm": {
    displayName: "TensorRT-LLM 推理优化",
    description: "在 NVIDIA GPU 上实现高吞吐低延迟的大模型推理。",
  },
  torchtitan: {
    displayName: "TorchTitan 分布式预训练",
    description: "基于 PyTorch 4D 并行能力进行大规模模型预训练。",
  },

  // —— payments ——
  "stripe-link-cli": {
    displayName: "Stripe Link 支付 CLI",
    description: "通过 Stripe Link 完成银行卡、SPT 凭据与审批支付操作。",
  },
  "stripe-projects": {
    displayName: "Stripe Projects 服务开通",
    description: "通过 Stripe Projects 开通第三方云服务并同步凭证。",
  },

  // —— productivity ——
  box: {
    displayName: "Box 云盘管理",
    description: "管理 Box 云端文件、外链分享、检索与元数据信息。",
  },
  canvas: {
    displayName: "Canvas 课程与作业",
    description: "通过 API Token 拉取 Canvas 学习平台上的课程与作业列表。",
  },
  "decision-questionnaire": {
    displayName: "决策问卷生成",
    description: "将难以直接拍板的问题拆解成结构化决策问卷文档。",
  },
  "here-now": {
    displayName: "here.now 静态发布",
    description: "将网页发布至 {slug}.here.now，并在 Drives 中存储文件。",
  },
  "live-dashboard": {
    displayName: "实时更新看板",
    description: "基于实时数据源构建可自动刷新的数据看板。",
  },
  "memento-flashcards": {
    displayName: "间隔重复记忆卡",
    description: "创建、复习、测验并导出基于间隔重复算法的记忆闪卡。",
  },
  "property-listings": {
    displayName: "房源列表卡片",
    description: "将买卖或租赁房源信息整理为清晰的桌面卡片视图。",
  },
  shop: {
    displayName: "电商导购与订单追踪",
    description: "完成商品检索、结算、物流进度查询与退换货跟踪。",
  },
  siyuan: {
    displayName: "思源笔记知识库",
    description: "通过思源笔记 API 检索、读取与编辑本地或远程知识库。",
  },
  telephony: {
    displayName: "Twilio 电话与短信",
    description: "开通 Twilio 号码，支持收发短信彩信与 AI 外呼。",
  },

  // —— research ——
  bioinformatics: {
    displayName: "生物信息学技能入口",
    description: "汇总 400+ 基因组学与计算生物学分析技能的统一入口。",
  },
  "darwinian-evolver": {
    displayName: "达尔文式迭代优化",
    description: "使用 Imbue 演化循环持续优化提示词、正则、SQL 与代码。",
  },
  "domain-intel": {
    displayName: "域名被动情报收集",
    description: "收集子域名、SSL 证书、WHOIS 与 DNS 等公开信息。",
  },
  "drug-discovery": {
    displayName: "药物发现辅助",
    description: "支持 ChEMBL 数据库检索、类药性评估与分子相互作用分析。",
  },
  "gitnexus-explorer": {
    displayName: "代码知识图谱浏览器",
    description: "启动可交互的代码库关系与调用图谱 Web 界面。",
  },
  "osint-investigation": {
    displayName: "公开记录与资金追踪",
    description: "结合公开档案与制裁名单数据追踪机构和资金关联。",
  },
  "parallel-cli": {
    displayName: "Parallel 深度检索 CLI",
    description: "面向智能体的网页搜索、深度调研与信息补全工具。",
  },
  qmd: {
    displayName: "qmd 本地混合检索",
    description: "对本地笔记、文档与转写稿进行关键词与语义混合检索。",
  },
  "rss-feeds": {
    displayName: "RSS / Atom 订阅阅读",
    description: "读取 RSS、Atom 与 JSON 订阅源，并自动探测网页隐藏的订阅地址。",
  },
  scrapling: {
    displayName: "Scrapling 网页采集",
    description: "提供隐身浏览与防拦截策略的网页数据采集工具。",
  },

  // —— security ——
  "1password": {
    displayName: "1Password 凭据管理",
    description: "配置 op CLI、完成登录并安全读取或注入密钥。",
  },
  "oss-forensics": {
    displayName: "开源供应链取证",
    description: "针对 GitHub 开源供应链事件进行恢复分析、IOC 提取与报告编写。",
  },
  sherlock: {
    displayName: "Sherlock 用户名检索",
    description: "在 400+ 公开平台上查找指定用户名对应的账号足迹。",
  },
  unbroker: {
    displayName: "数据经纪商信息清除",
    description: "按姓名或电话号码申请从数据经纪商网站删除个人隐私信息。",
  },
  "web-pentest": {
    displayName: "授权 Web 渗透测试",
    description: "在授权范围内开展信息收集、验证性漏洞排查与报告撰写。",
  },

  // —— social-media ——
  "reddit-reading": {
    displayName: "Reddit 免浏览器阅读",
    description: "无需启动浏览器即可浏览版块、搜索帖子、查看评论串与用户动态。",
  },

  // —— software-development ——
  "ast-grep": {
    displayName: "ast-grep 结构化搜索重构",
    description: "基于语法树（AST）进行精准的代码模式检索与批量改写。",
  },
  "code-wiki": {
    displayName: "代码库 Wiki 与架构图",
    description: "为任意代码仓库自动生成说明文档与 Mermaid 架构图。",
  },
  "grill-me": {
    displayName: "方案反问评审",
    description: "在正式编码前通过多轮追问暴露方案盲点与边界风险。",
  },
  "inspecting-hermes-desktop-dom": {
    displayName: "桌面端实时 DOM 检视",
    description: "通过 CDP 读取运行中的 Hermes 桌面端界面结构与 CSS 样式。",
  },
  "pr-lens": {
    displayName: "PR 变更可视化图解",
    description: "将代码变更绘制为动态架构图与数据流向 SVG 图。",
  },
  "rest-graphql-debug": {
    displayName: "REST / GraphQL 接口调试",
    description: "排查接口状态码、鉴权、数据结构问题并构造最小复现。",
  },

  // —— web-development ——
  "cloudflare-temporary-deploy": {
    displayName: "Cloudflare 临时部署",
    description: "通过 wrangler --temporary 免账号快速将 Worker 部署上线预览。",
  },
  "har-derived-api-client": {
    displayName: "从 HAR 生成接口客户端",
    description: "录制站点网络请求为 HAR 文件并自动推导对应的 HTTP 客户端。",
  },
  "page-agent": {
    displayName: "网页自然语言助手",
    description: "在 Web 应用内嵌入支持自然语言指令的界面操作助手。",
  },
  "publish-site": {
    displayName: "多平台静态站点发布",
    description: "将带版本记录的静态站点发布至 GitHub、Cloudflare 或 Netlify Pages。",
  },
  scrollcraft: {
    displayName: "滚动驱动着陆页",
    description: "构建以滚动进度驱动时间线动效的高质感产品着陆页。",
  },
};
