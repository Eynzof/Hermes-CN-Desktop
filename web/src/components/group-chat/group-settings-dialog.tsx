import { useEffect, useState } from "react";
import { Button, Dialog } from "@hermes/shared-ui";
import type { GroupRoom, GroupRoomContext, GroupRoutingMode } from "@hermes/protocol";
import { useConfirm } from "@/lib/use-confirm";
import { useGroupRoomActions } from "@/hooks/use-group-chat";
import {
  GROUP_MAX_MEMBERS,
  GROUP_NAME_MAX_CHARS,
  memberLabel,
  mergeGroupRoster,
  normalizeGroupName,
  rosterProblemText,
} from "@/lib/group-chat/roster";
import { groupErrorText } from "@/lib/group-chat/labels";
import { useGroupCandidates } from "./create-group-dialog";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import { RoutingPicker } from "./routing-picker";
import s from "./group-chat.module.css";

interface GroupSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: GroupRoom;
  context: GroupRoomContext | null | undefined;
  routingModes?: readonly string[] | null;
  /** 群里有成员在回复：这时不能改成员。 */
  busy: boolean;
  onDisbanded: () => void;
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

export function GroupSettingsDialog({
  open,
  onOpenChange,
  room,
  context,
  routingModes,
  busy,
  onDisbanded,
}: GroupSettingsDialogProps) {
  const { rows } = useGroupCandidates();
  const actions = useGroupRoomActions(room.room_id);
  const { confirm } = useConfirm();
  const currentProfiles = room.members.map((member) => member.profile);
  const [name, setName] = useState(room.name);
  const [selected, setSelected] = useState<string[]>(currentProfiles);
  const [routing, setRouting] = useState<GroupRoutingMode>(context?.routing ?? "everyone");
  const [lead, setLead] = useState(context?.lead_member_id ?? "");
  const [purpose, setPurpose] = useState(context?.purpose ?? "");
  const [notes, setNotes] = useState(context?.notes ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(room.name);
    setSelected(room.members.map((member) => member.profile));
    setRouting(context?.routing ?? "everyone");
    setLead(context?.lead_member_id ?? "");
    setPurpose(context?.purpose ?? "");
    setNotes(context?.notes ?? "");
    setError("");
    // 只在打开时同步一次；打开期间内核推来的变化不覆盖正在编辑的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 已经在群里、但不在可选列表里的身份（例如被删掉了）也要能看到、能移出。
  const candidateRows = [
    ...rows,
    ...room.members
      .filter((member) => !rows.some((row) => row.profile === member.profile))
      .map((member) => ({ profile: member.profile, label: memberLabel(member), meta: "这个身份已不可用" })),
  ];
  const labelOf = (profile: string) => candidateRows.find((row) => row.profile === profile)?.label ?? profile;
  const membersChanged = !sameSet(selected, currentProfiles);
  const effectiveLead = lead && selected.includes(lead) ? lead : selected[0] ?? "";

  const save = async () => {
    setError("");
    const built = mergeGroupRoster(room.members, selected);
    if ("problem" in built) {
      setError(rosterProblemText(built.problem));
      return;
    }
    setSaving(true);
    try {
      if (membersChanged) {
        await actions.members.mutateAsync({ expectedRevision: room.revision, members: built.roster });
      }
      const nextName = normalizeGroupName(name, room.name);
      if (nextName !== room.name) await actions.rename.mutateAsync(nextName);
      const nextLead = routing === "lead" ? effectiveLead : "";
      if (
        routing !== (context?.routing ?? "everyone") ||
        nextLead !== (routing === "lead" ? context?.lead_member_id ?? "" : "") ||
        purpose !== (context?.purpose ?? "") ||
        notes !== (context?.notes ?? "")
      ) {
        await actions.context.mutateAsync({ purpose, notes, routing, leadMemberId: nextLead || undefined });
      }
      onOpenChange(false);
    } catch (err) {
      setError(groupErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  const disband = async () => {
    const ok = await confirm({
      title: `解散「${room.name}」？`,
      body: "解散后这个群和它的聊天记录都会删除，不能恢复。成员身份本身不受影响。",
      confirmLabel: "解散",
      danger: true,
    });
    if (!ok) return;
    try {
      await actions.disband.mutateAsync();
      onOpenChange(false);
      onDisbanded();
    } catch (err) {
      setError(groupErrorText(err));
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && saving) return;
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.dialog} aria-describedby={undefined}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
            style={{ display: "contents" }}
          >
            <div className={s.dialogHead}>
              <Dialog.Title asChild>
                <h2>群设置</h2>
              </Dialog.Title>
            </div>
            <div className={s.dialogBody}>
              <label className={s.field}>
                <span className={s.fieldLabel}>群名</span>
                <input
                  className={s.textInput}
                  value={name}
                  maxLength={GROUP_NAME_MAX_CHARS}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>

              <div className={s.field}>
                <span className={s.fieldLabel}>
                  成员（{selected.length}/{GROUP_MAX_MEMBERS}）
                </span>
                <div className={s.memberList} role="group" aria-label="群成员">
                  {candidateRows.map((row) => {
                    const checked = selected.includes(row.profile);
                    const disabled = busy || (!checked && selected.length >= GROUP_MAX_MEMBERS);
                    return (
                      <label key={row.profile} className={s.memberOption} data-disabled={disabled || undefined}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={() =>
                            setSelected((current) =>
                              current.includes(row.profile)
                                ? current.filter((p) => p !== row.profile)
                                : [...current, row.profile],
                            )
                          }
                        />
                        <ProfileAvatar profile={row.profile} size={24} />
                        <span className={s.memberOptionText}>
                          <span className={s.memberOptionName}>{row.label}</span>
                          <span className={s.memberOptionMeta}>{row.meta}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                {busy ? <span className={s.fieldHint}>群里有成员正在回复，等讨论结束后才能改成员。</span> : null}
              </div>

              <RoutingPicker
                value={routing}
                onChange={setRouting}
                modes={routingModes}
                leadOptions={selected.map((profile) => ({ id: profile, label: labelOf(profile) }))}
                lead={effectiveLead}
                onLeadChange={setLead}
              />

              <label className={s.field}>
                <span className={s.fieldLabel}>群目标</span>
                <textarea className={s.textArea} value={purpose} onChange={(event) => setPurpose(event.target.value)} />
              </label>
              <label className={s.field}>
                <span className={s.fieldLabel}>共享笔记</span>
                <textarea
                  className={s.textArea}
                  value={notes}
                  placeholder="群里每个成员都会看到的背景资料、约定等。"
                  onChange={(event) => setNotes(event.target.value)}
                />
                <span className={s.fieldHint}>群目标和共享笔记从下一条消息开始生效。</span>
              </label>

              {error ? <div className={s.error} role="alert">{error}</div> : null}

              <div className={s.dangerZone}>
                <span>解散群会删除聊天记录，不能恢复。</span>
                <Button size="sm" variant="outline" tone="danger" disabled={saving || actions.disband.isPending} onClick={() => void disband()}>
                  解散群
                </Button>
              </div>
            </div>
            <div className={s.dialogFoot}>
              <Dialog.Close asChild>
                <Button variant="ghost" disabled={saving}>
                  取消
                </Button>
              </Dialog.Close>
              <Button type="submit" variant="solid" tone="accent" loading={saving} disabled={saving}>
                保存
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
