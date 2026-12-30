import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ImPlatformIcon, type ImPlatformBrandId } from "@hermes/icons";
import {
  MessagingPlatformsResponse,
  type MessagingPlatformInfo,
} from "@hermes/protocol";
import { PageTabs, type PageTabItem } from "@hermes/shared-ui";
import {
  messagingPlatformsQueryKey,
  useImPlatformCapabilities,
} from "@/hooks/use-im-onboarding";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useStatus } from "@/hooks/use-status";
import { reconcileFeishuPlatformInfo } from "@/lib/im-onboarding-diagnostics";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import s from "../im-onboarding.module.css";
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

type TabDotTone = "ok" | "warn" | null;

function resolveTabDotTone(
  section: ImSection,
  activeProfile: string,
  platformInfo: MessagingPlatformInfo | undefined,
  statusData: ReturnType<typeof useStatus>["data"],
): TabDotTone {
  const effectiveInfo =
    section === "feishu"
      ? reconcileFeishuPlatformInfo({
          platform: "feishu",
          currentProfile: activeProfile,
          statusData,
          platformInfo,
        })
      : platformInfo;
  const runtimeState = (
    effectiveInfo?.state ??
    statusData?.gateway_platforms?.[section]?.state ??
    ""
  )
    .trim()
    .toLowerCase();

  if (runtimeState === "connected" || runtimeState === "running" || runtimeState === "online") {
    return "ok";
  }

  if (effectiveInfo?.enabled === false) {
    return null;
  }

  const hasIssueState = [
    "connecting",
    "starting",
    "reconnecting",
    "retrying",
    "pending_restart",
    "degraded",
    "error",
    "failed",
    "fatal",
    "startup_failed",
    "disconnected",
    "gateway_stopped",
  ].includes(runtimeState);

  if (hasIssueState && (effectiveInfo?.configured || Boolean(effectiveInfo?.error_code))) {
    return "warn";
  }

  return null;
}

export interface ImPlatformTabsProps {
  active: ImSection;
  profileLabel?: string;
}

export function ImPlatformTabs({ active, profileLabel }: ImPlatformTabsProps) {
  const navigate = useNavigate();
  const activeProfile = useActiveProfileName();
  const profileDisplay = useProfileDisplayResolver();
  const capabilities = useImPlatformCapabilities();
  const statusQuery = useStatus();
  const platformsQuery = useQuery<MessagingPlatformInfo[]>({
    queryKey: messagingPlatformsQueryKey(activeProfile),
    queryFn: async ({ signal }) => {
      const res = await fetchJSON(
        withProfileQuery("/api/messaging/platforms", activeProfile),
        { signal },
        MessagingPlatformsResponse,
      );
      return res.platforms;
    },
    staleTime: 10_000,
    retry: false,
  });

  const visibleTabs = useMemo(
    () =>
      IM_PLATFORM_TABS.filter(
        (tab) => !tab.capabilityKey || Boolean(capabilities?.[tab.capabilityKey]),
      ),
    [capabilities],
  );

  const tabMetaWithTone = useMemo(() => {
    const platformList = platformsQuery.data ?? [];
    return visibleTabs.map((tab) => {
      const info = platformList.find((item) => item.id === tab.value);
      const tone = resolveTabDotTone(tab.value, activeProfile, info, statusQuery.data);
      return { tab, tone };
    });
  }, [activeProfile, platformsQuery.data, statusQuery.data, visibleTabs]);

  const onlineCount = useMemo(
    () => tabMetaWithTone.filter((entry) => entry.tone === "ok").length,
    [tabMetaWithTone],
  );

  const items = useMemo<readonly PageTabItem<ImSection>[]>(() => {
    return tabMetaWithTone.map(({ tab, tone }) => ({
      value: tab.value,
      label: (
        <span className={s.tabLabelWrap}>
          <span>{tab.label}</span>
          {tone ? (
            <span
              className={s.statusDot}
              data-tone={tone}
              data-tab-status-dot={tone}
              aria-hidden="true"
            />
          ) : null}
        </span>
      ),
      icon: <ImPlatformIcon platform={tab.brand} size={16} />,
    }));
  }, [tabMetaWithTone]);

  const displayProfile = profileLabel ?? profileDisplay.format(activeProfile);
  const endSummary = (
    <span className={s.tabsMeta} data-testid="im-tabs-summary">
      <span
        className={s.statusDot}
        data-tone={onlineCount > 0 ? "ok" : "idle"}
        aria-hidden="true"
      />
      <span>
        {onlineCount > 0
          ? `${onlineCount} 个平台在线 · 当前档案：${displayProfile}`
          : `当前档案：${displayProfile}`}
      </span>
    </span>
  );

  return (
    <PageTabs
      aria-label="消息接入平台"
      items={items}
      value={active}
      end={endSummary}
      onValueChange={(next) => {
        if (next !== active) navigate(PATH_BY_SECTION[next]);
      }}
    />
  );
}
