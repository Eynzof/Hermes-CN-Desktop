import { useEffect, useState } from "react";
import { CtrlCloseIcon, SysFailIcon, SysSuccessIcon } from "@hermes/icons";
import {
  dismissFileExportNotice,
  getActiveFileExportNotice,
  subscribeFileExportNotice,
  type FileExportNotice,
} from "@/lib/file-export";
import { runtime } from "@/lib/runtime";
import s from "./file-export-toast.module.css";

const AUTO_DISMISS_MS = 8_000;

function revealButtonLabel(): string {
  const host =
    typeof window !== "undefined" ? window.__HERMES_RUNTIME__?.hostPlatform : undefined;
  if (host === "macos" || host === "darwin") return "在访达中显示";
  if (host === "windows" || host === "win32") return "在资源管理器中显示";
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Mac/i.test(ua)) return "在访达中显示";
  if (/Windows/i.test(ua)) return "在资源管理器中显示";
  return "在文件管理器中显示";
}

export function FileExportToast() {
  const [notice, setNotice] = useState<FileExportNotice | null>(() =>
    getActiveFileExportNotice(),
  );
  const [hovered, setHovered] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);

  useEffect(() => {
    setNotice(getActiveFileExportNotice());
    return subscribeFileExportNotice((next) => {
      setRevealError(null);
      setHovered(false);
      setNotice(next);
    });
  }, []);

  useEffect(() => {
    if (!notice) {
      setHovered(false);
      return;
    }
    if (hovered) return;
    const timer = window.setTimeout(() => {
      dismissFileExportNotice(notice.id);
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [hovered, notice]);

  if (!notice) return null;

  const canReveal =
    notice.kind === "saved" &&
    notice.mode === "desktop" &&
    Boolean(notice.savedPath) &&
    !runtime.isRemote() &&
    typeof window !== "undefined" &&
    typeof window.hermesDesktop?.revealInFileManager === "function";

  const handleReveal = async () => {
    if (notice.kind !== "saved" || !notice.savedPath) return;
    setRevealError(null);
    try {
      await window.hermesDesktop?.revealInFileManager?.(notice.savedPath);
    } catch (error) {
      setRevealError(
        error instanceof Error && error.message ? error.message : "无法在文件管理器中打开",
      );
    }
  };

  const headline =
    notice.kind === "error"
      ? notice.message
      : notice.mode === "desktop" && notice.savedPath
        ? `已保存至 ${notice.savedPath}`
        : `已开始下载 ${notice.fileName}（请到浏览器默认下载目录查看）`;

  return (
    <div
      className={s.toast}
      data-tone={notice.kind === "error" ? "error" : "success"}
      role={notice.kind === "error" ? "alert" : "status"}
      aria-live={notice.kind === "error" ? "assertive" : "polite"}
      data-testid="file-export-toast"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <span className={s.iconWrap} aria-hidden="true">
        {notice.kind === "error" ? (
          <SysFailIcon size={16} />
        ) : (
          <SysSuccessIcon size={16} />
        )}
      </span>
      <div className={s.body}>
        <span className={s.message} title={headline}>
          {headline}
        </span>
        {revealError ? <span className={s.error}>{revealError}</span> : null}
      </div>
      <div className={s.actions}>
        {canReveal ? (
          <button
            type="button"
            className={s.actionBtn}
            data-testid="file-export-reveal-btn"
            onClick={() => void handleReveal()}
          >
            {revealButtonLabel()}
          </button>
        ) : null}
        <button
          type="button"
          className={s.closeBtn}
          aria-label="关闭导出提示"
          title="关闭"
          onClick={() => {
            setHovered(false);
            dismissFileExportNotice(notice.id);
          }}
        >
          <CtrlCloseIcon size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
