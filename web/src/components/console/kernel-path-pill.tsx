import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { useEffect, useRef, useState } from "react";
import {
  ChatCopyIcon,
  CtrlChevronDownIcon,
  DocFolderIcon,
} from "@hermes/icons";
import { detectHostOS, runtime } from "@/lib/runtime";
import { formatOperationError } from "@/lib/error-normalizer";
import { writeTerminalClipboardText } from "@/lib/terminal-bridge";
import { formatShortKernelPath, type TerminalStatus } from "@/stores/terminal";
import { formatKernelBinDisplay } from "./terminal-path-utils";
import s from "./kernel-path-pill.module.css";

export interface KernelPathPillProps {
  cwd: string | null | undefined;
  hermesHome: string | null | undefined;
  hermesBin: string | null | undefined;
  hermesReady?: boolean | null;
  status?: TerminalStatus;
  runtimeVersion: string | null | undefined;
  compact?: boolean;
  onNotify?: (message: string) => void;
}

export function KernelPathPill({
  cwd,
  hermesHome,
  hermesBin,
  hermesReady = null,
  status,
  runtimeVersion,
  compact = false,
  onNotify,
}: KernelPathPillProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const primaryPath = (cwd || hermesHome || "").trim();
  const shortLabel = formatShortKernelPath(primaryPath || hermesHome);
  const displayHomePath = primaryPath || "runtime/hermes-home";
  const displayBin = formatKernelBinDisplay(hermesBin, runtimeVersion, hermesReady);
  const hostOS = detectHostOS();
  const revealLabel =
    hostOS === "macos"
      ? compact
        ? "访达打开"
        : "在访达中打开"
      : compact
        ? "打开目录"
        : "在文件管理器中打开";
  const canReveal =
    Boolean(primaryPath) &&
    !runtime.isRemote() &&
    typeof window !== "undefined" &&
    typeof window.hermesDesktop?.openWorkspacePath === "function";

  const badge =
    hermesReady === false
      ? { tone: "warn" as const, text: "未检测到内置 CLI" }
      : status === "starting" && hermesReady == null && !hermesBin
        ? { tone: "neutral" as const, text: "检测中" }
        : { tone: "ok" as const, text: "PATH 已挂载" };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && event.target instanceof Node && wrapRef.current.contains(event.target)) {
        return;
      }
      setOpen(false);
    };
    const unbindEscape = registerEscapeHandler({
      id: "kernel-path-popover", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="kernel-path-popover"]',
      handler: () => { setOpen(false); return true; },
    });
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      unbindEscape();
    };
  }, [open]);

  const handleCopyPath = async () => {
    const target = primaryPath || shortLabel;
    const ok = await writeTerminalClipboardText(target);
    setOpen(false);
    onNotify?.(ok ? "已复制目录路径" : "复制失败");
  };

  const handleRevealPath = async () => {
    if (!primaryPath || !window.hermesDesktop?.openWorkspacePath) return;
    setOpen(false);
    try {
      await window.hermesDesktop.openWorkspacePath({ path: primaryPath });
      onNotify?.(`已打开 ${shortLabel}`);
    } catch (err) {
      onNotify?.(formatOperationError(err, "打开目录"));
    }
  };

  return (
    <div
      className={s.kernelPathWrap}
      data-compact={compact ? "true" : undefined}
      ref={wrapRef}
    >
      <button
        type="button"
        className={s.kernelPathPill}
        data-testid="kernel-path-pill"
        data-compact={compact ? "true" : undefined}
        data-open={open ? "true" : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        title={`当前目录：${displayHomePath}`}
      >
        <DocFolderIcon size={12} aria-hidden="true" />
        <span className={s.kernelPathLabel}>{shortLabel}</span>
        <CtrlChevronDownIcon size={12} aria-hidden="true" />
      </button>

      {open ? (
        <div
          className={s.kernelPopover}
          data-compact={compact ? "true" : undefined}
          role="dialog"
          aria-label="工作目录与命令路径"
          data-testid="kernel-path-popover"
        >
          <div className={s.kpHead}>
            <span>工作目录</span>
            <span
              className={s.kpBadge}
              data-tone={badge.tone}
              data-testid="kernel-path-badge"
            >
              {badge.text}
            </span>
          </div>

          <div className={s.kpField}>
            <span className={s.kpLabel}>工作目录（HERMES_HOME）</span>
            <div className={s.kpPathBox} data-testid="kernel-path-home-value">
              {displayHomePath}
            </div>
          </div>

          <div className={s.kpField}>
            <span className={s.kpLabel}>Hermes 命令路径</span>
            <div className={s.kpPathBox} data-testid="kernel-path-bin-value">
              {displayBin}
            </div>
          </div>

          <div className={s.kpActions}>
            <button
              type="button"
              className={s.kpBtn}
              data-testid="kernel-path-copy"
              onClick={() => void handleCopyPath()}
            >
              <ChatCopyIcon size={12} aria-hidden="true" />
              <span>复制路径</span>
            </button>
            <button
              type="button"
              className={`${s.kpBtn} ${s.kpBtnPrimary}`}
              data-testid="kernel-path-reveal"
              disabled={!canReveal}
              title={canReveal ? `打开 ${primaryPath}` : "仅桌面端支持打开本地目录"}
              onClick={() => void handleRevealPath()}
            >
              <DocFolderIcon size={12} aria-hidden="true" />
              <span>{revealLabel}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
