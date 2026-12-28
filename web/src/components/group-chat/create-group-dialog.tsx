import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChatSearchIcon, CtrlCloseIcon } from "@hermes/icons";
import { Button, Dialog, LoadingIndicator } from "@hermes/shared-ui";
import type { GroupRoom, GroupRoutingMode } from "@hermes/protocol";
import { useProfiles } from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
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
import shared from "./group-chat.module.css";
import s from "./create-group-dialog.module.css";

export interface GroupCandidateRow {
  profile: string;
  label: string;
  /** 明确配置过的中文/自定义显示名；未配置时为 undefined（默认身份仍由内核/界面按 Hermes 处理）。 */
  displayName?: string;
  /** 当主标题与底层 slug 不同时展示的淡色 slug 副标。 */
  secondarySlug: string | null;
  model: string;
  summary: string;
  meta: string;
}

function botTextField(bot: unknown, key: "model" | "description"): string {
  if (!bot || typeof bot !== "object") return "";
  const value = (bot as Record<string, unknown>)[key];
  if (typeof value === "string" && value.trim()) return value.trim();
  if (key === "description") {
    const meta = (bot as { meta?: Record<string, unknown> }).meta;
    if (meta && typeof meta.description === "string" && meta.description.trim()) {
      return meta.description.trim();
    }
  }
  return "";
}

