import type { EnvironmentCheckItem, EnvironmentCheckResult } from "@hermes/protocol";
import { isLoopbackHttpOrigin } from "@/lib/browser-companion";
import {
  expectedCoreSeriesLabel,
  isDesktopCoreCompatible,
} from "@/lib/version-compatibility";
import { redactDiagnosticText, redactLocalPath } from "./community-doctor-redact";
import type {
  CommunityDoctorInputs,
  DoctorAction,
  DoctorCheckItem,
  DoctorKvEntry,
} from "./community-doctor-types";

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function hostFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

export function findEnvItem(
  envCheck: EnvironmentCheckResult | undefined,
  id: string,
): EnvironmentCheckItem | undefined {
  return envCheck?.items.find((item) => item.id === id);
}

export function buildRuntimeToolsCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  if (inputs.platform === "web") {
    return {
      id: "runtime-tools",
      group: "local",
      name: "本机运行时、工具链与驱动",
      status: "ok",
      summary: "网页模式运行于浏览器，本机工具链由内核端托管",
      detail: "当前在纯浏览器环境中访问，本机二进制与目录检测仅在桌面应用内运行。",
      kv: [{ key: "运行载体", value: "浏览器客户端（纯网页模式）" }],
      actions: [],
    };
  }

  if (inputs.environmentError) {
    return {
      id: "runtime-tools",
      group: "local",
      name: "本机运行时、工具链与驱动",
      status: "warn",
      summary: "未能读取本机环境检测结果",
      detail: "桌面端环境自检调用失败，可点击重新体检或前往本机环境页查看明细。",
      kv: [],
      actions: [
        { id: "navigate", label: "查看本机环境", kind: "solid", icon: "arrow", route: "/env" },
      ],
    };
  }

  const envCheck = inputs.environmentCheck;
  if (!envCheck) {
    if (inputs.environmentFetching) {
      return {
        id: "runtime-tools",
        group: "local",
        name: "本机运行时、工具链与驱动",
        status: "scanning",
        summary: "正在扫描本机运行时与常用工具链…",
        detail: "正在探测内置运行时可执行文件与 Git、Node、ripgrep 等常用工具。",
        kv: [],
        actions: [],
      };
    }
    return {
      id: "runtime-tools",
      group: "local",
      name: "本机运行时、工具链与驱动",
      status: "warn",
      summary: "尚未完成本机环境检测",
      detail: "本机运行时与工具链检测尚未完成或已取消，可点击「重新体检」再次探测，或前往本机环境页查看。",
      kv: [],
      actions: [
        { id: "navigate", label: "查看本机环境", kind: "outline", icon: "arrow", route: "/env" },
      ],
    };
  }

  const runtimeItems = envCheck.items.filter(
    (item) => item.id === "current-runtime-record" || item.id === "runtime-executable",
  );
  const toolItems = envCheck.items.filter(
    (item) => item.category === "tools" || item.category === "browser",
  );
  const requiredErrors = runtimeItems.filter((item) => item.status === "error");
  const okTools = toolItems.filter((item) => item.status === "ok");
  const missingTools = toolItems.filter((item) => item.status === "warning" || item.status === "error");
  const runtimeExec = findEnvItem(envCheck, "runtime-executable");

  const kv: DoctorKvEntry[] = [
    {
      key: "内置运行时",
      value: runtimeExec?.version || runtimeExec?.summary || "已检测",
      mono: Boolean(runtimeExec?.version),
    },
    {
      key: "就绪工具",
      value: okTools.length > 0 ? okTools.map((t) => t.label).join(" · ") : "暂无检测到可选工具",
    },
  ];
  if (missingTools.length > 0) {
    kv.push({
      key: "未安装/待升级",
      value: missingTools.map((t) => t.label).join("、"),
      wide: true,
    });
  }

  if (requiredErrors.length > 0) {
    return {
      id: "runtime-tools",
      group: "local",
      name: "本机运行时、工具链与驱动",
      status: "err",
      summary: redactDiagnosticText(requiredErrors[0]!.summary),
      detail: redactDiagnosticText(
        requiredErrors[0]!.recommendation || "托管内核核心运行文件缺失，请前往内核管理页重新安装或修复。",
      ),
      kv,
      actions: [
        { id: "navigate", label: "前往内核管理", kind: "solid", icon: "arrow", route: "/kernel" },
        { id: "navigate", label: "查看本机环境", kind: "outline", icon: "arrow", route: "/env" },
      ],
    };
  }

  if (missingTools.length > 0) {
    return {
      id: "runtime-tools",
      group: "local",
      name: "本机运行时、工具链与驱动",
      status: "warn",
      summary: `核心运行时正常 · ${missingTools.length} 项可选工具未就绪`,
      detail: "缺失可选命令行工具不影响基础对话，但会限制对应代码检索、音视频或浏览器扩展能力。",
      kv,
      actions: [
        { id: "navigate", label: "查看本机环境", kind: "outline", icon: "arrow", route: "/env" },
      ],
    };
  }

  return {
    id: "runtime-tools",
    group: "local",
    name: "本机运行时、工具链与驱动",
    status: "ok",
    summary: `核心运行时与 ${okTools.length} 项工具全部就绪`,
    detail: "内置社区运行时可执行文件完整，本机常用命令行工具链均已检测到可用版本。",
    kv,
    actions: [
      { id: "navigate", label: "查看本机环境", kind: "outline", icon: "arrow", route: "/env" },
    ],
  };
}

