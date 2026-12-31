import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import type { GroupRoom } from "@hermes/protocol";
import {
  ChatArchiveIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  ChatMuteIcon,
  ChatPinIcon,
  ChatPinOffIcon,
  ChatSearchIcon,
  ChatSpeakerIcon,
  ChatUnarchiveIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocFilterIcon,
  NavGroupsIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import {
  groupCreateHoldText,
  useGroupCapabilities,
  useGroupGatewayState,
  useGroupRooms,
  useGroupSidebarMutations,
  useGroupsLiveSync,
} from "@/hooks/use-group-chat";
import { useGroupPrefetchHandlers } from "@/hooks/use-group-prefetch";
import { groupErrorText, isGroupsUnsupported } from "@/lib/group-chat/labels";
import { memberLabel } from "@/lib/group-chat/roster";
import {
  extractGroupRouteRoomId,
  forgetRememberedGroupRooms,
  groupRoomRoute,
  nextActiveGroupDestination,
} from "@/lib/group-route-memory";
import {
  archiveGroupRoomLocal,
  pruneDisbandedGroupUiState,
  readGroupUiStateSnapshot,
  subscribeGroupUiStateChanges,
  toggleMutedGroup,
  togglePinnedGroup,
  unarchiveGroupRoomLocal,
} from "@/lib/group-ui-state";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  groupCollabRailOpenAtom,
  groupCollabRailTabAtom,
  groupRoomSummariesAtom,
} from "@/stores/group-chat-ui";
import {
  usePendingArchiveQueue,
  type PendingArchiveCommitMeta,
} from "./use-pending-archive-queue";
import { WorkbenchGroupRow } from "./workbench-group-row";
import g from "./workbench-groups-pane.module.css";
import s from "./workbench-sidebar.module.css";

export type GroupSidebarFilter = "all" | "running" | "pending" | "archived";

interface GroupContextMenuState {
  room: GroupRoom;
  x: number;
  y: number;
}

function matchesGroupQuery(room: GroupRoom, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (room.name.toLowerCase().includes(q)) return true;
  return (room.members ?? []).some((member) => {
    const label = memberLabel(member).toLowerCase();
    return (
      label.includes(q) ||
      member.handle.toLowerCase().includes(q) ||
      member.profile.toLowerCase().includes(q)
    );
  });
}

