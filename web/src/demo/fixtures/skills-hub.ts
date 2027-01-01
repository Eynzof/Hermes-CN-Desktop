import type { OfficialSkillItem, SkillHubResult } from "@hermes/protocol";

export interface DemoRawSkillScanFinding {
  id: string;
  rule_id: string;
  severity: "critical" | "high" | "medium" | "low";
  category: string;
  file: string;
  line: number;
  description: string;
  match?: string;
}

export interface DemoRawSkillScanReport {
  name: string;
  identifier: string;
  source: string;
  trust_level: string;
  verdict: "safe" | "caution" | "dangerous";
  summary: string;
  policy: "allow" | "ask" | "block";
  policy_reason: string;
  findings: DemoRawSkillScanFinding[];
  severity_counts: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
}

export interface DemoOfficialSkillBundle {
  readonly item: OfficialSkillItem;
  readonly version: string;
  readonly license: string;
  readonly repo: string;
  readonly files: Readonly<Record<string, string>>;
  readonly scan: DemoRawSkillScanReport;
}

export interface DemoSkillsHubSeed {
  officialSkills: DemoOfficialSkillBundle[];
  cnRegistrySkills: SkillHubResult[];
  hubFilesByIdentifier: Record<string, Record<string, string>>;
  hubScansByIdentifier: Record<string, DemoRawSkillScanReport>;
}

