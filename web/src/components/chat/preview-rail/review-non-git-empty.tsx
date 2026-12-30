import { SysClockIcon } from "@hermes/icons";
import s from "./review-tab.module.css";

interface ReviewNonGitEmptyProps {
  onOpenCheckpoints?: () => void;
}

export function ReviewNonGitEmpty({ onOpenCheckpoints }: ReviewNonGitEmptyProps) {
  return (
    <div className={s.centerState} data-testid="review-non-git-empty">
      <div className={s.stateCard}>
        <div className={s.stateIcon} aria-hidden="true">
          <SysClockIcon size={20} />
        </div>
        <h3 className={s.stateTitle}>当前目录不是 Git 仓库</h3>
        <p className={s.stateDesc}>
          仍可通过会话的文件检查点按轮次对比或恢复本地修改。
        </p>
        {onOpenCheckpoints ? (
          <button
            type="button"
            className={s.primaryBtn}
            data-testid="review-open-checkpoints-btn"
            onClick={onOpenCheckpoints}
          >
            <SysClockIcon size={12} aria-hidden="true" />
            <span>打开文件检查点</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
