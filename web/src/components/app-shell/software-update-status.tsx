import { Link } from "react-router-dom";
import { CtrlSpinnerIcon, DocDownloadIcon, UiUpdateIcon } from "@hermes/icons";
import type { SoftwareUpdateState } from "@hermes/protocol";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { showsUpdateIndicator, updateStatusLabel } from "@/lib/software-update";
import type { SidebarVersionLine, SidebarVersionRows } from "./sidebar-version-tag";
import s from "./app-status-bar.module.css";

function VersionCell({ line }: { line: SidebarVersionLine }) {
  const hasCommit = Boolean(line.commit && line.commit !== "—");
  return (
    <span className={s.versionCell}>
      <span className={s.lbl}>{line.label}</span>
      <span className={s.val}>{line.version}</span>
      {hasCommit ? (
        <span className={`${s.val} ${s.versionCommit} ${s.srOnly}`}>{line.commit}</span>
      ) : null}
    </span>
  );
}

function UpdateIcon({ phase }: { phase: SoftwareUpdateState["phase"] }) {
  if (phase === "downloading") return <DocDownloadIcon size={12} aria-hidden="true" />;
  if (phase === "checking" || phase === "applying") return <CtrlSpinnerIcon size={12} aria-hidden="true" />;
  return <UiUpdateIcon size={12} aria-hidden="true" />;
}

/**
 * 状态栏右侧的「内核 · 界面 · 软件更新」一组，整组点开软件更新页。
 * 只有检查中、有更新、下载中、待重启、出错等状态才带图标和状态文字；
 * 没有可用更新时只显示版本。PE 模式不传 versions，此时只显示应用版本。
 */
export function SoftwareUpdateStatus({ versions }: { versions?: SidebarVersionRows }) {
  const { state, supported } = useSoftwareUpdate();
  const cells = versions ? (
    <>
      <VersionCell line={versions.kernelLine} />
      <span className={s.sep} />
      <VersionCell line={versions.uiLine} />
    </>
  ) : null;
  if (!supported) {
    return cells ? <span className={s.versionGroup} title={versions?.title}>{cells}</span> : null;
  }
  const label = updateStatusLabel(state);
  const indicator = showsUpdateIndicator(state);
  return (
    <Link
      to="/updates"
      className={`${s.versionGroup} ${s.versionLink}`}
      aria-label={`软件更新：${label}`}
      title={versions ? `打开软件更新\n${versions.title}` : "打开软件更新"}
    >
      {cells}
      {indicator ? (
        <>
          {cells && <span className={s.sep} />}
          <span
            className={s.updateBadge}
            data-phase={state.phase}
            data-attention={!["idle", "completed", "checking"].includes(state.phase)}
          >
            <UpdateIcon phase={state.phase} />
            <span>{label}</span>
          </span>
        </>
      ) : !cells && <span className={s.val}>{label}</span>}
    </Link>
  );
}
