/// <reference path="../styles.d.ts" />
/**
 * Monochrome 8-plaque `记忆年鉴` modal driven strictly by real `/v1/journey`
 * milestones. Zero RPG XP bars or gamified streaks; clicking an unlocked plaque
 * flies the camera directly to its `targetPageUid`.
 */

import type { WikiJourneyDto } from "../notes";
import { formatDateYmd, mergeArchivePlaques } from "../observatory-helpers";

export interface WikiArchivePlaquesModalProps {
  readonly open: boolean;
  readonly journey: WikiJourneyDto | null;
  readonly onClose: () => void;
  readonly onSelectTargetPage: (pageUid: string) => void;
}

export function WikiArchivePlaquesModal({
  open,
  journey,
  onClose,
  onSelectTargetPage,
}: WikiArchivePlaquesModalProps) {
  if (!open) return null;

  const plaques = mergeArchivePlaques(journey?.milestones);
  const unlockedCount = plaques.filter((p) => p.unlockedAt !== null).length;

  return (
    <div
      className="wk-modal-scrim"
      data-testid="archive-plaques-modal"
      role="dialog"
      aria-modal="true"
      aria-label="记忆年鉴"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="wk-modal-box wk-plaque-modal">
        <div className="wk-modal-head">
          <div>
            <h3 className="wk-modal-title">记忆年鉴（{unlockedCount} / {plaques.length}）</h3>
            <p className="wk-modal-sub">
              每一枚铭牌都对应一条真实记录的里程碑事件，点击已点亮铭牌可定位到对应星节点。
            </p>
          </div>
          <button
            type="button"
            className="wk-icon-btn"
            data-testid="plaques-modal-close"
            aria-label="关闭年鉴弹窗"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="wk-plaque-grid">
          {plaques.map((plaque) => {
            const unlocked = plaque.unlockedAt !== null;
            const clickable = unlocked && Boolean(plaque.targetPageUid);
            return (
              <button
                key={plaque.id}
                type="button"
                className="wk-plaque"
                data-testid={`archive-plaque-${plaque.id}`}
                data-unlocked={unlocked ? "true" : "false"}
                disabled={!clickable}
                onClick={() => {
                  if (plaque.targetPageUid) {
                    onClose();
                    onSelectTargetPage(plaque.targetPageUid);
                  }
                }}
              >
                <div className="wk-plaque-top">
                  <span className="wk-plaque-name">{plaque.name}</span>
                  <span className="wk-plaque-date">
                    {unlocked ? formatDateYmd(plaque.unlockedAt) : "未点亮"}
                  </span>
                </div>
                <p className="wk-plaque-desc">
                  {unlocked ? plaque.unlockedDesc : plaque.lockedDesc}
                </p>
                <div className="wk-plaque-foot">
                  <span>{plaque.code}</span>
                  {clickable ? <span>定位星节点 →</span> : null}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