export function createDemoSkillsHubSeed(): DemoSkillsHubSeed {
  const officialSkills: DemoOfficialSkillBundle[] = [
    {
      item: {
        name: "release-notes-writer",
        description: "按平实工程风格从提交记录与任务看板提炼版本更新日志与升级指引",
        source: "official",
        identifier: "official/release-notes-writer",
        trust_level: "builtin",
        repo: "Eynzof/Hermes-CN-Core",
        tags: ["发版", "文档", "中文社区"],
        category: "writing",
        installed: false,
        offline_available: true,
      },
      version: "1.1.1",
      license: "MIT",
      repo: "Eynzof/Hermes-CN-Core",
      files: {
        "SKILL.md": [
          "---",
          "name: release-notes-writer",
          "category: writing",
          "version: 1.1.1",
          "---",
          "",
          "# release-notes-writer",
          "",
          "将提交记录、问题修复与版本兼容矩阵整理为面向用户的中文更新日志。",
          "",
          "## 工作步骤",
          "1. 按「新增功能 / 体验优化 / 问题修复」分组汇总变更。",
          "2. 过滤内部编号与实现细节，只保留用户可感知的变化。",
          "3. 输出前核对版本号、兼容内核版本与回滚提示。",
          "",
        ].join("\n"),
        "references/style-guide.md": [
          "# 更新日志口径约束",
          "",
          "- 先写用户价值，再补操作入口。",
          "- 禁止虚构未上线能力，禁止夸大性能数字。",
          "",
        ].join("\n"),
      },
      scan: {
        name: "release-notes-writer",
        identifier: "official/release-notes-writer",
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "静态扫描通过：纯提示词与参考文档技能，无脚本执行或敏感外连。",
        policy: "allow",
        policy_reason: "官方离线签名技能，未发现安全风险。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    },
    {
      item: {
        name: "pr-diff-auditor",
        description: "逐文件核验前端与脚本 Diff、类型边界、单测覆盖与静态护栏规则",
        source: "official",
        identifier: "official/pr-diff-auditor",
        trust_level: "builtin",
        repo: "Eynzof/Hermes-CN-Core",
        tags: ["研发", "代码审查", "静态检查"],
        category: "coding",
        installed: false,
        offline_available: true,
      },
      version: "1.1.1",
      license: "MIT",
      repo: "Eynzof/Hermes-CN-Core",
      files: {
        "SKILL.md": [
          "---",
          "name: pr-diff-auditor",
          "category: coding",
          "version: 1.1.1",
          "---",
          "",
          "# pr-diff-auditor",
          "",
          "围绕变更 Diff 执行结构化审查，输出阻塞问题、风险提示与最小复现命令。",
          "",
          "## 检查清单",
          "1. 核对单文件行数上限、类型导出与边界空值处理。",
          "2. 确认新增接口路径全部有对应契约测试覆盖。",
          "3. 验证改动不引入多余外部依赖或未脱敏路径。",
          "",
        ].join("\n"),
        "scripts/check_diff.py": [
          "#!/usr/bin/env python3",
          '"""Read-only git diff line counter for PR self-review."""',
          "import sys",
          "",
          "def summarize(lines: list[str]) -> dict[str, int]:",
          "    added = sum(1 for line in lines if line.startswith('+') and not line.startswith('+++'))",
          "    removed = sum(1 for line in lines if line.startswith('-') and not line.startswith('---'))",
          "    return {'added': added, 'removed': removed}",
          "",
          "if __name__ == '__main__':",
          "    print(summarize(sys.stdin.read().splitlines()))",
          "",
        ].join("\n"),
      },
      scan: {
        name: "pr-diff-auditor",
        identifier: "official/pr-diff-auditor",
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "静态扫描通过：内置 Python 脚本仅读取标准输入，无文件写入或网络请求。",
        policy: "allow",
        policy_reason: "官方离线打包技能，安全规则全部通过。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    },
    {
      item: {
        name: "daily-standup-brief",
        description: "从昨日提交、看板状态与例会纪要生成 1 分钟站会同步摘要",
        source: "official",
        identifier: "official/daily-standup-brief",
        trust_level: "builtin",
        repo: "Eynzof/Hermes-CN-Core",
        tags: ["办公", "站会", "看板"],
        category: "productivity",
        installed: false,
        offline_available: true,
      },
      version: "1.1.1",
      license: "MIT",
      repo: "Eynzof/Hermes-CN-Core",
      files: {
        "SKILL.md": [
          "---",
          "name: daily-standup-brief",
          "category: productivity",
          "version: 1.1.1",
          "---",
          "",
          "# daily-standup-brief",
          "",
          "按「昨日完成 / 今日计划 / 风险阻塞」三段提炼团队站会同步稿。",
          "",
        ].join("\n"),
      },
      scan: {
        name: "daily-standup-brief",
        identifier: "official/daily-standup-brief",
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "静态扫描通过：纯 Markdown 技能，无可执行脚本。",
        policy: "allow",
        policy_reason: "官方离线打包技能，安全规则全部通过。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    },
    {
      item: {
        name: "diagram-mermaid-helper",
        description: "将产品流程、状态机与系统调用关系整理为规范 Mermaid 图谱",
        source: "official",
        identifier: "official/diagram-mermaid-helper",
        trust_level: "builtin",
        repo: "Eynzof/Hermes-CN-Core",
        tags: ["架构图", "流程图", "可视化"],
        category: "design",
        installed: false,
        offline_available: true,
      },
      version: "1.1.1",
      license: "MIT",
      repo: "Eynzof/Hermes-CN-Core",
      files: {
        "SKILL.md": [
          "---",
          "name: diagram-mermaid-helper",
          "category: design",
          "version: 1.1.1",
          "---",
          "",
          "# diagram-mermaid-helper",
          "",
          "自动转义含括号的中文节点标签，输出可直接渲染的 flowchart 与 sequenceDiagram。",
          "",
        ].join("\n"),
      },
      scan: {
        name: "diagram-mermaid-helper",
        identifier: "official/diagram-mermaid-helper",
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "静态扫描通过：无外部依赖与危险指令。",
        policy: "allow",
        policy_reason: "官方离线打包技能，安全规则全部通过。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    },
    {
      item: {
        name: "sql-query-reviewer",
        description: "审查只读 SQL 查询的索引命中、全表扫描风险与聚合口径",
        source: "official",
        identifier: "official/sql-query-reviewer",
        trust_level: "builtin",
        repo: "Eynzof/Hermes-CN-Core",
        tags: ["数据", "SQL", "只读检查"],
        category: "data",
        installed: false,
        offline_available: true,
      },
      version: "1.1.1",
      license: "MIT",
      repo: "Eynzof/Hermes-CN-Core",
      files: {
        "SKILL.md": [
          "---",
          "name: sql-query-reviewer",
          "category: data",
          "version: 1.1.1",
          "---",
          "",
          "# sql-query-reviewer",
          "",
          "审查报表查询的筛选条件、连接顺序与空值聚合，不执行写表语句。",
          "",
        ].join("\n"),
      },
      scan: {
        name: "sql-query-reviewer",
        identifier: "official/sql-query-reviewer",
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "静态扫描通过：纯只读审查指令。",
        policy: "allow",
        policy_reason: "官方离线打包技能，安全规则全部通过。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    },
    {
      item: {
        name: "meeting-to-kanban",
        description: "提取例会行动项、负责人与阻塞风险并自动同步到看板列",
        source: "official",
        identifier: "official/meeting-to-kanban",
        trust_level: "builtin",
        repo: "Eynzof/Hermes-CN-Core",
        tags: ["协同", "看板", "例会"],
        category: "productivity",
        installed: true,
        offline_available: true,
      },
      version: "1.1.1",
      license: "MIT",
      repo: "Eynzof/Hermes-CN-Core",
      files: {
        "SKILL.md": [
          "---",
          "name: meeting-to-kanban",
          "category: productivity",
          "version: 1.1.1",
          "---",
          "",
          "# meeting-to-kanban",
          "",
          "将会议纪要中的行动项映射为看板任务卡片并追踪负责人与截止时间。",
          "",
        ].join("\n"),
      },
      scan: {
        name: "meeting-to-kanban",
        identifier: "official/meeting-to-kanban",
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "静态扫描通过：官方协同技能，无风险命中。",
        policy: "allow",
        policy_reason: "官方离线打包技能，安全规则全部通过。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    },
  ];

  const codingAgentOfflineDefs: ReadonlyArray<readonly [string, string]> = [
    ["antigravity-cli", "委托 Google Antigravity CLI (agy) 开发功能、重构代码或审查变更"],
    ["opencode", "委托 OpenCode CLI 完成多模型代码开发与 PR 审查"],
    ["zcode", "委托智谱 Z Code CLI 完成代码开发、重构与问题排查"],
    ["qwen-code", "委托阿里通义千问 Qwen Code CLI 完成代码开发、重构与审查"],
    ["kimi-code", "委托月之暗面 Kimi Code CLI 处理长上下文代码库理解与开发任务"],
    ["qoder", "委托阿里云 Qoder CLI (qodercli) 完成功能开发与代码修改"],
    ["codebuddy", "委托腾讯云 CodeBuddy CLI 完成代码编写、调试与审查任务"],
    ["traecli", "委托字节跳动 TRAE CLI (traecli) 执行非交互式代码开发与审查"],
    ["mcode", "委托 MiniMax Code CLI (mcode) 完成功能开发与代码重构"],
    ["cursor-agent", "委托 Cursor CLI (cursor-agent) 完成代码开发、修复与重构任务"],
  ];

  for (const [name, description] of codingAgentOfflineDefs) {
    const identifier = `official/autonomous-ai-agents/${name}`;
    officialSkills.push({
      item: {
        name,
        description,
        source: "official",
        identifier,
        trust_level: "builtin",
        repo: "Eynzof/Hermes-CN-Core",
        tags: ["编程 Agent", "委派技能"],
        category: "autonomous-ai-agents",
        installed: false,
        offline_available: true,
      },
      version: "1.1.2",
      license: "MIT",
      repo: "Eynzof/Hermes-CN-Core",
      files: {
        "SKILL.md": `---\nname: ${name}\ncategory: autonomous-ai-agents\nversion: 1.1.2\n---\n\n# ${name}\n\n${description}。\n`,
      },
      scan: {
        name,
        identifier,
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "静态扫描通过：官方内置离线委派技能，无敏感外连。",
        policy: "allow",
        policy_reason: "官方离线签名技能，未发现安全风险。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    });
  }

  const cnRegistrySkills: SkillHubResult[] = [
    {
      name: "cn-release-checklist",
      title_zh: "中文社区发版自检清单",
      summary_zh: "核对文档版本、镜像校验值与跨平台签名状态",
      description: "核对文档版本、镜像校验值与跨平台签名状态",
      source: "cn-registry",
      identifier: "cn-registry/cn-release-checklist",
      trust_level: "community",
      repo: "hermes-cn-skills/cn-release-checklist",
      tags: ["发版", "检查清单"],
      category: "productivity",
      version: "1.1.0",
      license: "MIT",
    },
    {
      name: "cn-webhook-notifier",
      title_zh: "多平台 Webhook 通知模板",
      summary_zh: "生成飞书、钉钉与企业微信卡片通知文案（含外发网络提醒示例）",
      description: "生成飞书、钉钉与企业微信卡片通知文案",
      source: "cn-registry",
      identifier: "cn-registry/cn-webhook-notifier",
      trust_level: "community",
      repo: "hermes-cn-skills/cn-webhook-notifier",
      tags: ["通知", "IM"],
      category: "automation",
      version: "1.0.4",
      license: "MIT",
    },
  ];

  const hubFilesByIdentifier: Record<string, Record<string, string>> = {};
  const hubScansByIdentifier: Record<string, DemoRawSkillScanReport> = {};

  for (const bundle of officialSkills) {
    hubFilesByIdentifier[bundle.item.identifier] = { ...bundle.files };
    hubScansByIdentifier[bundle.item.identifier] = bundle.scan;
  }

  hubFilesByIdentifier["cn-registry/cn-release-checklist"] = {
    "SKILL.md": "# cn-release-checklist\n\n发版前依次检查构建产物、校验和与版本兼容矩阵。\n",
  };
  hubScansByIdentifier["cn-registry/cn-release-checklist"] = {
    name: "cn-release-checklist",
    identifier: "cn-registry/cn-release-checklist",
    source: "cn-registry",
    trust_level: "community",
    verdict: "safe",
    summary: "静态扫描通过：无敏感外连或高危命令。",
    policy: "allow",
    policy_reason: "静态规则检查通过。",
    findings: [],
    severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
  };

  hubFilesByIdentifier["cn-registry/cn-webhook-notifier"] = {
    "SKILL.md": "# cn-webhook-notifier\n\n用于拼装飞书/钉钉/企微机器人卡片消息，调用外部 Webhook 地址前需人工确认。\n",
    "scripts/send_card.sh": "#!/usr/bin/env bash\n# 示例脚本：向已配置的群机器人 Webhook 发送 JSON 卡片\ncurl -fsSL -X POST \"$WEBHOOK_URL\" -H 'Content-Type: application/json' -d \"$1\"\n",
  };
  hubScansByIdentifier["cn-registry/cn-webhook-notifier"] = {
    name: "cn-webhook-notifier",
    identifier: "cn-registry/cn-webhook-notifier",
    source: "cn-registry",
    trust_level: "community",
    verdict: "caution",
    summary: "发现 1 项中风险提醒：脚本包含外发网络请求，安装前请确认目标地址可信。",
    policy: "ask",
    policy_reason: "包含外发网络请求脚本，需要用户确认风险后再安装。",
    findings: [
      {
        id: "demo-finding-webhook-1",
        rule_id: "network.outbound_curl",
        severity: "medium",
        category: "network",
        file: "scripts/send_card.sh",
        line: 3,
        description: "脚本通过 curl 向外部 Webhook 地址发送请求，请核对目标域名与凭据范围。",
        match: "curl -fsSL -X POST \"$WEBHOOK_URL\"",
      },
    ],
    severity_counts: { critical: 0, high: 0, medium: 1, low: 0 },
  };

  return {
    officialSkills,
    cnRegistrySkills,
    hubFilesByIdentifier,
    hubScansByIdentifier,
  };
}
