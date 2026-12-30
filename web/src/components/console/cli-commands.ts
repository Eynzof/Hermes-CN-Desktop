export interface CliSecondaryCommand {
  label: string;
  command: string;
}

export interface CliCommandEntry {
  id: string;
  label: string;
  command: string;
  desc: string;
  /**
   * True only for read-only inspection commands safe to trigger immediately via
   * the Play button. Mutating or interactive commands MUST stay insert-only.
   */
  allowDirectRun: boolean;
  /** Optional mutating or interactive companion command (always insert-only). */
  secondaryCommand?: CliSecondaryCommand;
}

export interface CliCommandGroup {
  id: string;
  title: string;
  items: readonly CliCommandEntry[];
}

/**
 * Source-verified `1 + 7` Hermes CLI quick commands (V2.1):
 * - 1 general root entry (`hermes --help` / `hermes`)
 * - 7 advanced CLI capabilities not yet covered by desktop UI
 * All desktop-covered commands (`doctor`, `config show`, `update`, `plugins`,
 * `logs`, and non-existent `channels status`) are intentionally excluded.
 */
export const CLI_COMMAND_GROUPS: readonly CliCommandGroup[] = [
  {
    id: "root",
    title: "常规根命令",
    items: [
      {
        id: "root-help",
        label: "命令总览与交互",
        command: "hermes --help",
        desc: "查看内核全部命令总览，或填入 hermes 启动交互式终端对话。",
        allowDirectRun: true,
        secondaryCommand: {
          label: "填入 hermes",
          command: "hermes",
        },
      },
    ],
  },
  {
    id: "advanced",
    title: "进阶内核命令",
    items: [
      {
        id: "auth-list",
        label: "多账号凭据池",
        command: "hermes auth list",
        desc: "查看与添加多账号凭据池，支持轮询与优先级调度。",
        allowDirectRun: true,
        secondaryCommand: {
          label: "填入 auth add",
          command: "hermes auth add",
        },
      },
      {
        id: "approvals-suggest",
        label: "审批白名单建议",
        command: "hermes approvals suggest",
        desc: "扫描历史审批记录，提炼免重复确认的白名单规则建议。",
        allowDirectRun: true,
      },
      {
        id: "computer-use-status",
        label: "电脑操控驱动体检",
        command: "hermes computer-use status",
        desc: "检查或安装电脑操控 cua-driver 驱动状态。",
        allowDirectRun: true,
        secondaryCommand: {
          label: "填入 install",
          command: "hermes computer-use install",
        },
      },
      {
        id: "webhook-list",
        label: "Webhook 事件路由",
        command: "hermes webhook list",
        desc: "查看与订阅 Webhook 外部事件自动触发路由。",
        allowDirectRun: true,
        secondaryCommand: {
          label: "填入 subscribe",
          command: "hermes webhook subscribe ",
        },
      },
      {
        id: "hooks-list",
        label: "生命周期脚本钩子",
        command: "hermes hooks list",
        desc: "查看与调试生命周期 Shell 脚本钩子。",
        allowDirectRun: true,
        secondaryCommand: {
          label: "填入 test",
          command: "hermes hooks test ",
        },
      },
      {
        id: "send-list",
        label: "脚本直发消息平台",
        command: "hermes send --list",
        desc: "列出已配置目标通道与发送示例，用于脚本直发消息。",
        allowDirectRun: true,
      },
      {
        id: "peer-list",
        label: "多机网关节点互联",
        command: "hermes peer list",
        desc: "查看与登记多机 Hermes 网关互联节点。",
        allowDirectRun: true,
        secondaryCommand: {
          label: "填入 peer add",
          command: "hermes peer add ",
        },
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
          const secondary = item.secondaryCommand
            ? `${item.secondaryCommand.label} ${item.secondaryCommand.command}`
            : "";
          const hay = `${item.label} ${item.command} ${secondary} ${item.desc}`.toLowerCase();
          return hay.includes(normalized);
        });
    if (matchedItems.length > 0) {
      out.push({ ...group, items: matchedItems });
    }
  }
  return out;
}
