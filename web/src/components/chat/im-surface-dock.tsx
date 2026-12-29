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
            原 IM 聊天已切换至其他会话。你可以直接在此继续对话，回复仅保留在桌面端，不会发回原 IM。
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
              <span>{forking ? "正在创建分支…" : "另开桌面分支"}</span>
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
            <div className={s.title}>只读历史会话</div>
            <div className={s.desc}>当前会话没有可继续的交互路由，输入区已锁定。</div>
          </div>
        </div>
      </div>
    );
  }

  // mode === "live_im"
  return (
    <div className={s.lockedDock} data-testid="im-live-mirror-dock" role="region" aria-label="实时 IM 会话镜像">
      <div className={s.dockHeader}>
        <div className={s.bannerLead}>
          <span className={s.liveDot} data-busy={busy ? "true" : undefined} aria-hidden="true" />
          <div className={s.copyGroup}>
            <div className={s.title}>实时 IM 会话镜像</div>
            <div className={s.desc}>
              输入区已锁定以避免干扰原聊天。此处实时同步正文与工具状态，可直接处理审批、澄清或停止当前回合。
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
              <span>{stopping ? "正在停止…" : "停止当前回合"}</span>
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
              <span>{forking ? "正在创建分支…" : "在桌面分支继续"}</span>
            </button>
          ) : null}
        </div>
      </div>

      {forkUnsupported ? (
        <div className={s.hintLine} data-testid="im-fork-unsupported-hint">
          当前内核版本暂不支持「在桌面分支继续」，升级运行时后可用。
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
