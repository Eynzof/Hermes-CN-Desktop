import { useEffect, type MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { SquarePen } from "lucide-react";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { GatewayStatus } from "./gateway-status";
import { RAIL_ITEMS, railItemFor, type RailItem } from "./rail-items";
import { navDestination, rememberNavPath } from "./use-active-top-tab";
import s from "./app-rail.module.css";

/** 左侧 56px 图标栏：各分区入口在上；新建对话、设置和网关状态点在下。 */
export function AppRail() {
  const navigate = useNavigate();
  const location = useLocation();
  const profile = useActiveProfileName();
  const active = railItemFor(location.pathname);

  useEffect(() => {
    rememberNavPath(profile, `${location.pathname}${location.search}`, RAIL_ITEMS);
  }, [profile, location.pathname, location.search]);

  const renderItem = (item: RailItem) => {
    const Icon = item.icon;
    const isActive = active?.id === item.id;
    const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      navigate(navDestination(profile, item, location.pathname));
    };
    return (
      <a
        key={item.id}
        href={item.href}
        className={s.item}
        data-active={isActive ? "true" : undefined}
        aria-current={isActive ? "page" : undefined}
        aria-label={item.label}
        title={item.hint}
        onClick={onClick}
      >
        <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
      </a>
    );
  };

  return (
    <nav className={s.rail} aria-label="主导航">
      <div className={s.group}>{RAIL_ITEMS.filter((item) => item.placement === "main").map(renderItem)}</div>
      <div className={s.group}>
        <button
          type="button"
          className={s.item}
          aria-label="新建对话"
          title="新建对话"
          onClick={() => navigate("/")}
        >
          <SquarePen size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {RAIL_ITEMS.filter((item) => item.placement === "footer").map(renderItem)}
        <GatewayStatus />
      </div>
    </nav>
  );
}
