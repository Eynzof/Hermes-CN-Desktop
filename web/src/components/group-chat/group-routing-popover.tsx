import { useState } from "react";
import type { GroupRoomMember, GroupRoutingMode } from "@hermes/protocol";
import { Popover } from "@hermes/shared-ui";
import { CtrlCheckIcon, CtrlChevronDownIcon } from "@hermes/icons";
import { ROUTING_LABELS } from "@/lib/group-chat/labels";
import { useMemberName } from "./member-card";
import s from "./group-routing-popover.module.css";

const MODE_ORDER: readonly GroupRoutingMode[] = ["lead", "auto", "everyone"];

interface LeadOptionButtonProps {
  member: GroupRoomMember;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}

function LeadOptionButton({ member, selected, disabled, onSelect }: LeadOptionButtonProps) {
  const name = useMemberName(member, member.handle);
  return (
    <button
      type="button"
      className={s.leadChip}
      data-selected={selected ? "true" : undefined}
      disabled={disabled}
      onClick={onSelect}
    >
      <span>{name}</span>
      {selected ? <CtrlCheckIcon size={12} aria-hidden="true" /> : null}
    </button>
  );
}

export interface GroupRoutingPopoverProps {
  routing: GroupRoutingMode;
  leadMemberId: string;
  members: readonly GroupRoomMember[];
  modes?: readonly string[] | null;
  busy?: boolean;
  onSelectRouting: (next: { routing: GroupRoutingMode; leadMemberId?: string }) => Promise<void> | void;
}

export function GroupRoutingPopover({
  routing,
  leadMemberId,
  members,
  modes,
  busy = false,
  onSelectRouting,
}: GroupRoutingPopoverProps) {
  const [open, setOpen] = useState(false);
  const available = MODE_ORDER.filter((mode) => !modes || modes.includes(mode));
  const effectiveLead =
    leadMemberId && members.some((m) => m.member_id === leadMemberId)
      ? leadMemberId
      : (members[0]?.member_id ?? "");

  const handleModePick = async (mode: GroupRoutingMode) => {
    if (mode === routing) {
      if (mode !== "lead") setOpen(false);
      return;
    }
    const nextLead = mode === "lead" ? effectiveLead : undefined;
    await onSelectRouting({ routing: mode, leadMemberId: nextLead });
    if (mode !== "lead") setOpen(false);
  };

  const handleLeadPick = async (memberId: string) => {
    if (routing === "lead" && memberId === effectiveLead) {
      setOpen(false);
      return;
    }
    await onSelectRouting({ routing: "lead", leadMemberId: memberId });
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.trigger}
          data-testid="group-routing-pill"
          aria-label={`调度模式：${ROUTING_LABELS[routing].title}`}
          disabled={busy}
          data-no-drag
        >
          <span>{ROUTING_LABELS[routing].title}</span>
          <CtrlChevronDownIcon size={12} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={s.content}
          side="bottom"
          align="start"
          sideOffset={8}
          data-testid="group-routing-popover"
        >
          <div className={s.head}>
            <span className={s.headTitle}>未 @ 人时的发言调度</span>
            <span className={s.headSub}>立即对下一条消息生效</span>
          </div>

          <div className={s.modeList} role="radiogroup" aria-label="调度模式">
            {available.map((mode) => {
              const active = mode === routing;
              return (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={s.modeOption}
                  data-active={active ? "true" : undefined}
                  disabled={busy}
                  onClick={() => void handleModePick(mode)}
                >
                  <span className={s.modeTop}>
                    <span className={s.modeTitle}>{ROUTING_LABELS[mode].title}</span>
                    {active ? <CtrlCheckIcon size={12} className={s.checkIcon} aria-hidden="true" /> : null}
                  </span>
                  <span className={s.modeHint}>{ROUTING_LABELS[mode].hint}</span>
                </button>
              );
            })}
          </div>

          {routing === "lead" && members.length > 0 ? (
            <div className={s.leadSection}>
              <span className={s.leadTitle}>当前组长</span>
              <div className={s.leadChips} role="group" aria-label="选择组长">
                {members.map((member) => (
                  <LeadOptionButton
                    key={member.member_id}
                    member={member}
                    selected={member.member_id === effectiveLead}
                    disabled={busy}
                    onSelect={() => void handleLeadPick(member.member_id)}
                  />
                ))}
              </div>
            </div>
          ) : null}

          <div className={s.footHint}>任意模式下，@成员 仅被点名者回应，@all 全体回应。</div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
