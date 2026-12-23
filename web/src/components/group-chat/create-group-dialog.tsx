import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog, LoadingIndicator } from "@hermes/shared-ui";
import type { GroupRoom, GroupRoutingMode } from "@hermes/protocol";
import { useProfiles } from "@/hooks/use-profiles";
import {
  groupCreateHoldText,
  useCreateGroupRoom,
  useGroupCapabilities,
  useGroupGatewayState,
} from "@/hooks/use-group-chat";
import {
  GROUP_MAX_MEMBERS,
  GROUP_MIN_MEMBERS,
  GROUP_NAME_MAX_CHARS,
  buildGroupRoster,
  newRoomId,
  normalizeGroupName,
  profileLabel,
  rosterProblemText,
} from "@/lib/group-chat/roster";
import { groupErrorText } from "@/lib/group-chat/labels";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import { RoutingPicker } from "./routing-picker";
import s from "./group-chat.module.css";

export interface GroupCandidateRow {
  profile: string;
  label: string;
  meta: string;
}

/** 能拉进群的身份：以内核 `seatable_profiles` 为准，补上模型等说明。 */
export function useGroupCandidates(): { rows: GroupCandidateRow[]; loading: boolean } {
  const capabilities = useGroupCapabilities();
  const profiles = useProfiles();
  const rows = useMemo(() => {
    const byName = new Map((profiles.data ?? []).map((p) => [p.name, p]));
    const names = capabilities.data?.seatable_profiles ?? (profiles.data ?? []).map((p) => p.name);
    return [...names]
      .sort((a, b) => (a === "default" ? -1 : b === "default" ? 1 : a.localeCompare(b)))
      .map((name) => {
        const info = byName.get(name);
        const meta = [info?.model, info?.description].filter(Boolean).join(" · ");
        return { profile: name, label: profileLabel(name), meta: meta || "未设置模型" };
      });
  }, [capabilities.data, profiles.data]);
  return { rows, loading: capabilities.isLoading || profiles.isLoading };
}

interface CreateGroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (room: GroupRoom) => void;
}