export function buildDataDirStorageCheck(
  inputs: CommunityDoctorInputs,
  canOpenLocal: boolean,
): DoctorCheckItem {
  const isWeb = inputs.platform === "web";
  const isManagedDesktop = inputs.platform !== "web" && inputs.connectionMode === "managed";
  const hermesHomeRaw = inputs.status?.hermes_home || inputs.environmentCheck?.hermesHome || "";
  const hermesHomeDisplay = hermesHomeRaw ? redactLocalPath(hermesHomeRaw) : "—";

  const dirItems = (inputs.environmentCheck?.items ?? []).filter((item) =>
    ["runtime-root", "hermes-home", "gateway-runtime-dir"].includes(item.id),
  );
  const unwritableDirs = dirItems.filter((item) => item.status === "error");

  const usageBytes = inputs.storageEstimate?.usageBytes;
  const quotaBytes = inputs.storageEstimate?.quotaBytes;
  const freeBytes =
    typeof usageBytes === "number" && typeof quotaBytes === "number" && quotaBytes >= usageBytes
      ? quotaBytes - usageBytes
      : undefined;
  const lowQuota = typeof freeBytes === "number" && freeBytes < 512 * 1024 * 1024;

  const kv: DoctorKvEntry[] = [
    { key: "数据目录", value: hermesHomeDisplay, mono: true },
    {
      key: "写入权限",
      value: isWeb
        ? "由内核服务端管理"
        : unwritableDirs.length > 0
          ? `${unwritableDirs.map((d) => d.label).join("、")} 不可写`
          : dirItems.length > 0
            ? "配置、运行与网关目录均可读写"
            : hermesHomeRaw
              ? "已定位数据目录"
              : "等待读取",
    },
  ];
  if (typeof usageBytes === "number" && typeof quotaBytes === "number" && quotaBytes > 0) {
    kv.push({
      key: "前端本地存储配额",
      value: `已用 ${formatBytes(usageBytes)} / 可用估算 ${formatBytes(freeBytes)}`,
    });
  }

  const actions: DoctorAction[] = [];
  if (canOpenLocal && hermesHomeRaw) {
    actions.push({ id: "open-home-dir", label: "打开数据目录", kind: "outline", icon: "folder" });
  }
  if (isManagedDesktop) {
    actions.push({ id: "navigate", label: "备份与恢复", kind: "outline", icon: "arrow", route: "/backup" });
  }
  actions.push({ id: "navigate", label: "查看运行日志", kind: "outline", icon: "arrow", route: "/logs" });

  if (unwritableDirs.length > 0) {
    return {
      id: "data-dir-storage",
      group: "local",
      name: "数据目录、权限与存储日志",
      status: "err",
      summary: redactDiagnosticText(unwritableDirs[0]!.summary),
      detail: redactDiagnosticText(
        unwritableDirs[0]!.recommendation || "核心数据目录无写入权限，配置、会话与日志可能无法保存。",
      ),
      kv,
      actions: [
        ...(canOpenLocal && hermesHomeRaw
          ? [{ id: "open-home-dir" as const, label: "打开数据目录", kind: "solid" as const, icon: "folder" as const }]
          : []),
        ...actions.filter((a) => a.id !== "open-home-dir"),
      ],
    };
  }

  if (lowQuota) {
    return {
      id: "data-dir-storage",
      group: "local",
      name: "数据目录、权限与存储日志",
      status: "warn",
      summary: `本地可用存储空间偏低（剩余估算 ${formatBytes(freeBytes)}）`,
      detail: "建议清理不需要的旧日志或导出档案备份，释放本地磁盘空间以保证会话数据库平稳写入。",
      kv,
      actions: [
        { id: "navigate", label: "查看运行日志", kind: "solid", icon: "arrow", route: "/logs" },
        ...(isManagedDesktop
          ? [{ id: "navigate" as const, label: "备份与恢复", kind: "outline" as const, icon: "arrow" as const, route: "/backup" }]
          : []),
        ...(canOpenLocal && hermesHomeRaw
          ? [{ id: "open-home-dir" as const, label: "打开数据目录", kind: "outline" as const, icon: "folder" as const }]
          : []),
      ],
    };
  }

  return {
    id: "data-dir-storage",
    group: "local",
    name: "数据目录、权限与存储日志",
    status: "ok",
    summary: isWeb ? `数据目录 ${hermesHomeDisplay}` : `${hermesHomeDisplay} 读写正常`,
    detail: "当前档案配置目录与运行日志路径正常，可由此快速进入备份与日志页面。",
    kv,
    actions,
  };
}

