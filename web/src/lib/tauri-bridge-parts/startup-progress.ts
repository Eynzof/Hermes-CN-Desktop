// Rust emits through "ready" (the backend is published). Only the renderer
// knows when the version gate, UI store and first route have actually committed.
export interface StartupStatus {
  phase: string;
  message: string;
  elapsedMs?: number;
  stageElapsedMs?: number;
  anchorRustMs?: number;
  anchorNowMs?: number;
  rustEnvMs?: number;
  rustInstallMs?: number;
  rustCoreMs?: number;
  firstLaunchAfterUpdate?: boolean;
  launchKind?: "cold_start" | "upgrade_install" | "warm_attach" | "failed";
}

const stages = {
  "checking-env":      { step: 1, from: 4,  to: 12, label: "检查运行环境", detail: "检查数据目录和本机环境" },
  "preparing-runtime": { step: 1, from: 12, to: 20, label: "准备内置内核", detail: "核对内核版本，同步技能和插件" },
  installing:          { step: 1, from: 20, to: 32, label: "安装内置内核", detail: "校验并解压内核文件" },
  "starting-dashboard": { step: 2, from: 32, to: 48, label: "启动 Hermes 内核", detail: "检查内核能力并启动本地服务" },
  "waiting-gateway":   { step: 3, from: 48, to: 76, label: "等待本地服务就绪", detail: "内核已启动，正在等待网关响应" },
  ready:               { step: 4, from: 76, to: 88, label: "连接工作区", detail: "校验内核版本和桌面端兼容性" },
  workspace:           { step: 5, from: 88, to: 100, label: "加载工作区", detail: "恢复界面设置，加载对话页面" },
  complete:            { step: 5, from: 100, to: 100, label: "界面已就绪", detail: "" },
} as const;

export type StartupPhase = keyof typeof stages;

export function startupStage(phase: string) {
  return Object.hasOwn(stages, phase) ? stages[phase as StartupPhase] : undefined;
}

// Fractions are stage weights, not a prediction of remaining wall time.
// Stop strictly short of the next milestone, even after a long suspension.
export function stageProgress(phase: StartupPhase, elapsedMs: number, motion = true) {
  const { from, to } = stages[phase];
  if (!motion || from === to) return from;
  const time = Math.max(0, elapsedMs);
  const scale = phase === "installing" ? 8000 : 2400;
  return Math.min(to - 1, Math.floor(from + (to - from) * time / (scale + time)));
}
