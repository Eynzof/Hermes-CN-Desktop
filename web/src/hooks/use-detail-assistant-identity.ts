import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { agentBlobOf, useAgentAvatarUrl, type AvatarAgent } from "@/components/bots/agent-avatar";
import type { AssistantIdentity } from "@/components/chat/assistant-identity";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import type { Agent } from "@/lib/bots/roster";
import { DEFAULT_PROFILE_SLUG } from "@/lib/profile-display";
import {
  assistantAvatarDataUrlAtom,
  assistantDisplayNameAtom,
  DEFAULT_ASSISTANT_DISPLAY_NAME,
  normalizeRasterImageDataUrl,
} from "@/stores/ui";

export interface UseDetailAssistantIdentityArgs {
  agents: readonly Agent[];
  chatAgent: Agent | null | undefined;
  ownerProfile: string | null | undefined;
}

/**
 * Resolve the assistant bubble / profile-card / thinking-placeholder identity for a detail chat:
 * - Permanent Bot Chat (`chatAgent != null`): keeps the exact existing `chatAgent` identity.
 * - Default profile ordinary chat: returns `null` so global assistant settings (e.g. Claudia) stay untouched.
 * - Non-default profile ordinary chat: resolves to the matching agent / profile identity (while honoring
 *   explicit same-profile user customization when viewing the currently active profile).
 */
export function useDetailAssistantIdentity({
  agents,
  chatAgent,
  ownerProfile,
}: UseDetailAssistantIdentityArgs): AssistantIdentity | null {
  const activeProfile = useActiveProfileName();
  const assistantDisplayName = useAtomValue(assistantDisplayNameAtom);
  const assistantAvatarDataUrl = useAtomValue(assistantAvatarDataUrlAtom);
  const profileDisplay = useProfileDisplayResolver();

  const normalizedOwner = ownerProfile?.trim() || "";
  const isNonDefaultOrdinary = !chatAgent && Boolean(normalizedOwner && normalizedOwner !== DEFAULT_PROFILE_SLUG);

  const profileAgent = useMemo(
    () => (isNonDefaultOrdinary ? agents.find((agent) => agent.name === normalizedOwner) ?? null : null),
    [agents, isNonDefaultOrdinary, normalizedOwner],
  );
  const resolvedProfile = useMemo(
    () => (isNonDefaultOrdinary ? profileDisplay.resolve(normalizedOwner) : null),
    [isNonDefaultOrdinary, normalizedOwner, profileDisplay],
  );

  const isSameActiveProfile = isNonDefaultOrdinary && normalizedOwner === activeProfile;
  const trimmedCustomName = isSameActiveProfile ? assistantDisplayName.trim() : "";
  const hasCustomName = Boolean(
    trimmedCustomName && trimmedCustomName !== DEFAULT_ASSISTANT_DISPLAY_NAME,
  );
  const customAvatarUrl = isSameActiveProfile
    ? normalizeRasterImageDataUrl(assistantAvatarDataUrl)
    : "";

  const ordinaryName = isNonDefaultOrdinary
    ? hasCustomName
      ? trimmedCustomName
      : profileAgent?.label || resolvedProfile?.label || normalizedOwner
    : "";

  const targetAvatarAgent = useMemo<AvatarAgent | null>(() => {
    if (chatAgent) return chatAgent;
    if (!isNonDefaultOrdinary) return null;
    if (customAvatarUrl) {
      return {
        name: normalizedOwner,
        label: ordinaryName,
        hasAvatar: true,
        blob: profileAgent?.blob ?? resolvedProfile?.avatarAgent?.blob,
        avatarDataUrl: customAvatarUrl,
      };
    }
    if (profileAgent) return profileAgent;
    if (resolvedProfile?.avatarAgent) return resolvedProfile.avatarAgent;
    return { name: normalizedOwner, label: ordinaryName, hasAvatar: false };
  }, [chatAgent, customAvatarUrl, isNonDefaultOrdinary, normalizedOwner, ordinaryName, profileAgent, resolvedProfile]);

  const avatarUrl = useAgentAvatarUrl(targetAvatarAgent);

  return useMemo<AssistantIdentity | null>(() => {
    if (chatAgent) {
      return {
        name: chatAgent.label,
        avatarUrl,
        blobId: !chatAgent.hasAvatar ? agentBlobOf(chatAgent) : undefined,
        agent: chatAgent,
        profile: chatAgent.name,
        handle: chatAgent.handle,
      };
    }
    if (!isNonDefaultOrdinary || !targetAvatarAgent) return null;
    const usesImageAvatar = Boolean(customAvatarUrl) || targetAvatarAgent.hasAvatar;
    return {
      name: ordinaryName,
      avatarUrl: customAvatarUrl || avatarUrl,
      blobId: usesImageAvatar ? undefined : agentBlobOf(targetAvatarAgent),
      agent: targetAvatarAgent,
      profile: normalizedOwner,
      handle: profileAgent?.handle,
    };
  }, [
    avatarUrl,
    chatAgent,
    customAvatarUrl,
    isNonDefaultOrdinary,
    normalizedOwner,
    ordinaryName,
    profileAgent?.handle,
    targetAvatarAgent,
  ]);
}
