import type { RemoteErrorHintEntry } from "@hermes/protocol";
import { isCommunityFeaturesEnabled } from "./remote-config/identity";
import { getRemoteConfigState } from "./remote-config/store";

export interface RemoteErrorContext {
  source: Exclude<RemoteErrorHintEntry["match"]["source"], "any">;
  statusCode?: number | null;
  message?: string | null;
  now?: number;
}

/** A status code or literal substring can identify an active hint for this
 * source. No error message is sent to the configuration service. */
export function matchRemoteErrorHints({
  source,
  statusCode,
  message,
  now = Date.now(),
}: RemoteErrorContext): RemoteErrorHintEntry[] {
  if (!isCommunityFeaturesEnabled() || !Number.isFinite(now)) return [];
  const { extensions } = getRemoteConfigState();
  if (!extensions?.verified || !extensions.errorHints) return [];
  const text = message?.toLowerCase() ?? "";
  return extensions.errorHints.entries.filter(({ match, expiresAt }) => {
    if (expiresAt && Date.parse(expiresAt) <= now) return false;
    if (match.source !== "any" && match.source !== source) return false;
    const statusMatched = statusCode != null && match.statusCodes?.includes(statusCode) === true;
    const substringMatched = match.substrings?.some((part) => text.includes(part.toLowerCase())) ?? false;
    return statusMatched || substringMatched;
  }).sort((a, b) => b.priority - a.priority);
}