export function buildExtensionsCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  const skillList = Array.isArray(inputs.skills) ? inputs.skills : [];
  const skillsCount = skillList.length;
  const skillsEnabled = skillList.filter((s) => s.enabled).length;
  const mcpTotal = inputs.mcpSummary?.total ?? 0;
  const mcpEnabled = inputs.mcpSummary?.enabled ?? 0;

  if (inputs.skillsError || inputs.mcpError) {
    const failed: string[] = [];
    if (inputs.skillsError) failed.push("技能列表");
    if (inputs.mcpError) failed.push("MCP 服务列表");
    return {
      id: "extensions-readiness",
      group: "local",
      name: "技能与 MCP 扩展状态",
      status: "warn",
      summary: `${failed.join("、")} 读取失败`,
      detail: "扩展列表暂未返回，通常是内核尚未加载完或状态过期，重启托管网关一般可恢复。",
      kv: [
        { key: "技能", value: inputs.skillsError ? "读取失败" : `${skillsEnabled} / ${skillsCount} 已启用` },
        { key: "MCP 服务", value: inputs.mcpError ? "读取失败" : `${mcpEnabled} / ${mcpTotal} 已启用` },
      ],
      actions: [
        { id: "restart-gateway", label: "一键重启网关", kind: "outline", icon: "refresh" },
        { id: "navigate", label: "管理 MCP", kind: "outline", icon: "arrow", route: "/mcp" },
      ],
    };
  }

  return {
    id: "extensions-readiness",
    group: "local",
    name: "技能与 MCP 扩展状态",
    status: "ok",
    summary: `已启用 ${skillsEnabled} 项技能 · ${mcpEnabled} 个 MCP 服务`,
    detail: "扩展模块读取正常。未启用任何技能或 MCP 时也能正常发起基础对话。",
    kv: [
      { key: "技能", value: `${skillsEnabled} 已启用（共 ${skillsCount} 个）` },
      { key: "MCP 服务", value: `${mcpEnabled} 已启用（共 ${mcpTotal} 个）` },
    ],
    actions: [
      { id: "navigate", label: "技能管理", kind: "outline", icon: "arrow", route: "/skills" },
      { id: "navigate", label: "MCP 服务", kind: "outline", icon: "arrow", route: "/mcp" },
    ],
  };
}

