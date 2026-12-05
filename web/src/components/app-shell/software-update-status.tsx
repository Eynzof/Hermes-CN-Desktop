import { Link } from "react-router-dom";
import { ArrowUpCircle, Download, LoaderCircle } from "lucide-react";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { updateStatusLabel } from "@/lib/software-update";
import s from "./gateway-status.module.css";

interface SoftwareUpdateStatusProps {
  /** row（默认）：总是显示的一行，网关状态面板、离线页底部用；badge：顶栏提示，只在需要用户处理时出现。 */
  variant?: "row" | "badge";
}

export function SoftwareUpdateStatus({ variant = "row" }: SoftwareUpdateStatusProps) {
  const { state, supported } = useSoftwareUpdate();
  if (!supported) return null;
  const attention = !["idle", "completed", "checking"].includes(state.phase);
  if (variant === "badge" && !attention) return null;
  const label = updateStatusLabel(state);
  const Icon =
    state.phase === "downloading"
      ? Download
      : state.phase === "checking" || state.phase === "applying"
        ? LoaderCircle
        : ArrowUpCircle;
  return (
    <Link
      to="/updates"
      className={variant === "badge" ? s.updateBadge : s.updateRow}
      data-attention={attention}
      aria-label={`软件更新：${label}`}
      title="打开软件更新"
    >
      <Icon size={16} aria-hidden="true" />
      <span>{label}</span>
    </Link>
  );
}