export function WorkbenchGroupsPane() {
  useGroupsLiveSync();
  const navigate = useNavigate();
  const location = useLocation();
  const confirmApi = useOptionalConfirm();
  const capabilities = useGroupCapabilities();
  const gatewayState = useGroupGatewayState();
  const rooms = useGroupRooms();
  const mutations = useGroupSidebarMutations();
  const groupPrefetch = useGroupPrefetchHandlers();
  const summaries = useAtomValue(groupRoomSummariesAtom);
  const setCollabOpen = useSetAtom(groupCollabRailOpenAtom);
  const setCollabTab = useSetAtom(groupCollabRailTabAtom);

  const [uiState, setUiState] = useState(readGroupUiStateSnapshot);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<GroupSidebarFilter>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [actionError, setActionError] = useState("");
  const [renamingRoomId, setRenamingRoomId] = useState<string | null>(null);
  const [menuState, setMenuState] = useState<GroupContextMenuState | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filterWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(
    () =>
      subscribeGroupUiStateChanges(() => {
        setUiState(readGroupUiStateSnapshot());
      }),
    [],
  );

  const liveRooms = useMemo(
    () =>
      (rooms.data ?? [])
        .filter((room) => room.disbanded_at == null)
        .sort((a, b) => b.updated_at - a.updated_at),
    [rooms.data],
  );

  useEffect(() => {
    if (!rooms.data) return;
    pruneDisbandedGroupUiState(new Set(liveRooms.map((r) => r.room_id)));
  }, [liveRooms, rooms.data]);

  const activeRoomId = extractGroupRouteRoomId(location.pathname);
  const activeRoomIdRef = useRef<string | null>(activeRoomId);
  activeRoomIdRef.current = activeRoomId;
  const onLauncher = location.pathname === "/groups";

  const liveRoomsRef = useRef(liveRooms);
  liveRoomsRef.current = liveRooms;

  const handleCommitArchive = useCallback(
    (roomId: string, meta: PendingArchiveCommitMeta) => {
      const nextArchived = archiveGroupRoomLocal(roomId);
      forgetRememberedGroupRooms([roomId]);
      if (!meta.fromFlush && activeRoomIdRef.current === roomId) {
        navigate(nextActiveGroupDestination(roomId, liveRoomsRef.current, nextArchived));
      }
    },
    [navigate],
  );

  const liveUnarchivedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const room of liveRooms) {
      if (!uiState.archivedIds.has(room.room_id)) ids.add(room.room_id);
    }
    return ids;
  }, [liveRooms, uiState.archivedIds]);

  const archiveQueue = usePendingArchiveQueue({
    onCommit: handleCommitArchive,
    liveSessionIds: liveUnarchivedIds,
  });

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    if (!filterOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (filterWrapRef.current?.contains(event.target as Node)) return;
      setFilterOpen(false);
    };
    const unbindEscape = registerEscapeHandler({
      id: "groups-filter-popover", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="groups-filter-popover"]',
      handler: () => { setFilterOpen(false); return true; },
    });
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      unbindEscape();
    };
  }, [filterOpen]);

  useEffect(() => {
    if (!menuState) return;
    const onPointerDown = () => setMenuState(null);
    const unbindEscape = registerEscapeHandler({
      id: "group-row-context-menu", priority: 90, capture: true, allowInEditable: true,
      overlay: '[data-testid="group-row-context-menu"]',
      handler: () => { setMenuState(null); return true; },
    });
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      unbindEscape();
    };
  }, [menuState]);

  const unsupported =
    isGroupsUnsupported(capabilities.error) ||
    (capabilities.data && !capabilities.data.methods.includes("groups.create"));
  const createBlocked = groupCreateHoldText(gatewayState);
  const createDisabled = Boolean(unsupported || createBlocked);

  const activeRooms = useMemo(
    () => liveRooms.filter((room) => !uiState.archivedIds.has(room.room_id)),
    [liveRooms, uiState.archivedIds],
  );
  const archivedRooms = useMemo(
    () => liveRooms.filter((room) => uiState.archivedIds.has(room.room_id)),
    [liveRooms, uiState.archivedIds],
  );

  const counts = useMemo(() => {
    let running = 0;
    let pending = 0;
    for (const room of activeRooms) {
      const summary = summaries[room.room_id];
      if (!summary) continue;
      if (summary.pendingCount > 0) pending += 1;
      if (summary.working) running += 1;
    }
    return {
      all: activeRooms.length,
      running,
      pending,
      archived: archivedRooms.length,
    };
  }, [activeRooms, archivedRooms.length, summaries]);

  const visiblePool = useMemo(() => {
    const base = filter === "archived" ? archivedRooms : activeRooms;
    return base.filter((room) => {
      if (!matchesGroupQuery(room, searchQuery)) return false;
      const summary = summaries[room.room_id];
      if (filter === "running") return Boolean(summary?.working);
      if (filter === "pending") return Boolean(summary && summary.pendingCount > 0);
      return true;
    });
  }, [activeRooms, archivedRooms, filter, searchQuery, summaries]);

  const sections = useMemo(() => {
    if (filter === "archived") {
      return { inProgress: [] as GroupRoom[], pinned: [] as GroupRoom[], recent: visiblePool };
    }
    const inProgress: GroupRoom[] = [];
    const pinned: GroupRoom[] = [];
    const recent: GroupRoom[] = [];
    for (const room of visiblePool) {
      const summary = summaries[room.room_id];
      const busy = Boolean(summary && (summary.working || summary.pendingCount > 0));
      if (busy) {
        inProgress.push(room);
      } else if (uiState.pinnedIds.has(room.room_id)) {
        pinned.push(room);
      } else {
        recent.push(room);
      }
    }
    return { inProgress, pinned, recent };
  }, [filter, summaries, uiState.pinnedIds, visiblePool]);

  const now = new Date();
  const isSearchVisible = searchOpen || searchQuery.length > 0;

  const openLauncher = () => {
    navigate("/groups");
  };

  const handleDisband = async (room: GroupRoom) => {
    setMenuState(null);
    const ok = confirmApi
      ? await confirmApi.confirm({
          title: `解散「${room.name}」？`,
          body: "解散后将停止协作，群聊不能恢复；本地历史记录最多保留 90 天后自动清理。成员身份本身不受影响。",
          confirmLabel: "解散",
          danger: true,
        })
      : false;
    if (!ok) return;
    setActionError("");
    try {
      await mutations.disband.mutateAsync(room.room_id);
      forgetRememberedGroupRooms([room.room_id]);
      if (activeRoomId === room.room_id) {
        navigate(nextActiveGroupDestination(room.room_id, liveRooms, uiState.archivedIds));
      }
    } catch (error) {
      setActionError(`解散群聊失败：${groupErrorText(error)}`);
    }
  };

  const renderGroupRow = (room: GroupRoom) => (
    <WorkbenchGroupRow
      key={room.room_id}
      room={room}
      active={activeRoomId === room.room_id}
      pinned={uiState.pinnedIds.has(room.room_id)}
      muted={uiState.mutedIds.has(room.room_id)}
      archived={uiState.archivedIds.has(room.room_id)}
      renaming={renamingRoomId === room.room_id}
      menuOpen={menuState?.room.room_id === room.room_id}
      pendingArchive={archiveQueue.pendingById.get(room.room_id) ?? null}
      summary={summaries[room.room_id]}
      now={now}
      onSelect={() => navigate(groupRoomRoute(room.room_id))}
      onPrefetch={() => groupPrefetch.enterRoom(room.room_id)}
      onCancelPrefetch={() => groupPrefetch.cancelRoom(room.room_id)}
      onOpenMenu={(x, y) => setMenuState({ room, x, y })}
      onCommitRename={(nextName) => {
        setRenamingRoomId(null);
        setActionError("");
        mutations.rename.mutate({ roomId: room.room_id, name: nextName }, {
          onError: (error) => setActionError(`重命名群聊失败：${groupErrorText(error)}`),
        });
      }}
      onCancelRename={() => setRenamingRoomId(null)}
      onCancelArchive={() => archiveQueue.cancelArchive(room.room_id)}
      onCommitArchiveNow={() => archiveQueue.commitArchiveNow(room.room_id)}
      onUnarchive={() => unarchiveGroupRoomLocal(room.room_id)}
    />
  );

  const filterLabel: Record<GroupSidebarFilter, string> = {
    all: "全部",
    running: "进行中",
    pending: "待处理",
    archived: "已归档",
  };

  const menuRoom = menuState?.room ?? null;
  const menuPinned = menuRoom ? uiState.pinnedIds.has(menuRoom.room_id) : false;
  const menuMuted = menuRoom ? uiState.mutedIds.has(menuRoom.room_id) : false;
  const menuArchived = menuRoom ? uiState.archivedIds.has(menuRoom.room_id) : false;

  const menuLeft = menuState
    ? Math.max(8, Math.min(menuState.x, (typeof window !== "undefined" ? window.innerWidth : 1200) - 208))
    : 0;
  const menuTop = menuState
    ? Math.max(8, Math.min(menuState.y, (typeof window !== "undefined" ? window.innerHeight : 800) - 260))
    : 0;

  return (
    <div className={s.paneBody} data-testid="workbench-groups-pane">
      <div className={g.toolbar}>
        <button
          type="button"
          className={g.newGroupBtn}
          data-active={onLauncher ? "true" : undefined}
          aria-label="新建群聊"
          aria-current={onLauncher ? "page" : undefined}
          disabled={createDisabled}
          title={createBlocked || "前往群聊模板与新建工作台"}
          onClick={openLauncher}
          onMouseEnter={groupPrefetch.enterLauncher}
          onMouseLeave={groupPrefetch.cancelLauncher}
          onFocus={groupPrefetch.enterLauncher}
          onBlur={groupPrefetch.cancelLauncher}
        >
          <CtrlPlusIcon size={12} aria-hidden="true" />
          <span>新建群聊</span>
        </button>

        <div className={g.toolbarActions}>
          <button
            type="button"
            className={g.toolbarIconBtn}
            data-active={isSearchVisible ? "true" : undefined}
            data-testid="groups-search-toggle"
            aria-label="搜索群聊"
            aria-expanded={isSearchVisible}
            title="搜索群聊或成员"
            onClick={() => {
              if (isSearchVisible) {
                if (searchQuery) setSearchQuery("");
                setSearchOpen(false);
              } else {
                setSearchOpen(true);
              }
            }}
          >
            <ChatSearchIcon size={16} aria-hidden="true" />
          </button>

          <div ref={filterWrapRef} className={g.filterWrap}>
            <button
              type="button"
              className={g.toolbarIconBtn}
              data-active={filter !== "all" || filterOpen ? "true" : undefined}
              data-testid="groups-filter-toggle"
              aria-label="筛选群聊"
              aria-expanded={filterOpen}
              title={`筛选：${filterLabel[filter]}`}
              onClick={() => setFilterOpen((open) => !open)}
            >
              <DocFilterIcon size={16} aria-hidden="true" />
            </button>

            {filterOpen ? (
              <div className={g.filterPopover} role="menu" data-testid="groups-filter-popover">
                {(["all", "running", "pending", "archived"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={filter === key}
                    className={g.filterOption}
                    data-active={filter === key ? "true" : undefined}
                    onClick={() => {
                      setFilter(key);
                      setFilterOpen(false);
                    }}
                  >
                    <span>{filterLabel[key]}</span>
                    <span className={g.filterCount}>{counts[key]}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {isSearchVisible ? (
        <div className={g.searchWrap}>
          <div className={g.searchBox}>
            <ChatSearchIcon size={12} className={g.searchIcon} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              className={g.searchInput}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposingKeyboardEvent(event)) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  if (searchQuery) setSearchQuery("");
                  else setSearchOpen(false);
                }
              }}
              placeholder="搜索群名或成员…"
              aria-label="搜索群名或成员"
              data-testid="groups-search-input"
            />
            {searchQuery ? (
              <button
                type="button"
                className={g.searchClear}
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
              >
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {filter === "archived" ? (
        <div className={g.archivedBanner} data-testid="groups-archived-banner">
          <span className={g.archivedTitle}>
            <ChatArchiveIcon size={12} aria-hidden="true" />
            <span>已归档群聊</span>
            <span className={g.filterCount}>{archivedRooms.length}</span>
          </span>
          <button type="button" className={g.archivedBackBtn} onClick={() => setFilter("all")}>
            返回全部
          </button>
        </div>
      ) : null}

      {actionError && (
        <div role="alert" className={s.empty}>
          {actionError}
          <button type="button" className={s.emptyActionBtn} onClick={() => setActionError("")}>关闭</button>
        </div>
      )}
      {rooms.isError && (
        <div role="alert" className={s.empty}>
          群聊列表加载失败：{groupErrorText(rooms.error)}
          <button type="button" className={s.emptyActionBtn} disabled={rooms.isFetching} onClick={() => void rooms.refetch()}>重试</button>
        </div>
      )}

      <div className={s.scrollY}>
        {rooms.isLoading ? (
          <div className={s.empty}>正在加载群聊…</div>
        ) : rooms.isError && liveRooms.length === 0 ? null : liveRooms.length === 0 ? (
          <div className={s.emptyPane}>
            <NavGroupsIcon size={20} aria-hidden="true" />
            <span>还没有群聊</span>
            <button
              type="button"
              className={s.emptyActionBtn}
              disabled={createDisabled}
              title={createBlocked || undefined}
              onClick={openLauncher}
            >
              从模板创建群聊
            </button>
          </div>
        ) : visiblePool.length === 0 ? (
          <div className={s.empty}>
            {searchQuery.trim()
              ? "没有匹配的群聊"
              : filter === "running"
                ? "当前没有进行中的群聊"
                : filter === "pending"
                  ? "当前没有待处理的群聊"
                  : "暂无已归档群聊"}
          </div>
        ) : filter === "archived" ? (
          <section className={s.section} aria-label="已归档群聊">
            {sections.recent.map(renderGroupRow)}
          </section>
        ) : (
          <>
            {sections.inProgress.length > 0 ? (
              <section className={s.section} aria-label="进行中">
                <div className={s.label}>
                  <span>进行中</span>
                  <span className={s.labelNum}>{sections.inProgress.length}</span>
                </div>
                {sections.inProgress.map(renderGroupRow)}
              </section>
            ) : null}

            {sections.pinned.length > 0 ? (
              <section className={s.section} aria-label="已置顶">
                <div className={s.label}>
                  <span>已置顶</span>
                  <span className={s.labelNum}>{sections.pinned.length}</span>
                </div>
                {sections.pinned.map(renderGroupRow)}
              </section>
            ) : null}

            {sections.recent.length > 0 ? (
              <section className={s.section} aria-label="最近群聊">
                <div className={s.label}>
                  <span>最近群聊</span>
                  <span className={s.labelNum}>{sections.recent.length}</span>
                </div>
                {sections.recent.map(renderGroupRow)}
              </section>
            ) : null}
          </>
        )}
      </div>

      <div className={g.paneSummaryFooter} data-testid="groups-pane-footer">
        <span>共 {activeRooms.length} 个活跃群聊</span>
        {archivedRooms.length > 0 ? (
          <button
            type="button"
            className={g.footerLinkBtn}
            onClick={() => setFilter(filter === "archived" ? "all" : "archived")}
          >
            {filter === "archived" ? "返回活跃" : `已归档 ${archivedRooms.length}`}
          </button>
        ) : null}
      </div>

      {menuRoom && typeof document !== "undefined"
        ? createPortal(
            <div
              className={g.contextMenu}
              role="menu"
              data-testid="group-row-context-menu"
              style={{ left: `${menuLeft}px`, top: `${menuTop}px` }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {!menuArchived ? (
                <button
                  type="button"
                  role="menuitem"
                  className={g.contextItem}
                  onClick={() => {
                    togglePinnedGroup(menuRoom.room_id);
                    setMenuState(null);
                  }}
                >
                  {menuPinned ? <ChatPinOffIcon size={12} aria-hidden="true" /> : <ChatPinIcon size={12} aria-hidden="true" />}
                  <span>{menuPinned ? "取消置顶" : "置顶群聊"}</span>
                </button>
              ) : null}

              <button
                type="button"
                role="menuitem"
                className={g.contextItem}
                onClick={() => {
                  toggleMutedGroup(menuRoom.room_id);
                  setMenuState(null);
                }}
              >
                {menuMuted ? <ChatSpeakerIcon size={12} aria-hidden="true" /> : <ChatMuteIcon size={12} aria-hidden="true" />}
                <span>{menuMuted ? "取消静音" : "消息静音"}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className={g.contextItem}
                onClick={() => {
                  setRenamingRoomId(menuRoom.room_id);
                  setMenuState(null);
                }}
              >
                <ChatEditIcon size={12} aria-hidden="true" />
                <span>重命名</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className={g.contextItem}
                onClick={() => {
                  setCollabTab("settings");
                  setCollabOpen(true);
                  setMenuState(null);
                  navigate(groupRoomRoute(menuRoom.room_id));
                }}
              >
                <UiSlidersIcon size={12} aria-hidden="true" />
                <span>群成员与设置</span>
              </button>

              <div className={g.contextDivider} role="separator" />

              {menuArchived ? (
                <button
                  type="button"
                  role="menuitem"
                  className={g.contextItem}
                  onClick={() => {
                    unarchiveGroupRoomLocal(menuRoom.room_id);
                    setMenuState(null);
                  }}
                >
                  <ChatUnarchiveIcon size={12} aria-hidden="true" />
                  <span>恢复群聊</span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className={g.contextItem}
                  onClick={() => {
                    archiveQueue.scheduleArchive(menuRoom.room_id);
                    setMenuState(null);
                  }}
                >
                  <ChatArchiveIcon size={12} aria-hidden="true" />
                  <span>归档群聊</span>
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                className={g.contextItem}
                data-tone="danger"
                onClick={() => void handleDisband(menuRoom)}
              >
                <ChatDeleteIcon size={12} aria-hidden="true" />
                <span>解散群聊</span>
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
