import { CtrlCloseIcon, DocFolderIcon } from "@hermes/icons";
import { truncateMiddle } from "@/lib/truncate-middle";
import p from "./composer-workspace-pill.module.css";

export interface ComposerWorkspacePillProps {
  workspacePath: string;
  workspaceName: string;
  disabled: boolean;
  onPick: () => void;
  onClear: () => void;
}

export function ComposerWorkspacePill({
  workspacePath,
  workspaceName,
  disabled,
  onPick,
  onClear,
}: ComposerWorkspacePillProps) {
  const nameCharacters = Array.from(workspaceName);

  if (!workspacePath) {
    return (
      <button
        className={p.emptyBtn}
        type="button"
        onClick={onPick}
        disabled={disabled}
        title="选择工作区"
        aria-label="选择工作区"
      >
        <DocFolderIcon className={p.icon} aria-hidden="true" />
        <span className={p.emptyLabel}>工作区</span>
      </button>
    );
  }

  return (
    <div
      className={p.pill}
      data-testid="composer-workspace-pill"
      data-selected-workspace="true"
      data-disabled={disabled ? "true" : undefined}
    >
      <button
        className={p.mainBtn}
        type="button"
        onClick={onPick}
        disabled={disabled}
        data-active="true"
        data-selected-workspace="true"
        title={workspacePath}
        aria-label={`选择工作区，当前：${workspacePath}`}
      >
        <DocFolderIcon className={p.icon} aria-hidden="true" />
        <span className={p.fullName}>
          <span>{nameCharacters.slice(0, -4).join("")}</span>
          <span>{nameCharacters.slice(-4).join("")}</span>
        </span>
        <span className={p.compactName}>{truncateMiddle(workspaceName, 11)}</span>
      </button>
      <button
        className={p.clearBtn}
        type="button"
        data-testid="composer-workspace-clear"
        onClick={onClear}
        disabled={disabled}
        title="不使用默认工作区"
        aria-label={`不使用默认工作区：${workspacePath}`}
      >
        <CtrlCloseIcon aria-hidden="true" />
      </button>
    </div>
  );
}
