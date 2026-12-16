import { Button } from "@hermes/shared-ui";
import { ShieldAlert, RotateCcw } from "lucide-react";
import type { GroupPendingAction, GroupRoomMember } from "@hermes/protocol";
import { memberLabel } from "@/lib/group-chat/roster";
import s from "./group-pending-actions.module.css";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export interface ApprovalChoiceInput {
  memberId: string;
  taskId: string;
  executionGeneration: number;
  requestId: string;
  choice: "once" | "deny";
}

/**
 * 一条审批能不能批：必须对得上这次请求，并且能看到真正要执行的命令（或插件工具的说明）。
 * 参考官方桌面端 `canonical-group-approval.ts`（MIT）。
 */
export function approvalPreview(action: GroupPendingAction) {
  const approval = (action.approval ?? {}) as Record<string, unknown>;
  const command = text(approval.command);
  const description = text(approval.description);
  const labelled = /^<[^>]+> \(/.test(command);
  const requestId = text(action.request_id);
  const matching =
    !!requestId &&
    (!approval.request_id || approval.request_id === requestId) &&
    (!approval.prompt_id || approval.prompt_id === requestId);
  return {
    command: labelled ? "" : command,
    description,
    reviewable: matching && (labelled ? !!description : !!command),
  };
}

interface GroupPendingActionsProps {
  actions: readonly GroupPendingAction[];
  members: readonly GroupRoomMember[];
  busy: boolean;
  onApprove: (input: ApprovalChoiceInput) => void;
  onRetry: (input: { taskId: string; memberId?: string; executionGeneration?: number }) => void;
}

/** 群在等你处理的事：成员要执行危险操作（审批），或结果不确定的回合（重试）。 */
export function GroupPendingActions({ actions, members, busy, onApprove, onRetry }: GroupPendingActionsProps) {
  if (!actions.length) return null;
  const nameOf = (id: unknown): string => {
    if (Array.isArray(id)) return id.map(nameOf).join("、");
    const member = members.find((m) => m.member_id === id);
    return member ? memberLabel(member) : typeof id === "string" ? id : "成员";
  };

  return (
    <div className={s.stack}>
      {actions.map((action, index) => {
        const key = `${action.kind}:${action.task_id ?? index}:${action.execution_generation ?? 0}`;
        if (action.kind === "approval") {
          const preview = approvalPreview(action);
          const memberId = typeof action.member_id === "string" ? action.member_id : "";
          const ready =
            preview.reviewable && !!memberId && !!action.task_id && typeof action.execution_generation === "number";
          const choose = (choice: "once" | "deny") =>
            onApprove({
              memberId,
              taskId: action.task_id!,
              executionGeneration: action.execution_generation!,
              requestId: text(action.request_id),
              choice,
            });
          return (
            <div key={key} className={s.card} data-kind="approval" data-pending-action="approval" tabIndex={-1}>
              <div className={s.head}>
                <ShieldAlert size={16} />
                <strong>{nameOf(action.member_id)} 想执行一个需要你确认的操作</strong>
              </div>
              {preview.description ? <div className={s.desc}>{preview.description}</div> : null}
              {preview.command ? <pre className={s.command}>{preview.command}</pre> : null}
              <div className={s.actions}>
                {ready ? (
                  <>
                    <Button size="sm" variant="solid" tone="accent" disabled={busy} onClick={() => choose("once")}>
                      允许这一次
                    </Button>
                    <Button size="sm" variant="outline" tone="danger" disabled={busy} onClick={() => choose("deny")}>
                      拒绝
                    </Button>
                  </>
                ) : (
                  <span className={s.desc}>看不到完整命令，不能在这里批准。可以停止讨论后重新安排。</span>
                )}
              </div>
            </div>
          );
        }
        if (action.kind === "retry" && action.task_id) {
          return (
            <div key={key} className={s.card} data-kind="retry">
              <div className={s.head}>
                <RotateCcw size={16} />
                <strong>
                  {action.task_id.startsWith("prepare:")
                    ? `${nameOf(action.member_id)} 没能加入讨论`
                    : `${nameOf(action.member_id)} 的回复结果不确定`}
                </strong>
              </div>
              <div className={s.desc}>可能是网络中断或 Hermes 重启了。确认后重试一次。</div>
              <div className={s.actions}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    onRetry({
                      taskId: action.task_id!,
                      memberId: typeof action.member_id === "string" ? action.member_id : undefined,
                      executionGeneration: action.execution_generation,
                    })
                  }
                >
                  重试
                </Button>
              </div>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}