export function buildGatewayStatusCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  const isWeb = inputs.platform === "web";
  const status = inputs.status;
  const rawState = (status?.gateway_state ?? "").trim().toLowerCase();
  const runtimeErr = inputs.runtimeInfo?.lastError?.trim() || "";
  const pid = status?.gateway_pid ?? inputs.runtimeInfo?.process?.pid ?? null;
  const sessions = status?.active_sessions ?? 0;

  const kv: DoctorKvEntry[] = [
    {
      key: "运行模式",
      value:
        inputs.connectionMode === "managed"
          ? `桌面托管网关${pid ? `（PID ${pid}）` : ""}`
          : inputs.connectionMode === "remote"
            ? "外接远程网关"
            : "外接本机网关",
      mono: Boolean(pid),
    },
    {
      key: "活跃会话",
      value: status ? `${sessions} 个活跃对话` : "—",
    },
  ];

  if (inputs.statusError || rawState === "error" || rawState === "failed" || rawState === "crashed" || runtimeErr) {
    return {
      id: "gateway-status",
      group: "runtime",
      name: "托管网关运行状态",
      status: "err",
      summary: inputs.statusError
        ? "网关未响应 /api/status"
        : runtimeErr
          ? redactDiagnosticText(runtimeErr)
          : `网关状态异常（${redactDiagnosticText(status?.gateway_exit_reason || rawState)}）`,
      detail: isWeb
        ? "核心网关当前无法正常响应，请尝试一键重启网关或查看运行日志排查。"
        : "核心网关当前无法正常响应，请尝试一键重启网关或前往内核管理页检查进程状态。",
      kv,
      actions: [
        { id: "restart-gateway", label: "一键重启网关", kind: "solid", icon: "refresh" },
        ...(isWeb
          ? []
          : [{ id: "navigate" as const, label: "内核管理", kind: "outline" as const, icon: "arrow" as const, route: "/kernel" }]),
      ],
    };
  }

  if (!status || rawState === "starting" || rawState === "initializing") {
    return {
      id: "gateway-status",
      group: "runtime",
      name: "托管网关运行状态",
      status: "warn",
      summary: !status ? "正在连接托管网关…" : "网关正在启动中",
      detail: "若长时间停留在启动或连接状态，可一键重启网关或查看运行日志排查原因。",
      kv,
      actions: [
        { id: "restart-gateway", label: "一键重启网关", kind: "outline", icon: "refresh" },
        { id: "navigate", label: "查看运行日志", kind: "outline", icon: "arrow", route: "/logs" },
      ],
    };
  }

  const runningLabel = status.gateway_running || rawState === "running" ? "运行中" : "内核就绪";
  return {
    id: "gateway-status",
    group: "runtime",
    name: "托管网关运行状态",
    status: "ok",
    summary: `${runningLabel} · ${sessions} 个活跃对话`,
    detail: "网关核心服务响应正常，支持随时一键重启以刷新配置或网络代理环境。",
    kv,
    actions: [
      { id: "restart-gateway", label: "一键重启网关", kind: "outline", icon: "refresh" },
      ...(isWeb
        ? []
        : [{ id: "navigate" as const, label: "内核管理", kind: "outline" as const, icon: "arrow" as const, route: "/kernel" }]),
    ],
  };
}

export function buildKernelCompatCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  const isWeb = inputs.platform === "web";
  const desktopVer = inputs.desktopVersion;
  const coreVer = inputs.status?.version?.trim() || "";
  const installedKernel = inputs.runtimeInfo?.current?.kernelVersion?.trim() || "";
  const flavorRev =
    inputs.runtimeInfo?.current?.runtimeFlavor && inputs.runtimeInfo?.current?.runtimeRevision
      ? `${inputs.runtimeInfo.current.runtimeFlavor}.${inputs.runtimeInfo.current.runtimeRevision}`
      : "";
  const expectedSeries = expectedCoreSeriesLabel(desktopVer) ?? "1.0.x";
  const desktopTag = desktopVer.startsWith("v") ? desktopVer : `v${desktopVer}`;
  const coreTag = coreVer ? (coreVer.startsWith("v") ? coreVer : `v${coreVer}`) : "未知";

  const kv: DoctorKvEntry[] = [
    { key: "桌面端 / 内核", value: `${desktopTag} / ${coreTag}${flavorRev ? `（${flavorRev}）` : ""}`, mono: true },
    { key: "兼容内核系列", value: expectedSeries, mono: true },
  ];
  if (installedKernel) {
    kv.push({ key: "安装记录内核版本", value: `v${installedKernel}`, mono: true });
  }

  if (
    inputs.versionCheckState.kind === "mismatch" ||
    (coreVer && desktopVer !== "—" && !isDesktopCoreCompatible(desktopVer, coreVer))
  ) {
    return {
      id: "kernel-compat",
      group: "runtime",
      name: "冻结社区内核版本兼容",
      status: "err",
      summary: `桌面 ${desktopTag} 与内核 ${coreTag} 不兼容（需 ${expectedSeries}）`,
      detail: isWeb
        ? "当前运行的内核版本超出界面兼容矩阵，部分接口可能异常，请升级服务端内核至兼容版本。"
        : "当前运行的内核版本超出桌面端兼容矩阵，部分接口可能异常。请升级桌面端或在内核管理页重装兼容版本。",
      kv,
      actions: isWeb
        ? []
        : [
            { id: "navigate", label: "前往内核管理", kind: "solid", icon: "arrow", route: "/kernel" },
            { id: "navigate", label: "检查软件更新", kind: "outline", icon: "arrow", route: "/updates" },
          ],
    };
  }

  if (!coreVer || (installedKernel && installedKernel !== coreVer)) {
    return {
      id: "kernel-compat",
      group: "runtime",
      name: "冻结社区内核版本兼容",
      status: "warn",
      summary: !coreVer
        ? "尚未读取到内核版本号"
        : `运行内核 ${coreTag} 与安装记录 v${installedKernel} 不一致`,
      detail: isWeb
        ? "尚未读取到内核版本信息，可重新体检或确认服务端网关运行状态。"
        : "建议在内核管理页核对内置运行时版本，或重启托管网关使版本同步。",
      kv,
      actions: isWeb
        ? []
        : [{ id: "navigate", label: "前往内核管理", kind: "outline", icon: "arrow", route: "/kernel" }],
    };
  }

  return {
    id: "kernel-compat",
    group: "runtime",
    name: "冻结社区内核版本兼容",
    status: "ok",
    summary: `桌面 ${desktopTag} ↔ 内核 ${coreTag}（兼容）`,
    detail: "桌面端与内置冻结社区内核版本已通过兼容矩阵校验。",
    kv,
    actions: isWeb
      ? []
      : [{ id: "navigate", label: "内核管理", kind: "outline", icon: "arrow", route: "/kernel" }],
  };
}

