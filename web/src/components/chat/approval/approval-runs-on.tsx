import {
  DocBundleIcon,
  ImCloudIcon,
  ImDesktopIcon,
  ImGatewayIcon,
} from "@hermes/icons";
import type { ApprovalBoundary } from "@hermes/protocol";
import s from "./approval-card.module.css";

export type RunsOnRisk = "high" | "sandbox" | "remote" | "other";

export interface RunsOnDisplay {
  label: string;
  hint: string;
  risk: RunsOnRisk;
  kind: "local" | "device" | "docker" | "ssh" | "sandbox" | "other";
}

const CLOUD_SANDBOX_BACKENDS = new Set([
  "modal",
  "managed_modal",
  "daytona",
  "vercel_sandbox",
]);

export function describeRunsOn(runsOn?: string | null): RunsOnDisplay | null {
  const key = runsOn?.trim();
  if (!key) return null;
  if (key === "local") {
    return {
      label: "执行位置：本机（高风险）",
      hint: "直接在当前本机执行，无容器沙箱隔离",
      risk: "high",
      kind: "local",
    };
  }
  if (key === "device") {
    return {
      label: "执行位置：设备（你的电脑）",
      hint: "在你的电脑上直接执行，位于智能体沙箱之外",
      risk: "high",
      kind: "device",
    };
  }
  if (key === "docker") {
    return {
      label: "执行位置：Docker 沙箱",
      hint: "在 Docker 容器中执行，可能影响已挂载目录",
      risk: "sandbox",
      kind: "docker",
    };
  }
  if (key === "ssh") {
    return {
      label: "执行位置：SSH 远端",
      hint: "通过 SSH 在远端主机上执行",
      risk: "remote",
      kind: "ssh",
    };
  }
  if (CLOUD_SANDBOX_BACKENDS.has(key)) {
    return {
      label: "执行位置：云沙盒",
      hint: `在云沙盒（${key}）环境中执行`,
      risk: "sandbox",
      kind: "sandbox",
    };
  }
  return {
    label: `执行位置：${key}`,
    hint: `在 ${key} 后端环境中执行`,
    risk: "other",
    kind: "other",
  };
}

const SOURCE_LABELS: Record<"verified" | "configured" | "unknown", string> = {
  verified: "已验证",
  configured: "已配置",
  unknown: "未知",
};

const AVAILABILITY_LABELS: Record<ApprovalBoundary["availability"], string> = {
  verified: "已验证可用",
  configured: "已配置（未探测）",
  unavailable: "不可用",
  unknown: "未知",
};

const NETWORK_LABELS: Record<ApprovalBoundary["network"]["policy"], string> = {
  unrestricted: "不限外网",
  on: "允许联网",
  off: "离线（无网络）",
  unknown: "未报告",
};

export interface BoundaryFactDisplay {
  key: "host" | "availability" | "mounts" | "network";
  label: string;
  value: string;
  source?: string;
  hostAccess?: boolean;
}

function formatMountsValue(mounts: ApprovalBoundary["mounts"]): string {
  switch (mounts.scope) {
    case "host":
      return "可访问宿主机目录（全部）";
    case "device":
      return "可访问你的整台电脑";
    case "listed": {
      const paths = mounts.paths ?? [];
      if (paths.length === 0) return "仅指定目录（无挂载）";
      const suffix = mounts.more_count ? ` 等另有 ${mounts.more_count} 个` : "";
      return `仅指定目录：${paths.join("、")}${suffix}`;
    }
    case "unknown":
    default:
      return "未报告";
  }
}

export function describeBoundaryFacts(boundary: ApprovalBoundary): BoundaryFactDisplay[] {
  return [
    {
      key: "host",
      label: "执行主机",
      value: boundary.host === "device" ? "你的电脑" : "智能体工具主机",
    },
    {
      key: "availability",
      label: "可用性",
      value: AVAILABILITY_LABELS[boundary.availability],
    },
    {
      key: "mounts",
      label: "挂载范围",
      value: formatMountsValue(boundary.mounts),
      source: SOURCE_LABELS[boundary.mounts.source],
      hostAccess: boundary.mounts.host_access === true,
    },
    {
      key: "network",
      label: "网络策略",
      value: NETWORK_LABELS[boundary.network.policy],
      source: SOURCE_LABELS[boundary.network.source],
    },
  ];
}

function RunsOnIcon({ kind }: { kind: RunsOnDisplay["kind"] }) {
  switch (kind) {
    case "local":
      return <ImDesktopIcon size={12} aria-hidden="true" />;
    case "device":
      return <ImDesktopIcon size={12} aria-hidden="true" />;
    case "docker":
      return <DocBundleIcon size={12} aria-hidden="true" />;
    case "ssh":
      return <ImGatewayIcon size={12} aria-hidden="true" />;
    case "sandbox":
    default:
      return <ImCloudIcon size={12} aria-hidden="true" />;
  }
}

export interface ApprovalRunsOnProps {
  runsOn?: string | null;
  boundary?: ApprovalBoundary | null;
}

export function ApprovalRunsOn({ runsOn, boundary }: ApprovalRunsOnProps) {
  const display = describeRunsOn(runsOn);
  if (!display && !boundary) return null;

  const isHighRisk =
    display?.risk === "high" ||
    boundary?.host === "device" ||
    boundary?.mounts.scope === "host" ||
    boundary?.mounts.host_access === true;

  const facts = boundary ? describeBoundaryFacts(boundary) : [];

  return (
    <div
      className={s.runsOnSection}
      data-runs-on={runsOn ?? undefined}
      data-risk={isHighRisk ? "high" : "normal"}
      data-testid="approval-runs-on"
    >
      {display ? (
        <div className={s.runsOnHead}>
          <span
            className={s.runsOnBadge}
            data-risk={display.risk === "high" ? "high" : "normal"}
            data-testid="approval-runs-on-badge"
          >
            <RunsOnIcon kind={display.kind} />
            <span>{display.label}</span>
          </span>
          <span className={s.runsOnHint}>{display.hint}</span>
        </div>
      ) : null}

      {boundary?.availability === "unavailable" ? (
        <p
          className={s.unavailableAlert}
          role="alert"
          data-testid="approval-boundary-unavailable"
        >
          当前执行环境不可用。此命令不会运行，Hermes 也不会改在其他环境执行。
        </p>
      ) : null}

      {facts.length > 0 ? (
        <dl className={s.boundaryGrid} data-testid="approval-boundary">
          {facts.map((fact) => (
            <div key={fact.key} style={{ display: "contents" }} data-fact={fact.key}>
              <dt>{fact.label}</dt>
              <dd>
                <span>{fact.value}</span>
                {fact.hostAccess ? (
                  <span className={s.hostAccessTag} data-testid="approval-host-access">
                    可访问宿主机目录
                  </span>
                ) : null}
                {fact.source ? (
                  <span className={s.boundarySource}>· {fact.source}</span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
