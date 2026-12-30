export interface CliCommandEntry {
  id: string;
  label: string;
  command: string;
  desc: string;
  /**
   * True only for read-only diagnostics/inspection commands that are safe to
   * trigger immediately via the small Play button. Mutating or high-risk
   * commands MUST stay false (insert-only, requiring explicit Enter confirmation).
   */
  allowDirectRun: boolean;
}

export interface CliCommandGroup {
  id: string;
  title: string;
  items: readonly CliCommandEntry[];
}

export const CLI_COMMAND_GROUPS: readonly CliCommandGroup[] = [
  {
    id: "diagnostics",
    title: "诊断排障",
    items: [
      {
        id: "doctor",
        label: "全面体检",
        command: "hermes doctor",
        desc: "检查内核、依赖与当前档案运行环境。",
        allowDirectRun: true,
      },
      {
        id: "doctor-live",
        label: "在线连通探活",
        command: "hermes doctor --live",
        desc: "附带实时网络、代理与模型接口探活测试。",
        allowDirectRun: true,
      },
      {
        id: "verify",
        label: "校验配置完整性",
        command: "hermes verify",
        desc: "核验配置文件与托管运行时状态。",
        allowDirectRun: true,
      },
      {
        id: "doctor-fix",
        label: "自动诊断修复",
        command: "hermes doctor --fix",
        desc: "尝试自动修复环境异常（写操作，填入后确认执行）。",
        allowDirectRun: false,
      },
    ],
  },
  {
    id: "config",
    title: "配置读写",
    items: [
      {
        id: "config-show",
        label: "查看当前配置",
        command: "hermes config show",
        desc: "打印当前档案生效的核心配置摘要。",
        allowDirectRun: true,
      },
      {
        id: "config-get",
        label: "读取指定配置键",
        command: "hermes config get ",
        desc: "填入后补全点路径键名（如 display.theme）。",
        allowDirectRun: false,
      },
      {
        id: "config-set",
        label: "写入配置项",
        command: "hermes config set ",
        desc: "直接修改 config.yaml 指定键值（高风险，仅填入）。",
        allowDirectRun: false,
      },
      {
        id: "setup",
        label: "交互配置向导",
        command: "hermes setup",
        desc: "启动交互式向导补齐模型、密钥与目录。",
        allowDirectRun: false,
      },
    ],
  },
  {
    id: "auth",
    title: "模型与凭据",
    items: [
      {
        id: "auth-list",
        label: "查看凭据池",
        command: "hermes auth list",
        desc: "列出当前档案所有模型凭据池与健康状态。",
        allowDirectRun: true,
      },
      {
        id: "fallback-check",
        label: "测试回退链",
        command: "hermes fallback check --live",
        desc: "实测主模型与回退链各节点可用性。",
        allowDirectRun: true,
      },
      {
        id: "auth-refresh",
        label: "刷新 OAuth 凭据",
        command: "hermes auth refresh",
        desc: "强制刷新过期 OAuth 令牌（填入后确认）。",
        allowDirectRun: false,
      },
      {
        id: "auth-priority",
        label: "调整凭据优先级",
        command: "hermes auth priority ",
        desc: "调整多凭据池调度权重（填入参数后执行）。",
        allowDirectRun: false,
      },
    ],
  },
  {
    id: "extensions",
    title: "插件与扩展",
    items: [
      {
        id: "plugins-list",
        label: "已装插件清单",
        command: "hermes plugins list",
        desc: "查看已安装插件及启用状态。",
        allowDirectRun: true,
      },
      {
        id: "hooks-list",
        label: "生命周期钩子",
        command: "hermes hooks list",
        desc: "列出当前生效的扩展钩子与监听事件。",
        allowDirectRun: true,
      },
      {
        id: "worktree-list",
        label: "查看 Worktree",
        command: "hermes worktree list",
        desc: "审计当前工作区关联的 Git worktree。",
        allowDirectRun: true,
      },
      {
        id: "egress-status",
        label: "出口网络状态",
        command: "hermes egress status",
        desc: "检查出口代理与防火墙白名单状态。",
        allowDirectRun: true,
      },
      {
        id: "worktree-prune",
        label: "清理过期 Worktree",
        command: "hermes worktree prune",
        desc: "回收残留工作树目录（破坏性写操作，仅填入）。",
        allowDirectRun: false,
      },
    ],
  },
  {
    id: "gateway",
    title: "网关与日志",
    items: [
      {
        id: "gateway-status",
        label: "查看网关状态",
        command: "hermes gateway status",
        desc: "确认消息网关是否在线及绑定档案。",
        allowDirectRun: true,
      },
      {
        id: "logs-follow",
        label: "实时跟踪日志",
        command: "hermes logs -f",
        desc: "流式查看最新运行日志（Ctrl+C 退出）。",
        allowDirectRun: true,
      },
      {
        id: "sessions-list",
        label: "本地会话列表",
        command: "hermes sessions list",
        desc: "列出当前档案保存的本地对话记录。",
        allowDirectRun: true,
      },
      {
        id: "gateway-setup",
        label: "消息平台接入向导",
        command: "hermes gateway setup",
        desc: "交互配置飞书、企微、钉钉或微信网关。",
        allowDirectRun: false,
      },
      {
        id: "tui",
        label: "打开交互 TUI",
        command: "hermes --tui",
        desc: "进入命令行全屏交互界面。",
        allowDirectRun: false,
      },
    ],
  },
];

export function filterCliCommandGroups(query: string): CliCommandGroup[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...CLI_COMMAND_GROUPS];

  const out: CliCommandGroup[] = [];
  for (const group of CLI_COMMAND_GROUPS) {
    const groupMatch = group.title.toLowerCase().includes(normalized);
    const matchedItems = groupMatch
      ? group.items
      : group.items.filter((item) => {
          const hay = `${item.label} ${item.command} ${item.desc}`.toLowerCase();
          return hay.includes(normalized);
        });
    if (matchedItems.length > 0) {
      out.push({ ...group, items: matchedItems });
    }
  }
  return out;
}