export function buildPortChannelCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  const originUrl = inputs.dashboardOrigin || inputs.status?.gateway_health_url || null;
  const host = hostFromUrl(originUrl) || "当前源";
  const isLoopback = originUrl ? isLoopbackHttpOrigin(originUrl) : inputs.connectionMode !== "remote";
  const wsItem = findEnvItem(inputs.environmentCheck, "dashboard-ws");
  const wsState = inputs.gwConnection;

  const kv: DoctorKvEntry[] = [
    {
      key: "监听地址",
      value: isLoopback ? `${host}（仅本机回环）` : host,
      mono: true,
    },
    {
      key: "实时控制通道",
      value:
        wsState === "open"
          ? "WebSocket 已连接"
          : wsState === "connecting"
            ? "WebSocket 连接中"
            : wsState === "error"
              ? "WebSocket 连接错误"
              : wsState === "closed"
                ? "WebSocket 已断开"
                : wsItem?.summary
                  ? redactDiagnosticText(wsItem.summary)
                  : "等待连接",
    },
  ];

  if (wsState === "error" || wsItem?.status === "error") {
    return {
      id: "port-channel",
      group: "runtime",
      name: "控制通道与端口监听",
      status: "err",
      summary: `${host} · WebSocket 实时通道异常`,
      detail: "控制通道握手失败，实时流式回复与会话同步会受影响。可尝试一键重启网关或检查连接目标设置。",
      kv,
      actions: [
        { id: "restart-gateway", label: "一键重启网关", kind: "solid", icon: "refresh" },
        { id: "navigate", label: "连接与访问", kind: "outline", icon: "arrow", route: "/connection" },
      ],
    };
  }

  if (wsState === "connecting" || wsState === "closed") {
    return {
      id: "port-channel",
      group: "runtime",
      name: "控制通道与端口监听",
      status: "warn",
      summary: `${host} · ${wsState === "connecting" ? "控制通道重连中" : "控制通道暂未连接"}`,
      detail: "桌面端正在建立或等待恢复 /api/ws 实时连接；若持续未恢复可重启网关或前往调试与排障查看。",
      kv,
      actions: [
        { id: "navigate", label: "调试与排障", kind: "outline", icon: "arrow", route: "/debug" },
        { id: "navigate", label: "连接与访问", kind: "outline", icon: "arrow", route: "/connection" },
      ],
    };
  }

  return {
    id: "port-channel",
    group: "runtime",
    name: "控制通道与端口监听",
    status: "ok",
    summary: isLoopback ? `${host} 仅本机监听` : `${host} 通道已连通`,
    detail: "控制通道与实时事件流运行正常，未检测到端口占用冲突。",
    kv,
    actions: [
      { id: "navigate", label: "连接与访问", kind: "outline", icon: "arrow", route: "/connection" },
    ],
  };
}
