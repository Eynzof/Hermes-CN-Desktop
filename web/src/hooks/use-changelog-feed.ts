import { useAtomValue } from "jotai";
import type { ChangelogFeed } from "@/lib/changelog-feed";
import {
  __resetRemoteConfigClientForTests,
  remoteConfigChangelogAtom,
} from "@/lib/remote-config";

/** Release history for `/updates` backed by the unified `remote-config` Jotai store. */
export function useChangelogFeed(): ChangelogFeed {
  return useAtomValue(remoteConfigChangelogAtom);
}

export function __resetChangelogFeedForTests() {
  __resetRemoteConfigClientForTests();
}
