import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { GroupRoom, GroupRoutingMode } from "@hermes/protocol";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { CtrlArrowUpIcon, CtrlCheckIcon } from "@hermes/icons";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import type { GroupCandidateRow } from "@/components/group-chat/create-group-dialog";
import { useCreateGroupRoom } from "@/hooks/use-group-chat";
import { groupErrorText, ROUTING_LABELS } from "@/lib/group-chat/labels";
import {
  GROUP_MAX_MEMBERS,
  GROUP_MIN_MEMBERS,
  GROUP_NAME_MAX_CHARS,
  buildGroupRoster,
  newRoomId,
  normalizeGroupName,
  rosterProblemText,
} from "@/lib/group-chat/roster";
import {
  matchTemplateMembers,
  type GroupTemplateDef,
} from "@/lib/group-chat/templates";
import s from "@/routes/groups.module.css";

const ROUTING_ORDER: readonly GroupRoutingMode[] = ["lead", "auto", "everyone"];

export interface GroupLauncherFormProps {
  template: GroupTemplateDef;
  candidates: readonly GroupCandidateRow[];
  candidatesLoading: boolean;
  supportedModes?: readonly string[] | null;
  disabled: boolean;
  disabledReason?: string;
  onCreated: (room: GroupRoom) => void;
}

