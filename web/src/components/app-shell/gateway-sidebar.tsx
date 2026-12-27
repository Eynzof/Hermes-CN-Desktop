import { Link, useLocation } from "react-router-dom";
import {
  ImChatBubbleIcon,
  ImChatTextIcon,
  NavAgentIcon,
  UiBellRingIcon,
  UiOrgIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useImPlatformCapabilities } from "@/hooks/use-im-onboarding";
import s from "./debug-sidebar.module.css";

interface GatewayItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  title?: string;
}

export const IM_ITEMS: readonly GatewayItem[] = [
  { label: "飞书接入", path: "/im/feishu", icon: ImChatBubbleIcon, title: "接入飞书，在飞书里和 Hermes 对话" },
  { label: "微信接入", path: "/im/weixin", icon: ImChatTextIcon, title: "接入微信，在微信里和 Hermes 对话" },
];

/** 要等随附内核支持才显示，见 useImPlatformCapabilities。 */
export const DINGTALK_ITEM: GatewayItem = {
  label: "钉钉接入", path: "/im/dingtalk", icon: UiBellRingIcon, title: "接入钉钉，在钉钉里和 Hermes 对话",
};

/** 要等随附内核支持才显示（需 WECOM_SECRET.required === true），见 useImPlatformCapabilities。 */
export const WECOM_ITEM: GatewayItem = {
  label: "企业微信接入", path: "/im/wecom", icon: UiOrgIcon, title: "接入企业微信，在企业微信里和 Hermes 对话",
};

/** 要等随附内核支持才显示（需 qqbot 暴露 QQ_DM_POLICY），见 useImPlatformCapabilities。 */
export const QQ_ITEM: GatewayItem = {
  label: "QQ 接入", path: "/im/qq", icon: NavAgentIcon, title: "接入 QQ，在 QQ 里和 Hermes 对话",
};

export const GATEWAY_SECTIONS: readonly {
  label: string;
  items: readonly GatewayItem[];
}[] = [
  { label: "§031 · 消息平台接入", items: IM_ITEMS },
];

export function GatewaySidebar() {
  const location = useLocation();
  const capabilities = useImPlatformCapabilities();
  const isActive = (path: string) =>
    location.pathname === path || location.pathname.startsWith(`${path}/`);

  return (
    <aside className={s.sidebar} aria-label="消息接入侧栏">
      <div className={s.scrollY}>
        {GATEWAY_SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            {GATEWAY_SECTIONS.length > 1 ? (
              <div className={s.label}>
                <span>{section.label.replace(/^§\d+ · /, "")}</span>
              </div>
            ) : null}
            {[
              ...section.items,
              ...(section.items === IM_ITEMS && capabilities?.dingtalk ? [DINGTALK_ITEM] : []),
              ...(section.items === IM_ITEMS && capabilities?.wecom ? [WECOM_ITEM] : []),
              ...(section.items === IM_ITEMS && capabilities?.qqbot ? [QQ_ITEM] : []),
            ].map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={s.item}
                  data-active={isActive(item.path) ? "true" : undefined}
                  title={item.title ?? item.label}
                >
                  <span className={s.itemIcon}>
                    <Icon size={16} />
                  </span>
                  <span className={s.itemLabel}>{item.label}</span>
                </Link>
              );
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}
