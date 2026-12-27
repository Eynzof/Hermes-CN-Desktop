import { useLocation, useNavigate } from "react-router-dom";
import {
  ImChatBubbleIcon,
  ImResetIcon,
  NavAgentIcon,
  NavArtifactsIcon,
  NavGroupsIcon,
  NavKanbanIcon,
  NavProjectIcon,
  UiSettingsIcon,
  UiUpdateIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { gatewayRestartTitle } from "@/lib/gateway-restart";
import { runtime } from "@/lib/runtime";
import { showsUpdateIndicator, updateStatusLabel } from "@/lib/software-update";
import type { WorkbenchRailView } from "./workbench-chat-helpers";
import s from "./workbench-rail-nav.module.css";

interface RailPrimaryItem {
  id: "chats" | "agents" | "groups" | "projects" | "kanban" | "artifacts";
  label: string;
  icon: HermesIconComponent;
  path: string;
  railView?: WorkbenchRailView;
}

const RAIL_PRIMARY_ITEMS: readonly RailPrimaryItem[] = [
  { id: "chats", label: "对话", icon: ImChatBubbleIcon, path: "/", railView: "chats" },
  { id: "agents", label: "智能体", icon: NavAgentIcon, path: "/agents", railView: "agents" },
  { id: "groups", label: "群聊", icon: NavGroupsIcon, path: "/groups", railView: "groups" },
  { id: "projects", label: "项目", icon: NavProjectIcon, path: "/projects" },
  { id: "kanban", label: "看板", icon: NavKanbanIcon, path: "/kanban" },
  { id: "artifacts", label: "产物库", icon: NavArtifactsIcon, path: "/artifacts" },
];

export interface WorkbenchRailNavProps {
  activeRailView: WorkbenchRailView;
  liveCount: number;
  onSelectRailView: (view: WorkbenchRailView) => void;
}

export function WorkbenchRailNav({
  activeRailView,
  liveCount,
  onSelectRailView,
}: WorkbenchRailNavProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const gatewayRestart = useGatewayRestartAction();
  const { state: updateState, supported: updateSupported } = useSoftwareUpdate();

  const hasUpdateBadge = updateSupported && showsUpdateIndicator(updateState);
  const updateTitle = updateSupported
    ? `软件更新 · ${updateStatusLabel(updateState)}`
    : "软件更新";

  const restartDisabled = gatewayRestart.locked || runtime.isAttached();
  const restartTitle = runtime.isAttached()
    ? "外部 Hermes 的网关由它自己管理"
    : gatewayRestartTitle(gatewayRestart.phase, gatewayRestart.message);

  const isPrimaryActive = (item: RailPrimaryItem): boolean => {
    const p = location.pathname;
    if (item.id === "projects") return p.startsWith("/projects");
    if (item.id === "kanban") return p.startsWith("/kanban");
    if (item.id === "artifacts") return p === "/artifacts" || p.startsWith("/artifacts/");
    if (item.id === "agents") return activeRailView === "agents" || p.startsWith("/agents");
    if (item.id === "groups") return activeRailView === "groups" || p.startsWith("/groups");
    return (
      activeRailView === "chats" &&
      !p.startsWith("/projects") &&
      !p.startsWith("/kanban") &&
      !p.startsWith("/artifacts") &&
      !p.startsWith("/agents") &&
      !p.startsWith("/groups")
    );
  };

  const handlePrimaryClick = (item: RailPrimaryItem) => {
    if (item.id === "chats") {
      onSelectRailView("chats");
      if (
        location.pathname !== "/" &&
        !location.pathname.startsWith("/tasks/")
      ) {
        navigate("/");
      }
      return;
    }
    if (item.railView) {
      onSelectRailView(item.railView);
    }
    navigate(item.path);
  };

  return (
    <div className={s.rail} data-testid="workbench-rail-nav">
      <nav className={s.railPrimary} aria-label="工作台主视图">
        {RAIL_PRIMARY_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isPrimaryActive(item);
          return (
            <button
              key={item.id}
              type="button"
              className={s.railBtn}
              data-rail-item={item.id}
              data-active={active ? "true" : undefined}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              title={item.label}
              onClick={() => handlePrimaryClick(item)}
            >
              <Icon size={16} aria-hidden="true" />
              <span className={s.railBtnLabel} aria-hidden="true">
                {item.label}
              </span>
              {item.id === "chats" && liveCount > 0 ? (
                <span
                  className={s.railLiveDot}
                  data-testid="rail-chats-live-dot"
                  aria-hidden="true"
                />
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className={s.railDivider} aria-hidden="true" />

      <div className={s.railUtilities} role="group" aria-label="工作台快捷操作">
        <button
          type="button"
          className={s.railBtn}
          data-rail-action="restart-gateway"
          data-state={gatewayRestart.phase}
          aria-label="重启网关"
          aria-busy={gatewayRestart.busy || undefined}
          title={restartTitle}
          disabled={restartDisabled}
          onClick={() => void gatewayRestart.restart()}
        >
          <span
            className={
              gatewayRestart.busy ? `${s.railBtnIcon} ${s.spinIcon}` : s.railBtnIcon
            }
            aria-hidden="true"
          >
            <ImResetIcon size={16} />
          </span>
          <span className={s.railBtnLabel} aria-hidden="true">
            重启
          </span>
          {gatewayRestart.phase === "error" ? (
            <span className={s.railErrorDot} aria-hidden="true" />
          ) : null}
        </button>

        <button
          type="button"
          className={s.railBtn}
          data-rail-action="software-updates"
          data-active={location.pathname.startsWith("/updates") ? "true" : undefined}
          aria-label="软件更新"
          title={updateTitle}
          onClick={() => navigate("/updates")}
        >
          <UiUpdateIcon size={16} aria-hidden="true" />
          <span className={s.railBtnLabel} aria-hidden="true">
            更新
          </span>
          {hasUpdateBadge ? (
            <span
              className={s.railUpdateDot}
              data-testid="rail-update-dot"
              aria-hidden="true"
            />
          ) : null}
        </button>

        <button
          type="button"
          className={s.railBtn}
          data-rail-action="settings"
          data-active={
            location.pathname.startsWith("/common") || location.pathname.startsWith("/settings")
              ? "true"
              : undefined
          }
          aria-label="设置"
          title="偏好设置"
          onClick={() => navigate("/settings")}
        >
          <UiSettingsIcon size={16} aria-hidden="true" />
          <span className={s.railBtnLabel} aria-hidden="true">
            设置
          </span>
        </button>
      </div>
    </div>
  );
}
