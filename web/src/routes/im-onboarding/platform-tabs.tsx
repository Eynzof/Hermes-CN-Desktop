import { useMemo, useSyncExternalStore } from "react";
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
import { runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { subscribeRuntimeChanged } from "@/lib/write-fence";
import s from "../im-onboarding.module.css";
import type { ImSection } from "./shared";

function getIsRemoteSnapshot(): boolean {
  return runtime.isRemote();
}

export interface ImPlatformTabMeta {
  value: ImSection;
  label: string;
  path: string;
  brand: ImPlatformBrandId;
  capabilityKey?: "dingtalk" | "wecom" | "qqbot" | "telegram";
}

export const IM_PLATFORM_TABS: readonly ImPlatformTabMeta[] = [
  { value: "feishu", label: "飞书", path: "/im/feishu", brand: "feishu" },
  { value: "weixin", label: "微信", path: "/im/weixin", brand: "weixin" },
  { value: "dingtalk", label: "钉钉", path: "/im/dingtalk", brand: "dingtalk", capabilityKey: "dingtalk" },
  { value: "wecom", label: "企业微信", path: "/im/wecom", brand: "wecom", capabilityKey: "wecom" },
  { value: "qqbot", label: "QQ", path: "/im/qq", brand: "qq", capabilityKey: "qqbot" },
  { value: "telegram", label: "Telegram", path: "/im/telegram", brand: "telegram", capabilityKey: "telegram" },
];

const PATH_BY_SECTION: Record<ImSection, string> = {
  feishu: "/im/feishu",
  weixin: "/im/weixin",
  dingtalk: "/im/dingtalk",
  wecom: "/im/wecom",
  qqbot: "/im/qq",
  telegram: "/im/telegram",
};

type TabDotTone = "ok" | "warn" | null;

const ONLINE_STATES = new Set(["connected", "running", "online"]);
const ISSUE_STATES = new Set([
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
]);

function isStaleStatusPlatformRecord(
  statusPlatform: unknown,
  statusData: ReturnType<typeof useStatus>["data"],
): boolean {
  if (!statusPlatform || typeof statusPlatform !== "object") return true;
  const writerPid = (statusPlatform as { writer_pid?: unknown }).writer_pid;
  if (
    typeof writerPid === "number" &&
    typeof statusData?.gateway_pid === "number" &&
    writerPid !== statusData.gateway_pid
  ) {
    return true;
  }
  return false;
}

function resolveTabDotTone(input: {
  section: ImSection;
  activeProfile: string;
  isRemote: boolean;
  platformInfo: MessagingPlatformInfo | undefined;
  platformsQueryIsError: boolean;
  statusData: ReturnType<typeof useStatus>["data"];
}): TabDotTone {
  const { section, activeProfile, isRemote, platformInfo, platformsQueryIsError, statusData } = input;
  const isDefaultProfile = activeProfile.trim() === "default";

  const effectiveInfo =
    section === "feishu"
      ? reconcileFeishuPlatformInfo({
          platform: "feishu",
          currentProfile: isRemote ? undefined : activeProfile,
          statusData,
          platformInfo,
        })
      : platformInfo;

  // Authoritative per-profile platform row: never fall back to unprofiled /api/status.
  if (effectiveInfo) {
    if (effectiveInfo.enabled === false) {
      return null;
    }

    const gatewayStopped =
      effectiveInfo.gateway_running === false ||
      (isDefaultProfile && statusData?.gateway_running === false);
    if (gatewayStopped) {
      return effectiveInfo.configured || Boolean(effectiveInfo.error_code) ? "warn" : null;
    }

    const runtimeState = (effectiveInfo.state ?? "").trim().toLowerCase();
    if (ONLINE_STATES.has(runtimeState)) {
      return effectiveInfo.configured === false ? null : "ok";
    }

    if (ISSUE_STATES.has(runtimeState) && (effectiveInfo.configured || Boolean(effectiveInfo.error_code))) {
      return "warn";
    }

    return null;
  }

  // Legacy-kernel fallback ONLY when /api/messaging/platforms errored (e.g. 404 on old Core),
  // strictly scoped to local default profile with a live running gateway and matching writer_pid.
  if (
    isRemote ||
    !isDefaultProfile ||
    !platformsQueryIsError ||
    statusData?.gateway_running !== true
  ) {
    return null;
  }

  const gatewayState = statusData.gateway_state?.trim().toLowerCase();
  if (gatewayState && gatewayState !== "running") {
    return null;
  }

  const statusPlatform = statusData.gateway_platforms?.[section];
  if (!statusPlatform || isStaleStatusPlatformRecord(statusPlatform, statusData)) {
    return null;
  }

  const fallbackState = (statusPlatform.state ?? "").trim().toLowerCase();
  if (ONLINE_STATES.has(fallbackState)) {
    return "ok";
  }
  if (ISSUE_STATES.has(fallbackState)) {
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
  const isRemote = useSyncExternalStore(
    subscribeRuntimeChanged,
    getIsRemoteSnapshot,
    getIsRemoteSnapshot,
  );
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
      const tone = resolveTabDotTone({
        section: tab.value,
        activeProfile,
        isRemote,
        platformInfo: info,
        platformsQueryIsError: platformsQuery.isError,
        statusData: statusQuery.data,
      });
      return { tab, tone };
    });
  }, [activeProfile, isRemote, platformsQuery.data, platformsQuery.isError, statusQuery.data, visibleTabs]);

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
      data-tour="im-platform-tabs"
      items={items}
      value={active}
      end={endSummary}
      onValueChange={(next) => {
        if (next !== active) navigate(PATH_BY_SECTION[next]);
      }}
    />
  );
}
