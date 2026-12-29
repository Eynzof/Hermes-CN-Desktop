import { useAtomValue } from "jotai";
import type { CommunityFeed } from "@/lib/community-feed";
import {
  __resetRemoteConfigClientForTests,
  remoteConfigCommunityAtom,
} from "@/lib/remote-config";

/** Community join entries backed by the unified `remote-config` Jotai store. */
export function useCommunityFeed(): CommunityFeed {
  return useAtomValue(remoteConfigCommunityAtom);
}

export function __resetCommunityFeedForTests() {
  __resetRemoteConfigClientForTests();
}
