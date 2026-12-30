import { useEffect, useRef, useState } from "react";
import {
  ChatCopyIcon,
  CtrlChevronDownIcon,
  DocFolderIcon,
} from "@hermes/icons";
import { detectHostOS, runtime } from "@/lib/runtime";
import { writeTerminalClipboardText } from "@/lib/terminal-bridge";
import { formatShortKernelPath } from "@/stores/terminal";
import { formatKernelBinDisplay } from "./terminal-path-utils";
import s from "./kernel-path-pill.module.css";

export interface KernelPathPillProps {
  cwd: string | null | undefined;
  hermesHome: string | null | undefined;
  hermesBin: string | null | undefined;
  runtimeVersion: string | null | undefined;
  compact?: boolean;
  onNotify?: (message: string) => void;
}

export function KernelPathPill({
  cwd,
  hermesHome,
  hermesBin,
  runtimeVersion,
  compact = false,
  onNotify,
}: KernelPathPillProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const primaryPath = (cwd || hermesHome || "").trim();
  const shortLabel = formatShortKernelPath(primaryPath || hermesHome);
  const displayHomePath = primaryPath || "runtime/hermes-home（社区版内置内核目录）";
  const displayBin = formatKernelBinDisplay(hermesBin, runtimeVersion);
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

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && event.target instanceof Node && wrapRef.current.contains(event.target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const handleCopyPath = async () => {
    const target = primaryPath || shortLabel;
    const ok = await writeTerminalClipboardText(target);
    setOpen(false);
    onNotify?.(ok ? "已复制社区版内置内核路径到剪贴板" : "复制路径失败，请手动选中复制");
  };

  const handleRevealPath = async () => {
    if (!primaryPath || !window.hermesDesktop?.openWorkspacePath) return;
    setOpen(false);
    try {
      await window.hermesDesktop.openWorkspacePath({ path: primaryPath });
      onNotify?.(`已在系统文件管理器中打开 ${shortLabel}`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "打开内核目录失败");
    }
  };

  return (
    <div className={s.kernelPathWrap} ref={wrapRef}>
      <button
        type="button"
        className={s.kernelPathPill}
        data-testid="kernel-path-pill"
        data-compact={compact ? "true" : undefined}
        data-open={open ? "true" : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        title={`当前目录：${displayHomePath}（点击查看完整路径、复制或打开目录）`}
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
          aria-label="社区版内置内核路径"
          data-testid="kernel-path-popover"
        >
          <div className={s.kpHead}>
            <span>社区版内置内核目录</span>
            <span className={s.kpBadge}>PATH 已自动挂载</span>
          </div>

          <div className={s.kpField}>
            <span className={s.kpLabel}>当前工作目录（HERMES_HOME）</span>
            <div className={s.kpPathBox} data-testid="kernel-path-home-value">
              {displayHomePath}
            </div>
          </div>

          <div className={s.kpField}>
            <span className={s.kpLabel}>内置命令行程序</span>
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
              <span>{compact ? "复制路径" : "复制完整路径"}</span>
            </button>
            <button
              type="button"
              className={`${s.kpBtn} ${s.kpBtnPrimary}`}
              data-testid="kernel-path-reveal"
              disabled={!canReveal}
              title={canReveal ? `在系统文件管理器中打开 ${primaryPath}` : "仅桌面端支持打开本地目录"}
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
