import { Link, useLocation } from "react-router-dom";
import { BellRing, MessageCircle, MessageSquareText, type LucideIcon } from "lucide-react";
import { useDingtalkSupported } from "@/hooks/use-im-onboarding";
import s from "./debug-sidebar.module.css";

interface GatewayItem {
  label: string;
  path: string;
  icon: LucideIcon;
  title?: string;
}

export const IM_ITEMS: readonly GatewayItem[] = [
  { label: "飞书接入", path: "/im/feishu", icon: MessageCircle, title: "接入飞书，在飞书里和 Hermes 对话" },
  { label: "微信接入", path: "/im/weixin", icon: MessageSquareText, title: "接入微信，在微信里和 Hermes 对话" },
];

/** 要等随附内核支持才显示，见 useDingtalkSupported。 */
export const DINGTALK_ITEM: GatewayItem = {
  label: "钉钉接入", path: "/im/dingtalk", icon: BellRing, title: "接入钉钉，在钉钉里和 Hermes 对话",
};

export const GATEWAY_SECTIONS: readonly {
  label: string;
  items: readonly GatewayItem[];
}[] = [
  { label: "§031 · 消息平台接入", items: IM_ITEMS },
];

export function GatewaySidebar() {
  const location = useLocation();
  const dingtalkSupported = useDingtalkSupported();
  const isActive = (path: string) =>
    location.pathname === path || location.pathname.startsWith(`${path}/`);

  return (
    <aside className={s.sidebar} aria-label="消息接入侧栏">
      <div className={s.scrollY}>
        {GATEWAY_SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            <div className={s.label}>
              <span>{section.label}</span>
              <span className={s.labelNum}>✕✕</span>
            </div>
            {[...section.items, ...(section.items === IM_ITEMS && dingtalkSupported ? [DINGTALK_ITEM] : [])].map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={s.item}
                  data-active={isActive(item.path) ? "true" : undefined}
                  title={item.title ?? item.path}
                >
                  <span className={s.itemIcon}>
                    <Icon size={16} />
                  </span>
                  <span className={s.itemLabel}>{item.label}</span>
                  <span className={s.itemPath}>{item.path}</span>
                </Link>
              );
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}
