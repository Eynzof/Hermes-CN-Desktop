import { useAtomValue } from "jotai";
import type { AboutConfig } from "@/lib/about-config";
import {
  __resetRemoteConfigClientForTests,
  remoteConfigAboutAtom,
} from "@/lib/remote-config";

/** `/about` page configuration backed by the unified `remote-config` Jotai store. */
export function useAboutConfig(): AboutConfig {
  return useAtomValue(remoteConfigAboutAtom);
}

export function __resetAboutConfigForTests() {
  __resetRemoteConfigClientForTests();
}