/** 能拉进群的身份：以内核 `seatable_profiles` 为准，合并智能体中文名、自定义别名与模型/职责说明。 */
export function useGroupCandidates(): { rows: GroupCandidateRow[]; loading: boolean } {
  const capabilities = useGroupCapabilities();
  const profiles = useProfiles();
  const profileDisplay = useProfileDisplayResolver();

  const rows = useMemo(() => {
    const byName = new Map((profiles.data ?? []).map((p) => [p.name, p]));
    const botByName = new Map(
      profileDisplay.bots
        .map((bot) => [bot.profile || bot.name || "", bot] as const)
        .filter(([key]) => Boolean(key)),
    );
    const names = capabilities.data?.seatable_profiles ?? (profiles.data ?? []).map((p) => p.name);
    return [...names]
      .sort((a, b) => (a === "default" ? -1 : b === "default" ? 1 : a.localeCompare(b)))
      .map((name): GroupCandidateRow => {
        const info = byName.get(name);
        const bot = botByName.get(name);
        const resolved = profileDisplay.resolve(name);
        const explicitTitle =
          resolved.source === "custom" || resolved.source === "agent" ? resolved.label : undefined;
        const label = profileLabel(name, explicitTitle);
        const model = info?.model?.trim() || botTextField(bot, "model");
        const summary = info?.description?.trim() || botTextField(bot, "description");
        const meta = [model, summary].filter(Boolean).join(" · ") || "未设置模型";
        return {
          profile: name,
          label,
          displayName: explicitTitle,
          secondarySlug: label !== name ? name : null,
          model,
          summary,
          meta,
        };
      });
  }, [capabilities.data, profiles.data, profileDisplay]);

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
  const [query, setQuery] = useState("");
  const [routing, setRouting] = useState<GroupRoutingMode>("everyone");
  const [lead, setLead] = useState("");
  const [purpose, setPurpose] = useState("");
  const [error, setError] = useState("");
  // 同一次打开里重试用同一个 room_id：建群是幂等的，回包丢了也不会建出两个群。
  const roomId = useRef(newRoomId());
  const purposeId = useId();
  const purposeHintId = useId();

  useEffect(() => {
    if (!open) return;
    roomId.current = newRoomId();
    setName("");
    setSelected([]);
    setQuery("");
    setRouting("everyone");
    setLead("");
    setPurpose("");
    setError("");
    create.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const rowByProfile = useMemo(() => new Map(rows.map((row) => [row.profile, row])), [rows]);
  const showSearch = rows.length > GROUP_MAX_MEMBERS;

  const filteredRows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return rows;
    return rows.filter(
      (row) =>
        row.label.toLowerCase().includes(keyword)
        || row.profile.toLowerCase().includes(keyword)
        || row.model.toLowerCase().includes(keyword)
        || row.summary.toLowerCase().includes(keyword),
    );
  }, [query, rows]);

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

  const labelOf = (profile: string) => rowByProfile.get(profile)?.label ?? profile;
  const built = buildGroupRoster(
    selected.map((profile) => {
      const displayName = rowByProfile.get(profile)?.displayName;
      return displayName ? { profile, displayName } : { profile };
    }),
  );
  const leadOptions = selected.map((profile) => ({ id: profile, label: labelOf(profile) }));
  const effectiveLead = lead && selected.includes(lead) ? lead : selected[0] ?? "";
  // 对话框开着时网关可能重启：和群列表的「新建群聊」一样，网关起来（或第一次状态回来）之前不让建。
  const holdText = groupCreateHoldText(useGroupGatewayState());
  const canSubmit = selected.length >= GROUP_MIN_MEMBERS && !create.isPending && !holdText;
  const ready = selected.length >= GROUP_MIN_MEMBERS;
  const full = selected.length >= GROUP_MAX_MEMBERS;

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
            className={s.form}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className={s.dialogHead}>
              <div className={s.dialogHeadText}>
                <Dialog.Title asChild>
                  <h2>新建群聊</h2>
                </Dialog.Title>
                <p>
                  选 {GROUP_MIN_MEMBERS}～{GROUP_MAX_MEMBERS} 个身份进群。每个身份用自己的模型、技能和记忆回答，彼此能看到对方说了什么。
                </p>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className={s.closeBtn}
                  aria-label="关闭"
                  disabled={create.isPending}
                >
                  <CtrlCloseIcon size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>

            <div className={s.dialogBody}>
              {/* 左栏：成员多选列表 */}
              <section className={s.memberPane} aria-label="成员选择">
                <div className={s.memberHead}>
                  <span className={s.paneTitle}>选择成员</span>
                  <span
                    className={s.countBadge}
                    data-ready={ready || undefined}
                    data-full={full || undefined}
                    data-testid="group-create-count"
                  >
                    已选 {selected.length}/{GROUP_MAX_MEMBERS}
                  </span>
                </div>

                {selected.length > 0 ? (
                  <div className={s.selectedStrip} aria-label="已选成员">
                    {selected.map((profile) => {
                      const label = labelOf(profile);
                      return (
                        <button
                          key={profile}
                          type="button"
                          className={s.selectedChip}
                          onClick={() => toggle(profile)}
                          title={`点击移除 ${label}`}
                          aria-label={`移除 ${label}`}
                        >
                          <ProfileAvatar profile={profile} size={16} />
                          <span className={s.selectedChipName}>{label}</span>
                          <CtrlCloseIcon size={12} aria-hidden="true" className={s.selectedChipRemove} />
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className={s.selectedEmpty}>
                    点选下方成员进群，至少选 {GROUP_MIN_MEMBERS} 位、最多 {GROUP_MAX_MEMBERS} 位。
                  </div>
                )}

                {showSearch ? (
                  <div className={s.searchBox}>
                    <ChatSearchIcon size={12} aria-hidden="true" className={s.searchIcon} />
                    <input
                      type="text"
                      className={s.searchInput}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="按名称、代号或模型筛选成员…"
                      aria-label="筛选成员"
                    />
                    {query ? (
                      <button
                        type="button"
                        className={s.searchClear}
                        onClick={() => setQuery("")}
                        aria-label="清空筛选"
                      >
                        <CtrlCloseIcon size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {loading ? (
                  <div className={s.loadingBox}>
                    <LoadingIndicator size="sm" />
                  </div>
                ) : rows.length < GROUP_MIN_MEMBERS ? (
                  <div className={shared.fieldHint}>
                    群聊至少需要 {GROUP_MIN_MEMBERS} 个身份。先到「配置 → 档案与人格 → 档案管理」里多建几个档案（可以给它们配不同的模型和人设），再回来建群。
                  </div>
                ) : (
                  <div className={s.memberList} role="group" aria-label="选择成员">
                    {filteredRows.length === 0 ? (
                      <div className={s.memberEmptyState}>
                        <span>没有找到匹配的身份</span>
                        <Button size="xs" variant="ghost" onClick={() => setQuery("")}>
                          清空筛选
                        </Button>
                      </div>
                    ) : (
                      filteredRows.map((row) => {
                        const checked = selected.includes(row.profile);
                        const disabled = !checked && full;
                        return (
                          <label
                            key={row.profile}
                            className={s.memberOption}
                            data-checked={checked || undefined}
                            data-disabled={disabled || undefined}
                          >
                            <input
                              type="checkbox"
                              className={s.memberCheck}
                              checked={checked}
                              disabled={disabled}
                              onChange={() => toggle(row.profile)}
                            />
                            <span className={s.memberAvatar} aria-hidden="true">
                              <ProfileAvatar profile={row.profile} size={28} />
                            </span>
                            <span className={s.memberOptionText}>
                              <span className={s.memberOptionTop}>
                                <span className={s.memberOptionName}>{row.label}</span>
                                {row.secondarySlug ? (
                                  <span className={s.memberOptionSlug}>{row.secondarySlug}</span>
                                ) : null}
                              </span>
                              <span className={s.memberOptionMeta} title={row.meta}>
                                {row.model && row.summary ? (
                                  <>
                                    <span className={s.memberOptionModel}>{row.model}</span>
                                    <span className={s.memberOptionDot} aria-hidden="true">
                                      ·
                                    </span>
                                    <span className={s.memberOptionSummary}>{row.summary}</span>
                                  </>
                                ) : (
                                  <span className={s.memberOptionSummary}>{row.meta}</span>
                                )}
                              </span>
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                )}
              </section>

              {/* 右栏：群聊设置 */}
              <section className={s.settingsPane} aria-label="群聊设置">
                <label className={shared.field}>
                  <span className={shared.fieldLabel}>群名</span>
                  <input
                    className={shared.textInput}
                    value={name}
                    maxLength={GROUP_NAME_MAX_CHARS}
                    placeholder={selected.length ? selected.map(labelOf).join("、") : "例如：周末出游参谋团"}
                    onChange={(event) => setName(event.target.value)}
                    autoFocus
                  />
                </label>

                <RoutingPicker
                  value={routing}
                  onChange={setRouting}
                  leadOptions={leadOptions}
                  lead={effectiveLead}
                  onLeadChange={setLead}
                />

                <div className={shared.field}>
                  <label htmlFor={purposeId} className={shared.fieldLabel}>
                    群目标（可选）
                  </label>
                  <textarea
                    id={purposeId}
                    aria-describedby={purposeHintId}
                    className={s.purposeArea}
                    rows={3}
                    value={purpose}
                    placeholder="例如：一起帮我做旅行计划，回答简短，给出可执行的建议。"
                    onChange={(event) => setPurpose(event.target.value)}
                  />
                  <span id={purposeHintId} className={shared.fieldHint}>
                    每个成员回答时都会看到这段说明。
                  </span>
                </div>

                {error ? (
                  <div className={shared.error} role="alert">
                    {error}
                  </div>
                ) : null}
              </section>
            </div>

            <div className={s.dialogFoot}>
              <div className={s.footStatus}>
                {holdText ? (
                  <span className={s.footHold} role="status" data-testid="group-create-hold">
                    {holdText}
                  </span>
                ) : ready ? (
                  <span className={s.footStatusReady} data-testid="group-create-status">
                    已选 {selected.length} 位成员
                    {routing === "lead" && effectiveLead ? ` · 组长：${labelOf(effectiveLead)}` : ""}
                  </span>
                ) : (
                  <span data-testid="group-create-status">
                    {selected.length === 0
                      ? `还需至少选 ${GROUP_MIN_MEMBERS} 位成员`
                      : `已选 ${selected.length} 位，还需至少再选 ${GROUP_MIN_MEMBERS - selected.length} 位成员`}
                  </span>
                )}
              </div>

              <div className={s.footActions}>
                <Dialog.Close asChild>
                  <Button variant="ghost" disabled={create.isPending}>
                    取消
                  </Button>
                </Dialog.Close>
                <Button
                  type="submit"
                  variant="solid"
                  tone="accent"
                  disabled={!canSubmit}
                  loading={create.isPending}
                >
                  建群
                </Button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
