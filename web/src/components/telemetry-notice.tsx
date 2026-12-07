import { useAtom } from "jotai";
import { useState } from "react";
import { BarChart3, X } from "lucide-react";
import { relayTelemetryEnabledAtom, telemetryEnabledAtom } from "@/stores/ui";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import { openExternalUrl } from "@/lib/external-links";
import s from "./telemetry-notice.module.css";

export const TELEMETRY_NOTICE_DISMISSED_KEY = "hermes.telemetry-notice-dismissed";
export const TELEMETRY_PRIVACY_URL = "https://desktop.hermesagent.org.cn/privacy";

/** 设置页和首次运行卡片共用的说明文字。改这里要同步改落地站隐私说明。 */
export const TELEMETRY_FIELDS_SUMMARY =
  "应用版本、系统类型、语言、每月更换的随机统计 id，按服务商和模型汇总的每日 Token 用量与失败次数，以及（可单独关闭的）中转站测评统计。";
export const TELEMETRY_NOT_COLLECTED_SUMMARY =
  "不包含对话内容、文件、密钥、服务地址、你给服务商起的名字，也不保存 IP。";

/**
 * 首次运行时主区域顶部的说明条：占文档流、不浮在页面上（浮层会盖住发送按钮），
 * 不打断操作，直接放开关。
 * 点「知道了」或关闭后不再出现；之后在「设置 → 常规 → 使用统计」修改。
 */
export function TelemetryNotice() {
  const [dismissed, setDismissed] = useState(
    () => readUiValue<unknown>(TELEMETRY_NOTICE_DISMISSED_KEY, false) === true,
  );
  const [enabled, setEnabled] = useAtom(telemetryEnabledAtom);
  const [relayEnabled, setRelayEnabled] = useAtom(relayTelemetryEnabledAtom);
  if (dismissed) return null;

  const dismiss = () => {
    writeUiValue(TELEMETRY_NOTICE_DISMISSED_KEY, true);
    setDismissed(true);
  };

  return (
    <section className={s.card} role="region" aria-label="使用统计说明" data-testid="telemetry-notice">
      <span className={s.icon}><BarChart3 size={16} /></span>
      <div className={s.copy}>
        <h2 className={s.title}>使用统计</h2>
        <p className={s.body}>
          为了改进桌面版，我们默认上报：{TELEMETRY_FIELDS_SUMMARY}
          {TELEMETRY_NOT_COLLECTED_SUMMARY}
        </p>
        <div className={s.toggles}>
          <label className={s.toggle}>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.currentTarget.checked)}
              data-testid="telemetry-notice-toggle"
            />
            <span>参与使用统计</span>
          </label>
          {enabled ? (
            <label className={s.toggle}>
              <input
                type="checkbox"
                checked={relayEnabled}
                onChange={(event) => setRelayEnabled(event.currentTarget.checked)}
                data-testid="telemetry-notice-relay-toggle"
              />
              <span>参与中转站测评（按小时汇总成功率、断流和延迟，不上报服务地址）</span>
            </label>
          ) : null}
        </div>
      </div>
      <div className={s.actions}>
        <button type="button" className={s.link} onClick={() => void openExternalUrl(TELEMETRY_PRIVACY_URL)}>
          隐私说明
        </button>
        <button type="button" className={s.btnPrimary} onClick={dismiss}>知道了</button>
        <button type="button" className={s.close} aria-label="关闭" onClick={dismiss}>
          <X size={16} />
        </button>
      </div>
    </section>
  );
}
