import type { SessionSurfaceMode } from "@hermes/protocol";
import { AiGitBranchIcon, ChatStopIcon, SysInfoIcon } from "@hermes/icons";
import s from "./im-surface-dock.module.css";

export interface ImSurfaceDockProps {
  mode: Exclude<SessionSurfaceMode, "local">;
  busy: boolean;
  stopping: boolean;
  forking: boolean;
  forkUnsupported: boolean;
  forkError: string | null;
  onStop: () => void;
  onFork: () => void;
}

/**
 * Surface-mode dock/banner for non-local IM / history conversations (H200 Batch 4):
 * - `live_im`: replaces the composer with a locked live-mirror bar allowing approval/clarify,
 *   stopping the active turn, and explicitly forking to a same-profile local desktop session.
 * - `detached`: renders a compact informational strip above the unlocked desktop composer.
 * - `read_only`: replaces the composer with a clear read-only notice.
 */
export function ImSurfaceDock({
  mode,
  busy,
  stopping,
  forking,
  forkUnsupported,
  forkError,
  onStop,
  onFork,
}: ImSurfaceDockProps) {
  if (mode === "detached") {
    return (
      <div className={s.detachedBanner} data-testid="im-detached-banner" role="status">
        <div className={s.bannerLead}>
          <SysInfoIcon size={16} className={s.infoIcon} aria-hidden="true" />
          <span className={s.bannerText}>
            原消息平台聊天已切换到其他对话。你可以直接在这里继续，回复仅保留在桌面端，不会发回原平台。
          </span>
        </div>
        <div className={s.actions}>
          {!forkUnsupported ? (
            <button
              type="button"
              className={s.secondaryBtn}
              data-testid="im-fork-local-btn"
              disabled={forking}
              onClick={onFork}
            >
              <AiGitBranchIcon size={16} aria-hidden="true" />
              <span>{forking ? "正在创建分支…" : "另开桌面对话"}</span>
            </button>
          ) : null}
        </div>
        {forkError ? (
          <div className={s.errorLine} role="alert" data-testid="im-fork-error">
            {forkError}
          </div>
        ) : null}
      </div>
    );
  }

  if (mode === "read_only") {
    return (
      <div className={s.lockedDock} data-testid="im-readonly-dock" role="status">
        <div className={s.bannerLead}>
          <SysInfoIcon size={16} className={s.infoIcon} aria-hidden="true" />
          <div className={s.copyGroup}>
            <div className={s.title}>只读历史对话</div>
            <div className={s.desc}>这条对话不能继续回复，仅可查看记录。</div>
          </div>
        </div>
      </div>
    );
  }

  // mode === "live_im"
  return (
    <div className={s.lockedDock} data-testid="im-live-mirror-dock" role="region" aria-label="消息平台实时同步">
      <div className={s.dockHeader}>
        <div className={s.bannerLead}>
          <span className={s.liveDot} data-busy={busy ? "true" : undefined} aria-hidden="true" />
          <div className={s.copyGroup}>
            <div className={s.title}>消息平台实时同步</div>
            <div className={s.desc}>
              为避免打断原聊天，此处仅同步显示对话进度；你可以直接审批工具请求或停止当前回复。
            </div>
          </div>
        </div>

        <div className={s.actions}>
          {busy ? (
            <button
              type="button"
              className={s.stopBtn}
              data-testid="im-mirror-stop-btn"
              disabled={stopping}
              onClick={onStop}
            >
              <ChatStopIcon size={16} aria-hidden="true" />
              <span>{stopping ? "正在停止…" : "停止当前回复"}</span>
            </button>
          ) : null}

          {!forkUnsupported ? (
            <button
              type="button"
              className={s.primaryBtn}
              data-testid="im-fork-local-btn"
              disabled={forking}
              onClick={onFork}
            >
              <AiGitBranchIcon size={16} aria-hidden="true" />
              <span>{forking ? "正在创建分支…" : "在桌面端继续"}</span>
            </button>
          ) : null}
        </div>
      </div>

      {forkUnsupported ? (
        <div className={s.hintLine} data-testid="im-fork-unsupported-hint">
          当前内核版本暂不支持「在桌面端继续」，升级内核后可用。
        </div>
      ) : null}

      {forkError ? (
        <div className={s.errorLine} role="alert" data-testid="im-fork-error">
          {forkError}
        </div>
      ) : null}
    </div>
  );
}
