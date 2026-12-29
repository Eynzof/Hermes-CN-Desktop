import { CtrlCloseIcon, SysWarnIcon } from "@hermes/icons";
import type { RouteConflictView } from "@hermes/protocol";
import { effectiveRouteTargetOf, sameRouteProvider, sameRouteTarget } from "@/lib/session-route";
import type { ActiveRouteMismatch } from "@/stores/session-route";
import s from "./route-guard-banners.module.css";

interface RouteConflictBannerProps {
  conflict: RouteConflictView;
  activeModel: string;
  onDismiss: () => void;
}

export function RouteConflictBanner({
  conflict,
  activeModel,
  onDismiss,
}: RouteConflictBannerProps) {
  const providerSuffix = conflict.dropped_provider ? `（${conflict.dropped_provider}）` : "";
  return (
    <div className={s.banner} role="status" data-testid="route-conflict-banner">
      <div className={s.textWrap}>
        <SysWarnIcon size={16} className={s.icon} aria-hidden="true" />
        <span>
          原选模型 {conflict.dropped_model}
          {providerSuffix} 不可自动沿用（{conflict.reason}），当前会话使用 {activeModel}。
        </span>
      </div>
      <div className={s.actions}>
        <button
          type="button"
          className={s.dismissBtn}
          onClick={onDismiss}
          aria-label="关闭模型冲突提示"
          title="关闭"
        >
          <CtrlCloseIcon size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

interface RouteMismatchBannerProps {
  mismatch: ActiveRouteMismatch;
  busy?: boolean;
  error?: string;
  onSwitchAndSend: () => void;
  onUseActualAndSend: () => void;
  onDismiss: () => void;
}

function formatRouteLabel(
  model: string,
  provider: string | undefined,
  disambiguateProvider: boolean,
): string {
  return disambiguateProvider && provider ? `${model} (${provider})` : model;
}

export function RouteMismatchBanner({
  mismatch,
  busy = false,
  error,
  onSwitchAndSend,
  onUseActualAndSend,
  onDismiss,
}: RouteMismatchBannerProps) {
  // Single source of truth for next-turn target (pending ?? active) so button copy
  // and the wire expected_route token always describe the exact same route (H192 P1-6).
  const target = effectiveRouteTargetOf(mismatch.actualRoute);
  const actualModel = target?.model ?? mismatch.actualRoute.model;
  const actualProvider = target?.provider ?? (mismatch.actualRoute.provider || undefined);
  const awaitingConfirm = Boolean(target?.awaitingConfirm);
  const expectedModel = mismatch.expectedModel;
  const expectedProvider = mismatch.expectedProvider;
  const sameModelDiffProvider = Boolean(
    expectedModel &&
      expectedModel === actualModel &&
      expectedProvider &&
      actualProvider &&
      !sameRouteProvider(expectedProvider, actualProvider),
  );
  const canReplay =
    !mismatch.unmatchedClaim &&
    Boolean(
      mismatch.draft ||
        mismatch.editParams ||
        mismatch.regenerateParams ||
        mismatch.submittedText,
    );
  const canSwitchBack = Boolean(
    canReplay &&
      expectedModel &&
      !sameRouteTarget(
        { model: expectedModel, provider: expectedProvider },
        { model: actualModel, provider: actualProvider },
      ),
  );
  const expectedLabel = expectedModel
    ? formatRouteLabel(expectedModel, expectedProvider, sameModelDiffProvider)
    : "";
  const actualLabel = formatRouteLabel(actualModel, actualProvider, sameModelDiffProvider);
  const targetDescriptor = target?.isPending ? `待生效模型 ${actualLabel}` : actualLabel;

  return (
    <div className={s.banner} role="alert" data-testid="route-mismatch-banner">
      <div className={s.textWrap}>
        <SysWarnIcon size={16} className={s.icon} aria-hidden="true" />
        <span>
          当前会话实际模型已变为 {targetDescriptor}
          {expectedLabel ? `（界面原显示 ${expectedLabel}）` : ""}，消息未发送。
          {awaitingConfirm ? " 待切换模型尚需确认，请先完成确认后再发送。" : ""}
          {!canReplay ? " 无法自动定位原请求内容，请确认输入框后手动重发。" : ""}
          {error ? ` ${error}` : ""}
        </span>
      </div>
      <div className={s.actions}>
        {canSwitchBack ? (
          <button
            type="button"
            className={s.primaryBtn}
            disabled={busy}
            data-testid="route-mismatch-switch-btn"
            onClick={onSwitchAndSend}
          >
            {busy ? "切换中…" : `切换为 ${expectedLabel} 并发送`}
          </button>
        ) : null}
        {canReplay ? (
          <button
            type="button"
            className={canSwitchBack ? s.secondaryBtn : s.primaryBtn}
            disabled={busy || awaitingConfirm}
            data-testid="route-mismatch-actual-btn"
            onClick={onUseActualAndSend}
          >
            改用 {actualLabel} 发送
          </button>
        ) : null}
        <button
          type="button"
          className={s.dismissBtn}
          disabled={busy}
          onClick={onDismiss}
          aria-label="关闭模型不一致提示"
          title="关闭"
        >
          <CtrlCloseIcon size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
