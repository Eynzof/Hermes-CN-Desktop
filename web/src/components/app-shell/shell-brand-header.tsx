import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import {
  CtrlArrowUpIcon,
  CtrlSpinnerIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { SoftwareUpdateState } from "@hermes/protocol";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { DESKTOP_VERSION, versionLabel } from "@/lib/build-info";
import { openExternalUrl } from "@/lib/external-links";
import {
  isPassiveUpdateCheckError,
  showsUpdateIndicator,
  updateStatusLabel,
} from "@/lib/software-update";
import s from "./shell-brand-header.module.css";

const DESKTOP_VERSION_PARAM = versionLabel(DESKTOP_VERSION);
const BRAND_URL = `https://hermesagent.org.cn?source=cn_desktop&version=${encodeURIComponent(DESKTOP_VERSION_PARAM)}`;

type VersionTagTone =
  | "neutral"
  | "available"
  | "downloading"
  | "ready"
  | "waiting"
  | "error";

type VersionTagIconKind = "none" | "arrow" | "spinner" | "warn";

interface VersionTagPresentation {
  tone: VersionTagTone;
  iconKind: VersionTagIconKind;
  label: string;
  ariaLabel: string;
  title: string;
  attention: boolean;
}

function resolveTargetVersion(state: SoftwareUpdateState): string | null {
  const raw = state.targets.find((item) => item.version)?.version;
  return raw ? versionLabel(raw) : null;
}

const COMPACT_VERSION_MAX_CHARS = 7;

function resolveCompactAvailableLabel(targetVer: string | null): string {
  if (!targetVer) return "有更新";
  const bare = targetVer.replace(/^v/i, "").trim();
  if (!bare || bare.length > COMPACT_VERSION_MAX_CHARS || /-cn\./i.test(bare) || bare.includes("-")) {
    return "有更新";
  }
  return bare;
}

function resolveCompactCheckingLabel(uiVersion: string): string {
  const bare = uiVersion.replace(/^v/i, "").trim();
  if (!bare || bare.length > COMPACT_VERSION_MAX_CHARS || /-cn\./i.test(bare) || bare.includes("-")) {
    return "检查中";
  }
  return uiVersion;
}

export function resolveVersionTag(
  state: SoftwareUpdateState,
  supported: boolean,
  uiVersion: string,
  options?: { compact?: boolean },
): VersionTagPresentation {
  const compact = options?.compact ?? false;
  if (!supported) {
    return {
      tone: "neutral",
      iconKind: "none",
      label: uiVersion,
      ariaLabel: `当前界面版本 ${uiVersion}，打开软件更新`,
      title: `当前版本 ${uiVersion} · 打开软件更新`,
      attention: false,
    };
  }

  const targetVer = resolveTargetVersion(state);
  const statusText = updateStatusLabel(state);

  if (!showsUpdateIndicator(state)) {
    return {
      tone: "neutral",
      iconKind: "none",
      label: uiVersion,
      ariaLabel: `软件更新：${uiVersion}`,
      title: `当前版本 ${uiVersion} · 点击查看更新`,
      attention: false,
    };
  }

  switch (state.phase) {
    case "available": {
      const prompt = targetVer
        ? `发现新版本 ${targetVer}，点击前往更新`
        : "发现新版本，点击前往更新";
      return {
        tone: "available",
        iconKind: "arrow",
        label: compact ? resolveCompactAvailableLabel(targetVer) : (targetVer ?? "有更新"),
        ariaLabel: prompt,
        title: prompt,
        attention: true,
      };
    }
    case "downloading": {
      const progressText =
        state.progress != null
          ? `${Math.floor(state.progress)}%`
          : compact
            ? "下载"
            : "下载中";
      return {
        tone: "downloading",
        iconKind: "spinner",
        label: progressText,
        ariaLabel: `软件更新：${statusText}`,
        title: targetVer
          ? `正在下载 ${targetVer}（${statusText}），点击查看详情`
          : `${statusText} · 点击查看详情`,
        attention: true,
      };
    }
    case "ready": {
      const prompt = targetVer
        ? `新版本 ${targetVer} 已就绪，点击重启更新`
        : "更新已就绪，点击重启更新";
      return {
        tone: "ready",
        iconKind: "arrow",
        label: compact ? "待重启" : (targetVer ?? "待重启"),
        ariaLabel: prompt,
        title: prompt,
        attention: true,
      };
    }
    case "checking":
      return {
        tone: "neutral",
        iconKind: "spinner",
        label: compact ? resolveCompactCheckingLabel(uiVersion) : uiVersion,
        ariaLabel: `软件更新：${statusText}`,
        title: `${statusText} · 当前 ${uiVersion}`,
        attention: false,
      };
    case "applying":
      return {
        tone: "downloading",
        iconKind: "spinner",
        label: compact ? "升级" : "升级中",
        ariaLabel: `软件更新：${statusText}`,
        title: `${statusText} · 点击查看详情`,
        attention: true,
      };
    case "waiting":
      return {
        tone: "waiting",
        iconKind: "arrow",
        label: compact ? "待升级" : (targetVer ?? "待升级"),
        ariaLabel: `软件更新：${statusText}`,
        title: `${statusText} · 点击前往软件更新`,
        attention: true,
      };
    case "error": {
      if (isPassiveUpdateCheckError(state)) {
        const prompt = `当前版本 ${uiVersion} · 自动检查更新暂未连上，点击前往软件更新查看`;
        return {
          tone: "neutral",
          iconKind: "none",
          label: uiVersion,
          ariaLabel: prompt,
          title: prompt,
          attention: false,
        };
      }
      return {
        tone: "error",
        iconKind: "warn",
        label: compact ? "失败" : "更新失败",
        ariaLabel: `软件更新：${statusText}`,
        title: `${statusText} · 点击前往软件更新`,
        attention: true,
      };
    }
    default:
      return {
        tone: "neutral",
        iconKind: "none",
        label: uiVersion,
        ariaLabel: `软件更新：${uiVersion}`,
        title: `当前版本 ${uiVersion} · 点击查看更新`,
        attention: false,
      };
  }
}

function VersionTagIcon({ kind }: { kind: VersionTagIconKind }) {
  if (kind === "arrow") {
    return (
      <CtrlArrowUpIcon
        size={12}
        strokeWidth={2}
        className={s.tagIcon}
        data-testid="shell-version-icon"
        aria-hidden="true"
      />
    );
  }
  if (kind === "spinner") {
    return (
      <CtrlSpinnerIcon
        size={12}
        className={clsx(s.tagIcon, s.spinIcon)}
        data-testid="shell-version-icon"
        aria-hidden="true"
      />
    );
  }
  if (kind === "warn") {
    return (
      <SysWarnIcon
        size={12}
        className={s.tagIcon}
        data-testid="shell-version-icon"
        aria-hidden="true"
      />
    );
  }
  return null;
}

export function ShellBrandHeader() {
  const { state: updateState, supported: updateSupported } = useSoftwareUpdate();

  const uiVersion = versionLabel(
    updateSupported && updateState.currentVersion
      ? updateState.currentVersion
      : DESKTOP_VERSION,
  );
  const effectivePhase = updateSupported ? updateState.phase : "idle";
  const tag = resolveVersionTag(updateState, updateSupported, uiVersion);

  const openBrandSite = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalUrl(BRAND_URL);
  };

  return (
    <div
      className={s.header}
      data-testid="shell-brand-header"
      data-window-drag
    >
      <a
        className={s.brand}
        href={BRAND_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="打开 Hermes Agent 中文社区官网"
        title="打开 Hermes Agent 中文社区官网 (hermesagent.org.cn)"
        onClick={openBrandSite}
        data-no-drag
      >
        <HermesLogoMark className={s.brandMark} size={16} />
        <span className={s.brandTitle} data-testid="shell-brand-title">
          <span className={s.wordmark} data-testid="shell-brand-wordmark">
            Hermes Agent
          </span>
          <span className={s.edition} data-testid="shell-brand-edition">
            中文社区桌面版
          </span>
        </span>
      </a>

      <Link
        to="/updates"
        className={s.versionTag}
        data-testid="shell-version-pill"
        data-phase={effectivePhase}
        data-tone={tag.tone}
        data-has-icon={tag.iconKind !== "none" ? "true" : "false"}
        data-icon-kind={tag.iconKind}
        data-attention={tag.attention ? "true" : "false"}
        aria-label={tag.ariaLabel}
        title={tag.title}
        data-no-drag
      >
        <VersionTagIcon kind={tag.iconKind} />
        <span className={s.versionText}>{tag.label}</span>
      </Link>
    </div>
  );
}

/** Windows / non-macOS desktop Proposal B: compact 72px rail-top logo + version pill. */
export function RailBrandHeader() {
  const { state: updateState, supported: updateSupported } = useSoftwareUpdate();

  const uiVersion = versionLabel(
    updateSupported && updateState.currentVersion
      ? updateState.currentVersion
      : DESKTOP_VERSION,
  );
  const effectivePhase = updateSupported ? updateState.phase : "idle";
  const tag = resolveVersionTag(updateState, updateSupported, uiVersion, {
    compact: true,
  });

  const openBrandSite = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openExternalUrl(BRAND_URL);
  };

  return (
    <div className={s.compactHeader} data-testid="rail-brand-header">
      <a
        className={s.compactBrand}
        href={BRAND_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="打开 Hermes Agent 中文社区官网"
        title="打开 Hermes Agent 中文社区官网 (hermesagent.org.cn)"
        onClick={openBrandSite}
        data-testid="rail-brand-logo"
        data-no-drag
      >
        <HermesLogoMark className={s.brandMark} size={24} />
      </a>

      <Link
        to="/updates"
        className={s.versionTag}
        data-testid="shell-version-pill"
        data-compact="true"
        data-phase={effectivePhase}
        data-tone={tag.tone}
        data-has-icon={tag.iconKind !== "none" ? "true" : "false"}
        data-icon-kind={tag.iconKind}
        data-attention={tag.attention ? "true" : "false"}
        aria-label={tag.ariaLabel}
        title={tag.title}
        data-no-drag
      >
        <VersionTagIcon kind={tag.iconKind} />
        <span className={s.versionText}>{tag.label}</span>
      </Link>
    </div>
  );
}