export function CreateGroupDialog({ open, onOpenChange, onCreated }: CreateGroupDialogProps) {
  const { rows, loading } = useGroupCandidates();
  const create = useCreateGroupRoom();
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [routing, setRouting] = useState<GroupRoutingMode>("everyone");
  const [lead, setLead] = useState("");
  const [purpose, setPurpose] = useState("");
  const [error, setError] = useState("");
  // 同一次打开里重试用同一个 room_id：建群是幂等的，回包丢了也不会建出两个群。
  const roomId = useRef(newRoomId());

  useEffect(() => {
    if (!open) return;
    roomId.current = newRoomId();
    setName("");
    setSelected([]);
    setRouting("everyone");
    setLead("");
    setPurpose("");
    setError("");
    create.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (profile: string) => {
    setError("");
    setSelected((current) =>
      current.includes(profile)
        ? current.filter((p) => p !== profile)
        : current.length >= GROUP_MAX_MEMBERS
          ? current
          : [...current, profile],
    );
  };

  const labelOf = (profile: string) => rows.find((row) => row.profile === profile)?.label ?? profile;
  const built = buildGroupRoster(selected.map((profile) => ({ profile })));
  const leadOptions = selected.map((profile) => ({ id: profile, label: labelOf(profile) }));
  const effectiveLead = lead && selected.includes(lead) ? lead : selected[0] ?? "";
  // 对话框开着时网关可能重启：和群列表的「新建群聊」一样，网关起来（或第一次状态回来）之前不让建。
  const holdText = groupCreateHoldText(useGroupGatewayState());
  const canSubmit = selected.length >= GROUP_MIN_MEMBERS && !create.isPending && !holdText;

  const submit = () => {
    if (holdText) {
      setError(holdText);
      return;
    }
    if ("problem" in built) {
      setError(rosterProblemText(built.problem));
      return;
    }
    const fallbackName = selected.map(labelOf).join("、");
    create.mutate(
      {
        roomId: roomId.current,
        name: normalizeGroupName(name, fallbackName || "新群聊"),
        members: built.roster,
        routing,
        leadMemberId: routing === "lead" ? effectiveLead : undefined,
        purpose,
      },
      {
        onSuccess: (room) => {
          onOpenChange(false);
          onCreated(room);
        },
        onError: (err) => setError(groupErrorText(err)),
      },
    );
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && create.isPending) return;
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.dialog} aria-describedby={undefined}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
            style={{ display: "contents" }}
          >
            <div className={s.dialogHead}>
              <Dialog.Title asChild>
                <h2>新建群聊</h2>
              </Dialog.Title>
              <p>选 {GROUP_MIN_MEMBERS}～{GROUP_MAX_MEMBERS} 个身份进群。每个身份用自己的模型、技能和记忆回答，彼此能看到对方说了什么。</p>
            </div>
            <div className={s.dialogBody}>
              <label className={s.field}>
                <span className={s.fieldLabel}>群名</span>
                <input
                  className={s.textInput}
                  value={name}
                  maxLength={GROUP_NAME_MAX_CHARS}
                  placeholder={selected.length ? selected.map(labelOf).join("、") : "例如：周末出游参谋团"}
                  onChange={(event) => setName(event.target.value)}
                  autoFocus
                />
              </label>

              <div className={s.field}>
                <span className={s.fieldLabel}>
                  成员（已选 {selected.length}/{GROUP_MAX_MEMBERS}）
                </span>
                {loading ? (
                  <LoadingIndicator size="sm" />
                ) : rows.length < GROUP_MIN_MEMBERS ? (
                  <div className={s.fieldHint}>
                    群聊至少需要 {GROUP_MIN_MEMBERS} 个身份。先到「配置 → 身份」里多建几个身份（可以给它们配不同的模型和人设），再回来建群。
                  </div>
                ) : (
                  <div className={s.memberList} role="group" aria-label="选择成员">
                    {rows.map((row) => {
                      const checked = selected.includes(row.profile);
                      const disabled = !checked && selected.length >= GROUP_MAX_MEMBERS;
                      return (
                        <label key={row.profile} className={s.memberOption} data-disabled={disabled || undefined}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={() => toggle(row.profile)}
                          />
                          <ProfileAvatar profile={row.profile} size={24} />
                          <span className={s.memberOptionText}>
                            <span className={s.memberOptionName}>
                              {row.label}
                              {row.label !== row.profile ? (
                                <span className={s.memberOptionMeta}> · {row.profile}</span>
                              ) : null}
                            </span>
                            <span className={s.memberOptionMeta}>{row.meta}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <RoutingPicker
                value={routing}
                onChange={setRouting}
                leadOptions={leadOptions}
                lead={effectiveLead}
                onLeadChange={setLead}
              />

              <label className={s.field}>
                <span className={s.fieldLabel}>群目标（可选）</span>
                <textarea
                  className={s.textArea}
                  value={purpose}
                  placeholder="例如：一起帮我做旅行计划，回答简短，给出可执行的建议。"
                  onChange={(event) => setPurpose(event.target.value)}
                />
                <span className={s.fieldHint}>每个成员回答时都会看到这段说明。</span>
              </label>

              {holdText ? (
                <div className={s.fieldHint} role="status" data-testid="group-create-hold">
                  {holdText}
                </div>
              ) : null}
              {error ? <div className={s.error} role="alert">{error}</div> : null}
            </div>
            <div className={s.dialogFoot}>
              <Dialog.Close asChild>
                <Button variant="ghost" disabled={create.isPending}>
                  取消
                </Button>
              </Dialog.Close>
              <Button type="submit" variant="solid" tone="accent" disabled={!canSubmit} loading={create.isPending}>
                建群
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
