import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AiSkillsIcon } from "@hermes/icons";
import { Dialog } from "@hermes/shared-ui";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import {
  acceptSoftwareUpdateState, checkSoftwareUpdate, getSoftwareUpdateState,
  postponeUpdate, refreshSoftwareUpdate, shouldRemindUpdate, updateImpact,
  UPDATE_INTERVAL_MS, UPDATE_REMINDER_KEY,
} from "@/lib/software-update";
import { readUiValue } from "@/lib/ui-store";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import s from "./desktop-update-notifier.module.css";

export const APP_UPDATE_INITIAL_DELAY_MS = 60_000;
export const APP_UPDATE_INTERVAL_MS = UPDATE_INTERVAL_MS;
export const APP_UPDATE_JITTER_MS = 30 * 60 * 1000;
export function nextAppUpdateDelay(random = Math.random) {
  return Math.round(APP_UPDATE_INTERVAL_MS + (random() * 2 - 1) * APP_UPDATE_JITTER_MS);
}

/** Phases where the snapshot or the reminder dialog can change within seconds. */
const ACTIVE_UPDATE_PHASES = new Set(["available", "checking", "downloading", "ready", "waiting", "applying"]);
export const APP_UPDATE_ACTIVE_POLL_MS = 5_000;
export const APP_UPDATE_IDLE_POLL_MS = 60_000;
export function updateSnapshotPollDelay(phase: string): number {
  return ACTIVE_UPDATE_PHASES.has(phase) ? APP_UPDATE_ACTIVE_POLL_MS : APP_UPDATE_IDLE_POLL_MS;
}

export function canOpenUpdateNotice(document: Document): boolean {
  const active = document.activeElement;
  return document.visibilityState === "visible" && document.hasFocus()
    && !document.querySelector('[role="dialog"][aria-modal="true"], [data-update-blocked="true"]')
    && !(active instanceof HTMLElement && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)));
}

export function DesktopUpdateNotifier() {
  const { state, supported } = useSoftwareUpdate();
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (!supported) return;
    let disposed = false;
    let timer: number;
    let polling = false;
    const initialCheckAt = Date.now() + APP_UPDATE_INITIAL_DELAY_MS;
    let lastPollAt = 0;
    const poll = async () => {
      if (polling) return;
      polling = true;
      lastPollAt = Date.now();
      try { await refreshSoftwareUpdate(); } finally { polling = false; }
      if (!disposed) setTick((n) => n + 1);
    };
    const checkDue = async () => {
      const current = getSoftwareUpdateState();
      if (Date.now() < initialCheckAt) return;
      if (!["checking", "downloading", "ready", "waiting", "applying"].includes(current.phase)
          && Date.now() - (current.checkedAt ?? 0) >= APP_UPDATE_INTERVAL_MS) {
        await checkSoftwareUpdate();
      }
    };
    const check = async () => {
      await checkDue();
      if (!disposed) timer = window.setTimeout(() => void check(), nextAppUpdateDelay());
    };
    // Snapshot reads: every 5 s while an update is in flight or waiting on the
    // user, once a minute otherwise, none while the window is hidden (P0-6).
    // The 5 s tick itself is local; it only calls the shell when a read is due.
    let pollTimer: number | null = null;
    const pollIfDue = () => {
      if (Date.now() - lastPollAt >= updateSnapshotPollDelay(getSoftwareUpdateState().phase)) void poll();
    };
    const startPoll = () => {
      if (!disposed && pollTimer === null && isAppVisible()) pollTimer = window.setInterval(pollIfDue, APP_UPDATE_ACTIVE_POLL_MS);
    };
    const stopPoll = () => { if (pollTimer !== null) window.clearInterval(pollTimer); pollTimer = null; };
    const wake = () => { if (isAppVisible()) { void poll(); void checkDue(); startPoll(); } };
    const unlisten = window.hermesDesktop?.onSoftwareUpdateState?.(acceptSoftwareUpdateState);
    void poll();
    // Acknowledge only after the new React root has mounted.
    void window.hermesDesktop?.softwareUpdateAcknowledge?.().then((next) => { if (!disposed) acceptSoftwareUpdateState(next); }).catch(() => undefined);
    timer = window.setTimeout(() => void check(), APP_UPDATE_INITIAL_DELAY_MS);
    startPoll();
    window.addEventListener("online", wake);
    const offVisibility = subscribeAppVisibility((visible) => { if (visible) wake(); else stopPoll(); });
    return () => {
      disposed = true; unlisten?.(); window.clearTimeout(timer); stopPoll();
      window.removeEventListener("online", wake); offVisibility();
    };
  }, [supported]);

  useEffect(() => {
    if (open && !["available", "ready"].includes(state.phase)) { setOpen(false); return; }
    if (!supported || open || location.pathname === "/updates" || location.pathname === "/guide") return;
    if (canOpenUpdateNotice(document) && shouldRemindUpdate(state, readUiValue(UPDATE_REMINDER_KEY, {}))) setOpen(true);
  }, [state, supported, open, tick, location.pathname]);

  const close = () => { postponeUpdate(state); setOpen(false); };
  const ready = state.phase === "ready";
  const applying = state.phase === "applying" && !state.reloadRequired;
  return (
    <Dialog.Root open={open || applying} onOpenChange={(next) => { if (!next && !applying) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.dialog} aria-describedby="software-update-description"
          onEscapeKeyDown={(event) => { if (applying) event.preventDefault(); }}
          onPointerDownOutside={(event) => { if (applying) event.preventDefault(); }}>
          <Dialog.Title className={s.title}>
            <span className={s.titleIcon}><AiSkillsIcon size={16} /></span>
            {applying ? "正在安装更新" : ready ? "更新已准备好" : "Hermes 有新版本"}
          </Dialog.Title>
          <Dialog.Description id="software-update-description" className={s.body}>
            {applying ? "马上就好，请稍候。" : updateImpact(state)}
          </Dialog.Description>
          {!applying && <>
            {state.targets.map((target) => <div key={target.kind} className={s.body}>
              <strong>{target.kind === "app" ? "Hermes" : target.kind === "runtime" ? "内核改进" : "界面改进"} · {target.version}</strong>
              {target.notes && <p>{target.notes.slice(0, 240)}</p>}
            </div>)}
            <div className={s.actions}>
              <button type="button" className={s.btn} onClick={close}>稍后提醒</button>
              <button type="button" className={s.btnPrimary} onClick={() => { close(); navigate("/updates"); }}>查看更新</button>
            </div>
          </>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
