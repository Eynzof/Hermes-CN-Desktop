import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { ImPlatformIcon, type ImPlatformBrandId } from "@hermes/icons";
import { PageTabs, type PageTabItem } from "@hermes/shared-ui";
import { useImPlatformCapabilities } from "@/hooks/use-im-onboarding";
import type { ImSection } from "./shared";

export interface ImPlatformTabMeta {
  value: ImSection;
  label: string;
  path: string;
  brand: ImPlatformBrandId;
  capabilityKey?: "dingtalk" | "wecom" | "qqbot";
}

export const IM_PLATFORM_TABS: readonly ImPlatformTabMeta[] = [
  { value: "feishu", label: "飞书", path: "/im/feishu", brand: "feishu" },
  { value: "weixin", label: "微信", path: "/im/weixin", brand: "weixin" },
  { value: "dingtalk", label: "钉钉", path: "/im/dingtalk", brand: "dingtalk", capabilityKey: "dingtalk" },
  { value: "wecom", label: "企业微信", path: "/im/wecom", brand: "wecom", capabilityKey: "wecom" },
  { value: "qqbot", label: "QQ", path: "/im/qq", brand: "qq", capabilityKey: "qqbot" },
];

const PATH_BY_SECTION: Record<ImSection, string> = {
  feishu: "/im/feishu",
  weixin: "/im/weixin",
  dingtalk: "/im/dingtalk",
  wecom: "/im/wecom",
  qqbot: "/im/qq",
};

export interface ImPlatformTabsProps {
  active: ImSection;
}

export function ImPlatformTabs({ active }: ImPlatformTabsProps) {
  const navigate = useNavigate();
  const capabilities = useImPlatformCapabilities();

  const items = useMemo<readonly PageTabItem<ImSection>[]>(() => {
    return IM_PLATFORM_TABS.filter(
      (tab) => !tab.capabilityKey || Boolean(capabilities?.[tab.capabilityKey]),
    ).map((tab) => ({
      value: tab.value,
      label: tab.label,
      icon: <ImPlatformIcon platform={tab.brand} size={16} />,
    }));
  }, [capabilities]);

  return (
    <PageTabs
      aria-label="消息接入平台"
      items={items}
      value={active}
      onValueChange={(next) => {
        if (next !== active) navigate(PATH_BY_SECTION[next]);
      }}
    />
  );
}
