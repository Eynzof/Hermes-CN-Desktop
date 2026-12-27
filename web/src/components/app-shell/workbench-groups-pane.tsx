import { useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { GroupRoom } from "@hermes/protocol";
import { CtrlPlusIcon, NavGroupsIcon } from "@hermes/icons";
import {
  groupCreateHoldText,
  useGroupCapabilities,
  useGroupGatewayState,
  useGroupRooms,
} from "@/hooks/use-group-chat";
import { isGroupsUnsupported } from "@/lib/group-chat/labels";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import { relTime } from "./workbench-chat-helpers";
import g from "./workbench-groups-pane.module.css";
import s from "./workbench-sidebar.module.css";

function GroupSidebarRow({
  room,
  active,
  now,
  onSelect,
}: {
  room: GroupRoom;
  active: boolean;
  now: Date;
  onSelect: () => void;
}) {
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const members = room.members ?? [];
  const previewMembers = members.slice(0, 3);

  return (
    <button
      ref={rowRef}
      type="button"
      className={g.groupRow}
      data-active={active ? "true" : undefined}
      onClick={onSelect}
      title={room.name}
    >
      <span className={g.groupAvatars} aria-hidden="true">
        {previewMembers.length > 0 ? (
          previewMembers.map((member, index) => (
            <span key={member.member_id} className={g.groupAvatarCell}>
              <ProfileAvatar
                profile={member.profile || member.member_id}
                size={16}
                tier="subtle"
                trackRef={rowRef}
                enterDelayMs={index * 40}
              />
            </span>
          ))
        ) : (
          <NavGroupsIcon size={16} />
        )}
      </span>
      <span className={s.rowMain}>
        <span className={s.ttl}>
          <span className={s.ttlText}>{room.name}</span>
          {room.updated_at ? (
            <span className={s.rowTime}>{relTime(room.updated_at, now)}</span>
          ) : null}
        </span>
        <span className={s.meta}>
          <span className={s.metaText}>{members.length} 位成员</span>
        </span>
      </span>
    </button>
  );
}

export function WorkbenchGroupsPane() {
  const navigate = useNavigate();
  const location = useLocation();
  const capabilities = useGroupCapabilities();
  const gatewayState = useGroupGatewayState();
  const rooms = useGroupRooms();
  const list = (rooms.data ?? []).filter((room) => !room.disbanded_at);
  const now = new Date();

  const unsupported =
    isGroupsUnsupported(capabilities.error) ||
    (capabilities.data && !capabilities.data.methods.includes("groups.create"));
  const createBlocked = groupCreateHoldText(gatewayState);
  const createDisabled = Boolean(unsupported || createBlocked);

  const openCreateGroup = () => {
    navigate("/groups", { state: { openCreateGroup: Date.now() } });
  };

  const activeRoomId = location.pathname.startsWith("/groups/")
    ? decodeURIComponent(location.pathname.slice("/groups/".length))
    : null;

  return (
    <div className={s.paneBody} data-testid="workbench-groups-pane">
      <div className={s.paneHeader}>
        <h2 className={s.paneTitle}>群聊</h2>
        <div className={s.paneHeaderActions}>
          <button
            type="button"
            className={s.headerPrimaryBtn}
            aria-label="新建群聊"
            disabled={createDisabled}
            title={createBlocked || undefined}
            onClick={openCreateGroup}
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
            <span>新建群聊</span>
          </button>
        </div>
      </div>

      <div className={s.scrollY}>
        {rooms.isLoading ? (
          <div className={s.empty}>正在加载群聊…</div>
        ) : list.length === 0 ? (
          <div className={s.emptyPane}>
            <NavGroupsIcon size={20} aria-hidden="true" />
            <span>还没有群聊</span>
            <button
              type="button"
              className={s.emptyActionBtn}
              disabled={createDisabled}
              title={createBlocked || undefined}
              onClick={openCreateGroup}
            >
              前往创建群聊
            </button>
          </div>
        ) : (
          <section className={s.section} aria-label="群聊列表">
            {list.map((room) => (
              <GroupSidebarRow
                key={room.room_id}
                room={room}
                active={activeRoomId === room.room_id}
                now={now}
                onSelect={() => navigate(`/groups/${encodeURIComponent(room.room_id)}`)}
              />
            ))}
          </section>
        )}
      </div>
      <div className={s.paneFooter} aria-hidden="true" />
    </div>
  );
}
