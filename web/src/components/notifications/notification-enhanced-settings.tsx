import { useState, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import {
  ChatMuteIcon,
  SysClockIcon,
  SysShieldAlertIcon,
  UiBellIcon,
  UiBellRingIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import {
  DND_PRESET_OPTIONS,
  redactNotificationCopy,
  resolveNotificationSlot,
  useNotificationControls,
  type NotificationCopyKind,
} from "@/lib/notification-dnd";
import {
  notifyOnlyBackgroundAtom,
  notifySoundAtom,
  notifySystemAtom,
} from "@/stores/ui";
import s from "./notification-enhanced-settings.module.css";

interface PreviewScenario {
  id: "approval" | "complete" | "error";
  label: string;
  kind: NotificationCopyKind;
  title: string;
  body: string;
}

const PREVIEW_SCENARIOS: readonly PreviewScenario[] = [
  {
    id: "approval",
    label: "待审批阻塞",
    kind: "approval",
    title: "需要你确认 · 部署脚本排查",
    body: "请求执行：rm -rf ./dist && pnpm build",
  },
  {
    id: "complete",
    label: "回复完成",
    kind: "complete",
    title: "回复完成 · 客户周报汇总",
    body: "已完成整理，共汇总 14 条本周交付项",
  },
  {
    id: "error",
    label: "运行出错",
    kind: "error",
    title: "回复出错 · 数据导出任务",
    body: "上游模型接口超时，回复未完成",
  },
];

export interface NotificationEnhancedSettingsProps {
  /** Base `<NotificationSection showHeading={false} />` wrapped in a matching card container (UI-22a). */
  children: ReactNode;
}

export function NotificationEnhancedSettings({ children }: NotificationEnhancedSettingsProps) {
  const controls = useNotificationControls();
  const notifySystem = useAtomValue(notifySystemAtom);
  const notifySound = useAtomValue(notifySoundAtom);
  const notifyOnlyBackground = useAtomValue(notifyOnlyBackgroundAtom);
  const [scenarioId, setScenarioId] = useState<PreviewScenario["id"]>("approval");

  const scenario =
    PREVIEW_SCENARIOS.find((item) => item.id === scenarioId) ?? PREVIEW_SCENARIOS[0];
  const previewCopy = redactNotificationCopy(
    { kind: scenario.kind, title: scenario.title, body: scenario.body },
    controls.privacyMode,
  );
  const slot = resolveNotificationSlot(scenario.kind, controls.urgentDualSlot);
  const suppressedByChannels = !notifySystem && !notifySound;
  const mutedPreview = controls.dndActive || suppressedByChannels;

  return (
    <div className={s.stack}>
      {/* Live interactive notification preview card (Monoid 1.13) */}
      <section className={s.group}>
        <h3 className={s.groupTitle}>实时预览</h3>
        <div className={s.card} data-testid="notification-live-preview-card">
          <div className={s.previewWrap}>
            <div className={s.previewToolbar}>
              <div className={s.presetGroup} role="radiogroup" aria-label="预览场景">
                {PREVIEW_SCENARIOS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={scenarioId === item.id}
                    className={s.presetBtn}
                    data-active={scenarioId === item.id ? "true" : undefined}
                    onClick={() => setScenarioId(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className={s.previewMeta}>
                {controls.dndActive && (
                  <span className={s.previewStatusPill} data-tone="warn">
                    <ChatMuteIcon size={12} aria-hidden="true" />
                    <span>免打扰中 · 暂停弹窗</span>
                  </span>
                )}
                {controls.privacyMode && (
                  <span className={s.previewStatusPill}>
                    <UiEyeOffIcon size={12} aria-hidden="true" />
                    <span>已脱敏</span>
                  </span>
                )}
                <span
                  className={s.previewStatusPill}
                  data-tone={slot === "urgent" ? "danger" : undefined}
                >
                  {slot === "urgent" ? "紧急独立槽 #urgent" : "常规槽 #routine"}
                </span>
              </div>
            </div>

            <div className={s.previewToast} data-muted={mutedPreview ? "true" : undefined}>
              <span className={s.previewIconBox} data-slot={slot} aria-hidden="true">
                {slot === "urgent" ? (
                  <SysShieldAlertIcon size={16} />
                ) : notifySystem ? (
                  <UiBellRingIcon size={16} />
                ) : (
                  <UiBellIcon size={16} />
                )}
              </span>

              <div className={s.previewToastBody}>
                <div className={s.previewToastHead}>
                  <span className={s.previewToastTitle}>{previewCopy.title}</span>
                  <span className={s.previewToastTime}>刚刚</span>
                </div>
                <p className={s.previewToastCopy}>{previewCopy.body}</p>
                <div className={s.previewSlotFoot}>
                  <span>
                    {suppressedByChannels
                      ? "系统通知与提示音均已关闭"
                      : controls.dndActive
                        ? "当前处于临时免打扰，事项仍保存在右上角通知中心"
                        : `${notifySystem ? "系统通知" : "仅提示音"}${notifySound ? " + 声音" : "（静音）"}${notifyOnlyBackground ? " · 仅后台触发" : ""}`}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Monoid 1.13 Temporary DND, Privacy Redaction & Urgent Dual-Slot */}
      <section className={s.group}>
        <h3 className={s.groupTitle}>免打扰与投屏隐私</h3>
        <div className={s.card}>
          <div className={s.controlRow}>
            <div className={s.controlCopy}>
              <span className={s.controlLabel}>临时免打扰</span>
              <span className={s.controlSub}>
                专注或开会时暂时静音弹窗与脉动提醒；待处理事项仍会进入右上角通知中心，不会丢失。
              </span>
            </div>
            <div className={s.controlRight}>
              <div className={s.presetGroup} role="group" aria-label="临时免打扰时长">
                {DND_PRESET_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={s.presetBtn}
                    data-active={
                      controls.dndActive && controls.dndPreset === option.value ? "true" : undefined
                    }
                    onClick={() => controls.setDndPreset(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {controls.dndActive && (
            <div className={s.dndActiveBar} data-testid="settings-dnd-countdown">
              <span className={s.dndActiveLeft}>
                <SysClockIcon size={12} aria-hidden="true" />
                <span>{controls.dndCountdownLabel}</span>
              </span>
              <button
                type="button"
                className={s.dndClearBtn}
                onClick={() => controls.clearDnd()}
              >
                立即解除
              </button>
            </div>
          )}

          <div className={s.controlRow}>
            <div className={s.controlCopy}>
              <span className={s.controlLabel}>投屏隐私脱敏模式</span>
              <span className={s.controlSub}>
                开启后，通知标题与正文仅显示「收到一条新消息 / 有待处理操作」，避免共享屏幕或录屏时泄露会话内容。
              </span>
            </div>
            <div className={s.controlRight}>
              <div className={s.presetGroup} role="radiogroup" aria-label="投屏隐私脱敏模式">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!controls.privacyMode}
                  className={s.presetBtn}
                  data-active={!controls.privacyMode ? "true" : undefined}
                  data-testid="privacy-mode-off"
                  onClick={() => controls.setPrivacyMode(false)}
                >
                  关闭
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={controls.privacyMode}
                  className={s.presetBtn}
                  data-active={controls.privacyMode ? "true" : undefined}
                  data-testid="privacy-mode-on"
                  onClick={() => controls.setPrivacyMode(true)}
                >
                  开启
                </button>
              </div>
            </div>
          </div>

          <div className={s.controlRow}>
            <div className={s.controlCopy}>
              <span className={s.controlLabel}>紧急阻塞独立通知槽</span>
              <span className={s.controlSub}>
                命令审批、澄清提问与运行出错走独立高优通道，不会被普通的回复完成通知覆盖顶掉。
              </span>
            </div>
            <div className={s.controlRight}>
              <div className={s.presetGroup} role="radiogroup" aria-label="紧急阻塞独立通知槽">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!controls.urgentDualSlot}
                  className={s.presetBtn}
                  data-active={!controls.urgentDualSlot ? "true" : undefined}
                  data-testid="urgent-slot-off"
                  onClick={() => controls.setUrgentDualSlot(false)}
                >
                  关闭
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={controls.urgentDualSlot}
                  className={s.presetBtn}
                  data-active={controls.urgentDualSlot ? "true" : undefined}
                  data-testid="urgent-slot-on"
                  onClick={() => controls.setUrgentDualSlot(true)}
                >
                  开启
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Base NotificationSection wrapped cleanly in a card container (UI-22a) */}
      <section className={s.group}>
        <h3 className={s.groupTitle}>基础提醒与通知渠道</h3>
        <div className={s.card} data-testid="notification-base-settings-card">
          <div className={s.baseCardBody}>{children}</div>
        </div>
      </section>
    </div>
  );
}
