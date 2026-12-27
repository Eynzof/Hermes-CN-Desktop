import { useState } from "react";
import { Button } from "@hermes/shared-ui";
import { ImResetIcon, SysHelpIcon, SysShieldAlertIcon } from "@hermes/icons";
import type { GroupPendingAction, GroupRoomMember } from "@hermes/protocol";
import { isHandoffMismatch } from "@/lib/group-chat/labels";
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
  onDiscard: (input: { taskId: string; memberId: string; executionGeneration: number }) => void;
  /** 群卡在「成员没能加入讨论」时，内核记下的原因（最近一条 prepare_failed 的 error）。 */
  stallError?: string;
  /**
   * 停止群里全部讨论（内核的停止对整个群生效：卡住的和排在它后面、还没回答的消息都不再回答），
   * 再让群重新准备一次：之后发的消息成员会照常回复。
   */
  onClearStall?: (input: { taskId: string; memberId?: string; executionGeneration?: number }) => void;
}

/**
 * 群在等你处理的事：成员要执行危险操作（审批），结果不确定的回合（重试，或者由托管群的网关
 * 提供的丢弃）。
 */
export function GroupPendingActions({
  actions,
  members,
  busy,
  onApprove,
  onRetry,
  onDiscard,
  stallError,
  onClearStall,
}: GroupPendingActionsProps) {
  const [confirming, setConfirming] = useState("");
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
                <SysShieldAlertIcon size={16} />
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
          const preparing = action.task_id.startsWith("prepare:");
          // 接不上接管前的话题：重试多少次都一样，只能停掉卡住的讨论。
          const handoff = preparing && isHandoffMismatch(stallError);
          return (
            <div key={key} className={s.card} data-kind="retry">
              <div className={s.head}>
                <ImResetIcon size={16} />
                <strong>
                  {action.task_id.startsWith("prepare:")
                    ? `${nameOf(action.member_id)} 没能加入讨论`
                    : `${nameOf(action.member_id)} 的回复结果不确定`}
                </strong>
              </div>
              <div className={s.desc}>
                {handoff
                  ? "卡住的消息接在群聊服务接管这个群之前的话题上，成员接不上，重试也没用。点「停止全部讨论」后就能接着用这个群：群里所有还没回答的消息（包括卡住之后发的）都不再回答，可以放回输入框重新发。"
                  : preparing
                    ? "可能是网络中断或 Hermes 重启了。先重试一次；一直不行的话点「停止全部讨论」：群里所有还没回答的消息都不再回答，可以放回输入框重新发。"
                    : "可能是网络中断、Hermes 重启，或群聊服务接管了这个群。上一次可能已经做了一部分操作（比如发了消息、改了文件），先确认一下再重试。"}
              </div>
              <div className={s.actions}>
                {handoff ? null : (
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
                )}
                {preparing && onClearStall ? (
                  <Button
                    size="sm"
                    variant={handoff ? "solid" : "ghost"}
                    tone={handoff ? "accent" : undefined}
                    disabled={busy}
                    onClick={() =>
                      onClearStall({
                        taskId: action.task_id!,
                        memberId: typeof action.member_id === "string" ? action.member_id : undefined,
                        executionGeneration: action.execution_generation,
                      })
                    }
                  >
                    停止全部讨论
                  </Button>
                ) : null}
              </div>
            </div>
          );
        }
        if (action.kind === "discard" && action.task_id) {
          const memberId = typeof action.member_id === "string" ? action.member_id : "";
          const generation = action.execution_generation;
          const ready = !!memberId && typeof generation === "number" && generation >= 1;
          return (
            <div key={key} className={s.card} data-kind="discard">
              <div className={s.head}>
                <SysHelpIcon size={16} />
                <strong>{nameOf(action.member_id)} 的回复被打断了</strong>
              </div>
              <div className={s.desc}>
                {confirming === key
                  ? "丢弃后这一轮不会再重试。如果它其实已经执行了什么操作，结果不会再回到群里。"
                  : "Hermes 在它回答到一半时退出了，不确定这一轮做完没有。可以丢弃这一轮，或者直接发新消息继续讨论。"}
              </div>
              <div className={s.actions}>
                {!ready ? null : confirming === key ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      tone="danger"
                      disabled={busy}
                      onClick={() => {
                        setConfirming("");
                        onDiscard({ taskId: action.task_id!, memberId, executionGeneration: generation! });
                      }}
                    >
                      确认丢弃
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming("")}>
                      取消
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(key)}>
                    丢弃这一轮
                  </Button>
                )}
              </div>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}
