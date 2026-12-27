import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { GroupRoom } from "@hermes/protocol";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { CtrlPlusIcon, NavGroupsIcon } from "@hermes/icons";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { CreateGroupDialog } from "@/components/group-chat/create-group-dialog";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import { useStartGroupGateway } from "@/hooks/use-start-group-gateway";
import {
  useGroupCapabilities,
  useGroupGatewayState,
  groupCreateHoldText,
  useGroupRooms,
  useGroupsLiveSync,
  type GroupGatewayPhase,
} from "@/hooks/use-group-chat";
import { groupErrorText, isGroupsUnsupported } from "@/lib/group-chat/labels";
import { memberLabel } from "@/lib/group-chat/roster";
import { SectionShell } from "./section-shell";
import s from "./groups.module.css";

function updatedText(at: number): string {
  const d = new Date(at * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 网关没在跑、群归它所有时，列表上方的说明。 */
const GATEWAY_HINT: Partial<Record<GroupGatewayPhase, string>> = {
  starting: "群聊服务启动中，已有的群稍后会出现。",
  paused: "群聊服务没能启动，已有的群暂时看不到，成员也不会回复。",
  stopped: "群聊服务已停止，已有的群暂时看不到，成员也不会回复。",
};

function GroupListRow({ room, onOpen }: { room: GroupRoom; onOpen: () => void }) {
  const rowRef = useRef<HTMLButtonElement | null>(null);
  return (
    <li>
      <button ref={rowRef} type="button" className={s.row} onClick={onOpen}>
        <span className={s.faces} aria-hidden="true">
          {room.members.slice(0, 4).map((member, index) => (
            <span key={member.member_id} className={s.faceCell}>
              <ProfileAvatar
                profile={member.profile || member.member_id}
                size={24}
                tier="subtle"
                trackRef={rowRef}
                enterDelayMs={index * 40}
              />
            </span>
          ))}
        </span>
        <span className={s.rowText}>
          <span className={s.rowName}>{room.name}</span>
          <span className={s.rowMeta}>
            {room.members.map(memberLabel).join("、")}
          </span>
        </span>
        <time className={s.rowTime}>{updatedText(room.updated_at)}</time>
      </button>
    </li>
  );
}

export function GroupsRoute() {
  useGroupsLiveSync();
  const navigate = useNavigate();
  const location = useLocation();
  const capabilities = useGroupCapabilities();
  const rooms = useGroupRooms();
  const gatewayState = useGroupGatewayState();
  const gatewayPhase = gatewayState.phase;
  const gatewayStart = useStartGroupGateway();
  const [creating, setCreating] = useState(false);
  const unsupported =
    isGroupsUnsupported(capabilities.error) || (capabilities.data && !capabilities.data.methods.includes("groups.create"));
  // 连不上（内核重启、网关正在起）和「内核不支持」分开：前者可以重试。
  const unreachable = capabilities.isError && !unsupported;
  const driverDown = capabilities.data && !capabilities.data.driver;
  const gatewayHint = GATEWAY_HINT[gatewayPhase];
  // 网关正在起来时建的群由 Hermes 自己托管，网关一起来就会移交过去；移交前成员说过的话，
  // 内核 cn.4 之后接不上。等网关起来再建。
  // 冷启动后第一次状态回来之前也先拦着（那时可能正要起网关）。
  // 最多拦 GATEWAY_START_HOLD_MS；已暂停、已停止、状态查询出错都不拦。
  const createBlocked = groupCreateHoldText(gatewayState);

  const openCreateGroupNonce =
    typeof (location.state as { openCreateGroup?: unknown } | null)?.openCreateGroup === "number"
      ? (location.state as { openCreateGroup: number }).openCreateGroup
      : null;

  useEffect(() => {
    if (openCreateGroupNonce === null) return;
    if (!unsupported && !createBlocked) {
      setCreating(true);
    }
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [createBlocked, location.pathname, location.search, navigate, openCreateGroupNonce, unsupported]);

  const list = (rooms.data ?? []).filter((room) => !room.disbanded_at);
  const showLoading = rooms.isLoading || (gatewayPhase === "starting" && list.length === 0);
  const showEmptyCard = !showLoading && !rooms.isError && list.length === 0 && !gatewayHint;

  return (
    <SectionShell
      title="群聊"
      sub={list.length > 0 ? `${list.length} 个群聊` : "多智能体协作讨论"}
    >
      <div className={s.layout}>
        <ContentActionStrip
          className={s.actionStrip}
          lead="把几个身份拉进一个群，让它们一起讨论、互相补充；在群里输入 @ 可以点名成员接着聊。"
          actions={
            !showEmptyCard ? (
              <Button
                variant="solid"
                tone="accent"
                size="md"
                leadingIcon={<CtrlPlusIcon size={16} />}
                disabled={!!unsupported || !!createBlocked}
                title={createBlocked || undefined}
                onClick={() => setCreating(true)}
              >
                新建群聊
              </Button>
            ) : undefined
          }
        />
        {unsupported ? (
          <div className={s.banner} data-tone="error">
            当前内核不支持群聊。请在「设置 → 更新」里把 Hermes 内核升级到 1.0 或更新版本。
          </div>
        ) : unreachable ? (
          <div className={s.banner} data-tone="warn">
            暂时连不上群聊服务：{groupErrorText(capabilities.error)}
            <Button size="xs" variant="ghost" disabled={capabilities.isFetching} onClick={() => void capabilities.refetch()}>
              重试
            </Button>
          </div>
        ) : gatewayHint ? (
          <div className={s.banner} data-tone={gatewayPhase === "starting" ? "info" : "warn"} role="status">
            {gatewayPhase === "starting" && <LoadingIndicator size="xs" />}
            {gatewayHint}
            {gatewayPhase !== "starting" && (
              <Button
                size="xs"
                variant="ghost"
                disabled={gatewayStart.busy || gatewayStart.locked}
                onClick={() => void gatewayStart.start()}
              >
                {gatewayStart.busy ? "启动中…" : "启动群聊服务"}
              </Button>
            )}
            {gatewayPhase !== "starting" && gatewayStart.error && !gatewayStart.busy && (
              <span className={s.bannerDetail} role="alert">
                没能启动：{gatewayStart.error}
              </span>
            )}
          </div>
        ) : driverDown ? (
          <div className={s.banner} data-tone="warn">
            群聊服务没有运行，成员暂时不会回复。可以重启 Hermes 后再试。
          </div>
        ) : null}

        {rooms.isLoading || (gatewayPhase === "starting" && list.length === 0) ? (
          <div className={s.loading}>
            <LoadingIndicator size="sm" />
          </div>
        ) : rooms.isError ? (
          <div className={s.banner} data-tone="error">
            读取群聊失败：{groupErrorText(rooms.error)}
            <Button size="xs" variant="ghost" onClick={() => void rooms.refetch()}>
              重试
            </Button>
          </div>
        ) : list.length === 0 && !gatewayHint ? (
          <div className={s.empty}>
            <NavGroupsIcon size={28} />
            <h2>还没有群聊</h2>
            <p>
              给不同的身份配上不同的模型和人设，再把它们拉进一个群：比如一个负责查资料、一个负责挑毛病、一个负责总结。
              你在群里说一句话，它们会依次回答，还能互相 @ 对方接着聊。
            </p>
            <Button
              variant="solid"
              tone="accent"
              disabled={!!unsupported || !!createBlocked}
              title={createBlocked || undefined}
              onClick={() => setCreating(true)}
            >
              新建群聊
            </Button>
          </div>
        ) : list.length === 0 ? null : (
          <ul className={s.list}>
            {list.map((room) => (
              <GroupListRow
                key={room.room_id}
                room={room}
                onOpen={() => navigate(`/groups/${encodeURIComponent(room.room_id)}`)}
              />
            ))}
          </ul>
        )}
      </div>
      <CreateGroupDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(room) => navigate(`/groups/${encodeURIComponent(room.room_id)}`)}
      />
    </SectionShell>
  );
}
