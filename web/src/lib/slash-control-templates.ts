export interface SlashCommandTemplate {
  label: string;
  fill: string;
}

export const GOAL_SLASH_TEMPLATES: readonly SlashCommandTemplate[] = [
  {
    label: "草拟目标与验收标准",
    fill: "/goal draft 完成重连状态机改造并补齐单元测试",
  },
  {
    label: "带子目标持续推进",
    fill: "/goal 迁移登录鉴权模块并确保全部集成测试通过",
  },
  {
    label: "追加一条子目标",
    fill: "/goal add 补充弱网断线与休眠恢复边界用例",
  },
];

export const LOOP_SLASH_TEMPLATES: readonly SlashCommandTemplate[] = [
  {
    label: "每 5 分钟检查构建",
    fill: "/loop 5m 检查流水线状态并修复新增报错 --until 全部通过",
  },
  {
    label: "持续心跳巡检",
    fill: "/loop 15m 巡检异常日志并在出现告警时汇总 --later --forever",
  },
  {
    label: "自适应节奏盯守",
    fill: "/loop 关注后台打包进程并在完成后汇报包体变化",
  },
];
