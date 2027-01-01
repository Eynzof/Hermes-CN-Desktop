import type { ReactNode } from "react";
import type { RouteConflictView } from "@hermes/protocol";
import type { useRouteMismatchRecovery } from "@/hooks/use-route-mismatch-recovery";
import { ArchivedSessionBanner } from "@/components/chat/archived-session-banner";
import { BtwPanel } from "@/components/chat/btw-panel";
import type { useBtwSession } from "@/components/chat/btw-session";
import { PausedDeliveryBanner } from "@/components/chat/paused-delivery-banner";
import { RouteConflictBanner, RouteMismatchBanner } from "@/components/chat/route-guard-banners";
import { QueuePanel } from "@/components/composer/queue-panel";
import {
  ErrorHintsCard,
  inferRemoteErrorSource,
} from "@/components/remote-config/error-hints-card";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { LiveVoiceCallBar, type LiveVoiceCallBarProps } from "@/components/voice/live-voice-call-bar";
import type { useDetailSendQueue } from "./use-detail-send-queue";
import s from "./detail.module.css";

export interface DetailComposerBannersProps {
  visibleRouteConflict: RouteConflictView | null;
  activeModel: string;
  onDismissConflict: () => void;
  routeMismatchRecovery: ReturnType<typeof useRouteMismatchRecovery>;
  sendQueue: ReturnType<typeof useDetailSendQueue>;
  btw: ReturnType<typeof useBtwSession>;
  runtimeIsBusy: boolean;
  stopWaiting?: boolean;
  composerLocked: boolean;
  imSurfaceDock?: ReactNode;
  liveVoiceCallBar?: LiveVoiceCallBarProps | null;
}

export function DetailComposerBanners({
  visibleRouteConflict,
  activeModel,
  onDismissConflict,
  routeMismatchRecovery,
  sendQueue,
  btw,
  runtimeIsBusy,
  stopWaiting,
  composerLocked,
  imSurfaceDock,
  liveVoiceCallBar,
}: DetailComposerBannersProps) {
  const visibleMismatchError =
    routeMismatchRecovery.mismatch && routeMismatchRecovery.error
      ? routeMismatchRecovery.error
      : null;
  const visibleUnarchiveError =
    !composerLocked && sendQueue.isArchived && sendQueue.unarchiveError
      ? sendQueue.unarchiveError
      : null;
  const visibleQueueError =
    !composerLocked && sendQueue.queuedPrompts.length > 0 && sendQueue.drainError
      ? sendQueue.drainError
      : null;
  const activeBannerError =
    visibleMismatchError || visibleUnarchiveError || visibleQueueError || null;

  return (
    <>
      {visibleRouteConflict ? (
        <RouteConflictBanner
          conflict={visibleRouteConflict}
          activeModel={activeModel}
          onDismiss={onDismissConflict}
        />
      ) : null}
      {routeMismatchRecovery.mismatch ? (
        <RouteMismatchBanner
          mismatch={routeMismatchRecovery.mismatch}
          busy={routeMismatchRecovery.busy}
          error={routeMismatchRecovery.error}
          onSwitchAndSend={() => void routeMismatchRecovery.switchAndSend()}
          onUseActualAndSend={() => void routeMismatchRecovery.useActualAndSend()}
          onDismiss={routeMismatchRecovery.dismiss}
        />
      ) : null}
      {routeMismatchRecovery.paused ? (
        <PausedDeliveryBanner
          notice={routeMismatchRecovery.paused}
          onDismiss={routeMismatchRecovery.clearPaused}
        />
      ) : null}
      {!composerLocked ? (
        <ArchivedSessionBanner
          archived={sendQueue.isArchived}
          restoring={sendQueue.isUnarchiving}
          error={sendQueue.unarchiveError}
          onRestore={() => {
            void sendQueue.unarchiveNow(true);
          }}
        />
      ) : null}
      {!composerLocked ? (
        <QueuePanel
          entries={sendQueue.queuedPrompts}
          busy={runtimeIsBusy}
          editingId={null}
          sendingId={sendQueue.steeringQueuedId}
          notice={sendQueue.steerNotice}
          errorNotice={sendQueue.drainError}
          routeDriftHold={sendQueue.routeDriftHold}
          onSendNow={sendQueue.onQueueSendNow}
          onEdit={sendQueue.onQueueEdit}
          onDelete={sendQueue.onQueueDelete}
        />
      ) : null}
      {activeBannerError ? (
        <>
          <ErrorHintsCard
            source={inferRemoteErrorSource(activeBannerError)}
            message={activeBannerError}
          />
          <PlacementSlot slot="error.recovery" variant="compact" requireVerified />
        </>
      ) : null}
      {stopWaiting ? <div className={s.stopStatus} role="status">正在停止…</div> : null}
      <BtwPanel
        items={btw.items}
        open={btw.open}
        loadingCount={btw.loadingCount}
        onSetOpen={btw.setOpen}
        onDismiss={btw.dismiss}
        onClearAll={btw.clearAll}
        onRetry={btw.ask}
        onFork={btw.forkItem}
      />
      {liveVoiceCallBar ? (
        <div className={s.liveCallSlot} data-testid="detail-live-voice-slot">
          <LiveVoiceCallBar {...liveVoiceCallBar} />
        </div>
      ) : null}
      {imSurfaceDock}
    </>
  );
}
