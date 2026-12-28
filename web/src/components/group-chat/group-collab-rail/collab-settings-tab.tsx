import { useEffect, useState } from "react";
import type {
  GroupDriverStatus,
  GroupRoom,
  GroupRoomContext,
  GroupRoutingMode,
} from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import { RoutingPicker } from "@/components/group-chat/routing-picker";
import { useGroupRoomActions } from "@/hooks/use-group-chat";
import { groupErrorText } from "@/lib/group-chat/labels";
import {
  GROUP_NAME_MAX_CHARS,
  memberLabel,
  normalizeGroupName,
} from "@/lib/group-chat/roster";
import {
  isGroupMuted,
  setGroupMuted,
  subscribeGroupUiStateChanges,
} from "@/lib/group-ui-state";
import { useConfirm } from "@/lib/use-confirm";
import s from "./group-collab-rail.module.css";

export interface CollabSettingsTabProps {
  room: GroupRoom;
  context: GroupRoomContext | null | undefined;
  driver: GroupDriverStatus | null | undefined;
  onArchived: () => void;
  onDisbanded: () => void;
}

export function CollabSettingsTab({
  room,
  context,
  driver,
  onArchived,
  onDisbanded,
}: CollabSettingsTabProps) {
  const actions = useGroupRoomActions(room.room_id);
  const { confirm } = useConfirm();

  const [nameDraft, setNameDraft] = useState(room.name);
  const [routing, setRouting] = useState<GroupRoutingMode>(context?.routing ?? "everyone");
  const [lead, setLead] = useState(context?.lead_member_id ?? "");
  const [muted, setMuted] = useState(() => isGroupMuted(room.room_id));
  const [error, setError] = useState("");
  const [savedHint, setSavedHint] = useState("");

  useEffect(() => {
    setNameDraft(room.name);
  }, [room.name]);

  useEffect(() => {
    setRouting(context?.routing ?? "everyone");
    setLead(context?.lead_member_id ?? "");
  }, [context?.lead_member_id, context?.routing]);

  useEffect(
    () =>
      subscribeGroupUiStateChanges(() => {
        setMuted(isGroupMuted(room.room_id));
      }),
    [room.room_id],
  );

  const memberIds = room.members.map((m) => m.member_id);
  const effectiveLead = lead && memberIds.includes(lead) ? lead : (memberIds[0] ?? "");
  const leadOptions = room.members.map((m) => ({ id: m.member_id, label: memberLabel(m) }));

  const nameChanged = normalizeGroupName(nameDraft, room.name) !== room.name;
  const routingChanged =
    routing !== (context?.routing ?? "everyone") ||
    (routing === "lead" && effectiveLead !== (context?.lead_member_id ?? ""));

  const saveRename = async () => {
    setError("");
    setSavedHint("");
    const nextName = normalizeGroupName(nameDraft, room.name);
    if (nextName === room.name) return;
    try {
      await actions.rename.mutateAsync(nextName);
      setSavedHint("群名称已更新");
    } catch (err) {
      setError(groupErrorText(err));
    }
  };

  const saveRouting = async (nextRouting: GroupRoutingMode, nextLead: string) => {
    setError("");
    setSavedHint("");
    try {
      await actions.context.mutateAsync({
        purpose: context?.purpose ?? "",
        notes: context?.notes ?? "",
        routing: nextRouting,
        leadMemberId: nextRouting === "lead" ? nextLead : undefined,
      });
      setSavedHint("调度规则已更新，将从下一条消息生效");
    } catch (err) {
      setError(groupErrorText(err));
    }
  };

  const handleDisband = async () => {
    const ok = await confirm({
      title: `解散「${room.name}」？`,
      body: "解散后将停止协作并归档标记，群聊不能恢复；本机历史记录按 Core 策略保留最长 90 天后清理。成员身份本身不受影响。",
      confirmLabel: "解散",
      danger: true,
    });
    if (!ok) return;
    setError("");
    try {
      await actions.disband.mutateAsync();
      onDisbanded();
    } catch (err) {
      setError(groupErrorText(err));
    }
  };

  const maxRounds = driver?.max_rounds ?? 3;
  const maxContinues = driver?.max_continues ?? 5;
  const activeTasks =
    Object.values(driver?.counts ?? {}).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0);

  return (
    <>
      <section className={s.cardWhite}>
        <h3 className={s.cardTitle}>群聊名称</h3>
        <input
          type="text"
          className={s.textInput}
          value={nameDraft}
          maxLength={GROUP_NAME_MAX_CHARS}
          aria-label="群聊名称"
          onChange={(event) => setNameDraft(event.target.value)}
        />
        <div className={s.editActions}>
          <Button
            size="xs"
            variant="solid"
            tone="accent"
            disabled={!nameChanged || actions.rename.isPending}
            loading={actions.rename.isPending}
            onClick={() => void saveRename()}
          >
            保存群名
          </Button>
        </div>
      </section>

      <section className={s.cardWhite}>
        <h3 className={s.cardTitle}>调度规则</h3>
        <RoutingPicker
          value={routing}
          onChange={(next) => {
            setRouting(next);
            const nextLead = next === "lead" ? effectiveLead : "";
            void saveRouting(next, nextLead);
          }}
          modes={driver?.routing_modes}
          leadOptions={leadOptions}
          lead={effectiveLead}
          onLeadChange={(nextLead) => {
            setLead(nextLead);
            void saveRouting("lead", nextLead);
          }}
          disabled={actions.context.isPending}
        />
        {routingChanged && actions.context.isPending ? (
          <span className={s.metaLabel}>正在保存调度规则…</span>
        ) : null}
      </section>

      <section className={s.card} data-testid="collab-budget-card">
        <h3 className={s.cardTitle}>讨论防失控预算</h3>
        <div className={s.budgetGrid}>
          <div className={s.budgetCell}>
            <span className={s.metaLabel}>单轮上限</span>
            <span className={s.budgetValue}>{maxRounds} 轮</span>
          </div>
          <div className={s.budgetCell}>
            <span className={s.metaLabel}>最多继续次数</span>
            <span className={s.budgetValue}>{maxContinues} 次</span>
          </div>
        </div>
        <span className={s.metaLabel}>
          {activeTasks > 0
            ? `当前活跃任务统计：${activeTasks} 项 · 达到上限后会自动暂停并等待你决定是否继续。`
            : "达到轮次或消息上限后讨论会自动暂停，由你决定「继续讨论」或「到此为止」。"}
        </span>
      </section>

      <section className={s.cardWhite}>
        <div className={s.prefRow}>
          <div className={s.prefText}>
            <h3 className={s.cardTitle}>消息通知静音</h3>
            <span className={s.metaLabel}>关闭侧栏主轨提醒点，不影响随时进入查看。</span>
          </div>
          <Button
            size="xs"
            variant={muted ? "solid" : "outline"}
            tone={muted ? "accent" : undefined}
            aria-pressed={muted}
            onClick={() => setGroupMuted(room.room_id, !muted)}
          >
            {muted ? "已静音" : "开启静音"}
          </Button>
        </div>
      </section>

      {savedHint ? <div className={s.metaLabel}>{savedHint}</div> : null}
      {error ? (
        <div className={s.errorBox} role="alert">
          {error}
        </div>
      ) : null}

      <section className={s.dangerCard}>
        <h3 className={s.cardTitle}>归档与解散</h3>
        <span className={s.metaLabel}>
          归档仅从默认群列表隐藏并保留全部记录，可随时在侧栏「已归档」恢复；解散后将停止协作并归档标记（不能恢复），本机历史记录按 Core 策略保留最长 90 天后清理。
        </span>
        <div className={s.dangerActions}>
          <Button size="sm" variant="outline" onClick={onArchived}>
            归档群聊
          </Button>
          <Button
            size="sm"
            variant="outline"
            tone="danger"
            disabled={actions.disband.isPending}
            loading={actions.disband.isPending}
            onClick={() => void handleDisband()}
          >
            解散群聊
          </Button>
        </div>
      </section>
    </>
  );
}
