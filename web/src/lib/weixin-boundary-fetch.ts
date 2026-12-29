import type { QueryClient } from "@tanstack/react-query";
import {
  MessagingChannelsResponse,
  MessagingPlatformsResponse,
  type HomeChannelPlatformRow,
  type ImOnboardingStateResult,
  type MessagingPlatformInfo,
} from "@hermes/protocol";
import { messagingPlatformsQueryKey } from "@/hooks/use-im-onboarding";
import {
  buildMessagingChannelsUrl,
  isHomeChannelUnsupportedError,
} from "@/lib/home-channel";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { extractWeixinHomeIdentity } from "@/lib/weixin-onboarding-replacement";

export interface FreshWeixinBoundaryState {
  state: ImOnboardingStateResult | null;
  stateError: unknown;
  platformInfo: MessagingPlatformInfo | null;
  /** True only when `GET /api/messaging/platforms` succeeded AND contained a `weixin` row. */
  platformOk: boolean;
  channelRow: HomeChannelPlatformRow | null;
  /** True when `GET /api/messaging/channels` failed with a non-404/405 error (e.g. 503). */
  channelsHardFailed: boolean;
  channelsUnsupported: boolean;
  homeIdentity: string | null;
  /** Positively confirmed absence of both YAML and env Home across healthy reads. */
  confirmedNoPriorHome: boolean;
}

/**
 * Performs fresh (cache-bypassing) reads of Rust onboarding state, Core platform catalog,
 * and (when supported) Core messaging channels at the Weixin save/retry write boundary.
 * Updates React Query caches on success while keeping fail-closed semantics on errors.
 */
export async function fetchFreshWeixinBoundaryState(
  qc: QueryClient,
  input: {
    activeProfile: string;
    targetProfile: string;
  },
): Promise<FreshWeixinBoundaryState> {
  const desktopStateFn =
    typeof window !== "undefined" ? window.hermesDesktop?.imOnboardingState : undefined;

  const [stateOutcome, platformsOutcome, channelsOutcome] = await Promise.allSettled([
    typeof desktopStateFn === "function"
      ? desktopStateFn({ platform: "weixin" })
      : Promise.reject(new Error("桌面端消息接入状态不可用")),
    fetchJSON(
      withProfileQuery("/api/messaging/platforms", input.targetProfile),
      undefined,
      MessagingPlatformsResponse,
    ),
    fetchJSON(
      buildMessagingChannelsUrl(input.targetProfile, { platform: "weixin", limit: 1 }),
      undefined,
      MessagingChannelsResponse,
    ),
  ]);

  const state = stateOutcome.status === "fulfilled" ? stateOutcome.value : null;
  const stateError = stateOutcome.status === "rejected" ? stateOutcome.reason : null;
  if (state) {
    qc.setQueryData(["im-onboarding", "weixin", input.activeProfile], state);
  }

  let platformInfo: MessagingPlatformInfo | null = null;
  if (platformsOutcome.status === "fulfilled") {
    const list = platformsOutcome.value.platforms;
    qc.setQueryData(messagingPlatformsQueryKey(input.targetProfile), list);
    platformInfo = list.find((item) => item.id === "weixin") ?? null;
  }
  const platformOk = platformInfo !== null;

  let channelRow: HomeChannelPlatformRow | null = null;
  let channelsHardFailed = false;
  let channelsUnsupported = false;
  if (channelsOutcome.status === "fulfilled") {
    channelRow = channelsOutcome.value.platforms.find((row) => row.platform === "weixin") ?? null;
  } else if (isHomeChannelUnsupportedError(channelsOutcome.reason)) {
    channelsUnsupported = true;
  } else {
    channelsHardFailed = true;
  }

  const homeIdentity = extractWeixinHomeIdentity({
    platformInfo,
    channelHome: channelRow?.home_channel ?? null,
    configuredEnvHome: state?.configured?.WEIXIN_HOME_CHANNEL,
  });
  const confirmedNoPriorHome =
    platformOk && !channelsHardFailed && homeIdentity === null;

  return {
    state,
    stateError,
    platformInfo,
    platformOk,
    channelRow,
    channelsHardFailed,
    channelsUnsupported,
    homeIdentity,
    confirmedNoPriorHome,
  };
}
