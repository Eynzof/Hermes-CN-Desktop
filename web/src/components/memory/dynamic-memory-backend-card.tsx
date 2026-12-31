import { Link } from "react-router-dom";
import { CtrlCheckIcon } from "@hermes/icons";
import { useMemoryProviderStatus, type MemoryProviderOption } from "@/hooks/use-memory";
import {
  getMemoryBackendMeta,
  memoryBackendState,
  memoryProviderRoutePath,
} from "./memory-backend-utils";
import s from "./memory-backends.module.css";

export interface DynamicMemoryBackendCardProps {
  readonly option: MemoryProviderOption;
  readonly isActive: boolean;
}

export function DynamicMemoryBackendCard({
  option,
  isActive,
}: DynamicMemoryBackendCardProps) {
  const statusQuery = useMemoryProviderStatus(option.name, true);
  const status = statusQuery.data;
  const meta = getMemoryBackendMeta(option.name, option.description, option.label);
  const state = status
    ? memoryBackendState(status)
    : option.available
      ? { label: isActive ? "当前启用" as const : "在线可用" as const, tone: isActive ? "active" as const : "ok" as const }
      : { label: "未配置" as const, tone: "muted" as const };
  const active = isActive || Boolean(status?.active);

  return (
    <Link
      to={memoryProviderRoutePath(option.name)}
      className={s.backendLink}
      data-testid={`memory-backend-card-${option.name}`}
      data-active={active ? "true" : undefined}
    >
      <span className={s.backendCardHead}>
        <strong>{meta.label}</strong>
        <em className={s.stateBadge} data-tone={state.tone}>{state.label}</em>
      </span>
      <span>{meta.description}</span>
      <small>
        {status?.version ? `v${status.version}` : statusQuery.isFetching ? "检测中…" : option.status || "版本未知"}
        {active && <b><CtrlCheckIcon size={12} /> 当前</b>}
      </small>
    </Link>
  );
}
