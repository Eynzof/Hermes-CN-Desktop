import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import {
  ChatPinIcon,
  ChatPinOffIcon,
  CtrlSpinnerIcon,
  DocDownloadIcon,
  SysWarnIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import type { SoftwareUpdateState } from "@hermes/protocol";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { DESKTOP_VERSION, versionLabel } from "@/lib/build-info";
import { openExternalUrl } from "@/lib/external-links";
import { detectHostOS } from "@/lib/runtime";
import { showsUpdateIndicator, updateStatusLabel } from "@/lib/software-update";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import { useFloatingSidebar } from "./floating-sidebar-context";
import s from "./shell-brand-header.module.css";

const DESKTOP_VERSION_PARAM = versionLabel(DESKTOP_VERSION);
const BRAND_URL = `https://hermesagent.org.cn?source=cn_desktop&version=${encodeURIComponent(DESKTOP_VERSION_PARAM)}`;

function formatUpdateWidgetLabel(state: SoftwareUpdateState): string {
  switch (state.phase) {
    case "available": {
      const targetVer = state.targets.find((item) => item.version)?.version;
      return targetVer ? `↑ ${versionLabel(targetVer)}` : "↑ 有更新";
    }
    case "downloading":
      return state.progress != null ? `↓ ${Math.floor(state.progress)}%` : "下载中";
    case "ready":
      return "重启升级";
    case "checking":
      return "检查中";
    case "applying":
      return "升级中";
    case "waiting":
      return "待升级";
    case "error":
      return "更新失败";
    default:
      return "";
  }
}

function UpdateWidgetIcon({ phase }: { phase: SoftwareUpdateState["phase"] }) {
  if (phase === "downloading") return <DocDownloadIcon size={12} aria-hidden="true" />;
  if (phase === "checking" || phase === "applying") {
    return <CtrlSpinnerIcon size={12} className={s.spinIcon} aria-hidden="true" />;
  }
  if (phase === "error") return <SysWarnIcon size={12} aria-hidden="true" />;
  return <UiUpdateIcon size={12} aria-hidden="true" />;
}

export function ShellBrandHeader() {
  const { state: updateState, supported: updateSupported } = useSoftwareUpdate();
  const { pinned, togglePinned } = useFloatingSidebar();

  const uiVersion = versionLabel(
    updateSupported && updateState.currentVersion
      ? updateState.currentVersion
      : DESKTOP_VERSION,
  );
  const showUpdateWidget = updateSupported && showsUpdateIndicator(updateState);
  const updateLabel = updateStatusLabel(updateState);
  const widgetText = showUpdateWidget ? formatUpdateWidgetLabel(updateState) : "";
  const isAttention =
    showUpdateWidget && !["idle", "completed", "checking"].includes(updateState.phase);
  const pinShortcut = detectHostOS() === "macos" ? "⌘\\" : "Ctrl+\\";
  const pinLabel = pinned ? "取消固定侧栏" : "固定侧栏";

  const openBrandSite = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalUrl(BRAND_URL);
  };

  return (
    <div
      className={s.header}
      data-testid="shell-brand-header"
      data-window-drag
      onMouseDown={onWindowDragMouseDown}
    >
      <div className={s.topRow}>
        <a
          className={s.brand}
          href={BRAND_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="打开 Hermes Agent 中文社区官网"
          title="打开 Hermes Agent 中文社区官网"
          onClick={openBrandSite}
          data-no-drag
        >
          <HermesLogoMark className={s.brandMark} size={24} />
          <span className={s.brandText}>
            <span className={s.brandTitleRow}>
              <span className={s.wordmark}>Hermes Agent</span>
              <span className={s.edition}>中文社区桌面版</span>
            </span>
            <span className={s.site}>hermesagent.org.cn</span>
          </span>
        </a>

        <button
          type="button"
          className={s.pinBtn}
          data-testid="sidebar-pin-toggle"
          data-pinned={pinned ? "true" : "false"}
          aria-label={pinLabel}
          aria-pressed={pinned}
          title={`${pinLabel} (${pinShortcut})`}
          onClick={() => togglePinned({ keepOpenOnUnpin: true })}
          data-no-drag
        >
          {pinned ? (
            <ChatPinOffIcon size={12} aria-hidden="true" />
          ) : (
            <ChatPinIcon size={12} aria-hidden="true" />
          )}
        </button>
      </div>

      <div className={s.versionRow} data-no-drag>
        <Link
          to="/updates"
          className={s.versionPill}
          data-testid="shell-version-pill"
          aria-label={
            updateSupported
              ? `软件更新：${updateLabel}`
              : `当前界面版本 ${uiVersion}，打开软件更新`
          }
          title={
            updateSupported
              ? `界面 ${uiVersion} · ${updateLabel} · 点击查看更新`
              : `界面 ${uiVersion} · 打开软件更新`
          }
        >
          <span>{uiVersion}</span>
        </Link>

        {showUpdateWidget ? (
          <Link
            to="/updates"
            className={s.updateWidget}
            data-testid="shell-update-widget"
            data-phase={updateState.phase}
            data-attention={isAttention ? "true" : "false"}
            aria-label={`升级提示：${updateLabel}`}
            title={`${updateLabel} · 点击前往软件更新`}
          >
            <UpdateWidgetIcon phase={updateState.phase} />
            <span className={s.updateWidgetText}>{widgetText}</span>
          </Link>
        ) : null}
      </div>
    </div>
  );
}