export function GroupLauncherForm({
  template,
  candidates,
  candidatesLoading,
  supportedModes,
  disabled,
  disabledReason,
  onCreated,
}: GroupLauncherFormProps) {
  const navigate = useNavigate();
  const create = useCreateGroupRoom();
  const roomIdRef = useRef(newRoomId());
  const purposeId = useId();
  const openerId = useId();

  const initialMatch = useMemo(
    () => matchTemplateMembers(template, candidates),
    [candidates, template],
  );

  const [name, setName] = useState(template.defaultName);
  const [selected, setSelected] = useState<string[]>(initialMatch.matchedProfiles);
  const [routing, setRouting] = useState<GroupRoutingMode>(template.routing);
  const [lead, setLead] = useState<string>(initialMatch.leadProfile);
  const [purpose, setPurpose] = useState(template.purpose);
  const [openingMessage, setOpeningMessage] = useState("");
  const [error, setError] = useState("");
  const lastTemplateKeyRef = useRef<string>("");

  const availableModes = useMemo(
    () =>
      ROUTING_ORDER.filter(
        (mode) => !supportedModes || supportedModes.includes(mode),
      ),
    [supportedModes],
  );

  // Apply template defaults when switching templates or when candidates finish initial load.
  useEffect(() => {
    const candidateSig = candidates.map((c) => c.profile).join(",");
    const key = `${template.id}:${candidateSig}`;
    if (lastTemplateKeyRef.current === key) return;
    const isSameTemplate = lastTemplateKeyRef.current.startsWith(`${template.id}:`);
    lastTemplateKeyRef.current = key;

    // Only auto-repopulate on candidate load if user hasn't picked anything yet.
    if (isSameTemplate && selected.length > 0) return;

    roomIdRef.current = newRoomId();
    setName(template.defaultName);
    setSelected(initialMatch.matchedProfiles);
    const nextRouting = availableModes.includes(template.routing)
      ? template.routing
      : (availableModes[0] ?? "everyone");
    setRouting(nextRouting);
    setLead(initialMatch.leadProfile);
    setPurpose(template.purpose);
    setError("");
    create.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template.id, initialMatch, availableModes]);

  const rowByProfile = useMemo(
    () => new Map(candidates.map((row) => [row.profile, row])),
    [candidates],
  );
  const labelOf = (profile: string) => rowByProfile.get(profile)?.label ?? profile;

  const effectiveLead = lead && selected.includes(lead) ? lead : (selected[0] ?? "");
  const full = selected.length >= GROUP_MAX_MEMBERS;
  const ready = selected.length >= GROUP_MIN_MEMBERS;
  const hasOpening = openingMessage.trim().length > 0;

  const toggleMember = (profile: string) => {
    setError("");
    setSelected((current) =>
      current.includes(profile)
        ? current.filter((item) => item !== profile)
        : current.length >= GROUP_MAX_MEMBERS
          ? current
          : [...current, profile],
    );
  };

  const resetToPreset = () => {
    roomIdRef.current = newRoomId();
    setName(template.defaultName);
    setSelected(initialMatch.matchedProfiles);
    setRouting(
      availableModes.includes(template.routing)
        ? template.routing
        : (availableModes[0] ?? "everyone"),
    );
    setLead(initialMatch.leadProfile);
    setPurpose(template.purpose);
    setOpeningMessage("");
    setError("");
    create.reset();
  };

  const built = buildGroupRoster(
    selected.map((profile) => {
      const displayName = rowByProfile.get(profile)?.displayName;
      return displayName ? { profile, displayName } : { profile };
    }),
  );

  const canSubmit = !disabled && ready && !create.isPending;

  const submit = () => {
    if (disabled) {
      if (disabledReason) setError(disabledReason);
      return;
    }
    if ("problem" in built) {
      setError(rosterProblemText(built.problem));
      return;
    }
    setError("");
    const fallbackName = selected.map(labelOf).join("、");
    create.mutate(
      {
        roomId: roomIdRef.current,
        name: normalizeGroupName(name, fallbackName || "新群聊"),
        members: built.roster,
        routing,
        leadMemberId: routing === "lead" ? effectiveLead : undefined,
        purpose,
        initialMessage: openingMessage.trim() || undefined,
      },
      {
        onSuccess: (room) => {
          roomIdRef.current = newRoomId();
          onCreated(room);
        },
        onError: (err) => setError(groupErrorText(err)),
      },
    );
  };

  return (
    <form
      className={s.configCard}
      data-testid="group-launcher-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className={s.topRow}>
        <div className={s.fieldBlock}>
          <div className={s.fieldHead}>
            <label htmlFor="group-launcher-name" className={s.fieldLabel}>
              群聊名称
            </label>
            <span className={s.fieldHint}>可随时在群内修改</span>
          </div>
          <input
            id="group-launcher-name"
            type="text"
            className={s.textInput}
            value={name}
            maxLength={GROUP_NAME_MAX_CHARS}
            placeholder={
              selected.length > 0
                ? selected.map(labelOf).join("、")
                : "例如：Q2 会员定价与成本评审会"
            }
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        <div className={s.fieldBlock}>
          <div className={s.fieldHead}>
            <span className={s.fieldLabel}>未 @ 人时的发言调度模式</span>
            <span className={s.fieldHint}>@成员 始终仅点名回应</span>
          </div>
          <div
            className={s.segmented}
            role="radiogroup"
            aria-label="未 @ 人时的发言调度模式"
          >
            {availableModes.map((mode) => {
              const checked = routing === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  className={s.segmentBtn}
                  data-active={checked ? "true" : undefined}
                  onClick={() => setRouting(mode)}
                >
                  {ROUTING_LABELS[mode].title}
                </button>
              );
            })}
          </div>
          <p className={s.modeExplain}>
            {routing === "lead" && effectiveLead
              ? `先由组长（${labelOf(effectiveLead)}）拆解议题并指派相关成员回答，避免无关成员重复发言。`
              : ROUTING_LABELS[routing].hint}
          </p>
        </div>
      </div>

      <div className={s.memberSection}>
        <div className={s.fieldHead}>
          <span className={s.fieldLabel} data-testid="launcher-member-count">
            参与成员（已选 {selected.length} / {GROUP_MAX_MEMBERS}）
          </span>
          <span className={s.fieldHint}>每个成员沿用各自的模型、技能与长期记忆</span>
        </div>

        {candidatesLoading ? (
          <div className={s.loadingInline}>
            <LoadingIndicator size="sm" />
          </div>
        ) : candidates.length < GROUP_MIN_MEMBERS ? (
          <div className={s.fewAgentsNotice} data-testid="launcher-few-agents">
            <div>
              <strong>群聊至少需要 {GROUP_MIN_MEMBERS} 位智能体身份</strong>
              <p>
                当前可用身份不足 {GROUP_MIN_MEMBERS} 个。先前往智能体管理创建不同分工的身份，再回来组群。
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate("/agents?new=1")}
            >
              前往智能体管理创建
            </Button>
          </div>
        ) : (
          <div className={s.memberGrid} role="group" aria-label="参与成员">
            {candidates.map((row) => {
              const checked = selected.includes(row.profile);
              const isLead = routing === "lead" && checked && effectiveLead === row.profile;
              const locked = !checked && full;
              return (
                <div
                  key={row.profile}
                  className={s.memberCard}
                  data-checked={checked ? "true" : undefined}
                  data-disabled={locked ? "true" : undefined}
                  onClick={() => {
                    if (!locked) toggleMember(row.profile);
                  }}
                >
                  <span className={s.memberAvatar} aria-hidden="true">
                    <ProfileAvatar profile={row.profile} size={32} />
                  </span>

                  <div className={s.memberInfo}>
                    <div className={s.memberTopLine}>
                      <span className={s.memberName}>{row.label}</span>
                      {routing === "lead" && checked ? (
                        isLead ? (
                          <span className={s.leadActiveBadge}>组长</span>
                        ) : (
                          <button
                            type="button"
                            className={s.setLeadBtn}
                            onClick={(event) => {
                              event.stopPropagation();
                              setLead(row.profile);
                            }}
                          >
                            设为组长
                          </button>
                        )
                      ) : null}
                    </div>
                    <span className={s.memberModel}>
                      {row.model || row.secondarySlug || "默认模型"}
                    </span>
                    {row.summary ? (
                      <span className={s.memberSummary} title={row.summary}>
                        {row.summary}
                      </span>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={`${checked ? "取消选择" : "选择"} ${row.label}`}
                    disabled={locked}
                    className={s.checkBox}
                    data-checked={checked ? "true" : undefined}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!locked) toggleMember(row.profile);
                    }}
                  >
                    {checked ? <CtrlCheckIcon size={12} aria-hidden="true" /> : null}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className={s.bottomGrid}>
        <div className={s.fieldBlock}>
          <div className={s.fieldHead}>
            <label htmlFor={purposeId} className={s.fieldLabel}>
              群目标与协作约定（自动注入全部成员）
            </label>
          </div>
          <textarea
            id={purposeId}
            className={s.textArea}
            rows={3}
            value={purpose}
            placeholder="例如：围绕方案可行性、成本测算与风险边界展开评审，给出可执行结论。"
            onChange={(event) => setPurpose(event.target.value)}
          />
        </div>

        <div className={s.fieldBlock}>
          <div className={s.fieldHead}>
            <label htmlFor={openerId} className={s.fieldLabel}>
              首条开场议题（可选）
            </label>
            <span className={s.fieldHint}>填写后建群即发出</span>
          </div>
          <textarea
            id={openerId}
            className={s.textArea}
            rows={3}
            value={openingMessage}
            placeholder="输入首条讨论议题，创建完成后自动发送并立刻开始讨论…"
            onChange={(event) => setOpeningMessage(event.target.value)}
          />
        </div>
      </div>

      {error ? (
        <div className={s.formError} role="alert">
          {error}
        </div>
      ) : null}

      <div className={s.formFoot}>
        <div className={s.footSummary} data-testid="launcher-summary">
          {disabledReason ? (
            <span className={s.footWarn}>{disabledReason}</span>
          ) : ready ? (
            <>
              <span>已选 {selected.length} 位成员</span>
              <span aria-hidden="true">·</span>
              <span>
                模式：{ROUTING_LABELS[routing].title}
                {routing === "lead" && effectiveLead ? `（${labelOf(effectiveLead)}）` : ""}
              </span>
              {hasOpening ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>已填首条开场议题</span>
                </>
              ) : null}
            </>
          ) : (
            <span>
              还需至少选 {GROUP_MIN_MEMBERS - selected.length} 位成员（共 {GROUP_MIN_MEMBERS}–{GROUP_MAX_MEMBERS} 位）
            </span>
          )}
        </div>

        <div className={s.footActions}>
          <Button
            type="button"
            variant="outline"
            size="md"
            disabled={create.isPending}
            onClick={resetToPreset}
          >
            重置预设
          </Button>
          <Button
            type="submit"
            variant="solid"
            tone="accent"
            size="md"
            disabled={!canSubmit}
            loading={create.isPending}
            title={disabledReason || undefined}
            trailingIcon={hasOpening ? <CtrlArrowUpIcon size={12} aria-hidden="true" /> : undefined}
          >
            {hasOpening ? "创建群聊并发送" : "创建群聊"}
          </Button>
        </div>
      </div>
    </form>
  );
}
