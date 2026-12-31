import { useSyncExternalStore } from "react";
import {
  subscribeSoftwareUpdate,
  getSoftwareUpdateState,
  checkSoftwareUpdate,
  downloadSoftwareUpdate,
  cancelSoftwareUpdate,
  applySoftwareUpdate,
  refreshSoftwareUpdate,
  rollbackSoftwareUpdate,
  restoreBundledUi,
} from "@/lib/software-update";

export function useSoftwareUpdate() {
  const state = useSyncExternalStore(subscribeSoftwareUpdate, getSoftwareUpdateState, getSoftwareUpdateState);
  return {
    state,
    busy: ["checking", "downloading", "applying"].includes(state.phase),
    supported: typeof window !== "undefined" && Boolean(window.hermesDesktop?.softwareUpdateSnapshot),
    bundledUiVersion: state.currentVersion,
    uiVersion: state.uiVersion || state.currentVersion,
    uiHotfixActive: Boolean(state.uiHotfixActive),
    uiHotfixInstalledAt: state.uiHotfixInstalledAt ?? null,
    check: checkSoftwareUpdate,
    download: downloadSoftwareUpdate,
    cancel: cancelSoftwareUpdate,
    rollback: rollbackSoftwareUpdate,
    restoreBundledUi,
    apply: applySoftwareUpdate,
    refresh: refreshSoftwareUpdate,
  };
}
