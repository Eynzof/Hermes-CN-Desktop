import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChatSaveIcon, CtrlCheckIcon, SysFailIcon } from "@hermes/icons";
import type { PairingUser } from "@hermes/protocol";
import { SegmentedControl, Switch, type SegmentedOption } from "@hermes/shared-ui";
import { approveErrorText } from "@/components/pairing/pairing-requests";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { useApprovePairing, usePairing } from "@/hooks/use-pairing";
import { IM_PLATFORM_LABELS, type ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import {
  captureWriteFence,
  isWriteFenceValid,
  subscribeRuntimeChanged,
} from "@/lib/write-fence";
import s from "../im-onboarding.module.css";
import c from "./im-cards.module.css";
import { PlatformOpenNotice, type DmPolicy, type GatewayStartControl } from "./shared";

function getIsRemoteSnapshot(): boolean {
  return runtime.isRemote();
}

const displayName = (user: PairingUser) => user.user_name?.trim() || "没有显示名字的人";

function ageText(minutes: number): string {
  return minutes < 1 ? "刚刚" : `${minutes} 分钟前`;
}

export interface EditablePolicyProps {
  value: "pairing" | "allowlist" | "open";
  onChange: (next: "pairing" | "allowlist" | "open") => void;
  /** Whether unsaved policy/allowlist/group changes exist and should show save controls. */
  dirty: boolean;
  canSave: boolean;
  busy: boolean;
  saveLabel: string;
  onSave: () => void;
  onReset?: () => void;
  /** Redacted summary of configured allowlist (e.g. "扫码本人" or "已保存名单"). */
  allowlistSummary?: string | null;
  /** Expanded allowlist manager fields. */
  allowedUsersInput: string;
  onAllowedUsersChange: (next: string) => void;
  allowlistPlaceholder: string;
  allowlistHint: string;
  /** Optional inline validation error displayed below the allowlist input. */
  allowlistError?: string | null;
  /** Optional extra note inside allowlist manager (e.g., include scanned user checkbox). */
  allowlistExtra?: ReactNode;
}

export function groupMentionHint(openToAll: boolean | null): string {
  if (openToAll) return "当前已允许所有人使用机器人。开启后，任何群成员都能 @机器人。";
  return "开启后，已通过私聊配对或名单放行的成员可在群聊中 @机器人。陌生人默认仍会被拦截。";
}

export interface GroupChatControlProps {
  supported: boolean;
  enabled?: boolean;
  disabled?: boolean;
  onToggle?: (next: boolean) => void;
  title?: string;
  description: string;
  /** Aria label for the switch (default: "允许在群聊中 @机器人"). */
  ariaLabel?: string;
  feedback?: ReactNode;
}

export interface AccessControlCardProps {
  platform: ImOnboardingPlatform;
  /** Feishu & Weixin expose 3-way policy selector; DingTalk / WeCom / QQ use pairing + openToAll notice. */
  editablePolicy?: EditablePolicyProps;
  /** For pairing-only platforms (DingTalk / WeCom / QQ). */
  openToAll?: boolean | null;
  stateLoaded?: boolean;
  gatewayStart?: GatewayStartControl;
  /** Optional compact note for pairing-only platforms (e.g., WeCom first DM pairing reminder). */
  pairingHint?: string;
  groupChat: GroupChatControlProps;
  /** Optional feedback banners below policy controls (e.g. ApplyResult, enableError). */
  footerFeedback?: ReactNode;
}

const POLICY_OPTIONS: readonly SegmentedOption<"pairing" | "allowlist" | "open">[] = [
  { value: "pairing", label: "需我批准" },
  { value: "allowlist", label: "仅限名单" },
  { value: "open", label: "所有私聊" },
];

export function AccessControlCard({
  platform,
  editablePolicy,
  openToAll,
  stateLoaded = false,
  gatewayStart,
  pairingHint,
  groupChat,
  footerFeedback,
}: AccessControlCardProps) {
  const platformLabel = IM_PLATFORM_LABELS[platform];
  const pairing = usePairing(platform);
  const approve = useApprovePairing(platform);
  const isRemote = useSyncExternalStore(
    subscribeRuntimeChanged,
    getIsRemoteSnapshot,
    getIsRemoteSnapshot,
  );
  const [allowedName, setAllowedName] = useState<string | null>(null);
  const [manageOpen, setManageOpen] = useState(false);
  const manageTriggerRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pending = pairing.data?.pending ?? [];
  const approved = pairing.data?.approved ?? [];
  const pendingRequestId =
    typeof approve.variables === "string" ? approve.variables : approve.variables?.requestId;

  const handleApprove = (requestId: string, name: string) => {
    if (isRemote) return;
    const originFence = captureWriteFence(() => mountedRef.current);
    setAllowedName(null);
    approve.mutate(
      { requestId, fence: originFence },
      {
        onSuccess: () => {
          if (isWriteFenceValid(originFence)) setAllowedName(name);
        },
      },
    );
  };

  const approvedNames = approved.map(displayName);
  const approvedSummaryText = (() => {
    const parts: string[] = [];
    if (editablePolicy?.allowlistSummary) parts.push(editablePolicy.allowlistSummary);
    if (approvedNames.length > 0) parts.push(approvedNames.join("、"));
    if (parts.length > 0) return `已放行：${parts.join("、")}`;
    return pairingHint ?? "尚无已放行联系人";
  })();

  const pairingModeBadge = !editablePolicy
    ? openToAll === true
      ? { label: "已开放所有人", tone: "warn" as const }
      : openToAll === null && stateLoaded
        ? { label: "以内核为准", tone: "warn" as const }
        : { label: "配对审批", tone: "idle" as const }
    : null;

  return (
    <section className={`${s.card} ${s.cardCompact}`} aria-label={`${platformLabel}访问权限与配对`} data-tour="im-access-control">
      <div className={s.cardHead}>
        <div className={s.cardTitleGroup}>
          <h2 className={s.cardTitle}>谁能和它对话</h2>
          {pending.length > 0 ? (
            <span className={s.statusPill} data-tone="warn">
              <span className={s.statusDot} data-tone="warn" aria-hidden="true" />
              <span>{pending.length} 人待批准</span>
            </span>
          ) : null}
        </div>

        {editablePolicy ? (
          <SegmentedControl
            ariaLabel="私聊访问策略"
            size="sm"
            value={editablePolicy.value}
            options={POLICY_OPTIONS}
            onValueChange={(next) => {
              if (isRemote) return;
              if (
                next === "allowlist" &&
                !editablePolicy.allowedUsersInput.trim() &&
                !editablePolicy.allowlistSummary
              ) {
                setManageOpen(true);
              }
              editablePolicy.onChange(next);
            }}
          />
        ) : pairingModeBadge ? (
          <span className={s.statusPill} data-tone={pairingModeBadge.tone}>
            {pairingModeBadge.label}
          </span>
        ) : null}
      </div>

      {!editablePolicy && stateLoaded && openToAll !== false && gatewayStart ? (
        <PlatformOpenNotice
          platformLabel={platformLabel}
          unsure={openToAll === null}
          gatewayStart={gatewayStart}
        />
      ) : null}

      {editablePolicy && editablePolicy.value === "open" ? (
        <div
          className={s.errorBox}
          role="alert"
          data-testid="access-control-open-warning"
        >
          <SysFailIcon size={16} aria-hidden="true" />
          <div>
            <b>当前已开放所有{platformLabel}私聊</b>
            <span>
              {editablePolicy.dirty
                ? "保存后任何能找到机器人的账号都可直接对话，不建议长期开放。"
                : "任何能找到机器人的账号都无需批准即可直接对话，建议切回「需我批准」或「仅限名单」。"}
            </span>
          </div>
        </div>
      ) : null}

      <section
        className={c.pairingRegion}
        aria-label={`${platformLabel}使用申请`}
      >
        {isRemote ? (
          <p className={c.pairingEmpty} role="status" data-testid="pairing-remote-readonly">
            当前已连接远程 Hermes，本页仅查看待处理申请；如需批准请在远程主机或网页端操作。
          </p>
        ) : null}

        {pairing.isError ? (
          <p className={s.inlineError} role="alert">
            暂时读不到申请，正在自动重试。
          </p>
        ) : null}

        {pending.length > 0 ? (
          <ul className={c.pairingList}>
            {pending.map((item) => {
              const name = displayName(item);
              const busy = approve.isPending && pendingRequestId === item.request_id;
              return (
                <li className={c.pairingItem} key={item.request_id}>
                  <div className={c.pairingWho}>
                    <b title={name}>{name}</b>
                    <span>
                      {ageText(item.age_minutes)}私聊了机器人 · 批准后可向 Hermes 发指令
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`${s.btn} ${s.btnSm} ${s.primary}`}
                    onClick={() => handleApprove(item.request_id, name)}
                    disabled={isRemote || approve.isPending}
                    aria-label={`允许 ${name}`}
                  >
                    <CtrlCheckIcon size={12} aria-hidden="true" />
                    <span>{busy ? "允许中…" : "允许"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className={c.pairingEmpty}>
            {editablePolicy && editablePolicy.value !== "pairing"
              ? "目前没有陌生人等待批准；切到「需我批准」后，首次私聊你的人会显示在这里。"
              : `目前没有陌生人等待批准；别人首次在${platformLabel}里私聊机器人，会直接显示在这里。`}
          </div>
        )}

        {allowedName ? (
          <p className={s.inlineNotice} data-tone="ok" role="status">
            已允许 {allowedName}。请对方再发一条消息，就能收到回复。
          </p>
        ) : null}

        {approve.error ? (
          <p className={s.inlineError} role="alert">
            {approveErrorText(approve.error, platform)}
          </p>
        ) : null}
      </section>

      <div className={c.approvedLine}>
        <span title={approvedSummaryText}>{approvedSummaryText}</span>
        {editablePolicy ? (
          <button
            ref={manageTriggerRef}
            type="button"
            className={s.linkBtn}
            data-testid="im-manage-allowlist-btn"
            aria-expanded={manageOpen}
            onClick={() => setManageOpen((prev) => !prev)}
          >
            <span>管理名单</span>
            <CollapsibleChevron open={manageOpen} lockstep size={12} />
          </button>
        ) : null}
      </div>

      {editablePolicy ? (
        <Collapsible
          open={manageOpen}
          progressTargetRef={manageTriggerRef}
          anchorRef={manageTriggerRef}
        >
          <div className={c.allowlistManager}>
            {editablePolicy.allowlistExtra}
            <label className={c.compactField}>
              <span>补充允许成员 ID</span>
              <input
                data-testid="im-allowlist-input"
                value={editablePolicy.allowedUsersInput}
                disabled={isRemote || editablePolicy.busy}
                onChange={(event) => editablePolicy.onAllowedUsersChange(event.target.value)}
                placeholder={editablePolicy.allowlistPlaceholder}
                autoComplete="off"
                spellCheck={false}
              />
              <small>{editablePolicy.allowlistHint}</small>
              {editablePolicy.allowlistError ? (
                <span className={s.inlineError} role="alert">
                  {editablePolicy.allowlistError}
                </span>
              ) : null}
            </label>
          </div>
        </Collapsible>
      ) : null}

      {editablePolicy && (editablePolicy.dirty || manageOpen) ? (
        <div className={c.policySaveBar}>
          <span className={c.policySaveHint}>
            {editablePolicy.value === "open"
              ? "已选择开放所有私聊，保存后立即生效（不建议长期开放）。"
              : "策略变更保存后会重启网关生效。"}
          </span>
          <div className={s.cardActions}>
            {editablePolicy.dirty && editablePolicy.onReset ? (
              <button
                type="button"
                className={`${s.btn} ${s.btnSm} ${s.btnGhost}`}
                disabled={editablePolicy.busy}
                onClick={editablePolicy.onReset}
              >
                取消
              </button>
            ) : null}
            <button
              type="button"
              className={`${s.btn} ${s.btnSm} ${s.primary}`}
              data-testid="im-policy-save-btn"
              disabled={isRemote || editablePolicy.busy || !editablePolicy.canSave}
              onClick={editablePolicy.onSave}
            >
              <ChatSaveIcon size={12} aria-hidden="true" />
              <span>{editablePolicy.saveLabel}</span>
            </button>
          </div>
        </div>
      ) : null}

      {footerFeedback}

      <div
        className={c.groupSwitchRow}
        data-testid="im-group-switch-row"
        data-dashed={groupChat.supported ? undefined : "true"}
      >
        <div className={c.groupSwitchText}>
          <b>{groupChat.title ?? "允许在群聊中 @机器人"}</b>
          <small>{groupChat.description}</small>
        </div>
        {groupChat.supported && groupChat.onToggle ? (
          <Switch
            aria-label={groupChat.ariaLabel ?? "允许在群聊中 @机器人"}
            checked={Boolean(groupChat.enabled)}
            disabled={isRemote || Boolean(groupChat.disabled)}
            onCheckedChange={groupChat.onToggle}
          />
        ) : null}
      </div>
      {groupChat.feedback}
    </section>
  );
}

export function normalizeEditableDmPolicy(policy: DmPolicy): "pairing" | "allowlist" | "open" {
  if (policy === "open") return "open";
  if (policy === "pairing") return "pairing";
  return "allowlist";
}
